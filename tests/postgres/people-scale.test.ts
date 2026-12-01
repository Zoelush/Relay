import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { tenant } from "../../server/db";
import { server } from "./server";
import { seedFoundation } from "../../server/people";
import { compileSegment, inSegment, matching } from "../../server/segments";
import type { SegmentDefinition } from "../../lib/segments";

/**
 * Phase 01's acceptance run (docs/PEOPLE_STEP5.md, P2b; the brief in docs/BUILD_PHASES.md): a
 * workspace of 50,000 contacts, 5,000 companies, 20 custom attributes and 2 million events on real
 * PostgreSQL 17, then the plan and timing of a segment combining an attribute filter, a tag, and an
 * event count in the last 30 days — counted and its first page listed, as People does, through the
 * runtime role with row-level security on. It fails over 500 ms. The plan and timings are printed
 * and written to `test-results/people-scale.txt`.
 *
 * Seeded with SQL as the owner, with triggers off (webhooks and audit would add nothing measured
 * here), then analysed, as a production table would be.
 */
const CONTACTS = 50_000;
const COMPANIES = 5_000;
const ATTRIBUTES = 20;
const EVENTS = 2_000_000;
const LIMIT_MS = 500;
/** A spread value in [0, n) for row `g` and purpose `salt`: independent across purposes, unlike `g % n`. */
const r = (g: string, salt: number, n: number | string) => `(abs(hashint8(${g}::bigint*1000+${salt}))%${n})`;

test("people at scale: 50,000 contacts, 5,000 companies, 20 attributes, 2 million events; the brief's segment under 500 ms", async () => {
  const { pg, connect } = await server();
  const owner = pg.getPgClient("relay");
  await owner.connect();
  const report: string[] = [];
  const say = (line: string) => {
    report.push(line);
    console.log(line);
  };
  try {
    await tenant(connect, "a", (db) => seedFoundation(db, "a", "owner-a", { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    const seeded = Date.now();
    await owner.query("SET session_replication_role = replica");
    // 50,000 contacts: three in five users, seen over the last year.
    await owner.query(
      `INSERT INTO contacts(workspace_id,id,role,name,external_id,first_seen_at,last_seen_at,signed_up_at)
       SELECT 'a','c'||g,CASE WHEN ${r("g", 1, 5)}<3 THEN 'user' WHEN ${r("g", 1, 5)}=3 THEN 'lead' ELSE 'visitor' END,'Person '||g,
         CASE WHEN ${r("g", 1, 5)}<3 THEN 'user-'||g END, now()-(${r("g", 2, 365)}||' days')::interval, now()-(${r("g", 3, 90)}||' days')::interval,
         CASE WHEN ${r("g", 1, 5)}<3 THEN now()-(${r("g", 4, 300)}||' days')::interval END
       FROM generate_series(1,$1) g`,
      [CONTACTS],
    );
    // 20 attributes: 8 text, 6 whole numbers, 3 numbers, 3 yes-or-no; every contact has every one.
    const types = [...Array(8).fill("string"), ...Array(6).fill("integer"), ...Array(3).fill("float"), ...Array(3).fill("boolean")];
    for (let i = 0; i < ATTRIBUTES; i++)
      await owner.query("INSERT INTO attribute_definitions(workspace_id,id,name,owner_type,value_type) VALUES('a',$1,$2,'contact',$3)", ["attr" + i, i === 0 ? "plan" : i === 8 ? "seats" : "attr" + i, types[i]]);
    await owner.query(
      `INSERT INTO contact_attribute_values(workspace_id,contact_id,attribute_id,text_value,number_value,bool_value)
       SELECT 'a','c'||g,'attr'||i,
         CASE WHEN i<8 THEN CASE WHEN i=0 THEN (ARRAY['free','pro','enterprise','starter'])[1+${r("g", 10, 4)}] ELSE 'v'||${r("g*100+i", 11, 50)} END END,
         CASE WHEN i BETWEEN 8 AND 13 THEN ${r("g*100+i", 12, 200)}::numeric WHEN i BETWEEN 14 AND 16 THEN ${r("g*100+i", 13, 1000)}/10.0 END,
         CASE WHEN i>=17 THEN ${r("g*100+i", 14, 2)}=0 END
       FROM generate_series(1,$1) g CROSS JOIN generate_series(0,$2-1) i`,
      [CONTACTS, ATTRIBUTES],
    );
    // 5,000 companies, each of 10 people (every contact in one), a fifth of them with a second.
    await owner.query(
      `INSERT INTO companies(workspace_id,id,company_id,name,plan,seats,monthly_spend)
       SELECT 'a','co'||g,'company-'||g,'Company '||g,(ARRAY['Free','Pro','Enterprise'])[1+g%3],g%500,(g%100)*25 FROM generate_series(1,$1) g`,
      [COMPANIES],
    );
    await owner.query(
      `INSERT INTO contact_companies(workspace_id,contact_id,company_id,role,source)
       SELECT 'a','c'||g,'co'||(1+(g-1)%$2),'','api' FROM generate_series(1,$1) g
       UNION ALL SELECT 'a','c'||g,'co'||(1+${r("g", 20, "$2")}),'','api' FROM generate_series(1,$1) g WHERE ${r("g", 21, 5)}=0 AND (1+(g-1)%$2)<>(1+${r("g", 20, "$2")})`,
      [CONTACTS, COMPANIES],
    );
    // 10 tags; one contact in eight is a VIP, and others have one tag or another.
    await owner.query("INSERT INTO tags(workspace_id,id,name) SELECT 'a','tag'||g,CASE WHEN g=0 THEN 'VIP' ELSE 'Tag '||g END FROM generate_series(0,9) g");
    await owner.query(
      `INSERT INTO contact_tags(workspace_id,contact_id,tag_id,source)
       SELECT 'a','c'||g,'tag0','api' FROM generate_series(1,$1) g WHERE ${r("g", 30, 8)}=0
       UNION ALL SELECT 'a','c'||g,'tag'||(1+${r("g", 31, 9)}),'api' FROM generate_series(1,$1) g WHERE ${r("g", 32, 3)}=0`,
      [CONTACTS],
    );
    // 2 million events: 20 names, spread over contacts and the last 180 days.
    await owner.query(
      `INSERT INTO contact_events(workspace_id,id,contact_id,name,metadata,source,dedupe_key,occurred_at)
       SELECT 'a','e'||g,'c'||(1+${r("g", 40, "$2")}),'event '||${r("g", 41, 20)},'{}','api','e'||g,now()-(${r("g", 42, 180 * 24 * 60)}||' minutes')::interval
       FROM generate_series(1::bigint,$1::bigint) g`,
      [EVENTS, CONTACTS],
    );
    await owner.query("SET session_replication_role = DEFAULT");
    await owner.query("ANALYZE");
    const counts = (
      await owner.query(
        "SELECT (SELECT count(*) FROM contacts) AS contacts,(SELECT count(*) FROM companies) AS companies,(SELECT count(*) FROM attribute_definitions WHERE owner_type='contact') AS attributes,(SELECT count(*) FROM contact_attribute_values) AS attribute_values,(SELECT count(*) FROM contact_events) AS events,(SELECT count(*) FROM contact_tags) AS tags",
      )
    ).rows[0];
    say(`Seeded in ${((Date.now() - seeded) / 1000).toFixed(1)} s: ${JSON.stringify(counts)}`);
    assert.deepEqual(
      [Number(counts.contacts), Number(counts.companies), Number(counts.attributes), Number(counts.events)],
      [CONTACTS, COMPANIES, ATTRIBUTES, EVENTS],
    );

    // The brief's segment: an attribute filter, a tag, and an event count in the last 30 days.
    const brief: SegmentDefinition = {
      match: "all",
      rules: [
        { field: "attribute", key: "plan", op: "is", value: "pro" },
        { field: "tag", op: "has", value: "tag0" },
        { field: "event", key: "event 3", op: "performed", count: 2, days: 30 },
      ],
    };
    // Two broader ones, for the record: without the tag (the most selective rule), and an event alone.
    const broader: [string, SegmentDefinition][] = [
      ["plan is pro, and event 3 at least twice in 30 days", { match: "all", rules: [brief.rules[0], brief.rules[2]] }],
      ["event 3 at least once in 30 days", { match: "all", rules: [{ field: "event", key: "event 3", op: "performed", days: 30 }] }],
    ];

    /** A segment's plan (the count People shows, as the runtime role sees it). */
    const planOf = async (def: SegmentDefinition) => {
      const params: unknown[] = ["a"];
      const where = `c.workspace_id=$1 AND c.merged_into_contact_id IS NULL AND ${compileSegment(def, params)}`;
      return tenant(connect, "a", async (db) => (await db.query<{ "QUERY PLAN": string }>(`EXPLAIN (ANALYZE, BUFFERS) SELECT count(*) FROM contacts c WHERE ${where}`, params)).rows.map((x) => x["QUERY PLAN"]));
    };
    /**
     * What People asks for (the count and the first page): warmed once, then 5 runs inside one
     * transaction (the query's own time), and 5 more each in its own (as a request pays, connection
     * included). Medians.
     */
    const measure = async (def: SegmentDefinition) => {
      const median = (xs: number[]) => xs.sort((x, y) => x - y)[Math.floor(xs.length / 2)];
      const inside = await tenant(connect, "a", async (db) => {
        const first = await matching(db, "a", def);
        const runs: number[] = [];
        for (let i = 0; i < 5; i++) {
          const t = performance.now();
          await matching(db, "a", def);
          runs.push(performance.now() - t);
        }
        return { first, runs };
      });
      const requests: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t = performance.now();
        await tenant(connect, "a", (db) => matching(db, "a", def));
        requests.push(performance.now() - t);
      }
      return { count: inside.first.count, member: inside.first.contacts[0]?.id, query: median(inside.runs), request: median(requests) };
    };

    say("Plan of the brief's segment (its count):\n" + (await planOf(brief)).join("\n"));
    const result = await measure(brief);
    say(`The brief's segment: ${result.count} people. Count and first page: ${result.query.toFixed(0)} ms in the database, ${result.request.toFixed(0)} ms as a request (medians of 5).`);
    for (const [label, def] of broader) {
      const b = await measure(def);
      say(`For the record, ${label}: ${b.count} people, ${b.query.toFixed(0)} ms in the database, ${b.request.toFixed(0)} ms as a request.`);
    }

    // One person's membership, as targeting asks on every message (inside one transaction).
    const member = result.member ?? "c1";
    const one = await tenant(connect, "a", async (db) => {
      await inSegment(db, "a", brief, member);
      const runs: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t = performance.now();
        assert.equal(await inSegment(db, "a", brief, member), true);
        runs.push(performance.now() - t);
      }
      return runs.sort((x, y) => x - y)[2];
    });
    say(`One person's membership: ${one.toFixed(1)} ms in the database (median of 5).`);

    mkdirSync("test-results", { recursive: true });
    writeFileSync("test-results/people-scale.txt", report.join("\n\n") + "\n");
    assert.ok(result.count > 0, "the segment finds people");
    assert.ok(result.query < LIMIT_MS && result.request < LIMIT_MS, `the brief's segment took ${result.query.toFixed(0)} ms (${result.request.toFixed(0)} ms as a request; limit ${LIMIT_MS} ms)`);
    assert.ok(one < 20, `one person's membership took ${one.toFixed(1)} ms`);
  } finally {
    await owner.end().catch(() => {});
    await pg.stop();
  }
});

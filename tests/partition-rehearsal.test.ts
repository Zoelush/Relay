import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { seedFoundation, getIdentity } from "../server/people";
import { command, timeline } from "../server/conversations";
import { erase, findSubject } from "../server/erasure";

/**
 * Phase 17 S3b's partitioning rehearsal (docs/SCALE_STEP4.md, docs/RUNBOOK.md; decision 19 of
 * docs/SCALE_PLAN.md): db/rehearsal/partition_conversation_parts.sql turns conversation parts into 16
 * hash partitions by workspace while the product keeps writing, and every rule the table kept still
 * holds afterwards: each workspace sees only its own parts, parts stay immutable, the other tables'
 * keys still point at them, and reads still take one partition's index. The way back
 * (unpartition_conversation_parts.sql) loses nothing written in between.
 */
const phases = async (file: string) =>
  (await readFile("db/rehearsal/" + file, "utf8"))
    .split(/^-- phase: /m)
    .slice(1)
    .map((block) => ({ name: block.split(/[\s(]/)[0], sql: block.slice(block.indexOf("\n") + 1) }));

test("the rehearsal: parts partitioned by workspace while writes go on, every rule kept, and the way back loses nothing", async () => {
  const db = await testDatabase();
  try {
    const conversations: Record<string, string> = {};
    const contacts: Record<string, string> = {};
    const reply = (w: string, text: string) =>
      tenant(db.connect, w, (sql) => command(sql, w, { type: "teammate", principal: "owner-" + w }, crypto.randomUUID(), { action: "reply", conversationId: conversations[w], text }));
    for (const w of ["a", "b"])
      await tenant(db.connect, w, async (sql) => {
        await seedFoundation(sql, w, "owner-" + w, { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(40)) });
        const person = await getIdentity(sql, w, "user", "account-" + w);
        contacts[w] = person.contactId;
        conversations[w] = String((await command(sql, w, { type: "contact", identityId: person.identityId, brandId: "default", verified: true }, crypto.randomUUID(), { action: "start", text: "Question in " + w })).conversationId);
      });
    const first = (await reply("a", "First answer")) as { partId: string };
    await tenant(db.connect, "a", (sql) => command(sql, "a", { type: "teammate", principal: "owner-a" }, crypto.randomUUID(), { action: "edit", conversationId: conversations.a, partId: first.partId, text: "First answer, edited" }));
    const count = async () => Number((await db.pg.query<{ n: number }>("SELECT count(*)::int AS n FROM conversation_parts")).rows[0].n);
    const before = await count();

    const steps = await phases("partition_conversation_parts.sql");
    assert.deepEqual(steps.map((s) => s.name), ["copy", "fill", "swap", "validate"]);
    for (const step of steps) {
      if (step.name === "swap") await db.pg.exec("BEGIN; " + step.sql + "; COMMIT");
      else await db.pg.exec(step.sql);
      // The product writes between the copy's set-up and the fill: the mirror carries it over.
      if (step.name === "copy") await reply("b", "Written during the copy");
    }

    // The table is partitioned, sixteen ways by workspace, and holds every part.
    const kind = async () => (await db.pg.query<{ relkind: string }>("SELECT relkind FROM pg_class WHERE relname='conversation_parts'")).rows[0].relkind;
    assert.equal(await kind(), "p");
    assert.equal(Number((await db.pg.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_inherits WHERE inhparent='conversation_parts'::regclass")).rows[0].n), 16);
    assert.equal(await count(), before + 1);

    // Each workspace sees only its own parts, through the table and through a partition read directly.
    const seen = async (w: string, from = "conversation_parts") => (await tenant(db.connect, w, (sql) => sql.query<{ workspace_id: string }>(`SELECT DISTINCT workspace_id FROM ${from}`))).rows.map((r) => r.workspace_id);
    assert.deepEqual(await seen("a"), ["a"]);
    assert.deepEqual(await seen("b"), ["b"]);
    const partitions = (await db.pg.query<{ relname: string }>("SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid=i.inhrelid WHERE i.inhparent='conversation_parts'::regclass")).rows.map((r) => r.relname);
    for (const p of partitions) for (const w of ["a", "b"]) assert(["[]", `["${w}"]`].includes(JSON.stringify(await seen(w, p).catch(() => []))), p);

    // The product carries on: a timeline reads, a reply writes (and raises its webhook), parts stay immutable.
    await reply("a", "After the switch");
    const parts = await tenant(db.connect, "a", (sql) => timeline(sql, "a", conversations.a, { type: "teammate", principal: "owner-a" }));
    assert(JSON.stringify(parts).includes("After the switch"));
    assert(JSON.stringify(parts).includes("First answer, edited"));
    await assert.rejects(tenant(db.connect, "a", (sql) => sql.query("UPDATE conversation_parts SET body='changed' WHERE workspace_id='a'")), /append-only/);
    // The other tables' keys hold: a search document can't name a part that doesn't exist.
    await assert.rejects(
      tenant(db.connect, "a", (sql) => sql.query("INSERT INTO conversation_search_documents(workspace_id,part_id,conversation_id,audience,document,revision) VALUES('a','no-such-part',$1,'public',to_tsvector('simple','x'),1)", [conversations.a])),
      /foreign key/,
    );
    const valid = (await db.pg.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_constraint WHERE confrelid='conversation_parts'::regclass AND contype='f' AND NOT convalidated")).rows[0].n;
    assert.equal(Number(valid), 0);

    // A conversation's timeline reads one partition, by its index.
    await db.pg.exec("SET enable_seqscan=off");
    const plan = (await db.pg.query<{ "QUERY PLAN": string }>(`EXPLAIN SELECT * FROM conversation_parts WHERE workspace_id='a' AND conversation_id='${conversations.a}' ORDER BY seq`)).rows.map((r) => r["QUERY PLAN"]).join("\n");
    await db.pg.exec("RESET enable_seqscan");
    assert.match(plan, /conversation_parts_h\d\d/);
    assert.equal((plan.match(/conversation_parts_h\d\d/g) ?? []).length > 0 && new Set(plan.match(/conversation_parts_h\d\d/g)).size, 1);
    assert.match(plan, /Index/);

    // Erasure still deletes a person's parts (the kept old table holds no key that would stop it).
    const partsOf = async (w: string) => Number((await db.pg.query<{ n: number }>("SELECT count(*)::int AS n FROM conversation_parts WHERE workspace_id=$1", [w])).rows[0].n);
    const erased = await partsOf("b");
    assert(erased > 0);
    const counts = await tenant(db.connect, "b", async (sql) => erase(sql, "b", (await findSubject(sql, "b", { contactId: contacts.b }))!));
    assert.equal(counts.conversation_parts, erased);
    assert.equal(await partsOf("b"), 0);

    // The way back keeps what was written since the switch, and drops what was erased since.
    for (const step of await phases("unpartition_conversation_parts.sql")) await db.pg.exec("BEGIN; " + step.sql + "; COMMIT");
    assert.equal(await kind(), "r");
    assert.equal(await count(), before + 2 - erased);
    assert.equal(await partsOf("b"), 0);
    assert.deepEqual(await seen("a"), ["a"]);
    await reply("a", "After the way back");
    await assert.rejects(tenant(db.connect, "a", (sql) => sql.query("DELETE FROM conversation_parts WHERE workspace_id='a'")), /append-only/);
    // And erasure works on the way back's side too.
    const back = await tenant(db.connect, "a", async (sql) => erase(sql, "a", (await findSubject(sql, "a", { contactId: contacts.a }))!));
    assert(back.conversation_parts > 0);
  } finally {
    await db.close();
  }
});

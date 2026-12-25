import test from "node:test";
import assert from "node:assert/strict";
import { tenant } from "../../server/db";
import { server } from "./server";
import { getIdentity, seedFoundation } from "../../server/people";
import { dueBanner } from "../../server/outbound";
import { seriesSweep } from "../../server/outbound-series";
import { checkEvent, recordEvent } from "../../server/events";
import { blankDefinition } from "../../lib/outbound";
import { blankSeries, messageDefinition, type MessageBlock, type SeriesDefinition } from "../../lib/series";

/**
 * Series under real concurrency (phase 13 O9a, docs/OUTBOUND_STEP15.md): sweeps, page views and goal
 * events for the same people at the same moment, each its own connection. Everyone enters once, takes
 * each step once, is sent each message at most once, and nobody past the goal has anything waiting.
 *
 * Run: npm run test:postgres
 */
const PEOPLE = 30;

test("real PostgreSQL: sweeps, page views and goal events at once: each person enters once, takes each step once, and gets each message once", async () => {
  const { pg, connect } = await server();
  const sql = async <T = any>(text: string, values: unknown[] = []) => tenant(connect, "a", async (db) => (await db.query<T>(text, values)).rows);
  try {
    await tenant(connect, "a", (db) => seedFoundation(db, "a", "owner-a", { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    await sql("UPDATE workspace_features SET enabled=true WHERE name IN ('segments_v1','outbound_v1','outbound_series_v1')");
    await sql("INSERT INTO subscription_types(workspace_id,id,name,consent,channel,created_by) VALUES('a','tips','Tips','opt_out','in_app','owner')");
    await sql("INSERT INTO outbound_settings(workspace_id,cap_count,cap_days,quiet_start,quiet_end) VALUES('a',50,7,'00:00','00:00')");
    const banner = (id: string, next: string): MessageBlock => ({ id, name: id, kind: "message", messageId: crypto.randomUUID(), type: "banner", content: { ...blankDefinition("banner", "owner").content, text: id }, subscriptionTypeId: "tips", sendTime: [], quietHours: false, giveUpDays: 7, next, notSeen: "" });
    const one = banner("one", "two");
    const two = banner("two", "exit");
    const def: SeriesDefinition = { ...blankSeries(), entry: { on: "audience", event: null, segmentId: null, rules: { match: "all", rules: [] } }, goal: { event: "bought", days: 7 }, start: "one", blocks: [one, two, { id: "exit", kind: "exit", name: "Exit" }] };
    await sql("INSERT INTO outbound_series(workspace_id,id,name,state,draft,live_version,created_by,updated_by) VALUES('a','s','S','live',$1,1,'owner','owner')", [JSON.stringify(def)]);
    await sql("INSERT INTO outbound_series_versions(workspace_id,series_id,version,definition,published_by) VALUES('a','s',1,$1,'owner')", [JSON.stringify(def)]);
    for (const b of [one, two]) {
      await sql("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,live_version,series_id,created_by,updated_by) VALUES('a',$1,'banner',$2,'live',$3,1,'s','owner','owner')", [b.messageId, b.id, JSON.stringify(messageDefinition(b))]);
      await sql("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) VALUES('a',$1,1,$2,'owner')", [b.messageId, JSON.stringify(messageDefinition(b))]);
    }
    const people: { identityId: string; contactId: string }[] = [];
    for (let p = 0; p < PEOPLE; p++) people.push(await tenant(connect, "a", (db) => getIdentity(db, "a", "anonymous", `device-${p}`)));

    const ctx = { pageUrl: "https://shop.test/", device: "desktop" as const, locale: "en" };
    const sweep = () => seriesSweep(connect, "a");
    const visit = (who: (typeof people)[number]) => tenant(connect, "a", (db) => dueBanner(db, "a", who, ctx));
    const buy = (who: (typeof people)[number]) => tenant(connect, "a", (db) => recordEvent(db, "a", who.contactId, checkEvent({ name: "bought" }), "api", crypto.randomUUID()));
    // Everyone enters, from four sweeps at once.
    await Promise.all([sweep(), sweep(), sweep(), sweep()]);
    // Two page views each, among sweeps; the first ten reach the goal meanwhile.
    await Promise.all([sweep(), ...people.slice(0, 15).flatMap((p) => [visit(p), visit(p)]), sweep(), ...people.slice(0, 10).map(buy), sweep()]);
    await Promise.all([...people.slice(15).flatMap((p) => [visit(p), visit(p)]), sweep(), sweep()]);
    await sweep();

    const members = await sql<{ contact_id: string; status: string; block_id: string; steps: number; kept: number }>("SELECT m.contact_id,m.status,m.block_id,m.steps,(SELECT count(*)::int FROM outbound_series_steps x WHERE x.member_id=m.id) AS kept FROM outbound_series_members m");
    assert.equal(members.length, PEOPLE, "everyone, once");
    for (const m of members) assert.equal(m.steps, m.kept, "each step is kept once");
    const bought = new Set(people.slice(0, 10).map((p) => p.contactId));
    for (const m of members) assert.deepEqual([m.status, m.status === "active" ? m.block_id : ""], bought.has(m.contact_id) ? ["left", ""] : ["active", "two"]);
    const twice = await sql("SELECT contact_id,message_id FROM outbound_entries GROUP BY contact_id,message_id HAVING count(*)>1");
    assert.deepEqual(twice, [], "no message twice");
    const waiting = await sql<{ contact_id: string }>("SELECT contact_id FROM outbound_entries WHERE status='pending'");
    assert.ok(!waiting.some((e) => bought.has(e.contact_id)), "nothing waits for someone past the goal");
    // Those who saw the first are asked for the second, once.
    assert.equal(waiting.length, PEOPLE - 10);
  } finally {
    await pg.stop();
  }
});

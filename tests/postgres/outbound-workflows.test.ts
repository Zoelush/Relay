import test from "node:test";
import assert from "node:assert/strict";
import { tenant } from "../../server/db";
import { server } from "./server";
import { getIdentity, seedFoundation } from "../../server/people";
import { startWorkflows } from "../../server/workflow-engine";
import type { Job } from "../../server/jobs";

/**
 * Conversations a workflow starts, under real concurrency (phase 13 O9b, docs/OUTBOUND_STEP16.md):
 * the same person's page visits at the same moment, each its own connection and with two workflows
 * that could start one. Everyone gets one conversation, one run and one outbound entry.
 *
 * Run: npm run test:postgres
 */
const PEOPLE = 20;

test("real PostgreSQL: page visits at once start one conversation each, by one workflow", async () => {
  const { pg, connect } = await server();
  const sql = async <T = any>(text: string, values: unknown[] = []) => tenant(connect, "a", async (db) => (await db.query<T>(text, values)).rows);
  try {
    await tenant(connect, "a", (db) => seedFoundation(db, "a", "owner-a", { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    await sql("UPDATE workspace_features SET enabled=true WHERE name IN ('segments_v1','outbound_v1','workflows_v1','outbound_workflows_v1')");
    await sql("INSERT INTO subscription_types(workspace_id,id,name,consent,channel,created_by) VALUES('a','tips','Tips','opt_out','in_app','owner')");
    await sql("INSERT INTO outbound_settings(workspace_id,cap_count,cap_days,quiet_start,quiet_end) VALUES('a',50,7,'00:00','00:00')");
    const def = {
      trigger: { type: "page_visit", options: { open: { subscriptionTypeId: "tips", quietHours: false, repeatDays: null } } },
      when: { match: "all", items: [] },
      paths: [{ id: "A", label: "", steps: [{ id: "s", type: "message", options: { text: "Hello" } }], next: { type: "end" } }],
    };
    for (const [i, id] of ["one", "two"].entries()) {
      await sql("INSERT INTO workflows(workspace_id,id,name,trigger,state,draft,live_version,priority,created_by,updated_by) VALUES('a',$1,$1,'page_visit','live',$2,1,$3,'owner','owner')", [id, JSON.stringify(def), i]);
      await sql("INSERT INTO workflow_versions(workspace_id,workflow_id,version,definition,published_by) VALUES('a',$1,1,$2,'owner')", [id, JSON.stringify(def)]);
    }
    const people: { identityId: string; contactId: string }[] = [];
    for (let p = 0; p < PEOPLE; p++) people.push(await tenant(connect, "a", (db) => getIdentity(db, "a", "anonymous", `device-${p}`)));
    const visit = (who: (typeof people)[number], n: number) =>
      startWorkflows(connect, {
        id: crypto.randomUUID(),
        workspace_id: "a",
        payload: { conversationId: null, person: { ...who, brandId: "default" }, trigger: "page_visit", options: { url: "https://shop.test/" }, partId: null, source: "customer", causedBy: null, key: `page:${n}` },
      } as unknown as Job);
    await Promise.all(people.flatMap((p) => [visit(p, 1), visit(p, 1), visit(p, 2), visit(p, 3)]));

    const talks = await sql<{ n: number }>("SELECT count(*)::int AS n FROM conversations GROUP BY primary_identity_id");
    assert.deepEqual(talks.map((x) => x.n), Array(PEOPLE).fill(1), "one conversation each");
    assert.deepEqual(await sql("SELECT workflow_id,status,count(*)::int AS n FROM workflow_runs WHERE status<>'skipped' GROUP BY 1,2"), [{ workflow_id: "one", status: "waiting", n: PEOPLE }], "the first in order, once each");
    assert.deepEqual(await sql("SELECT status,count(*)::int AS n FROM outbound_entries GROUP BY 1"), [{ status: "sent", n: PEOPLE }]);
    assert.equal((await sql("SELECT 1 FROM outbound_messages WHERE workflow_id IS NOT NULL")).length, 1, "one message for the workflow");
  } finally {
    await pg.stop();
  }
});

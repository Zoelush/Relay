import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { seedFoundation } from "../server/people";
import { acceptanceSizes, acceptanceWorkspace } from "../scripts/acceptance-workspace";

/**
 * Phase 17 S3a's index review (docs/SCALE.md, docs/SCALE_STEP3.md; decision 16 of
 * docs/SCALE_PLAN.md). Migration 0120 adds what the review found clearly pays, and each index
 * serves the query it was added for. The review itself (`npm run index:review`) runs on the
 * acceptance-size workspace, which is the same every time.
 */
const plan = async (db: Awaited<ReturnType<typeof testDatabase>>, text: string) =>
  (await db.pg.query<{ "QUERY PLAN": string }>("EXPLAIN " + text)).rows.map((r) => r["QUERY PLAN"]).join("\n");

const ADDED = {
  conversation_search_by_conversation: ["conversation_search_documents", "SELECT part_id FROM conversation_search_documents WHERE workspace_id='a' AND conversation_id='c1'"],
  inbox_filter_by_conversation: ["inbox_filter_members", "SELECT set_id FROM inbox_filter_members WHERE workspace_id='a' AND conversation_id='c1'"],
  conversation_snapshots_by_contact: ["conversation_snapshots", "SELECT conversation_id FROM conversation_snapshots WHERE workspace_id='a' AND contact_id='k1'"],
} as const;

test("0120: each index serves the lookup it was added for, and the rollback removes them all", async () => {
  const db = await testDatabase();
  try {
    await tenant(db.connect, "a", (q) => seedFoundation(q, "a", "owner-a", { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    const names = Object.keys(ADDED);
    const present = async () => (await db.pg.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE indexname=ANY($1) ORDER BY indexname", [names])).rows.map((r) => r.indexname);
    assert.deepEqual(await present(), [...names].sort());
    // Each is the one the planner takes for its lookup (erasure's, by conversation or by person).
    await db.pg.exec("SET enable_seqscan=off");
    for (const [name, [, lookup]] of Object.entries(ADDED)) assert.match(await plan(db, lookup), new RegExp(name), name);
    await db.pg.exec("RESET enable_seqscan");

    // Applying it again changes nothing; the rollback removes every one, and the tables' own indexes stay.
    await db.pg.exec(await readFile("db/postgres/0120_index_review.sql", "utf8"));
    await db.pg.exec(await readFile("db/rollback/0120_index_review.sql", "utf8"));
    assert.deepEqual(await present(), []);
    assert.deepEqual(
      (await db.pg.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE tablename='conversation_search_documents' ORDER BY indexname")).rows.map((r) => r.indexname),
      ["conversation_search_documents_pkey", "conversation_search_gin"],
    );
  } finally {
    await db.close();
  }
});

test("the acceptance-size workspace is the same every time, at any scale", () => {
  assert.deepEqual(acceptanceSizes(1), { conversations: 100_000, contacts: 25_000, companies: 2_500, tickets: 1_000, articles: 300, macros: 50 });
  assert.equal(acceptanceSizes(0.05).conversations, 5_000);
  const a = acceptanceWorkspace(0.002);
  const b = acceptanceWorkspace(0.002);
  assert.equal(a.conversations.length, 200);
  assert.deepEqual(a.conversations.slice(0, 5), b.conversations.slice(0, 5));
});

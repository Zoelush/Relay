import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { seedFoundation } from "../server/people";
import { OUTBOX_KEEP_DAYS, pruneOutbox } from "../server/outbox";

/**
 * Phase 17 S3b (docs/SCALE_STEP4.md, decision 20 of docs/SCALE_PLAN.md): the sweep removes outbox
 * rows published more than a week ago, whatever the retention policy, and never one still pending.
 */
const seed = (db: Awaited<ReturnType<typeof testDatabase>>, w: string) =>
  tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));

test("published outbox rows older than a week are pruned; pending and recent rows stay, and other workspaces are untouched", async () => {
  const db = await testDatabase();
  try {
    await seed(db, "a");
    await seed(db, "b");
    const add = (w: string, id: string, published: string | null, created = "now()") =>
      tenant(db.connect, w, (q) =>
        q.query(`INSERT INTO outbox(workspace_id,id,kind,resource_id,payload,published_at,created_at) VALUES($1,$2,'conversation','c1','{}',${published ?? "NULL"},${created})`, [w, id]),
      );
    await add("a", "old-published", "now()-interval '8 days'", "now()-interval '8 days'");
    await add("a", "old-pending", null, "now()-interval '30 days'");
    await add("a", "recent", "now()-interval '6 days'");
    await add("b", "b-old-published", "now()-interval '8 days'");
    assert.equal(OUTBOX_KEEP_DAYS, 7);

    assert.equal(await pruneOutbox(db.connect, "a"), 1);
    const left = async (w: string) => (await tenant(db.connect, w, (q) => q.query<{ id: string }>("SELECT id FROM outbox WHERE workspace_id=$1 AND id NOT LIKE '%:%' ORDER BY id", [w]))).rows.map((r) => r.id);
    assert.deepEqual(await left("a"), ["old-pending", "recent"]);
    assert.deepEqual(await left("b"), ["b-old-published"]);
    assert.equal(await pruneOutbox(db.connect, "a"), 0);
  } finally {
    await db.close();
  }
});

test("a large backlog is removed a batch at a time, oldest first", async () => {
  const db = await testDatabase();
  try {
    await seed(db, "a");
    await tenant(db.connect, "a", (q) =>
      q.query("INSERT INTO outbox(workspace_id,id,kind,resource_id,payload,published_at) SELECT 'a','p'||i,'conversation','c1','{}',now()-make_interval(days=>8,mins=>i) FROM generate_series(1,1500) i"),
    );
    assert.equal(await pruneOutbox(db.connect, "a"), 1000);
    // The oldest went first: what remains are the most recently published of the backlog.
    const r = (await tenant(db.connect, "a", (q) => q.query<{ n: number; max: number }>("SELECT count(*)::int AS n,max(substr(id,2)::int)::int AS max FROM outbox WHERE workspace_id='a' AND id LIKE 'p%'"))).rows[0];
    assert.deepEqual(r, { n: 500, max: 500 });
    assert.equal(await pruneOutbox(db.connect, "a"), 500);
  } finally {
    await db.close();
  }
});

test("0121: the prune finds published rows through its index; applying it again changes nothing, and the rollback removes it", async () => {
  const db = await testDatabase();
  try {
    const present = async () => (await db.pg.query("SELECT 1 FROM pg_indexes WHERE indexname='outbox_published'")).rows.length;
    assert.equal(await present(), 1);
    await db.pg.exec("SET enable_seqscan=off");
    const plan = (await db.pg.query<{ "QUERY PLAN": string }>("EXPLAIN SELECT id FROM outbox WHERE workspace_id='a' AND published_at IS NOT NULL AND published_at<now()-interval '7 days' ORDER BY published_at LIMIT 1000")).rows
      .map((r) => r["QUERY PLAN"])
      .join("\n");
    assert.match(plan, /outbox_published/);
    await db.pg.exec("RESET enable_seqscan");
    await db.pg.exec(await readFile("db/postgres/0121_outbox_published.sql", "utf8"));
    assert.equal(await present(), 1);
    await db.pg.exec(await readFile("db/rollback/0121_outbox_published.sql", "utf8"));
    assert.equal(await present(), 0);
    // The drain's own index stays.
    assert.equal((await db.pg.query("SELECT 1 FROM pg_indexes WHERE indexname='outbox_pending'")).rows.length, 1);
  } finally {
    await db.close();
  }
});

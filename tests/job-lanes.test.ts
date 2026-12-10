import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { seedFoundation } from "../server/people";
import { enqueueJob, runJob, waitingJobs, type JobHandler } from "../server/jobs";
import { BULK_PER_WORKSPACE, LANES, laneOf, turnOrder, YIELD_LIMIT_SECONDS, type Waiting } from "../server/job-lanes";
import { changeOutboundSettings, launchPace, OUTBOUND_CEILING } from "../server/outbound";

/**
 * Priority lanes and backpressure, S2 (docs/SCALE_STEP2.md, phase 17; decisions 7 to 12 of
 * docs/SCALE_PLAN.md). Every job kind has a lane; runners take interactive work first and
 * workspaces in turn; a bulk job gives way to fresh interactive work in its workspace (for at most
 * YIELD_LIMIT_SECONDS), and no workspace runs more than BULK_PER_WORKSPACE bulk jobs at once; a
 * step can hold the next back (outbound's pace). Measured under real concurrency in
 * tests/postgres/lanes.test.ts.
 */
test("every job kind that's enqueued or handled has a lane", async () => {
  const kinds = new Set<string>();
  const files = [...(await readdir("server")).map((f) => "server/" + f), "scripts/local-relay.ts", "workers/relay.ts"].filter((f) => f.endsWith(".ts"));
  for (const file of files) {
    const text = await readFile(file, "utf8");
    // enqueueJob(db, w, "kind" ...) and enqueueJob(db, w, cond ? "a" : "b" ...), over lines.
    for (const m of text.matchAll(/enqueueJob\(\s*[^,]+,\s*[^,]+,\s*([^{]*?)[,{]/g)) for (const k of m[1].matchAll(/"([a-z_]+(?:\.[a-z_]+)+)"/g)) kinds.add(k[1]);
    // Inserted directly ('inbox.views.project').
    for (const m of text.matchAll(/INSERT INTO jobs[^;]*?'([a-z_]+(?:\.[a-z_]+)+)'/g)) kinds.add(m[1]);
    // The runners' handlers.
    if (file.startsWith("scripts") || file.startsWith("workers")) {
      for (const m of text.matchAll(/handlers\["([a-z_.]+)"\]/g)) kinds.add(m[1]);
      for (const m of text.matchAll(/^\s+"([a-z_]+\.[a-z_.]+)": /gm)) kinds.add(m[1]);
    }
  }
  assert.ok(kinds.size > 40, `found ${kinds.size} kinds`);
  const missing = [...kinds].filter((k) => !(k in LANES));
  assert.deepEqual(missing, [], "each needs a lane in server/job-lanes.ts");
  // The migration gave waiting jobs the same lanes.
  const migration = await readFile("db/postgres/0119_job_lanes.sql", "utf8");
  // Kinds made after 0119 had no jobs waiting when it ran, so it never names them.
  const after0119 = new Set(["assignment.default"]);
  for (const [kind, lane] of Object.entries(LANES))
    if (lane !== "background" && !after0119.has(kind)) assert.match(migration, new RegExp(`lane='${lane}'[^;]*'${kind.replace(/\./g, "\\.")}'`), `${kind} is ${lane} in 0119`);
  assert.equal(laneOf("ai.reply"), "interactive");
  assert.equal(laneOf("import.run"), "bulk");
  assert.equal(laneOf("something.new"), "background");
});

test("turns: lane by lane, and workspaces in turn within a lane", () => {
  const at = (s: number) => new Date(Date.UTC(2026, 11, 3, 9, 0, s));
  const job = (workspace: string, id: string, lane: Waiting["lane"], s: number): Waiting => ({ workspace, id, kind: "k", lane, created_at: at(s) });
  const order = turnOrder([
    job("a", "a-bulk-1", "bulk", 0),
    job("a", "a-bulk-2", "bulk", 1),
    job("a", "a-bulk-3", "bulk", 2),
    job("b", "b-bulk-1", "bulk", 5),
    job("b", "b-bg-1", "background", 6),
    job("a", "a-int-1", "interactive", 9),
    job("b", "b-int-1", "interactive", 8),
  ]).map((j) => j.id);
  assert.deepEqual(order, ["b-int-1", "a-int-1", "b-bg-1", "a-bulk-1", "b-bulk-1", "a-bulk-2", "a-bulk-3"]);
});

test("giving way: bulk waits for fresh interactive work in its workspace, never for long, never for another's", async () => {
  const db = await testDatabase();
  const ran: string[] = [];
  const step: JobHandler = async (job) => {
    ran.push(job.kind);
    return { done: true, result: {} };
  };
  const handlers: Record<string, JobHandler> = { "import.run": step, "ai.reply": step, "webhooks.run": step, "analytics.project": step, "outbound.launch": step };
  const sql = <T = any>(text: string, values: unknown[] = [], w = "a") => tenant(db.connect, w, async (q) => (await q.query<T>(text, values)).rows);
  const enqueue = (kind: string, w = "a") => tenant(db.connect, w, (q) => enqueueJob(q, w, kind, {}, {}));
  try {
    for (const w of ["a", "b"]) await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    const bulk = await enqueue("import.run");
    assert.equal((await sql<{ lane: string }>("SELECT lane FROM jobs WHERE id=$1", [bulk]))[0].lane, "bulk", "enqueueJob sets the lane");

    // A customer's message waiting: the import gives way, and is told when to be offered again.
    const reply = await enqueue("ai.reply");
    const held = await runJob(db.connect, "a", bulk, handlers);
    assert.deepEqual([held.state, held.retry, "yielded" in held && held.yielded], ["queued", true, true]);
    assert.equal((await sql("SELECT attempts,yielded_at IS NOT NULL AS y FROM jobs WHERE id=$1", [bulk]))[0].y, true);
    assert.equal((await sql("SELECT attempts FROM jobs WHERE id=$1", [bulk]))[0].attempts, 0, "giving way uses no attempt");
    // Background work isn't held.
    const hook = await enqueue("webhooks.run");
    assert.equal((await runJob(db.connect, "a", hook, handlers)).state, "succeeded");
    // Another workspace's bulk work doesn't wait for a's customers.
    const theirs = await enqueue("analytics.project", "b");
    assert.equal((await runJob(db.connect, "b", theirs, handlers)).state, "succeeded");
    // The waiting list puts the reply first.
    assert.deepEqual(turnOrder(await waitingJobs(db.connect, "a")).map((j) => j.id), [reply, bulk]);
    // Once it's answered, the import runs.
    await runJob(db.connect, "a", reply, handlers);
    assert.equal((await runJob(db.connect, "a", bulk, handlers)).state, "succeeded");
    assert.equal((await sql("SELECT yielded_at FROM jobs WHERE id=$1", [bulk]))[0].yielded_at, null, "cleared when it ran");

    // Never for long: after YIELD_LIMIT_SECONDS of giving way it takes a step anyway.
    const patient = await enqueue("import.run");
    await enqueue("ai.reply");
    assert.equal((await runJob(db.connect, "a", patient, handlers)).state, "queued");
    await sql(`UPDATE jobs SET yielded_at=now()-interval '${YIELD_LIMIT_SECONDS + 1} seconds' WHERE id=$1`, [patient]);
    assert.equal((await runJob(db.connect, "a", patient, handlers)).state, "succeeded");
    // Work that has failed before (a delivery to a provider that's down) doesn't hold bulk work back.
    await sql("UPDATE jobs SET attempts=1 WHERE kind='ai.reply' AND state='queued'");
    assert.equal((await runJob(db.connect, "a", await enqueue("import.run"), handlers)).state, "succeeded");
    await sql("UPDATE jobs SET state='succeeded' WHERE kind='ai.reply'");

    // At most BULK_PER_WORKSPACE bulk jobs run at once in a workspace.
    const running = [];
    for (let i = 0; i < BULK_PER_WORKSPACE; i++) running.push(await enqueue("outbound.launch"));
    await sql("UPDATE jobs SET state='running',lease_until=now()+interval '1 minute' WHERE id=ANY($1)", [running]);
    const third = await enqueue("import.run");
    assert.equal((await runJob(db.connect, "a", third, handlers)).state, "queued", "a's turn is full");
    assert.equal((await runJob(db.connect, "b", await enqueue("import.run", "b"), handlers)).state, "succeeded", "b's isn't");
    await sql("UPDATE jobs SET state='succeeded',lease_until=NULL WHERE id=ANY($1)", [running]);
    assert.equal((await runJob(db.connect, "a", third, handlers)).state, "succeeded");

    // A step may hold the next back (`waitMs`): not offered, nor claimed, until then.
    const paced = await enqueue("outbound.launch");
    let steps = 0;
    const pacedHandlers = { "outbound.launch": async () => ({ done: ++steps >= 2, result: {}, waitMs: 60_000 }) };
    const first = await runJob(db.connect, "a", paced, pacedHandlers);
    assert.deepEqual([first.state, "waitMs" in first && first.waitMs], ["queued", 60_000]);
    assert.ok(!(await waitingJobs(db.connect, "a")).some((j) => j.id === paced), "not offered yet");
    const early = await runJob(db.connect, "a", paced, pacedHandlers);
    assert.equal(early.state, "queued");
    assert.ok("waitMs" in early && early.waitMs! > 55_000 && early.waitMs! <= 60_000, "told how long is left");
    assert.equal(steps, 1);
    await sql("UPDATE jobs SET not_before=now()-interval '1 second' WHERE id=$1", [paced]);
    assert.equal((await runJob(db.connect, "a", paced, pacedHandlers)).state, "succeeded");

    // The rollback.
    await db.pg.exec(await readFile("db/rollback/0119_job_lanes.sql", "utf8"));
    assert.equal((await sql("SELECT count(*)::int AS n FROM jobs"))[0].n > 0, true, "jobs stay");
  } finally {
    await db.close();
  }
});

test("outbound's pace: within the workspace's ceiling, slower while interactive work waits", async () => {
  assert.equal(launchPace(500, 6000, false), 5000, "500 people at 6,000 a minute: a step every 5 seconds");
  assert.equal(launchPace(500, 6000, true), 10_000, "twice as long while the inbox is busy");
  assert.equal(launchPace(100, 100, false), 60_000);
  assert.equal(launchPace(500, 60_000, false), 5000, "never faster than the ceiling");
  const db = await testDatabase();
  try {
    await tenant(db.connect, "a", (q) => seedFoundation(q, "a", "owner-a", { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    await tenant(db.connect, "a", (q) => q.query("UPDATE workspace_features SET enabled=true WHERE workspace_id='a' AND name IN ('segments_v1','outbound_v1')"));
    const base = { capCount: 3, capDays: 7, quietStart: "21:00", quietEnd: "08:00", timezone: "Europe/London" };
    const saved = (await tenant(db.connect, "a", (q) => changeOutboundSettings(q, "a", "owner-a", crypto.randomUUID(), { ...base, maxPerMinute: 1200 }))) as { settings: { maxPerMinute: number; ceiling: number } };
    assert.deepEqual([saved.settings.maxPerMinute, saved.settings.ceiling], [1200, OUTBOUND_CEILING]);
    // Left out by an older client: kept.
    const kept = (await tenant(db.connect, "a", (q) => changeOutboundSettings(q, "a", "owner-a", crypto.randomUUID(), base))) as { settings: { maxPerMinute: number } };
    assert.equal(kept.settings.maxPerMinute, 1200);
    for (const bad of [50, 6001, 1.5])
      await assert.rejects(
        tenant(db.connect, "a", (q) => changeOutboundSettings(q, "a", "owner-a", crypto.randomUUID(), { ...base, maxPerMinute: bad })),
        (e: any) => e.code === "INVALID_OUTBOUND" && /100 to 6,000 people a minute/.test(e.message),
      );
  } finally {
    await db.close();
  }
});

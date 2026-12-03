import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { tenant } from "../../server/db";
import { server } from "./server";
import { getIdentity, seedFoundation } from "../../server/people";
import { command } from "../../server/conversations";
import { enqueueJob, runJob, waitingJobs, type JobHandler } from "../../server/jobs";
import { turnOrder, type Lane } from "../../server/job-lanes";
import { launchJob } from "../../server/outbound";
import { projectJob } from "../../server/analytics";
import { changeImport, runImport, type ImportEnvironment } from "../../server/importer";
import { memoryVectorStore, testEmbedder } from "../../server/knowledge-index";
import { standInAnswerModel, standInReranker } from "../../server/ai-model";
import { runAiReply, type AiEnvironment } from "../../server/ai-agent";
import { blankDefinition, type OutboundDefinition } from "../../lib/outbound";
import { localAttachmentStorage } from "../../scripts/local-storage";
import { seedStandIn, startIntercomStandIn } from "../../scripts/local-intercom";

/**
 * Phase 17 S2's measurement (docs/SCALE_STEP2.md; decision 11 of docs/SCALE_PLAN.md), on real
 * PostgreSQL 17. A bulk burst — an Intercom import (with reporting's projection of what it brings)
 * and a large outbound launch in workspace a, another launch in workspace b — while customers write
 * in to both, each message queuing Zoe's reply. Four runners take work as the deployed queues do:
 * one interactive only, one interactive or background, two any lane.
 *
 * With lanes, interactive work's p95 wait (queued to started) stays under 2 seconds, and every bulk
 * job still finishes. The same burst with every job in one lane is measured for comparison (never
 * asserted). The report is written to `test-results/lanes.txt`.
 *
 * Run: npm run test:postgres
 */
const TOKEN = "bGFuZXMtbWVhc3VyZW1lbnQtdG9rZW4tMDAwMDAwMA==";
const CONVERSATIONS = 1200;
const AUDIENCE = { a: 4000, b: 2000 };
const ARRIVAL_MS = 200;

type Run = { waits: number[]; bulkMs: Record<string, number>; imported: number; entered: Record<string, number> };

async function burst(oneLane: boolean): Promise<Run> {
  const { pg, connect, analytics } = await server({
    analytics: true,
    // The baseline: every job in one lane, as before S2 (no order between lanes, nothing gives way).
    onCreate: oneLane
      ? async (owner) => {
          await owner.query(
            "CREATE FUNCTION one_lane() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN NEW.lane:='background'; RETURN NEW; END$$; CREATE TRIGGER one_lane BEFORE INSERT ON jobs FOR EACH ROW EXECUTE FUNCTION one_lane()",
          );
        }
      : undefined,
  });
  const data = seedStandIn({ contacts: 600, companies: 40, conversations: CONVERSATIONS });
  const standIn = await startIntercomStandIn({ token: TOKEN, data });
  const importEnv: ImportEnvironment = { key: "k".repeat(40), intercom: { baseUrl: standIn.baseUrl, policy: { allowHosts: [standIn.host] } }, storage: localAttachmentStorage().storage, downloads: { allowHosts: [standIn.host] } };
  const index = { embedders: [testEmbedder()], vectors: memoryVectorStore() };
  const ai: AiEnvironment = { model: standInAnswerModel(), rerank: standInReranker(), index };
  const sql = <T = any>(w: string, text: string, values: unknown[] = []) => tenant(connect, w, async (db) => (await db.query<T>(text, values)).rows);
  const run: Run = { waits: [], bulkMs: {}, imported: 0, entered: {} };
  try {
    for (const w of ["a", "b"]) {
      await tenant(connect, w, (db) => seedFoundation(db, w, "owner-" + w, { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('import_v1','knowledge_v1','knowledge_index_v1','ai_agent_v1','reports_v1','segments_v1','outbound_v1','tickets_v1','channels_v1','channel_email_v1')");
      // The audience: plain contacts, as the import of people would leave them.
      await sql(w, "INSERT INTO contacts(workspace_id,id,role,name,external_id,first_seen_at,last_seen_at) SELECT $1,'aud-'||g,'user','Person '||g,'aud-'||g,now(),now() FROM generate_series(1,$2) g", [w, AUDIENCE[w as "a" | "b"]]);
      const def: OutboundDefinition = {
        ...blankDefinition("chat", "owner"),
        content: { text: "Our new plans are here.", senderId: "owner" },
        audience: { segmentId: null, rules: { match: "all", rules: [] }, sendTime: [] },
        delivery: { mode: "once" },
        quietHours: false,
      };
      await sql(w, "INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,live_version,created_by,updated_by) VALUES($1,'launch','chat','Launch','live',$2,1,'owner','owner')", [w, JSON.stringify(def)]);
      await sql(w, "INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) VALUES($1,'launch',1,$2,'owner')", [w, JSON.stringify(def)]);
    }
    await sql("a", "INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) VALUES('a','owner','owner@example.test','x')");

    const handlers: Record<string, JobHandler> = {
      "ai.reply": (job) => runAiReply(connect, ai, job),
      "import.run": (job) => runImport(connect, importEnv, job),
      "outbound.launch": (job) => launchJob(connect, job),
      "analytics.project": (job) => projectJob(connect, { connect: analytics! }, job),
    };
    // How long each customer's message waited for Zoe's reply to start (queued to claimed).
    const timed: Record<string, JobHandler> = { ...handlers };
    timed["ai.reply"] = async (job) => {
      run.waits.push(Date.now() - new Date((job as unknown as { created_at: string }).created_at).getTime());
      return handlers["ai.reply"](job);
    };

    // The burst begins: the import, and both launches.
    const started = Date.now();
    const act = (p: Record<string, unknown>) => tenant(connect, "a", (db) => changeImport(db, "a", "owner-a", crypto.randomUUID(), p, importEnv)) as Promise<{ runId?: string }>;
    await act({ action: "connect", token: TOKEN, region: "us" });
    await act({ action: "start", mode: "import" });
    for (const w of ["a", "b"]) await tenant(connect, w, (db) => enqueueJob(db, w, "outbound.launch", { messageId: "launch", version: 1, occurrence: "once" }, {}));

    const bulkDone = async () => {
      const busy = await Promise.all(["a", "b"].map((w) => sql<{ n: number }>(w, "SELECT count(*)::int AS n FROM jobs WHERE kind IN ('import.run','outbound.launch','analytics.project') AND state IN ('queued','running')")));
      return busy.every(([r]) => r.n === 0);
    };
    let stop = false;
    let arriving = true;
    // Customers write in, alternating workspaces, until the bulk work is done.
    let n = 0;
    const arrivals = (async () => {
      while (arriving) {
        const w = n % 2 ? "b" : "a";
        await tenant(connect, w, async (db) => {
          const identity = await getIdentity(db, w, "anonymous", `customer-${++n}`);
          await command(db, w, { type: "contact", identityId: identity.identityId, brandId: "default" }, crypto.randomUUID(), { action: "start", text: "Where is my order?" });
        });
        await new Promise((r) => setTimeout(r, ARRIVAL_MS));
      }
    })();
    const inFlight = new Set<string>();
    const runner = async (lanes: Lane[] | "any") => {
      while (!stop) {
        const waiting = turnOrder([...(await waitingJobs(connect, "a")), ...(await waitingJobs(connect, "b"))]);
        let worked = false;
        for (const job of waiting) {
          if (inFlight.has(job.id) || (lanes !== "any" && !lanes.includes(job.lane))) continue;
          inFlight.add(job.id);
          try {
            const r = await runJob(connect, job.workspace, job.id, timed);
            // A step was taken (not held back by its pace or giving way, nor claimed by another runner).
            worked = "continued" in r || r.state === "succeeded" || r.state === "dead_letter" || (r.state === "queued" && !("waitMs" in r));
          } finally {
            inFlight.delete(job.id);
          }
          // Back to the top: whatever arrived meanwhile is taken in order.
          if (worked) break;
        }
        if (!worked) await new Promise((r) => setTimeout(r, 25));
      }
    };
    const runners = [runner(["interactive"]), runner(["interactive", "background"]), runner("any"), runner("any")];
    const deadline = started + 8 * 60_000;
    while (!(await bulkDone())) {
      assert.ok(Date.now() < deadline, "the bulk work finishes within 8 minutes");
      await new Promise((r) => setTimeout(r, 250));
    }
    run.bulkMs.all = Date.now() - started;
    arriving = false;
    await arrivals;
    // The last replies are answered before the runners stop.
    while ((await Promise.all(["a", "b"].map((w) => sql<{ n: number }>(w, "SELECT count(*)::int AS n FROM jobs WHERE kind='ai.reply' AND state IN ('queued','running')")))).some(([r]) => r.n > 0))
      await new Promise((r) => setTimeout(r, 100));
    stop = true;
    await Promise.all(runners);
    for (const w of ["a", "b"]) {
      // The audience is everyone there (the customers who wrote in and the imported people too): count the seeded ones.
      run.entered[w] = (await sql<{ n: number }>(w, "SELECT count(*)::int AS n FROM outbound_entries WHERE message_id='launch' AND contact_id LIKE 'aud-%'"))[0].n;
      run.bulkMs[`launch ${w}`] = (await sql<{ ms: number }>(w, "SELECT (extract(epoch FROM completed_at-created_at)*1000)::int AS ms FROM jobs WHERE kind='outbound.launch'"))[0].ms;
    }
    run.bulkMs["import a"] = (await sql<{ ms: number }>("a", "SELECT (extract(epoch FROM completed_at-created_at)*1000)::int AS ms FROM jobs WHERE kind='import.run'"))[0].ms;
    run.imported = (await sql<{ n: number }>("a", "SELECT count(*)::int AS n FROM conversations WHERE imported_from='intercom'"))[0].n;
    return run;
  } finally {
    await standIn.close();
    await pg.stop();
  }
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] ?? 0;
};

test("real PostgreSQL: during a bulk burst, interactive work's p95 wait stays under 2 seconds and the bulk work still finishes", async () => {
  const lanes = await burst(false);
  const before = await burst(true);
  const line = (name: string, r: Run) =>
    `${name}: ${r.waits.length} replies waited p50 ${pct(r.waits, 50)} ms, p95 ${pct(r.waits, 95)} ms, max ${pct(r.waits, 100)} ms; ` +
    `bulk done in ${(r.bulkMs.all / 1000).toFixed(1)} s (import ${(r.bulkMs["import a"] / 1000).toFixed(1)} s, launch a ${(r.bulkMs["launch a"] / 1000).toFixed(1)} s, launch b ${(r.bulkMs["launch b"] / 1000).toFixed(1)} s)`;
  const report = [
    `Phase 17 S2's measurement (${new Date().toISOString()}): an import of ${CONVERSATIONS} conversations with its projection, launches to ${AUDIENCE.a} and ${AUDIENCE.b} people, a customer message every ${ARRIVAL_MS} ms.`,
    line("With lanes", lanes),
    line("One lane (before S2)", before),
  ].join("\n");
  console.log(report);
  mkdirSync("test-results", { recursive: true });
  writeFileSync("test-results/lanes.txt", report + "\n");

  assert.ok(lanes.waits.length > 20, `${lanes.waits.length} replies measured`);
  assert.ok(pct(lanes.waits, 95) < 2000, `p95 ${pct(lanes.waits, 95)} ms`);
  // The bulk work finished, all of it.
  assert.equal(lanes.imported, CONVERSATIONS);
  assert.deepEqual(lanes.entered, { a: AUDIENCE.a, b: AUDIENCE.b });
});


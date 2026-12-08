import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { tenant } from "../server/db";
import { seedFoundation } from "../server/people";
import { runJob, waitingJobs, type JobHandler } from "../server/jobs";
import { changeImport, runImport, type ImportEnvironment } from "../server/importer";
import { handleApi, type ApiEnvironment } from "../server/api";
import { handleRest } from "../server/rest";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { changeDeveloperTokens } from "../server/developer";
import { projectJob } from "../server/analytics";
import { projectionJob, rebuildViews, scheduleInboxProjection } from "../server/inbox-views";
import { erase, findSubject } from "../server/erasure";
import { localAttachmentStorage } from "./local-storage";
import { startIntercomStandIn } from "./local-intercom";
import { ACCEPTANCE_TOKEN, acceptanceWorkspace } from "./acceptance-workspace";
import { server } from "../tests/postgres/server";

/**
 * Phase 17 S3a's index review (docs/SCALE_STEP3.md; decision 16 of docs/SCALE_PLAN.md).
 *
 * The acceptance-size workspace (100,000 conversations, 25,000 people) is built in a throwaway
 * PostgreSQL 17 through the real importer. A fixed workload then runs through Relay's real handlers:
 * - the inbox (first screen, views, lists, a conversation, its sidebar, search), as the owner;
 * - the public API (lists, search, a conversation);
 * - the messenger (a new customer boots, writes in, reads their conversations);
 * - teammates' replies, assignments and closes;
 * - the inbox's projection and reporting's projection.
 *
 * `pg_stat_statements` records every statement; `auto_explain` logs the plan of any slower than
 * 20 ms. When `db/postgres/0120_index_review.sql` exists it is held back, then applied, and the same
 * workload runs again, so each statement's time is compared before and after. `REVIEW_CHANGE` names
 * another change to apply between the two runs instead (S3b: `db/rehearsal/partition_conversation_parts.sql`);
 * a change in "-- phase:" blocks is applied one transaction a phase, and each phase is timed.
 *
 * Writes `test-results/index-review.txt` (the summary) and `test-results/index-review-plans.txt`
 * (the slow plans). `REVIEW_SCALE=0.1` builds a tenth of the workspace for a quick look;
 * `REVIEW_ROUNDS` sets the workload's length (default 150). Never part of the test suites.
 *
 * Run: npm run index:review
 */
const SCALE = Number(process.env.REVIEW_SCALE ?? 1);
const ROUNDS = Number(process.env.REVIEW_ROUNDS ?? 150);
const CANDIDATES = "0120_index_review.sql";
const CHANGE = process.env.REVIEW_CHANGE;
// Reporting's projection of the imported history: about 70 ms a conversation (measured at 5%, one
// transaction per conversation), so about two hours at full size. Projected below half size;
// otherwise skipped (REVIEW_HISTORY=project or skip to choose), and the workload's changes are
// projected either way.
const HISTORY = process.env.REVIEW_HISTORY ?? (SCALE < 0.5 ? "project" : "skip");
const W = "a";

type Statement = { queryid: string; query: string; calls: number; total_ms: number; mean_ms: number; rows: number; shared_read: number };

async function main() {
  const lines: string[] = [];
  const say = (line = "") => {
    lines.push(line);
    console.log(line);
  };
  const logs: string[] = [];
  const held = !CHANGE && existsSync("db/postgres/" + CANDIDATES);
  const changeName = CHANGE ? basename(CHANGE) : CANDIDATES;
  const changing = held || !!CHANGE;
  const { pg, connect, analytics } = await server({
    analytics: true,
    statements: { explainMs: 20, onLog: (line) => logs.push(line) },
    skip: held ? [CANDIDATES] : [],
  });
  const owner = pg.getPgClient("relay");
  await owner.connect();
  const sql = <T = any>(text: string, values: unknown[] = []) => tenant(connect, W, async (db) => (await db.query<T>(text, values)).rows);
  const data = acceptanceWorkspace(SCALE);
  const standIn = await startIntercomStandIn({ token: ACCEPTANCE_TOKEN, data });
  const importEnv: ImportEnvironment = { key: "k".repeat(40), intercom: { baseUrl: standIn.baseUrl, policy: { allowHosts: [standIn.host] } }, storage: localAttachmentStorage().storage, downloads: { allowHosts: [standIn.host] } };
  const env: ApiEnvironment = {
    connect,
    sessionSecret: "s".repeat(40),
    identityMaster: "m".repeat(40),
    bridgeSecret: "b".repeat(40),
    realtimeUrl: "wss://relay.test/realtime",
    storageTransport: "hyperdrive",
  };
  try {
    say(`Phase 17 S3a's index review, scale ${SCALE}: ${data.conversations.length} conversations, ${data.contacts.length} people; ${ROUNDS} workload rounds.`);
    /* ---- Build the workspace through the importer ------------------------------------------------- */
    const building = Date.now();
    await tenant(connect, W, (db) => seedFoundation(db, W, "owner-a", { origins: ["https://shop.test"], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    await sql(
      "UPDATE workspace_features SET enabled=true WHERE name IN ('import_v1','knowledge_v1','help_center_v1','tickets_v1','channels_v1','channel_email_v1','agent_inbox_views_v1','reports_v1','developer_api_v1','segments_v1')",
    );
    await sql("INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) VALUES('a','owner','owner@example.test','x')");
    const act = (p: Record<string, unknown>) => tenant(connect, W, (db) => changeImport(db, W, "owner-a", crypto.randomUUID(), p, importEnv)) as Promise<{ runId?: string }>;
    await act({ action: "connect", token: ACCEPTANCE_TOKEN, region: "us" });
    const { runId } = await act({ action: "start", mode: "import" });
    for (let steps = 0; ; steps++) {
      const [run] = await sql<{ status: string; job_id: string }>("SELECT status,job_id FROM import_runs WHERE id=$1", [runId]);
      if (run.status !== "running") break;
      await runJob(connect, W, run.job_id, { "import.run": (job) => runImport(connect, importEnv, job) });
      if (steps % 500 === 499) console.log(`  … building, ${steps + 1} steps, ${((Date.now() - building) / 60000).toFixed(1)} min`);
    }
    const handlers: Record<string, JobHandler> = {
      "inbox.views.rebuild": (job) => rebuildViews(connect, job),
      "inbox.views.project": (job) => projectionJob(connect, job, async () => {}),
      "analytics.project": (job) => projectJob(connect, { connect: analytics! }, job),
    };
    // Where the projections' time goes, by job kind (steps, ms).
    const spent = new Map<string, { steps: number; ms: number }>();
    const drain = async (kinds: string[]) => {
      for (let i = 0; i < 10_000; i++) {
        let t = Date.now();
        await scheduleInboxProjection(connect, W);
        const scheduling = spent.get("scheduling") ?? { steps: 0, ms: 0 };
        spent.set("scheduling", { steps: scheduling.steps + 1, ms: scheduling.ms + Date.now() - t });
        const next = (await waitingJobs(connect, W)).find((j) => kinds.includes(j.kind));
        if (!next) return;
        t = Date.now();
        await runJob(connect, W, next.id, handlers);
        const k = spent.get(next.kind) ?? { steps: 0, ms: 0 };
        spent.set(next.kind, { steps: k.steps + 1, ms: k.ms + Date.now() - t });
      }
    };
    const spending = () => [...spent].map(([kind, s]) => `${kind} ${s.steps} steps ${(s.ms / 1000).toFixed(1)} s`).join("; ");
    const counts0 = Date.now();
    const backfill = async () => {
      // The one-time backfills, before anything is measured: the built-in views, and reporting's
      // projection of everything the import brought.
      await agent("views", { action: "initialize" });
      if (HISTORY === "skip") {
        await sql("UPDATE jobs SET state='succeeded',completed_at=now() WHERE kind='analytics.project' AND state IN ('queued','running')");
        await tenant(analytics!, W, (db) =>
          db.query("INSERT INTO a_projection(workspace_id,watermark,changes_watermark) VALUES($1,now(),now()) ON CONFLICT(workspace_id) DO UPDATE SET watermark=now(),changes_watermark=now()", [W]),
        );
      }
      await drain(["inbox.views.rebuild", "inbox.views.project", "analytics.project"]);
    };
    const counts = (await sql<{ c: number; p: number; k: number }>("SELECT (SELECT count(*) FROM conversations)::int AS c,(SELECT count(*) FROM conversation_parts)::int AS p,(SELECT count(*) FROM contacts)::int AS k"))[0];
    say(`Built in ${((Date.now() - building) / 60000).toFixed(1)} min: ${counts.c} conversations, ${counts.p} parts, ${counts.k} people.`);

    /* ---- The workload, through Relay's own handlers ------------------------------------------------ */
    const agent = async (path: string, data?: unknown) => {
      const r = await bridgeAgentRequest(
        new Request("https://app.test/api/agent/" + path, {
          method: data === undefined ? "GET" : "POST",
          headers: { origin: "https://app.test", "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
          ...(data === undefined ? {} : { body: JSON.stringify(data) }),
        }),
        "owner-a",
        { RELAY_AGENT_INBOX_V1: "true", RELAY_STORAGE_AUTHORITY: "postgres", RELAY_API_ORIGIN: "https://relay.test", RELAY_WORKSPACE_ID: W, RELAY_BRIDGE_SECRET: env.bridgeSecret },
        (x) => handleApi(x, env),
      );
      return { status: r.status, body: (await r.json().catch(() => null)) as any };
    };
    const token = ((await tenant(connect, W, (db) => changeDeveloperTokens(db, W, "owner-a", { action: "create", name: "review", scopes: ["conversations.read", "contacts.personal_data", "conversations.reply", "conversations.assign"] }))) as { token: string }).token;
    const rest = async (method: string, path: string, body?: unknown) => {
      const r = await handleRest(new Request("http://api.test/rest" + path, { method, headers: { authorization: "Bearer " + token, "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, ...(body ? { body: JSON.stringify(body) } : {}) }), { connect });
      return { status: r.status, body: (await r.json().catch(() => null)) as any };
    };
    const messenger = async (path: string, token: string | null, data?: unknown) => {
      const r = await handleApi(
        new Request("https://relay.test/v1/messenger/" + path, {
          method: data === undefined ? "GET" : "POST",
          headers: { origin: "https://shop.test", "content-type": "application/json", "idempotency-key": crypto.randomUUID(), ...(token ? { authorization: "Bearer " + token } : {}) },
          ...(data === undefined ? {} : { body: JSON.stringify(data) }),
        }),
        env,
      );
      return { status: r.status, body: (await r.json().catch(() => null)) as any };
    };
    await owner.query("SELECT pg_stat_statements_reset()");
    await backfill();
    if (HISTORY === "skip") say("Reporting's projection of the imported history skipped (REVIEW_HISTORY=project to include it).");
    say(`Views initialised and reporting's projection caught up in ${((Date.now() - counts0) / 60000).toFixed(1)} min.`);
    say(`  by kind: ${spending()}.`);
    // Where the backfill's time went, in both databases (Relay's and reporting's store).
    say("  its statements, top 10 by total time (database, total ms / calls / mean ms):");
    for (const s of (
      await owner.query(
        `SELECT d.datname,s.query,s.calls::int,s.total_exec_time AS total_ms,s.mean_exec_time AS mean_ms FROM pg_stat_statements s JOIN pg_database d ON d.oid=s.dbid
         WHERE s.query !~* '^(BEGIN|COMMIT|ROLLBACK|SET|SELECT set_config|SELECT pg_stat)' ORDER BY s.total_exec_time DESC LIMIT 10`,
      )
    ).rows as { datname: string; query: string; calls: number; total_ms: number; mean_ms: number }[])
      say(`    ${s.datname.padEnd(10)} ${s.total_ms.toFixed(0).padStart(8)}  ${String(s.calls).padStart(7)}  ${s.mean_ms.toFixed(2).padStart(7)}  ${s.query.replace(/\s+/g, " ").slice(0, 200)}`);
    spent.clear();
    const views = new Map<string, string>(((await agent("views")).body?.views ?? []).map((v: { id: string; name: string; builtin?: string }) => [v.builtin ?? v.name.toLowerCase(), v.id]));
    const viewId = (name: string) => views.get(name) ?? [...views.entries()].find(([k]) => k.includes(name))?.[1] ?? name;
    // Conversations to open: open and closed, short and long (every hundredth has 200 parts).
    const ids = (await sql<{ id: string; status: string }>("SELECT id,status FROM conversations WHERE imported_from='intercom' ORDER BY id")).map((r) => r);
    const open = ids.filter((c) => c.status === "open");
    const pick = <T,>(list: T[], i: number) => list[(i * 7919) % list.length];
    const statuses = new Map<string, number>();
    const tally = (what: string, status: number) => statuses.set(`${what} ${status}`, (statuses.get(`${what} ${status}`) ?? 0) + 1);

    const workload = async () => {
      for (let i = 0; i < ROUNDS; i++) {
        const c = pick(ids, i + 1).id;
        const o = pick(open, i + 3).id;
        // The inbox: first screen, views and lists, one conversation and its sidebar, search.
        tally("agent inbox", (await agent("inbox")).status);
        tally("agent views", (await agent("views")).status);
        for (const [view, status] of [["all", "open"], ["mine", "open"], ["unassigned", "open"], ["all", "closed"], ["mine", "all"]])
          tally(`agent view-page ${view}/${status}`, (await agent("view-page?" + new URLSearchParams({ view: viewId(view), status }))).status);
        tally("agent history", (await agent("history?" + new URLSearchParams({ conversation: c }))).status);
        tally("agent context", (await agent("context?" + new URLSearchParams({ conversation: c }))).status);
        // The inbox's search is the list's own query.
        tally("agent search", (await agent("view-page?" + new URLSearchParams({ view: viewId("all"), status: "all", q: `order ${(i * 31) % data.conversations.length}` }))).status);
        tally("agent people", (await agent("people?" + new URLSearchParams({ q: `person ${i % 500}` }))).status);
        if (i % 5 === 0) tally("agent tickets", (await agent("tickets")).status);
        // The public API.
        tally("rest list", (await rest("GET", "/conversations?per_page=50")).status);
        tally("rest get", (await rest("GET", `/conversations/${c}`)).status);
        tally("rest search conversations", (await rest("POST", "/conversations/search", { query: { field: "status", operator: "=", value: "open" } })).status);
        tally("rest search contacts", (await rest("POST", "/contacts/search", { query: { field: "role", operator: "=", value: "user" } })).status);
        // A new customer in the messenger.
        const boot = await messenger("boot", null, { workspaceId: W, brandId: "default", deviceToken: `review-device-${i}-`.padEnd(48, "x"), pageUrl: "https://shop.test/" });
        tally("messenger boot", boot.status);
        if (boot.body?.token) {
          const started = await messenger("command", boot.body.token, { action: "start", text: `Hello, question ${i}` });
          tally("messenger start", started.status);
          tally("messenger conversations", (await messenger("conversations", boot.body.token)).status);
          if (started.body?.conversationId) tally("messenger history", (await messenger("history?" + new URLSearchParams({ conversation: started.body.conversationId }), boot.body.token)).status);
        }
        // Teammates at work: a reply, an assignment, a close.
        tally("agent reply", (await agent("command", { action: "reply", conversationId: o, text: `On it (${i}).` })).status);
        if (i % 3 === 0) tally("agent assign", (await agent("command", { action: "assign", conversationId: o, assigneeId: "owner" })).status);
        if (i % 4 === 0) tally("agent close", (await agent("command", { action: "close", conversationId: o })).status);
        // The projections keep up.
        if (i % 25 === 24) await drain(["inbox.views.project", "inbox.views.rebuild", "analytics.project"]);
      }
      await drain(["inbox.views.project", "inbox.views.rebuild", "analytics.project"]);
    };

    // People to erase, one in each run: those with the most conversations.
    const subjects = await sql<{ contact_id: string; n: number }>(
      "SELECT m.contact_id,count(*)::int AS n FROM conversations c JOIN identity_contact_mappings m ON m.workspace_id=c.workspace_id AND m.identity_id=c.primary_identity_id WHERE c.imported_from='intercom' GROUP BY m.contact_id ORDER BY n DESC,m.contact_id LIMIT 2",
    );
    const erasure = async (run: number) => {
      const subject = subjects[run];
      const t = Date.now();
      try {
        const counts = await tenant(connect, W, async (db) => erase(db, W, (await findSubject(db, W, { contactId: subject.contact_id }))!));
        say(`A person's erasure (${subject.n} conversations, ${Object.values(counts).reduce((a, b) => a + b, 0)} rows): ${Date.now() - t} ms.`);
      } catch (e) {
        say(`A person's erasure (${subject.n} conversations) failed after ${Date.now() - t} ms: ${(e as { code?: string }).code ?? e}`);
      }
    };
    let run = 0;

    const measure = async (label: string) => {
      await owner.query("ANALYZE");
      await owner.query("SELECT pg_stat_statements_reset()");
      const from = logs.length;
      const t = Date.now();
      await workload();
      const took = Date.now() - t;
      say();
      await erasure(run++);
      const statements = (
        await owner.query(
          `SELECT queryid::text,query,calls::int,total_exec_time AS total_ms,mean_exec_time AS mean_ms,rows::int,shared_blks_read::int AS shared_read
           FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname='relay') AND query !~* '^(BEGIN|COMMIT|ROLLBACK|SET|SELECT set_config|ANALYZE|SELECT pg_stat)'
           ORDER BY total_exec_time DESC`,
        )
      ).rows as Statement[];
      const plans = logs.slice(from).join("\n");
      say();
      say(`== ${label}: workload took ${(took / 1000).toFixed(1)} s; ${statements.length} distinct statements, ${statements.reduce((n, s) => n + s.calls, 0)} calls.`);
      say("Top 25 by total time (total ms / calls / mean ms / rows / blocks read):");
      for (const s of statements.slice(0, 25)) say(`  ${s.total_ms.toFixed(0).padStart(8)}  ${String(s.calls).padStart(6)}  ${s.mean_ms.toFixed(2).padStart(8)}  ${String(s.rows).padStart(8)}  ${String(s.shared_read).padStart(7)}  [${s.queryid}] ${s.query.replace(/\s+/g, " ").slice(0, 220)}`);
      say("Slowest by mean (at least 5 calls):");
      for (const s of statements.filter((s) => s.calls >= 5).sort((a, b) => b.mean_ms - a.mean_ms).slice(0, 15)) say(`  ${s.mean_ms.toFixed(2).padStart(8)} ms x ${String(s.calls).padStart(5)}  [${s.queryid}] ${s.query.replace(/\s+/g, " ").slice(0, 220)}`);
      return { statements, plans, took };
    };

    const before = await measure(changing ? "Before " + changeName : "As it stands");
    say();
    say("Request statuses: " + [...statuses].map(([k, n]) => `${k}: ${n}`).join("; "));
    say(`Projections during the workload: ${spending()}.`);
    mkdirSync("test-results", { recursive: true });
    writeFileSync("test-results/index-review-plans.txt", `== ${changing ? "Before " + changeName : "As it stands"}\n` + before.plans + "\n");
    if (changing) {
      const text = await readFile(CHANGE ?? "db/postgres/" + CANDIDATES, "utf8");
      const phases = text.includes("-- phase:")
        ? text.split(/^-- phase: /m).slice(1).map((block) => ({ name: block.split(/[\s(]/)[0], sql: block.slice(block.indexOf("\n") + 1) }))
        : [{ name: "", sql: text }];
      const applying = Date.now();
      say();
      for (const phase of phases) {
        const started = Date.now();
        await owner.query(phase.name ? "BEGIN;\n" + phase.sql + "\nCOMMIT;" : phase.sql);
        if (phase.name) say(`  ${changeName}, phase ${phase.name}: ${((Date.now() - started) / 1000).toFixed(2)} s.`);
      }
      say(`Applied ${changeName} in ${((Date.now() - applying) / 1000).toFixed(1)} s.`);
      statuses.clear();
      const after = await measure("After " + changeName);
      writeFileSync("test-results/index-review-plans.txt", `== Before ${changeName}\n${before.plans}\n\n== After ${changeName}\n${after.plans}\n`);
      // Each statement that mattered before, compared.
      const byId = new Map(after.statements.map((s) => [s.queryid, s]));
      say();
      say("Before and after, the statements that took the most time before (mean ms before -> after, calls):");
      for (const s of before.statements.slice(0, 30)) {
        const a = byId.get(s.queryid);
        say(`  ${s.mean_ms.toFixed(2).padStart(8)} -> ${a ? a.mean_ms.toFixed(2).padStart(8) : "     n/a"}  x ${String(s.calls).padStart(5)}  [${s.queryid}] ${s.query.replace(/\s+/g, " ").slice(0, 160)}`);
      }
      say(`Workload: ${(before.took / 1000).toFixed(1)} s -> ${(after.took / 1000).toFixed(1)} s.`);
    }
  } finally {
    writeFileSync(`test-results/index-review${SCALE === 1 ? "" : "-" + SCALE}.txt`, lines.join("\n") + "\n");
    await owner.end();
    await standIn.close();
    await pg.stop();
  }
}

await main();

import { mkdirSync, writeFileSync } from "node:fs";
import { tenant } from "../server/db";
import { seedFoundation } from "../server/people";
import { runJob } from "../server/jobs";
import { changeImport, readImport, runImport, type ImportEnvironment } from "../server/importer";
import { localAttachmentStorage } from "./local-storage";
import { startIntercomStandIn } from "./local-intercom";
import { ACCEPTANCE_TOKEN, acceptanceWorkspace } from "./acceptance-workspace";
import { server } from "../tests/postgres/server";

/**
 * Phase 17's acceptance run (docs/IMPORT_STEP5.md, I3b; decisions 21 and 22): a whole made-up
 * Intercom workspace imported into a throwaway PostgreSQL 17 through the importer's own job, as the
 * runtime role with row-level security on, then verified and timed.
 *
 * - 100,000 conversations (6 parts on average, one in a hundred with 200), 25,000 people, 2,500
 *   companies, 1,000 tickets, 300 articles in two languages, 50 macros, and small files on 1% of
 *   conversations.
 * - Each stage is timed; the run fails if anything doesn't add up, or if it takes over an hour.
 * - The report is printed and written to `test-results/import-acceptance.txt`.
 *
 * `npm run import:acceptance`. `IMPORT_SCALE=0.05` runs a twentieth of it (a trial, not the
 * acceptance). Never part of `npm test` or `npm run test:postgres` (decision 4).
 */
const SCALE = Number(process.env.IMPORT_SCALE ?? 1);
const LIMIT_MS = 60 * 60 * 1000;
const TOKEN = ACCEPTANCE_TOKEN;
const workspace = () => acceptanceWorkspace(SCALE);

async function main() {
  const lines: string[] = [];
  const say = (line: string) => {
    lines.push(line);
    console.log(line);
  };
  const generating = Date.now();
  const data = workspace();
  const parts = data.conversations.reduce((n, c) => n + c.parts.length + 1, 0);
  say(`Phase 17's acceptance run (I3b), scale ${SCALE}: ${data.conversations.length} conversations (${parts} parts), ${data.contacts.length} people, ${data.companies.length} companies, ${data.tickets.length} tickets, ${data.articles.length} articles, ${data.macros.length} macros.`);
  say(`Made-up workspace generated in ${((Date.now() - generating) / 1000).toFixed(1)} s.`);
  const { pg, connect } = await server();
  const standIn = await startIntercomStandIn({ token: TOKEN, data });
  const env: ImportEnvironment = { key: "k".repeat(40), intercom: { baseUrl: standIn.baseUrl, policy: { allowHosts: [standIn.host] } }, storage: localAttachmentStorage().storage, downloads: { allowHosts: [standIn.host] } };
  let failed = false;
  try {
    await tenant(connect, "a", (db) => seedFoundation(db, "a", "owner-a", { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    await tenant(connect, "a", async (db) => {
      await db.query("UPDATE workspace_features SET enabled=true WHERE name IN ('import_v1','knowledge_v1','help_center_v1','tickets_v1','channels_v1','channel_email_v1')");
      await db.query("INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) VALUES('a','owner','owner@example.test','x')");
    });
    const act = (p: Record<string, unknown>) => tenant(connect, "a", (db) => changeImport(db, "a", "owner-a", crypto.randomUUID(), p, env)) as Promise<{ runId?: string }>;
    await act({ action: "connect", token: TOKEN, region: "us" });
    const { runId } = await act({ action: "start", mode: "import" });
    const started = Date.now();
    const stages = new Map<string, number>();
    let steps = 0;
    for (;;) {
      const [run] = (await tenant(connect, "a", (db) => db.query<{ status: string; job_id: string; stage: string | null }>("SELECT status,job_id,checkpoint->>'stage' AS stage FROM import_runs WHERE id=$1", [runId]))).rows;
      if (run.status !== "running") break;
      const stage = run.stage ?? "admins";
      const t = Date.now();
      await runJob(connect, "a", run.job_id, { "import.run": (job) => runImport(connect, env, job) });
      stages.set(stage, (stages.get(stage) ?? 0) + Date.now() - t);
      if (++steps % 200 === 0) say(`  … ${steps} steps, ${stage}, ${((Date.now() - started) / 60000).toFixed(1)} min`);
    }
    const total = Date.now() - started;
    const done = (await tenant(connect, "a", (db) => readImport(db, "a", "owner-a"))).runs.find((r) => r.id === runId)!;
    say(`Run ${done.status} in ${(total / 60000).toFixed(1)} min over ${steps} steps (${standIn.requests()} requests to the stand-in).`);
    say("Time by stage:");
    for (const [stage, ms] of stages) say(`  ${stage.padEnd(14)} ${(ms / 1000).toFixed(1).padStart(8)} s`);
    say("Counts (read / added / matched / already / skipped / conflicts):");
    for (const [kind, c] of Object.entries(done.counts)) say(`  ${kind.padEnd(22)} ${[c.read, c.created, c.matched, c.already, c.skipped, c.conflicts].join(" / ")}`);
    // Verified against the database, not only the run's own counts.
    const count = async (sql: string) => Number((await tenant(connect, "a", (db) => db.query<{ n: number }>(sql))).rows[0].n);
    const checks: [string, number, number][] = [
      ["conversations (with tickets' own)", await count("SELECT count(*)::int AS n FROM conversations WHERE imported_from='intercom'"), data.conversations.length + data.tickets.length],
      ["conversations in the id map", await count("SELECT count(*)::int AS n FROM import_map WHERE object_type='conversation'"), data.conversations.length],
      ["people in the id map", await count("SELECT count(*)::int AS n FROM import_map WHERE object_type='contact'"), data.contacts.length],
      ["companies", await count("SELECT count(*)::int AS n FROM companies"), data.companies.length],
      ["tickets", await count("SELECT count(*)::int AS n FROM tickets"), data.tickets.length],
      ["articles", await count("SELECT count(*)::int AS n FROM knowledge_records WHERE source='article'"), data.articles.length],
      ["macros", await count("SELECT count(*)::int AS n FROM macros"), data.macros.length],
    ];
    say("Verified in the database (found / expected):");
    for (const [what, found, expected] of checks) {
      say(`  ${what.padEnd(34)} ${found} / ${expected}${found === expected ? "" : "  MISMATCH"}`);
      if (found !== expected) failed = true;
    }
    const customerParts = await count("SELECT count(*)::int AS n FROM conversation_parts p JOIN conversations c ON c.workspace_id=p.workspace_id AND c.id=p.conversation_id WHERE c.imported_from='intercom' AND p.kind IN ('customer_message','teammate_reply','internal_note')");
    say(`  messages, replies and notes stored: ${customerParts}`);
    say(`Discrepancies reported by the run: ${done.report.discrepancies?.length ? done.report.discrepancies.join("; ") : "none"}`);
    if (done.status !== "succeeded" || done.report.discrepancies?.length) failed = true;
    if (SCALE === 1 && total > LIMIT_MS) {
      say(`Over the hour (decision 22): ${(total / 60000).toFixed(1)} min.`);
      failed = true;
    }
    say(failed ? "FAILED" : SCALE === 1 ? "PASSED: the acceptance run." : `PASSED at scale ${SCALE} (a trial, not the acceptance).`);
  } finally {
    await standIn.close();
    await pg.stop();
    mkdirSync("test-results", { recursive: true });
    writeFileSync(`test-results/import-acceptance${SCALE === 1 ? "" : "-" + SCALE}.txt`, lines.join("\n") + "\n");
  }
  process.exit(failed ? 1 : 0);
}

void main();

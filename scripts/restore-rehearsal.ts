import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { tenant, type Connect } from "../server/db";
import { seedFoundation } from "../server/people";
import { runJob } from "../server/jobs";
import { changeImport, runImport, type ImportEnvironment } from "../server/importer";
import { localAttachmentStorage } from "./local-storage";
import { startIntercomStandIn } from "./local-intercom";
import { ACCEPTANCE_TOKEN, acceptanceWorkspace } from "./acceptance-workspace";
import { archiveFlags, baseBackup, directoryBytes, restoreCluster, workspaceChecksums } from "./restore-tools";
import { restoreWorkspace } from "./workspace-restore";
import { errorFingerprint } from "../server/api";
import { server } from "../tests/postgres/server";

/**
 * Phase 17 O3's restore rehearsal (docs/OBSERVABILITY_PLAN.md, decision 15; docs/OBSERVABILITY_STEP3.md).
 *
 * On a throwaway PostgreSQL 17 with WAL archiving on (`archive_timeout` 60 s, as recommended for
 * hosting), workspace a is built through the real importer at acceptance size (100,000
 * conversations) and workspace b beside it at a tenth. Then:
 *
 * 1. A base backup is taken while the server serves; a heartbeat row is written every 500 ms.
 * 2. At time T, a bad change lands in a: its conversations' tags are deleted and every open
 *    conversation is closed. Writes carry on in a and b.
 * 3. **Point-in-time recovery**: a second server is recovered from the backup and the archive to
 *    just before T, and a's and b's checksums are compared with those taken at T.
 * 4. **One workspace back**: from that copy into live, as `relay_restore`, undelete (the tags come
 *    back; the closed conversations stay closed), then replace (a is as it was at T; what came after
 *    is set aside). b is unchanged throughout, and no row of a points at a missing one.
 * 5. **Losing the server**: live is stopped as a crash would (immediate shutdown), and a new server is
 *    restored from the backup and everything archived. The heartbeat says how much was lost.
 *
 * Each recovery is timed against the targets in docs/RUNBOOK.md: back within an hour, at most five
 * minutes of writes lost. Writes `test-results/restore-rehearsal.txt`. `REHEARSAL_SCALE=0.05` for a
 * quick look. Never part of the test suites; keep the Mac awake and open while it runs.
 *
 * Run: npm run restore:rehearsal
 */

export type Built = { conversations: number; open: number; tagged: number };
/** A workspace built through the real importer, from the stand-in Intercom (never a real one). */
export async function buildWorkspace(connect: Connect, w: string, scale: number, progress?: (line: string) => void): Promise<Built> {
  const data = acceptanceWorkspace(scale);
  const standIn = await startIntercomStandIn({ token: ACCEPTANCE_TOKEN, data });
  const importEnv: ImportEnvironment = { key: "k".repeat(40), intercom: { baseUrl: standIn.baseUrl, policy: { allowHosts: [standIn.host] } }, storage: localAttachmentStorage().storage, downloads: { allowHosts: [standIn.host] } };
  const owner = `owner-${w}`;
  const sql = <T = Record<string, unknown>>(text: string, values: unknown[] = []) => tenant(connect, w, async (db) => (await db.query<T>(text, values)).rows);
  try {
    await tenant(connect, w, (db) => seedFoundation(db, w, owner, { origins: ["https://shop.test"], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    await sql("UPDATE workspace_features SET enabled=true WHERE name IN ('import_v1','knowledge_v1','help_center_v1','tickets_v1','channels_v1','channel_email_v1','segments_v1')");
    const act = (p: Record<string, unknown>) => tenant(connect, w, (db) => changeImport(db, w, owner, crypto.randomUUID(), p, importEnv)) as Promise<{ runId?: string }>;
    await act({ action: "connect", token: ACCEPTANCE_TOKEN, region: "us" });
    const { runId } = await act({ action: "start", mode: "import" });
    const started = Date.now();
    for (let steps = 0; ; steps++) {
      const [run] = await sql<{ status: string; job_id: string }>("SELECT status,job_id FROM import_runs WHERE id=$1", [runId]);
      if (run.status !== "running") break;
      await runJob(connect, w, run.job_id, { "import.run": (job) => runImport(connect, importEnv, job) });
      if (steps % 500 === 499) progress?.(`  … building ${w}, ${steps + 1} steps, ${((Date.now() - started) / 60000).toFixed(1)} min`);
    }
    return counts(connect, w);
  } finally {
    await standIn.close();
  }
}

export async function counts(connect: Connect, w: string): Promise<Built> {
  return tenant(connect, w, async (db) =>
    (
      await db.query<Built>(
        "SELECT (SELECT count(*) FROM conversations)::int AS conversations,(SELECT count(*) FROM conversations WHERE status='open')::int AS open,(SELECT count(*) FROM conversation_tags)::int AS tagged",
      )
    ).rows[0],
  );
}

/** The incident: a's conversations lose their tags and every open one is closed, as one bad change would. */
export async function badChange(connect: Connect, w: string) {
  return tenant(connect, w, async (db) => {
    const untagged = (await db.query("DELETE FROM conversation_tags WHERE workspace_id=$1", [w])) as unknown as { rowCount?: number };
    const closed = (await db.query("UPDATE conversations SET status='closed',updated_at=now() WHERE workspace_id=$1 AND status='open'", [w])) as unknown as { rowCount?: number };
    return { untagged: untagged.rowCount ?? 0, closed: closed.rowCount ?? 0 };
  });
}

/** Ordinary writes after the incident: a new conversation in the workspace. */
export async function laterWrite(connect: Connect, w: string, id: string) {
  await tenant(connect, w, (db) =>
    db.query(
      "INSERT INTO conversations(workspace_id,id,token_hash,name,email,title,created_at,updated_at) VALUES($1,$2,'x','Later','later@example.test','After the incident',now(),now())",
      [w, id],
    ),
  );
}

/** Finish the current WAL segment and wait until the archive has it. */
export async function archiveNow(owner: pg.Client) {
  const segment = (await owner.query<{ f: string }>("SELECT pg_walfile_name(pg_switch_wal()) AS f")).rows[0].f;
  for (let i = 0; i < 600; i++) {
    const last = (await owner.query<{ w: string | null }>("SELECT last_archived_wal AS w FROM pg_stat_archiver")).rows[0].w;
    if (last && last >= segment) return segment;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("The archive didn't receive the segment within a minute.");
}

/** The server goes away as a crash would: an immediate shutdown (SIGQUIT), nothing flushed or archived. */
export async function crash(embedded: unknown) {
  const child = (embedded as { process?: import("node:child_process").ChildProcess }).process;
  if (!child || child.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.kill("SIGQUIT");
  });
  (embedded as { process?: unknown }).process = undefined;
}

/** A row written every `everyMs` by the owner: the last one a restore brings back says how much was lost. */
export function heartbeat(owner: pg.Client, everyMs = 500) {
  let last = { n: 0, at: 0 };
  let stopped = false;
  let n = 0;
  const loop = (async () => {
    while (!stopped) {
      n++;
      try {
        await owner.query("INSERT INTO rehearsal_heartbeat(n,at) VALUES($1,clock_timestamp())", [n]);
        last = { n, at: Date.now() };
      } catch {
        return; // the server went away
      }
      await new Promise((r) => setTimeout(r, everyMs));
    }
  })();
  return {
    last: () => last,
    stop: async () => {
      stopped = true;
      await loop;
    },
  };
}

export async function applyRestoreRole(owner: pg.Client, password: string) {
  await owner.query(await readFile("db/roles/relay_restore.sql", "utf8"));
  await owner.query(`ALTER ROLE relay_restore LOGIN PASSWORD ${owner.escapeLiteral(password)}`);
}

export const sameSums = (a: Record<string, { rows: number; sum: string }>, b: Record<string, { rows: number; sum: string }>) =>
  Object.keys(a).filter((t) => a[t].rows !== b[t]?.rows || a[t].sum !== b[t]?.sum);

async function main() {
  const SCALE = Number(process.env.REHEARSAL_SCALE ?? 1);
  const lines: string[] = [];
  const say = (line = "") => {
    lines.push(line);
    console.log(line);
  };
  const minutes = (ms: number) => `${(ms / 60000).toFixed(1)} min`;
  const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  const work = mkdtempSync(join(tmpdir(), "relay-rehearsal-"));
  const archive = join(work, "archive");
  mkdirSync(archive);
  const live = await server({ postgresFlags: archiveFlags(archive, 60) });
  const ownerUrl = `postgres://postgres:postgres@127.0.0.1:${live.port}/relay`;
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  // The rehearsal crashes the server on purpose: a connection that drops is expected, not fatal.
  owner.on("error", () => {});
  const restoredServers: { stop: () => Promise<void> }[] = [];
  try {
    say(`Phase 17 O3's restore rehearsal, scale ${SCALE}, on PostgreSQL ${(await owner.query("SHOW server_version")).rows[0].server_version}; archive_timeout 60 s.`);
    let t = Date.now();
    const a0 = await buildWorkspace(live.connect, "a", SCALE, console.log);
    const b0 = await buildWorkspace(live.connect, "b", SCALE / 10, console.log);
    say(`Built a (${a0.conversations} conversations, ${a0.open} open, ${a0.tagged} tags on conversations) and b (${b0.conversations}) in ${minutes(Date.now() - t)}.`);
    const size = (await owner.query<{ s: string }>("SELECT pg_size_pretty(pg_database_size('relay')) AS s")).rows[0].s;
    say(`Database size ${size}.`);

    await owner.query("CREATE TABLE rehearsal_heartbeat(n bigint PRIMARY KEY, at timestamptz NOT NULL)");
    await applyRestoreRole(owner, "restore");
    const backupDir = join(work, "base");
    const backup = await baseBackup(owner, live.dataDir, backupDir);
    say(`Base backup taken while serving: ${seconds(backup.ms)}, ${(backup.bytes / 1024 / 1024).toFixed(0)} MB.`);
    const beatClient = new pg.Client({ connectionString: ownerUrl });
    await beatClient.connect();
    beatClient.on("error", () => {});
    const beat = heartbeat(beatClient);

    const atT = { a: await workspaceChecksums(owner, "a"), b: await workspaceChecksums(owner, "b") };
    const T = (await owner.query<{ t: string }>("SELECT clock_timestamp()::text AS t")).rows[0].t;
    await new Promise((r) => setTimeout(r, 1000));
    const bad = await badChange(live.connect, "a");
    say(`At ${T}: the bad change deleted ${bad.untagged} tags on conversations and closed ${bad.closed} open conversations in a.`);
    await laterWrite(live.connect, "a", "after-incident-a");
    await laterWrite(live.connect, "b", "after-incident-b");
    const bLive = await workspaceChecksums(owner, "b");
    t = Date.now();
    await archiveNow(owner);
    say(`The archive had everything past T after ${seconds(Date.now() - t)} (a segment switched by hand; otherwise archive_timeout's 60 s).`);

    /* ---- 2. Point-in-time recovery to just before T -------------------------------------------- */
    say();
    say("Point-in-time recovery to just before T:");
    const side = await restoreCluster({ backup: backupDir, archive, into: join(work, "side"), port: live.port + 1000, target: { time: T } });
    restoredServers.push(side);
    const sideOwner = new pg.Client({ connectionString: side.connectionString() });
    await sideOwner.connect();
    const sideSums = { a: await workspaceChecksums(sideOwner, "a"), b: await workspaceChecksums(sideOwner, "b") };
    await sideOwner.end();
    const pitrDiff = [...sameSums(atT.a, sideSums.a).map((x) => `a.${x}`), ...sameSums(atT.b, sideSums.b).map((x) => `b.${x}`)];
    say(`  Recovered in ${seconds(side.ms)} (copying the backup, replaying the archive to T, promoting).`);
    say(`  ${pitrDiff.length ? `MISMATCH in ${pitrDiff.join(", ")}` : `a and b match their state at T in every table (${Object.keys(atT.a).length} tables, counts and checksums).`}`);

    /* ---- 3. One workspace back, from the copy into live ---------------------------------------- */
    say();
    say("One workspace back, from the copy into live, as relay_restore:");
    const restoreUrl = `postgres://relay_restore:restore@127.0.0.1:${live.port}/relay`;
    const undelete = await restoreWorkspace({ from: side.connectionString(), to: restoreUrl, workspace: "a", mode: "undelete", operator: "rehearsal", copyAt: T });
    const afterUndelete = await counts(live.connect, "a");
    say(
      `  Undelete: ${seconds(undelete.ms)}; ${undelete.tables.reduce((s, x) => s + x.added, 0)} rows added (tags on conversations ${afterUndelete.tagged} of ${a0.tagged}); open conversations ${afterUndelete.open} (the ${bad.closed} the change closed stay closed: undelete changes nothing live).`,
    );
    const aside = join(work, "aside");
    const replace = await restoreWorkspace({ from: side.connectionString(), to: restoreUrl, workspace: "a", mode: "replace", aside, operator: "rehearsal", copyAt: T });
    const afterReplace = await counts(live.connect, "a");
    const replacedSums = await workspaceChecksums(owner, "a");
    const asideHasLater = readFileSync(join(aside, "conversations.jsonl"), "utf8").includes("after-incident-a");
    // The projections' dirty marks are set after the checks on purpose (the triggers were off), and the
    // tables never set back are compared with nothing.
    const notCompared = new Set([...replace.tables.filter((x) => x.action !== "restore").map((x) => x.table), "inbox_projection_dirty", "knowledge_index_dirty"]);
    const replaceDiff = sameSums(Object.fromEntries(Object.entries(atT.a).filter(([k]) => !notCompared.has(k))), replacedSums);
    say(
      `  Replace: ${seconds(replace.ms)}; ${replace.tables.reduce((s, x) => s + x.removed, 0)} live rows set aside, ${replace.tables.reduce((s, x) => s + x.added, 0)} written; open ${afterReplace.open} of ${a0.open}, tags ${afterReplace.tagged} of ${a0.tagged}; the conversation written after T is in the aside file: ${asideHasLater ? "yes" : "NO"}.`,
    );
    say(`  ${replaceDiff.length ? `MISMATCH with T in ${replaceDiff.join(", ")}` : "Every restored table of a matches T (the audit log, sessions, credentials and queues are kept live, by design)."}`);
    const bAfter = await workspaceChecksums(owner, "b");
    say(`  b unchanged by both restores: ${sameSums(bLive, bAfter).length ? "NO" : "yes"}; no row of a points at a missing row (checked before each commit).`);

    /* ---- 4. Losing the server ------------------------------------------------------------------- */
    say();
    say("Losing the server (an immediate shutdown, then a full restore from the backup and the archive):");
    // Where the archive stood at the crash: how many finished segments were still waiting to be copied.
    const archiver = (
      await owner.query<{ current: string; last: string | null; failed: number; ready: number }>(
        `SELECT pg_walfile_name(pg_current_wal_lsn()) AS current, last_archived_wal AS last, failed_count::int AS failed,
                (SELECT count(*)::int FROM pg_ls_archive_statusdir() WHERE name LIKE '%.ready') AS ready FROM pg_stat_archiver`,
      )
    ).rows[0];
    say(`  At the crash: writing segment ${archiver.current}, last archived ${archiver.last}, ${archiver.ready} segments waiting to be archived, ${archiver.failed} archive failures.`);
    const lostAt = Date.now();
    const lastWritten = beat.last();
    await crash(live.pg);
    await beat.stop();
    const full = await restoreCluster({ backup: backupDir, archive, into: join(work, "full"), port: live.port + 2000 });
    restoredServers.push(full);
    const fullOwner = new pg.Client({ connectionString: full.connectionString() });
    await fullOwner.connect();
    const lastRestored = (await fullOwner.query<{ n: string; at: Date }>("SELECT n::text AS n,at FROM rehearsal_heartbeat ORDER BY rehearsal_heartbeat.n DESC LIMIT 1")).rows[0];
    await fullOwner.end();
    const lostMs = lastWritten.at - new Date(lastRestored.at).getTime();
    say(`  Back in ${seconds(full.ms)} (${minutes(Date.now() - lostAt)} from the crash: the backup copied and the WAL since it replayed from an archive of ${(directoryBytes(archive) / 1024 / 1024).toFixed(0)} MB).`);
    say(`  Last heartbeat written ${lastWritten.n}, last restored ${lastRestored.n}: ${seconds(Math.max(0, lostMs))} of writes lost (archive_timeout bounds it at 60 s).`);
    say();
    const worst = Math.max(side.ms, full.ms, undelete.ms + replace.ms);
    say(`Targets: back within 1 hour (worst here ${minutes(worst)}), at most 5 minutes lost (here ${seconds(Math.max(0, lostMs))}).`);
    mkdirSync("test-results", { recursive: true });
    writeFileSync("test-results/restore-rehearsal.txt", lines.join("\n") + "\n");
    console.log("Written: test-results/restore-rehearsal.txt");
  } finally {
    for (const s of restoredServers) await s.stop().catch(() => {});
    await owner.end().catch(() => {});
    await crash(live.pg).catch(() => {});
    rmSync(work, { recursive: true, force: true });
    rmSync(live.dataDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    () => process.exit(0),
    (e) => {
      // The rehearsal's data is made up, but keep to the rule: never a raw error.
      console.error(`The rehearsal failed: ${JSON.stringify(errorFingerprint(e))}${e instanceof Error && /^(The |A )/.test(e.message) ? ` (${e.message.slice(0, 300)})` : ""}`);
      process.exit(1);
    },
  );
}

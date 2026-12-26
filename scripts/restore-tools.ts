import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import pg from "pg";
// The platform package embedded-postgres itself loads: the PostgreSQL 17 server binary.
import getBinaries from "../node_modules/embedded-postgres/dist/binary.js";

/**
 * Phase 17 O3 (docs/OBSERVABILITY_PLAN.md, decision 13; docs/OBSERVABILITY_STEP3.md): physical
 * backup and restore with the PostgreSQL server alone, the way `pg_basebackup` and a WAL archive work.
 *
 * - `archiveFlags` turns on WAL archiving (`archive_command` copies each finished segment and names it only
 *   once it's whole, so a restore never reads half a file; a segment is finished at least every
 *   `archive_timeout`).
 * - `baseBackup` is the low-level API: `pg_backup_start`, a copy of the data directory (less the
 *   live WAL and the postmaster's own files), `pg_backup_stop`, whose label is written into the copy.
 * - `restoreCluster` copies a base backup to a new directory, asks for recovery (`recovery.signal`,
 *   `restore_command` reading the archive, an optional target time) and starts it on its own port.
 *   It's ready once recovery ends and it's promoted; archiving stays off there.
 *
 * Used by `npm run restore:rehearsal` and `tests/postgres/restore.test.ts`; never by Relay itself.
 */
export const archiveFlags = (archive: string, timeoutSeconds = 60) => [
  "-c", "wal_level=replica",
  "-c", "archive_mode=on",
  "-c", `archive_command=test ! -f '${archive}/%f' && cp '%p' '${archive}/%f.part' && mv '${archive}/%f.part' '${archive}/%f'`,
  "-c", `archive_timeout=${timeoutSeconds}`,
];

export function directoryBytes(dir: string): number {
  let total = 0;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const s = statSync(p);
    total += s.isDirectory() ? directoryBytes(p) : s.size;
  }
  return total;
}

type Client = pg.Client;
/** A base backup of the running cluster at `dataDir`, into `dest`. The cluster keeps serving throughout. */
export async function baseBackup(owner: Client, dataDir: string, dest: string) {
  const started = Date.now();
  // The backup's session must stay the same from start to stop (the non-exclusive API).
  const startLsn = (await owner.query<{ lsn: string }>("SELECT pg_backup_start('relay-rehearsal', true) AS lsn")).rows[0].lsn;
  try {
    cpSync(dataDir, dest, {
      recursive: true,
      filter: (src) => {
        const rel = relative(dataDir, src);
        // The live WAL comes from the archive; the postmaster's files belong to the running server.
        if (rel.startsWith("pg_wal" + "/") || rel === "postmaster.pid" || rel === "postmaster.opts") return false;
        return !rel.startsWith("pg_replslot/") && !rel.startsWith("pg_stat_tmp/");
      },
    });
    mkdirSync(join(dest, "pg_wal"), { recursive: true });
  } finally {
    const stop = (await owner.query<{ lsn: string; labelfile: string; spcmapfile: string }>("SELECT lsn::text,labelfile,spcmapfile FROM pg_backup_stop(true)")).rows[0];
    writeFileSync(join(dest, "backup_label"), stop.labelfile);
    if (stop.spcmapfile) writeFileSync(join(dest, "tablespace_map"), stop.spcmapfile);
  }
  return { ms: Date.now() - started, bytes: directoryBytes(dest), startLsn };
}

export type Restored = { port: number; dir: string; ms: number; connectionString: (user?: string, password?: string) => string; stop: () => Promise<void>; log: string[] };
/**
 * A new cluster from a base backup and the archive: to its end (`target` omitted, a full restore) or to
 * just before `target.time` (point-in-time recovery, exclusive). Resolves once it accepts connections.
 */
export async function restoreCluster(options: { backup: string; archive: string; into: string; port: number; target?: { time: string } }): Promise<Restored> {
  const started = Date.now();
  cpSync(options.backup, options.into, { recursive: true });
  // PostgreSQL refuses a data directory others can read.
  chmodSync(options.into, 0o700);
  writeFileSync(join(options.into, "recovery.signal"), "");
  appendFileSync(
    join(options.into, "postgresql.auto.conf"),
    [
      "",
      `restore_command = 'cp ''${options.archive}/%f'' ''%p'''`,
      ...(options.target ? [`recovery_target_time = '${options.target.time}'`, "recovery_target_inclusive = off"] : []),
      "recovery_target_action = 'promote'",
      "",
    ].join("\n"),
  );
  const { postgres } = (await getBinaries()) as { postgres: string };
  const log: string[] = [];
  const child: ChildProcess = spawn(postgres, ["-D", options.into, "-p", String(options.port), "-c", "archive_mode=off", "-c", "listen_addresses=127.0.0.1", "-c", "unix_socket_directories="], {
    env: { ...process.env, LC_MESSAGES: "en_US.UTF-8" },
  });
  await new Promise<void>((resolve, reject) => {
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      log.push(text);
      if (process.env.RESTORE_DEBUG) process.stderr.write("[restored] " + text);
      if (text.includes("database system is ready to accept connections")) resolve();
    });
    child.on("close", (code) => reject(new Error(`The restored server stopped (${code}): ${log.join("").slice(-2000)}`)));
  });
  const stop = () =>
    new Promise<void>((resolve) => {
      if (child.exitCode !== null) return resolve();
      child.once("close", () => resolve());
      child.kill("SIGINT");
    });
  return {
    port: options.port,
    dir: options.into,
    ms: Date.now() - started,
    connectionString: (user = "postgres", password = "postgres") => `postgres://${user}:${password}@127.0.0.1:${options.port}/relay`,
    stop,
    log,
  };
}

/** Each table of the workspace: its row count and an order-independent checksum of its rows. */
export async function workspaceChecksums(client: Client, workspace: string, tables?: string[]) {
  const names =
    tables ??
    (
      await client.query<{ table_name: string }>(
        `SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema,table_name)
         WHERE c.table_schema='public' AND c.column_name='workspace_id' AND t.table_type='BASE TABLE' ORDER BY 1`,
      )
    ).rows.map((r) => r.table_name);
  const out: Record<string, { rows: number; sum: string }> = {};
  for (const t of names) {
    const r = (
      await client.query<{ rows: number; sum: string | null }>(
        `SELECT count(*)::int AS rows,sum(('x'||substr(md5(to_jsonb(x)::text),1,15))::bit(60)::bigint)::text AS sum FROM "${t}" x WHERE workspace_id=$1`,
        [workspace],
      )
    ).rows[0];
    out[t] = { rows: r.rows, sum: r.sum ?? "0" };
  }
  return out;
}

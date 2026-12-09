import { mkdtempSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import type { Connect } from "../../server/db";
import { hyperdriveConnection } from "../../server/postgres";

/**
 * A real PostgreSQL 17 server for the concurrency tests: every migration applied as the owner,
 * and a runtime role that can't bypass row-level security, reached through `pg` (the Hyperdrive
 * path). Each tenant transaction is its own connection, truly in parallel.
 */
export async function server(
  options: {
    analytics?: boolean;
    onCreate?: (owner: { query: (text: string) => Promise<unknown> }) => Promise<void>;
    /** Phase 17 S3a's index review: pg_stat_statements, and auto_explain's plans of statements slower than `explainMs`, to `onLog`. */
    statements?: { explainMs: number; onLog: (line: string) => void };
    /** Migrations held back, to be applied by the caller later (the review's before and after). */
    skip?: string[];
    /** More server settings (phase 17 O3's rehearsal turns on WAL archiving with `archiveFlags`). */
    postgresFlags?: string[];
  } = {},
) {
  const dataDir = mkdtempSync(join(tmpdir(), "relay-pg-"));
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: "postgres",
    password: "postgres",
    port: 55000 + Math.floor(Math.random() * 1000),
    persistent: false,
    onLog: options.statements ? (m: unknown) => options.statements!.onLog(String(m)) : () => {},
    postgresFlags: [
      ...(options.statements
        ? [
            "-c", "shared_preload_libraries=pg_stat_statements,auto_explain",
            "-c", "pg_stat_statements.track=all",
            "-c", `auto_explain.log_min_duration=${options.statements.explainMs}`,
            "-c", "auto_explain.log_analyze=on",
            "-c", "auto_explain.log_buffers=on",
            "-c", "auto_explain.log_nested_statements=on",
          ]
        : []),
      ...(options.postgresFlags ?? []),
    ],
  });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase("relay");
  const owner = pg.getPgClient("relay");
  await owner.connect();
  for (const file of (await readdir("db/postgres"))
    .filter((x) => x.endsWith(".sql") && !options.skip?.includes(x))
    .sort())
    await owner.query(await readFile("db/postgres/" + file, "utf8"));
  await owner.query(
    "CREATE ROLE relay_runtime LOGIN PASSWORD 'runtime' NOBYPASSRLS; GRANT USAGE ON SCHEMA public TO relay_runtime; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO relay_runtime;",
  );
  if (options.statements) await owner.query("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
  // A test may adjust the schema as the owner before the runtime role connects (lanes.test.ts's baseline).
  await options.onCreate?.(owner);
  await owner.end();
  // Reporting's store (phase 14), a separate database on the same server, when a test asks.
  let analytics: Connect | undefined;
  if (options.analytics) {
    await pg.createDatabase("analytics");
    const store = pg.getPgClient("analytics");
    await store.connect();
    for (const file of (await readdir("db/analytics")).filter((x) => x.endsWith(".sql")).sort()) await store.query(await readFile("db/analytics/" + file, "utf8"));
    await store.query("GRANT USAGE ON SCHEMA public TO relay_runtime; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO relay_runtime;");
    await store.end();
  }
  // 127.0.0.1, not localhost: on macOS, resolving localhost to IPv6 first occasionally stalled a
  // connection attempt until the 5-second connect timeout (about half the runs).
  const connect: Connect = hyperdriveConnection({
    connectionString: `postgres://relay_runtime:runtime@127.0.0.1:${(pg as unknown as { options: { port: number } }).options.port}/relay`,
  });
  const port = (pg as unknown as { options: { port: number } }).options.port;
  if (options.analytics) analytics = hyperdriveConnection({ connectionString: `postgres://relay_runtime:runtime@127.0.0.1:${port}/analytics` });
  return { pg, connect, analytics, port, dataDir };
}

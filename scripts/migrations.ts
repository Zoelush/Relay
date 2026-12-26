import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import type { Client } from "pg";

/**
 * The migrations, applied in order and once each, with a ledger that refuses one changed after it was
 * applied. Shared by `scripts/postgres-migrate.ts` and `npm run deploy` (docs/HOSTING_STEP1.md). The
 * analytical store (`db/analytics`) is a database of its own with its own ledger.
 */
export type MigrationState = { file: string; applied: boolean };
export async function migrate(client: Pick<Client, "query">, options: { directory?: string; through?: string; dryRun?: boolean; onApplied?: (file: string) => void } = {}): Promise<MigrationState[]> {
  const directory = options.directory ?? "db/postgres";
  // One at a time, whoever else is migrating.
  await client.query("SELECT pg_advisory_lock(hashtextextended('relay:schema',0))");
  try {
    if (!options.dryRun) {
      await client.query(
        "CREATE TABLE IF NOT EXISTS relay_schema_migrations(workspace_id text NOT NULL DEFAULT '__schema__',name text NOT NULL,checksum text NOT NULL,applied_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workspace_id,name)); ALTER TABLE relay_schema_migrations ENABLE ROW LEVEL SECURITY; ALTER TABLE relay_schema_migrations FORCE ROW LEVEL SECURITY;",
      );
      await client.query(
        "DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE tablename='relay_schema_migrations' AND policyname='tenant') THEN CREATE POLICY tenant ON relay_schema_migrations USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true)); END IF; END $$;",
      );
    }
    await client.query("SELECT set_config('relay.workspace_id','__schema__',false)");
    const ledger = (await client.query<{ there: boolean }>("SELECT to_regclass('public.relay_schema_migrations') IS NOT NULL AS there")).rows[0].there;
    const applied = new Map(
      ledger ? (await client.query<{ name: string; checksum: string }>("SELECT name,checksum FROM relay_schema_migrations WHERE workspace_id='__schema__'")).rows.map((r) => [r.name, r.checksum]) : [],
    );
    const files = (await readdir(directory)).filter((x) => x.endsWith(".sql")).sort();
    const through = !options.through || options.through === "latest" ? files.at(-1)! : options.through;
    if (!files.includes(through)) throw new Error("Unknown --through migration.");
    const states: MigrationState[] = [];
    for (const file of files) {
      const sql = await readFile(directory + "/" + file, "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      if (applied.has(file) && applied.get(file) !== checksum) throw new Error("An applied migration changed: " + file);
      if (options.dryRun || file > through || applied.has(file)) {
        states.push({ file, applied: applied.has(file) });
        continue;
      }
      await client.query("BEGIN");
      try {
        await client.query(sql);
        // A migration may set a tenant of its own while it runs.
        await client.query("SELECT set_config('relay.workspace_id','__schema__',false)");
        await client.query("INSERT INTO relay_schema_migrations(workspace_id,name,checksum) VALUES('__schema__',$1,$2)", [file, checksum]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
      states.push({ file, applied: true });
      options.onApplied?.(file);
    }
    return states;
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtextextended('relay:schema',0))").catch(() => undefined);
  }
}

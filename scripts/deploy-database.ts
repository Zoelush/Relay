import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Client } from "pg";
import { assertRuntimeRole } from "../server/postgres";
import { migrate } from "./migrations";

/**
 * A hosted database made ready for Relay (docs/HOSTING_STEP1.md): both schemas, and the one role the
 * Workers connect as. Run as the database's owner; rerunnable, and what every later deploy runs too.
 *
 * On Neon, roles made in its console bypass row-level security, which is what keeps workspaces apart.
 * So the runtime role is made here, in SQL, and `checkDatabase` proves it before anything uses it.
 */
export const RUNTIME_ROLE = "relay_runtime";
export const ANALYTICS_DATABASE = "relay_analytics";

/** The same server's other database. */
export const onDatabase = (url: string, database: string) => {
  const u = new URL(url);
  u.pathname = "/" + database;
  return u.href;
};
export async function connected<T>(url: string, work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 10000 });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

export async function prepareDatabase(ownerUrl: string, options: { password?: string; log?: (line: string) => void } = {}) {
  const log = options.log ?? (() => undefined);
  // Neon's pooled address shares sessions, so the migration lock wouldn't hold.
  if (new URL(ownerUrl).hostname.includes("-pooler.")) throw new Error("DATABASE_URL is the pooled address. Use the direct one (without \"-pooler\").");
  // Letters and digits only: it goes into an address, and into SQL that takes no parameters.
  const password = options.password ?? randomBytes(24).toString("hex");
  if (!/^[A-Za-z0-9]{16,}$/.test(password)) throw new Error("The runtime role's password should be at least 16 letters and digits.");
  await connected(ownerUrl, async (owner) => {
    const exists = (await owner.query("SELECT 1 FROM pg_roles WHERE rolname=$1", [RUNTIME_ROLE])).rows.length > 0;
    await owner.query(`${exists ? "ALTER" : "CREATE"} ROLE ${RUNTIME_ROLE} LOGIN PASSWORD '${password}' NOCREATEDB NOCREATEROLE${exists ? "" : " NOSUPERUSER NOBYPASSRLS"}`);
    log(exists ? "The runtime role was there; its password is the one kept." : "Made the runtime role.");
    if (!(await owner.query("SELECT 1 FROM pg_database WHERE datname=$1", [ANALYTICS_DATABASE])).rows.length) {
      await owner.query(`CREATE DATABASE ${ANALYTICS_DATABASE}`);
      log("Made the reporting database.");
    }
  });
  for (const [url, directory, what] of [
    [ownerUrl, "db/postgres", "Relay's database"],
    [onDatabase(ownerUrl, ANALYTICS_DATABASE), "db/analytics", "the reporting database"],
  ] as const)
    await connected(url, async (owner) => {
      let applied = 0;
      const states = await migrate(owner, { directory, onApplied: () => applied++ });
      // Row changes only: it can't change the schema, and what later migrations add is covered too.
      await owner.query(
        `GRANT USAGE ON SCHEMA public TO ${RUNTIME_ROLE};
         GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ${RUNTIME_ROLE};
         ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT,INSERT,UPDATE,DELETE ON TABLES TO ${RUNTIME_ROLE};
         GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO ${RUNTIME_ROLE};
         ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE ON SEQUENCES TO ${RUNTIME_ROLE};
         REVOKE ALL ON relay_schema_migrations FROM ${RUNTIME_ROLE};`,
      );
      log(`${what[0].toUpperCase() + what.slice(1)}: ${applied} migrations applied, ${states.length} in all.`);
    });
  // One workspace's restore needs a role that may switch triggers off, which some hosts refuse.
  const restore = await connected(ownerUrl, async (owner) => {
    await owner.query("BEGIN");
    try {
      await owner.query(await readFile("db/roles/relay_restore.sql", "utf8"));
      await owner.query("COMMIT");
      return true;
    } catch {
      await owner.query("ROLLBACK");
      return false;
    }
  });
  log(restore ? "Made the restore role." : "This host doesn't allow the restore role: one workspace can't be restored by itself here (RUNBOOK › Backups and restores).");
  const runtime = new URL(ownerUrl);
  runtime.username = RUNTIME_ROLE;
  runtime.password = password;
  return { runtimeUrl: runtime.href, restore };
}

/** What would make a database unsafe or unready, in plain words; empty when it's right. */
export async function checkDatabase(ownerUrl: string, runtimeUrl: string): Promise<string[]> {
  const problems: string[] = [];
  for (const [database, directory] of [[null, "db/postgres"], [ANALYTICS_DATABASE, "db/analytics"]] as const) {
    const of = (url: string) => (database ? onDatabase(url, database) : url);
    const what = database ? "The reporting database" : "Relay's database";
    await connected(of(ownerUrl), async (owner) => {
      const pending = (await migrate(owner, { directory, dryRun: true })).filter((x) => !x.applied);
      if (pending.length) problems.push(`${what} is missing ${pending.length} migrations, from ${pending[0].file}.`);
      const open = (
        await owner.query<{ relname: string }>(
          "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p') AND NOT (c.relrowsecurity AND c.relforcerowsecurity) ORDER BY 1",
        )
      ).rows;
      if (open.length) problems.push(`${what} has tables without row-level security: ${open.map((x) => x.relname).join(", ")}.`);
    });
    await connected(of(runtimeUrl), async (runtime) => {
      const role = (await runtime.query<{ role: string }>("SELECT current_user AS role")).rows[0].role;
      if (role !== RUNTIME_ROLE) problems.push(`The Workers would connect as ${role}, not ${RUNTIME_ROLE}.`);
      await assertRuntimeRole(runtime as never).catch(() => problems.push(`${what}: ${role} can bypass row-level security or owns the tables.`));
      const makes = (await runtime.query<{ can: boolean }>("SELECT has_schema_privilege('public','CREATE') AS can")).rows[0].can;
      const closed = (
        await runtime.query<{ relname: string }>(
          `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname<>'relay_schema_migrations' AND
             CASE WHEN c.relkind='S' THEN NOT has_sequence_privilege(c.oid,'USAGE') WHEN c.relkind IN ('r','p') THEN NOT has_table_privilege(c.oid,'SELECT') OR NOT has_table_privilege(c.oid,'INSERT') OR NOT has_table_privilege(c.oid,'UPDATE') OR NOT has_table_privilege(c.oid,'DELETE') ELSE false END ORDER BY 1`,
        )
      ).rows;
      if (closed.length) problems.push(`${what}: ${role} can't use ${closed.map((x) => x.relname).join(", ")}.`);
      if (makes) problems.push(`${what}: ${role} can change the schema.`);
    });
  }
  return problems;
}

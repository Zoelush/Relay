import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { recordAudit } from "../server/audit";
import type { Sql } from "../server/db";
import { errorFingerprint } from "../server/api";
import { workspaceChecksums } from "./restore-tools";

/**
 * Phase 17 O3 (docs/OBSERVABILITY_PLAN.md, decision 14; docs/OBSERVABILITY_STEP3.md): one workspace
 * put back from a point-in-time copy of the database, without touching any other.
 *
 * `from` is the copy (a cluster recovered to just before the incident, or a hosted branch); `to` is
 * the live database, reached as `relay_restore` (`db/roles/relay_restore.sql`), which can't bypass
 * row-level security: whatever this does, it can only see and write the one workspace.
 *
 * - **replace** sets the workspace's tables back to the copy. Every live row it removes is written
 *   to the aside folder first (one JSONL file a table), so nothing is lost for good.
 * - **undelete** only adds the copy's rows that are missing now; nothing live changes.
 *
 * Some tables are never set back (`LIVE_ONLY`): restoring them would sign someone in again, revive a
 * revoked key, or run or send something twice. The audit log is never set back either (`MERGED`): its
 * missing rows are added, none removed, and the restore is recorded there as the operator's.
 *
 * Everything happens in one transaction on the live side, with `session_replication_role = replica`
 * so no trigger fires (no webhook, no audit row per change, no foreign-key check mid-way). The
 * checks run before the commit, and any failure rolls the whole restore back:
 * - each restored table matches the copy (row count and an order-independent checksum) in replace,
 *   or grew by exactly what was added in undelete;
 * - `LIVE_ONLY` tables are unchanged;
 * - no row of the workspace points at a row that isn't there (every foreign key, checked in SQL).
 * Then the inbox's and the knowledge index's projections are marked dirty, since the triggers that
 * would have marked them were off.
 *
 * Run: npm run restore:workspace -- --from <url> --to <url> --workspace <id> --mode replace|undelete --aside <dir> --operator <name>
 */

/** Never restored, in either mode, with why. A test requires every credential-like table to be here. */
export const LIVE_ONLY: Record<string, string> = {
  jobs: "a restored job would run again",
  job_events: "the history of jobs that stay live",
  outbox: "live events already published",
  webhook_events: "a restored event would be delivered again",
  webhook_deliveries: "a restored delivery would be sent again",
  webhook_attempts: "the history of deliveries that stay live",
  idempotency_receipts: "what has been done stays recorded as done",
  teammate_sessions: "a signed-out session must not come back",
  messenger_sessions: "a signed-out session must not come back",
  portal_sessions: "a signed-out session must not come back",
  support_sessions: "a signed-out session must not come back",
  canvas_sessions: "a closed session must not come back",
  outbound_builder_sessions: "a builder link that was used or ended must not come back",
  teammate_credentials: "an old password must not come back",
  teammate_two_factor: "a replaced second factor must not come back",
  teammate_recovery_codes: "used or replaced codes must not come back",
  teammate_challenges: "a sign-in challenge is single-use",
  api_tokens: "a revoked token must not come back",
  oauth_codes: "a code is single-use",
  oauth_refresh_tokens: "a refresh token is single-use",
  oauth_grants: "a revoked grant must not come back",
  ai_connector_secrets: "a replaced secret must not come back",
  ai_connector_tokens: "a revoked token must not come back",
  identity_keys: "a rotated key must not come back",
  sso_connections: "single sign-on is a security setting, never changed silently",
  sso_domains: "single sign-on is a security setting, never changed silently",
  sso_identities: "who signs in as whom is never changed silently",
  sso_logins: "a login in flight is single-use",
  sso_role_mappings: "single sign-on is a security setting, never changed silently",
  support_grants: "a revoked grant must not come back",
  support_logins: "a login in flight is single-use",
  ops_logins: "the operations tenant's, never a workspace's",
  ops_sessions: "the operations tenant's, never a workspace's",
  signup_requests: "the sign-up tenant's, never a workspace's: a used link must not come back",
};
/** Restored by adding what's missing, never by removing, in both modes. */
export const MERGED: Record<string, string> = {
  audit_events: "the audit log is never set back: its missing rows are added and the restore is recorded",
};

export type Mode = "replace" | "undelete";
export type TablePlan = { table: string; columns: string[]; identity: boolean; action: "restore" | "merge" | "live" };
export type ForeignKey = { name: string; child: string; parent: string; childColumns: string[]; parentColumns: string[] };

export function actionOf(table: string): TablePlan["action"] {
  return table in LIVE_ONLY ? "live" : table in MERGED ? "merge" : "restore";
}

const q = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** The workspace's tables (those with a `workspace_id`), their writable columns and what a restore does with each. */
export async function restorePlan(client: Sql): Promise<TablePlan[]> {
  const rows = (
    await client.query<{ table_name: string; columns: string[]; identity: boolean }>(
      `SELECT c.table_name,
              array_agg(c.column_name::text ORDER BY c.ordinal_position) FILTER (WHERE c.is_generated='NEVER') AS columns,
              bool_or(c.is_identity='YES' AND c.identity_generation='ALWAYS') AS identity
         FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema,table_name)
        WHERE c.table_schema='public' AND t.table_type='BASE TABLE'
          AND c.table_name IN (SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='workspace_id')
        GROUP BY c.table_name ORDER BY c.table_name`,
    )
  ).rows;
  return rows.map((r) => ({ table: r.table_name, columns: r.columns, identity: r.identity, action: actionOf(r.table_name) }));
}

/** Every foreign key from one of the workspace's tables. */
export async function foreignKeys(client: Sql, tables: Set<string>): Promise<ForeignKey[]> {
  const rows = (
    await client.query<{ name: string; child: string; parent: string; child_columns: string[]; parent_columns: string[] }>(
      `SELECT con.conname AS name, ch.relname AS child, pa.relname AS parent,
              array(SELECT a.attname::text FROM unnest(con.conkey) WITH ORDINALITY k(n,i) JOIN pg_attribute a ON a.attrelid=con.conrelid AND a.attnum=k.n ORDER BY k.i) AS child_columns,
              array(SELECT a.attname::text FROM unnest(con.confkey) WITH ORDINALITY k(n,i) JOIN pg_attribute a ON a.attrelid=con.confrelid AND a.attnum=k.n ORDER BY k.i) AS parent_columns
         FROM pg_constraint con JOIN pg_class ch ON ch.oid=con.conrelid JOIN pg_class pa ON pa.oid=con.confrelid
         JOIN pg_namespace n ON n.oid=ch.relnamespace
        WHERE con.contype='f' AND n.nspname='public' ORDER BY 2,1`,
    )
  ).rows;
  return rows
    .filter((r) => tables.has(r.child))
    .map((r) => ({ name: r.name, child: r.child, parent: r.parent, childColumns: r.child_columns, parentColumns: r.parent_columns }));
}

/** The query counting the workspace's rows that point at a missing row (MATCH SIMPLE: a key with a null in it points at nothing). */
export function orphanQuery(fk: ForeignKey) {
  const notNull = fk.childColumns.map((c) => `c.${q(c)} IS NOT NULL`).join(" AND ");
  const join = fk.childColumns.map((c, i) => `p.${q(fk.parentColumns[i])}=c.${q(c)}`).join(" AND ");
  return `SELECT count(*)::int AS n FROM ${q(fk.child)} c WHERE c.workspace_id=$1 AND ${notNull} AND NOT EXISTS (SELECT 1 FROM ${q(fk.parent)} p WHERE ${join})`;
}

export async function countOrphans(client: Sql, workspace: string, fks: ForeignKey[]) {
  const found: { name: string; child: string; parent: string; rows: number }[] = [];
  for (const fk of fks) {
    const n = (await client.query<{ n: number }>(orphanQuery(fk), [workspace])).rows[0].n;
    if (n) found.push({ name: fk.name, child: fk.child, parent: fk.parent, rows: n });
  }
  return found;
}

/** Read a table's rows of the workspace in batches, through a cursor in the caller's transaction. */
async function eachBatch(client: pg.Client, table: string, workspace: string, size: number, onBatch: (rows: unknown[]) => Promise<void>) {
  const cursor = `restore_${table}`.slice(0, 60);
  await client.query(`DECLARE ${q(cursor)} NO SCROLL CURSOR FOR SELECT to_jsonb(x) AS r FROM ${q(table)} x WHERE workspace_id=${client.escapeLiteral(workspace)}`);
  try {
    for (;;) {
      const rows = (await client.query<{ r: unknown }>(`FETCH ${size} FROM ${q(cursor)}`)).rows;
      if (!rows.length) break;
      await onBatch(rows.map((x) => x.r));
    }
  } finally {
    await client.query(`CLOSE ${q(cursor)}`);
  }
}

function insertSql(plan: TablePlan, onConflict: boolean) {
  const cols = plan.columns.map(q).join(",");
  return `INSERT INTO ${q(plan.table)}(${cols}) ${plan.identity ? "OVERRIDING SYSTEM VALUE " : ""}SELECT ${cols} FROM jsonb_populate_recordset(null::${q(plan.table)},$1::jsonb)${onConflict ? " ON CONFLICT DO NOTHING" : ""}`;
}

/** A restore that can't start; its message names tables only, never a row. */
export class RestoreError extends Error {
  name = "RestoreError";
}
export class RestoreRefused extends Error {
  constructor(
    message: string,
    readonly report: RestoreReport,
  ) {
    super(message);
  }
}
export type RestoreReport = {
  workspace: string;
  mode: Mode;
  ms: number;
  committed: boolean;
  tables: { table: string; action: TablePlan["action"]; before: number; after: number; copy: number; added: number; removed: number; skipped: number }[];
  mismatches: string[];
  orphans: { name: string; child: string; parent: string; rows: number }[];
  aside?: string;
};

export async function restoreWorkspace(options: {
  from: string;
  to: string;
  workspace: string;
  mode: Mode;
  /** Where replace writes the live rows it removes. Required for replace. */
  aside?: string;
  /** Who is restoring: recorded in the audit log, as the directory review records its operator. */
  operator: string;
  /** Recorded with the restore: the time the copy was taken at, as the operator gave it. */
  copyAt?: string;
  batch?: number;
  /** Tests only: a change made inside the transaction, before the checks (to prove a failing check rolls back). */
  beforeChecks?: (live: pg.Client) => Promise<void>;
}): Promise<RestoreReport> {
  const started = Date.now();
  const { workspace: w, mode } = options;
  const size = options.batch ?? 2000;
  if (mode === "replace" && !options.aside) throw new RestoreError("A replace needs --aside: the folder the live rows it removes are written to.");
  const source = new pg.Client({ connectionString: options.from });
  const live = new pg.Client({ connectionString: options.to });
  await source.connect();
  await live.connect();
  const report: RestoreReport = { workspace: w, mode, ms: 0, committed: false, tables: [], mismatches: [], orphans: [] };
  try {
    // The copy, read as of one moment.
    await source.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await source.query("SELECT set_config('relay.workspace_id',$1,true)", [w]);
    await live.query("BEGIN");
    await live.query("SELECT set_config('relay.workspace_id',$1,true)", [w]);
    await live.query("SET LOCAL session_replication_role = replica");
    // A teammate's write to the workspace waits for the restore rather than interleaving with it.
    await live.query("SET LOCAL lock_timeout = '30s'");

    const sqlOf = (c: pg.Client) => c as unknown as Sql;
    const plans = await restorePlan(sqlOf(live));
    const copyPlans = new Map((await restorePlan(sqlOf(source))).map((p) => [p.table, p]));
    for (const p of plans) {
      const c = copyPlans.get(p.table);
      if (p.action !== "live" && (!c || c.columns.join() !== p.columns.join()))
        throw new RestoreError(`The copy's ${p.table} has different columns from live's: restore only from a copy at the same migration.`);
    }
    const tables = plans.map((p) => p.table);
    const copySums = await workspaceChecksums(source, w, tables);
    const beforeSums = await workspaceChecksums(live, w, tables);
    if (options.aside) {
      mkdirSync(options.aside, { recursive: true });
      report.aside = options.aside;
    }

    for (const p of plans) {
      const row = { table: p.table, action: p.action, before: beforeSums[p.table].rows, after: 0, copy: copySums[p.table].rows, added: 0, removed: 0, skipped: 0 };
      report.tables.push(row);
      if (p.action === "live") continue;
      const replacing = mode === "replace" && p.action === "restore";
      if (replacing && row.before) {
        const file = join(options.aside!, `${p.table}.jsonl`);
        writeFileSync(file, "");
        await eachBatch(live, p.table, w, size, async (rows) => appendFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n"));
        row.removed = (await live.query(`DELETE FROM ${q(p.table)} WHERE workspace_id=$1`, [w])).rowCount ?? 0;
      }
      const sql = insertSql(p, !replacing);
      await eachBatch(source, p.table, w, size, async (rows) => {
        const added = (await live.query(sql, [JSON.stringify(rows)])).rowCount ?? 0;
        row.added += added;
        row.skipped += rows.length - added;
      });
    }

    await options.beforeChecks?.(live);

    // The checks, before anything is committed.
    const afterSums = await workspaceChecksums(live, w, tables);
    for (const row of report.tables) {
      row.after = afterSums[row.table].rows;
      const replaced = mode === "replace" && row.action === "restore";
      if (row.action === "live") {
        if (afterSums[row.table].sum !== beforeSums[row.table].sum || row.after !== row.before) report.mismatches.push(`${row.table} changed, but is never restored`);
      } else if (replaced) {
        if (row.after !== row.copy || afterSums[row.table].sum !== copySums[row.table].sum) report.mismatches.push(`${row.table} doesn't match the copy (${row.after} rows, the copy ${row.copy})`);
      } else if (row.after !== row.before + row.added || row.added + row.skipped !== row.copy) {
        report.mismatches.push(`${row.table} has ${row.after} rows, expected ${row.before} + ${row.added} added`);
      }
    }
    report.orphans = await countOrphans(sqlOf(live), w, await foreignKeys(sqlOf(live), new Set(tables)));
    if (report.mismatches.length || report.orphans.length) {
      await live.query("ROLLBACK");
      report.ms = Date.now() - started;
      throw new RestoreRefused(
        `The restore was rolled back: ${[...report.mismatches, ...report.orphans.map((o) => `${o.rows} ${o.child} rows point at missing ${o.parent} (${o.name})`)].join("; ")}`,
        report,
      );
    }

    // Recorded as the operator's, as the directory review records its operator; then the projections are told.
    await live.query("SELECT set_config('relay.actor_name',$1,true), set_config('relay.actor_via','operator',true)", [`Relay restore: ${options.operator}`]);
    await recordAudit(
      live as unknown as Sql,
      w,
      "workspace.restored",
      { type: "workspace", id: w },
      { mode, copyAt: options.copyAt ?? null, added: report.tables.reduce((s, t) => s + t.added, 0), removed: report.tables.reduce((s, t) => s + t.removed, 0) },
    );
    await live.query(
      `INSERT INTO inbox_projection_dirty(workspace_id,conversation_id) SELECT workspace_id,id FROM conversations WHERE workspace_id=$1
       ON CONFLICT(workspace_id,conversation_id) DO UPDATE SET version=inbox_projection_dirty.version+1`,
      [w],
    );
    await live.query(
      `INSERT INTO knowledge_index_dirty(workspace_id,record_id) SELECT workspace_id,id FROM knowledge_records WHERE workspace_id=$1
       ON CONFLICT(workspace_id,record_id) DO UPDATE SET marked_at=clock_timestamp()`,
      [w],
    );
    await live.query("COMMIT");
    report.committed = true;
    if (options.aside) writeFileSync(join(options.aside, "restore.json"), JSON.stringify(report, null, 2));
    report.ms = Date.now() - started;
    return report;
  } catch (e) {
    await live.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    await source.query("ROLLBACK").catch(() => {});
    await source.end();
    await live.end();
  }
}

function args(argv: string[]) {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) out[argv[i].slice(2)] = argv[++i] ?? "";
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const a = args(process.argv.slice(2));
  const mode = a.mode as Mode;
  if (!a.from || !a.to || !a.workspace || !a.operator || (mode !== "replace" && mode !== "undelete")) {
    console.error("Usage: npm run restore:workspace -- --from <copy url> --to <live url, as relay_restore> --workspace <id> --mode replace|undelete --operator <name> [--aside <dir>] [--copy-at <time>]");
    process.exit(2);
  }
  restoreWorkspace({ from: a.from, to: a.to, workspace: a.workspace, mode, aside: a.aside, operator: a.operator, copyAt: a["copy-at"] }).then(
    (r) => {
      const changed = r.tables.filter((t) => t.added || t.removed);
      console.log(`Restored ${r.workspace} (${r.mode}) in ${(r.ms / 1000).toFixed(1)} s: ${changed.length} tables changed.`);
      for (const t of changed) console.log(`  ${t.table}: ${t.removed ? `${t.removed} set aside, ` : ""}${t.added} added${t.skipped ? `, ${t.skipped} already there` : ""}`);
      if (r.aside) console.log(`Aside: ${r.aside}`);
    },
    (e) => {
      if (e instanceof RestoreRefused || e instanceof RestoreError) console.error(e.message);
      // Never a raw error: a database's message can quote a row's values.
      else console.error(`The restore failed and was rolled back (${JSON.stringify(errorFingerprint(e))}).`);
      process.exit(1);
    },
  );
}

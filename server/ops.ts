import { tenant, type Connect, type Sql } from "./db";
import { enqueueJob } from "./jobs";
import { cappedSince } from "./signup";
import { BUCKETS, emptyWindows, evaluate, MINIMUM_VOLUME, OBJECTIVES, WINDOWS, type Counts, type Firing, type Signal, type Usual, type Windowed } from "./ops-rules";
// Each calls the other only at run time (status.ts reads the windows; this pushes after a check).
import { publishStatus } from "./status";
import type { StatusEnvironment } from "./status-client";

/**
 * Phase 17 O2 (docs/OBSERVABILITY_PLAN.md, decisions 9 to 12; docs/OBSERVABILITY_STEP2.md).
 *
 * - **The operations tenant** `relay-ops` holds the rollups, the alerts and staff's sessions, under the
 *   same row-level security as any workspace; nobody is a teammate there. Its workspace row is made on
 *   first use (`ensureOpsTenant`), since jobs, alert emails and the audit log refer to it.
 * - **Requests** are counted in memory by the API (`countRequest`, from `handleApi`) and added to their
 *   minute's rows about once a minute (`flushCounters`).
 * - **Records** give the rest: each sweep re-derives a workspace's last 16 minutes (`rollupWorkspace`),
 *   read in the workspace's own transaction and written in the operations tenant's, never in one
 *   statement. Re-deriving replaces a minute's row, so a record that finishes late is still counted.
 * - **The check** (`checkOperations`) runs once a minute, whichever sweep claims it: hours rolled up,
 *   old rows pruned, the rules evaluated (`server/ops-rules.ts`), alerts opened and resolved, and each
 *   opening and resolving emailed to the on-call address through `email.alert`.
 */
export const OPS_TENANT = "relay-ops";
/** Phase 17 L3a: after the minute's check, the snapshot for the status page (`server/status.ts`). */
export async function afterCheck(connect: Connect, env: OpsEnvironment = {}, now = Date.now()) {
  return publishStatus(connect, env.status, { now, minimumVolume: env.minimumVolume ?? MINIMUM_VOLUME });
}
export type OpsEnvironment = {
  /** Where alerts are emailed (`RELAY_ONCALL_EMAIL`); without it they're only on the page. */
  oncall?: string;
  /**
   * Phase 17 L4c (decision 46): a paging service's email integration (`RELAY_PAGER_EMAIL`), which
   * rings the on-call phone. Only an urgent alert's opening goes there; it resolves on the page and
   * by the on-call email, since a second email would open a second page.
   */
  pager?: string;
  /** Tests lower it; deployed it's `MINIMUM_VOLUME`. */
  minimumVolume?: number;
  /** How often this process writes its request counters (a minute unless a test asks). */
  flushEveryMs?: number;
  /** Phase 17 L1b: sign-up's daily cap while sign-up is on; the check alerts when it turns people away. */
  signupCap?: number;
  /** Phase 17 L3a: the status Worker, pushed a snapshot after each check and posted incidents from `/ops`. */
  status?: StatusEnvironment;
};
const MINUTES_KEPT_DAYS = 14;
const HOURS_KEPT_DAYS = 400;
const REDERIVE_MINUTES = 16;
const NORMAL_CHECKS_TO_RESOLVE = 2;
const inOps = <T>(connect: Connect, work: (db: Sql) => Promise<T>) => tenant(connect, OPS_TENANT, work);

const ensured = new WeakSet<Connect>();
/** The operations tenant's workspace row and the email channel its alerts need. Made once per database. */
export async function ensureOpsTenant(connect: Connect) {
  if (ensured.has(connect)) return;
  await inOps(connect, async (db) => {
    await db.query(
      `INSERT INTO workspace(id,workspace_id,owner_id,brand,greeting,color,availability) VALUES($1,$1,'relay','Relay operations','','#000000','offline') ON CONFLICT (id) DO NOTHING`,
      [OPS_TENANT],
    );
    await db.query(
      "INSERT INTO workspace_features(workspace_id,name,enabled) VALUES($1,'channels_v1',true),($1,'channel_email_v1',true) ON CONFLICT (workspace_id,name) DO UPDATE SET enabled=true",
      [OPS_TENANT],
    );
  });
  ensured.add(connect);
}

/* ------------------------------------------------------------------------------------------ */
/* Requests, counted in memory                                                                  */
/* ------------------------------------------------------------------------------------------ */
type Cell = { total: number; bad: number; under: number[] };
const counters = new Map<string, Cell>();
let lastFlush = Date.now();
const FLUSH_EVERY_MS = 60_000;
const minuteOf = (t: number) => new Date(Math.floor(t / 60_000) * 60_000).toISOString();

/** Which objective signals a request counts toward, by its method and path (never its content). */
export function requestSignals(method: string, path: string): ("message" | "inbox")[] {
  if (method === "POST" && path === "/v1/messenger/command") return ["message"];
  if (method === "GET" && (path === "/v1/agent/inbox" || path === "/v1/agent/view-page")) return ["inbox"];
  return [];
}
const SLOW_MS = { request: Infinity, message: 300, inbox: 1000 } as const;

/** One API request: its status and time, in this process's counters until the next flush. */
export function countRequest(method: string, path: string, status: number, ms: number, at = Date.now()) {
  for (const signal of ["request" as const, ...requestSignals(method, path)]) {
    const key = `${signal}|${minuteOf(at)}`;
    const c = counters.get(key) ?? { total: 0, bad: 0, under: BUCKETS.map(() => 0) };
    c.total++;
    if (status >= 500 || ms > SLOW_MS[signal]) c.bad++;
    BUCKETS.forEach((b, i) => {
      if (ms < b) c.under[i]++;
    });
    counters.set(key, c);
  }
}
export const flushDue = (now = Date.now(), everyMs = FLUSH_EVERY_MS) => counters.size > 0 && now - lastFlush >= everyMs;

/** Adds what this process counted to the minutes' rows (added, never replaced: many processes count). */
export async function flushCounters(connect: Connect, now = Date.now()) {
  lastFlush = now;
  if (!counters.size) return 0;
  const rows = [...counters.entries()];
  counters.clear();
  try {
    await ensureOpsTenant(connect);
    await inOps(connect, async (db) => {
      for (const [key, c] of rows) {
        const [signal, minute] = key.split("|");
        await db.query(
          `INSERT INTO ops_minutes(workspace_id,signal,subject,minute,total,bad,under_100,under_300,under_1000,under_2000,under_5000)
           VALUES($1,$2,'',$3,$4,$5,$6,$7,$8,$9,$10)
           ON CONFLICT (workspace_id,signal,subject,minute) DO UPDATE SET total=ops_minutes.total+EXCLUDED.total,bad=ops_minutes.bad+EXCLUDED.bad,
             under_100=ops_minutes.under_100+EXCLUDED.under_100,under_300=ops_minutes.under_300+EXCLUDED.under_300,under_1000=ops_minutes.under_1000+EXCLUDED.under_1000,
             under_2000=ops_minutes.under_2000+EXCLUDED.under_2000,under_5000=ops_minutes.under_5000+EXCLUDED.under_5000,updated_at=now()`,
          [OPS_TENANT, signal, minute, c.total, c.bad, ...c.under],
        );
      }
    });
  } catch {
    // Counts that couldn't be written go back, to be added at the next flush.
    for (const [key, c] of rows) {
      const now = counters.get(key);
      if (now) {
        now.total += c.total;
        now.bad += c.bad;
        now.under = now.under.map((n, i) => n + c.under[i]);
      } else counters.set(key, c);
    }
    return 0;
  }
  return rows.length;
}

/* ------------------------------------------------------------------------------------------ */
/* Records, re-derived by the sweep                                                             */
/* ------------------------------------------------------------------------------------------ */
type Row = { signal: Signal; minute: Date | string; total: number; bad: number; u100: number; u300: number; u1000: number; u2000: number; u5000: number };
const buckets = (ms: string) => BUCKETS.map((b) => `count(*) FILTER (WHERE ${ms}<${b})::int AS u${b}`).join(",");
const zeros = BUCKETS.map((b) => `0 AS u${b}`).join(",");
/**
 * Each query reads one index range of one table for one workspace (migration 0123's indexes, and
 * 0121's and 0094's), from the start of the window.
 */
export const RECORD_QUERIES: { signal: Signal; sql: string }[] = [
  {
    signal: "live",
    sql: `SELECT 'live' AS signal,date_trunc('minute',published_at) AS minute,count(*)::int AS total,
            count(*) FILTER (WHERE published_at-created_at>interval '1 second')::int AS bad,${buckets("extract(epoch FROM published_at-created_at)*1000")}
          FROM outbox WHERE workspace_id=$1 AND published_at IS NOT NULL AND published_at>=$2 GROUP BY 2`,
  },
  {
    signal: "zoe",
    sql: `SELECT 'zoe' AS signal,date_trunc('minute',created_at) AS minute,count(*)::int AS total,
            count(*) FILTER (WHERE COALESCE(started_at,now())-created_at>interval '2 seconds')::int AS bad,${buckets("extract(epoch FROM COALESCE(started_at,now()+interval '1 hour')-created_at)*1000")}
          FROM jobs WHERE workspace_id=$1 AND kind='ai.reply' AND created_at>=$2 GROUP BY 2`,
  },
  {
    signal: "delivery",
    sql: `SELECT 'delivery' AS signal,date_trunc('minute',created_at) AS minute,count(*)::int AS total,count(*) FILTER (WHERE status='failed')::int AS bad,${zeros}
          FROM channel_deliveries WHERE workspace_id=$1 AND status IN ('sent','delivered','read','failed') AND created_at>=$2 GROUP BY 2`,
  },
  {
    signal: "webhook",
    sql: `SELECT 'webhook' AS signal,date_trunc('minute',attempted_at) AS minute,count(*)::int AS total,
            count(*) FILTER (WHERE error<>'' OR status_code IS NULL)::int AS bad,${buckets("duration_ms")}
          FROM webhook_attempts WHERE workspace_id=$1 AND attempted_at>=$2 GROUP BY 2`,
  },
  {
    signal: "handover",
    sql: `SELECT 'handover' AS signal,date_trunc('minute',created_at) AS minute,count(*) FILTER (WHERE outcome<>'skipped')::int AS total,
            count(*) FILTER (WHERE outcome='escalated')::int AS bad,${zeros}
          FROM ai_answers WHERE workspace_id=$1 AND created_at>=$2 GROUP BY 2`,
  },
  {
    signal: "outbound",
    sql: `SELECT 'outbound' AS signal,date_trunc('minute',COALESCE(entered_at,created_at)) AS minute,count(*)::int AS total,0 AS bad,${zeros}
          FROM outbound_entries WHERE workspace_id=$1 AND status='sent' AND COALESCE(entered_at,created_at)>=$2 GROUP BY 2`,
  },
];

const lastRollup = new Map<string, number>();
/**
 * One workspace's last 16 minutes, from its records. At most once per `everyMs` per workspace in this
 * process (the Worker's sweep comes once a minute; the local relay's every second).
 */
export async function rollupWorkspace(connect: Connect, w: string, options: { now?: number; everyMs?: number } = {}) {
  const now = options.now ?? Date.now();
  if (w === OPS_TENANT || now - (lastRollup.get(w) ?? 0) < (options.everyMs ?? 55_000)) return false;
  lastRollup.set(w, now);
  const from = new Date(Math.floor(now / 60_000) * 60_000 - (REDERIVE_MINUTES - 1) * 60_000);
  const { rows, waiting } = await tenant(connect, w, async (db) => {
    const rows: Row[] = [];
    for (const q of RECORD_QUERIES) rows.push(...(await db.query<Row>(q.sql, [w, from.toISOString()])).rows.filter((r) => r.total > 0 || r.bad > 0));
    // Outbound entries overdue by 15 minutes: counted to 10,000 at most.
    const waiting = (
      await db.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM (SELECT 1 FROM outbound_entries WHERE workspace_id=$1 AND status='pending' AND due_at<$2 LIMIT 10000) x",
        [w, new Date(now - 15 * 60_000).toISOString()],
      )
    ).rows[0].n;
    return { rows, waiting };
  });
  await ensureOpsTenant(connect);
  await inOps(connect, async (db) => {
    // Replaced, not added: the same minutes are derived again next time, with what has finished since.
    await db.query(
      `DELETE FROM ops_minutes WHERE workspace_id=$1 AND subject=$2 AND minute>=$3 AND signal=ANY($4::text[])`,
      [OPS_TENANT, w, from.toISOString(), [...RECORD_QUERIES.map((q) => q.signal), "outbound_waiting"]],
    );
    for (const r of rows)
      await db.query(
        `INSERT INTO ops_minutes(workspace_id,signal,subject,minute,total,bad,under_100,under_300,under_1000,under_2000,under_5000) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [OPS_TENANT, r.signal, w, new Date(r.minute).toISOString(), r.total, r.bad, r.u100, r.u300, r.u1000, r.u2000, r.u5000],
      );
    if (waiting)
      await db.query(`INSERT INTO ops_minutes(workspace_id,signal,subject,minute,total) VALUES($1,'outbound_waiting',$2,$3,$4)`, [OPS_TENANT, w, minuteOf(now), waiting]);
  });
  return true;
}

/* ------------------------------------------------------------------------------------------ */
/* The check: hours, pruning, rules, alerts                                                     */
/* ------------------------------------------------------------------------------------------ */
type WindowRow = { signal: Signal; subject: string } & Record<`t${Window}` | `b${Window}`, number>;
type Window = (typeof WINDOWS)[number];

/** Counts per signal, subject and window, from the minutes' rows. */
export async function readWindows(db: Sql, now: number) {
  const end = Math.floor(now / 60_000) * 60_000;
  const since = (m: number) => new Date(end - (m - 1) * 60_000).toISOString();
  const rows = (
    await db.query<WindowRow>(
      `SELECT signal,subject,${WINDOWS.map((m, i) => `sum(total) FILTER (WHERE minute>=$${i + 2})::float8 AS t${m},sum(bad) FILTER (WHERE minute>=$${i + 2})::float8 AS b${m}`).join(",")}
       FROM ops_minutes WHERE workspace_id=$1 AND minute>=$${WINDOWS.length + 1} AND signal<>'outbound_waiting' GROUP BY 1,2`,
      [OPS_TENANT, ...WINDOWS.map(since)],
    )
  ).rows;
  const service: Partial<Record<Signal, Windowed>> = {};
  const workspaces: Record<string, Record<string, Windowed>> = {};
  for (const r of rows) {
    const s = (service[r.signal] ??= emptyWindows());
    const ws = r.subject ? ((workspaces[r.signal] ??= {})[r.subject] ??= emptyWindows()) : null;
    for (const m of WINDOWS) {
      const c: Counts = { total: Number(r[`t${m}`] ?? 0), bad: Number(r[`b${m}`] ?? 0) };
      s[m].total += c.total;
      s[m].bad += c.bad;
      if (ws) ws[m] = c;
    }
  }
  // The overdue gauge: its latest minute within the last 5.
  for (const g of (
    await db.query<{ subject: string; total: number }>(
      `SELECT DISTINCT ON (subject) subject,total::float8 AS total FROM ops_minutes WHERE workspace_id=$1 AND signal='outbound_waiting' AND minute>=$2 ORDER BY subject,minute DESC`,
      [OPS_TENANT, since(5)],
    )
  ).rows) {
    const w = emptyWindows();
    w[5].total = Number(g.total);
    (workspaces.outbound_waiting ??= {})[g.subject] = w;
  }
  return { service, workspaces };
}

/** The same hour of the day over the 7 days before: handover counts, and outbound sends per quarter hour. */
export async function readUsual(db: Sql, now: number): Promise<Usual> {
  const hour = Math.floor(now / 3_600_000) * 3_600_000;
  const hours = Array.from({ length: 7 }, (_, i) => new Date(hour - (i + 1) * 86_400_000).toISOString());
  const rows = (
    await db.query<{ signal: string; subject: string; total: number; bad: number }>(
      `SELECT signal,subject,sum(total)::float8 AS total,sum(bad)::float8 AS bad FROM ops_hours
       WHERE workspace_id=$1 AND signal IN ('handover','outbound') AND subject<>'' AND hour=ANY($2::timestamptz[]) GROUP BY 1,2`,
      [OPS_TENANT, hours],
    )
  ).rows;
  const usual: Usual = { handover: {}, outbound: {} };
  for (const r of rows)
    if (r.signal === "handover") usual.handover[r.subject] = { total: Number(r.total), bad: Number(r.bad) };
    else usual.outbound[r.subject] = Number(r.total) / 7 / 4;
  return usual;
}

/** Claims a periodic piece for this run: true for the one sweep whose turn it is. */
async function claim(db: Sql, name: string, everyMs: number, now: number) {
  await db.query("INSERT INTO ops_marks(workspace_id,name,at) VALUES($1,$2,'epoch') ON CONFLICT DO NOTHING", [OPS_TENANT, name]);
  return (
    await db.query("UPDATE ops_marks SET at=$3 WHERE workspace_id=$1 AND name=$2 AND at<=$4 RETURNING 1", [
      OPS_TENANT,
      name,
      new Date(now).toISOString(),
      new Date(now - everyMs).toISOString(),
    ])
  ).rows.length > 0;
}

export type CheckResult = { checked: boolean; opened: string[]; resolved: string[]; firing: Firing[] };
/** Once a minute: hours rolled up, rows past their keep pruned, the rules evaluated and alerts kept. */
export async function checkOperations(connect: Connect, env: OpsEnvironment = {}, options: { now?: number; everyMs?: number } = {}): Promise<CheckResult> {
  const now = options.now ?? Date.now();
  await ensureOpsTenant(connect);
  // Phase 17 L1b: read in the sign-up tenant's own transaction, never alongside the operations tenant.
  const signupsCapped = env.signupCap ? { refused: await cappedSince(connect, new Date(now - 3_600_000)), cap: env.signupCap } : undefined;
  return inOps(connect, async (db) => {
    if (!(await claim(db, "check", options.everyMs ?? 55_000, now))) return { checked: false, opened: [], resolved: [], firing: [] };
    // The last two hours, rolled up again from their minutes (the current one is still filling).
    const hour = Math.floor(now / 3_600_000) * 3_600_000;
    await db.query(
      `INSERT INTO ops_hours(workspace_id,signal,subject,hour,total,bad,under_100,under_300,under_1000,under_2000,under_5000)
       SELECT workspace_id,signal,subject,date_trunc('hour',minute),sum(total),sum(bad),sum(under_100),sum(under_300),sum(under_1000),sum(under_2000),sum(under_5000)
       FROM ops_minutes WHERE workspace_id=$1 AND minute>=$2 AND signal<>'outbound_waiting' GROUP BY 1,2,3,4
       ON CONFLICT (workspace_id,signal,subject,hour) DO UPDATE SET total=EXCLUDED.total,bad=EXCLUDED.bad,under_100=EXCLUDED.under_100,under_300=EXCLUDED.under_300,
         under_1000=EXCLUDED.under_1000,under_2000=EXCLUDED.under_2000,under_5000=EXCLUDED.under_5000`,
      [OPS_TENANT, new Date(hour - 3_600_000).toISOString()],
    );
    await db.query(`DELETE FROM ops_minutes WHERE workspace_id=$1 AND minute<$2`, [OPS_TENANT, new Date(now - MINUTES_KEPT_DAYS * 86_400_000).toISOString()]);
    await db.query(`DELETE FROM ops_hours WHERE workspace_id=$1 AND hour<$2`, [OPS_TENANT, new Date(now - HOURS_KEPT_DAYS * 86_400_000).toISOString()]);
    await db.query(`DELETE FROM ops_logins WHERE workspace_id=$1 AND expires_at<$2`, [OPS_TENANT, new Date(now - 86_400_000).toISOString()]);

    const { service, workspaces } = await readWindows(db, now);
    const firing = evaluate({ service, workspaces, usual: await readUsual(db, now), minimumVolume: env.minimumVolume, signupsCapped });
    const open = (
      await db.query<{ id: string; rule: string; subject: string; normal_checks: number }>(
        "SELECT id,rule,subject,normal_checks FROM ops_alerts WHERE workspace_id=$1 AND resolved_at IS NULL",
        [OPS_TENANT],
      )
    ).rows;
    const opened: string[] = [];
    const resolved: string[] = [];
    const at = new Date(now).toISOString();
    for (const f of firing) {
      const existing = open.find((a) => a.rule === f.rule && a.subject === f.subject);
      if (existing) {
        await db.query("UPDATE ops_alerts SET value=$3,threshold=$4,volume=$5,checked_at=$6,normal_checks=0 WHERE workspace_id=$1 AND id=$2", [
          OPS_TENANT,
          existing.id,
          f.value,
          f.threshold,
          f.volume,
          at,
        ]);
        continue;
      }
      const id = crypto.randomUUID();
      await db.query(
        "INSERT INTO ops_alerts(workspace_id,id,rule,subject,severity,value,threshold,volume,opened_at,checked_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)",
        [OPS_TENANT, id, f.rule, f.subject, f.severity, f.value, f.threshold, f.volume, at],
      );
      opened.push(id);
      await emailAlert(db, env, id, "opened");
      if (f.severity === "urgent") await emailAlert(db, env, id, "opened", env.pager);
    }
    for (const a of open) {
      if (firing.some((f) => f.rule === a.rule && f.subject === a.subject)) continue;
      const normal = a.normal_checks + 1;
      const done = normal >= NORMAL_CHECKS_TO_RESOLVE;
      await db.query("UPDATE ops_alerts SET normal_checks=$3,checked_at=$4,resolved_at=$5 WHERE workspace_id=$1 AND id=$2", [OPS_TENANT, a.id, normal, at, done ? at : null]);
      if (done) {
        resolved.push(a.id);
        await emailAlert(db, env, a.id, "resolved");
      }
    }
    return { checked: true, opened, resolved, firing };
  });
}

/** An alert's opening or resolving, to the on-call address (or the pager), through the one alert email path. */
async function emailAlert(db: Sql, env: OpsEnvironment, alertId: string, event: "opened" | "resolved", to = env.oncall) {
  const address = to?.trim().toLowerCase();
  if (!address) return;
  const id = crypto.randomUUID();
  const added = await db.query(
    "INSERT INTO email_alerts(workspace_id,id,kind,ops_alert_id,ops_event,address) VALUES($1,$2,'ops',$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id",
    [OPS_TENANT, id, alertId, event, address],
  );
  if (added.rows.length) await enqueueJob(db, OPS_TENANT, "email.alert", { alertId: id }, {});
}

/* ------------------------------------------------------------------------------------------ */
/* What the page shows                                                                          */
/* ------------------------------------------------------------------------------------------ */
export type OpsAlert = { id: string; rule: string; subject: string; severity: "urgent" | "warning"; value: number; threshold: number; volume: number; openedAt: string; resolvedAt: string | null };
type Totals = Counts & { under: Record<(typeof BUCKETS)[number], number> };
export type OperationsView = {
  objectives: { id: string; name: string; target: string; budget: number; hour: Totals; burn5: number; burn60: number; month: Counts }[];
  signals: Partial<Record<Signal, Windowed>>;
  webhooks: { subject: string; total: number; bad: number }[];
  usualHandover: Counts | null;
  usualOutbound: number;
  open: OpsAlert[];
  recent: OpsAlert[];
  generatedAt: string;
};

export async function readOperations(connect: Connect, now = Date.now()): Promise<OperationsView> {
  await ensureOpsTenant(connect);
  return inOps(connect, async (db) => {
    const { service, workspaces } = await readWindows(db, now);
    const usual = await readUsual(db, now);
    const hourStart = new Date(Math.floor(now / 60_000) * 60_000 - 59 * 60_000).toISOString();
    const hourRows = (
      await db.query<{ signal: string } & Record<string, number>>(
        `SELECT signal,sum(total)::float8 AS total,sum(bad)::float8 AS bad,${BUCKETS.map((b) => `sum(under_${b})::float8 AS u${b}`).join(",")}
         FROM ops_minutes WHERE workspace_id=$1 AND minute>=$2 GROUP BY 1`,
        [OPS_TENANT, hourStart],
      )
    ).rows;
    // 30 days: whole hours from the hourly rows, then this hour from the minutes.
    const thisHour = new Date(Math.floor(now / 3_600_000) * 3_600_000).toISOString();
    const monthRows = (
      await db.query<{ signal: string; total: number; bad: number }>(
        `SELECT signal,sum(total)::float8 AS total,sum(bad)::float8 AS bad FROM (
           SELECT signal,total,bad FROM ops_hours WHERE workspace_id=$1 AND hour>=$2 AND hour<$3
           UNION ALL SELECT signal,total,bad FROM ops_minutes WHERE workspace_id=$1 AND minute>=$3) x GROUP BY 1`,
        [OPS_TENANT, new Date(now - 30 * 86_400_000).toISOString(), thisHour],
      )
    ).rows;
    const alerts = (
      await db.query<{ id: string; rule: string; subject: string; severity: "urgent" | "warning"; value: number; threshold: number; volume: number; opened_at: Date; resolved_at: Date | null }>(
        `SELECT id,rule,subject,severity,value,threshold,volume,opened_at,resolved_at FROM ops_alerts WHERE workspace_id=$1 AND (resolved_at IS NULL OR opened_at>=$2)
         ORDER BY resolved_at IS NULL DESC,severity='urgent' DESC,opened_at DESC LIMIT 60`,
        [OPS_TENANT, new Date(now - 7 * 86_400_000).toISOString()],
      )
    ).rows.map((a) => ({
      id: a.id,
      rule: a.rule,
      subject: a.subject,
      severity: a.severity,
      value: Number(a.value),
      threshold: Number(a.threshold),
      volume: Number(a.volume),
      openedAt: new Date(a.opened_at).toISOString(),
      resolvedAt: a.resolved_at ? new Date(a.resolved_at).toISOString() : null,
    }));
    const usualHandover = Object.values(usual.handover).reduce<Counts | null>((s, c) => ({ total: (s?.total ?? 0) + c.total, bad: (s?.bad ?? 0) + c.bad }), null);
    return {
      objectives: OBJECTIVES.map((o) => {
        const h = hourRows.find((r) => r.signal === o.signal);
        const m = monthRows.find((r) => r.signal === o.signal);
        const w = service[o.signal] ?? emptyWindows();
        const burn = (c: Counts) => (c.total ? c.bad / c.total / o.budget : 0);
        return {
          id: o.id,
          name: o.name,
          target: o.target,
          budget: o.budget,
          hour: {
            total: Number(h?.total ?? 0),
            bad: Number(h?.bad ?? 0),
            under: Object.fromEntries(BUCKETS.map((b) => [b, Number(h?.[`u${b}`] ?? 0)])) as Totals["under"],
          },
          burn5: burn(w[5]),
          burn60: burn(w[60]),
          month: { total: Number(m?.total ?? 0), bad: Number(m?.bad ?? 0) },
        };
      }),
      signals: service,
      webhooks: Object.entries(workspaces.webhook ?? {})
        .map(([subject, c]) => ({ subject, total: c[15].total, bad: c[15].bad }))
        .filter((r) => r.bad > 0)
        .sort((a, b) => b.bad / b.total - a.bad / a.total)
        .slice(0, 10),
      usualHandover,
      usualOutbound: Object.values(usual.outbound).reduce((s, n) => s + n, 0),
      open: alerts.filter((a) => !a.resolvedAt),
      recent: alerts.filter((a) => a.resolvedAt).slice(0, 20),
      generatedAt: new Date(now).toISOString(),
    };
  });
}

/** For the email: one alert, with the words the page uses. */
export async function opsAlertOf(db: Sql, id: string) {
  return (
    await db.query<{ rule: string; subject: string; severity: string; value: number; threshold: number; volume: number; opened_at: Date; resolved_at: Date | null }>(
      "SELECT rule,subject,severity,value,threshold,volume,opened_at,resolved_at FROM ops_alerts WHERE workspace_id=$1 AND id=$2",
      [OPS_TENANT, id],
    )
  ).rows[0];
}

/** For tests: forget this process's counters and its once-a-minute marks. */
export function resetOpsMemory() {
  counters.clear();
  lastRollup.clear();
  lastFlush = Date.now();
}

import { tenant, type Connect, type Sql } from "./db";
import { burnRate, FAST, OBJECTIVES, SLOW, type Signal, type Windowed } from "./ops-rules";
import { readWindows } from "./ops";
// Used only at run time (api.ts imports `/ops`, which imports this).
import { errorFingerprint } from "./api";
import { DAYS, PARTS, type DayVerdict, type PartId, type PartState, type Snapshot } from "../lib/status";
import { sendToStatus, type StatusEnvironment } from "./status-client";
export type { StatusEnvironment } from "./status-client";

/**
 * Phase 17 L3a (docs/LAUNCH_STEP6.md; docs/LAUNCH_PLAN.md, decisions 25 to 29): Relay's side of the
 * status page. Once a minute, after the operations check, the sweep works out each part's state and
 * 90 days of verdicts from the operations tenant's rollups (never a workspace's rows) and pushes them,
 * signed, to the status Worker (`server/status-site.ts`). `/ops` and `npm run status:post` post
 * incidents there the same way.
 */
const OPS_TENANT = "relay-ops";
/** An availability objective with this share of its last 5 minutes failing is an outage. */
export const OUTAGE_SHARE = 0.5;

type Objective = (typeof OBJECTIVES)[number];
const objective = (id: string) => OBJECTIVES.find((o) => o.id === id)! as Objective;

/** Each part's state from the service-wide windows: an outage, a burn rate over either line, or fine. */
export function partStates(service: Partial<Record<Signal, Windowed>>, minimumVolume: number): Record<PartId, PartState> {
  const out = {} as Record<PartId, PartState>;
  for (const part of PARTS) {
    let state: PartState = "operational";
    for (const id of part.objectives) {
      const o = objective(id);
      const w = service[o.signal];
      if (!w) continue;
      const five = w[5];
      if (o.id === "available" && five.total >= minimumVolume && five.bad / five.total >= OUTAGE_SHARE) {
        state = "outage";
        break;
      }
      for (const r of [FAST, SLOW])
        if (w[r.short].total >= minimumVolume && burnRate(w[r.long], o.budget) >= r.burn && burnRate(w[r.short], o.budget) >= r.burn) state = "degraded";
    }
    out[part.id] = state;
  }
  return out;
}

/** A part's verdict for a day: missed if any of its objectives went over budget; none without traffic. */
export function dayVerdict(part: (typeof PARTS)[number], counts: Partial<Record<Signal, { total: number; bad: number }>>): DayVerdict {
  let seen = false;
  for (const id of part.objectives) {
    const o = objective(id);
    const c = counts[o.signal];
    if (!c || c.total <= 0) continue;
    seen = true;
    if (c.bad / c.total > o.budget) return "missed";
  }
  return seen ? "met" : "none";
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The snapshot, read in the operations tenant only: counts summed over the service, never per workspace. */
export async function buildSnapshot(db: Sql, now: number, minimumVolume: number): Promise<Snapshot> {
  const { service } = await readWindows(db, now);
  const signals = [...new Set(OBJECTIVES.map((o) => o.signal))];
  const firstDay = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate()) - (DAYS - 1) * 86_400_000;
  // One index range (ops_hours_at): the last 90 days of hours, summed per signal and UTC day.
  const rows = (
    await db.query<{ signal: Signal; day: string; total: number; bad: number }>(
      `SELECT signal,to_char(date_trunc('day',hour AT TIME ZONE 'UTC'),'YYYY-MM-DD') AS day,sum(total)::float8 AS total,sum(bad)::float8 AS bad
       FROM ops_hours WHERE workspace_id=$1 AND hour>=$2 AND signal=ANY($3) GROUP BY 1,2`,
      [OPS_TENANT, new Date(firstDay).toISOString(), signals],
    )
  ).rows;
  const byDay = new Map<string, Partial<Record<Signal, { total: number; bad: number }>>>();
  for (const r of rows) (byDay.get(r.day) ?? byDay.set(r.day, {}).get(r.day)!)[r.signal] = { total: Number(r.total), bad: Number(r.bad) };
  const days: Snapshot["days"] = [];
  for (let i = 0; i < DAYS; i++) {
    const date = dayOf(firstDay + i * 86_400_000);
    const counts = byDay.get(date) ?? {};
    days.push({ date, parts: Object.fromEntries(PARTS.map((p) => [p.id, dayVerdict(p, counts)])) as Record<PartId, DayVerdict> });
  }
  return { v: 1, at: new Date(now).toISOString(), parts: partStates(service, minimumVolume), days };
}

/**
 * After the once-a-minute check: build the snapshot and push it. A push that fails is logged by
 * fingerprint and tried again next minute; the status Worker says so itself when snapshots stop.
 * `ops_marks.status_pushed` is when it last accepted one, for `/ops`.
 */
export async function publishStatus(
  connect: Connect,
  env: StatusEnvironment | undefined,
  options: { now?: number; minimumVolume: number },
) {
  if (!env) return false;
  const now = options.now ?? Date.now();
  try {
    const snapshot = await tenant(connect, OPS_TENANT, (db) => buildSnapshot(db, now, options.minimumVolume));
    await sendToStatus(env, "/v1/snapshot", snapshot, now);
    await tenant(connect, OPS_TENANT, (db) =>
      db.query("INSERT INTO ops_marks(workspace_id,name,at) VALUES($1,'status_pushed',$2) ON CONFLICT (workspace_id,name) DO UPDATE SET at=EXCLUDED.at", [OPS_TENANT, new Date(now).toISOString()]),
    );
    return true;
  } catch (e) {
    console.error("status push", errorFingerprint(e));
    return false;
  }
}

/** When the status Worker last accepted a snapshot, for `/ops`. */
export async function lastPushed(db: Sql) {
  const at = (await db.query<{ at: Date }>("SELECT at FROM ops_marks WHERE workspace_id=$1 AND name='status_pushed'", [OPS_TENANT])).rows[0]?.at;
  return at ? new Date(at).toISOString() : null;
}

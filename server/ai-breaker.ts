import type { Sql } from "./db";

/**
 * Zoe's breaker (docs/SCALE_STEP1.md, phase 17 S1; decision 1 of docs/SCALE_PLAN.md), per workspace.
 *
 * - A model call that fails (after the workspace's fallback provider, if it has one) counts
 *   against the workspace, within a window.
 * - After `FAILURES` in the window the breaker opens: until `opened_until` she doesn't call the
 *   model, and each new conversation goes straight to the team with her handover message.
 * - When it's due, one reply claims the probe (the breaker is held open a little longer while it
 *   tries). A success closes it; a failure keeps it open for another spell.
 *
 * Written only from the reply job (`runAiReply`): the Playground shares `decide` and never writes.
 */
export const BREAKER = { failures: 3, windowMs: 5 * 60_000, openMs: 5 * 60_000 };

/** Whether this reply may call the model: closed, or the one probe once it's due; else open. */
export async function claimModel(db: Sql, w: string): Promise<"closed" | "probe" | "open"> {
  const row = (await db.query<{ open: boolean | null; due: boolean }>("SELECT opened_until > now() AS open,opened_until IS NOT NULL AND opened_until <= now() AS due FROM ai_breakers WHERE workspace_id=$1 FOR UPDATE", [w])).rows[0];
  if (!row || (!row.open && !row.due)) return "closed";
  if (row.open) return "open";
  // Due: this reply tries, and the breaker stays open for everyone else meanwhile.
  await db.query("UPDATE ai_breakers SET opened_until=now()+make_interval(secs => $2) WHERE workspace_id=$1", [w, BREAKER.openMs / 1000]);
  return "probe";
}

/** A failed model call: counted in its window; enough of them (or a failed probe) open the breaker. */
export async function modelFailed(db: Sql, w: string, probe: boolean) {
  await db.query(
    `INSERT INTO ai_breakers(workspace_id,failures,window_started_at,last_failure_at) VALUES($1,1,now(),now())
     ON CONFLICT(workspace_id) DO UPDATE SET
       failures=CASE WHEN ai_breakers.window_started_at < now()-make_interval(secs => $2) THEN 1 ELSE ai_breakers.failures+1 END,
       window_started_at=CASE WHEN ai_breakers.window_started_at < now()-make_interval(secs => $2) THEN now() ELSE ai_breakers.window_started_at END,
       last_failure_at=now()`,
    [w, BREAKER.windowMs / 1000],
  );
  await db.query(
    `UPDATE ai_breakers SET opened_until=now()+make_interval(secs => $2),opened_count=opened_count+1
     WHERE workspace_id=$1 AND ($3 OR failures >= $4) AND (opened_until IS NULL OR opened_until <= now()+make_interval(secs => $2))`,
    [w, BREAKER.openMs / 1000, probe, BREAKER.failures],
  );
}

/** A model call that answered: the breaker closes and its count starts again. */
export async function modelSucceeded(db: Sql, w: string) {
  await db.query("DELETE FROM ai_breakers WHERE workspace_id=$1", [w]);
}

/** For Zoe's overview: whether she's handing everything over, and until when. */
export async function breakerState(db: Sql, w: string) {
  const row = (await db.query<{ opened_until: Date | null; failures: number }>("SELECT opened_until,failures FROM ai_breakers WHERE workspace_id=$1 AND opened_until > now()", [w])).rows[0];
  return row ? { open: true, until: new Date(row.opened_until!).toISOString() } : { open: false, until: null };
}

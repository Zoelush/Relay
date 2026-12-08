import { tenant, type Connect } from "./db";
import { recordSpan } from "./trace";

/** Mark only after dispatch. A crash between dispatch and marking deliberately redelivers. */
export async function drainConversationOutbox(
  connect: Connect,
  workspace: string,
  dispatch: (ids: string[]) => Promise<void>,
  hints: string[] = [],
) {
  const rows = await tenant(
    connect,
    workspace,
    async (db) =>
      (
        await db.query<{ id: string; resource_id: string; trace_id: string | null; waited_ms: number }>(
          `SELECT id,resource_id,trace_id,(extract(epoch FROM clock_timestamp()-created_at)*1000)::int AS waited_ms
           FROM outbox WHERE workspace_id=$1 AND published_at IS NULL AND kind='conversation' ORDER BY created_at,id LIMIT 500`,
          [workspace],
        )
      ).rows,
  );
  if (!rows.length && !hints.length) return 0;
  const started = performance.now();
  await dispatch([...new Set([...hints, ...rows.map((r) => r.resource_id)])]);
  // Phase 17 O1: the way back, as a span of each change's trace: how long it waited, then the fan-out.
  const took = performance.now() - started;
  for (const r of rows) recordSpan("realtime publish", r.trace_id, r.waited_ms + took, true, { kind: "producer", waitedMs: r.waited_ms });
  if (rows.length)
    await tenant(connect, workspace, (db) =>
      db.query(
        "UPDATE outbox SET published_at=now() WHERE workspace_id=$1 AND id=ANY($2::text[])",
        [workspace, rows.map((r) => r.id)],
      ),
    );
  return rows.length;
}

export async function drainJobStatusOutbox(
  connect: Connect,
  w: string,
  dispatch: (id: string) => Promise<void>,
) {
  const rows = await tenant(
    connect,
    w,
    async (db) =>
      (
        await db.query<{ id: string; resource_id: string }>(
          "SELECT id,resource_id FROM outbox WHERE workspace_id=$1 AND published_at IS NULL AND kind='job_status' ORDER BY created_at,id LIMIT 500",
          [w],
        )
      ).rows,
  );
  for (const id of new Set(rows.map((r) => r.resource_id))) await dispatch(id);
  if (rows.length)
    await tenant(connect, w, (db) =>
      db.query(
        "UPDATE outbox SET published_at=now() WHERE workspace_id=$1 AND id=ANY($2::text[])",
        [w, rows.map((r) => r.id)],
      ),
    );
  return rows.length;
}

/** How long a published outbox row is kept (phase 17 S3b, decision 20 of docs/SCALE_PLAN.md). */
export const OUTBOX_KEEP_DAYS = 7;
const OUTBOX_PRUNE_BATCH = 1000;

/**
 * Published outbox rows older than a week, removed a batch at a time by the sweep, whatever the
 * workspace's retention policy: they have done their work (live updates went out when they were
 * published), and the outbox is otherwise the fastest-growing table after parts. A row not yet
 * published is never removed. Migration 0121's partial index finds them.
 */
export async function pruneOutbox(connect: Connect, w: string, days = OUTBOX_KEEP_DAYS) {
  return tenant(connect, w, async (db) =>
    (
      await db.query(
        `DELETE FROM outbox WHERE workspace_id=$1 AND id IN (
           SELECT id FROM outbox WHERE workspace_id=$1 AND published_at IS NOT NULL AND published_at<now()-make_interval(days=>$2::int)
           ORDER BY published_at LIMIT ${OUTBOX_PRUNE_BATCH}) RETURNING 1`,
        [w, days],
      )
    ).rows.length,
  );
}

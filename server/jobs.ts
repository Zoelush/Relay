import { tenant, assert, type Connect, type Sql, DomainError } from "./db";
import { span } from "./trace";
import { BULK_PER_WORKSPACE, laneOf, YIELD_DELAY_MS, YIELD_LIMIT_SECONDS, type Lane, type Waiting } from "./job-lanes";

export type Job = {
  workspace_id: string;
  id: string;
  kind: string;
  state: string;
  payload: Record<string, unknown>;
  result: Record<string, unknown> | null;
  attempts: number;
  version: string;
  lease_token: string;
  owner_identity_id: string | null;
  owner_teammate_id: string | null;
  last_error: string | null;
  lane: Lane;
  not_before: Date | null;
  /** Phase 17 O1: the trace it was queued in, which its run continues. */
  trace_id?: string | null;
};
/**
 * A job's step. `waitMs` (phase 17 S2) holds its next step back that long (outbound's pace); it
 * only means something when the job isn't done.
 */
export type JobHandler = (
  job: Job,
) => Promise<{ done: boolean; result: Record<string, unknown>; waitMs?: number }>;
export type WorkMessage =
  { workspace: string; jobId: string; lane?: Lane } | { workspace: string; sweep: true };
export async function enqueueJob(
  db: Sql,
  w: string,
  kind: string,
  payload: Record<string, unknown>,
  owner: { identityId?: string; teammateId?: string },
) {
  const id = crypto.randomUUID();
  await db.query(
    "INSERT INTO jobs(workspace_id,id,kind,state,payload,owner_identity_id,owner_teammate_id,lane) VALUES($1,$2,$3,'queued',$4,$5,$6,$7)",
    [
      w,
      id,
      kind,
      JSON.stringify(payload),
      owner.identityId ?? null,
      owner.teammateId ?? null,
      laneOf(kind),
    ],
  );
  await db.query(
    "INSERT INTO outbox(workspace_id,id,kind,resource_id,payload) VALUES($1,$2,'job',$2,$3)",
    [w, id, JSON.stringify({ jobId: id })],
  );
  return id;
}
export function jobStatus(job: Job) {
  return {
    id: job.id,
    kind: job.kind,
    state: job.state,
    result: job.result,
    attempts: job.attempts,
    version: job.version,
    error: job.last_error,
  };
}
export async function readJob(
  db: Sql,
  w: string,
  id: string,
  owner: { identityId?: string; teammateId?: string },
) {
  const job = (
    await db.query<Job>(
      "SELECT * FROM jobs WHERE workspace_id=$1 AND id=$2 AND (owner_identity_id=$3 OR owner_teammate_id=$4)",
      [w, id, owner.identityId ?? null, owner.teammateId ?? null],
    )
  ).rows[0];
  assert(job, "JOB_NOT_FOUND", "Job unavailable.", 404);
  return jobStatus(job);
}
export async function dispatchJobs(
  connect: Connect,
  w: string,
  send: (message: WorkMessage) => Promise<void>,
  /**
   * The sweep's alone (hosting H1): also offers again the jobs whose message was lost. Any other
   * dispatch would repeat messages still on their way: they multiply, and a failed job is run again at
   * once instead of after its pause.
   */
  options: { recover?: boolean } = {},
) {
  const jobs = await tenant(
    connect,
    w,
    async (db) =>
      (
        await db.query<{ id: string; resource_id: string; lane: Lane | null }>(
          `SELECT o.id,o.resource_id,j.lane FROM outbox o LEFT JOIN jobs j ON j.workspace_id=o.workspace_id AND j.id=o.resource_id
           WHERE o.workspace_id=$1 AND o.kind='job' AND o.published_at IS NULL ORDER BY o.created_at,o.id LIMIT 100`,
          [w],
        )
      ).rows,
  );
  // Phase 17 S2: each job goes to its lane's queue (decision 8).
  for (const job of jobs) {
    await send({ workspace: w, jobId: job.resource_id, lane: job.lane ?? "background" });
    await tenant(connect, w, (db) =>
      db.query(
        "UPDATE outbox SET published_at=now() WHERE workspace_id=$1 AND id=$2",
        [w, job.id],
      ),
    );
  }
  if (!options.recover) return;
  // A process may crash after a checkpoint or while holding a lease. Recovery reuses the same job ID.
  // Silent for longer than any retry's pause (a minute at most), so its message really is gone.
  const recover = await tenant(
    connect,
    w,
    async (db) =>
      (
        await db.query<{ id: string; lane: Lane }>(
          "SELECT id,lane FROM jobs WHERE workspace_id=$1 AND state IN ('queued','running') AND (lease_until IS NULL OR lease_until<now()) AND greatest(updated_at,not_before)<now()-interval '2 minutes' ORDER BY created_at,id LIMIT 100",
          [w],
        )
      ).rows,
  );
  for (const job of recover) await send({ workspace: w, jobId: job.id, lane: job.lane });
}

/**
 * Phase 17 S2: a workspace's jobs ready to be offered, up to `perLane` of each lane, oldest first;
 * a runner orders them with `turnOrder` (`server/job-lanes.ts`).
 */
export async function waitingJobs(connect: Connect, w: string, perLane = 20): Promise<Waiting[]> {
  return tenant(connect, w, async (db) =>
    (
      await db.query<Waiting>(
        `SELECT * FROM (SELECT workspace_id AS workspace,id,kind,lane,created_at,row_number() OVER (PARTITION BY lane ORDER BY created_at,id) AS n
           FROM jobs WHERE workspace_id=$1 AND state IN ('queued','running') AND (lease_until IS NULL OR lease_until<now()) AND (not_before IS NULL OR not_before<=now())) x
         WHERE n<=$2 ORDER BY created_at,id`,
        [w, perLane],
      )
    ).rows.map(({ workspace, id, kind, lane, created_at }) => ({ workspace, id, kind, lane, created_at })),
  );
}

/** Phase 17 S2: interactive work waiting in a workspace, fresh (never tried), as `GIVES_WAY` asks it. */
export async function interactiveWaiting(db: Sql, w: string) {
  return (
    await db.query(
      `SELECT 1 FROM jobs i WHERE i.workspace_id=$1 AND i.lane='interactive' AND i.state IN ('queued','running') AND i.attempts=0
         AND (i.lease_until IS NULL OR i.lease_until<now()) AND (i.not_before IS NULL OR i.not_before<=now()) LIMIT 1`,
      [w],
    )
  ).rows.length > 0;
}

/**
 * Phase 17 S2 (decisions 8 and 10): a bulk job isn't claimed while interactive work is waiting in
 * its workspace (fresh work, never tried: a failing delivery doesn't hold bulk work back), for at
 * most YIELD_LIMIT_SECONDS at a time, nor while its workspace already runs BULK_PER_WORKSPACE bulk
 * jobs. Interactive and background jobs are never held.
 */
const GIVES_WAY = `NOT (lane='bulk' AND (
    (EXISTS(SELECT 1 FROM jobs i WHERE i.workspace_id=$1 AND i.lane='interactive' AND i.state IN ('queued','running') AND i.attempts=0
        AND (i.lease_until IS NULL OR i.lease_until<now()) AND (i.not_before IS NULL OR i.not_before<=now()))
      AND (yielded_at IS NULL OR yielded_at>now()-interval '${YIELD_LIMIT_SECONDS} seconds'))
    OR (SELECT count(*) FROM jobs b WHERE b.workspace_id=$1 AND b.lane='bulk' AND b.state='running' AND b.lease_until>now() AND b.id<>$2)>=${BULK_PER_WORKSPACE}))`;
export async function runJob(
  connect: Connect,
  w: string,
  id: string,
  handlers: Record<string, JobHandler>,
) {
  const lease = crypto.randomUUID();
  const job = await tenant(
    connect,
    w,
    async (db) =>
      (
        await db.query<Job>(
          `UPDATE jobs SET state='running',attempts=attempts+1,version=version+1,lease_token=$3,lease_until=now()+interval '2 minutes',updated_at=now(),yielded_at=NULL,not_before=NULL,started_at=COALESCE(started_at,now())
           WHERE workspace_id=$1 AND id=$2 AND state IN ('queued','running') AND (lease_until IS NULL OR lease_until<now()) AND (not_before IS NULL OR not_before<=now()) AND ${GIVES_WAY} RETURNING *`,
          [w, id, lease],
        )
      ).rows[0],
  );
  if (!job) {
    const row = await tenant(
      connect,
      w,
      async (db) =>
        (
          await db.query<{ state: string; leased: boolean; wait_ms: number | null }>(
            // Held back, it's offered again with a new message, so it isn't one the sweep should recover.
            `UPDATE jobs SET updated_at=CASE WHEN state='queued' THEN now() ELSE updated_at END,yielded_at=CASE WHEN lane='bulk' AND state='queued' AND (not_before IS NULL OR not_before<=now()) THEN coalesce(yielded_at,now()) ELSE yielded_at END
             WHERE workspace_id=$1 AND id=$2
             RETURNING state,(lease_until>now()) AS leased,(extract(epoch FROM not_before-now())*1000)::int AS wait_ms`,
            [w, id],
          )
        ).rows[0],
    );
    if (row?.state === "queued" && !row.leased) {
      // Held back: its pace (`waitMs`) or giving way to interactive work (`yielded`). Offer it again then.
      if (row.wait_ms !== null && row.wait_ms > 0) return { state: "queued", retry: true, ran: false, kind: undefined, waitMs: row.wait_ms };
      return { state: "queued", retry: true, ran: false, kind: undefined, yielded: true, waitMs: YIELD_DELAY_MS };
    }
    return { state: row?.state ?? "missing", retry: row?.state === "running", ran: false, kind: undefined };
  }
  try {
    assert(
      handlers[job.kind],
      "JOB_HANDLER_UNAVAILABLE",
      "Job handler unavailable.",
      503,
    );
    // Phase 17 O1: the run continues the trace it was queued in (what it writes carries it).
    const outcome = await span(`job ${job.kind}`, { kind: "consumer", lane: job.lane, attempt: job.attempts }, async (_context, attributes) => {
      const done = await handlers[job.kind](job);
      attributes.done = done.done;
      return done;
    }, job.trace_id);
    const state = outcome.done ? "succeeded" : "queued";
    const waitMs = !outcome.done && outcome.waitMs && outcome.waitMs > 0 ? Math.ceil(outcome.waitMs) : 0;
    await tenant(connect, w, (db) =>
      db.query(
        "UPDATE jobs SET state=$4,result=$5,lease_until=NULL,lease_token=NULL,attempts=CASE WHEN $4='queued' THEN 0 ELSE attempts END,version=version+1,updated_at=now(),completed_at=CASE WHEN $4='succeeded' THEN now() ELSE NULL END,last_error=NULL,not_before=CASE WHEN $6::int>0 THEN now()+make_interval(secs=>$6::int/1000.0) ELSE NULL END WHERE workspace_id=$1 AND id=$2 AND lease_token=$3",
        [w, id, lease, state, JSON.stringify(outcome.result), waitMs],
      ),
    );
    return { state, retry: !outcome.done, ran: true, kind: job.kind, continued: !outcome.done, ...(waitMs ? { waitMs } : {}) };
  } catch (error) {
    const state = job.attempts >= 5 ? "dead_letter" : "queued";
    await tenant(connect, w, (db) =>
      db.query(
        "UPDATE jobs SET state=$4,last_error=$5,lease_until=NULL,lease_token=NULL,version=version+1,updated_at=now() WHERE workspace_id=$1 AND id=$2 AND lease_token=$3",
        [
          w,
          id,
          lease,
          state,
          error instanceof DomainError ? error.code : "JOB_EXECUTION_FAILED",
        ],
      ),
    );
    return { state, retry: state === "queued", ran: true, kind: job.kind };
  }
}

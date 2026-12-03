# Phase 17, S2: priority lanes and backpressure

Branch `feature/scale-lanes`. Plan: `docs/SCALE_PLAN.md` (decisions 7 to 12). Migration
`db/postgres/0119_job_lanes.sql`, rollback `db/rollback/0119_job_lanes.sql`.

Bulk work (imports, outbound launches, reporting's projection) used to sit in the same queue as
the work a customer is waiting on, oldest first. A large import could keep Zoe's replies waiting
for a minute. Now every job has a lane, runners take interactive work first, and bulk work gives
way.

## Lanes (decision 7)

`server/job-lanes.ts` gives every job kind one of three lanes. `enqueueJob` stores it on the job
(`jobs.lane`).

| Lane | When | Kinds |
|---|---|---|
| **interactive** | A customer or a teammate is waiting on it | Zoe's replies, channel deliveries, inbound messages on every channel, file and image processing, customer-started workflows and their resumes, procedure resumes, calls, number search and purchase, connector and provider tests |
| **background** | Soon, but nobody is waiting on it | Webhooks, the AI index, view projections and rebuilds, metrics, bulk inbox actions, ticket broadcasts, SLA re-evaluation, charges, timed workflows, domain and channel checks, alerts, data requests |
| **bulk** | Large and patient | Imports, outbound launches, reporting's projection, API and audit exports, retention, help center imports, website sync |

A kind the list doesn't know is background. `tests/job-lanes.test.ts` fails if a kind is enqueued or
handled without a lane. It finds kinds by reading `enqueueJob` calls, direct inserts and the two
runners' handlers.

## Giving way (decisions 8 and 10)

**At the claim** (`runJob`'s `GIVES_WAY`), a bulk job isn't taken in two cases:
- **Interactive work is waiting in its workspace.** Only fresh work counts: never tried, due, and
  not leased. A delivery failing against a provider that's down therefore doesn't hold bulk work
  back.
  - The job records when it first gave way (`yielded_at`).
  - After `YIELD_LIMIT_SECONDS` (30 s) it takes one step anyway, so bulk work is never starved.
  - Giving way uses no attempt.
  - The runner is told to offer the job again in `YIELD_DELAY_MS` (2 s).
- **Its workspace already runs `BULK_PER_WORKSPACE` (2) bulk jobs.** This keeps one workspace from
  taking every bulk consumer.

Interactive and background jobs are never held.

**In the runners:**
- **Locally** (`scripts/local-relay.ts`), the maintenance loop reads each workspace's waiting jobs
  (`waitingJobs`, up to 20 per lane). `turnOrder` then orders them lane by lane, and within a lane
  takes workspaces in turn, each one's oldest first.
- **Hosted** (`workers/relay.ts`), `dispatchJobs` sends each job to its lane's queue (`sendWork`):
  - interactive to `JOBS`, which scales freely;
  - background to `JOBS_BACKGROUND`, at most 10 batches at once;
  - bulk to `JOBS_BULK`, one job per batch and at most 3 at once.

  A job held back (giving way, or its pace) is acked and sent again with a delay. Waiting never
  uses up the queue's retries or sends a job to the dead-letter queue. Without the two new queues
  bound, every lane shares `JOBS`, and order comes from the claim alone.

## A step's pace (decision 9)

**`waitMs`:** a job handler may return `waitMs` with a step that isn't done. `runJob` stores
`not_before`. Until then the job is neither offered (`waitingJobs`, `dispatchJobs`' recovery) nor
claimed, and `runJob` reports how long is left.

**Outbound launches** (`launchJob`) use it:
- **Step size:** up to 500 people per step, or the ceiling a minute if that's lower.
- **The wait:** `launchPace` keeps each step within the workspace's ceiling a minute (500 people at
  6,000 a minute is a step every 5 seconds).
- **Adaptive:** the wait doubles while interactive work is waiting in the workspace
  (`interactiveWaiting`), and returns to normal once that clears.

**The ceiling (decision 12):** `OUTBOUND_CEILING` is 6,000 a minute until plans set their own.
- **The setting:** Settings › Outbound › Limits has *"Launches reach at most (people a minute, up to
  6,000)"*, stored as `outbound_settings.max_per_minute` (100 to 6,000).
- **On the server:** `changeOutboundSettings` refuses other values with *"Launches reach 100 to
  6,000 people a minute."* and keeps the saved value when an older client leaves it out.

## The measurement (decision 11)

**`tests/postgres/lanes.test.ts`** (in `npm run test:postgres`) runs the burst on PostgreSQL 17.

**The bulk work:**
- workspace a imports 1,200 conversations from the Intercom stand-in, with reporting's projection of
  them;
- workspace a launches to 4,000 people, and workspace b to 2,000, at the default ceiling.

**The interactive work:** a customer writes in every 200 ms, alternating workspaces, and each message
queues Zoe's reply.

**The runners:** four, taking work as the deployed queues do: one interactive only, one interactive
or background, and two any lane.

**The same burst with one lane:** a trigger puts every job in one lane, so nothing is ordered and
nothing gives way. This is measured for comparison and never asserted.

**Result (3 December 2026, this Mac).** The test was run alone, and again inside `npm run
test:postgres`, where the other files run alongside it on the same machine:

| | Replies measured | Wait p50 | Wait p95 | Wait max | Bulk work done in |
|---|---|---|---|---|---|
| **With lanes**, alone | 484 | 222 ms | **433 ms** | 650 ms | 140 s (import 86 s, launch a 93 s, launch b 35 s) |
| One lane (before S2), alone | 383 | 57.9 s | 62.6 s | 64.3 s | 109 s (import 49 s, launch a 47 s, launch b 24 s) |
| **With lanes**, in the suite | 656 | 309 ms | **965 ms** | 2.1 s | 208 s (import 190 s, launch a 91 s, launch b 39 s) |
| One lane (before S2), in the suite | 475 | 63.1 s | 75.1 s | 76.6 s | 148 s (import 71 s, launch a 46 s, launch b 22 s) |

The p95 target is 2 seconds. With lanes it was 433 ms alone and 965 ms with the machine shared.
With one lane, customers waited over a minute.

The bulk work took about 30 s longer, as intended:
- the import gave way to the replies;
- launch a's steps waited twice as long while replies were waiting (its audience also includes the
  imported people and the customers who wrote in).

The test asserts:
- a p95 under 2 seconds;
- the import's 1,200 conversations;
- every seeded person in both audiences entered.

The two runs add about five minutes to `npm run test:postgres`.

## Migration

`0119_job_lanes.sql` is additive:
- **`jobs`:** adds `lane` (checked, default background), `not_before` and `yielded_at`. Waiting jobs
  are given their lanes, and the partial index `jobs_lane_waiting` serves the claim's two questions.
- **`outbound_settings`:** adds `max_per_minute` (100 to 6,000, default 6,000).

**Rollback:** drops them. The earlier code takes jobs oldest first and doesn't pace launches.

No new table, so neither erasure nor the test copy changes. `outbound_settings` is already audited
by its row trigger, so the new column is audited with it.

## Tests

- **`tests/job-lanes.test.ts`:**
  - every kind has a lane, and the migration agrees;
  - `turnOrder`;
  - giving way:
    - bulk waits for fresh interactive work but not for background work;
    - another workspace's bulk work doesn't wait;
    - the 30-second limit;
    - work that failed before doesn't hold bulk back;
    - the per-workspace bulk limit;
  - `waitMs` holding a job back;
  - `launchPace`;
  - the setting's checks;
  - the rollback.
- **`tests/postgres/lanes.test.ts`:** the measurement above.
- **`tests/browser/lanes.spec.ts`:**
  - *Happy path:* a manager sets the pace to 100 a minute in Settings › Outbound. A one-off to 250
    more people enters 100, waits for its next step, then carries on.
  - *Failure path:* a pace beyond the ceiling is refused with the reason, and the saved one stays.

## Hosted runbook (decision 6)

To give bulk and background work their own queues when deploying:
- create the two queues;
- set `RELAY_BACKGROUND_QUEUE_NAME` and `RELAY_BULK_QUEUE_NAME`, as the existing queue names are set;
- regenerate the Worker config (`scripts/worker-config.mjs`).

Both consumers share the dead-letter queue.

**TODO (S3):** tune the concurrency limits (10 and 3) from the load model.

## Left for later

- **The other automated senders** (workflows' messages, webhooks) aren't paced. They're background
  and interactive work, which never gives way. S3's load model decides whether any needs a ceiling.
- **Plans:** per-plan ceilings wait until `lib/plans.ts` has real prices.

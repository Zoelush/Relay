# Phase 17, S3b: the live limits, the outbox, the partitioning rehearsal and the runbook

Branch `feature/scale-partitioning-live`. Plan: `docs/SCALE_PLAN.md` (decisions 19 to 22, and what was
found while building). Migration `db/postgres/0121_outbox_published.sql`, rollback
`db/rollback/0121_outbox_published.sql`. The reference is `docs/SCALE.md` ("Live limits",
"Partitioning", "The outbox"); the hosted procedures are `docs/RUNBOOK.md`.

## What it does

- **The hub's fan-out, measured and fixed** (decisions 17 and 22): `npm run load:hub` measures one
  workspace's hub at 1,000 to 10,000 connected customers. A reply used to count unread messages for
  every connected customer; now it counts them only for the customers of the conversation that changed.
- **The live cap** (decisions 17 and 21): each workspace's hub keeps at most 8,000 messenger customers
  live. Over it, the messenger polls at once and says so, and tries live again after 5 minutes.
  Teammates always connect.
- **The outbox keeps a week** (decision 20): the sweep removes rows published more than 7 days ago,
  for every workspace.
- **Conversation parts partitioned, rehearsed** (decision 19): a phased procedure turns them into 16
  hash partitions by workspace while writes go on, with a way back. Timed on the 100,000-conversation
  workspace; not applied.
- **The hosted runbook:** `docs/RUNBOOK.md`.

## The hub's fan-out (decision 22)

`notifyWorkspace` (`server/realtime-batch.ts`) takes one snapshot per fan-out for every socket in the
workspace. For customers that meant checking every session and computing every customer's unread
count (`customerUnreadSnapshots`) on each reply, though one reply changes only its own conversation's
customers.

Now, for a change to named conversations, `relatedIdentities` finds the customers it can concern:
- the conversation's own person and its participants;
- everyone whose unread count it holds (`customer_unread_threads`);
- every device of the same contact, merges followed both ways.

Only those customers, and any customer subscribed to one of the conversations, are checked, counted
and told. The rest of the workspace's customers aren't touched. A broadcast (`""`: a sign-out, a job
finishing hosted) still reaches every customer, so a signed-out session is still closed at once.
Teammates are unchanged. A superset is harmless; a customer left out would miss an update, so the
query errs wide.

## The measurement (decision 17)

`npm run load:hub` (`scripts/load-hub.ts`):
- one workspace's hub as deployed (`RealtimeClient`, the outbox drain, `notifyWorkspace` behind the
  coalescing publisher) behind a `ws` server, on PostgreSQL 17;
- 20 teammates connected, and customers booted through the messenger's own routes, one in ten with a
  conversation, in steps of `HUB_SIZES` (default 1,000, 2,000, 5,000, 10,000);
- at each step a teammate replies to one customer `HUB_UPDATES` times (default 20); measured: the reply
  reaching that customer's socket and a watching teammate's, the fan-out itself, and five broadcasts.

The customers' sockets are held by a second process: macOS allows a process 10,240 open files, and
each socket is one on each side.

Results (8 December 2026, one laptop):

| Customers | Before: fan-out p50 / p95 | After: fan-out p50 / p95 | After: reply to customer p95 | After: a broadcast p50 / max |
|---|---|---|---|---|
| 1,000 | 76 / 87 ms | 70 / 75 ms | 203 ms | 73 / 117 ms |
| 2,000 | 82 / 103 ms | 73 / 107 ms | 308 ms[^busy] | — |
| 5,000 | 97 / 104 ms | 74 / 104 ms | 234 ms | 100 / 135 ms |
| 8,000 | 118 / 152 ms | 72 / 101 ms | 270 ms | 117 / 177 ms |
| 10,000 | not measured[^files] | 73 / 78 ms | 268 ms | — |

[^busy]: A unit test ran beside it; the other sizes ran alone.
[^files]: At 10,000 the hub's own process holds about 10,040 open files of the 10,240 macOS allows.
    In two of the three runs at 10,000 (one before the fix, one after), the reply reached the customer
    but never the watching teammate, with no error on the socket. The likely cause is a database
    connection that couldn't be opened at that limit, and not the hub. One run after the fix measured
    cleanly. `sudo sysctl -w kern.maxfilesperproc=65536` raises the limit for a run at 10,000 and above.

After the fix the fan-out no longer grows with the customers connected: what remains (about 70 ms)
is the teammates' share (their view counts and notifications), the same at any size. The reply's
200 ms to the customer is the command, the publisher's 50 ms coalescing, the drain and the replay.

## The live cap (decisions 17 and 21)

- **The cap:** `LIVE_CUSTOMER_CAP` = 8,000 (`server/realtime.ts`), the largest size measured cleanly
  before and after the fix, with p95 delivery at 270 ms against the objective's 1 s.
  `RELAY_LIVE_CUSTOMER_CAP` overrides it per deployment. The runbook measures the hosted hub before
  launch and lowers it if needed.
- **Where:** `RealtimeClient` asks its hub's `admit` once a customer has authenticated (never a
  teammate). Both hubs pass `admitCustomer` (the deployed `RelayHub`, the local relay's server), which
  counts the workspace's live customers. A customer counts once however many sockets their session
  has open, and their own reconnect never counts against them.
- **Over the cap:** the socket is closed with 4429 (`LIVE_FULL`), with no error frame. The messenger
  (`messenger/frame.tsx`) starts S1's polling at once instead of after 10 seconds, shows "Live updates
  paused, refreshing every few seconds", and connects again after 5 minutes (`LIVE_RETRY_MS`). Nothing
  is lost: polling reads the same conversation. While polling, opening or starting a conversation
  fetches it at once rather than on the next 5-second tick (found by the e2e failure path, which
  failed about 1 run in 7 before it).
- **Not counted:** teammates, other workspaces, and sockets that haven't authenticated.

## The outbox (decision 20)

`pruneOutbox` (`server/outbox.ts`) removes up to 1,000 rows published more than 7 days ago
(`OUTBOX_KEEP_DAYS`), oldest first, for one workspace. Both sweeps run it beside `pruneAudit` (the
local relay's maintenance loop, the deployed Worker's). A row not yet published is never removed. A
workspace's own retention policy for logs still prunes the outbox sooner.

It runs in the sweep, not the retention job, because the job runs only where a workspace has set a
policy. Migration 0121 adds `outbox_published`, a partial index on `(workspace_id, published_at)` of
published rows, so finding a week-old row doesn't read every published one.

## The partitioning rehearsal (decision 19)

`db/rehearsal/partition_conversation_parts.sql`, not a migration, in phases run as the schema's owner:
- **copy:** the partitioned table (16 hash partitions by workspace), all its indexes and its key to
  conversations, and a mirror trigger that writes each new part into it as well;
- **fill:** every existing part, in one statement, while writes go on;
- **swap (the write pause):** lock, compare counts, move the other tables' eight keys and the names,
  put back the edit's key, the triggers (immutability, the webhook), row-level security on the table
  and on each partition, and the grants on the table only;
- **validate:** the other tables' keys checked against the new table without holding writes, and
  `ANALYZE`.

The old table stays as `conversation_parts_unpartitioned` with no keys (a frozen copy: a key to
conversations would stop erasure). `db/rehearsal/unpartition_conversation_parts.sql` is the way back:
one locked transaction that copies back what was written since, deletes what was erased since, and
gives the names and keys back.

`npm run index:review` with `REVIEW_CHANGE=db/rehearsal/partition_conversation_parts.sql` builds the
acceptance workspace, runs the workload, applies the rehearsal a phase at a time (timing each), and
runs the workload again. The results are in `docs/SCALE.md`, "Partitioning".

Found by the rehearsal and fixed in it: the kept old table's key to conversations stopped erasure
deleting a conversation (a person's erasure failed with 23503 after the switch).

## Migration 0121

`CREATE INDEX IF NOT EXISTS outbox_published ON outbox(workspace_id,published_at) WHERE published_at IS
NOT NULL`. Additive. On a large outbox, build it `CONCURRENTLY` by hand first (`docs/RUNBOOK.md`).
Rollback: `db/rollback/0121_outbox_published.sql` drops it; the earlier code never prunes the outbox.

## Tests

- **Unit:**
  - `tests/outbox-prune.test.ts`: only published rows over a week old go, never a pending one or
    another workspace's; a backlog goes 1,000 at a time, oldest first; the prune's lookup uses 0121's
    index, and the rollback removes it;
  - `tests/realtime-fanout.test.ts`: the customers a conversation concerns, merges included; a reply
    reaches them and a watcher, never an unrelated customer; a broadcast reaches all;
  - `tests/live-cap.test.ts`: the cap's override and counting; through the local relay's real
    sockets, a customer over the cap is closed with 4429 and no error, a teammate still connects, and a
    freed place admits again;
  - `tests/partition-rehearsal.test.ts`: on PGlite, the switch while a reply is written mid-copy;
    every part kept; each workspace sees only its own (through the table and a partition directly);
    parts stay immutable; keys hold; a timeline reads one partition by its index; erasure works; and
    the way back keeps what was written and drops what was erased.
- **End-to-end:** `tests/browser/live-limits.spec.ts` (ports 9256/9257, the cap at 1):
  - **happy path:** under the cap, a customer's messenger gets a teammate's reply live, and nothing
    says it's paused;
  - **failure path:** over the cap, the next customer's messenger says live updates are paused at once,
    shows no error, and still gets the reply by polling; the first stays live.

## Running the measurements

```bash
npm run load:hub
```

About 15 minutes for the default sizes; `HUB_SIZES=1000,5000` and `HUB_UPDATES=5` for a quicker look.
Writes `test-results/load-hub.txt`.

```bash
REVIEW_CHANGE=db/rehearsal/partition_conversation_parts.sql npm run index:review
```

About 45 minutes; `REVIEW_SCALE=0.02 REVIEW_ROUNDS=10` for a check in a minute. Keep the Mac on power
with its lid open (`docs/SCALE_STEP3.md`).

## Left for later

- **Broadcasts** still reach every customer: 177 ms at worst at 8,000. Hosted, every finished job
  broadcasts. A sign-out could name its session instead, and a job its conversation, if broadcasts
  ever show in the hub's time.
- **Sharding a hub** is planned in the runbook, not built: no workspace is near the cap.
- **The switch itself**, when the capacity table says so, as a migration with its rollback; the
  schema registries (`server/test-copy.ts`, `server/erasure.ts`) then skip partitions.
- **Events** (`contact_events`): the same 16 hash partitions by workspace when they reach the same
  threshold; the plan is in `docs/SCALE.md`, not rehearsed separately (the procedure is the same).

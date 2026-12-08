# Relay at scale: the load model and the service objectives

Phase 17 S3 (`docs/SCALE_PLAN.md`, decisions 13 to 18). This is the reference for how much Relay is
built to carry in its first year, how fast it must be while carrying it, and what the index review
found on a workspace of that size. S3a wrote it; S3b added the live limits, the outbox's week, and the
partitioning plan and its rehearsal (`docs/SCALE_STEP4.md`). How to operate it hosted is
`docs/RUNBOOK.md`.

## The load model (decision 13)

### The first year

| | Planned | With 10× headroom |
|---|---|---|
| Workspaces | 1,000 | 10,000 |
| Largest workspace | 100,000 conversations a month | 1,000,000 a month |
| Conversations a day, all workspaces | 300,000 | 3,000,000 |
| Conversation parts a day | 3,000,000 | 30,000,000 |
| Teammates online at once | 5,000 | 50,000 |
| Messenger sessions online at once | 50,000 | 500,000 |
| Events a second at peak | 500 | 5,000 |

"10× headroom" means the planned load times ten is reached by adding capacity (database size,
Worker and queue concurrency, hub shards), not by redesigning a table or a protocol.

### What follows from it

**Rates.** 300,000 conversations a day is 3.5 a second on average; 3,000,000 parts is 35 a second.
The 500 events a second at peak is about 14 times the average part rate. Events include more than
parts: deliveries, reads, typing, assignments, projections.

**Rows a year.** At the planned rate, a year brings about 110 million conversations and 1.1 billion
parts across all workspaces. Each part also writes a search document, an event and its outbox row,
and audit and projection rows where they apply. Parts and events are therefore the tables that grow
fastest, and S3b's partitioning plan covers them.

**The largest workspace.** 100,000 conversations a month is 1.2 million a year. At about ten parts
each, that's 12 million parts a year in one workspace. The acceptance-size workspace that the import
is measured on (`npm run import:acceptance`, 100,000 conversations, 1 million parts, 25,000 people)
is one month of it. The index review runs on that workspace.

**Writes at peak.** Each part is about six to ten row writes once its search document, event,
outbox row, inbox projection and audit row are counted. 500 events a second at peak is therefore a
few thousand row writes a second on the primary, and tens of thousands at 10×. The first number is
comfortable for one PostgreSQL primary. The second is where partitioning and, for the busiest
workspaces, separate hub shards (S3b) carry it.

**Reads.** Reads come mostly from teammates. A teammate working the inbox opens a conversation and
its sidebar a few times a minute, and the list reloads when it changes. 5,000 teammates online is
therefore some hundreds of inbox reads a second, ten or more for every write. Messenger sessions
are mostly idle: they boot, send now and then, and listen. The index review's workload mixes the
inbox, the messenger, the public API and the projections in about those proportions.

**Live connections.** 5,000 teammates and 50,000 messenger sessions is 55,000 connections at once,
550,000 at 10×. S3b measured how long one update takes to reach 1,000 to 10,000 connections and
capped each workspace from that (decision 17, "Live limits" below).

## The service objectives (decision 14)

Measured each month at the edge (what the customer's browser or the teammate's inbox sees, not the
database alone).

| Objective | Target |
|---|---|
| The messenger and the inbox available | 99.9% of the time |
| A customer's message accepted | p95 within 300 ms |
| The inbox's first screen | p95 within 1 s |
| A live update delivered | p95 within 1 s |
| Zoe's reply started | p95 within 2 s (S2's target) |

**The error budget.** 99.9% a month allows 43 minutes and 50 seconds when the messenger or the inbox
is unavailable. A deploy, a migration or an incident spends it. S1's degradation (the polling
fallback, Zoe's handover, keyword search) keeps a partial outage from spending it: a page that
answers with less is available.

**What the targets mean for the database.** Each target leaves the database a share of its time:
- **A message accepted in 300 ms:** the command writes the part, its search document, event and
  outbox row in one transaction. That transaction needs to stay within about 50 ms at p95, leaving
  the rest for the network and the Worker.
- **The inbox's first screen in 1 s:** the first screen is three requests (the inbox, the views
  with their counts, the first page of the open view). Each needs its queries within about 150 ms
  at p95. No list may scan a whole workspace: every list reads one index range and stops at the page.
- **A live update in 1 s:** the update is published after its transaction commits. The hub's fan-out
  is S3b's measurement.
- **Zoe's reply started in 2 s:** S2 measured it on PostgreSQL 17 during a bulk burst. Interactive
  work's p95 wait was 433 ms with lanes, against 62.6 s with one lane.

## The index review (decision 16)

`npm run index:review` (`scripts/index-review.ts`) builds the acceptance-size workspace in a
throwaway PostgreSQL 17 through the real importer and the Intercom stand-in. It then runs a fixed
workload through Relay's own handlers, with `pg_stat_statements` and `auto_explain` on:
- the inbox: the first screen, five views, a conversation and its sidebar, a search within a view,
  people, tickets;
- the public API: lists, a conversation, conversation and contact search;
- the messenger: a new customer boots, writes in and reads their conversations;
- teammates' replies, assignments and closes;
- the inbox's projection and reporting's projection catching up.

When `db/postgres/0120_index_review.sql` exists it is held back, then applied between two runs of the
same workload, so each statement's time is compared before and after.

### The results (8 December 2026)

**The workspace:** 101,000 conversations with 1,003,917 parts and 25,000 people, built in 34.3 minutes.
The built-in views were initialised and projected in 3.5 minutes (reporting's projection of the
imported history is left out at full size, see below).

**The first run, before any fix,** found the inbox's search within a view timing out. Every search
hit the 15-second statement timeout from about 5,000 conversations, and the 20 searches were 300 s
of a 324-second workload at a twentieth of the size. Every other request answered.

**The workload, after the search fix** (150 rounds, 102,724 statements, 206.6 s on one laptop; 192.5 s
once the messenger's list was fixed too,
every request answered[^statuses]). The slowest statements a teammate or a customer waits on, by
mean:

| Request | Statement, mean | Objective's share |
|---|---|---|
| The messenger's list of a customer's conversations | 67 ms before its fix; under 1.6 ms after (never logged at 20 ms, out of the top 25) | 300 ms for the messenger |
| Search within a view | 38 ms | 150 ms a request |
| A view's list with every status | 18 ms | 150 ms |
| A view's list by status (four views) | 13.5 ms | 150 ms |
| The public API's conversation list | 13.5 ms | — |
| People | 9.5 ms | 150 ms |
| Who is waiting to read a reply (each message sent) | 9.4 ms | 50 ms a message |
| Conversation previews | 1.6 ms | 150 ms |

Each is a single index range that stops at its page, so none grows with the workspace's size.

[^statuses]: Apart from two replies to a conversation the workload had closed (409) and one read of a
conversation the first run's erasure had removed (404), as expected.

**Migration 0120, before and after the same workload:**
- **The workload's reads didn't change** (206.6 s, then 206.4 s; each statement within noise).
- **A person's erasure:** 2,325 ms before, 1,832 ms after.
  - Deleting the person's conversations: 338 ms before, 10 ms after. The foreign key's check on
    search documents was 50 ms for each conversation; after, too small to measure.
  - Deleting their search documents (108 ms), view memberships (30 ms) and snapshots (27 ms): each
    under 20 ms after (too quick for `auto_explain` to log).
  - The 1.5 s that remains is the outbox's scrub (below).
- **The cost:** inserting a search document went from 0.59 to 0.85 ms.

### Listed, not added

| What | Measured | Why it waits |
|---|---|---|
| Erasure's outbox scrub (`payload::text ILIKE`) | 1.5 s a person, growing with the outbox | No ordinary index serves a match inside the payload. Erasure is rare and runs as a job nobody waits on. If it grows, either keep a person's ids on outbox rows or prune delivered rows. |
| Reporting's projection of imported history | About 70 ms a conversation, so about two hours for 100,000 after an import | Not the database: its statements total about 7 s of 6 minutes at 5%. It is round trips: four tenant transactions a conversation, each a new connection with the runtime role's safety check, and one insert a part. A batching fix for a later step. It runs in the bulk lane (S2), so nobody waits on it. |
| The inbox projection's queue, read oldest first | 22 ms a batch with 100,000 queued (22 s of a 3.5-minute backfill) | Only during a backfill. In steady state the queue is small. An index on `(workspace_id, created_at, conversation_id)` would serve it. |
| A person's contact changes by contact | Under 20 ms before | The acceptance workspace makes few changes to people. Measured, didn't pay, so left out of 0120. |
| 85 other foreign keys with no index on the referencing columns | — | Most point at small tables never deleted in bulk (brands, roles, teammates). Those on tables the acceptance workspace leaves empty (notifications, mentions, email and channel messages, Zoe's records, delivery events) matter when erasure deletes from them at size. Measure on hosted data before adding: each index costs every insert. |
| The runtime role's safety check on every connection | 6,911 calls in a workload, 0.19 ms each | It is a security check. Its cost is a round trip per transaction, which Hyperdrive's pooling keeps cheap. |
| Rebuilding a view's members | 100 ms, six times | A new or changed view only, in the background. |

## Live limits (decisions 17, 21 and 22)

Measured with `npm run load:hub` (8 December 2026; `docs/SCALE_STEP4.md` has the method and every
number): one workspace's hub on PostgreSQL 17 with 20 teammates connected, a teammate replying to one
customer 20 times at each size.

| Customers connected | Fan-out p50 before the fix | After | A reply reaching the customer, p95, after |
|---|---|---|---|
| 1,000 | 76 ms | 70 ms | 203 ms |
| 5,000 | 97 ms | 74 ms | 234 ms |
| 8,000 | 118 ms | 72 ms | 270 ms |
| 10,000 | not measured | 73 ms | 268 ms |

- **The fix** (decision 22): a reply now checks and counts only the customers of the conversation that
  changed. Before it, each reply cost every connected customer, growing by about 6 ms a thousand; now
  the fan-out is the same at any size (what remains is the teammates' share).
- **The cap:** 8,000 live messenger customers per workspace (`LIVE_CUSTOMER_CAP`), the largest size
  measured cleanly both before and after the fix, with p95 delivery well inside the objective's 1 s.
  Teammates are never counted (decision 21). `RELAY_LIVE_CUSTOMER_CAP` changes it per deployment.
- **Over the cap,** a customer's messenger polls every 5 seconds at once, says live updates are
  paused, and tries live again after 5 minutes.
- **A broadcast** (a sign-out, a finished job hosted) still reaches every customer: 117 ms p50 and
  177 ms at worst at 8,000.
- **Against the load model:** 50,000 messenger sessions across 1,000 workspaces is 50 a workspace on
  average. A single workspace at 8,000 is far beyond the planned largest, and 10× headroom is reached
  by sharding a busy workspace's hub (`docs/RUNBOOK.md`), not by a redesign.
- **Not measured here:** Durable Objects, Hyperdrive and the network. The runbook measures the hosted
  hub before launch and lowers the cap if p95 doesn't stay within 1 s with margin.

## The outbox (decision 20)

Every part, and every job's change of state, writes an outbox row, published once live updates have gone
out. Published rows older than 7 days are removed by the sweep, for every workspace, 1,000 at a time
(`pruneOutbox`, through migration 0121's index). The sweep runs each minute, so it can remove 1.4
million rows a day in a workspace, against about 33,000 parts a day in the planned largest: the outbox
stays at about a week's rows instead of growing forever. If pruning can't keep up, the plan is monthly partitions by `published_at`, so a month goes
with one `DROP`.

## Partitioning (decisions 15 and 19)

**What and when.** Conversation parts are the largest table: 12 million rows a year in the planned
largest workspace, 1.1 billion a year across all. The plan is 16 hash partitions by workspace:
- every key stays as it is (each begins with `workspace_id`), and so do the nine foreign keys that
  point at a part;
- each query names its workspace, so it reads one partition, and each partition's indexes are a
  sixteenth of the size;
- a workspace's rows stay together;
- retention still deletes rows in batches (hash partitions don't make a period one `DROP`; parts are
  removed by erasure and retention per conversation, never by period across workspaces).

**When to switch:** at about 50 million rows in the table, or when its indexes no longer stay in
memory (`docs/RUNBOOK.md`'s capacity table). Not before: partitions cost every query some planning,
and a table this size doesn't need them.

**Events** (`contact_events`, what the messenger and the API record people doing): the same 16 hash
partitions by workspace at the same threshold. Month ranges would make retention a `DROP`, but
the once-per-sender key (`workspace_id`, `dedupe_key`) can't include a month, so they'd lose it.

**The rehearsal** (`db/rehearsal/partition_conversation_parts.sql`, `docs/SCALE_STEP4.md`), on the
acceptance-size workspace through `npm run index:review`:

- **The workspace:** 101,000 conversations with 1,003,917 parts, built in 34.0 minutes, then the same
  150-round workload before and after the switch.
- **The switch, phase by phase:**

  | Phase | Took | Writes |
  |---|---|---|
  | copy (the new table, its indexes and key, the mirror) | 0.08 s | go on |
  | fill (every part copied) | 31.1 s | go on, mirrored |
  | swap (counts checked, keys and names moved, triggers, security, grants) | 0.61 s | wait |
  | validate (the other tables' keys checked, `ANALYZE`) | 0.9 s | go on |

  The write pause is the swap's 0.61 s, measured on 1 million parts. The fill grows with the table.
- **Every query still uses its index:** each statement on parts reads one partition (the planner
  prunes the other fifteen at run time, "never executed" in the plans), by the same index as before.
- **The workload:** 192.3 s before, 197.3 s after. Each statement's mean was within noise; inserting
  a part went from 1.07 to 1.00 ms, a conversation's preview from 0.89 to 1.05 ms.
- **Erasure:** 2,034 ms before, 2,542 ms after (a different person each run). After the switch,
  deleting the person's parts took 247 ms, of which the delete itself was 29.5 ms; before, it was too
  quick to log (under 20 ms). The rest is its key checks, by every sign. Look at it before the real
  switch (`docs/RUNBOOK.md`).
- **What it can't show:** the acceptance workspace is one workspace, so all its rows land in one
  partition. The rehearsal proves the procedure, the pause and the plans; the smaller indexes come
  with many workspaces.
- **Found and fixed in the procedure:** the kept old table's key to conversations stopped erasure
  deleting a conversation.

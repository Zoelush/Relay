# Phase 17, part two: scale and graceful degradation

Phase 17 (`docs/BUILD_PHASES.md`) has four parts. The Intercom importer is done
(`docs/IMPORT_PLAN.md`); this is the second part: surviving real customers. It covers:
- prove the system holds under load;
- fail gracefully when a part of it doesn't;
- state the targets as service objectives.

Observability and restore, and the launch checklist, wait until asked.

## Decisions (asked, 2 December 2026)

1. **When the AI provider is down, Zoe hands over at once.**
   - Trigger: a model call that fails, after the workspace's fallback provider if it has one.
   - Zoe hands the conversation to the team straight away with her usual handover message, and a
     teammate sees why in an internal note.
   - **Breaker:** after repeated failures she stops calling the model for that workspace for a few
     minutes, and new conversations go straight to the team. Then she tries again with one call.
2. **When live updates are down, the inbox and the messenger poll, and say so.**
   - After about 10 seconds without a connection, they fetch new messages every 5 seconds.
   - They show a quiet notice: *"Live updates paused, refreshing every few seconds"*.
   - They switch back by themselves when the connection returns.
3. **When Zoe's vector store is down, search falls back to keywords.**
   - Zoe and the inbox's article suggestions use the help center's keyword search, still within what
     each customer may see.
   - Each answer records that it came from the fallback.
   - The inbox's own search is in PostgreSQL already.
4. **When the analytical store is down, the inbox is unaffected.** Reports say they're unavailable;
   nothing else waits on them. (The build plan's own wording.)
5. **Three steps:**
   - **S1** — the four fallbacks, each a test;
   - **S2** — priority lanes and backpressure, so bulk work (outbound sends, imports, reporting)
     can't starve inbound messages, Zoe and deliveries; measured on PostgreSQL 17;
   - **S3** — the load model and service objectives (`docs/SCALE.md`): an index review, a
     partitioning plan and websocket limits measured locally, with the hosted parts as a runbook.
6. **Hosting-dependent work is local now, hosted later**, as for the importer. Read replicas, the
   realtime tier's horizontal scaling and production queues get a runbook and a named TODO.

## S2 decisions (asked, 3 December 2026)

7. **Three lanes.**
   - **Interactive:** a person is waiting. This covers Zoe's replies, channel deliveries, inbound
     messages, file scans, workflow and procedure resumes, and calls.
   - **Background:** soon, but nobody is waiting. This covers webhooks, the AI index, checks, alerts
     and charges.
   - **Bulk:** large and patient. This covers imports, outbound launches, reporting's projection,
     exports and retention.
8. **Bulk gives way two ways.**
   - Interactive work is always taken first. Hosted, each lane has its own Cloudflare queue with its
     own concurrency; locally, the runner does the same.
   - A bulk job also checks, before each step, whether interactive work is waiting in its workspace,
     and pauses briefly if so.
9. **Outbound is paced adaptively, with a ceiling.** A launch enters people up to a per-workspace
   ceiling per minute. It slows while interactive work is waiting and speeds back up when that
   clears.
10. **Workspaces take turns within a lane.** One workspace's large import doesn't delay another's
    projection or launch.
11. **The target:** during a bulk burst on PostgreSQL 17 (an import, a large outbound launch and a
    reporting projection), interactive work's p95 wait stays under 2 seconds. The wait runs from
    queued to started. The bulk work must still finish.
12. **The outbound ceiling is 6,000 people a minute per workspace**, until plans set their own.
    Settings › Outbound can lower it.

## S3 decisions (asked, 4 December 2026)

13. **Plan for the first year, with 10× headroom.**
    - 1,000 workspaces; the largest has 100,000 conversations a month.
    - Across all workspaces: 300,000 conversations and 3 million parts a day.
    - Online at once: 5,000 teammates and 50,000 messenger sessions.
    - Peak: 500 events a second.
    - Headroom to 10× without a redesign.
14. **The service objectives**, monthly and measured at the edge:
    - **Availability:** the messenger and the inbox available 99.9% of the time.
    - **Latency, p95:**
      - a customer's message accepted in 300 ms;
      - the inbox's first screen in 1 s;
      - a live update delivered in 1 s;
      - Zoe's reply started in 2 s (S2's target).
15. **Partitioning is planned and rehearsed, not applied.** The plan covers parts and events, with
    the numbers that decide it. The rehearsal runs on a copy of the acceptance-size workspace:
    convert, check that every query still uses its index, and time the switch. The schema doesn't
    change yet.
16. **The index review fixes its clear wins.**
    - It runs `pg_stat_statements` on the 100,000-conversation workspace while the inbox, the
      messenger, the API and reporting's projection are exercised.
    - Indexes that clearly pay go in an additive migration, each with its plan before and after.
    - The rest are listed with reasons.
17. **Live connections are measured and capped.**
    - The measurement: how long one update takes to reach 1,000 to 10,000 connections.
    - The cap: a per-workspace cap set from that. Over the cap, a new connection is refused
      politely and the client polls, as S1's fallback does.
    - A runbook covers sharding a workspace's hub.
18. **Two steps:**
    - **S3a** — the load model, the objectives (`docs/SCALE.md`), the index review and its
      migration;
    - **S3b** — the partitioning rehearsal, the live-connection limits and the hosted runbook.

## S3b decisions (asked, 8 December 2026)

19. **Conversation parts are hash-partitioned by workspace,** 16 partitions, in the plan and the
    rehearsal. Every key and the five foreign keys that point at a part stay as they are. Each
    partition's indexes stay smaller, and a workspace's rows stay together. Retention still deletes
    rows one at a time.
20. **The outbox is pruned:** the retention sweep deletes rows published more than 7 days ago. No
    schema change. Monthly partitions stay in the plan in case pruning can't keep up.
21. **Only messenger customers count toward the live cap.** Teammates always get a live connection.
22. **The hub's fan-out is measured, then fixed:** each update computes unread counts only for the
    customers of the changed conversation, not for every customer connected. The cap is then set from
    the measurement after the fix.

Taken as defaults, not asked:
- **The hub is measured locally:** the same `RealtimeClient` and fan-out code on real PostgreSQL 17,
  with real WebSocket clients. Durable Objects and Hyperdrive can't be measured here, so the
  runbook includes measuring the hosted hub before launch.
- **The hosted runbook** (`docs/RUNBOOK.md`) covers operating what phase 17 built:
  - deploys and migrations (including building indexes `CONCURRENTLY`);
  - watching capacity against `docs/SCALE.md`;
  - what to do in each degradation (S1);
  - the lanes (S2);
  - the partition switch;
  - the live cap and sharding a workspace's hub;
  - the error budget.

  On-call and incident process are the launch checklist's, later.

Found while building S3b, and decided on the recommended side:
- **Nine foreign keys point at a part, not five:** eight from other tables and the table's own (an
  edit to the part it supersedes). The rehearsal moves all nine.
- **Pruning the outbox is the sweep's, not the retention job's:** the retention job runs only where a
  workspace has a policy, and decision 20 applies to every workspace. `pruneOutbox` runs in the sweep
  beside `pruneAudit`. A workspace's own shorter logs policy still prunes sooner.
- **Pruning needs an index:** without one, the sweep would read every published row each minute to
  find a week-old one. Migration 0121 adds a partial index on published rows; no table changes.

## Progress

- **S1** — merged (#138; `docs/SCALE_STEP1.md`, migration 0118).
- **S2** — merged (#139; `docs/SCALE_STEP2.md`, migration 0119): during a bulk burst on PostgreSQL 17,
  interactive work's p95 wait was 433 ms (965 ms inside the shared suite), against 62.6 s with one lane.
- **S3a** — merged (#141; `docs/SCALE_STEP3.md`, `docs/SCALE.md`, migration 0120): the load model and
  objectives, and the index review on the 100,000-conversation workspace. Two queries rewritten (the
  inbox's search within a view, the messenger's conversation list) and the indexes erasure needs.
- **S3b** — done locally (`docs/SCALE_STEP4.md`, `docs/RUNBOOK.md`, migration 0121): the hub's fan-out
  measured and fixed (72 ms at 8,000 customers, from 118 ms), the live cap at 8,000 customers a
  workspace, the outbox pruned after a week, and conversation parts switched to 16 partitions and back
  on the 100,000-conversation workspace (a 0.61 s write pause).

## The steps

- **S1 — graceful degradation:**
  - Zoe's handover and breaker when the model is down;
  - the inbox's and the messenger's polling fallback;
  - keyword search when the vector store is down;
  - the inbox untouched by a down analytical store.

  Each is a unit test, with an end-to-end happy path and a failure path.
- **S2 — priority lanes and backpressure:**
  - jobs in lanes (interactive before bulk);
  - bulk work yielding while interactive work waits;
  - outbound sends paced by it;
  - throughput measured on PostgreSQL 17 with a burst of both.
- **S3 — the load model and objectives:**
  - targets (workspaces, conversations a day, parts, concurrent teammates and messenger sessions,
    events a second, reads to writes), derived as service objectives;
  - an index review with `pg_stat_statements` on the acceptance-size workspace;
  - the partitioning plan for parts and events;
  - websocket limits;
  - the hosted runbook.

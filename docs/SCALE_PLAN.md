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

## Progress

- **S1** — done locally (`docs/SCALE_STEP1.md`, migration 0118).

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

# Phase 17, part three: observability and restore

Phase 17 (`docs/BUILD_PHASES.md`) has four parts:
- the Intercom importer (`docs/IMPORT_PLAN.md`), done;
- scale and graceful degradation (`docs/SCALE_PLAN.md`), done;
- observability and restore, this part;
- the launch checklist (`docs/LAUNCH.md`), which waits until asked.

The build plan asks for three things:
- **Distributed tracing** from the messenger through the API, the job queue, the model provider and
  back. One trace id should show in the support tooling, so one customer's one conversation can be
  debugged.
- **Dashboards and alerts** on the service objectives (`docs/SCALE.md`), plus business alerts:
  - message delivery failures;
  - webhook failure rates;
  - spikes in Zoe's escalation rate;
  - outbound send anomalies.
- **A backup and restore rehearsal**, with a measured recovery time and a runbook.

## Decisions (asked, 8 December 2026)

1. **Trace ids go on records, not in a span table.**
   - A W3C trace id (`traceparent`) flows through every hop.
   - Relay's own records store it, and one conversation's trace is rebuilt from them. Those records
     are messages, jobs, deliveries, model calls and webhooks.
   - Each hop also writes its timing as a structured span log line: names, ids and durations, never
     content. Once hosted, the logs are exported as OpenTelemetry.
   - There's no new high-volume table. A span row per hop would be about 15 million rows a day at the
     load model's peak.
2. **Relay support staff and the workspace's admins see a conversation's trace.**
   - Staff see it through the existing read-only support access (phase 16, C7b), with each view
     audited.
   - Teammates who manage the workspace (`workspace.manage`) get a Trace panel on the conversation.
   - A trace shows internals, not message text: job kinds, the model and provider, delivery
     attempts, timings and outcomes.
3. **Customers see a short code on errors.** When sending fails in the messenger, the error shows the
   trace id's first 8 characters to quote. Support finds the conversation's trace from it.
4. **One trace covers every hop the build plan names:**
   - the messenger's send;
   - the API;
   - the message saved;
   - jobs queued and run;
   - Zoe's model calls (provider, model, time, outcome) and her connector calls;
   - her reply;
   - back out: the live update published, channel and email deliveries, and webhooks.
5. **Dashboards and alerts live on a staff-only Operations page, with alert email.**
   - Per-minute rollups go into PostgreSQL. The page shows:
     - each objective with its error budget;
     - delivery failures;
     - the webhook failure rate;
     - Zoe's escalation rate;
     - outbound sends against their usual pattern.
   - Burn-rate and anomaly rules email an on-call address set in deployment config.
   - Export to a hosted vendor comes later.
6. **The restore rehearsal measures three recoveries** on the 100,000-conversation workspace, on
   PostgreSQL 17:
   - a full restore from a base backup;
   - point-in-time recovery, replaying the write-ahead log to just before a bad change;
   - recovering one workspace's data into the live database without touching the others.

   Each recovery gets a measured recovery time and recovery point. The runbook covers Neon's branch
   restore for hosted.
7. **Targets: 1 hour to recover, at most 5 minutes of writes lost.**
   - The recovery time objective (1 hour) applies to the whole database and to one workspace.
   - The recovery point objective is 5 minutes.
   - One bad incident spends about a month and a half of the 99.9% budget (43 minutes a month).
8. **Three steps**, each merged before the next:
   - **O1**: trace ids end to end, the Trace panel and the customer's error code;
   - **O2**: the per-minute rollups, the Operations page and the alerts;
   - **O3**: the backup and restore rehearsal and its runbook.

Taken as defaults, not asked:
- **The model provider isn't sent the trace id.** It's recorded on Relay's own model-call row, and
  nothing new about the customer leaves Relay.
- **Trace ids live as long as their records.** Span logs live as long as the hosted log store keeps
  them.

## Progress

- **O1** — done locally (`docs/OBSERVABILITY_STEP1.md`, migration 0122): one trace from the messenger's
  send through the API, jobs, Zoe's model and connector calls, her reply and back out (live update,
  deliveries, webhooks), kept on the records; the Trace panel; the customer's reference and
  Settings › Traces.
- **O2** — not started.
- **O3** — not started.

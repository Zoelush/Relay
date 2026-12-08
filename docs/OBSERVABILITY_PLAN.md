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

## Decisions for O2 (asked, 8 December 2026)

9. **Staff sign in at `/ops`, on Relay's own host.**
   - They use Relay's support identity provider and staff list (`RELAY_SUPPORT_OIDC_*`,
     `RELAY_SUPPORT_STAFF`).
   - A session lasts at most 8 hours. Each view is kept in the operations tenant's audit log.
   - No workspace grant is needed: the page shows counts, timings and workspace ids, never
     conversations, people or text.
10. **Request counters plus records.**
    - Each API process counts its requests in memory: the outcome and fixed latency buckets.
    - About once a minute it adds them to that minute's rows.
    - The sweep derives everything else from Relay's records, per workspace:
      - live-update delay;
      - Zoe's reply wait;
      - channel delivery failures;
      - webhook failures;
      - Zoe's handovers;
      - outbound sends.
11. **Operator data lives in a reserved tenant, `relay-ops`.** It is under the same row-level security,
    with the workspace it describes as a column (`subject`). A workspace's records are read in its own
    transaction and written in the operations tenant's, never in one statement.
12. **Alert rules.**
    - **Objectives:**
      - urgent at a 14× burn rate over both 1 hour and 5 minutes;
      - warning at 6× over both 6 hours and 30 minutes.
    - **Business signals** over 15 minutes, each with a minimum volume:
      - channel delivery failures over 5%;
      - one workspace's webhook failures over 25%;
      - Zoe's handover rate double its usual for that hour;
      - outbound sends 3× their usual rate, or stalled while a launch has people waiting.

Taken as defaults for O2, not asked:
- **Retention:** minute rows are kept 14 days and hourly rows about 400 days.
- **Minimum volume:** 20 events in a rule's shortest window.
- **One open alert per rule and workspace.**
  - An alert resolves after 2 checks in a row that are back to normal.
  - It is emailed on opening and on resolving, to the on-call address in deployment config
    (`RELAY_ONCALL_EMAIL`).
  - The email goes through the existing alert path (`email.alert`, `sendAlert`) and its suppression
    list.
- **The `relay-ops` workspace row is made on first use,** since jobs, alerts and the audit log refer to
  it. Nobody is a teammate there, so no sign-in reaches it but `/ops`.
- **"Usual"** is the same hour of the day over the 7 days before.

## Progress

- **O1** — merged (#143; `docs/OBSERVABILITY_STEP1.md`, migration 0122): one trace from the messenger's
  send through the API, jobs, Zoe's model and connector calls, her reply and back out (live update,
  deliveries, webhooks), kept on the records; the Trace panel; the customer's reference and
  Settings › Traces.
- **O2** — done locally (`docs/OBSERVABILITY_STEP2.md`, migration 0123): per-minute rollups in the
  `relay-ops` tenant (request counters plus the sweep's records), the staff-only Operations page at
  `/ops` (objectives and error budgets, signals, alerts), and burn-rate and business alerts emailed to
  on-call.
- **O3** — not started.

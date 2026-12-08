# Phase 17, O1: one trace from the messenger and back

Branch `feature/observability-tracing`. Plan: `docs/OBSERVABILITY_PLAN.md` (decisions 1 to 4).
Migration `db/postgres/0122_trace_ids.sql`, rollback `db/rollback/0122_trace_ids.sql`. No feature
flag: recording trace ids is infrastructure, and the panel and page are read-only.

## What it does

- **One trace per customer action** (decision 1, W3C trace context):
  - The messenger starts a trace for each request and sends `traceparent`.
  - The API continues it, or starts one when there's none (the inbox, the REST API, inbound
    channels), and answers with its own `traceparent`.
- **The trace id rides on the records** each action writes (decision 4):
  - the conversation's parts (the customer's message, Zoe's reply, state changes);
  - jobs, and the outbox row behind each live update;
  - Zoe's model calls, now with their time and outcome, and her connector calls;
  - channel deliveries;
  - webhook events and their deliveries.
- **A job continues the trace it was queued in**, so Zoe's work and her reply share the customer's
  trace. So does each webhook attempt, however late it runs.
- **Each hop is a span line:** the request, the job, each model call, each connector call, the live
  update published, and each webhook attempt.
  - A line holds names, ids, timings and outcomes, never content.
  - The Worker writes them to its log, to be exported as OpenTelemetry once hosted.
  - Locally they're off unless `RELAY_TRACE_LOG=1`.
- **The Trace panel** (decision 2) sits in the conversation's details, for teammates who manage the
  workspace (`workspace.manage`) and for Relay support under a grant (read-only, each view audited).
  - It shows each trace, newest first: every hop in time order, with how long it took, whether it
    worked, and its lane, wait, model, provider, status code or attempts.
  - It never shows what was written, sent to a model, or passed to a connector.
  - "Copy trace" copies a trace as text, for a support ticket.
- **Customers see a reference** (decision 3). When a messenger request fails, the error shows
  "Reference: " and the trace id's first 8 characters, translated into the messenger's 8 languages.
  Settings › Traces (Developers, for the same teammates) finds the conversations behind a
  reference and opens one.

## How the trace is carried

- `server/trace.ts` keeps the current trace in `AsyncLocalStorage`. Workers have it through
  `nodejs_compat`, already on, and Node has it locally.
- **`span(name, attributes, work, within?)`** runs `work` as a child of the current span, of a
  recorded trace id, or of a parsed `traceparent`; with none, it's a new trace.
  `recordSpan` writes a span measured elsewhere.
- **`tenant()`** sets `relay.trace_id` beside `relay.workspace_id`, in the same statement, so it
  costs no extra round trip. It reads the id through `setTraceSource`, which `trace.ts` registers.
  `db.ts` is shared with the agent's and messenger's browser bundles, which can't load
  `node:async_hooks`; the agent build found it.
- **Migration 0122** gives each traced table a `trace_id` column that defaults to
  `NULLIF(current_setting('relay.trace_id', true), '')`. No insert in the codebase changed: whatever
  a traced request or job writes carries its trace. Database triggers that write webhook events
  inherit it too.
- **Two places pass a trace on by hand:**
  - `runJob` runs each job inside `span("job <kind>", …, job.trace_id)`;
  - the webhook fan-out copies each event's trace onto its deliveries, since the fan-out runs in a
    later transaction.
- **Model calls are timed by `timedCall`** (`server/ai-privacy.ts`), around Zoe's classifier and
  answer calls and a procedure's classifier. The call's record keeps `duration_ms` and `outcome`.
- **The way back:** `drainConversationOutbox` records a "realtime publish" span per traced row:
  how long it waited, then the fan-out.

## The Trace panel and the reference

- `GET /v1/agent/trace?conversation=` (`readTrace`, `server/trace-view.ts`) answers
  `{ allowed: false }` to anyone without `workspace.manage`. The panel then shows nothing, and no 403
  shows up in the network log for an everyday teammate.
- **Each step is placed when it happened:** a job when it started, a live update when it was
  published, a delivery or webhook when it was sent. A job queued in the same transaction as the
  message has that transaction's start as its `created_at`, which is earlier than the message's own
  time, so ordering by `created_at` put the job first. The e2e happy path found it.
- It rebuilds at most the 30 newest traces from the records:
  - each part saved;
  - jobs, with their lane, the wait before they started (`jobs.started_at`, new), attempts and last
    error;
  - model calls, placed at their start;
  - connector calls;
  - the live update, from the outbox, kept for a week;
  - channel deliveries;
  - webhook deliveries.
- A restricted role sees only the conversations it may see, as everywhere else.
- `GET /v1/agent/trace-lookup?code=` (`findTrace`) takes 8 hex characters, or a whole trace id, in
  any case. It reads an index on the code (`left(trace_id, 8)`), within the workspace and the
  teammate's scope. A request that saved nothing, such as a refused message, finds nothing, and the
  page says so.

## Migration 0122

- **Columns:** `trace_id` on `conversation_parts`, `jobs`, `outbox`, `ai_model_calls`,
  `ai_connector_calls`, `channel_deliveries`, `webhook_events` and `webhook_deliveries`. Also
  `duration_ms` and `outcome` on `ai_model_calls`, and `started_at` on `jobs`.
- **No table is rewritten:** each column is added without a default, then given one. Existing rows
  read NULL.
- **Partial indexes on `trace_id IS NOT NULL`,** so each starts empty: the code on parts, and the
  trace on jobs, the outbox and webhook deliveries. Model calls, connector calls and deliveries are
  read by conversation through their existing indexes.
- **Rollback** drops the indexes and columns. The earlier code never reads or writes them.
- **The partition rehearsal** (`db/rehearsal/`) now builds and renames the code index too.

## Tests

- **Unit:** `tests/trace.test.ts`:
  - **Context and spans:** `traceparent` is parsed strictly (all-zero ids and version `ff`
    refused); spans nest and continue a recorded id or a caller's `traceparent`; route names drop
    ids.
  - **A message's whole journey:** a messenger send with a `traceparent` through the API, its
    parts, the job and the outbox, then `ai.reply` with both model calls (time and outcome on the
    record, nothing sent in the span), Zoe's reply, and the live update published. A send without
    one starts its own trace, and a failed model call is recorded as failed. Then:
    - the Trace panel's order, labels and absence of text;
    - the reference (any case, or the whole id), an unknown one and an invalid one;
    - a teammate without `workspace.manage` (no panel, 403 on lookup);
    - another workspace (nothing found).
  - **Webhooks:** a REST request's trace reaches its webhook event, the delivery and both attempts
    (a 500, then a 200).
- **End-to-end:** `tests/browser/tracing.spec.ts` (ports 9258/9259):
  - **happy path:** a customer writes in and Zoe answers. The Trace panel shows the message, the
    job and its wait, the classifier, her reply and the live update, in order and without the
    customer's words. The reference, pasted in Settings › Traces in capitals, finds the
    conversation and opens it.
  - **failure path:** a blocked customer's message is refused and the error shows its reference.
    The reference finds no conversation and the page says so, and a malformed one is refused in
    words.

## Left for later

- **Exporting spans as OpenTelemetry** from the hosted Worker's logs. The lines are already shaped for
  it: trace, span, parent, name, start, duration and outcome.
- **O2** reads the same records for the objectives (a job's wait, a model call's time, deliveries,
  webhook failures).

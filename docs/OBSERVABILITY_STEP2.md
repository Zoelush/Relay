# Phase 17, O2: rollups, the Operations page and alerts

Branch `feature/observability-operations`. Plan: `docs/OBSERVABILITY_PLAN.md` (decisions 9 to 12,
asked 8 December 2026). Migration `db/postgres/0123_operations.sql`, rollback
`db/rollback/0123_operations.sql`. There's no feature flag: it is operator infrastructure, it shows
nothing to workspaces, and without the support identity provider nobody can sign in.

## What it does

- **Per-minute rollups in PostgreSQL** (decision 10), in the reserved tenant `relay-ops` (decision 11).
  - **Requests** are counted in memory by each API process (`countRequest`, from `handleApi`): the
    outcome and cumulative latency buckets (under 100 ms, 300 ms, 1 s, 2 s and 5 s).
    - About once a minute they are *added* to that minute's rows (`flushCounters`). Hosted, the write
      goes through `ctx.waitUntil`, so it never delays a response.
    - Counts that can't be written go back into memory for the next flush.
  - **Records** give the rest. Each sweep re-derives one workspace's last 16 minutes
    (`rollupWorkspace`), at most once a minute per workspace:
    - the live-update delay, from the outbox;
    - Zoe's reply wait, from `ai.reply` jobs;
    - channel delivery failures;
    - webhook attempts and failures;
    - Zoe's handovers, from her decisions;
    - outbound sends;
    - outbound entries overdue by 15 minutes.

    Re-deriving *replaces* those minutes, so a delivery that fails late is still counted.
  - The check rolls up the last two hours into `ops_hours`. Minute rows are kept 14 days and hourly
    rows 400.
- **The Operations page** at `/ops`, on Relay's own host (decision 9), for Relay staff only. It is
  rendered on the server, has no script, uses a CSP-hashed stylesheet and reloads every minute.
  - **Open alerts**, urgent first.
  - **The service objectives** (`docs/SCALE.md`), each with:
    - its target;
    - the last hour's events, bad share and a p95 bound from the buckets;
    - its burn rate over 5 minutes and 1 hour;
    - what's left of its 30-day error budget.
  - **Signals over the last 15 minutes:**
    - channel delivery failures;
    - webhook failures, and which workspaces they come from;
    - Zoe's handover rate against her usual for this hour;
    - outbound sends against their usual quarter hour.
  - **Alerts resolved** in the last 7 days.
  - **Counts, timings and workspace ids only:** never a conversation, a person or anyone's words.
- **Alerts** (decision 12; `evaluate` in `server/ops-rules.ts`), checked once a minute by whichever
  sweep claims the check (`ops_marks`):

  | Rule | Fires when | Severity |
  | --- | --- | --- |
  | `burn_fast:<objective>` | burn rate ≥ 14× over both 1 hour and 5 minutes | urgent |
  | `burn_slow:<objective>` | burn rate ≥ 6× over both 6 hours and 30 minutes | warning |
  | `delivery_failures` | over 5% of channel deliveries failed in 15 minutes (service-wide) | urgent |
  | `webhook_failures` | over 25% of one workspace's webhook attempts failed in 15 minutes | warning |
  | `handover_spike` | Zoe's handover rate is over 2× her usual for this hour, and 5 points up | warning |
  | `outbound_surge` | sends in 15 minutes are at least 3× the usual quarter hour | warning |
  | `outbound_stalled` | entries are overdue by 15 minutes and nothing was sent in 15 minutes | warning |

  - **Minimum volume:** 20 events in the rule's shortest window.
  - **"Usual"** is the same hour of the day over the 7 days before. A workspace with no history isn't
    judged against one.
  - **One open alert per rule and workspace,** enforced by a unique partial index. It resolves after 2
    normal checks in a row.
  - Opening and resolving are each emailed to `RELAY_ONCALL_EMAIL`. The email goes through
    `email.alert` (`sendAlert`, kind `ops`) and the operations tenant's suppression list, like every
    alert. Without an address, alerts are only on the page.

## Staff sign-in at /ops

- **The routes:**
  - `GET /ops/signin` starts an OIDC login with the support identity provider and staff list
    (`RELAY_SUPPORT_OIDC_*`, `RELAY_SUPPORT_STAFF`): PKCE, state and nonce. The login is bound to the
    browser by the HttpOnly `relay_ops_login` cookie, on `/ops` only, for 10 minutes.
  - `GET /ops/callback` uses the login once and exchanges the code with `exchangeCode`, the same
    checks as single sign-on. It then admits only a verified email on the staff list (`admitOps`).
  - `POST /ops/signout` is refused from another site.
- **A session** is the HttpOnly `relay_ops` cookie, on `/ops` only, for 8 hours. It is kept as a
  SHA-256 hash.
  - It is no teammate, in no workspace.
  - Nothing in the agent API accepts it, and the support session (`relay_sup_…`) doesn't open
    `/ops`.
- **The operations tenant's audit log** keeps every sign-in, refusal (with its reason), view and
  sign-out (`ops.*`), with the staff member's email as the actor.
- **The workspace row is made on first use** (`ensureOpsTenant`), with the email channel's features,
  since jobs, alert emails and the audit log refer to it. Nobody is a teammate there.
- **Routing:**
  - The Worker sends `/ops` to `handleApi`, behind `RELAY_ENABLED`.
  - The local relay serves it on the API's port (`http://127.0.0.1:8788/ops`). There, Rae (in the
    stand-in provider) is staff, and alerts go to `oncall@relay-staff.test`, which `/dev/outbox`
    shows.

## The sweep

- **Each workspace's sweep** runs `rollupWorkspace`, then `checkOperations`. When the check ran, the
  Worker dispatches the operations tenant's jobs (its alert emails), since that tenant isn't in the
  workspace registry. The local relay takes them with every other workspace's waiting jobs.
- **Each record query reads one index range** for one workspace, from the window's start.
  `tests/ops.test.ts` explains each with sequential scans off and fails on a `Seq Scan`. The indexes
  are migration 0123's, plus `outbox_published` (0121) and `outbound_entries_meter` (0094).
- **A workspace's records are read in its own transaction,** then written in the operations tenant's,
  never in one statement.

## Migration 0123

- **Tables:** `ops_minutes`, `ops_hours`, `ops_marks`, `ops_alerts`, `ops_logins` and
  `ops_sessions`.
  - Each holds only `workspace_id='relay-ops'` (a check), under forced row-level security.
  - The workspace a row describes is its `subject`, empty for the whole service.
  - Unique: one open alert per rule and subject.
- **`email_alerts`** gets the `ops` kind, `ops_alert_id` and `ops_event` (opened or resolved), and a
  unique index on alert, event and address.
- **Indexes for the sweep's reads:**
  - `jobs(workspace_id, created_at) WHERE kind='ai.reply'`;
  - `channel_deliveries(workspace_id, created_at)` for finished deliveries;
  - `webhook_attempts(workspace_id, attempted_at)`;
  - `ai_answers(workspace_id, created_at)`;
  - `outbound_entries(workspace_id, due_at) WHERE status='pending'`.

  The webhook-attempts and Zoe-decisions indexes also serve existing reads that had none: the
  attempts' pruning, and Zoe's monitors' 8-day window. Measuring them with `npm run index:review` on
  the 100,000-conversation workspace is left to the hosted rollout, since this step adds reads and
  changes none.
- **Rollback** drops all of it. It removes `ops` alert emails before the earlier kind constraints
  come back.
- **Erasure and the test workspace's copy** list the new tables as the operations tenant's own:
  never copied, and holding no customer's data.

## Tests

- **Unit:** `tests/ops.test.ts`:
  - **The rules:**
    - burn rates fire on both windows (urgent and warning), not on a short blip or below the minimum
      volume;
    - a latency objective allows 5% slow;
    - each business rule, its usual and its volume, with the words for page and email;
    - the p95 bound.
  - **The rollups:**
    - two processes' request counters added together;
    - Zoe's jobs, live updates and webhook attempts derived per workspace, once a minute, and
      replaced when derived again;
    - each record query on an index;
    - the operations tenant and a workspace unable to read each other's rows;
    - the page's numbers.
  - **The alerts:**
    - a failing workspace's webhooks open one alert, kept open while failing;
    - it is emailed through `sendAlert` to on-call and resolved after two normal checks, with a
      second email;
    - a suppressed on-call address is sent nothing;
    - hours are rolled up.
  - **Access:**
    - someone off the staff list is refused, and staff get a hashed session;
    - with no session, or a made-up one, the page shows only the sign-in;
    - the page's CSP;
    - sign-out from another site is refused, and from the page it ends the session;
    - the audit trail;
    - without the identity provider set up, the page says so;
    - `handleApi` routes `/ops`.
- **End-to-end:** `tests/browser/operations.spec.ts` (ports 9260 to 9262):
  - **happy path:**
    1. A webhook made in Settings points at a receiver that answers 500, and a customer writes in.
    2. The sweep's rollup and check open the workspace's webhook alert, and on-call is emailed
       (without the customer's words).
    3. Rae signs in at `/ops` through the stand-in provider. She sees the alert, the objectives with
       the requests just made, and the signals with the failing workspace. Her view is audited.
    4. Signing out ends the session.
  - **failure path:** someone off the staff list, and someone who cancels at the provider, are
    refused in words and shown nothing; both refusals are audited.

## Left for later

- **Exporting to a hosted vendor** (decision 5). The minute rows and span lines are shaped for it.
- **Paging:** alerts are email only. A pager hooks in where `emailAlert` queues the email.
- **Per-workspace objectives:** requests are counted service-wide. A workspace's own signals come from
  its records.
- **O3:** the backup and restore rehearsal and its runbook.

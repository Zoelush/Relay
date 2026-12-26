# Phase 17, L3a: the status page

L3a gives Relay a public status page that doesn't go down with Relay. It shows each part of Relay in
words with 90 days of history, and the incidents staff post. Decisions 25 to 29 are in
`docs/LAUNCH_PLAN.md`, with decision 3 from the first round. No migration.

## The pieces

- **`lib/status.ts`** is shared by Relay and the status Worker, and imports nothing. It holds:
  - the parts and the objectives each depends on;
  - the snapshot and incident shapes, and the checks on both (`snapshotProblem`, `postProblem`);
  - signing (`signStatus`, `verifyStatus`).
- **`server/status-site.ts`** is the status Worker's logic: its routes, the page and the feed. It
  imports only `lib/status.ts`, so it never touches Relay's database.
- **`workers/status.ts`** is the Worker. It keeps its state in one Durable Object (`StatusObject`),
  which also orders writes, and caches the page and feed at the edge for a few seconds.
  `scripts/worker-config.mjs` writes its config (`.wrangler/deploy-<name>/status.json` since H1) when
  `RELAY_STATUS_HOST` is set.
- **`server/status.ts`** is Relay's side: each part's state, the snapshot, and the push after the
  minute's check (`afterCheck` in `server/ops.ts`).
- **`server/status-client.ts`** sends signed writes and reads incidents. `/ops` and
  `npm run status:post` use it. It imports nothing of Relay's, so the command works when Relay is down.
- **Locally**, `scripts/local-status.ts` runs the same logic on a loopback port with its state in
  memory. `npm run dev:relay` starts one at host port + 2 (8791 by default).

## What the page says (decisions 26 and 27)

The four parts are the messenger, the inbox, live updates and Zoe. Each depends on objectives from
`server/ops-rules.ts`.

- **Outage:** half or more of the last 5 minutes' requests failed (the availability objective), with
  at least the minimum volume.
- **Degraded:** a fast or slow burn on any of the part's objectives, the same lines as `/ops`'s alerts.
- **Operational:** otherwise, including when there's too little traffic to judge.
- **The bars:** each of the last 90 days is "met" when every objective stayed within its budget,
  "missed" when one didn't, or "no data" without traffic. They're read from `ops_hours`, summed over
  the service in one index range.
- **On a phone** the bars show the last 30 days, so a missed day stays visible. The line under them
  still covers all 90.
- **No figures and no workspace ids** leave Relay. A test checks the snapshot names no workspace.
- **An open incident's stated effect wins** over the measured state until it's resolved.
- **Snapshots stop:** after 3 minutes without one, the page says it can't see Relay's state and when
  Relay last reported. Each part shows "Unknown", unless an incident says otherwise.
- **The page** has no script, one stylesheet hashed into its CSP, `frame-ancestors 'none'`, and it
  reloads every minute. It's in English.

## Incidents (decisions 28 and 29)

- **Where they live:** on the status Worker. Each has a title, its effect on parts, and updates
  (investigating, identified, monitoring, resolved). Resolving one clears its effect, and a later
  update reopens it. Resolved incidents are kept 90 days.
- **Posting from `/ops`:** the Operations page gains a Status page section.
  - It lists the open incidents, each with its own update form, and a form for a new one.
  - Posting needs a staff session and a same-site form.
  - Each form carries an idempotency key, so a double click posts once.
  - What was posted, and by whom, is copied to the operations tenant's audit log
    (`ops.status_posted`).
  - If the status page refuses or can't be reached, nothing is posted, and staff are told how else to
    post, with what they typed kept.
  - With the forms on it, the Operations page no longer reloads itself, so nothing typed is lost.
- **Posting with `npm run status:post`:** it posts straight to the status Worker when Relay is down,
  using `RELAY_STATUS_ORIGIN` and `RELAY_STATUS_SECRET`. `--list` shows the incidents. Relay may be
  down, so it writes no audit copy: the operator says what they posted in the incident channel.
- **Following:** the Atom feed (`/feed.atom`) has every update of every incident, newest first. The
  status Worker keeps no subscriber and no personal data.

## Signing

Every write (a snapshot, an incident, an update) is signed with HMAC-SHA256 over its time and body,
using `RELAY_STATUS_SECRET` (at least 32 characters, set on both Workers).

- A write more than 5 minutes from the status Worker's clock is refused.
- A snapshot is kept only if it's newer than the one held, so a late retry never goes back in time.
- Without the secret, nothing can be written.

## Tests

- **`tests/status.test.ts`**:
  - each part's state from its objectives, and the day verdicts;
  - signing: wrong secret, a changed body, too old, too short a secret;
  - the snapshot read from the operations tenant, with no workspace id, then pushed and recorded;
  - a failed push logged by fingerprint only;
  - the page in words, its bars, the CSP and staleness;
  - incidents: kept once per key, their effect winning, resolved, refused when unknown, and the feed;
  - `/ops` posting: signed in and same-site only, a refusal keeping what was typed, the audit copy,
    the status page unreachable, and the page not set up;
  - `status:post`'s arguments.
- **`tests/browser/status.spec.ts`**:
  - **Happy path:** the sweep's snapshot reaches the page. Rae posts an incident at `/ops`, and the
    page and feed show it, its effect winning. She resolves it, and it moves to past incidents.
  - **Failure path:** the status page outlives Relay. When Relay stops, the page says it can't see
    Relay's state. An incident posted with the command's code path still shows.

## Deploying it

`docs/RUNBOOK.md` › "The status page (L3a)".

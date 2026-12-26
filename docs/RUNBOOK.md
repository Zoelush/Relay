# Relay's hosted runbook

Phase 17 S3b (`docs/SCALE_PLAN.md`, the defaults under decisions 19 to 22). How to operate what phase 17
built, once Relay runs on Cloudflare Workers, Durable Objects and Queues with PostgreSQL (Neon, London)
behind Hyperdrive. The numbers it works to are in `docs/SCALE.md`. On-call and the incident process
are the launch checklist's, later.

Nothing here has been done on the hosted platform yet: none of it is provisioned (`docs/STATUS.md`).
Each section says what was rehearsed locally, and what must be measured hosted before launch.

## Deploys and migrations

- **Before every deploy:** `npm run hosted:rehearsal` after the build, then `npm run deploy -- <name>
  database`, `config` and `check` (`docs/HOSTING_STEP1.md`). `check` must say "Ready to deploy".
- **Hyperdrive's caching stays off** (`--caching-disabled`). It keeps answers by the query's text, and
  Relay tells workspaces apart by a setting on the transaction, so a kept answer could be another
  workspace's. `check` refuses it.
- **The Workers connect only as `relay_runtime`,** made by the `database` step. Never a role made in
  Neon's console: those bypass row-level security.
- **Order:** migrations first, then the Worker. Every migration is additive (`CLAUDE.md`), so the
  running code works with the new schema, and the new code never needs a column the old schema lacks.
- **Each migration has its rollback** in `db/rollback/` (same name). Roll back the Worker first, then
  the migration, and only if the migration itself is the problem: an additive migration left in
  place is harmless.
- **Indexes on large tables:** a migration's `CREATE INDEX IF NOT EXISTS` holds writes on its table
  while it builds. 0120's three indexes took 1.1 s on the 100,000-conversation workspace, and 0121's
  is on the outbox. On a database where a table has many millions of rows, build the index by hand
  first, with the migration's own name:

  ```sql
  CREATE INDEX CONCURRENTLY IF NOT EXISTS outbox_published ON outbox(workspace_id,published_at) WHERE published_at IS NOT NULL;
  ```

  The migration then finds it and does nothing. If a `CONCURRENTLY` build fails it leaves an invalid
  index: drop it (`DROP INDEX CONCURRENTLY`) and build again.
- **The error budget** (below) pays for a deploy that goes wrong. Don't deploy into a month that has
  spent most of it, except to fix what spent it.

## Capacity against the load model

Watch these against `docs/SCALE.md`'s planned load and its 10× headroom. Each has the step that
answers it when it grows.

| Watch | Where | Planned | Act at | What to do |
|---|---|---|---|---|
| Live customers in the busiest workspace | the hub's count (`admitCustomer`) | — | 80% of the cap | Shard that workspace's hub (below), or raise the cap after measuring hosted. |
| Live update delivery, p95 | the messenger's and the inbox's edge timing | 1 s | 700 ms | Look at the hub's fan-out and the database's p95 first. |
| Parts in the largest workspace | `conversation_parts` per workspace | 12 million a year | 50 million rows in the table, or its indexes no longer in memory | The partition switch (below). |
| Outbox rows | `outbox` | about a week of events | more than two weeks' worth | Pruning isn't keeping up: check the sweep runs; monthly partitions are the plan's fallback. |
| Bulk lane waiting | `jobs` by lane (`server/job-lanes.ts`) | — | interactive p95 wait over 1 s | Lower `JOBS_BULK`'s concurrency; S2's measurement is the reference. |
| Statement times | `pg_stat_statements` | each request within its share in `docs/SCALE.md` | a request's statement over its share | `npm run index:review` reproduces it at size; add an index only with its before and after. |
| The database's connections | Hyperdrive and Neon | — | 80% of Neon's limit | Hyperdrive pools; the hubs and Workers open one per transaction. |

## When something is down (S1)

What each degradation looks like and what to do. Each is automatic; this is what to check.

- **The AI provider down:** Zoe hands conversations to the team at once (`ai_unavailable`), and a
  workspace's breaker opens after 3 failures in 5 minutes (`ai_breakers`). One reply job probes it
  every 5 minutes. Nothing to do but watch the provider's status; a breaker stuck open while the
  provider is up means the probe is failing for another reason (look at `ai_model_calls`).
- **Live updates down:** the inbox and the messenger poll every 5 seconds after 10 seconds without a
  socket and say so. Check the `RelayHub` Durable Object's errors and `RELAY_ENABLED`.
- **The vector store or embedder down:** Zoe and "Try a question" fall back to keyword search
  (`ai_answers.degraded`). Nothing is wrong for customers beyond answer quality.
- **The analytical store down:** reports answer 503 `REPORTS_UNAVAILABLE`; the inbox is unaffected.
  Projections catch up by themselves once it's back (they're idempotent).

A page that answers with less is available: none of these spends the error budget unless the
inbox or the messenger stops answering.

## The lanes (S2)

- **Queues:** `JOBS` (interactive), `JOBS_BACKGROUND` (at most 10 batches at once) and `JOBS_BULK`
  (one job a batch, at most 3 at once): `relay-jobs`, `relay-background` and `relay-bulk`, with
  `-staging` on staging's.
- **A lost message** (a Worker that died) is sent again by the sweep once its job has been silent for two
  minutes. Nothing else sends one again: that multiplied messages, and used up a failed job's tries.
- **A sweep that fails** logs `workspace sweep` with a fingerprint and is tried again. If it keeps
  failing, everything timed has stopped for that workspace: act on it at once.
- **A held job** (giving way, or keeping its pace) is acked and sent again with a delay. It never uses
  up the queue's retries or reaches the dead-letter queue. A job in the dead-letter queue failed for
  real: read its `job_events`.
- **An import or an outbound launch slowing the inbox:** bulk gives way while interactive work
  waits. If interactive p95 wait still passes 1 s, lower `JOBS_BULK`'s concurrency.

## Live updates: the cap and sharding a hub

**The cap** (decisions 17 and 21; `docs/SCALE.md`, "Live limits"): each workspace's hub keeps at most
`LIVE_CUSTOMER_CAP` messenger customers live (`server/realtime.ts`). Teammates always connect and
aren't counted, and a customer counts once however many sockets their session has open. A customer over the cap is closed with code 4429; their messenger polls at once,
says live updates are paused, and tries live again after 5 minutes. Nothing is lost: polling reads
the same conversation.

- **Change it for one deployment:** `RELAY_LIVE_CUSTOMER_CAP` (a whole number above 0; anything else
  means the constant). Raise it only after measuring the hosted hub at the new size (below).
- **After a hub restarts** (a deploy, or the object hibernating), sockets reconnect and authenticate
  again, and the count rebuilds as they do. For a moment more customers than the cap may be admitted;
  that's harmless.

**Measuring the hosted hub, before launch.** `npm run load:hub` measures Relay's own fan-out on
PostgreSQL 17 locally. Hosted, the Durable Object, Hyperdrive and the network add their own time:
- open 1,000, 2,000 and the cap's number of messenger sessions against a staging workspace (a load
  tool on a machine with enough file descriptors, as `scripts/load-hub.ts` opens them);
- send replies to one of them, and time each to that socket, as `load-hub` does;
- the cap stands if p95 stays within 1 s with margin at the cap. If it doesn't, lower
  `RELAY_LIVE_CUSTOMER_CAP` to the size where it does.

**Sharding a workspace's hub**, when one workspace's customers outgrow one hub. Not built: this is the
plan, for when the capacity table says so.
- **The cut:** teammates stay on the workspace's hub (`RELAY_HUB.getByName(workspace)`). Customers move
  to `getByName(workspace + ":" + n)`, with n chosen from the messenger session's id (a hash, modulo
  the workspace's shard count), so a customer always reaches the same shard.
- **Fan-out:** a publish for the workspace goes to its hub and to each shard. Each runs the same
  `notifyWorkspace` for its own sockets; decision 22's fix means a shard with none of the
  conversation's customers does nearly nothing.
- **Where it's set:** the realtime ticket names the hub to connect to, so the shard count can change
  without clients knowing. Old sockets stay where they are until they reconnect.
- **The cap** then applies per shard.

## Switching conversation parts to partitions

Decision 19: conversation parts become 16 hash partitions by workspace, when the capacity table says so
(not before: partitioning costs every query planning time across partitions, and a smaller table
doesn't need it). Rehearsed on the acceptance-size workspace (`docs/SCALE.md`, "Partitioning"); the
procedure is `db/rehearsal/partition_conversation_parts.sql`, run as the schema's owner a phase at a
time.

1. **Before:** a fresh backup (Neon branch). Pause the jobs that delete parts: `dsr.delete` (erasure) and
   `retention.apply` (their workspaces' requests wait; nothing else deletes parts). Make sure there is
   room for a second copy of the table and its indexes.
2. **Phase copy:** creates the partitioned table, its indexes and its key to conversations, and a
   mirror trigger that copies every new part into it. Seconds; writes go on.
3. **Phase fill:** copies every existing part. Writes go on, mirrored. The longest phase: 31 s for
   1 million parts in the rehearsal; plan for proportionally longer, and run it at a
   quiet hour (it is one transaction; a much larger table would want it in batches by workspace).
4. **Phase swap:** the write pause. Locks the table, checks the counts match, moves the other tables'
   keys and the names, and puts back the triggers, row-level security (on the table and on each
   partition) and the grants. 0.61 s on 1 million parts in the rehearsal. Writes to parts wait for it,
   not fail.
5. **Phase validate:** checks the other tables' keys against the new table, without holding writes,
   and analyses it.
6. **After:** resume the paused jobs. Run `npm run index:review`'s workload's reads against staging,
   or watch `pg_stat_statements` for a day: every statement on parts should be as before (each finds
   one partition by its workspace).
7. **The old table** stays as `conversation_parts_unpartitioned` until a week has passed cleanly.
   Then drop it.

**The way back** (`db/rehearsal/unpartition_conversation_parts.sql`), only for a switch gone wrong:
one locked transaction that copies back what was written since, deletes what was deleted since, and
gives the names back. Its pause is longer than the switch's (it compares the tables).

**Before doing it for real:**
- the schema registries count tables: `server/test-copy.ts` (`COPIED`/`NOT_COPIED`) and
  `server/erasure.ts` (`ERASURE`/`NO_PERSONAL_DATA`) must skip partitions and the kept old table,
  and their tests with them;
- turn the rehearsal into a migration with its rollback, as any schema change is;
- look at erasure's delete of parts after the switch: 247 ms in the rehearsal against under 20 ms
  before, most of it outside the delete itself (its key checks, by every sign). Rerun the review with
  `auto_explain.log_triggers` on to see which.

## The error budget

99.9% a month (`docs/SCALE.md`) is 43 minutes and 50 seconds when the messenger or the inbox doesn't
answer. Track it from the edge's own availability checks, and on the Operations page (`/ops`, O2), which
shows each objective's burn rate and what's left of its 30-day budget.

- **Spending it:** a deploy, a migration's lock, an incident. The partition switch's pause is part of
  it.
- **Half spent:** only fixes deploy, and nothing that takes a lock on a large table.
- **All spent:** a freeze until the month turns, except fixes.
- **What doesn't spend it:** S1's degradations (an answer with less is available), a customer polling
  over the live cap, a report unavailable.

## Operations and alerts (O2)

- **Set up:**
  - `RELAY_SUPPORT_OIDC_ISSUER`, `RELAY_SUPPORT_OIDC_CLIENT_ID`, `RELAY_SUPPORT_OIDC_CLIENT_SECRET` (a
    secret) and `RELAY_SUPPORT_STAFF`: the same as support access. Register
    `https://<Relay's host>/ops/callback` as a redirect URI with the provider.
  - `RELAY_ONCALL_EMAIL`: where alerts go. Without it, alerts are only on the page.
  - `RELAY_PAGER_EMAIL`: a paging service's email integration. An urgent alert's opening also goes
    there and rings the on-call phone ("Incidents and on-call" below).
- **The page:** `https://<Relay's host>/ops`. A session lasts 8 hours. Every view is in the
  `relay-ops` tenant's audit log.
- **An urgent alert** is a fast burn (14× over both an hour and 5 minutes) or channel deliveries failing
  over 5%. Act on it now, with "When something is down" above.
- **A warning** is a slow burn (6× over both 6 hours and 30 minutes) or a business signal. Look within
  the working day.
- **Alerts resolve by themselves** after two normal checks in a row. On-call gets an email on opening
  and on resolving.
- **If the page shows no traffic** while Relay is serving, the sweep isn't running. Check the cron
  trigger and the JOBS queue's consumer. Request counts are written by the API processes themselves,
  about once a minute.

## Backups and restores (O3)

Rehearsed locally (`docs/OBSERVABILITY_STEP3.md`, `npm run restore:rehearsal`); nothing here has run on
Neon yet. **Targets:** back within 1 hour, whether that's the whole database or one workspace, with at
most 5 minutes of writes lost.

**Rehearsed (9 December 2026, `test-results/restore-rehearsal.txt`):** a 100,000-conversation
workspace beside another, in a 2.1 GB database, with `archive_timeout` 60 s.
- Point in time to just before a bad change: 3.5 s.
- One workspace, undelete: 66 s.
- One workspace, replace: 238 s, with 2.6 million rows set aside.
- A crash, then a full restore: 1.9 min, with 0.5 s of writes lost. A quiet server can lose up to 60 s.

All of these are on a laptop. Measure Neon's branch restore when provisioning.

### Which recovery

- **One workspace damaged** (a bad script, a bulk change, a mistaken import): put that workspace back from
  a copy, with the others untouched. Undelete or replace, below.
- **The whole database wrong** (a bad migration, every workspace damaged): restore the database to just
  before the change. Hosted, that's restoring the Neon branch in place. Self-managed, it's a
  point-in-time recovery.
- **The server lost:** restore from the backup and the archive. Hosted, Neon's storage does this itself.
  Self-managed, it's a full restore.

### Hosted on Neon

From Neon's documentation (`neon` is Neon's CLI). Check each command when provisioning.

- **The history window** (Settings › Postgres, or `history_retention_seconds`) limits how far back
  anything below can go. Neon's default is 1 day, at most 7 days on Launch and 30 on Scale. Set it to 7
  days or more.
- **A copy at a point in time,** for the one-workspace restore. Use a time just before the bad change,
  in RFC 3339:

  ```bash
  neon branches create --name restore-<incident> --parent <RFC 3339 time, just before the change>
  ```

  ```bash
  neon connection-string restore-<incident>
  ```

  Delete the branch when the incident is closed: it holds every workspace's data.
- **The whole database back in place:** this overwrites every database on the branch. The old state is
  kept as a branch under the name given, and connections drop briefly, but the address stays the same.

  ```bash
  neon branches restore main ^self@<RFC 3339 time> --preserve-under-name main-before-<incident>
  ```

### Self-managed PostgreSQL

The rehearsal uses the server's own low-level API, because no client tools were installed. With them,
the same steps are standard:

- **Archiving:** `wal_level=replica`, `archive_mode=on`, `archive_timeout=60`, and an `archive_command`
  copying each segment somewhere durable that never overwrites. Watch `pg_stat_archiver`: a growing
  `failed_count` means writes aren't protected.
- **Base backups:** `pg_basebackup -D <dir> -X none`, daily, kept for the history window. The WAL comes
  from the archive.
- **Point-in-time copy or full restore:**
  1. Copy a base backup taken before the target into an empty directory (mode 0700).
  2. Create `recovery.signal`.
  3. Set `restore_command = 'cp <archive>/%f %p'`, plus, for a point in time,
     `recovery_target_time = '<time>'` and `recovery_target_inclusive = off`.
  4. Set `recovery_target_action = 'promote'`, and keep `archive_mode=off` on a copy.
  5. Start it. It's ready when the log says `database system is ready to accept connections`, after
     `archive recovery complete`.

  A full restore is the same without a target. It replays everything archived, so at most the last
  `archive_timeout` of writes is lost.

### One workspace back

1. **Choose the mode:**
   - **Undelete** when rows were removed: only missing rows come back, and nothing live changes.
   - **Replace** when rows were changed: the workspace is set back to the copy, and everything written
     since goes to the aside folder.

   Tell the workspace's owner what replace will set aside before running it.
2. **Make a copy** at a time just before the change (above).
3. **Give the restore role a password** for the incident. Create the role once per server, as a
   superuser, with `db/roles/relay_restore.sql`. It never bypasses row-level security. On Neon, check
   that `GRANT SET ON PARAMETER session_replication_role` is allowed. If it isn't, the tool can't turn
   triggers off, and must not be run another way.

   ```sql
   ALTER ROLE relay_restore LOGIN PASSWORD '<one-time password>';
   ```

4. **Run it** from a machine that can reach both:

   ```bash
   npm run restore:workspace -- --from '<copy url>' --to '<live url as relay_restore>' --workspace <id> --mode undelete --operator '<your name>' --copy-at '<time>'
   ```

   For replace, add `--mode replace --aside <dir>`.
5. **Read what it says.** It prints each table it changed. If a check fails (a table not matching the
   copy, a row pointing at nothing), it rolls everything back and names the tables. A foreign-key
   failure in replace usually means a live-only row (a session, a token) points at something the copy
   hasn't got: use undelete, or replace with the owner's agreement after removing that row.
6. **After it commits:**
   - Remove the role's login: `ALTER ROLE relay_restore NOLOGIN PASSWORD NULL;`.
   - Delete the copy.
   - The aside folder holds customer data. Keep it encrypted, only as long as the owner needs to
     review it (at most 30 days), then delete it.
   - The inbox and the knowledge index rebuild by themselves (the sweep).
   - Reporting's store isn't set back. After a replace it still counts what was set aside, until it's
     rebuilt for the workspace (the launch checklist's).
   - The audit log has `workspace.restored`, with the operator's name.

**What is never set back:**
- sessions, passwords, second factors, tokens, keys and single sign-on settings, so a signed-out
  session or a revoked key never returns;
- jobs, the outbox and webhooks, so nothing runs or sends twice;
- the audit log, which only gains rows.

Files in R2 aren't covered.

## Workspaces and their addresses (L1a)

Not provisioned yet (`docs/LAUNCH_STEP1.md`).

- **Set up:**
  - A wildcard DNS record and certificate for `*.<Relay's domain>`, routed to the app's host.
  - `RELAY_APP_DOMAIN=<Relay's domain>` on that host. A host without it serves only its
    `RELAY_WORKSPACE_ID`, as today.
  - Keep `app.`, `api.`, `status.`, `ops.` and the other kept names off the wildcard's workspaces:
    they can never be addresses.
- **Making a workspace for a customer:**

  ```bash
  npm run workspace:create -- --address <address> --name '<name>' --owner-email <email> --owner-name '<name>' --website <https://…> --plan starter --as '<your name>'
  ```

  It needs `RELAY_OPERATOR_DATABASE_URL`, `RELAY_APP_DOMAIN`, `RELAY_IDENTITY_MASTER` and
  `RELAY_CONNECTOR_KEY`. `npm run deploy -- <name> workspace …` takes the same options and sets them.
  - The owner's invitation is emailed within a minute (the sweep), works once, and lasts 7 days.
  - If it expires, invite again from the workspace's Settings › Teammates once someone is in. If
    nobody is in yet, make the invitation again with the same command and a new address, then tell
    the customer.
- **"There's no Relay workspace at this address"** means the address isn't in `workspace_addresses`.
  Check the spelling in the customer's link. Addresses can't be changed yet.

## Self-serve sign-up (L1b)

Off until turned on (`docs/LAUNCH_STEP2.md`).

- **To turn it on,** set these on the app's Worker:
  - `RELAY_SIGNUP=on`;
  - `RELAY_TURNSTILE_SITE_KEY` and `RELAY_TURNSTILE_SECRET` (a Turnstile widget for Relay's domain);
  - `RELAY_APP_DOMAIN`.

  Set `RELAY_SIGNUP=on` and `RELAY_APP_DOMAIN` on the host too. Without the keys or the domain,
  sign-up stays off. The hosted `/signup` page's Content-Security-Policy must allow
  `https://challenges.cloudflare.com` in `script-src` and `frame-src`.
- **The daily cap** is 200 new workspaces in 24 hours, or `RELAY_SIGNUP_DAILY_CAP`. When it turns
  people away, `/ops` opens "Sign-up has reached its daily cap" and emails on-call.
  - If it's real demand, raise the cap.
  - If it isn't, look at the `signup_requests` rows (tenant `__signups__`) by `ip_hash` and the
    email domains, then lower the cap or turn sign-up off.
- **To turn it off,** remove `RELAY_SIGNUP` from both Workers. Links already sent stop working.
  Workspaces already made are unaffected.

## The status page (L3a)

A Worker of its own on its own host (`docs/LAUNCH_STEP6.md`). Give it a host Relay doesn't serve, such
as `status.<Relay's domain>`, so it stays up when Relay doesn't.

- **To set it up:**
  1. Set `RELAY_STATUS_HOST` in the deployment's `config.env` and run `npm run deploy -- <name> config`,
     which writes `.wrangler/deploy-<name>/status.json` and sets `RELAY_STATUS_ORIGIN` on Relay's Worker.
  2. Deploy both with those configs.
  3. `npm run deploy -- <name> secrets` gives both the same `RELAY_STATUS_SECRET`.

  Without both the origin and the secret on Relay's Worker, nothing is pushed, and `/ops` says the
  status page isn't set up.
- **Each minute** the sweep pushes a snapshot after the operations check. `/ops` shows when the status
  page last took one. If it's more than a few minutes ago while Relay is serving, check the
  status host and the secret on both Workers. The pushes log `status push` with a fingerprint.
- **During an incident:**
  - post from `/ops` › Status page as soon as customers might notice, and update it at least every
    30 minutes;
  - say which parts are affected: your stated effect shows instead of the measured one until you
    resolve the incident;
  - write for customers, with no internal names or workspace ids, because everything posted is public.
- **When Relay itself is down,** post from a machine with the secret:

  ```
  RELAY_STATUS_ORIGIN=https://status.example RELAY_STATUS_SECRET=… npm run status:post -- --title "…" --state investigating --affects messenger=outage --message "…"
  ```

  `--list` shows incident ids; `--incident <id> --state resolved --message "…"` updates one. Say in
  the incident channel what you posted: the command keeps no audit copy.
- **To rotate the secret,** set the new one on the status Worker first, then on Relay's. Pushes fail
  for the minute between, and the page only says it can't see Relay's state after 3 minutes.

## Relay supporting Relay (L3b)

Help in the agent app opens Relay's own messenger (`docs/LAUNCH_STEP7.md`).

- **To set it up:**
  1. Make Relay's own workspace (`npm run workspace:create`) and invite Relay's support team to it.
  2. In that workspace's Settings › Attributes, add two customer attributes, `relay_workspace` and
     `relay_role`, as text. Allow the messenger to write both.
  3. Turn its messenger on. Its brand needs no websites for Help.
  4. Set `RELAY_HELP_WORKSPACE` (its id) on Relay's Worker. Set `RELAY_HELP_BRAND` too if its brand
     isn't `default`.
  5. If the agent app is served from a host that isn't a workspace address, list that origin in
     `RELAY_HELP_PARENTS`.

  Without `RELAY_HELP_WORKSPACE`, there's no Help item.
- **What Relay's team sees:** the teammate's name and sign-in email, and the two attributes (their
  workspace id and role). Never anything from their conversations. Teammates who sign in without an
  email (the hosting sign-in) are told Help needs one.
- **Support access** is offered beside it to teammates who may manage security, the same grant as
  Settings › Support access. Ask in the conversation; they grant it there.
- **If Help says Relay's help isn't available,** Relay's workspace's messenger is off, or its brand is
  missing or misnamed.
- **Rotating Relay's workspace's identity key** needs nothing else: Help signs with the key in its
  first slot.

## Security checks (L4a)

What `docs/LAUNCH_STEP8.md` added, and what to do with each.

- **Before a merge and before a deploy,** run `npm run security:audit` with the other checks. It
  fails on a high or critical advisory in what's deployed. Fix it by upgrading (an override in
  `package.json` for a nested package).
  - **If no fix exists yet and the vulnerable code isn't reached,** add an exception to
    `scripts/audit-exceptions.json`: the advisory id, the package, why it's safe, the date added, and
    an expiry at most 90 days later. It fails again when it expires.
  - **If a build starts bundling another dev dependency into a Worker,** add it to `SHIPPED` in
    `scripts/security-audit.ts`, so its advisories count.
- **After a build,** run `npm run security:bundles`. It fails on a secret or a secret's value in any
  file served to browsers, and names the file and what was found, never the value. If it finds one,
  rotate that secret before anything else, then remove what put it in the bundle.
- **`Strict-Transport-Security` covers every workspace address** (`includeSubDomains`, two years).
  Before the first deploy that sends it, make sure every host under Relay's domain serves https
  (wildcard certificate included): a browser that has seen it refuses http for two years. It isn't
  submitted for preload. Leave that until the domain is settled.
- **A page that must be framed by another site** sets its own `frame-ancestors`. In the app, a new
  top-level path joins `APP_PATHS` or, framed on purpose, `FRAMED_ON_PURPOSE`
  (`lib/security-headers.ts`). A test fails until it does.
- **A new place that reads a cookie** joins `COOKIE_READERS` in `tests/write-origins.test.ts`, with
  how its writes refuse another site.

## The security review's fixes (L4b)

What `docs/LAUNCH_STEP9.md` changed, and what to check hosted. The review is `docs/SECURITY_REVIEW.md`.

- **Rate limits.** The generated config declares four rate limiting bindings: `RELAY_AUTH_LIMIT` (20 a
  minute per address), `RELAY_SIGNUP_LIMIT` (30), `RELAY_TOKEN_LIMIT` (600 per API token) and
  `RELAY_WORKSPACE_LIMIT` (1,500 per workspace), as namespaces 4101 to 4104.
  - After a deploy, check that the Worker lists them (`wrangler deployments status`, or the
    dashboard's bindings).
  - Without them Relay still runs, but each isolate counts alone, as before L4b.
  - Cloudflare counts per location and allows a little over a limit while it catches up. The memory
    buckets still limit each isolate exactly.
  - Change a limit in both `scripts/worker-config.mjs` and the matching bucket in code.
  - The namespace ids must be unique in the account. Change them there if another Worker already
    uses 4101 to 4104.
- **Password resets need email.** A reset is refused with "Relay can't send email here" unless
  `RELAY_CONNECTOR_KEY` is set and email out works. A teammate locked out where email doesn't work
  is removed and invited again by an owner. Only an owner can reset an owner's password.
- **An owner can't sign in with SSO for the first time.** The sign-in page says "Owners sign in with
  their password, not single sign-on", and Security › Audit log shows `session.sso_refused` with
  `owner_not_linked`. That is intended: the owner signs in with their password and two-factor.

## Incidents and on-call

The incident process (L4c1, decisions 36, 45 and 46). S1, S2 and S3 here are incident severities.
The "(S1)" and "(S2)" in headings above are the scale plan's steps.

### Severities

| Severity | What it is | Response |
|---|---|---|
| **S1** | Relay is down or losing data for many workspaces: the inbox or the messenger not answering, messages not stored or not delivered on a channel, a restore needed. Or a data exposure: one workspace's data seen by another, a leaked secret, a breach. | Acknowledged within **15 minutes, at any hour**. Worked until it's mitigated. |
| **S2** | Degraded: a feature or channel down, the objectives' burn rate high, one workspace unable to work, Zoe handing everything over. | Business hours: acknowledged within 2 hours, fixed or mitigated the same or next working day. |
| **S3** | Minor: a bug with a workaround, a cosmetic problem, a slow page within the objectives. | Business hours, planned like other work. |

Business hours are Monday to Friday, 09:00 to 18:00 in the on-call person's timezone, given in the
rota below. When unsure, call it the higher severity. It can come down later.

### The rota

One person is on call at launch (decision 45), with a backup contact. **Fill these in before launch:**

- **On call:** (name, phone, timezone)
- **Backup:** (name, phone), called when on-call can't be reached
- **Paging service:** (PagerDuty, Opsgenie or similar), with the account owner's name

The on-call person keeps their phone on and in reach, and hands over before being unreachable
(travel, leave) by changing the paging service's schedule to the backup.

### How S1 reaches a phone

- **Alerts:** operations alerts (`/ops`, "Operations and alerts (O2)" above) go to `RELAY_ONCALL_EMAIL`.
- **Paging:** an **urgent** alert's opening also goes to `RELAY_PAGER_EMAIL`, the paging service's
  email integration, which rings the on-call phone. Warnings, and an alert's resolving, never page.
  A second email would open a second page.
- **Setting it up:** create a service in the paging service with an email integration, and set its
  address as `RELAY_PAGER_EMAIL`. Then set its escalation:
  1. page on-call;
  2. if not acknowledged in 15 minutes, page again and call the backup;
  3. if neither acknowledges in 30 minutes, call both again every 15 minutes.
- **Reports from people:** a customer, a teammate on Help, or someone on social media can report an
  S1 too. Whoever hears of it triggers the paging service by hand (its app or its email address).
- **Test paging** on the first working day of each month: send an email to `RELAY_PAGER_EMAIL` and
  check it rings, then resolve it.

### When something happens

1. **Acknowledge** in the paging service, so the escalation stops.
2. **Decide the severity** with the table above. Open an incident note (a shared doc) with the time,
   what's seen and the severity. Everything you do goes in it, with times.
3. **Tell customers** for S1, and for an S2 customers notice, within 30 minutes. Post on the status
   page from `/ops` or `npm run status:post` (posts are copied to the operations audit log), and
   update at least every 30 minutes for S1 and every 2 hours for S2 until it's resolved.
4. **Mitigate first,** then find the cause, using this runbook:
   - "When something is down";
   - "The lanes";
   - "Live updates";
   - "Backups and restores".
   A deploy that caused it is rolled back (`wrangler rollback`). Migrations are additive, so the
   previous Worker runs on the new schema.
5. **Resolve:** post "resolved" on the status page once the objectives are back and nothing is queued
   or retrying beyond normal.
6. **Review** every S1, and any S2 that lasted over 4 hours, within 5 working days. Write a blameless
   review: what happened, the timeline, why, what went well, and the actions with owners and dates.
   Keep it with the incident note.

### A data exposure or breach

On top of the steps above:
- **Contain:**
  - rotate any exposed secret first (`wrangler secret put`; `docs/CONFIGURATION.md` lists them);
  - end sessions if sign-in is affected;
  - turn off the affected feature if it can't be fixed at once.
- **Preserve evidence.** Don't delete logs, audit rows or the affected records. The audit log is
  append-only. Export what's needed before retention would prune it.
- **Find who is affected:** which workspaces and which people, from the audit log, traces and records.
- **Tell them.** Relay processes its customers' data for them, so each affected workspace's owners
  are told without undue delay, with what's known, what's being done and what they may need to do.
  They decide what they owe their own customers and regulators. Get legal advice early. Notification
  deadlines (72 hours under GDPR for the controller) start when the exposure is known.
- **Review** it as an S1, including how it was found and how to find the next one sooner.

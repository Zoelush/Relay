# Relay

A customer communication and support platform — an alternative to Intercom.

A workspace may have a **paired test workspace** (`docs/TEST_WORKSPACE_PLAN.md`,
`docs/TEST_WORKSPACE_STEP1.md`; migration 0102): a tenant of its own, owned by a production one.
The pair is written on both `workspace` rows (`test_of` and `test_workspace_id`), because
row-level security means a workspace reads only its own row — never try to read the other side's,
and never copy between tenants with one statement: read in one transaction, write in the other.
A teammate's production session may act in the pair, named per request (`x-relay-workspace`,
`actAs` in the bridge's proof) and checked in `server/api.ts` with `mayActIn` before any route
runs; the session itself stays bound to the workspace it was issued for, and Relay support never
switches. In a test workspace nothing reaches a real person: `runDelivery` records every channel
delivery in `test_deliveries` instead of calling a provider, `sendAlert` sends no email, and
`issueDueInvoices` never invoices it — add such a rule in the one place a thing already funnels
through, never at each call site. What a test workspace is made of is `server/test-copy.ts`: every
table in the schema is in `COPIED` or in `NOT_COPIED` with its reason, and a test fails on a table
in neither — a new table is a decision, and nothing that could reach a person or sign someone in is
ever on the copied side. The images a copied setting names come too, with their bytes, through
`copyUploads` and `server/uploads.ts` (T2b): each workspace keys its own stored objects, so nothing
is shared between the pair. A change tried in the pair goes back only through `server/promote.ts`
(T2a, `docs/TEST_WORKSPACE_STEP3.md`, migration 0103; T2b, `docs/TEST_WORKSPACE_STEP4.md`,
migration 0104): a workflow, Zoe's guidance, the messenger or a help centre's look, published in
production by the teammate who asked, refused rather than overwriting a change made there and
refused rather than landing without what it needs — the same checks publishing makes
(`workflowReferences`, `checkAssets`, `checkLook`), asked of production. An image the change uses
that production hasn't got is copied in as production's own upload and the promoted configuration
is rewritten to name it; a help centre's look keeps no versions, so the ledger row holds the look
it replaced and production can put that back. An app's row is its draft; what anyone installs or
runs is a published `oauth_app_versions` row (kept as published; only its release is ever
recorded), and which version an installation runs is decided only by `server/app-versions.ts`
(T3a, `docs/TEST_WORKSPACE_STEP5.md`, migration 0105) — consent, tokens and Canvas all ask it, and
nothing is written when an installation moves by itself. Only the app's workspace and its test
pair install an unreleased version; a token carries only scopes both granted and asked for by the
running version. The App directory (T3b, `docs/TEST_WORKSPACE_STEP6.md`, migration 0106) lives in a tenant of
its own, `__directory__` (no workspace row, like `__schema__`); read and write it with
`inDirectory`, one tenant at a time. Only `server/directory-review.ts`, through `npm run
directory`, decides reviews, listings and suspensions — never add a web surface for staff to write
through. A release of a listed app is judged against `oauth_apps.listed_card` (`widensReach`) in the
developer's own transaction, so it fails closed. A suspended app is refused by `suspensionOf`
wherever it acts: `handleRest`, `appByClient` (consent and tokens) and `appCanvas`; a new way for an
app to act asks it too. `oauth.ts` never reads a `canvas.ts` export while loading (they sit on a
cycle through `api.ts`). `test_baselines` holds the two version numbers the pair was last in step at and
lives in the production workspace, so a promotion moves the mark in the same transaction as the
change and is never mistaken for an edit made there.

Phase 01 was finished in P1a to P4c (`docs/PEOPLE_PLAN.md`, all merged). A contact's custom data is typed values in
`contact_attribute_values` (P1a, `docs/PEOPLE_STEP1.md`, migration 0107), written only by
`server/contact-attributes.ts` (`setContactAttributes`, `replaceContactAttributes`,
`mergeContactAttributes`) for every source — never write `contacts.profile`, which that writer keeps
in step for one release (a test fails on another writer). Read values with `contactAttributesJson`;
segments, the sidebar and the API already do. Companies (P1b, `docs/PEOPLE_STEP2.md`, migration
0108) are written only by `server/companies.ts` (companies and `contact_companies`) and their custom
data only by `setCompanyAttributes` in `server/contact-attributes.ts`; a test fails on another
writer. Each membership records its source; anything that trusts a membership (the portal's company
visibility) must use `TRUSTED_MEMBERSHIP`, which ignores the messenger's while
`people_settings.messenger_sets_companies` is off. The messenger may set companies only from the
signed JWT's `companies` claim, never from HMAC proofs or unsigned fields. Tags on contacts and
companies (P1c, `docs/PEOPLE_STEP3.md`, migration 0109) are written only by `server/people-tags.ts`;
SQL builders that module-level selects use (`server/people-sql.ts`) stay free of imports, because the
people modules import one another. Segments (P2a, `docs/PEOPLE_STEP4.md`) nest groups and filter on
tags and companies (`company.<field>`: any one company matching, negatives included); a segment is of
people or companies (`segments.target`), and only people segments may be outbound audiences. Any new
rule must be added to both `lib/segments.ts` (`matches`/`companyMatches`) and `server/segments.ts`
(`sqlFor`), and to the corpus in `tests/segments.test.ts`. Check one person with `inSegment`.
Custom objects (P3, `docs/PEOPLE_STEP6.md`, migration 0111, `custom_objects_v1`) are written only by
`server/custom-objects.ts` (types and fields from Settings, records only from the API) and record
values only by `setObjectAttributes`; a test fails on another writer (erasure's cascade is the one
other deleter). A record's reference is checked before anything is written; a type's fields are
declared, never defined by a write. A blocked person (P4a, `docs/PEOPLE_STEP7.md`, migration 0112) is
decided once, in `command` (`blockedIdentity`): refused in the messenger and portal, filed away on
any other channel (`fileAway`); anything new that acts on a conversation (workflows, Zoe, webhooks
do) skips one with `filed_away_at`. A merge moves events (and its reversal moves them back); keep
`tests/merge-proof.test.ts`'s schema-wide orphan check and `tests/isolation-people.test.ts`'s
operation list passing — a new phase 01 operation joins that list. An attribute's protections (P4b1,
`docs/PEOPLE_STEP8.md`, migration 0113) are enforced by the one writer from the `source` it's given
("api", "messenger", "inbox"): a new way for the API, the messenger or the inbox to write an attribute
passes its source; workflows and merges pass none (decision 26). The messenger writes attributes only
from the signed JWT's `attributes` claim (`applyMessengerAttributes`), never from HMAC proofs.
A teammate attribute (P4b2, `docs/PEOPLE_STEP9.md`, migration 0114) holds a teammate's id as text with
no foreign key (one who leaves stays as the value); it's checked against the workspace's teammates
only when written (`currentTeammate`), by the typed writer and `command`'s `attribute_set` — a new way
to write one asks it too. The messenger never writes one (a database check), and it's never a custom
object field or a ticket field.
Tags on articles, internal articles and outbound messages (P4c, `docs/PEOPLE_STEP10.md`, migration
0115) are written only by `server/content-tags.ts` (a test fails on another writer); a tag belongs to
the item, never to a draft or version, so publishing never touches it. Other knowledge (snippets,
files, synced pages) takes no tags. Phase 01's plan (`docs/PEOPLE_PLAN.md`) is complete with P4c.

Phase 17's first part is the Intercom importer (`docs/IMPORT_PLAN.md`; I1 `docs/IMPORT_STEP1.md`,
migration 0116, `import_v1`). Intercom is read only by `server/intercom.ts` (through `safeRequest`);
tests and the local relay read the stand-in (`scripts/local-intercom.ts`), never a real Intercom. A run
is the job `import.run`, one page per step written with its checkpoint, as the teammate who started it;
`import_map` makes a second run write nothing. Imported writes go through the owning writers with no
write source, and set nothing off: only `server/importer.ts` sets `relay.importing`, which stops
webhooks in `webhook_emit` — a new side effect an import could cause is stopped where it starts, the same
way. Reports hold Intercom ids, never names or emails. Imported conversations (I2a, `docs/IMPORT_STEP2.md`,
migration 0117) are written only by `importConversation`, whose parts go through `append` with their
original time and the `imported` flag (no link checks, workflow trigger or delivery); a new side effect
of `append` must skip imported parts too. Reporting's projection is told the imported conversations by id,
since their times are behind its watermark. Imported files (I2b, `docs/IMPORT_STEP3.md`) are checked and scanned by the
importer before they're stored clean, under the same rules as uploads (types, 10 MB); never widen them for
imports. Tickets are written through `importConversation`/`importTicketOn` with `importTicketType` and
`linkImportedTicket` (`server/tickets.ts`); a converted conversation becomes its ticket, never a copy. Imported articles (I3a, `docs/IMPORT_STEP4.md`) are
written by `importArticle`, help centers and collections by `importHelpCenter`/`importHelpNode`, macros by
`importMacro`; Intercom's HTML becomes a document only through `htmlToDoc` (`server/import-html.ts`), which
`normalizeDoc` checks. An imported help center is made switched off; turning it on is the cutover's. The cutover is `docs/CUTOVER.md`;
`npm run import:acceptance` (I3b, `docs/IMPORT_STEP5.md`) imports 100,000 conversations into PostgreSQL 17 and must
stay under an hour — rerun it when the import's write path changes.
Phase 17's second part is scale and degradation (`docs/SCALE_PLAN.md`; S1 `docs/SCALE_STEP1.md`, migration 0118). A model
that can't be reached hands over at once (`ai_unavailable`), never retried while the customer waits; only `runAiReply` asks and
tells the breaker (`server/ai-breaker.ts`: `claimModel`, `modelFailed`, `modelSucceeded`), never the Playground. What an answer
did without is `ai_answers.degraded`; a new fallback in retrieval records itself there and still decides access in PostgreSQL
before ranking. A report reading the analytical store goes through `fromStore` (503 `REPORTS_UNAVAILABLE`); nothing in the
inbox may wait on that store. The inbox and the messenger poll when their socket is down for 10 seconds and say so.
Every job kind has a lane in `server/job-lanes.ts` (S2, `docs/SCALE_STEP2.md`, migration 0119; a test fails on a kind without
one): interactive when someone is waiting, background, or bulk when large and patient. A runner takes waiting jobs in
`turnOrder`; only `runJob`'s claim decides that a bulk job gives way (`GIVES_WAY`), so never claim jobs another way. A step that
must wait returns `waitMs` (stored as `not_before`), never sleeps; outbound launches keep to `launchPace` within
`max_per_minute`. Hosted, `sendWork` picks the lane's queue; a held job is sent again with a delay, never retried.
The load Relay is built for and its objectives are in `docs/SCALE.md` (S3a, `docs/SCALE_STEP3.md`, migration 0120). A list or
search reads one index range and stops at its page; never `OR` two ways of finding rows (each loses its index: write
`id IN (… UNION …)`), and never check rows one by one with a per-row `EXISTS` against a large table (start from the
index that finds the few, as `searchConversations` and the view search do). `npm run index:review` measures a change on the
100,000-conversation workspace; add an index only with its before and after, and keep the Mac awake and open while it runs.
A live update for named conversations reaches only the customers `relatedIdentities` finds, and anyone watching them (S3b,
`docs/SCALE_STEP4.md`, migration 0121): a new way for a change to concern a customer joins that query; only a broadcast (`""`)
reaches every customer. Each workspace's hub admits at most `LIVE_CUSTOMER_CAP` messenger customers (`admitCustomer`, passed by
both hubs; teammates never count); over it the socket closes with 4429 and the messenger polls. The sweep prunes published
outbox rows after a week (`pruneOutbox`). Partitioning conversation parts is rehearsed (`db/rehearsal/`), not applied; how to
operate all of it hosted is `docs/RUNBOOK.md`, and `npm run load:hub` measures the hub.
Every request is traced (O1, `docs/OBSERVABILITY_STEP1.md`, migration 0122): `handleApi` continues a `traceparent` or
starts one, `tenant()` puts the trace id in `relay.trace_id`, and the traced tables' `trace_id` columns default to it, so a
new write path needs nothing. A job continues the trace it was queued in (`runJob`); work that starts outside a request
and continues a recorded trace wraps itself in `span(name, attributes, work, traceId)`. Spans carry names, ids, timings
and outcomes, never content (`server/trace.ts`). A new table one customer action writes to gets the same `trace_id`
default, and `readTrace` (`server/trace-view.ts`) shows it if the Trace panel should.
Operator data lives in the reserved tenant `relay-ops` (O2, `docs/OBSERVABILITY_STEP2.md`, migration 0123), under the same
row-level security: a workspace's records are read in its own transaction and written there as the row's `subject`, never in
one statement. Requests are counted in memory (`countRequest` in `handleApi`) and added to their minute (`flushCounters`);
everything else is re-derived from records by the sweep (`rollupWorkspace`, each query one index range, replacing its
minutes). A new signal gets a query in `RECORD_QUERIES` and, if it alerts, a rule in `evaluate` (`server/ops-rules.ts`); alerts
open and resolve only in `checkOperations` and are emailed only through `email.alert` (kind `ops`). Staff reach `/ops` only
through `admitOps` (the support provider and staff list); its session is no teammate and opens nothing else, and the page shows
counts, timings and workspace ids, never a conversation, a person or anyone's words.
A workspace is restored only by `scripts/workspace-restore.ts` (O3, `docs/OBSERVABILITY_STEP3.md`, no migration; the role
`db/roles/relay_restore.sql`), from a point-in-time copy, as `relay_restore`. That role never bypasses row-level security,
and the restore is one transaction with triggers off that checks itself (checksums, every foreign key) before committing.
A new table is restored by default. If restoring it could sign someone in, revive a key or send or run something twice, it
goes in `LIVE_ONLY` with its reason (a test fails on a credential-like table outside it). An append-only log that must
never lose rows goes in `MERGED`. How to restore hosted is `docs/RUNBOOK.md`, and `npm run restore:rehearsal` measures it.
A workspace is made only by `makeWorkspace` (`server/workspaces.ts`; L1a, `docs/LAUNCH_STEP1.md`, migration 0124): through
`createWorkspace` (`npm run workspace:create`, the owner invited) or L1b's sign-up (`completeSignup`, the owner made directly,
signed in, on the trial). It claims the address first and releases it if anything fails. It seeds with no placeholder teammate,
starts Zoe switched off and records the first run as due. Each workspace is at `<address>.<RELAY_APP_DOMAIN>`. The
address map lives in the reserved tenant `__addresses__`, read and written only there. The bridge's proof names the address
(`workspaceClaim`), and the API resolves it with `workspaceFromProof` before any route or sign-in step. A new way in from a
host resolves it the same way, never by trusting a workspace the browser names. A host without the domain keeps
`RELAY_WORKSPACE_ID`.
Self-serve sign-up (L1b, `docs/LAUNCH_STEP2.md`, migration 0125) is `server/signup.ts` only, in the reserved tenant
`__signups__`. It answers 404 unless both the host (`RELAY_SIGNUP=on`) and the API turn it on. The bot check (`HumanCheck`) and
the rate limits run before anything is kept, and the limits are counted from its own rows, which hold an IP only as a keyed
hash. The link comes only by email (never back to the browser) and opens at the new address. Its steps reach the API through the
auth bridge with audience `relay-signup`: the form only on the bare domain, the link only at an address. "Get set up"
(`server/onboarding.ts`) ticks each step from a record (a step's `done` query), never from a box someone ticks. A new step gets its
query, permission and feature there. Each teammate sees only the steps they may do.
Every screen of the agent app says what goes there when empty (L2a, `docs/LAUNCH_STEP3.md`): use `EmptyState`,
`NoMatches` and `LoadFailed` from `agent/empty.tsx` (kinds new, none and failed, `data-empty`), never a one-off note
for a screen's list. An action goes only to those allowed (the snapshot's `setup` capability, `canManage`). New and
no-match states are named `group`s, never `status` (the specs find the page's one status). A failed load shows
`LoadFailed` with "Try again", never an empty list or "Loading…" for ever. `api()` gives reads 20 seconds and says
in its own words why there was no answer. A new screen joins `SCREENS` in `tests/browser/empty-states.spec.ts`, and
a test fails on a Zoe page or Knowledge tab missing from it. Knowledge's tabs are `#knowledge/<tab>`.
A Settings page passes its load to `Frame` (`load={{ error, ready, retry }}`, L2b, `docs/LAUNCH_STEP4.md`): a failure
before anything loaded fails the whole page with "Try again", never a half-drawn form under an error; `useForm`, `useList`
and `usePage` return it ready-made. Its lists use the compact `EmptyState`, with no button when the page's own "New…" is in
view. A new Settings page joins `SCREENS` with `settings(…)`; a test fails on any page `settingsOverview` lists that isn't
there.
What customers see (L2c, `docs/LAUNCH_STEP5.md`) uses `Empty` and `Failed` from `messenger/empty.tsx` in the messenger
and the portal, never `agent/empty.tsx`, and its words go into every language of the string table (the tables are typed
complete). The messenger's Help is only `boot.capabilities.help`, which needs a live help center; never draw a help tab
or card without it. A refusal (a 4xx that isn't 408 or 429) is said plainly, with no "Try again". A help center request
that fails runs through `unavailableOnFailure` in `helpSite`, giving `unavailablePage` (503, the visitor's language,
fingerprint only in the log). A new customer-facing screen joins the customers' tests in the sweep.
The status page (L3a, `docs/LAUNCH_STEP6.md`) is its own Worker (`workers/status.ts`, logic in `server/status-site.ts`),
which imports only `lib/status.ts` and never Relay's database. Relay tells it things only by signed writes
(`lib/status.ts`'s `signStatus`, `RELAY_STATUS_SECRET`): the sweep's snapshot after the minute's check
(`afterCheck`), and incidents from `/ops` or `npm run status:post` (`server/status-client.ts`, which imports nothing of
Relay's). A snapshot carries states and verdicts only, never a figure or a workspace id. A part's state is decided
only by `partStates` (`server/status.ts`) from the objectives; a new part goes in `PARTS` with its objectives. What
`/ops` posts is copied to the operations tenant's audit log (`ops.status_posted`).
Help (L3b, `docs/LAUNCH_STEP7.md`) opens Relay's own workspace's messenger (`RELAY_HELP_WORKSPACE`) only through `openHelp`
(`server/help.ts`): the teammate is read in their workspace's transaction and Relay's identity key in Relay's, never one
statement, and the API boots the messenger itself (`bootMessenger`, shared with the public boot, which alone checks the
brand's websites). The token carries the teammate's name, sign-in email, workspace id and role, never conversation data
(a test fixes its claims). Only Relay's workspace may be framed by workspace addresses (`helpParent` in `messengerAsset`);
never widen another brand's framing for it. Support access in the panel uses Settings' route and checks.
Security headers (L4a, `docs/LAUNCH_STEP8.md`) are added once where each public host answers: `secured()` around a
Worker's fetch, `appHeaders()` in `next.config.ts`, and `secureResponse` in the local relay (`lib/security-headers.ts`). A
page sets only what's stricter or its own (`frame-ancestors`, `no-referrer`); never copy the baseline into a page. A new
public Worker wraps its fetch, and a new top-level app path joins `APP_PATHS` or `FRAMED_ON_PURPOSE` (tests fail otherwise).
A write that a cookie signs in checks its origin before anything else, and a new place that reads a cookie joins
`COOKIE_READERS` in `tests/write-origins.test.ts`. `npm run security:audit` fails on high or critical in what's deployed: the
production dependencies and `SHIPPED`, the dev dependencies the build bundles. Deployed code imports only production
dependencies (a test reads them), and an exception is dated in `scripts/audit-exceptions.json` for at most 90 days.
`npm run security:bundles` after a build; a secret it finds is rotated first.
The security review (L4b, `docs/LAUNCH_STEP9.md`) is `docs/SECURITY_REVIEW.md`, each claim pointing at code; a change to a
surface it covers keeps it true. A password reset's link goes only to the teammate's email, never back to whoever asked,
and only an owner resets an owner (owners and admins hold the same capabilities, so "within your permissions" isn't enough
for an owner). A first single sign-on never links an owner by email (`SSO_OWNER`). A rate limit is a `take` on the
environment's `RateLimiter`, always awaited, with a key prefixed by its bucket (`auth:`, `signup:`, `token:`,
`workspace:`); hosted, `sharedRateLimiter` adds Cloudflare's binding for that prefix, so a new bucket gets its binding in
`workers/relay.ts` and `scripts/worker-config.mjs` (a test compares them).
The launch checklist is `docs/LAUNCH.md` (L4c1, `docs/LAUNCH_STEP10.md`). Every area in the strip and every page
`settingsOverview` lists maps to a written help article in `lib/help-coverage.ts`, and what only
operators use is in `OPERATOR_ONLY` with the doc that explains it: a new area or Settings page gets its entry and its article
(a test fails otherwise; L4c2a and L4c2b wrote the articles L4c1 planned, `docs/LAUNCH_STEP11.md`, `STEP12.md`). Every name a Worker or host reads is in `docs/CONFIGURATION.md` with its kind, and secrets are marked: a new
one is added there (the same test). Incidents and on-call are `docs/RUNBOOK.md` › "Incidents and on-call"; only an urgent
operations alert's opening pages (`RELAY_PAGER_EMAIL`), never a warning or a resolving.
Hosting (`docs/HOSTING_PLAN.md`; H1, `docs/HOSTING_STEP1.md`, no migration): Relay's own Cloudflare account and Neon, staging then
production, prepared by `npm run deploy -- <name> <step>` from `~/.relay-deploy` (never keys in a checkout, never printed); nothing
is deployed without the user's yes. `npm run hosted:rehearsal` (after a build) runs both Workers in Cloudflare's runtime on a real
PostgreSQL as `relay_runtime`: run it when a change touches a Worker, the bridge, a page of `app/`, the queues or a grant, since the
local relay is Node with a superuser and hides those faults. Deployed code never uses `redirect: "error"` (workerd throws): it's
`"manual"` inside `answeredHere`. A page that reads the browser as it draws is wrapped in `browserOnly`. ChatGPT Sites' sign-in
headers are read only by `server/platform-signin.ts`, never set `RELAY_PLATFORM_SIGNIN` off that platform. Only the sweep passes
`recover` to `dispatchJobs`; a message that `ran` nothing announces nothing. Hyperdrive's caching stays off. The app host reaches the
API through `apiFetch` (its binding), never a bare `fetch`.

## Build plan

The product is being built in 18 phases, numbered 00–17. The full plan and
the prompt for each phase is in `docs/BUILD_PHASES.md`. Read the relevant
phase before starting work. Phase 04 has its own detailed plan in
`docs/AGENT_INBOX_PLAN.md` (steps A–D); step A's handoff is
`docs/AGENT_INBOX_STEP1.md`. Verified progress is in `docs/STATUS.md`.
`docs/INTERCOM_GAP_AUDIT.md` compares Intercom with Relay (October 2026); its
additions are marked inside each phase of `docs/BUILD_PHASES.md`.

Current position: the messenger settings plan (`docs/MESSENGER_SETTINGS_PLAN.md`, asked for
before phase 08 A2) is complete locally (`docs/MESSENGER_SETTINGS_STEP1.md` to `STEP5.md`). Uploaded messenger images live in `brand_assets` (`server/brand-assets.ts`); the config
refers to one as `asset:<id>`, the boot turns it into Relay's address, and customers are served only
images their brand's live messenger uses. The messenger has no colour of its own: its surfaces are neutral,
and every colour comes from `palette()` in `lib/brand-colours.ts` (text on the brand colour, and the
brand colour as links, kept at 4.5:1); `tests/messenger-colours.test.ts` fails on a fixed colour on a
brand fill. The launcher's icon (M6, `docs/MESSENGER_SETTINGS_STEP6.md`) is drawn
once, in `lib/launcher.ts`, as nodes the loader and Settings' preview both build (never markup) and `public/messenger/launcher.css` styles;
a look without the choice reads through `withLauncher`, and a logo that can't load gives way to the smiling R. The marks inside the
window (the header's, Zoe's, the tabs') are `messenger/marks.tsx`, never a text glyph; the header's is what the launcher shows. Settings › Messenger follows Intercom's layout (tabs, one-at-a-time sections); browser
tests open sections with `tests/browser/messenger-sections.ts`. With `messenger_v3` on, a brand's messenger is a draft published as versions
(`server/messenger-config.ts`); publishing writes `brands.settings` (the `messenger3` key is only
booted while the flag is on). Its inbound rules are enforced in `server/conversations.ts`
(`inboundRules`), not only in the messenger. Settings' live preview loads the app's own copy of the
messenger page (`/messenger/frame.html?preview=1`); in preview mode it fetches and sends nothing.
Phase 08 (the AI agent, `docs/AI_PLAN.md`):
steps A1 (answering core), A2a (handover), A2b (escalation rules, topics, guidance), A3 (the
resolution ledger), Z1 (Zoe's home), Z2 (how Zoe answers), Z3a (specialists), Z3b (content
targeting), B2 (safety and privacy), C1 (the evaluation harness), C2a (the review queue) and C2b
(monitors and incidents) are done locally (`docs/AI_STEP1.md` to `AI_STEP12.md`): phase 08's plan is
complete, with the Claude evaluation baseline waiting for a key. Monitors (`server/zoe-monitors.ts`,
`zoe_monitors_v1`) are checked hourly by the sweep (`checkMonitors`); what trips one is
`tripped()` in `lib/zoe-monitors.ts`, shared with the pages. A notification is either a mention
(conversation, part, author) or a `zoe_incident` (incident only). Phase 10, the agent copilot
(`docs/COPILOT_PLAN.md`, `copilot_v1`), has K1 to K4 done locally and merged (15 December 2026) (`docs/COPILOT_STEP1.md` to `STEP4.md`,
migrations 0127 to 0130): its plan is complete. Copilot writes only to the teammate: its text reaches a customer only when the teammate inserts
it and sends their own reply, whose data never mentions copilot (a reply it helped with is recorded in `copilot_uses`
beside the part). The one part copilot writes is its automatic summary, an internal note from `runCopilotSummary`
(job `copilot.summary`, queued by `queueCopilotSummary` from reassignment and Zoe's handover), never twice for the same
messages; a new trigger calls `queueCopilotSummary`. Summaries and catch-up read internal notes (never copilot's own
or a teammate's copy, `NOTE_PREFIX`); suggestions and answers read public messages only. A summary is kept per
conversation for the last part it read (`copilot_summaries`), so asking again costs nothing. Who may use it is decided
only by `accessOf` (`server/copilot.ts`: flag, full seat, the workspace's and the teammate's switches, then
`pausedFor("copilot_tokens")`), before anything streams; a new capability goes in `lib/copilot.ts`'s
`COPILOT_CAPABILITIES` and is checked there. It reads knowledge only through `retrieveKnowledge` with purpose `inbox`; what it sends goes through the redactor and is recorded in `ai_model_calls` (kind `copilot`, with
tokens and `first_token_ms`), which is the `copilot_tokens` meter's source. That meter is `billed: false`: never on an
invoice or in the spend total. Its models are `CopilotModel` (`server/copilot-model.ts`; Claude streaming through the
SDK, a workspace's own provider through `withWorkspaceModels`, the stand-in in tests); the fallback is used only
before any text has streamed, and every finished text passes `guardText`. The response is newline-delimited JSON
(`CopilotEvent`); the bridge gives only `copilot` its 60 seconds. Translation (K3) spends tokens only where a
teammate switched it on for the conversation (`copilot_translating`, checked in `translateMessages`); a message's
translation is kept once per message and language (`copilot_translations`), and a reply sent as copilot's
translation keeps the teammate's original in `copilot_uses`, never in the part's data. Writing help's text and a
reply to translate reach the model as a `<draft>` data block, and the glossary as data under the rules. Titles and
topics (K4) are set only by `runCopilotTriage` (job `copilot.triage`, queued once per conversation by
`queueCopilotTriage` when it reaches the team, or at Zoe's handover), with `title_source='copilot'` and parts by the
system author `copilot`; it never overwrites `title_source='human'` or topics a teammate chose, and a teammate's first
change to either is recorded by `recordCopilotCorrection` from `command`. A topic is only one of Zoe's
(`parseTriage`). Similar conversations are found by PostgreSQL full-text search over closed conversations within
`scopeSql`, then `RerankPort`, on redacted text; never embed or write a conversation to the vector store for it. Phase 12 (`docs/OMNICHANNEL_PLAN.md`):
E1, the channel contract (`server/channels.ts`, `channels_v1`), E2, email in (`server/email-in.ts`, `channel_email_v1`), E3, email
out (`server/email-out.ts`), and E4, email in the inbox, are done locally (`docs/OMNICHANNEL_STEP1.md` to `STEP4.md`): email is
complete. E5, WhatsApp (`server/whatsapp.ts`, `channel_whatsapp_v1`), and E6, SMS (`server/sms.ts`, `channel_sms_v1`), and E7,
Instagram and Facebook Messenger (`server/meta-messaging.ts`), are done locally (`docs/OMNICHANNEL_STEP5.md` to `STEP7.md`);
E8, Slack and Discord (`server/community.ts`), is done locally (`docs/OMNICHANNEL_STEP8.md`), and E9, voice (`server/voice.ts`,
`channel_voice_v1`), is done locally (`docs/OMNICHANNEL_STEP9.md`): phase 12's plan is complete. Phase 13 (`docs/OUTBOUND_PLAN.md`): O1,
events, subscription types and segments (`segments_v1`), and O2, the engine and in-app chats (`server/outbound.ts`, `outbound_v1`),
and O3, the Outbound area (`agent/outbound.tsx`, `#outbound`) and banners, are done locally (`docs/OUTBOUND_STEP1.md` to `STEP3.md`):
the scope (O1 to O3) is complete. O4a, email campaigns (`server/email-campaign.ts`, `outbound_email_v1`), is done locally
(`docs/OUTBOUND_STEP4.md`). O4d, recognising who came from a campaign email (`server/recognition.ts`, `outbound_recognise_v1`), is done locally (`docs/OUTBOUND_STEP17.md`): a link's signed token is only a suggestion, joined only by a teammate (`decideRecognition`), never by itself; every verified boot asks `signedIn` first, whatever the flag, so a stranger's sign-in never takes the person's record, and a merge made this way is undone only by `separateMerge`. O4b, posts in the messenger and
audiences from a CSV (`server/outbound-posts.ts`, `lib/csv.ts`, `outbound_post_v1`), is done locally (`docs/OUTBOUND_STEP5.md`); O4c, broadcasts by text and WhatsApp (`server/outbound-broadcasts.ts`, `outbound_broadcast_v1`), is done locally (`docs/OUTBOUND_STEP6.md`); O5, A/B tests (`outbound_ab_v1`), is done locally (`docs/OUTBOUND_STEP7.md`); O6a, news items (`server/outbound-news.ts`, `outbound_news_v1`), is done locally (`docs/OUTBOUND_STEP8.md`); O6b, surveys in the messenger and after a conversation closes (`server/outbound-surveys.ts`, `lib/survey.ts`, `outbound_survey_v1`), is done locally (`docs/OUTBOUND_STEP9.md`); O6c, surveys by email (`server/survey-page.ts`, `outbound_survey_email_v1`), is done locally (`docs/OUTBOUND_STEP10.md`); O7a, tooltips (`server/outbound-tooltips.ts`, `public/messenger/tooltips.js`, `outbound_tooltip_v1`), is done locally (`docs/OUTBOUND_STEP11.md`); O7b, checklists on the messenger's Home (`server/outbound-checklists.ts`, `messenger/checklists.tsx`, `outbound_checklist_v1`), is done locally (`docs/OUTBOUND_STEP12.md`); O8a, product tours (`server/outbound-tours.ts`, `public/messenger/tours.js` and `elements.js`, `outbound_tour_v1`), is done locally (`docs/OUTBOUND_STEP13.md`). O8b, building tours and tooltips on the customer's site (`server/outbound-builder.ts`, `public/messenger/builder.js`, `messenger/builder-panel.tsx`, `outbound_builder_v1`), is done locally (`docs/OUTBOUND_STEP14.md`). O9a, series (`lib/series.ts`, `server/outbound-series.ts`, `agent/outbound-series.tsx`, `outbound_series_v1`), is done locally (`docs/OUTBOUND_STEP15.md`): a message in one is an `outbound_messages` row with `series_id`, entered only by the series and still sent only by `admit`; anything that lists or changes messages leaves those rows out, and a member goes on only in `step`. O9b, its links to workflows (`server/workflow-openings.ts`, `outbound_workflows_v1`), is done locally (`docs/OUTBOUND_STEP16.md`): O9 is complete. A conversation a workflow starts is an outbound message: `startForPerson` sends it through `admit` as the workflow's own `outbound_messages` row (`workflow_id`, left out wherever a series' rows are), and until they answer `mayStillSay` asks `admit` again. Only `watchSegments` decides who joined or left a segment. `server/workflows.ts` and the engine load outbound's modules when needed, never at the top (a cycle). Phase 14 (`docs/REPORTING_PLAN.md`, scope R1 to R4): R1 (the store
and dictionary) and R2 (datasets, the query layer `server/reports.ts`, and the benchmark) and R3 (the Reports area, `agent/reports.tsx`,
`#reports`, in the strip before Outbound) and R4 (the live dashboard, `agent/live.tsx`, `#reports/live`, linked from the inbox menu) are done locally
(`docs/REPORTING_STEP1.md` to `STEP4.md`, `reports_v1`): the scope (R1 to R4) is complete; R5 to R7 wait until asked. The live dashboard
(`server/live.ts`) reads only the live set through 0076's partial indexes; keep `tests/live.test.ts`'s plan bound passing. The Reports page computes nothing: each chart is one `report-metric` call, and the overview's flow is `conversationFlow`. A metric is one definition in `server/reports.ts`'s `DEFS` (rows of the same
shape; `runMetric` filters, breaks down and aggregates) and one entry in `lib/metrics.ts`, and `tests/reports.test.ts` asserts it on its
scenario; rerun `scripts/reporting-benchmark.ts` when a definition's plan may change. Phase 15 (`docs/DEVELOPER_PLATFORM_PLAN.md`, scope D1 to D5):
D1, the API's foundation (`developer_api_v1`), and D2, coverage, search, export and the SDKs, and D3, webhooks, are
done locally, and D4, OAuth apps (`server/oauth.ts`, consent at `/oauth/authorize`), and D5, Canvas apps (`server/canvas.ts`,
`lib/canvas.ts`, `agent/canvas.tsx`; the example app `demo/order-lookup/`, `npm run example:orders`) are done locally
(`docs/DEVELOPER_PLATFORM_STEP1.md` to `STEP5.md`): the scope (D1 to D5) is complete; D6 and the messenger home wait until asked. Phase 16 (`docs/SECURITY_PLAN.md`, scope C1 to C10; Relay owns teammate
accounts; Stripe behind a port): C1, the audit log (`server/audit.ts`, `lib/audit-actions.ts`, `#settings/audit`, `security_v1`), is
and C2, roles and the permissions matrix (`lib/permissions.ts`, role `scope`), are done locally (`docs/SECURITY_STEP1.md`,
`STEP2.md`), and C3a, Relay's own sign-in (`server/accounts.ts`, `server/passwords.ts`, `/signin`, `/invite`, `/auth/*`), and C3b,
two-factor and IP allowlists (`server/totp.ts`, `server/two-factor.ts`, `server/allowlists.ts`, `#settings/access`), are done
locally (`docs/SECURITY_STEP3.md`, `STEP4.md`), and C4a, OIDC single sign-on (`server/sso.ts`, `#settings/sso`, `/auth/sso`,
the stand-in provider `scripts/local-idp.ts`), is done locally (`docs/SECURITY_STEP5.md`), and C4b, SAML 2.0 (`server/saml.ts`, the only user of
`@node-saml/node-saml`, checked on workerd), is done locally (`docs/SECURITY_STEP6.md`), and C5a, data subject requests (`server/erasure.ts`, `server/data-requests.ts`,
`#settings/data-requests`), is done locally (`docs/SECURITY_STEP7.md`), and C5b, deletion beyond PostgreSQL (`server/erasure-analytics.ts`,
`lib/processors.ts`, Twilio's `deleteRecording`/`deleteMessage`), is done locally (`docs/SECURITY_STEP8.md`), and C6a, retention policies (`server/retention.ts`,
`#settings/retention`, the `retention.apply` job), is done locally (`docs/SECURITY_STEP9.md`), and C6b, content redaction and model-provider controls (`lib/redaction.ts`,
`server/redaction.ts`, `#settings/data-protection`), is done locally (`docs/SECURITY_STEP10.md`), and C7a, link safety and risky merges (`lib/links.ts`, `server/links.ts`,
`server/link-policy.ts`, `#settings/links`, `/link`), is done locally (`docs/SECURITY_STEP11.md`), and C7b, vendor support access (`server/support.ts`,
`#settings/support-access`, `/auth/support`), is done locally (`docs/SECURITY_STEP12.md`), and C7c, the health check (`lib/health-check.ts`,
`server/health-check.ts`, `#settings/health-check`) and subprocessors and encryption (`lib/encryption.ts`, `#settings/trust`,
`docs/TRUST.md`), is done locally (`docs/SECURITY_STEP13.md`): C7 is complete. C8a, plans (`lib/plans.ts`, `server/plans.ts`,
`#settings/plan`), is done locally (`docs/SECURITY_STEP14.md`), and C8b, seats (`lib/seats.ts`, `server/seats.ts`, `#settings/seats`), is
done locally (`docs/SECURITY_STEP15.md`): C8 is complete. C9a, meters (`lib/meters.ts`, `server/meters.ts`,
`#settings/usage`), is done locally (`docs/SECURITY_STEP16.md`), and C9b, limits and the spend cap (`server/limits.ts`), is done locally
(`docs/SECURITY_STEP17.md`), and C9c, usage alerts (`server/usage-alerts.ts`), is done locally (`docs/SECURITY_STEP18.md`): C9
is complete. C9d, workspaces' own AI providers (`lib/ai-providers.ts`, `server/ai-adapters.ts`,
`server/ai-providers.ts`, `#settings/ai-providers`, `ai_providers_v1`), asked for after C9c, is done locally
(`docs/SECURITY_STEP19.md`), and C10a, invoices and the payment port (`lib/invoices.ts`, `server/invoices.ts`,
`server/payments.ts`, `server/invoice-pdf.ts`, `#settings/invoices`, `billing_v1`), is done locally
(`docs/SECURITY_STEP20.md`), and C10b, trials, upgrades and downgrades (`changePlan`, `applyPlanChanges`,
`plan_changes`, migration 0100), is done locally (`docs/SECURITY_STEP21.md`), and C10c, dunning (`server/dunning.ts`, migration 0101), is done
locally (`docs/SECURITY_STEP22.md`): phase 16's scope (C1 to C10) is complete locally. A declined charge is
tried again on day 1, 3 and 7 from the first failure (`afterFailedCharge`, the sweep's `runDunning`); a
manager's own "Pay now" spends no try and moves no date. When the tries run out the invoice is `unpaid` and
`unpaidPause` makes `pausedFor` pause every automated sender, which is the only pause there is — never add a
second kind, and never suspend, downgrade or delete for an unpaid invoice. Paying lifts it at once
(`afterPaidCharge`). Billing managers are told once per invoice and stage (`billing_alerts`). A
workspace's plan is decided only by `planInForce` (a running trial, then a scheduled change whose time has
come, then the plan itself), which `planOf` reads, so the gate is right before the sweep tidies anything;
the plan changes only through `changePlan`, which writes the append-only `plan_changes` ledger that the
invoice prorates an upgrade from. A smaller plan never deletes anything: it refuses more
(`assertWithinLimit`) and what it doesn't include (`assertGate`). An invoice is built only from
records — seats from the seat ledger (`seatBill`), usage from the meters' sources (`meterUnits`) — never
counted, and every line is frozen with what it counted (`invoice_line_units`); migration 0099's triggers
refuse any change to an issued line or unit, and an invoice only ever changes its status and payment. One
invoice per period (unique on its start); while any price it needs is a placeholder it is issued `unpriced`
and never charged. Money moves only through `PaymentPort` (`server/payments.ts`): Stripe keeps the card
(added in Checkout's setup mode, so card numbers never reach Relay) and Relay keeps only its brand, last 4
and expiry; a charge is one `invoice.charge` job with the job's id in the idempotency key, and a result is
taken from the charge or the signed webhook, whichever comes first — paid is never undone. A live Stripe key
is refused unless `RELAY_BILLING_LIVE=true`; locally and in tests the stand-in moves no money. Zoe's models for a workspace come only
from `withWorkspaceModels` (its primary, the fallback only when the primary fails, else Relay's AI); with a primary,
Relay's key is never used for it. A provider adapter only carries `buildPrompt`/`buildClassifyPrompt` there and the reply
back to `parseReply`/`parseClassification`: redaction, `ai_model_calls` and `guardReply` stay the same for every provider,
and every call reports who served it (`served`). Non-Claude providers are reached only through `safeRequest`; Claude
only through Anthropic's SDK (no prefill, no temperature). Provider keys are sealed (`seal`, purpose `ai-provider`) and
never returned; a failure is told by its status, never the provider's text. A test sends only `TEST_REQUEST`.
Resolutions are billed by whose key answered (`ai_resolutions.key_source`; the `ai_resolutions_own_key` meter). An alert is recorded only by `checkUsageAlerts` in `usage_alerts`
(unique per meter or cap, threshold and period, so it's told once) and told to billing managers on full seats; alerts never pause. Every automated sender asks `pausedFor(meter)` before
sending (Zoe in `runAiReply`, outbound in `admit`, automated channel messages in `runDelivery`, connector calls in `runConnector`); a
new automated sender asks it too. A limit never pauses a teammate's own reply, a call or the inbox. A meter is one query over its source record in `server/meters.ts`'s `SOURCES` (never a counter: a test fails on a write
there), returning traceable units (id, time, quantity, conversation or contact); a new billable unit gets its entry in
`lib/meters.ts`, its source query and a price slot in `UNIT_PRICES`. A limited seat gets only
`LIMITED_CAPABILITIES` (in `authorize` and `can`) and lists nothing (`scopeSql` is false; views and counts are empty): a new list,
count or search for teammates goes through `scopeSql`, and a new capability decides whether limited seats keep it. Seat changes are
recorded only by migration 0093's trigger in `seat_changes` (append-only); proration is computed from it by `seatBill`, never counted. What a plan includes is only
`lib/plans.ts`, and only `server/plans.ts` reads it or a workspace's plan: a product feature's flag is read with `featureOn`
(never `workspace_features` directly for a gated flag), a security setting's change with `assertGate`, a counted thing's creation
with `assertWithinLimit`; `tests/plans.test.ts` fails otherwise. Beyond the plan, product features are off; security features
refuse changes but what's set keeps applying (never weaken security silently). A new security setting gets its
health check (an entry in `CHECKS` and its decision in `readHealthCheck`; a test requires every check decided). How data is
protected is stated only in `lib/encryption.ts`: a change to encryption, hashing or keys changes it, then `npm run trust:doc`
(a test compares `docs/TRUST.md` and holds its figures to the code). Relay's support staff get in only through `admitSupport` (Relay's own OIDC provider, the
deployment's staff list, an open grant); a support session is the principal `relay-support:<session>`, never a teammate row,
and the agent API refuses everything but GET from it before any route runs: never add a way for it to write. Each page it opens
is `support.viewed`; never record a query's values there. A link's verdict is decided only by `verdictOf`, asked of the
server on each click (`link-verdict`, which judges only an address in that part); a customer's link reaches a teammate only
through the gate (`LinkedText`, the email frame's `/link`); teammates' links pass `assertLinksAllowed` in `append`. Different
people's conversations merge only with `merge_across_people` and `acrossPeople`; leads merge by email only through
`mergeLeadByEmail`, and a merged lead's device stays unverified.
Redaction happens only where text is stored, with `workspaceRedactor` (`append`, email in, drafts, `scrubPayload` when an
inbound payload is marked read); a new place that stores customer-written text applies it there, never later. A custom pattern is
used only after `checkPattern`. Never log a raw error or a request body: log `errorFingerprint(e)` (a test reads every `console` call). Retention deletes conversations only through `erase` and
`outsideStores` (never its own cascade); only `retentionJob` sets `relay.retention`, which lets append-only logs (never the audit
log) lose rows past their period. The
analytical store's tables are each in `ANALYTICS_ERASURE` (rekeyed, never deleted: reports keep their counts) or
`ANALYTICS_NO_PERSONAL_DATA` (a test compares them); only the knowledge index writes vectors (a test fails on another writer);
a new outside service that receives customer data gets its entry in `lib/processors.ts`. Every table is in `server/erasure.ts`'s `ERASURE` cascade or in `NO_PERSONAL_DATA` with why (`tests/erasure.test.ts` fails
otherwise): a new table that holds anything about a customer gets its step. Only `erase` sets `relay.erasure`, the one thing that lets
append-only tables lose a person's rows; ledgers and the audit log are scrubbed, never deleted. A deletion's certificate never names
the person, and a finished request keeps nothing about them. Both protocols end in
`admit`; never give one its own way into Relay. A SAML response is read only at `/auth/sso/callback` (the browser holding
the login's cookie), never at the ACS, which only parks it; signed assertions and InResponseTo are always required. An SSO identity is found only by connection and subject (`sso_identities`),
never by email after the first link; only verified emails at verified domains sign in; the role comes only from the first
mapped group, never the owner role, and an owner is never changed by groups. With SSO enforced, every way in other than SSO
is for owners only (`assertNotSsoOnly`, `assertPlatformAllowed`); a new way to sign in or join checks it. A Relay session's token lives only in the
HttpOnly `relay_session` cookie and is resolved by the API on every request (`resolveSession`, from the bridge's proof);
never trust a principal a host sends alongside it, and never put the token in a page or URL. A right password leads only
to `challengeOrSession`, so two-factor (and its requirement) can't be skipped by any path, resets included; a code is checked
only by `checkSecondFactor` (or `confirmSetup`), and wrong codes are kept (refused after the commit). The two-factor
challenge lives only in the HttpOnly `relay_2fa` cookie. The app's IP allowlist is checked on every agent request
(`assertNetwork`) and sign-in step (`signInAllowed`) against the address in the host's signed proof; the API's in
`handleRest` against `cf-connecting-ip` only (never `x-real-ip`, which a caller can set). A new surface for teammates or
tokens checks the matching list. Passwords are only `hashPassword`
(scrypt); sign-in answers the same for an unknown email and a wrong password. A conversation reaches a teammate only within their role's scope:
`visibleTo` (in `access`) for one, `scopeSql` for any list, count or search; a new query that lists conversations for a
teammate applies `scopeSql`, and `tests/restricted-roles.test.ts` sweeps every GET route for leaks. A new agent route gets
its line in `tests/fixtures/route-policy.ts` (the matrix fails without one); a new capability gets its plain words in
`lib/permissions.ts` (and whether a restricted role may have it, in migration 0082's `role_scope_allows` too). The audit log is append-only (a trigger
refuses changes; only `pruneAudit` deletes, past retention). Administrative tables are audited by migration 0081's `audit_row`
trigger in the change's own transaction: a new administrative table gets that trigger and a `TABLE_ACTIONS` entry (a test
compares them); anything that isn't a row change is `recordAudit` with an `EXPLICIT_ACTIONS` entry. The actor is the
transaction's (`authorize` sets `relay.actor_*`; the API sets `relay.actor_via`): never write audit rows with a hand-built actor.
Secrets never reach the log (the trigger skips secret-like columns; keep new secret columns named so).
A canvas reaches a browser only after `validateCanvas` (`lib/canvas.ts`, the one schema; a new component gets its checker,
its renderer in `agent/canvas.tsx` and its line in `COMPONENT_REFERENCE`); requests to apps go only through `canvasRequest`
(`safeRequest`, signed, time-limited, logged); requests carry ids, never customer data (apps read through the API within
their scopes); `stored_data` stays on the server; a composer app only adds to the draft. The reference's Canvas excerpts are
the example app's own lines (a test compares them). An app acts as its installer within the
granted scopes; its tokens are API tokens tied to the grant; codes and refresh tokens are single-use (reuse revokes). Webhook events are written only by
0078's triggers (`webhook_emit`); a new topic gets its trigger and an entry in `lib/webhook-topics.ts` (a test compares them). A
delivery's body is built once and kept; deliveries go only through `runWebhooks` (`safeRequest`, signed); never send an internal note. The SDKs (`sdk/`) are generated with the reference by
`npm run api:doc`, never edited by hand. Search fields live only in `lib/api-search.ts`'s registry. The spec (`lib/api-spec.ts`)
is the source: write an operation there first; the router (`server/rest.ts`), validation (`lib/api-validate.ts`) and the
reference (`npm run api:doc`, a test compares `docs/API.md`) follow from it. The public API calls the same domain functions
as the inbox (`command`, `authorize`), as the token's teammate, within its scopes; never give it its own path around them.
Tokens are kept only as hashes. Reports read only the analytical store
(`db/analytics`, a separate database), never the inbox's tables; it's written only by `analytics.project` (`server/analytics.ts`),
which is idempotent. Every metric is defined once in `lib/metrics.ts`; regenerate `docs/METRICS.md` with `npm run metrics:doc` (a test
compares them). Contact attributes in reports are the snapshot taken when the conversation started (`conversation_snapshots`); only
name and email are live. Durations use only phase 06's `businessMilliseconds`. A banner is drawn only by the loader (`showBanner`, its own shadow
root, brand colours from `theme.css`); clicks and closes are recorded only on the person's own entry (`outboundAction`). A survey's
card is Relay's own page in a frame (`messenger/survey-card.tsx`), so the site can't read the answers; which question comes next is only
`nextQuestion` (`lib/survey.ts`), always forward, and the server works out where someone is from the answers it kept (`answerSurvey`). Every
outbound message to a person goes through `admit` (their lock row, re-entry, holdout, subscription, quiet hours, both caps, then the
type's delivery); never send outbound around it, and keep `tests/postgres/outbound.test.ts` (the burst) passing. A campaign
email is a `channel_deliveries` row naming exactly one of a part, an entry or a test (`channel_deliveries_one_source`), built
only by `composeCampaign` from the document (no HTML from teammates), with the one-click unsubscribe headers; a click redirects
only to the email's own nth link, and a GET never unsubscribes anyone. A contact in a
message stays on the version they entered. A segment rule has one meaning: `lib/segments.ts` (`matches`) and its SQL
(`compileSegment`, `server/segments.ts`) must agree, and `tests/segments.test.ts`'s corpus holds them to it; a new rule gets both
and corpus cases. What a contact gets is only `effectiveSubscriptions` (`server/subscriptions.ts`), checked again by `mayDeliver`
for any delivery with a subscription type; there is no bypass. Events are kept only from a signed-in messenger user or a JWT
signed with the workspace's identity key (audience `relay-events`), once per sender's id. A call is steered only by
Twilio's signed steps (`voiceHook`); recording is allowed by the caller's calling code (none, announced, or press 1), and Zoe
and transcripts only ever hear a recorded call. Zoe on a call answers through her own `ai.reply` pipeline (each utterance is the
caller's message); never give a call its own model path. Recordings and transcripts are internal; a call is never answered in
writing (the adapter's `refuses`). Slack events are
taken only when signed, within 5 minutes, once per event id, for a connected Slack workspace's own team; Discord's gateway
protocol is `DiscordGatewaySession` (tested apart from any socket) and runs in the `DiscordGateway` Durable Object. Meta's windows are the adapters' `refuses`, told the part's author (a teammate may reply,
tagged HUMAN_AGENT, up to 7 days; automation only within 24 hours); inbound attachments come only from Meta's CDN, and
files go out by short-lived signed links. SMS segments are counted only by `lib/sms.ts`
(the composer and the 10-segment limit share it); an SMS opt-out is a suppression kept for good (START lifts it, recorded);
a teammate's text to an opted-out or unconsented number is refused when written; Twilio's calls are kept only when signed with
the account's token. WhatsApp's 24-hour window is its adapter's `refuses` (given the part: only an approved template, to an opted-in
number, passes once it's closed); its webhook is per workspace and kept only when signed with the workspace's app secret;
its credentials are sealed with the connector key and never returned. Side conversations (`server/email-side.ts`) are internal parts of their
conversation and never reach the customer; Zoe's replies on email are held deliveries until a teammate sends them (when the
setting asks), and she never answers unverified senders or list mail (`aiAnswers`, decided by the adapter). Email is
sent only by the email adapter's `send`, called only by `runDelivery` after `mayDeliver`; the provider's `sendRaw` is called only
by that `send` and the incident alert job (`sendAlert`), which checks `mayDeliver` itself, and `tests/email-out.test.ts` fails on
any other. Headers are written only by `server/email-mime.ts`. A brand sends from its
domain only when Relay's ownership record (this workspace's token) and DKIM are found; SES reports are believed only after
their SNS signature checks out, and find their workspace by the tags Relay set. Away emails read public parts only. Mail arrives only at a brand's inbound address
(`<workspace>+<token>@<domain>`, `acceptEmail`) and is read by the `email.receive` job; the inbox never renders raw email
HTML: it's made safe once on arrival (`server/email-html.ts`) and shown in the sandboxed frame (`agent/email-view.tsx`), with
remote images blocked until asked. A sender is verified only by a DMARC pass in a trusted receiver's Authentication-Results.
Automatic mail and bounces are never the customer's reply. A change to reading email gets a case in the corpus
(`scripts/email-corpus.py`, `tests/fixtures/email/expected.json`). No code outside an adapter asks which channel a conversation is on: it asks `capabilitiesOf` / the adapter. Every
outbound part on a non-messenger channel is a `channel_deliveries` row sent by `channel.deliver`, which checks
`mayDeliver` (the suppression list) right before sending; never send to a provider any other way. A channel
address joins an existing contact only when verified. Phase 11 (`docs/WORKFLOWS_PLAN.md`, behind `workflows_v1`):
W1 (the engine), W2 (the builder), W3 (customer-facing steps and simulation) and W4 (run log, alerts,
templates, more triggers, reusable workflows) are done locally (`docs/WORKFLOWS_STEP1.md` to `STEP4.md`;
acceptance demo `docs/WORKFLOWS_ACCEPTANCE.md`): phase 11 is complete locally. Time and page triggers fire once
per occurrence through `workflow_runs.trigger_key` (unique); a webhook's secret is kept only as a hash, never in an
idempotency record; every run's end goes through `finish`, which keeps the failing alert right. A workflow's
message to a customer is a `workflow_message` part, never a `teammate_reply`; Zoe is queued for a customer's
message only when `workflowHolds` is false; workflows call read connectors only, between transactions, under the
verification rules; simulation (`server/workflow-simulate.ts`) runs in a read-only transaction and must stay
that way. The builder (`agent/workflow-builder.tsx`, `#workflows/<id>`) checks drafts with
the definition's own `validate` and `problems`, and its live estimate (`server/workflow-estimate.ts`) judges with the
engine's `evaluate` on `buildFacts`; keep one definition of what a condition means. Card positions live in
`workflows.layout`, never in versions. Every timeline part
goes through `workflowEvent` (from `append`); workflow actions go through `command` as a `WorkflowActor`
(never write conversation state around it); a condition the engine can't evaluate is refused at
save or publish, never treated as no match. Phase 09 (`docs/ACTIONS_PLAN.md`, behind `ai_actions_v1`) is complete locally
(`docs/ACTIONS_STEP1.md` to `STEP4.md`): D1 data connectors (`server/connectors.ts`), D2 procedures
(`server/procedures.ts`, `lib/procedure-plan.ts`), D3 write actions, and D4 OAuth on the workspace's
behalf and each conversation's audit (`server/ai-audit.ts`). A write runs only for a signed-in customer, only with its
connector's writes on and the workspace not paused (`ai_agents.writes_paused`), after approval when
the connector asks (`ai_action_approvals`, resumed by `procedure.resume`), and is retried only with
an idempotency key; never weaken any of these. A procedure's control flow is its
compiled plan, never the model; `runAiReply` asks `procedureTurn` first, and `verified` (the
verification rules) gates every connector call in a conversation. A connector sends only declared inputs
and Zoe gets only mapped values; every call goes through `runConnector` (audit row, rate limit,
`safeRequest`), and tests use `tests/fixtures/connectors.ts`, never the network. Zoe's review
queue (`server/zoe-review.ts`, `zoe_review_v1`) is filled by the sweep (`sampleForReview`); a rating is
given once, and reviews and content gaps are internal, never written into a conversation. `npm test` runs the
evaluation (`eval/`, `tests/eval.test.ts`) and fails when a score falls below
`eval/baseline.stand-in.json`; a change that improves Zoe updates the baseline with
`npm run eval -- --update`, and a new behaviour gets golden cases in `eval/golden.ts`.
The AI agent is **Zoe**: her area is `agent/zoe.tsx`
(`#zoe/<page>`, in the strip between Inbox and Knowledge), her data `server/zoe.ts`; the reply job and
her Playground share `decide()` in `server/ai-agent.ts`, and the Playground must never write. Her voice
and answer guidance (`server/zoe-guidance.ts`, `lib/zoe-voice.ts`) reach the model as data under her
rules, never as powers; spam guidance can only make her leave a message alone. Guidance versions
(`ai_guidance_versions`) are append-only: restore by saving a new version. Her language is chosen in
code (`server/ai-language.ts`) from what the customer writes; a browser setting alone never hands over.
Locally, `.dev.vars` with `ANTHROPIC_API_KEY` makes `npm run dev:relay` answer with Claude; tests always
use the stand-ins. Specialists (`server/zoe-specialists.ts`) are picked at a conversation's first real
question (conditions and keywords in code, then the classifier) and kept (`conversations.ai_specialist_id`,
`ai_routed_at`); her knowledge is a `scope` in `server/ai-retrieval.ts`'s allowed set, never a filter
after ranking. Which specialist gave a reply lives in `ai_answers`, never in the reply's own data.
Content targeting (`server/ai-targeting.ts`) is Zoe's only: conditions are evaluated in code against the
facts escalation rules use, and the records a customer fails go into retrieval's allowed set as
`exclude`, before ranking; a website's targeting is copied onto its pages. Every model reply passes
`guardReply` (`server/ai-guard.ts`: canary, prompt, others' personal data, internal content) after
`checkReply`; the hostile corpus (`tests/fixtures/hostile.ts`) runs with a model that obeys every
injection, so a new attack belongs there. What's sent to a model provider goes through the answer's
redactor (`server/ai-privacy.ts`) and is recorded in `ai_model_calls` (90 days); never send customer text
to a model any other way.
`ai_resolutions` is append-only (a trigger refuses changes): correct it with a reversal row, never an
edit; billing (phase 16) reads the net. Escalation rules are
code (`server/ai-escalation.ts`, a closed list of conditions); topic keywords are checked in code
before the classifier, so they hold when the model is down. A handover's summary is an `internal_note` (never
delivered); `conversations.ai_state` (pending, escalated, needs_input) is set only by the agent and a
teammate's reply; the classifier (`ClassifierPort`) returns only "asks for a person" and sentiment,
so no message can grant the agent anything. The agent answers only from
passages `server/ai-retrieval.ts` allows, decided in PostgreSQL before ranking; the relevance gate
and the reply check in `server/ai-agent.ts` are code, not prompt text; `ai_reply` part data reaches
customers, so only sources and options go there (everything else in `ai_answers`). Models sit behind
`AnswerModel` and `RerankPort` (Claude and Workers AI deployed, stand-ins locally). Phase 07 (help
center and knowledge store, `docs/KNOWLEDGE_PLAN.md`) is complete locally (`docs/KNOWLEDGE_STEP1.md`
to `STEP8.md`). The public
help center is at `/help/demo/relay-help` locally; it was rebuilt in November 2026
(`docs/HELP_CENTER_DESIGN.md`). A help center's whole look is one model, `lib/help-theme.ts`: `checkTheme`
refuses what it can't use (the editor shows the sentence) and `themeOf` reads anything stored, including the
first design's `primaryColor`, `headerStyle` and `font` — never read `theme` fields directly, and a new
setting of the look goes there, into `themeCss` (`server/help-style.ts`, CSS variables on one fixed
stylesheet hashed into the CSP; no script, no inline styles) and into its section of `agent/help-centers.tsx`.
Theme images are the help center's own knowledge files, checked on save by `themeImages`; a collection's icon
is a name in `lib/help-icons.ts`. Fonts are Relay's own files at `/help-fonts/` (every host that serves a help
center passes that path through). The editor's live preview is the real page: it frames
`GET /api/agent/help-preview` with a base64url draft that the server checks exactly as a save would
(`previewDraft`, `previewPage`), writes nothing and logs no search; an invalid draft comes back as the reason.
A help center with `live` false serves nothing — no pages, no sitemap, no files — and neither the portal nor
the messenger links to it or shows it (`helpAvailable`). The three reactions post `helpful` yes or no as before. Phase 06 (routing, teams and workload) is complete locally, planned in
`docs/ROUTING_PLAN.md`; its step docs are `docs/ROUTING_STEP1.md` to `STEP3.md`. Phase 05
(tickets and SLAs; `docs/TICKETS_PLAN.md`, `TICKETS_STEP1.md` to `STEP5.md`) and phase 04
(agent inbox; `AGENT_INBOX_STEP1.md` to `STEP11.md`) are complete locally. Open items from phases 04–06 were cleared in
`docs/MAINTENANCE_2026-10.md`. Flags `tickets_v1`, `sla_v1`, `portal_v1`,
`routing_v1`, `knowledge_v1`, `help_center_v1`, `knowledge_sync_v1`, `knowledge_index_v1` and
`knowledge_health_v1`, `ai_agent_v1`, `messenger_v3`, `zoe_review_v1` and `zoe_monitors_v1` default off; the local relay turns them all on. The AI index (`server/knowledge-index.ts`) keeps vectors out
of PostgreSQL behind `EmbeddingPort` and `VectorStorePort`; retrieval re-checks access in PostgreSQL,
so never filter by vector-store metadata alone. Content health's near-duplicate check
(`server/knowledge-health.ts`) reads stored vectors back through `VectorStorePort.get`. Website sync fetches only public https addresses (`server/safe-fetch.ts`);
tests reach their local test site through `sync.policy.allowHosts`, never set when deployed.
Phases 01–03 are done locally but not hosted; see
`docs/STATUS.md`. Locally, `/agent?as=grace` signs in as a second
teammate.
The local demo's help center carries thirty articles about Relay (`scripts/help-articles/`,
`docs/HELP_ARTICLES.md`), seeded once with fixed ids, their pictures put back in memory storage
every start. When a change alters a screen they show, re-record its scenes with `npm run help:capture -- <scene>`.
Knowledge's own pages are laid out by `.pg-knowledge-page`, `.pg-knowledge-bar` and `.pg-knowledge-form`, and
the Help panel is `.pg-help-panel`: never reuse a `.pg-help*` name outside the help center or that panel (L4c2b found
Knowledge's pages drawn as the panel's drawer).

## Known state

- The app was built on ChatGPT Sites. The deployed app runs on that
  hosting with D1 bound as `DB` (`.openai/hosting.json`) and platform
  sign-in (`app/chatgpt-auth.ts`). There is no authored `wrangler.toml`;
  `vite.config.ts` (that hosting) and `scripts/worker-config.mjs` (Relay's own, H1) generate Worker config.
- The target transactional store is PostgreSQL (Neon, eu-west-2) reached
  from Workers via Hyperdrive (`server/postgres.ts`). Neon and Hyperdrive
  are not provisioned yet and no data has moved from D1; locally the
  Postgres path runs on embedded PGlite (`npm run dev:relay`).
  Migrations are in `db/postgres/`, rollbacks in `db/rollback/`.
- D1 is being retired but is still the live store. `db/index.ts`,
  `lib/relay-server.ts`, `app/api/inbox/route.ts` and
  `app/api/visitor/route.ts` still use it. Treat any new D1 usage as a bug.
- The inbox is chosen in `app/page.tsx`: `RELAY_AGENT_INBOX_V1=true`
  renders the Postgres/WebSocket inbox (`components/relay/postgres-inbox.tsx`),
  otherwise the legacy D1 inbox with 2-second polling
  (`components/relay/inbox.tsx`). The flag is unset in deployed config, so
  production is on D1 polling. The legacy path is single-tenant.
- Events, attachments and embeddings do not live in the primary
  database: events go to the analytical store, attachments to R2,
  embeddings to the vector store. None of these is provisioned; the
  analytical store and embeddings are not built.
- Background work: Cloudflare Queues for jobs (one per lane when the background and bulk queues
  are named, phase 17 S2), Cron Triggers for
  schedules, Durable Object alarms for per-entity timers (snooze
  wake-ups, SLA clocks). Implemented in `workers/relay.ts`, not deployed.
- The agent app's colours are named tokens at the top of `agent/inbox.css`, with light and dark
  values (`docs/AGENT_DARK_MODE.md`). Use a token for any new colour; `tests/agent-theme.test.ts`
  fails on a written-in colour or a text pairing below WCAG AA. Colour marks meaning (Z1): eight
  tints (`--pg-tint-*`, applied with `data-hue`, `hueOf` in `agent/colour.tsx`) and Zoe's
  teal-to-emerald (`--pg-zoe-*`); neutrals stay neutral.
- Saved views (`agent_inbox_views_v1`) are on for the local dev relay; built-in views are Mine,
  Mentions, Unassigned and All, and the list's status picker chooses the status
  (`docs/AGENT_LIST_AND_HEADER.md`). Tests opt in with `inboxViews: true`.
- The agent app's frame is `agent/shell.tsx` (`docs/AGENT_APP_SHELL.md`): an icon strip that
  slides out on hover and can be pinned, and per-area side menus (`SideMenu`) that hide and peek
  back. New areas join the strip; their navigation goes in their own side menu. The inbox's
  conversation list is resized and folded at its edge (`agent/resize.tsx`); the conversation always
  keeps `THREAD_MIN` (440 px), so a new panel beside it needs no change there: a wide list narrows
  first, then the inbox menu is put away for the time being, then the details panel, shown over the
  conversation when asked for (`usePanelRoom`, `roomForPanels`, `givingWay`). Team inboxes are
  built-in views named `team:<team id>`, kept in step with membership by initialize.
- Settings (`agent/settings.tsx`, `server/settings.ts`; `docs/SETTINGS_PLAN.md`) is one area behind
  `settings_v1`, with pages at `#settings/<page>`. A new configurable feature gets a page there (or a
  link card, if it's managed where the work happens), listed by `settingsOverview` with the
  permission it needs. The plan (S1–S3b) is complete. Its Inbox group follows Intercom's six pages (Team inboxes,
  Assignments, Macros, Customizations, Tickets, SLAs; `docs/SETTINGS_PLAN.md`), and a page's tabs use `.pg-messenger-tabs`.
  Assignments › General (`docs/SETTINGS_STEP6.md`, `assignments_general_v1`) is read only through `assignmentSettings`
  (today's behaviour while the flag is off); the default assignee is applied only by `applyDefaultAssignee`, after the
  `assignment.default` job finds no workflow running and Zoe not answering (her handover applies it when she has no team). A brand's messenger settings live in
  `brands.settings` and are edited through `server/channel-settings.ts`, which keeps keys it doesn't
  own; allowed websites must be exact origins (`websiteOrigin`). Roles change only within the acting manager's own permissions, never their own, and always
  leaving an owner (`server/people-settings.ts`). Page
  building blocks are in `agent/settings-ui.tsx`. The menu's search (`agent/settings-search.ts`) matches names, descriptions,
  groups and `KEYWORDS`; a page people would look for by another word gets an entry there. The menu's groups fold (closed but the shown page's,
  remembered in the browser); browser tests reach menu entries through `tests/browser/settings-menu.ts`
  (`settingsMenu`, which unfolds every group), so an absent entry means it isn't allowed, never folded. Tags and attributes are archived, never deleted
  (`server/workspace-data.ts`); pickers that add a tag use `activeTags` from `agent/timeline.tsx`.
- List rows are cards (`agent/card.tsx`, fixed `CARD_HEIGHT` for the virtual list). Their preview
  line comes from `listPreviews` in `server/conversations.ts`, read after the page is chosen; never
  join it into a page query (`docs/AGENT_CARDS_AND_COMPOSER.md` has the measurements).
- The local relay uses in-memory loopback attachment storage
  (`scripts/local-storage.ts`); its scanner flags the EICAR test file.
- Frontend is React 19 + TypeScript on Vinext/Vite. Tests:
  `npm test` (Node), `npm run test:e2e` (Playwright; builds the messenger, agent
  and portal bundles first, so do not call `npx playwright test` directly; a spec imports `test`
  from `./test`, which closes the windows its tests open),
  `npm run typecheck`, and `npm run test:postgres` (assignment under real
  concurrency, outbound's burst, phase 01's 50,000-contact acceptance run and O3's small restore rehearsal on a throwaway
  PostgreSQL 17; about a minute, its files side by side, so not part of `npm test`). A change to how segments compile
  reruns it: the brief's segment must stay under 500 ms.

## Rules

- Multi-tenant by default. Every table carries a workspace id, every
  query is scoped to it. New routes need a test proving a
  cross-workspace read fails.
- Additive migrations only. Never drop or rename a column in the same
  deploy that stops writing to it. Always supply the rollback.
- Any write path an external system can retry must be idempotent on a
  client-supplied idempotency key.
- Work longer than 200ms (p95) goes to a background job with retries, a
  dead-letter queue, and a status the UI can read.
- Money, time and counts are computed server-side. The client renders.
- Timestamps are UTC with the originating timezone stored alongside.
  Durations that a human is judged on must also be computable in
  business hours.
- Ship behind a feature flag, defaulted off.
- Every phase ends with: migration plus rollback, seed data, unit tests,
  one end-to-end test of the happy path, one of the main failure path,
  and a CHANGELOG entry.
- Do not scaffold features from later phases. Define the interface,
  leave a TODO, and say which phase owns it.
- Secrets live in `.dev.vars` locally and `wrangler secret put` for
  deployed. Never in `wrangler.toml`, never committed, never printed.
- Internal notes must never be deliverable to a customer through any
  path, including email notifications and the messenger. Live signals
  follow `fanOutSignal` in `server/realtime.ts`; note typing and
  viewing are teammate-only.

## Working style

- One phase per branch, one step per session.
- Plan before code. If the plan is larger than expected, stop and ask.
- If a requirement is ambiguous, ask. Do not choose silently.
- Commit at the end of each step.

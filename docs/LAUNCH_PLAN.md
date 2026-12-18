# Phase 17, part four: the launch checklist

Phase 17 (`docs/BUILD_PHASES.md`) has four parts:
- the Intercom importer (`docs/IMPORT_PLAN.md`), done;
- scale and graceful degradation (`docs/SCALE_PLAN.md`), done;
- observability and restore (`docs/OBSERVABILITY_PLAN.md`), done;
- the launch checklist, this part.

The build plan asks for `docs/LAUNCH.md`, covering:
- a security review and penetration test items;
- an uptime page;
- the incident process and on-call;
- support for Relay's own support tool;
- documentation completeness;
- onboarding for a brand-new workspace with zero data;
- the empty states for every screen ("a first impression; review every one").

**What's missing today.**
- There is no way to create a workspace (`TODO(phase 17)` in `agent/account-menu.tsx`). Every
  workspace so far was seeded by a script.
- There's no public status page.
- There's no way for a customer to reach Relay from inside Relay.

Earlier parts left these for the launch checklist:
- on-call and the incident process (`docs/RUNBOOK.md`);
- R2 object versioning, and rebuilding reporting's store for one workspace after a restore
  (`docs/OBSERVABILITY_STEP3.md`);
- the checks to make once Neon is provisioned (the restore role's grant, branch restore times).

## Decisions (asked, 9 December 2026)

1. **Workspaces are created two ways, with self-serve off by default.**
   - **An operator command** creates a workspace and emails its owner an invitation. It is how
     workspaces are made at launch.
   - **A public sign-up page** (`/signup`, Relay's own accounts): the email is verified by a link
     before anything is created, and the workspace starts on the trial plan (C10b). It's rate-limited,
     and stays off until deployment config turns it on.
2. **A new owner gets a short first run, then a checklist.**
   - On first sign-in, two questions: the workspace's name and its website.
   - Then a "Get set up" page whose steps tick themselves from real state:
     - the messenger installed;
     - a teammate invited;
     - email connected;
     - help content added;
     - Zoe turned on.
   - It can be dismissed, and is always reachable from the account menu.
3. **The uptime page is a separate Worker** on its own host, so it doesn't go down with Relay.
   - It serves a snapshot the sweep pushes each minute (O2's objectives), plus incidents staff post
     from `/ops`.
   - If snapshots stop arriving, it says so itself.
4. **Relay supports Relay.**
   - A Help item in the agent app opens Relay's own messenger, signed in by JWT as that teammate. It
     carries the workspace id and role as attributes, never conversation data.
   - Relay's team answers in Relay's own workspace. Granting support access (C7b) is offered from
     there.
5. **Every screen's empty state is swept and fixed.**
   - A browser sweep opens every area and page in a brand-new workspace, screenshots each, and fails
     on a screen with no empty state.
   - Each empty state says what belongs there and offers the next action.
   - The screenshots go in the step doc.
6. **The security review fixes what it finds.**
   - A written review of each surface against the code: sign-in, tenancy, inputs, secrets, headers
     and dependencies.
   - Automated checks join the tests: security headers on every page, origin checks on writes, no
     secrets in bundles, and a dependency audit.
   - Findings are fixed in this part. The penetration test items are a scoped list for an outside
     firm.
7. **Four steps**, each merged before the next. L1 was later split in two (decision 9):
   - **L1**: creating a workspace (the operator command and sign-up) and onboarding (first run and
     the checklist);
   - **L2**: empty states, every screen;
   - **L3**: the status Worker and Relay supporting Relay;
   - **L4**: the security review, the penetration test scope, the incident process and on-call,
     documentation completeness, and `docs/LAUNCH.md` itself, which gathers all of it.
8. **Each workspace has its own subdomain** (asked when L1 found every host fixed to one workspace).
   - A workspace is at `<address>.<Relay's domain>`. The address is chosen when the workspace is
     created and is unique.
   - The host's signed proof names the address. The API looks it up in a reserved directory tenant,
     and uses that workspace.
   - Sessions and cookies stay per subdomain, so workspaces are kept apart in the browser too.
   - A host still configured with one fixed workspace (`RELAY_WORKSPACE_ID`, as deployed today) keeps
     working.
   - Hosted, this needs wildcard DNS and a wildcard certificate.
9. **L1 is split into L1a and L1b:**
   - **L1a**: workspace addresses and resolving them, and the operator command that creates a
     workspace and emails its owner an invitation at its address;
   - **L1b**: the self-serve sign-up page (off by default), the first run and the "Get set up"
     checklist.

Taken as defaults for L1a, not asked:
- **A new workspace has every product flag on.** The plan decides what's included (`server/plans.ts`).
  Flags still default off in the schema and for anything made another way.
- **The plan is Starter** unless the operator gives `--plan`. Trials start from Settings › Plan, as
  before (C10b).
- **Addresses can't be changed or released** once a workspace exists. That's what lets lookups be
  remembered. Changing one would need a redirect, and is left until asked.

## L1b decisions (asked, 9 December 2026)

10. **The customer chooses their address** at sign-up. The form suggests one from the company name and
    checks it's free as they type. It uses the same rules and kept names as the operator command.
11. **Cloudflare Turnstile guards the sign-up form.** It's checked on the server before any email is
    sent. Tests and the local relay use a stand-in. Deployed, it needs a site key and a secret.
12. **Rate limits are moderate:**
    - per IP address, 5 verification emails an hour;
    - per email address, 3 a day;
    - across Relay, 200 new workspaces a day. After that, sign-up says to try tomorrow, and `/ops`
      gets an alert.
13. **The checklist shows to those who can act.** A step shows only to teammates with its permission;
    someone with none of them never sees the checklist. Dismissing it hides it for that person only.

Taken as defaults for L1b, not asked:
- **Where sign-up lives.** It's at `/signup` on Relay's own domain (`RELAY_APP_DOMAIN`, locally
  `relay.localhost`), and only when `RELAY_SIGNUP=on`. Otherwise the page and its API answer 404.
- **The form asks** for the email, the company name and the address. The password is chosen only after
  the link is opened, so nothing secret is kept for an unverified email.
- **The link** works once, for 24 hours, and opens at the new workspace's own address, so the session
  cookie (host-only) lands where the workspace lives. The address is held for that day once the form
  is sent: nobody else can sign up for it. If an operator takes it meanwhile, the link says to start
  again. Requests are pruned by the sweep two days after they're made.
- **The new workspace** is made by `createWorkspace`, the one way workspaces are made, and starts the
  C10b trial (a fortnight of Pro). The owner is created signed in at the new address, with no
  invitation, since the email is already verified.
- **The "messenger installed" step** ticks when the messenger first boots from one of the brand's
  allowed websites. Settings' preview doesn't count.
- **Zoe starts switched off** in any workspace `makeWorkspace` makes (L1a's operator command too), so
  turning her on is a real step.
- **The first run is a dialog over the app, and "Get set up" a panel**, rather than new areas of the
  inbox. The panel opens from a banner above the inbox and from the account menu.
- **Workspaces made before L1b have no first run and no banner.** Their teammates can still open the
  checklist from the account menu.

## L2 decisions (asked, 9 December 2026)

14. **The sweep covers the teammate app and what customers see.** That's every area and Settings page
    of the agent app, plus the messenger, the customer portal and the help center, as a brand-new
    workspace sees them. `/ops` and the sign-in pages are left out.
15. **Three kinds of empty are fixed:**
    - a brand-new workspace with nothing yet;
    - a search or filter with no matches;
    - a load that failed, said plainly with a way to retry, never a blank panel or a spinner forever.
16. **One shared component.** It has an icon, a heading, one sentence on what goes here, and the
    action that fills it, shown only to teammates allowed to do it. Every screen uses it, and a test
    fails on a screen without one.
17. **No sample data.** A new workspace stays truly empty: sample data would mix into reports, meters
    and exports.

18. **Three PRs, asked when the survey found about 95 screens:**
    - **L2a:** the shared empty and error component, the browser sweep that enforces it, and the
      app's eight areas (Inbox, Zoe, Knowledge, Workflows, People, Outbound, Reports, the live
      dashboard);
    - **L2b:** every Settings page;
    - **L2c:** the messenger, the portal and the help center.

    The sweep grows with each.

## L2b decisions (asked, 9 December 2026, after surveying all 58 Settings pages)

The survey opened every Settings page of a new workspace as its owner, then again with the page's own
loads failing. It found that:
- no page offered "Try again";
- Profile, Notifications and General fell back to the Settings overview when their load failed;
- Ticket types said "No ticket types yet" when its load had failed;
- about 15 lists said only "None yet." or "No X yet.".

19. **A failed load fails the whole page.** The page keeps its title, and its body becomes the shared
    failed state: plain words and "Try again". This is done once, in the shared page frame
    (`Frame` in `agent/settings-ui.tsx`), with each page passing its load. Pages never show a
    half-loaded form under an error.
20. **Every list that can be empty uses the compact empty state.** It says what goes there and why
    you'd add one. Pages that are only forms stay as they are.
21. **No second action beside an existing one.** Most lists already have their "New…" button or form
    in view. There, the empty state says where to start and carries no button. An action appears
    only when the page has no create control in view.

## L2c decisions (asked, 9 December 2026, after surveying the messenger, the portal and the help center)

The survey read every screen customers see, as a new workspace's visitor, and what each does when its
load fails. It found that:
- the messenger's conversation list said "Your conversations will appear here." both when it was
  empty and when it had failed, beside a generic error with no way to retry;
- the messenger's help space showed a bare error line, or nothing, when the help center, a collection
  or an article couldn't load, and a live help center with no collections showed only a search box;
- a brand-new workspace's messenger offered a Help tab that said "Help articles are not available
  for this workspace yet.";
- the portal showed a red line on a blank page when it couldn't load, and its empty list said only
  "You have no requests yet.";
- the help center said "Nothing here yet." and, if anything failed, the host's raw 500 page;
- a messenger whose boot fails shows no launcher at all, which is right and stays.

22. **Help hides until it's live.** With no live help center for the brand, the messenger shows no
    Help tab and no help cards on its home; they appear by themselves once one is live. Settings ›
    Messenger says why Help isn't showing.
23. **Every new customer-facing word is written in every language its table has:** the messenger's
    and the portal's English, Arabic, French, Spanish, German, Portuguese (and Brazilian overrides),
    Italian and Dutch, and the help center's English, French, German, Spanish and Arabic.
24. **The portal's empty list links to the help center** when the brand has a live one. It says that
    conversations and tickets shared with them will appear there. There's no link otherwise.

Taken as defaults for L2c, not asked:
- **The same three kinds and conventions as L2a:** new and no-match states are named `group`s,
  failed is an `alert` with "Try again" that loads again, and each carries `data-empty`. The
  messenger and the portal each have their own small component in their own look, since they're
  separate bundles with the brand's colours and translated words; `agent/empty.tsx` stays the
  teammates'.
- **No second action beside one in view** (decision 21): the messenger's list keeps its own "Send us
  a message" button, so its empty state has none.
- **The help center's failure** is its own page, answered 503 in the visitor's language, with a link
  that loads the page again. The error is logged by fingerprint only.

## L3 decisions (asked, 9 December 2026, after surveying `/ops`, the objectives and support access)

The survey found that:
- the sweep already runs `checkOperations` once a minute, and the five objectives in
  `server/ops-rules.ts` are what a status page reports;
- `/ops` is a server-rendered page for staff with no way to post anything public;
- support access (C7b) exists, but there's no Help item in the app and no notion of "Relay's own
  workspace".

25. **L3 is two PRs:**
    - **L3a:** the status Worker and its incidents;
    - **L3b:** Relay supporting Relay.

    Each is merged before the next.
26. **Each part of Relay is shown in words, with 90 days of bars.** A part is the messenger, the inbox,
    live updates or Zoe. Its state is operational, degraded or outage, worked out from its objectives'
    burn rate. Each day's bar says whether the part met its objectives. The page shows no raw figures
    and no workspace ids.
27. **The state changes by itself, and staff can override it.** The objectives set each part's state
    on their own. An incident staff post sets the words, and its stated effect on a part wins until
    it's resolved.
28. **An Atom feed** of incidents and their updates is the only way to follow them. The status Worker
    keeps no subscriber, and so no personal data.
29. **Incidents live on the status Worker.** `/ops` posts them there, signed. `npm run status:post`
    posts the same way when Relay itself is down. Relay's operations tenant keeps an audit copy of
    what `/ops` posted.

### L3b (asked, 10 December 2026, after surveying the messenger's sign-in and support access)

The survey found that:
- the messenger signs a customer in with an HS256 JWT made with a workspace's identity key, which
  the deployment holds wrapped under its identity master;
- the account menu has no Help item;
- support access is granted only in Settings › Support access.

30. **Relay's own workspace is a workspace in the same deployment,** named by `RELAY_HELP_WORKSPACE`.
    The API signs the teammate's JWT with that workspace's own identity key, read in its own tenant in
    a separate transaction. There's no new secret.
31. **Help opens the messenger as a panel in the agent app,** from the account menu. There's no
    launcher bubble over the inbox.
32. **Every signed-in teammate sees Help.** Their role and workspace id go to Relay's team as
    attributes, never conversation data.
33. **Granting support access is offered in the Help panel,** under the messenger, to teammates who
    may manage security. It shows whether Relay support can see the workspace and grants 1, 7 or 14
    days, or revokes, with the same checks and audit as Settings.

## L4 decisions (asked, 10 December 2026, after surveying headers, the dependency audit and the runbook)

The survey found that:
- `npm audit` reports 7 advisories in production dependencies: `next` critical; `zod`, `sharp`,
  `postal-mime` and `source-map-js` high; two moderate;
- no page sends `Strict-Transport-Security`, and other security headers are tested page by page;
- the runbook covers degradations and alerts, but there's no incident process or on-call rota.

34. **L4 is three PRs,** each merged before the next:
    - **L4a:** the automated checks (security headers on every page, origin checks on writes, no
      secrets in bundles, the dependency audit) and fixing the dependencies;
    - **L4b:** the written review of each surface against the code, and its fixes;
    - **L4c:** the penetration test scope, the incident process and on-call, documentation
      completeness, and `docs/LAUNCH.md`.
35. **The dependency audit fails on a high or critical advisory in production dependencies.** An
    exception needs a dated entry with its reason. Advisories in dev dependencies are reported, not
    failed.
36. **On-call is one rota, 24/7 for S1 only.** An outage or data exposure is acknowledged within 15
    minutes at any hour. Degraded service (S2) and minor issues (S3) are handled in business hours.
37. **Documentation completeness is checked by a test.** Every area and Settings page maps to a help
    article or is marked operator-only, and a test fails on a new page with neither. Missing articles
    are written. The operator docs are checked for every environment variable the Workers read.

## L4b decisions (asked, 14 December 2026)

38. **The review is read surface by surface, in one session,** against the areas of OWASP ASVS level 2
    that apply: sign-in, tenancy, inputs, secrets, headers and dependencies. Each claim points at the
    code that holds it, in `docs/SECURITY_REVIEW.md`.
39. **Critical, high and medium findings are fixed in L4b, each with a test.** Low findings and
    hardening ideas are listed in the review with a reason, and go to L4c's penetration test scope
    where an outside firm should look.
40. **If the fixes don't fit one PR, the review comes first:** L4b1 is the written review with
    critical and high findings fixed, and L4b2 the medium fixes, each merged before the next.

Asked once the review was read (14 December 2026): one high and two medium findings, fixed in one PR.

41. **A password reset link is only emailed, never shown, and only an owner resets an owner.** A
    reset is refused where Relay can't send email. An invitation for someone new still shows its link,
    since nobody's account is behind it.
42. **A first single sign-on never links an owner by email.** Owners keep their password, which is
    already the break-glass way in; anyone else is linked as before.
43. **Rate limits use Cloudflare's rate limiting binding when it's bound,** for sign-in, sign-up and
    the API, and the in-memory limiter stays the local and test fallback. The RUNBOOK says how to bind it.

## L4c decisions (asked, 14 December 2026)

Asked once L4b's review was written. Today there are about 60 Settings pages and 13 help articles, so
roughly 12 to 16 articles are missing.

44. **L4c is two PRs.**
    - L4c1:
      - the penetration test scope;
      - the incident process and on-call;
      - the documentation coverage test, with today's gaps listed as "to write";
      - the operator docs test for every environment variable the Workers read;
      - `docs/LAUNCH.md`.
    - L4c2: the missing help articles, emptying the "to write" list.
45. **One person is on call at launch.** The process names a backup contact and what happens when the
    on-call person can't be reached.
46. **S1 alerts also go to a paging service** (PagerDuty, Opsgenie or similar), through its email
    integration, so they ring a phone. S2 and S3 stay email. The runbook names it, and the operator
    sets it up.
47. **New help articles have screenshots,** recorded with `help:capture` scenes like the existing
    thirteen.

Asked before L4c2 (14 December 2026), once its size was measured: the 13 existing articles took about
880 lines of text and 730 of scene scripts, and 16 more need about 50 pictures.

48. **L4c2 is two PRs.**
    - L4c2a, running a workspace:
      - signing in and your devices;
      - teammates and roles;
      - your workspace and brands;
      - moving from Intercom;
      - security settings;
      - privacy and data protection;
      - plan and billing;
      - your own AI provider.
    - L4c2b, channels and data:
      - email;
      - messaging apps;
      - phone calls;
      - knowledge sources;
      - people and their data;
      - outbound messages;
      - reports;
      - the API, webhooks and apps.
49. **Four new collections in Relay's help center:**
    - "Your workspace and security";
    - "Channels";
    - "People, outbound and reports";
    - "Developers".
    Knowledge sources join "Knowledge and channels", and your own AI provider joins "Automation and AI".
50. **Pictures are annotated stills** of each page as it looks locally with the stand-ins, with a clip
    where a flow matters. No outside provider is contacted.

## Progress

- **L1a**: done locally (`docs/LAUNCH_STEP1.md`, migration 0124). Workspace addresses are resolved by
  the API from the host's signed proof, with single-workspace hosts unchanged. `npm run
  workspace:create` makes a workspace (no placeholder teammate, audited as the operator's) and emails
  its owner an invitation to its address. The sweeps now find new workspaces.
- **L1b**: done locally (`docs/LAUNCH_STEP2.md`, migration 0125). Self-serve sign-up (off unless
  `RELAY_SIGNUP=on`, with Turnstile and the rate limits) emails a link to the new address, where the
  owner chooses a password and lands signed in on the trial. The first run asks for the name and
  website, then "Get set up" ticks its five steps from records, for those who can act.
- **L2**: merged (decisions 14 to 24, as L2a, L2b and L2c). L1b merged first (#147).
  - **L2a**: merged (#148; `docs/LAUNCH_STEP3.md`, no migration): the shared empty state (`agent/empty.tsx`), the sweep (`tests/browser/empty-states.spec.ts`) and the app's eight areas.
  - **L2b**: merged (#150; `docs/LAUNCH_STEP4.md`, no migration, decisions 19 to 21): every Settings page's load through `Frame`, its lists' empty states, and all 58 pages in the sweep.
  - **L2c**: merged (#151; `docs/LAUNCH_STEP5.md`, no migration, decisions 22 to 24). The messenger, the portal and the help center have the three states (`messenger/empty.tsx`). Help hides until the help center is live. The help center's failures get its own 503 page, and the sweep covers customers.
- **L3**: merged (decisions 25 to 33, as L3a and L3b).
  - **L3a**: merged (#152; `docs/LAUNCH_STEP6.md`, no migration). The status Worker (`workers/status.ts`) is pushed a snapshot each minute and keeps the incidents `/ops` and `npm run status:post` post.
  - **L3b**: merged (#155; `docs/LAUNCH_STEP7.md`, no migration, decisions 30 to 33). Help in the account menu opens Relay's own messenger (`RELAY_HELP_WORKSPACE`), signed in by the API as the teammate with their workspace id and role, and offers support access beside it.
- **L4**: merged (decisions 34 to 37, as L4a, L4b and L4c). With it the launch checklist, and phase 17, is complete locally.
  - **L4a**: merged (#159; `docs/LAUNCH_STEP8.md`, no migration). Security headers on every response (`lib/security-headers.ts`), writes a cookie signs in tested against other sites, `npm run security:bundles` and `npm run security:audit` (counting `SHIPPED`, the dev dependencies the build bundles). React's server runtime, with a critical advisory in the deployed app, and seven production dependencies upgraded.
  - **L4b**: merged (#160; `docs/LAUNCH_STEP9.md`, `docs/SECURITY_REVIEW.md`, no migration; decisions 38 to 43). No critical findings; one high (a reset link shown to the manager) and two medium (SSO linking an owner by email; rate limits per isolate), fixed with tests in one PR. Low findings go to L4c's pen-test scope.
  - **L4c1**: merged (#161; `docs/LAUNCH_STEP10.md`, `docs/LAUNCH.md`, no migration; decisions 44 to 47). The incident process and on-call in the RUNBOOK, urgent alerts paging through `RELAY_PAGER_EMAIL`, `docs/PENTEST_SCOPE.md`, `lib/help-coverage.ts` and `docs/CONFIGURATION.md` checked by `tests/launch-docs.test.ts`.
  - **L4c2a**: merged (#162; `docs/LAUNCH_STEP11.md`, no migration; decisions 47 to 50). Eight articles on running a workspace, a new collection, 18 pictures; `TO_WRITE` is down to 8.
  - **L4c2b**: merged (#165; `docs/LAUNCH_STEP12.md`, no migration; decisions 47 to 50). Eight articles on channels and data, three new collections, 18 pictures; `TO_WRITE` is empty and removed, so every area and page names a written article. Fixed on the way: Knowledge's Websites, AI index and Content health pages drew as the Help panel's drawer, and tables stretched in a page's column.

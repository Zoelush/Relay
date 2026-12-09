# Phase 17, L1b: sign-up, the first run and "Get set up"

Branch `feature/launch-signup`. Plan: `docs/LAUNCH_PLAN.md` (decisions 1, 2 and 10 to 13, asked 9
December 2026, and the defaults listed after them). Migration `db/postgres/0125_signup_onboarding.sql`,
rollback `db/rollback/0125_signup_onboarding.sql`.

Sign-up is off unless the deployment turns it on. Hosted, that needs `RELAY_SIGNUP=on` with
Turnstile's keys and `RELAY_APP_DOMAIN`. Without all of them it stays off, whatever `RELAY_SIGNUP`
says. The first run and the checklist need no switch: they appear only in workspaces made by
`makeWorkspace`.

## Sign-up (`server/signup.ts`, `agent/signup.tsx`)

1. **The form,** at `/signup` on Relay's own domain (locally `relay.localhost:<port>/signup`).
   - It asks for a work email, the company's name and the workspace's address.
   - The address is suggested from the name (`suggestAddress`) and checked as it's typed: first the
     rules (`lib/workspace-address.ts`, shared with the server), then whether it's free.
   - The bot check is Cloudflare Turnstile, behind `HumanCheck`. The local relay and tests use a
     stand-in that lets you through.
2. **Before anything is kept,** the server checks:
   - the fields;
   - the bot check;
   - that the address isn't a workspace's already, or held by someone else's link;
   - the rate limits (decision 12):
     - 5 links an hour from one IP;
     - 3 a day to one email;
     - across Relay, the daily cap (200, or `RELAY_SIGNUP_DAILY_CAP`) of workspaces made in the
       last 24 hours.

   The limits are counted from the requests themselves, which keep a keyed hash of the IP (HMAC with
   the identity master), never the IP. A request refused at the cap is kept without a link. The
   operations check (`checkOperations`) then opens a `signup_cap` alert, which is emailed to on-call
   and resolves once nobody has been turned away for two checks.
3. **The email** goes through the one alert email path (`email.alert`, kind `signup`), from the
   reserved tenant `__signups__`.
   - It's a single-use link to `https://<address>.<domain>/welcome#relay_sup_…`, valid for a day.
   - The link is sealed until the email is sent, and the token is kept only as a hash.
   - The address is held for that day. The same person asking again gets a new link, and the old one
     stops working.
4. **The link** opens at the new workspace's own address, so the host-only session cookie lands where
   the workspace will live. The bridge allows the form's steps only on the bare domain, and the link's
   steps only at an address.
   - The person chooses their name and password. The request is marked used, then `makeWorkspace`
     (the one way workspaces are made, L1a) creates the workspace.
   - They become its owner, with credentials and no invitation (the email is verified), signed in.
   - The C10b trial starts (`startFirstTrial`, a fortnight of Pro, in the plan ledger).
   - The audit log records `workspace.created` (via `signup`) and `workspace.signed_up`.
   - If making it fails, the link works again. If an operator took the address meanwhile, the person
     is told to start again.
5. **Pruning.** The sweep deletes requests and their emails two days after they're made, hosted and
   locally.

The API's side is `/v1/signup/<action>` (`handleSignup`, proof audience `relay-signup`). Every action
answers 404 while sign-up is off. The browser never gets the link back: it comes only by email.

## The first run and "Get set up" (`server/onboarding.ts`, `agent/onboarding.tsx`)

- **The first run.** `makeWorkspace` (operator command or sign-up) records it as due.
  - On first sign-in, someone who manages the workspace gets a dialog over the app with two
    questions: the workspace's name and its website.
  - The name becomes the workspace's and its default brand's. The website is added to the
    messenger's allowed websites.
  - It's answered once (`onboarding.first_run` in the audit log). Workspaces made before L1b have no
    onboarding row, so nothing is asked.
- **The checklist's steps tick themselves from records**, never from a box someone ticks:

  | Step | Done when | Permission (and feature) |
  | --- | --- | --- |
  | Install the messenger | a messenger session from one of the brand's allowed websites (Settings' preview starts none) | `workspace.manage` |
  | Invite a teammate | an invitation a teammate sent, or a second teammate | `teammates.manage` |
  | Connect your support email | an email received, or a verified sending domain | `workspace.manage` (`channel_email_v1`) |
  | Add help content | any knowledge record or source | `knowledge.manage` (`knowledge_v1`) |
  | Turn on Zoe | Zoe enabled | `workspace.manage` (`ai_agent_v1`) |

  - A step shows only to teammates with its permission, and only while its feature is in the plan
    (`featureOn`). Someone with none of the steps never sees the checklist (decision 13).
  - Zoe now starts switched off in a made workspace, so her step means something.
- **Where it shows.**
  - After the first run, "Get set up" opens as a panel. Then a banner above the inbox ("Get set up:
    2 of 5 done") stays while steps are left.
  - "Hide from my inbox" hides the banner for that teammate only (`checklist_dismissals`).
  - The panel is always in the account menu, with "Show in my inbox" to bring the banner back.
  - A step's "Start" goes to the page where it's done.
- **Routes:** `GET onboarding`, `POST first-run` (`workspace.manage`) and `POST checklist` (any
  teammate), each with its line in the permissions matrix.

## Tests

- **`tests/signup.test.ts`** (11):
  - address suggestions;
  - off unless both the host and the API turn it on;
  - the form's checks, holding the address, and a new link replacing the old;
  - the rate limits, and the cap opening the operations alert;
  - the link: right address only, a weak password changing nothing, the workspace made with its owner
    signed in on the trial with Zoe off, the audit rows, used once;
  - an address taken before the link is used;
  - the whole flow through the host's bridge, with the cookie at the new address and the first run
    due;
  - the first run and every step ticking from its record, and an agent seeing nothing;
  - hiding being per teammate, and older workspaces;
  - Turnstile's siteverify call and its outage;
  - pruning and the rollback.
- **`tests/browser/signup.spec.ts`** (2):
  - the happy path: Ada signs up at `relay.localhost/signup`, the address suggested and found free;
    the email arrives; she opens the link at `northwind-traders.relay.localhost`, chooses her
    password, answers the first run, sees five steps with none done, hides the banner and finds the
    checklist in her account menu.
  - the failure path: a taken and a kept address refused as typed and on sending, and the used link
    refused.

## Not done here

- **Provisioning.** Turnstile's site (keys) and the Content-Security-Policy for the hosted `/signup`
  page: `script-src` and `frame-src` need `https://challenges.cloudflare.com`. See `docs/RUNBOOK.md`.
- **A sign-in page on the bare domain** that finds your workspace by email. People sign in at their
  workspace's address.
- **Steps beyond the five,** and empty states across the app (L2).

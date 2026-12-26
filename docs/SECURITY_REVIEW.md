# Security review (phase 17 L4b, December 2026)

This review was read on 14 December 2026, surface by surface, against the parts of OWASP ASVS level 2
that apply to Relay (decision 38). The surfaces are sign-in, tenancy, inputs, secrets, headers and
dependencies. Every claim names the code that holds it, as `file:line` at the time of writing.

It found no critical findings, one high and two medium, all three fixed in L4b with tests
(decisions 39, 41 to 43). The low findings are listed with the reason each is low, and they go to
L4c's penetration test scope.

## Findings

| # | Severity | Surface | Finding | Status |
|---|---|---|---|---|
| F1 | High | Sign-in | A password reset's link went back to the manager who sent it, and an admin counts as within an owner's permissions | Fixed (decision 41) |
| F2 | Medium | Sign-in | A first single sign-on linked an existing owner by email, and whoever manages security chooses the provider | Fixed (decision 42) |
| F3 | Medium | Sign-in | Sign-in, sign-up and API rate limits were counted per Worker isolate | Fixed (decision 43) |
| L1 | Low | Sign-in | The lock message says an account exists | Pen-test scope |
| L2 | Low | Sign-in | The bridge reads `x-real-ip` when `cf-connecting-ip` is missing | Pen-test scope |
| L3 | Low | Inputs | `safeFetch` judges a host by its name, not by the address it resolves to | Pen-test scope |
| L4 | Low | Sign-in | Anyone with `teammates.manage` can withdraw any open invitation | Accepted |
| L5 | Low | Sign-in | Whoever controls the SSO provider can sign in as any non-owner at a verified domain | Accepted, by design |
| I1 | Info | Secrets | Random tokens use `b % 62`, a slight bias | Accepted |

### F1 (high): a password reset's link went to the manager

**What it was.** Settings › Teammates' "Reset password" called `changeInvitations` with action `reset`
(`server/accounts.ts:505`), which returned `sendLink`'s result, link included, to the manager, and
`agent/settings-people.tsx` showed it. The only check was `within` (`server/accounts.ts:517`): the
teammate's permissions within the manager's. Seeding gives `owner` and `admin` the same capabilities
(`server/people.ts:37`), so an admin could reset the owner's password, open the link, and choose it.
Two-factor still applied after the new password (`challengeOrSession`, `server/accounts.ts:108`), so
the takeover worked against any owner or peer without two-factor.

**The fix (decision 41).**
- A reset is only emailed (`server/accounts.ts:523-525`), and the response carries no link.
- Where Relay can't send email (no key), a reset is refused.
- Only an owner resets an owner's password (`OWNER_ONLY`, `server/accounts.ts:522`).
- The page says the link was emailed and shows nothing else.
- An invitation for someone new still shows its link, since no account is behind it.

**Tests.**
- `tests/accounts.test.ts`: the reset returns no link, a reset without email is refused, and an admin
  can't reset an owner (nothing is sent).
- `tests/two-factor.test.ts`: the reset still leads to the code, read from the email.
- `tests/browser/accounts.spec.ts`: the manager sees the notice and no link, and the teammate signs in
  from the emailed link.

### F2 (medium): a first SSO sign-in could link the owner

**What it was.** On a first sign-in, `admit` links a teammate whose password sign-in email matches
(`server/sso.ts:562-571`). Any role was linked, owners included. Whoever holds `security.manage`
(admins, by default) sets the provider (`changeSso`, `server/sso.ts:168`), so they could connect a
provider they run, at a domain already verified, and sign in as the owner. Linking by email is how a
password teammate moves to SSO (C4a), so it stays for everyone else.

**The fix (decision 42).**
- A first sign-in whose email belongs to an owner is refused (`SSO_OWNER`, `server/sso.ts:573`),
  audited as `owner_not_linked`, and nothing is linked.
- Owners keep their password, which is already the break-glass way in under enforced SSO.
- The sign-in page explains `SSO_OWNER` in its own words (`agent/signin.tsx`, `SSO_ERRORS` in
  `server/agent-bridge.ts:561`).
- An identity linked before this change, or a teammate made by SSO and later made an owner, is still
  found by subject (`server/sso.ts:556`).

**Test.** `tests/sso.test.ts`: Lin, made an owner, is refused at her first SSO sign-in. No identity or
session is made, and the audit says why. As an agent she is linked as before.

### F3 (medium): rate limits per isolate

**What it was.** These limits counted in `memoryRateLimiter`, whose buckets live in one Worker
isolate:
- sign-in steps, 20 a minute per address (`server/api.ts:513`);
- sign-up, 30 (`server/api.ts:562`);
- the public API, per token and per workspace (`server/rest.ts:421`).

Hosted, requests spread over many isolates and locations, so each gets its own buckets. What still
held durably was each account's lock after ten wrong passwords or codes (`server/accounts.ts:142`)
and sign-up's own limits, which are counted from its rows (`server/signup.ts:17`). Credential
stuffing across many accounts was the gap.

**The fix (decision 43).**
- `sharedRateLimiter` (`server/rate-limit.ts:52`) keeps the memory bucket, which still gives the API's
  headers their figures.
- It also asks Cloudflare's rate limiting binding for the key's prefix: `RELAY_AUTH_LIMIT`,
  `RELAY_SIGNUP_LIMIT`, `RELAY_TOKEN_LIMIT` and `RELAY_WORKSPACE_LIMIT`.
- If either refuses, the request is refused.
- A binding that fails leaves the memory answer, so a fault in Cloudflare's counter neither locks
  everyone out nor lets more through than one isolate would.
- The bindings are declared in `scripts/worker-config.mjs`, with the same limits per minute, and
  passed in `workers/relay.ts`. The isolate's memory is made once, outside `environment()`.
- Cloudflare counts per location, which bounds an attacker to the limit times the locations they
  reach, not times every isolate.

**Tests.** `tests/security-review.test.ts`:
- two isolates share a count;
- prefixes reach their own binding;
- a failing binding falls back, and a memory refusal never counts twice;
- every prefix is bound in the Worker and declared in the config;
- every `take` is awaited.

### Low findings, and why each is low

- **L1, the lock says an account exists.** A locked account answers "Too many attempts. Try again
  after …" (`server/accounts.ts:140`), and an unknown email never locks. Finding out takes ten wrong
  passwords for that email from an address the rate limit allows, it locks the account for 15
  minutes, and it is audited. Answering the same for unknown emails would mean keeping a lock per
  unknown address. The pen test should judge whether that's worth it.
- **L2, `x-real-ip` in the bridge.** `clientOf` falls back to `x-real-ip` (`server/agent-bridge.ts:292`).
  That address goes into the signed proof, which feeds the app's IP allowlist, the sign-in rate limit
  and the audit log. Behind Cloudflare `cf-connecting-ip` is always set, so the fallback never runs
  there, and the local relay sets the header from the socket and drops a caller's. It should go when
  the app host is next changed. The pen test should confirm a hosted request can't reach the app
  host without Cloudflare.
- **L3, `safeFetch` and DNS.** `checkAddress` (`server/safe-fetch.ts:39`) refuses IP literals, private
  names and other ports, and checks every redirect again (`server/safe-fetch.ts:94`). A public name
  that resolves to a private address relies on Workers, which can't reach private networks. That
  holds hosted, but not for the same code run elsewhere. The pen test should try DNS rebinding
  against website sync, connectors and webhooks.
- **L4, withdrawing invitations.** `changeInvitations` action `revoke` (`server/accounts.ts:539`)
  lets anyone with `teammates.manage` withdraw any open invitation, even one to a role above their
  own. It can only delay someone joining, it is audited, and the inviter can send it again.
- **L5, the provider speaks for non-owners.** Whoever controls the SSO provider can sign in as any
  teammate at a verified domain whose groups map to a role. That is what single sign-on means. The
  role comes only from the mappings, never the owner and never above the manager who set them (`server/sso.ts:274-276`), and
  owners are now out of reach (F2).
- **I1, token alphabet bias.** `random` (`server/accounts.ts:64`, `server/canvas.ts:37`) maps a byte
  with `% 62`, so the first eight characters are slightly likelier. Forty characters still carry
  about 237 bits, far beyond guessing. Workspace ids use 32 characters with no bias
  (`server/workspaces.ts:120`).

## Sign-in (ASVS V2 authentication, V3 sessions)

**Passwords**
- scrypt with N=2^15, r=8, p=1 and a 16-byte salt (`server/passwords.ts:8`).
- Compared in constant time (`server/passwords.ts:43-44`), rehashed when the cost rises.
- At least 12 characters (`PASSWORD_MIN`).
- An unknown email still runs a verify against `DUMMY_HASH` (`server/accounts.ts:136`), and the
  answer is the same as for a wrong password.

**Locking.** Ten wrong passwords or codes lock the account for 15 minutes (`server/accounts.ts:142`,
`server/two-factor.ts`'s `LOCK_AFTER`), and the lock is kept in PostgreSQL.

**Sessions**
- The token is 40 random characters (`server/accounts.ts:91`), kept only as a SHA-256 hash
  (`server/accounts.ts:97`).
- It is resolved on every request (`resolveSession`, `server/accounts.ts:248`), with idle and absolute
  limits.
- It lives only in the HttpOnly `relay_session` cookie (`server/agent-bridge.ts:275`).
- A new password ends every other session. A reset ends them all.

**Two-factor**
- TOTP with the key sealed. A code works once, never at or before the last step used
  (`matchStep`, `server/totp.ts:65`; `checkSecondFactor`, `server/two-factor.ts:124`).
- Recovery codes are kept only as hashes.
- Every right password goes through `challengeOrSession` (`server/accounts.ts:108`), resets included.
- The challenge allows five tries, in the HttpOnly `relay_2fa` cookie.

**OIDC single sign-on**
- PKCE, a nonce, and a state bound to the browser's `relay_sso` cookie. A login is used once, even
  with a wrong state (`server/sso.ts:484`).
- The ID token is checked by `jose` for issuer, audience, age (`server/sso.ts:453`) and nonce
  (`server/sso.ts:455`).
- Only a verified email (`server/sso.ts:525`) at a verified domain (`server/sso.ts:548`) signs in.
- An identity is found by subject, never by email after the first link.

**SAML single sign-on**
- Signed assertions are required (`server/saml.ts:52`), and InResponseTo always
  (`server/saml.ts:54`), with ten minutes for the request.
- Transient NameIDs are refused (`server/saml.ts:93`).
- The response is read only at the callback by the browser holding the login.

**Support and operations staff**
- Relay's own provider through `exchangeCode`, a verified email on the staff list
  (`server/support.ts:215`), and an open grant (`finishSupport`, `server/support.ts:166`).
- `/ops` has its own admission (`admitOps`, `server/ops-access.ts:127`).
- A support session is read-only, enforced before any route.

**The bridge**
- The host signs each request for the API with an HS256 JWT. It lasts 30 seconds
  (`server/agent-bridge.ts:434`), carries an audience per purpose, and is checked with the algorithm
  fixed (`server/api.ts:499`).
- The body digest is in the proof.
- The secret must be at least 32 characters (`server/agent-bridge.ts:323`).
- A write a cookie signs in checks its origin first (L4a, `tests/write-origins.test.ts`).
- ChatGPT Sites' sign-in headers are read only by `server/platform-signin.ts`, and only where
  `RELAY_PLATFORM_SIGNIN=chatgpt` (H1). Anywhere else anyone could send them and be any teammate.
  `tests/hosting.test.ts` fails on another reader, and `npm run hosted:rehearsal` sends forged ones.
- A redirect in answer to a signed proof or a token is refused (`answeredHere`, `server/no-redirect.ts`).

**Allowlists**
- Matched in PostgreSQL with `<<=` (`networkAllowed`, `server/allowlists.ts:46`). A list with no
  address to check refuses.
- The API's list uses only `cf-connecting-ip` (`server/rest.ts:375`).

**Sign-up**
- A bot check and limits counted from its own rows, holding IPs only as keyed hashes
  (`server/signup.ts:17`).
- The link comes only by email.

## Tenancy (ASVS V4 access control)

**Row-level security**
- Every request runs in `tenant()`, which sets `relay.workspace_id` for the transaction
  (`server/db.ts:30`).
- Every table has row-level security, enabled and forced. `tests/isolation.test.ts:260` fails on any
  table without it and reads every table across tenants.
- The runtime connection refuses to run as a superuser, a role that bypasses RLS, or a table owner
  (`assertRuntimeRole`, `server/postgres.ts:5`).

**Acting in a paired test workspace** is checked per request by `mayActIn`
(`server/test-workspace.ts:62`, called at `server/api.ts:1904`). The pair must name the session's
workspace, and the person must be a teammate there.

**Reserved tenants**
- `__directory__`, `__addresses__`, `__signups__` and `relay-ops` can't be made by `makeWorkspace`:
  new workspace ids are `ws_` plus random characters (`server/workspaces.ts:120`).
- Addresses refuse Relay's own names (`lib/workspace-address.ts:7`).
- Hosts resolve the workspace from the signed address claim, never from a workspace the browser
  names.

**Realtime.** A socket's ticket must name the hub's workspace (`server/realtime.ts:130`).

**Within a workspace**
- Permissions are checked by `authorize` on every route.
- The route policy matrix (`tests/fixtures/route-policy.ts`) and `tests/restricted-roles.test.ts`
  sweep every agent route.
- Roles change only within the acting manager's own permissions. F1 was the one place where "within"
  wasn't enough, because owners and admins hold the same capabilities.

**A visitor who came from a campaign email** (`server/recognition.ts`, O4d)
- The link's token signs nobody in. It's valid for 10 minutes, for one device an email, and only makes a
  suggestion that a teammate answers (`arrived`, `decideRecognition`).
- Joined, the device stays unverified, so it still sees only its own conversations.
- If somebody else signs in on it, it's separated first (`signedIn`), so the person's record never becomes
  a stranger's. `tests/outbound-recognition.test.ts` covers each.

## Inputs (ASVS V5 validation, V12 files, V13 API)

**SQL**
- Every value is a bound parameter. The places that build SQL text use names from fixed lists, never
  input:
  - column lists (`columnsOf`, `server/companies.ts`);
  - tables chosen in code;
  - segment rules compiled from a closed set (`compileSegment`, `server/segments.ts:168`, with values
    bound).
- `LIKE` patterns escape `%`, `_` and `\` (`server/knowledge.ts:284`).

**Body limits**
- 20 KB by default, 4 KB for sign-in steps, and 310 KB for SAML's ACS (`readBody`,
  `server/api.ts:579`).
- 64 KB for the public API (`server/rest.ts:454`), and named limits on the event and webhook routes.

**Files**
- Uploads are scanned before they're stored clean.
- They are served with `nosniff`, `default-src 'none'; sandbox` (`server/api.ts:2979`,
  `server/knowledge-files.ts:634`) and `attachment` unless previewed.
- Only PNG and JPEG are shown inline.

**HTML**
- Email HTML is made safe on arrival and shown in a sandboxed frame without scripts
  (`agent/email-view.tsx:113`), under its own CSP (`agent/email-view.tsx:36`).
- Remote images stay blocked until asked, and every link goes through Relay's link gate.
- The help center's JSON-LD escapes `<` (`server/help-site.tsx:1629`). Its CSS is fixed and hashed
  into the CSP.
- No `dangerouslySetInnerHTML` takes user text.

**Server-side requests**
- Only through `safeFetch` and `safeRequest` (`server/safe-fetch.ts:39`): public https names, port
  443, redirects checked again or never followed, and a 5 MB and 15-second cap.
- See L3.

## Secrets (ASVS V6 cryptography, V7 logging, V8 data protection)

**Sealing**
- Stored credentials are sealed with AES-GCM, a random 12-byte IV, and the workspace, owner and field
  as additional data (`seal`, `server/connectors.ts:81`). A sealed value can't be moved to another
  row.
- The key must be at least 32 characters (`server/connectors.ts:65`).

**Kept only as hashes:** session, invitation, challenge and API tokens, and recovery codes.

**Logs**
- No raw error or request body reaches a log: `errorFingerprint` (`server/api.ts:535`), held by
  `tests/redaction.test.ts`, which reads every `console` call.
- The audit trigger records only that a secret was replaced (migration 0081).

**Browser bundles** carry no secrets (`npm run security:bundles`, L4a).

## Headers and dependencies (ASVS V14 configuration)

**Headers**
- Every public host adds HSTS, `nosniff`, a referrer policy and a permissions policy
  (`BASELINE`, `lib/security-headers.ts:12`), plus `SAMEORIGIN` framing where a page sets none.
- `tests/security-headers.test.ts` and `tests/browser/security.spec.ts` hold them.

**Dependencies**
- `npm run security:audit` fails on high or critical in what's deployed: production dependencies plus
  `SHIPPED` (`scripts/security-audit.ts:31`).
- At this review it passes. L4a moved React to 19.2.9 (a critical RCE in 19.2.6, bundled into the
  deployed app) and Next.js to 16.4.6.
- **The live app still runs React 19.2.6 until main is deployed.**

## For the penetration test (L4c)

- Everything under "Low findings".
- **The three fixes:**
  - a reset link never reaches anyone but the teammate;
  - an owner can't be reached through a provider;
  - the shared limits hold across locations.
- **Sign-in flows end to end:** password, two-factor, OIDC, SAML, support and `/ops`, including
  replaying a login, a challenge or a bridge proof.
- **Tenant isolation from outside:** workspace addresses, `x-relay-workspace` with a paired test
  workspace, the public API and realtime tickets.
- **Server-side requests:** website sync, connectors, webhooks, Canvas apps and AI providers.

# Phase 17, L4b: the security review, and what it fixed

L4b is the second of L4's three parts (decision 34). Relay's surfaces were read against OWASP ASVS
level 2 (decision 38), and what the review found is fixed (decision 39). The review is
`docs/SECURITY_REVIEW.md`: every claim names its code, every finding has a severity, and every low
finding has its reason. Decisions 38 to 43 are in `docs/LAUNCH_PLAN.md`. No migration.

The review found one high and two medium findings, all fixed here in one PR (decision 40 left room
for two). It found nothing critical.

## What was fixed

### A password reset is only emailed (high, decision 41)

**Before**
- Settings › Teammates' "Reset password" showed the manager the reset link.
- It was allowed whenever the teammate's permissions were within the manager's, and an admin holds
  every capability an owner does.
- So an admin could choose the owner's password, or a peer's, and sign in as them whenever they had
  no two-factor.

**Now**
- `changeInvitations` action `reset` (`server/accounts.ts`) returns no link: the link is only in the
  email.
- Where Relay can't send email it refuses (`EMAIL_UNAVAILABLE`).
- Only an owner resets an owner (`OWNER_ONLY`).
- The page says "We've emailed <name> a link to choose a new password", with no link.
- Invitations for someone new are unchanged. Their link is still shown once, since no account is
  behind it.

### A first single sign-on never links an owner (medium, decision 42)

**Before.** At a first SSO sign-in, `admit` (`server/sso.ts`) linked any teammate whose password
sign-in email matched. Whoever manages security chooses the provider, so they could set up one they
run and sign in as the owner.

**Now**
- That sign-in is refused with `SSO_OWNER` ("Owners sign in with their password, not single
  sign-on."), audited as `session.sso_refused` with reason `owner_not_linked`, and nothing is linked.
- Owners keep their password, already the break-glass way in.
- Everyone else is linked by email as before.
- Identities already linked, and teammates made by SSO and later made owners, are found by subject as
  before.

### Rate limits every isolate shares (medium, decision 43)

**Before.** Sign-in (20 a minute per address), sign-up (30) and the public API (per token and per
workspace) counted in memory, per Worker isolate, so hosted they barely limited. Each account's lock
after ten wrong tries and sign-up's own limits were already durable.

**Now**
- `sharedRateLimiter` (`server/rate-limit.ts`) keeps the memory bucket and also asks Cloudflare's rate
  limiting binding for the key's prefix. Either refusing refuses.
- A binding that fails leaves the memory answer.
- The bindings are `RELAY_AUTH_LIMIT`, `RELAY_SIGNUP_LIMIT`, `RELAY_TOKEN_LIMIT` and
  `RELAY_WORKSPACE_LIMIT`. They are declared by `scripts/worker-config.mjs` with the same limits a
  minute and passed in `workers/relay.ts`, whose memory buckets are made once per isolate.
- `RateLimiter.take` may now return a promise, and every caller awaits it.
- Locally and in tests nothing is bound, so only memory counts, as before.

## Not fixed, and why

These are listed in the review with their reasons, and go to L4c's penetration test scope:
- the lock message says an account exists;
- the bridge reads `x-real-ip` when `cf-connecting-ip` is missing, which never happens behind
  Cloudflare;
- `safeFetch` judges names, not resolved addresses, which holds on Workers;
- any manager may withdraw an invitation;
- whoever runs the SSO provider speaks for non-owners, which is what SSO means;
- a slight bias in random tokens, with about 237 bits left.

## Tests

- **`tests/accounts.test.ts`:**
  - a reset returns no link, and is refused without email;
  - an admin can't reset an owner, and nothing is sent.
- **`tests/two-factor.test.ts`:** a reset's emailed link still leads to the code.
- **`tests/sso.test.ts`:** an owner is refused at a first SSO sign-in, with no identity, no session and
  the reason audited, and linked as an agent afterwards.
- **`tests/security-review.test.ts`:**
  - two isolates share a count;
  - each prefix reaches its binding;
  - a failing binding falls back, and memory's refusal isn't counted twice;
  - the Worker and its config bind every prefix;
  - every `take` is awaited.
- **`tests/browser/accounts.spec.ts`:**
  - happy path: the manager sends a reset and sees only the notice, and the teammate signs in from the
    emailed link;
  - failure path: the used invitation link and the ended session, as before.

## Hosted

Generate the config as before. Cloudflare creates the four rate limiting namespaces (4101 to 4104)
on deploy. `docs/RUNBOOK.md` › "The security review's fixes (L4b)" covers checking them and the
reset email.

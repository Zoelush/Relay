# Phase 17, L4c1: incidents, on-call, the pen-test scope, documentation completeness, and LAUNCH.md

L4c1 is the first of L4c's two parts (decision 44). It finishes the launch checklist's process and
documentation, and `docs/LAUNCH.md` gathers the whole checklist. L4c2 writes the 16 help articles
still owed. Decisions 36, 37 and 44 to 47 are in `docs/LAUNCH_PLAN.md`. No migration.

## The incident process and on-call

`docs/RUNBOOK.md` › "Incidents and on-call" covers:
- **Severities:**
  - S1, an outage or a data exposure, acknowledged within 15 minutes at any hour;
  - S2, degraded, in business hours;
  - S3, minor.
- **The rota:** one person and a backup (decision 45), with places to fill in before launch.
- **Paging:** the steps from acknowledging to the blameless review, status page updates every 30
  minutes for S1, and what to add for a data exposure (contain, preserve, find who's affected, tell
  the workspaces' owners).

**Paging (decision 46)**
- An operations alert's severity was already urgent or warning (`server/ops-rules.ts`).
- Now an **urgent** alert's opening also goes to `RELAY_PAGER_EMAIL`, a paging service's email
  integration that rings the on-call phone (`checkOperations`, `server/ops.ts`).
- It goes through the same alert email path and suppression list as on-call's email, one row per
  address (migration 0123's unique index already includes the address).
- A warning never pages. An alert's resolving never pages either, since a second email would open a
  second page.
- Locally, the stand-in pager is `pager@relay-staff.test`.

## The penetration test scope

`docs/PENTEST_SCOPE.md` covers:
- the staging setup and the accounts the testers get;
- what's in scope: sign-in, tenancy, the public surfaces, inputs and outputs, configuration, and
  every low finding from `docs/SECURITY_REVIEW.md`;
- what's out: denial of service, social engineering, the providers themselves, production;
- the rules of engagement, and what the report must contain.

## Documentation completeness (decision 37)

**Help articles.** `lib/help-coverage.ts` maps each area in the strip and each Settings page to a
help article, or to one of the 16 planned for L4c2 (`TO_WRITE`).
- 22 of 69 entries have an article today. The other 47 need the planned ones.
- What only operators use is in `OPERATOR_ONLY`, each pointing at the operator doc that explains it.

**Configuration.** `docs/CONFIGURATION.md` is new. It lists every name a Worker or host reads (84),
with its kind (secret, variable, binding or build-time), whether it's needed, and what it does.

**`tests/launch-docs.test.ts`** fails on:
- a Settings page or strip area with no entry, or an entry for one that's gone;
- an article key that doesn't exist, or a planned article that covers nothing or already exists;
- an operator doc that doesn't mention what it's said to explain;
- a name read and not in `docs/CONFIGURATION.md`, or listed there and read by nothing;
- a secret-like name not marked as a secret;
- a file named in `docs/LAUNCH.md` that doesn't exist.

## `docs/LAUNCH.md`

The build plan's checklist, item by item, says where each was built and documented and what's left.
Then come the steps before launch in order:
- deploying main (React's advisory);
- https on every subdomain;
- provisioning;
- secrets;
- the rota and paging;
- staff sign-in;
- the pen test;
- the articles;
- the cutover.

## Tests

- **`tests/launch-docs.test.ts`:** coverage, operator docs, configuration and the launch doc.
- **`tests/ops.test.ts`:**
  - an urgent alert pages once, on opening only;
  - a warning with a pager set never pages.
- **`tests/browser/operations.spec.ts`:**
  - happy path: email deliveries failing open an urgent alert that pages the stand-in pager once,
    and emails on-call;
  - failure path: the webhook warning reaches on-call and never the pager.

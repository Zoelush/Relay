# Launch

The launch checklist the build plan asks for (phase 17, part four; `docs/LAUNCH_PLAN.md`). Each item
says where it was built, where its documentation is, and what is still to do before launch. Built
items are tested. What's left is mostly hosted work: provisioning, secrets and people.

## The checklist

| Item | Built in | Documentation | State |
|---|---|---|---|
| Security review | L4a, L4b | `docs/SECURITY_REVIEW.md`, `docs/LAUNCH_STEP8.md`, `docs/LAUNCH_STEP9.md` | Done: one high and two medium found and fixed. The automated checks run on every change. |
| Penetration test items | L4c1 | `docs/PENTEST_SCOPE.md` | Scoped. **To do:** book a firm, run it against staging, fix what it finds. |
| An uptime page | L3a | `docs/LAUNCH_STEP6.md`, RUNBOOK › "The status page (L3a)" | Built. **To do:** deploy the status Worker on its host. |
| The incident process and on-call | L4c1 | RUNBOOK › "Incidents and on-call", `docs/LAUNCH_STEP10.md` | Written; urgent alerts page. **To do:** fill in the rota, set up the paging service and `RELAY_PAGER_EMAIL`, test a page. |
| Support for Relay's own support tool | L3b | `docs/LAUNCH_STEP7.md`, RUNBOOK › "Relay supporting Relay (L3b)" | Built. **To do:** make Relay's own workspace hosted and set `RELAY_HELP_WORKSPACE`. |
| Documentation completeness | L4c1, L4c2 | `lib/help-coverage.ts`, `docs/CONFIGURATION.md`, `docs/HELP_ARTICLES.md` | Checked by `tests/launch-docs.test.ts`. Done: L4c2a and L4c2b wrote the 16 owed, and every area and Settings page names a written article (`docs/LAUNCH_STEP11.md`, `STEP12.md`). |
| Onboarding a brand-new workspace | L1a, L1b | `docs/LAUNCH_STEP1.md`, `docs/LAUNCH_STEP2.md` | Built: `npm run workspace:create`, self-serve sign-up (off unless turned on), the first run and "Get set up". |
| Empty states for every screen | L2a, L2b, L2c | `docs/LAUNCH_STEP3.md` to `STEP5.md` | Done: swept in the browser suite, and a test fails on a screen missing from it. |

## Before launch

In order, where order matters. The people named in the rota sign off each.

**Now**
1. **Deploy main.** The live app runs React 19.2.6, which has a critical remote code execution
   advisory. L4a upgraded it to 19.2.9.
2. **Check https on every subdomain** of Relay's domain (wildcard certificate included) before the
   first deploy that sends `Strict-Transport-Security`. Browsers then refuse http for two years.

**Provisioning** (`docs/CONFIGURATION.md` lists every name)
3. **PostgreSQL** (Neon, eu-west-2) and Hyperdrive, with the runtime role (non-owner, `NOBYPASSRLS`)
   and the restore role: `npm run deploy -- <name> database` (`docs/HOSTING_STEP1.md`). Hyperdrive's
   caching must be off, which `npm run deploy -- <name> check` verifies. Measure Neon's branch restore (RUNBOOK ›
   "Backups and restores").
4. **Queues, KV and Durable Objects** as `npm run deploy -- <name> config` names them. Check the four rate
   limiting bindings (RUNBOOK › "The security review's fixes (L4b)").
5. **R2 buckets, the scanner and the preview Worker** for uploads, with **object versioning** on the
   clean bucket (left to launch by O3).
6. **Workers AI and Vectorize** for the AI index, and the analytical store's database.
7. **Email:**
   - Cloudflare Email Routing for the inbound domain;
   - Amazon SES with its configuration set, and the SNS subscription to `/v1/hooks/ses`;
   - DKIM for Relay's sending domain.
8. **Secrets** with `npm run deploy -- <name> keys` and `secrets`, never in config.
   Then run `npm run security:bundles` after the production build.

**People and process**
9. **The rota and paging service** (RUNBOOK › "Incidents and on-call"): set `RELAY_ONCALL_EMAIL` and
   `RELAY_PAGER_EMAIL`, set the escalation, and test a page.
10. **Staff sign-in** for support access and `/ops`: Relay's identity provider and
    `RELAY_SUPPORT_STAFF`.
11. **The penetration test** against staging (`docs/PENTEST_SCOPE.md`), with its fixes merged and
    retested.
12. **The help articles** (written in L4c2), published in Relay's own help center. They are seeded in the local demo only until hosting.

**Cutover** (`docs/CUTOVER.md`)
13. **Move from D1.** Turn on `RELAY_ENABLED`, `RELAY_AGENT_INBOX_V1` and
    `RELAY_STORAGE_AUTHORITY=postgres`, and retire the legacy D1 path.
14. **Watch the first week** on `/ops`: the error budget, delivery and webhook failures, and sign-up's
    cap if sign-up is on.

## Where things are

- **Putting it online, step by step:** `docs/HOSTING_PLAN.md`, `docs/HOSTING_STEP1.md`.
- **Plan and decisions:** `docs/LAUNCH_PLAN.md` (decisions 1 to 47).
- **Each step:** `docs/LAUNCH_STEP1.md` to `docs/LAUNCH_STEP10.md`.
- **Operating it hosted:** `docs/RUNBOOK.md`.
- **Configuration:** `docs/CONFIGURATION.md`.
- **Moving a customer from Intercom:** `docs/CUTOVER.md`.
- **The load Relay is built for, and its objectives:** `docs/SCALE.md`.
- **How data is protected:** `docs/TRUST.md`.
- **The API:** `docs/API.md`.

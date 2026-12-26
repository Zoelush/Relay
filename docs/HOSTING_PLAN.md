# Putting Relay online

Asked for on 26 December 2026, after phase 13. **Agreed the same day. H1 is done locally (`docs/HOSTING_STEP1.md`); nothing is bought or deployed.** It turns
`docs/LAUNCH.md`'s "Before launch" list into steps, and adds what a survey of the code and the
providers' documentation found.

**The aim:** Relay on its own Cloudflare and Neon accounts, first for Relay's own team and then for one
pilot customer. Self-serve sign-up, billing and the penetration test come after the pilot.

## Where things stand

- **The code builds for Cloudflare.** A dry run on 26 December packaged the core Worker (10.5 MB, 2.3 MB
  compressed, against a 64 MiB limit) and the status Worker. Neither has run on Cloudflare.
- **Nothing is provisioned:** no PostgreSQL, queues, file storage, email or domain (`docs/STATUS.md`).
- **What's live is the first version,** on ChatGPT Sites with D1. `docs/LAUNCH.md` says it runs a React
  version with a critical security flaw. Not checked again for this plan.

## What the survey found

**Must be fixed before anything is public**
1. **The platform's sign-in headers are trusted.** `app/chatgpt-auth.ts` believes
   `oai-authenticated-user-id`, which ChatGPT Sites sets itself. On another host nobody strips it, so a
   visitor could send it. A teammate's principal is `relay:<teammate id>`, and colleagues can see ids, so
   someone who knows one could act as that teammate with no password or two-factor. Found by reading the
   code; H1 starts with a test that proves it.
2. **Hyperdrive caches reads unless told not to.** Relay keeps workspaces apart with a setting on each
   transaction (`relay.workspace_id`), and Cloudflare's documentation doesn't say that such a setting is
   part of what a cached answer is matched on. Caching must be off, for that and because an inbox can't
   show minute-old answers. Nothing in the repository says so yet.
3. **Neon's own roles bypass row-level security.** Relay refuses such a role (`assertRuntimeRole`), so
   it needs one made with SQL. Only the tests contain that SQL.

**Would stop a first deployment working**

4. **The generated config is incomplete** (`scripts/worker-config.mjs`). It gives the core Worker no
   address, no AI or vector store, and only four of its settings.
5. **The app host has no config of its own.** The build writes ChatGPT Sites' shape: a D1 database and
   no address or settings.
6. **Addresses would collide.** Workspaces need the route `*.<domain>/*`. Cloudflare gives a route
   priority over a custom domain, so `api.` and `status.` would reach the app instead.
7. **The app calling the API at an address on the same domain** works only for a custom domain or a
   service binding, not a plain route.
8. **The reporting database has no migration command,** and the main one's stops at migration 0001
   unless told how far to go.

**Smaller**

9. **Restoring one workspace may not work on Neon.** The restore role must switch triggers off, and
   reports say Neon refuses that. Restoring the whole database is Neon's own feature. H2 tests both.
10. **The malware scanner was never written.** Relay calls one, but uploads stay off until it exists.

H1's rehearsal found seven more, all fixed: `docs/HOSTING_STEP1.md`.

## The steps

Each is one branch and one pull request, tested like every other.

| Step | What | Who |
|---|---|---|
| **H1** Ready to deploy (done) | Findings 1 to 8. Platform sign-in only where a host is told it's behind one. Configs for all the Workers, for staging and for production. One command that prepares a database (roles, permissions, both sets of migrations). One that checks a deployment before it's made: caching off, the right role, every needed name set, no secret printed. | Claude. No accounts needed. |
| **H2** Staging | Neon, Hyperdrive, queues, KV and Workers under a staging name. Relay's own workspace on it. The main journeys by hand and in the browser suite, live updates, a restore, and response times against `docs/SCALE.md`. | You create the accounts and enter keys. Claude deploys, after your yes. |
| **H3** Email and files | Email in (Cloudflare Email Routing) and out (Amazon SES). Uploads: private R2 buckets, and a ClamAV scanner in a Cloudflare Container. | You ask AWS for sending access. Claude builds the rest. |
| **H4** Production | The same, in production: Relay's own workspace, the status page, 7 days of backups, alerts that reach a phone. Then one pilot customer, invited, not self-serve. | Both. |
| **H5** Opening up | The penetration test and its fixes, Stripe, self-serve sign-up. | Later, planned on its own. |

H3 can overlap H2. The pilot needs H3's email, because invitations and password resets are emailed.

## What only you can do

1. **Choose a domain** and add it to Cloudflare. Workspaces are at `<name>.<domain>`, and the API at
   `api.<domain>`.
2. **Cloudflare:** an account on the Workers Paid plan.
3. **Neon:** an account on the Launch plan, London (`eu-west-2`).
4. **AWS:** an account, and a request to leave SES's sandbox (200 emails a day, to verified addresses
   only). Ask early: AWS gives no time for its answer.
5. **An Anthropic API key,** if Zoe is to answer. It isn't needed to go live.
6. **Enter every key and password yourself.** H1 makes a script that generates Relay's own keys and
   gives them to Cloudflare without showing them. Never paste one into chat.

## What it costs each month

From the providers' pages on 26 December 2026. The Neon figures are estimates from its rates.

| | Pilot | Notes |
|---|---|---|
| Cloudflare Workers Paid | from $5 | The allowances included should cover a pilot. |
| Neon, production | about $20 to $77 | $0.106 a unit-hour, always on because Relay checks for work every minute. The range is 0.25 to 1 unit. Storage is $0.35 per GB. |
| Neon, staging | up to about $20 | Less if it's off when nobody is testing. |
| Email, files, scanner | not yet estimated | By use. H3 measures the scanner, which is the one to watch. |
| Claude, for Zoe | by use | Set a limit in Anthropic's console. |

So about $25 to $100 a month before email, files and Claude. The domain, a paging service and the
penetration test are separate.

## Decisions (agreed 26 December 2026)

1. **Relay's own Cloudflare account,** leaving ChatGPT Sites.
2. **Start fresh.** Don't move the first version's data; keep a private copy, then take the old site down.
3. **Staging first, then production with an invited pilot.** Sign-up and billing stay off.
4. **Go live in the pilot with chat, help center and email.** WhatsApp, SMS, social and voice stay off until a
   customer needs one, since each needs its own provider account.

**Not decided here:** the domain, and who the pilot customer is.

## Going back

- **H1** changes no live system. The platform's sign-in stays available to a host that asks for it.
- **H2 and H3** touch staging only.
- **H4:** `RELAY_ENABLED=false` turns Relay off at once. A bad release is rolled back to the Worker's
  previous version. Migrations are additive, so the older code still runs.

## Sources

- [Hyperdrive query caching](https://developers.cloudflare.com/hyperdrive/concepts/query-caching/)
- [Workers routes](https://developers.cloudflare.com/workers/configuration/routing/routes/) and
  [custom domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and
  [pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- [Neon roles](https://neon.com/docs/manage/roles) and [plans](https://neon.com/docs/introduction/plans)
- [Neon and `session_replication_role`](https://community.neon.tech/t/unable-to-set-session-replication-role-replica/1102) (a community report)
- [Amazon SES sending limits](https://docs.aws.amazon.com/ses/latest/dg/manage-sending-quotas.html)

# Hosting, step H1: Ready to deploy

Branch `phase-17/h1-ready-to-deploy`. Plan: `docs/HOSTING_PLAN.md`, agreed on 26 December 2026. No migration, no account, nothing deployed.

**Everything Relay needs to run on its own hosting is written, and has been rehearsed on this computer:** the real Workers, in Cloudflare's own runtime, on a real PostgreSQL prepared the way Neon's will be. The rehearsal found seven faults that no other test could, because the local relay runs in Node with a database superuser.

## What the rehearsal found

Each would have stopped Relay, or harmed it, on the first day online. All are fixed.

| Fault | What would have happened | Fix |
|---|---|---|
| Requests to the API used `redirect: "error"`, which Cloudflare's runtime refuses. | Nobody could sign in or open the inbox. Sign-up's bot check, and files from Meta, Slack and Discord, would have failed too. | `answeredHere` (`server/no-redirect.ts`) |
| Sign-in, invitations and three other pages read the browser while being drawn on the server. | Each answered with a 500 error first. | `browserOnly` (`components/relay/browser-only.tsx`) |
| Cloudflare redirects `frame.html` to `frame`, which skipped the check on which websites may show the messenger. | The messenger opened blank. | `html_handling: "none"` in both configurations |
| `/agent`, where every sign-in ends, existed only locally. The consent page took only the platform's sign-in. | A 404 after signing in. Nobody could approve an app. | `app/agent/page.tsx`, `app/oauth/authorize/page.tsx` |
| Every finished job queued every waiting job again. | Open inboxes refreshed about six times a second after each message. **A failed job used up its five tries in about a second,** so a provider being down briefly would have lost emails and webhooks. | Only the sweep recovers jobs, after two silent minutes (`dispatchJobs`) |
| The runtime role couldn't use the invoice number sequence. | The minute's sweep stopped there every time, and with it overdue payments, delayed emails, retention and Discord. Nothing was logged. | Granted and checked by `npm run deploy`; a failing sweep is now logged |
| Without an AI key, Zoe's and copilot's jobs had nothing to run them. | They ended as failures. A customer waiting for Zoe would have had no answer and no person. | The AI is "unavailable", so Zoe hands over (`aiAgent` in `workers/relay.ts`) |

Two more from the plan's survey: the platform's sign-in headers (finding 1, below), and the inbox's list, which waited for a quiet moment and so would never have refreshed in a busy workspace. It now waits a second at most.

## Signing in off ChatGPT Sites

- **The platform's headers are read in one place,** `server/platform-signin.ts`, and only where `RELAY_PLATFORM_SIGNIN=chatgpt`. Without the platform in front, anyone could send them and be any teammate.
- **`vite.config.ts` sets it for the ChatGPT Sites build.** Neither new configuration can.
- Everywhere else, `/agent` and the consent page send people to `/signin`, and back to where they were going.

## The deploy command

`npm run deploy -- <staging|production> <step>`. Settings and keys live in `~/.relay-deploy/<name>/`, outside the repository:

- **`config.env`:** plain settings (`docs/CONFIGURATION.md`). A secret in it is refused.
- **`secrets.env`:** keys, readable only by you. A file others can read is refused. No key is ever printed.

| Step | What it does |
|---|---|
| `keys` | Makes Relay's own keys. Running it again changes nothing. |
| `database` | Both schemas, the reporting database, and the role the Workers use (made in SQL, because Neon's own roles bypass row-level security). Then proves that role is safe. Run it before every deploy. |
| `config` | Writes the four Workers' configurations to `.wrangler/deploy-<name>/`. |
| `secrets` | Gives each Worker the keys it needs, and no others. |
| `check` | Says what isn't ready, and changes nothing: caching on, a wrong role, migrations or keys missing. |
| `workspace …` | Makes a workspace (`npm run workspace:create`'s options). `--show-link` shows the owner's link while email isn't set up. |

`node scripts/worker-config.mjs` no longer reads the environment or `.dev.vars`. The queue, API and preview names are worked out from the deployment's name and domain, so staging and production can't share them.

## The rehearsal

```bash
npm run hosted:rehearsal
```

After `npm run build`. It takes about 15 seconds and nothing leaves the computer. It covers:

- **Working:** a workspace made, its owner's invitation accepted, a customer's message reaching the inbox live, the reply reaching the customer, signing out and in, every public page, the minute's sweep.
- **Refused:** a forged platform sign-in on four addresses, a wrong password, pages of the first version.
- **At the end:** no failed job, no error in either Worker or on any page.

Measured here: 1.9 seconds for a message to reach the inbox's list, and 0.3 to 0.8 seconds for the reply. These are this computer's figures, not Cloudflare's. H2 measures those against `docs/SCALE.md`.

`RELAY_REHEARSAL_OUT=<folder>` keeps the logs and, when it fails, pictures of the pages.

## Tests

- **`tests/hosting.test.ts`:** the headers, redirects, the binding, staging and production sharing nothing, the keys, the check.
- **`tests/postgres/deploy.test.ts`** (`npm run test:postgres`): the database step run as an owner like Neon's, workspaces kept apart through the new role, and what the check refuses.
- **`tests/jobs.test.ts`:** a job is sent once, waits out its pause, and is recovered only when its message is gone.

## What H2 does

In this order. Creating accounts and entering keys is yours. Deploying waits for your yes.

1. **Accounts:** Cloudflare (Workers Paid) with the staging domain added, and Neon in London. Staging needs a domain of its own: Cloudflare's free certificate covers one level of names, so `*.staging.example.com` isn't covered. Use a domain only for Relay, since every name on it goes to Relay, `www` included.
2. **`keys`,** then add `DATABASE_URL` to `secrets.env`: Neon's direct address, without `-pooler`.
3. **`database`.** It says whether Neon allows the restore role (plan, finding 9).
4. **Make in Cloudflare:** two Hyperdrive configurations with **`--caching-disabled`** (the address the last step wrote, and the same with `relay_analytics` as the database), a KV namespace, and the queues `relay-jobs-staging`, `relay-background-staging`, `relay-bulk-staging` and `relay-dead-staging`.
5. **`config.env`:** `RELAY_APP_DOMAIN`, `HYPERDRIVE_ID`, `ANALYTICS_HYPERDRIVE_ID`, `RELAY_WORKSPACE_KV_ID` and `RELAY_ONCALL_EMAIL`. `RELAY_ENABLED` stays unset for now.
6. **DNS:** `*` as a proxied record, which the routes need. Check https before sending anyone there.
7. **`npm run build`, `config`, then deploy switched off:** preview, core, app, status. The core comes before the app, which is bound to it.
8. **`secrets`, then `check`.**
9. **`RELAY_ENABLED=true`, `config`,** and deploy the core and the app again.
10. **`workspace … --show-link`,** then the same journey as the rehearsal, by hand.

## Not done

- **Nothing has run on Cloudflare or Neon.** Durable Objects sleeping, real queues and connection limits are H2's to prove.
- **Uploads** stay off until H3 (no scanner), and email until SES is set up.
- **The status and preview Workers** passed a dry run but aren't in the rehearsal.
- **The first version** still builds for ChatGPT Sites as before. H4 retires it.

# Configuration

Every name a Relay Worker or host reads, what it does, and how it's set (phase 17 L4c1, decision 37).
`tests/launch-docs.test.ts` holds this file to the code: a name read and not listed here fails, and so
does a name listed here that nothing reads.

**Kinds**
- **Secret:** set with `wrangler secret put NAME` (or the host's secret store), never in config, never
  committed, never printed.
- **Variable:** a plain value in the Worker's config.
- **Binding:** a Cloudflare resource the generated config attaches (`scripts/worker-config.mjs`).
- **Build:** read from a deployment's own settings (`~/.relay-deploy/<staging or production>/config.env`,
  `docs/HOSTING_STEP1.md`) while `npm run deploy` writes the config. It isn't read at runtime. The
  variables above go in the same file, and the secrets in `secrets.env` beside it.

Locally, `.dev.vars` holds what's needed, and `npm run dev:relay` sets the rest for the stand-ins.

## The core Worker (`relay-core`, `workers/relay.ts`)

### Storage, queues and Durable Objects

| Name | Kind | Needed | What it does |
|---|---|---|---|
| `HYPERDRIVE` | Binding | Yes | PostgreSQL through Hyperdrive, as the runtime role (never an owner, never bypassing row-level security). |
| `ANALYTICS_HYPERDRIVE` | Binding | No | The analytical store for reports. Without it, reports answer 503 and the inbox is unaffected. |
| `RELAY_HUB` | Binding | Yes | The realtime hub, one Durable Object per workspace. |
| `CONVERSATION_CLOCK` | Binding | Yes | Per-conversation timers (snoozes, SLA clocks). |
| `DISCORD_GATEWAY` | Binding | Yes | Discord's gateway connection, one per connected bot. |
| `ASSETS` | Binding | Yes | The built static files (messenger, agent app, portal). |
| `WORKSPACE_REGISTRY` | Binding | Yes | KV of known workspaces, which the sweeps walk. |
| `JOBS` | Binding | Yes | The interactive job queue, and every lane when the others aren't bound. |
| `JOBS_BACKGROUND` | Binding | No | The background lane's queue. |
| `JOBS_BULK` | Binding | No | The bulk lane's queue. |
| `JOBS_DLQ` | Binding | Yes | The dead-letter queue. |
| `DEAD_LETTER_QUEUE_NAME` | Variable | Yes | The dead-letter queue's name, as the Worker reports it. |
| `AI` | Binding | No | Workers AI: embeddings and reranking for the AI index and Zoe. |
| `KNOWLEDGE_VECTORS` | Binding | No | The Vectorize index (cosine, 1,024 dimensions). Without it and `AI`, the AI index stays off. |
| `RELAY_AUTH_LIMIT` | Binding | No | Shared rate limit for sign-in steps, 20 a minute per address (L4b). |
| `RELAY_SIGNUP_LIMIT` | Binding | No | Shared rate limit for sign-up, 30 a minute per address. |
| `RELAY_TOKEN_LIMIT` | Binding | No | Shared rate limit per API token, 600 a minute. |
| `RELAY_WORKSPACE_LIMIT` | Binding | No | Shared rate limit per workspace's API use, 1,500 a minute. |

### Attachments (`workers/storage.ts`)

| Name | Kind | Needed | What it does |
|---|---|---|---|
| `ATTACHMENTS_ENABLED` | Variable | Yes | `"true"` turns uploads on, and only when every name below is set too. |
| `ATTACHMENT_QUARANTINE` | Binding | For uploads | R2 bucket where uploads wait for the scan. |
| `ATTACHMENT_CLEAN` | Binding | For uploads | R2 bucket of scanned, clean files. |
| `SCANNER` | Binding | For uploads | The malware scanning service. |
| `SCAN_SERVICE_TOKEN` | Secret | For uploads | Authenticates Relay to the scanner. |
| `IMAGE_PREVIEW` | Binding | For uploads | The image preview Worker (`workers/preview.ts`). |
| `R2_ACCOUNT_ID` | Variable | For uploads | The R2 account, for signed upload addresses. |
| `R2_ACCESS_KEY_ID` | Secret | For uploads | R2 API key id, for signed upload addresses. |
| `R2_SECRET_ACCESS_KEY` | Secret | For uploads | R2 API key secret. |
| `R2_QUARANTINE_BUCKET` | Variable, Build | For uploads | The quarantine bucket's name (also binds `ATTACHMENT_QUARANTINE` at build). |
| `R2_CLEAN_BUCKET` | Variable, Build | For uploads | The clean bucket's name (also binds `ATTACHMENT_CLEAN` at build). |

### Keys and secrets

| Name | Kind | Needed | What it does |
|---|---|---|---|
| `SESSION_SECRET` | Secret | Yes | Signs messenger sessions and realtime tickets. At least 32 characters. |
| `IDENTITY_MASTER` | Secret | Yes | Protects each workspace's identity verification secret (the messenger's signed users). |
| `BRIDGE_SECRET` | Secret | Yes | Verifies the app host's signed proofs. The same value as the host's `RELAY_BRIDGE_SECRET`, at least 32 characters. |
| `RELAY_CONNECTOR_KEY` | Secret | Yes | Seals stored credentials: connectors, channels, two-factor keys, SSO and AI provider secrets, emailed links. At least 32 characters. Without it those features refuse. |
| `ANTHROPIC_API_KEY` | Secret | No | Relay's own Claude key for Zoe. Without it, only workspaces with their own AI provider get answers. |
| `RELAY_SAFE_BROWSING_KEY` | Secret | No | Google Safe Browsing for link checks. Without it, only the checks in code. |

### General

| Name | Kind | Needed | What it does |
|---|---|---|---|
| `PUBLIC_ORIGIN` | Variable | Yes | The API's public origin. |
| `RELAY_ENABLED` | Variable | Yes | `"true"` serves the Postgres path. The generated config writes `"false"` until cut over. |
| `RELAY_APP_DOMAIN` | Variable | For addresses | Relay's domain for workspace addresses (`<address>.<domain>`). |
| `RELAY_BACKUP_DAYS` | Variable | No | How long point-in-time backups keep a deleted person, for erasure certificates (7 unless set). |
| `RELAY_LIVE_CUSTOMER_CAP` | Variable | No | Overrides the live messenger customers per workspace (8,000). |

### Email

| Name | Kind | Needed | What it does |
|---|---|---|---|
| `RELAY_INBOUND_DOMAIN` | Variable | For email | The domain of brands' inbound addresses (Cloudflare Email Routing). |
| `RELAY_EMAIL_AUTHSERV` | Variable | No | Receivers whose Authentication-Results are believed (`mx.cloudflare.net` unless set). |
| `RELAY_SES_REGION` | Variable | For email out | Amazon SES's region. |
| `RELAY_SES_ACCESS_KEY_ID` | Secret | For email out | SES key id. |
| `RELAY_SES_SECRET_ACCESS_KEY` | Secret | For email out | SES key secret. |
| `RELAY_SES_CONFIGURATION_SET` | Variable | For email out | Publishes deliveries, bounces and complaints to the SNS topic. |
| `RELAY_SES_TOPIC_ARN` | Variable | For email out | The SNS topic whose subscription is `/v1/hooks/ses`. |
| `RELAY_SENDING_DOMAIN` | Variable | No | Relay's own sending domain (the inbound one unless set). |
| `RELAY_API_ORIGIN` | Variable | For email campaigns | This Worker's public address (`https://api.example.com`), for a campaign email's links, open image and unsubscribe address (phase 13 O4a). Without it, campaign emails fail rather than go without them. |

### Billing

| Name | Kind | Needed | What it does |
|---|---|---|---|
| `RELAY_STRIPE_SECRET_KEY` | Secret | For billing | Stripe. A live key is refused unless `RELAY_BILLING_LIVE` is `"true"`. |
| `RELAY_STRIPE_WEBHOOK_SECRET` | Secret | For billing | Verifies Stripe's webhooks. |
| `RELAY_BILLING_LIVE` | Variable | No | `"true"` allows a live Stripe key. |

### Staff, operations and status

| Name | Kind | Needed | What it does |
|---|---|---|---|
| `RELAY_SUPPORT_OIDC_ISSUER` | Variable | For staff | Relay's own identity provider, for support access and `/ops`. |
| `RELAY_SUPPORT_OIDC_CLIENT_ID` | Variable | For staff | Its client id. |
| `RELAY_SUPPORT_OIDC_CLIENT_SECRET` | Secret | For staff | Its client secret. |
| `RELAY_SUPPORT_STAFF` | Variable | For staff | Comma-separated staff emails allowed in. |
| `RELAY_ONCALL_EMAIL` | Variable | Yes, hosted | Where operations alerts are emailed (`docs/RUNBOOK.md` › "Incidents and on-call"). |
| `RELAY_PAGER_EMAIL` | Variable | Yes, hosted | A paging service's email integration: an urgent alert's opening also goes here and rings the on-call phone (L4c1, decision 46). |
| `RELAY_STATUS_ORIGIN` | Variable | For the status page | The status Worker's origin, pushed a snapshot each minute. |
| `RELAY_STATUS_SECRET` | Secret | For the status page | Signs what Relay tells the status Worker. The same value on both Workers. |

### Sign-up and Help

| Name | Kind | Needed | What it does |
|---|---|---|---|
| `RELAY_SIGNUP` | Variable | No | `"on"` opens self-serve sign-up, and only with Turnstile's keys. |
| `RELAY_TURNSTILE_SITE_KEY` | Variable | For sign-up | Turnstile's site key. |
| `RELAY_TURNSTILE_SECRET` | Secret | For sign-up | Turnstile's secret. |
| `RELAY_SIGNUP_DAILY_CAP` | Variable | No | Overrides sign-up's daily cap. |
| `RELAY_HELP_WORKSPACE` | Variable | For Help | Relay's own workspace, whose messenger Help opens. |
| `RELAY_HELP_BRAND` | Variable | No | Its brand (`default` unless set). |
| `RELAY_HELP_PARENTS` | Variable | No | Hosts besides workspace addresses that may frame it (exact origins, comma-separated). |

## The app host (`server/agent-bridge.ts`'s `AgentBridgeConfig`)

The agent app, sign-in and the bridge to the API.

| Name | Kind | Needed | What it does |
|---|---|---|---|
| `RELAY_API_ORIGIN` | Variable | Yes | The core Worker's origin, where the bridge sends signed requests. |
| `RELAY_BRIDGE_SECRET` | Secret | Yes | Signs the bridge's proofs (the core Worker's `BRIDGE_SECRET`). |
| `RELAY_WORKSPACE_ID` | Variable | Without a domain | The one workspace a host without `RELAY_APP_DOMAIN` serves. |
| `RELAY_APP_DOMAIN` | Variable | For addresses | The same domain as the core Worker's. |
| `RELAY_SIGNUP` | Variable | No | `"on"` serves sign-up on the bare domain. |
| `RELAY_AGENT_INBOX_V1` | Variable | No | `"true"` renders the Postgres inbox instead of the legacy one. |
| `RELAY_API` | Binding | Yes, hosted | The core Worker, called directly: Cloudflare doesn't let one Worker reach another at an address on the same domain. Without it, requests go to `RELAY_API_ORIGIN`. |
| `RELAY_PLATFORM_SIGNIN` | Variable | Only on ChatGPT Sites | `"chatgpt"` trusts that platform's sign-in headers. **Never set it anywhere else:** without the platform in front, anyone could send them and be any teammate. Relay's own hosting never sets it. |
| `RELAY_STORAGE_AUTHORITY` | Variable | No | `"postgres"` gives PostgreSQL write authority; legacy D1 writes stay on until then (`"d1"` unless set). |

## The status Worker (`relay-status`, `workers/status.ts`)

| Name | Kind | Needed | What it does |
|---|---|---|---|
| `STATUS` | Binding | Yes | Its Durable Object: the latest snapshot, incidents and 90 days of history. |
| `RELAY_STATUS_SECRET` | Secret | Yes | Checks what Relay sends. The same value as the core Worker's. |

## The image preview Worker (`workers/preview.ts`)

| Name | Kind | Needed | What it does |
|---|---|---|---|
| `IMAGES` | Binding | Yes | Cloudflare Images, to make previews of uploaded pictures. |

## Building the config (`npm run deploy -- <staging or production> config`)

| Name | Kind | Needed | What it does |
|---|---|---|---|
| `HYPERDRIVE_ID` | Build | Yes | The Hyperdrive configuration's id (32 hex characters). |
| `ANALYTICS_HYPERDRIVE_ID` | Build | No | The analytical store's Hyperdrive id. |
| `RELAY_ZONE` | Build | No | The domain in Cloudflare, when `RELAY_APP_DOMAIN` is a name inside it. |
| `RELAY_VECTORIZE_INDEX` | Build | For Zoe | The Vectorize index's name. Binds `KNOWLEDGE_VECTORS` and `AI` together. |
| `RELAY_WORKSPACE_KV_ID` | Build | Yes | The `WORKSPACE_REGISTRY` namespace. |
| `RELAY_SCANNER_SERVICE` | Build | For uploads | The scanner Worker's name, bound as `SCANNER`. |
| `RELAY_STATUS_HOST` | Build | For the status page | The status page's host. The status Worker's config is written only with it. |

## On the operator's computer (`npm run deploy`)

Never given to a Worker. The secrets are in `secrets.env`.

| Name | Kind | Needed | What it does |
|---|---|---|---|
| `RELAY_DEPLOY_DIR` | Variable | No | Where deployments' settings and keys are kept, instead of `~/.relay-deploy`. Set in the shell. |
| `DATABASE_URL` | Secret | Yes | The database owner's direct address (not the pooled one), to prepare the database. |
| `RELAY_OPERATOR_DATABASE_URL` | Secret | Yes | The runtime role's address, written by the database step. Hyperdrive is made with it, and `npm run workspace:create` uses it. |

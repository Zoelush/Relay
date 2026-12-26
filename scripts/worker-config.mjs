/**
 * The Workers' configurations for Relay's own hosting (docs/HOSTING_STEP1.md): the core Worker, the
 * app host, the status page and the preview Worker, for staging or for production.
 *
 *   node scripts/worker-config.mjs staging|production
 *
 * It reads `config.env` in that deployment's own folder (`deployFolder`, outside the repository) and
 * writes `.wrangler/deploy-<name>/*.json`, which Git ignores. It makes and deploys nothing.
 * Secrets never belong in a configuration: naming one there is refused, without printing it.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";

export const DEPLOYMENTS = ["staging", "production"];
/** Where a deployment's settings and secrets are kept on the operator's computer: never in a checkout. */
export const deployFolder = (name, base = process.env.RELAY_DEPLOY_DIR || join(homedir(), ".relay-deploy")) => {
  if (!DEPLOYMENTS.includes(name)) throw new Error("Say which deployment: staging or production.");
  return join(base, name);
};
export async function deploySettings(name) {
  const file = join(deployFolder(name), "config.env");
  try {
    return parseEnv(await readFile(file, "utf8"));
  } catch {
    throw new Error(`No settings at ${file}. Start from docs/HOSTING_STEP1.md's list.`);
  }
}

const NEEDED = ["RELAY_APP_DOMAIN", "HYPERDRIVE_ID", "RELAY_WORKSPACE_KV_ID", "RELAY_ONCALL_EMAIL"];
/** Plain settings the core Worker is given as they are, when set (docs/CONFIGURATION.md). */
export const CORE_VARIABLES = [
  "RELAY_BACKUP_DAYS", "RELAY_LIVE_CUSTOMER_CAP",
  "RELAY_INBOUND_DOMAIN", "RELAY_EMAIL_AUTHSERV", "RELAY_SES_REGION", "RELAY_SES_CONFIGURATION_SET", "RELAY_SES_TOPIC_ARN", "RELAY_SENDING_DOMAIN",
  "RELAY_BILLING_LIVE",
  "RELAY_SUPPORT_OIDC_ISSUER", "RELAY_SUPPORT_OIDC_CLIENT_ID", "RELAY_SUPPORT_STAFF", "RELAY_ONCALL_EMAIL", "RELAY_PAGER_EMAIL",
  "RELAY_SIGNUP", "RELAY_TURNSTILE_SITE_KEY", "RELAY_SIGNUP_DAILY_CAP",
  "RELAY_HELP_WORKSPACE", "RELAY_HELP_BRAND", "RELAY_HELP_PARENTS",
  "R2_ACCOUNT_ID", "R2_QUARANTINE_BUCKET", "R2_CLEAN_BUCKET",
];
/** Every secret, and which Worker holds it: `wrangler secret`, never here. The app host's bridge secret is the core's. */
export const SECRETS = {
  core: {
    needed: ["SESSION_SECRET", "IDENTITY_MASTER", "BRIDGE_SECRET", "RELAY_CONNECTOR_KEY"],
    optional: [
      "ANTHROPIC_API_KEY", "RELAY_SAFE_BROWSING_KEY", "RELAY_SES_ACCESS_KEY_ID", "RELAY_SES_SECRET_ACCESS_KEY",
      "RELAY_STRIPE_SECRET_KEY", "RELAY_STRIPE_WEBHOOK_SECRET", "RELAY_SUPPORT_OIDC_CLIENT_SECRET", "RELAY_STATUS_SECRET",
      "RELAY_TURNSTILE_SECRET", "SCAN_SERVICE_TOKEN", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY",
    ],
  },
  app: { needed: ["RELAY_BRIDGE_SECRET"], optional: [] },
  status: { needed: ["RELAY_STATUS_SECRET"], optional: [] },
};
const HOST = /^(?=.{4,200}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const UPLOADS = ["R2_ACCOUNT_ID", "R2_QUARANTINE_BUCKET", "R2_CLEAN_BUCKET", "RELAY_SCANNER_SERVICE"];

/** The configurations, from a deployment's settings: `{ core, app, preview, status? }`. Throws in plain words, never with a value. */
export function workerConfigs(name, env, root = process.cwd()) {
  if (!DEPLOYMENTS.includes(name)) throw new Error("Say which deployment: staging or production.");
  const secret = [...SECRETS.core.needed, ...SECRETS.core.optional, "RELAY_BRIDGE_SECRET", "DATABASE_URL"].filter((x) => env[x]);
  if (secret.length) throw new Error(`These are secrets and never go in the settings: ${secret.join(", ")}. Move them to the deployment's secrets, and change any that were shared.`);
  const missing = NEEDED.filter((x) => !env[x]);
  if (missing.length) throw new Error(`Missing settings: ${missing.join(", ")}.`);
  const id = (x) => {
    if (!/^[a-f0-9]{32}$/i.test(env[x])) throw new Error(`${x} should be 32 letters and digits (0-9, a-f).`);
    return env[x];
  };
  const host = (x) => {
    if (!HOST.test(env[x])) throw new Error(`${x} should be a plain lower-case name, like example.com.`);
    return env[x];
  };
  const domain = host("RELAY_APP_DOMAIN");
  const zone = env.RELAY_ZONE ? host("RELAY_ZONE") : domain;
  if (domain !== zone && !domain.endsWith("." + zone)) throw new Error("RELAY_APP_DOMAIN should be in RELAY_ZONE.");
  const worker = (x) => (name === "production" ? x : `${x}-${name}`);
  const enabled = env.RELAY_ENABLED === "true";
  const api = `api.${domain}`;
  // Workspaces are at `*.<domain>`, a route, which comes before any custom domain on the same name. So
  // the API and the status page are routes too: the most specific one wins.
  const route = (pattern) => ({ pattern, zone_name: zone });
  const base = { compatibility_date: "2026-05-15", workers_dev: false, preview_urls: false };
  const queue = (kind) => `relay-${kind}${name === "production" ? "" : "-" + name}`;
  const jobs = queue("jobs"), background = queue("background"), bulk = queue("bulk"), dead = queue("dead");
  const uploads = UPLOADS.every((x) => env[x]);
  const missingUploads = UPLOADS.filter((x) => !env[x]);
  if (!uploads && missingUploads.length < UPLOADS.length) throw new Error(`Uploads need all of ${UPLOADS.join(", ")}. Missing: ${missingUploads.join(", ")}.`);
  // Counters are shared by every Worker in the account using the same number, so staging has its own.
  const limits = name === "production" ? 4100 : 4200;

  const core = {
    name: worker("relay-core"),
    main: resolve(root, "workers/relay.ts"),
    ...base,
    compatibility_flags: ["nodejs_compat"],
    routes: [route(`${api}/*`)],
    // "none": by default `/messenger/frame.html` is redirected to `/messenger/frame`, past `messengerAsset`'s checks.
    assets: { directory: resolve(root, "public"), binding: "ASSETS", run_worker_first: true, html_handling: "none" },
    hyperdrive: [
      { binding: "HYPERDRIVE", id: id("HYPERDRIVE_ID") },
      // Phase 14 R1: the analytical store, a separate database (reports answer 503 without it).
      ...(env.ANALYTICS_HYPERDRIVE_ID ? [{ binding: "ANALYTICS_HYPERDRIVE", id: id("ANALYTICS_HYPERDRIVE_ID") }] : []),
    ],
    durable_objects: {
      bindings: [
        { name: "RELAY_HUB", class_name: "RelayHub" },
        { name: "CONVERSATION_CLOCK", class_name: "ConversationClock" },
        // Phase 12 E8: Discord's gateway connection, one per connected bot.
        { name: "DISCORD_GATEWAY", class_name: "DiscordGateway" },
      ],
    },
    migrations: [
      { tag: "relay-v1", new_sqlite_classes: ["RelayHub", "ConversationClock"] },
      { tag: "relay-v2", new_sqlite_classes: ["DiscordGateway"] },
    ],
    kv_namespaces: [{ binding: "WORKSPACE_REGISTRY", id: id("RELAY_WORKSPACE_KV_ID") }],
    // Phase 07 C2a: Workers AI and the vector store, both or neither (Zoe and the AI index need them).
    ...(env.RELAY_VECTORIZE_INDEX ? { ai: { binding: "AI" }, vectorize: [{ binding: "KNOWLEDGE_VECTORS", index_name: env.RELAY_VECTORIZE_INDEX }] } : {}),
    // Phase 17 L4b (decision 43): rate limits every isolate in a location shares, beside each
    // isolate's own buckets (server/rate-limit.ts). The same limits per minute as those buckets.
    ratelimits: [
      { name: "RELAY_AUTH_LIMIT", namespace_id: String(limits + 1), simple: { limit: 20, period: 60 } },
      { name: "RELAY_SIGNUP_LIMIT", namespace_id: String(limits + 2), simple: { limit: 30, period: 60 } },
      { name: "RELAY_TOKEN_LIMIT", namespace_id: String(limits + 3), simple: { limit: 600, period: 60 } },
      { name: "RELAY_WORKSPACE_LIMIT", namespace_id: String(limits + 4), simple: { limit: 1500, period: 60 } },
    ],
    queues: {
      producers: [
        { binding: "JOBS", queue: jobs },
        // Phase 17 S2 (decision 8): background and bulk jobs in queues of their own.
        { binding: "JOBS_BACKGROUND", queue: background },
        { binding: "JOBS_BULK", queue: bulk },
        { binding: "JOBS_DLQ", queue: dead },
      ],
      consumers: [
        // 0: sent on at once. Someone is waiting on this work, and an inbox's list on the background kind.
        { queue: jobs, max_batch_size: 10, max_batch_timeout: 0, max_retries: 5, dead_letter_queue: dead },
        { queue: dead, max_batch_size: 10, max_batch_timeout: 1, max_retries: 5 },
        // Background work runs alongside, at most 10 batches at once; bulk work at most 3, so it never
        // takes the consumers interactive work needs (the interactive queue scales freely).
        { queue: background, max_batch_size: 10, max_batch_timeout: 0, max_retries: 5, max_concurrency: 10, dead_letter_queue: dead },
        { queue: bulk, max_batch_size: 1, max_batch_timeout: 1, max_retries: 5, max_concurrency: 3, dead_letter_queue: dead },
      ],
    },
    triggers: { crons: ["* * * * *"] },
    vars: {
      RELAY_ENABLED: String(enabled),
      ATTACHMENTS_ENABLED: String(uploads),
      PUBLIC_ORIGIN: `https://${api}`,
      RELAY_API_ORIGIN: `https://${api}`,
      RELAY_APP_DOMAIN: domain,
      DEAD_LETTER_QUEUE_NAME: dead,
      ...Object.fromEntries(CORE_VARIABLES.filter((x) => env[x]).map((x) => [x, env[x]])),
      ...(env.RELAY_STATUS_HOST ? { RELAY_STATUS_ORIGIN: `https://${host("RELAY_STATUS_HOST")}` } : {}),
    },
    observability: { enabled: true },
    ...(uploads
      ? {
          r2_buckets: [
            { binding: "ATTACHMENT_QUARANTINE", bucket_name: env.R2_QUARANTINE_BUCKET },
            { binding: "ATTACHMENT_CLEAN", bucket_name: env.R2_CLEAN_BUCKET },
          ],
          services: [
            { binding: "SCANNER", service: env.RELAY_SCANNER_SERVICE },
            { binding: "IMAGE_PREVIEW", service: worker("relay-preview") },
          ],
        }
      : {}),
  };
  // The agent app and sign-in, from `npm run build`: every workspace's address. The bare domain only
  // while sign-up is on, so it's free for a website until then. No D1, and no platform sign-in.
  const app = {
    name: worker("relay-app"),
    main: resolve(root, "dist/server/index.js"),
    ...base,
    compatibility_flags: ["nodejs_compat"],
    no_bundle: true,
    rules: [{ type: "ESModule", globs: ["**/*.js", "**/*.mjs"] }],
    routes: [route(`*.${domain}/*`), ...(env.RELAY_SIGNUP === "on" ? [route(`${domain}/*`)] : [])],
    assets: { directory: resolve(root, "dist/client"), html_handling: "none" },
    services: [{ binding: "RELAY_API", service: core.name }],
    vars: {
      RELAY_API_ORIGIN: `https://${api}`,
      RELAY_APP_DOMAIN: domain,
      RELAY_AGENT_INBOX_V1: String(enabled),
      RELAY_STORAGE_AUTHORITY: "postgres",
      ...(env.RELAY_SIGNUP ? { RELAY_SIGNUP: env.RELAY_SIGNUP } : {}),
    },
    observability: { enabled: true },
  };
  // Uploaded pictures' previews (workers/preview.ts): reached only by the core Worker's binding.
  const preview = { name: worker("relay-preview"), main: resolve(root, "workers/preview.ts"), ...base, images: { binding: "IMAGES" } };
  // Phase 17 L3a (decision 3): the status page, a Worker of its own with nothing of Relay's bound to it.
  // Best on another domain, so it doesn't go down with Relay's; within Relay's it's a route, as above.
  const statusHost = env.RELAY_STATUS_HOST;
  const status = statusHost && {
    name: worker("relay-status"),
    main: resolve(root, "workers/status.ts"),
    ...base,
    routes: [statusHost.endsWith("." + domain) ? route(`${statusHost}/*`) : { pattern: statusHost, custom_domain: true }],
    durable_objects: { bindings: [{ name: "STATUS", class_name: "StatusObject" }] },
    migrations: [{ tag: "status-v1", new_sqlite_classes: ["StatusObject"] }],
  };
  return { core, app, preview, ...(status ? { status } : {}) };
}

export const configFile = (name, worker) => join(".wrangler", `deploy-${name}`, `${worker}.json`);
export async function writeConfigs(name, env) {
  const configs = workerConfigs(name, env);
  await mkdir(join(".wrangler", `deploy-${name}`), { recursive: true });
  for (const [worker, config] of Object.entries(configs)) await writeFile(configFile(name, worker), JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  return configs;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const name = process.argv[2];
    const configs = await writeConfigs(name, await deploySettings(name));
    console.log(`Wrote ${Object.keys(configs).join(", ")} to .wrangler/deploy-${name}. Relay is switched ${configs.core.vars.RELAY_ENABLED === "true" ? "ON" : "off"} in it. Nothing was made or deployed.`);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}

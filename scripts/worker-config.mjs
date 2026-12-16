import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
try {
  process.loadEnvFile(".dev.vars");
} catch {}
const required = [
  "HYPERDRIVE_ID",
  "RELAY_PUBLIC_ORIGIN",
  "RELAY_QUEUE_NAME",
  "RELAY_DLQ_NAME",
  "RELAY_WORKSPACE_KV_ID",
];
const missing = required.filter((name) => !process.env[name]);
if (missing.length)
  throw new Error(
    "Missing local configuration names: " +
      missing.join(", ") +
      ". Values are never printed.",
  );
if (!/^[a-f0-9]{32}$/i.test(process.env.HYPERDRIVE_ID))
  throw new Error("HYPERDRIVE_ID format is invalid.");
const config = {
  name: "relay-core",
  main: resolve("workers/relay.ts"),
  compatibility_date: "2026-05-15",
  compatibility_flags: ["nodejs_compat"],
  workers_dev: false,
  assets: {
    directory: resolve("public"),
    binding: "ASSETS",
    run_worker_first: true,
  },
  hyperdrive: [
    { binding: "HYPERDRIVE", id: process.env.HYPERDRIVE_ID },
    // Phase 14 R1: the analytical store, a separate database (optional until it's provisioned).
    ...(/^[a-f0-9]{32}$/i.test(process.env.ANALYTICS_HYPERDRIVE_ID ?? "") ? [{ binding: "ANALYTICS_HYPERDRIVE", id: process.env.ANALYTICS_HYPERDRIVE_ID }] : []),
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
  kv_namespaces: [
    { binding: "WORKSPACE_REGISTRY", id: process.env.RELAY_WORKSPACE_KV_ID },
  ],
  // Phase 17 L4b (decision 43): rate limits every isolate in a location shares, beside each
  // isolate's own buckets (server/rate-limit.ts). The same limits per minute as those buckets.
  ratelimits: [
    { name: "RELAY_AUTH_LIMIT", namespace_id: "4101", simple: { limit: 20, period: 60 } },
    { name: "RELAY_SIGNUP_LIMIT", namespace_id: "4102", simple: { limit: 30, period: 60 } },
    { name: "RELAY_TOKEN_LIMIT", namespace_id: "4103", simple: { limit: 600, period: 60 } },
    { name: "RELAY_WORKSPACE_LIMIT", namespace_id: "4104", simple: { limit: 1500, period: 60 } },
  ],
  queues: {
    producers: [
      { binding: "JOBS", queue: process.env.RELAY_QUEUE_NAME },
      { binding: "JOBS_DLQ", queue: process.env.RELAY_DLQ_NAME },
      // Phase 17 S2 (decision 8): background and bulk jobs in queues of their own, when named.
      ...(process.env.RELAY_BACKGROUND_QUEUE_NAME ? [{ binding: "JOBS_BACKGROUND", queue: process.env.RELAY_BACKGROUND_QUEUE_NAME }] : []),
      ...(process.env.RELAY_BULK_QUEUE_NAME ? [{ binding: "JOBS_BULK", queue: process.env.RELAY_BULK_QUEUE_NAME }] : []),
    ],
    consumers: [
      {
        queue: process.env.RELAY_QUEUE_NAME,
        max_batch_size: 10,
        max_batch_timeout: 1,
        max_retries: 5,
        dead_letter_queue: process.env.RELAY_DLQ_NAME,
      },
      {
        queue: process.env.RELAY_DLQ_NAME,
        max_batch_size: 10,
        max_batch_timeout: 1,
        max_retries: 5,
      },
      // Background work runs alongside, at most 10 batches at once; bulk work at most 3, so it never
      // takes the consumers interactive work needs (the interactive queue scales freely).
      ...(process.env.RELAY_BACKGROUND_QUEUE_NAME
        ? [{ queue: process.env.RELAY_BACKGROUND_QUEUE_NAME, max_batch_size: 10, max_batch_timeout: 1, max_retries: 5, max_concurrency: 10, dead_letter_queue: process.env.RELAY_DLQ_NAME }]
        : []),
      ...(process.env.RELAY_BULK_QUEUE_NAME
        ? [{ queue: process.env.RELAY_BULK_QUEUE_NAME, max_batch_size: 1, max_batch_timeout: 1, max_retries: 5, max_concurrency: 3, dead_letter_queue: process.env.RELAY_DLQ_NAME }]
        : []),
    ],
  },
  triggers: { crons: ["* * * * *"] },
  vars: {
    RELAY_ENABLED: "false",
    ATTACHMENTS_ENABLED: "false",
    PUBLIC_ORIGIN: process.env.RELAY_PUBLIC_ORIGIN,
    DEAD_LETTER_QUEUE_NAME: process.env.RELAY_DLQ_NAME,
  },
  observability: { enabled: true },
};
if (process.env.R2_QUARANTINE_BUCKET && process.env.R2_CLEAN_BUCKET) {
  config.r2_buckets = [
    {
      binding: "ATTACHMENT_QUARANTINE",
      bucket_name: process.env.R2_QUARANTINE_BUCKET,
    },
    { binding: "ATTACHMENT_CLEAN", bucket_name: process.env.R2_CLEAN_BUCKET },
  ];
}
if (process.env.RELAY_SCANNER_SERVICE) {
  config.services = [
    { binding: "SCANNER", service: process.env.RELAY_SCANNER_SERVICE },
  ];
}
if (process.env.RELAY_PREVIEW_SERVICE) {
  (config.services ??= []).push({
    binding: "IMAGE_PREVIEW",
    service: process.env.RELAY_PREVIEW_SERVICE,
  });
}
await mkdir(".wrangler", { recursive: true });
await writeFile(
  ".wrangler/relay-private.json",
  JSON.stringify(config, null, 2) + "\n",
  { mode: 0o600 },
);
// Phase 17 L3a (decision 3): the status page, a Worker of its own on its own host, with nothing of
// Relay's bound to it. Written only when its host is named; its secret is `wrangler secret put
// RELAY_STATUS_SECRET` on both Workers, never here.
if (process.env.RELAY_STATUS_HOST) {
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(process.env.RELAY_STATUS_HOST)) throw new Error("RELAY_STATUS_HOST format is invalid.");
  const status = {
    name: "relay-status",
    main: resolve("workers/status.ts"),
    compatibility_date: "2026-05-15",
    workers_dev: false,
    routes: [{ pattern: process.env.RELAY_STATUS_HOST, custom_domain: true }],
    durable_objects: { bindings: [{ name: "STATUS", class_name: "StatusObject" }] },
    migrations: [{ tag: "status-v1", new_sqlite_classes: ["StatusObject"] }],
  };
  await writeFile(".wrangler/status-private.json", JSON.stringify(status, null, 2) + "\n", { mode: 0o600 });
}
console.log(
  "Wrote ignored private Worker configuration. Both feature flags remain off. No resources were provisioned or deployed.",
);

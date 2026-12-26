import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { getIdentity, seedFoundation } from "../server/people";
import { command } from "../server/conversations";
import { runJob, type Job } from "../server/jobs";
import { runAiReply, type AiEnvironment } from "../server/ai-agent";
import { runCopilotSummary, runCopilotTriage } from "../server/copilot";
import { failingModels } from "../server/ai-adapters";
import { failingCopilotModel } from "../server/copilot-model";
import { workersAiReranker } from "../server/ai-model";
import { unavailableIndex, workersAiEmbedder } from "../server/knowledge-index";
import { behindPlatform, platformUser } from "../server/platform-signin";
import { apiFetch, apiReference } from "../server/agent-bridge";
import { answeredHere } from "../server/no-redirect";
import { workerConfigs } from "../scripts/worker-config.mjs";
import { addSecrets, checkDeployment, GENERATED, generateKeys, hyperdriveProblem, readSecrets, secretsFor, secretsNeeded, type Run } from "../scripts/deploy";

/** Hosting H1 (docs/HOSTING_STEP1.md): what has to hold once Relay is on its own hosting. */
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? sources(join(dir, x.name)) : /\.(ts|tsx|mjs)$/.test(x.name) ? [join(dir, x.name)] : []));
const deployed = ["server", "workers", "app", "lib"].flatMap(sources);
const id = "a".repeat(32);
const settings = { RELAY_APP_DOMAIN: "relay.example", HYPERDRIVE_ID: id, RELAY_WORKSPACE_KV_ID: id, RELAY_ONCALL_EMAIL: "ops@relay.example" };

test("the platform's sign-in headers count only behind that platform, and are read in one place", () => {
  const headers = new Headers({ "oai-authenticated-user-id": "relay:someone", "oai-authenticated-user-email": "ada@example.com" });
  for (const config of [{}, { RELAY_PLATFORM_SIGNIN: undefined }, { RELAY_PLATFORM_SIGNIN: "" }, { RELAY_PLATFORM_SIGNIN: "true" }]) {
    assert.equal(behindPlatform(config), false);
    assert.equal(platformUser(headers, config), null, "anyone can send these headers");
  }
  assert.equal(platformUser(headers, { RELAY_PLATFORM_SIGNIN: "chatgpt" })?.email, "ada@example.com");
  assert.equal(platformUser(new Headers(), { RELAY_PLATFORM_SIGNIN: "chatgpt" }), null);
  assert.deepEqual(deployed.filter((f) => /oai-authenticated-user/i.test(readFileSync(f, "utf8"))), ["server/platform-signin.ts"]);
  // Neither deployment can turn it on.
  for (const name of ["staging", "production"]) assert.ok(!JSON.stringify(workerConfigs(name, { ...settings, RELAY_PLATFORM_SIGNIN: "chatgpt" })).includes("RELAY_PLATFORM_SIGNIN"));
});

test("a request that must be answered where it's sent refuses a redirect, in a way Cloudflare's runtime accepts", () => {
  for (const status of [301, 302, 303, 307, 308]) assert.throws(() => answeredHere(new Response(null, { status, headers: { location: "https://elsewhere.example" } })), /redirected/);
  for (const status of [200, 304, 401, 503]) assert.equal(answeredHere(new Response(null, { status })).status, status);
  // workerd throws on `redirect: "error"`, whatever the answer.
  assert.deepEqual(deployed.filter((f) => f !== "server/no-redirect.ts" && /redirect:\s*["']error["']/.test(readFileSync(f, "utf8"))), []);
  // …and "manual" is only safe with the check, or its own handling of a redirect.
  for (const f of ["server/agent-bridge.ts", "server/community.ts", "server/community-api.ts", "server/meta-api.ts", "server/signup.ts"]) {
    const s = readFileSync(f, "utf8");
    assert.equal(s.match(/answeredHere\(/g)?.length, s.match(/redirect: "manual"/g)?.length, f);
  }
});

test("the app host reaches the API through its binding when it has one", async () => {
  const asked: string[] = [];
  const binding = { fetch: async (r: Request) => (asked.push(r.url), new Response("bound")) };
  assert.equal(await (await apiFetch({ RELAY_API: binding } as never)(new Request("https://api.relay.example/v1/agent/inbox"))).text(), "bound");
  assert.deepEqual(asked, ["https://api.relay.example/v1/agent/inbox"]);
  assert.equal(apiReference({ RELAY_API_ORIGIN: "https://api.relay.example" }).headers.get("location"), "https://api.relay.example/developers");
  assert.equal(apiReference({}).status, 404);
});

test("staging and production share nothing, and a configuration never holds a secret", () => {
  const [staging, production] = ["staging", "production"].map((x) => workerConfigs(x, { ...settings, RELAY_STATUS_HOST: "status.relay.example" }) as Record<string, any>);
  const names = (c: Record<string, any>) => [...Object.values(c).map((w: any) => w.name), ...c.core.queues.producers.map((q: any) => q.queue), ...c.core.ratelimits.map((r: any) => r.namespace_id)];
  assert.deepEqual(names(staging).filter((x) => names(production).includes(x)), []);
  for (const c of [staging, production]) {
    assert.equal(c.app.services[0].service, c.core.name, "the app's API is this deployment's");
    // Cloudflare's default would send `/messenger/frame.html` to `/messenger/frame`, past `messengerAsset`.
    assert.deepEqual([c.core.assets.html_handling, c.app.assets.html_handling, c.core.assets.run_worker_first], ["none", "none", true]);
    assert.equal(c.core.queues.consumers.length, c.core.queues.producers.length, "every queue is read");
  }
  for (const name of ["SESSION_SECRET", "DATABASE_URL", "ANTHROPIC_API_KEY"]) assert.throws(() => workerConfigs("staging", { ...settings, [name]: "x" }), new RegExp(name));
  assert.throws(() => workerConfigs("staging", { ...settings, HYPERDRIVE_ID: "" }), /HYPERDRIVE_ID/);
  assert.throws(() => workerConfigs("test", settings));
});

test("Relay's own keys are made once, kept private, and given only to the Worker that needs them", async () => {
  const before = process.env.RELAY_DEPLOY_DIR;
  process.env.RELAY_DEPLOY_DIR = mkdtempSync(join(tmpdir(), "relay-keys-"));
  try {
    assert.deepEqual(await generateKeys("staging"), GENERATED);
    const file = join(process.env.RELAY_DEPLOY_DIR, "staging", "secrets.env");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const first = await readSecrets("staging");
    assert.equal(new Set(GENERATED.map((x) => first[x])).size, GENERATED.length);
    assert.ok(GENERATED.every((x) => /^[0-9a-f]{64}$/.test(first[x]!)));
    // What the person adds stays, and nothing made is made again: a new key would lock stored credentials.
    await addSecrets("staging", { DATABASE_URL: "postgres://owner:p@db.example/relay" });
    assert.deepEqual(await generateKeys("staging"), []);
    const after = await readSecrets("staging");
    assert.ok(GENERATED.every((x) => after[x] === first[x]) && after.DATABASE_URL === "postgres://owner:p@db.example/relay");
    assert.notEqual((await generateKeys("production"), await readSecrets("production")).SESSION_SECRET, first.SESSION_SECRET);

    const all = await readSecrets("staging");
    assert.deepEqual(secretsFor("app", all), { RELAY_BRIDGE_SECRET: first.BRIDGE_SECRET });
    assert.deepEqual(Object.keys(secretsFor("status", all)), ["RELAY_STATUS_SECRET"]);
    assert.ok(!Object.keys(secretsFor("core", all)).some((x) => /DATABASE/.test(x)), "the database is reached through Hyperdrive only");
    assert.ok(secretsNeeded({ RELAY_SES_REGION: "eu-west-2" }).includes("RELAY_SES_SECRET_ACCESS_KEY"));

    chmodSync(file, 0o644);
    await assert.rejects(readSecrets("staging"), /chmod 600/);
  } finally {
    if (before === undefined) delete process.env.RELAY_DEPLOY_DIR;
    else process.env.RELAY_DEPLOY_DIR = before;
  }
});

test("the check refuses a cached or wrongly connected database, and says what's missing without its value", async () => {
  const ok = { caching: { disabled: true }, origin: { user: "relay_runtime" } };
  assert.equal(hyperdriveProblem("banner\n" + JSON.stringify(ok), "HYPERDRIVE"), null);
  assert.match(hyperdriveProblem(JSON.stringify({ ...ok, caching: { disabled: false } }), "HYPERDRIVE")!, /could show one workspace another's/);
  assert.match(hyperdriveProblem(JSON.stringify({ ...ok, caching: undefined }), "HYPERDRIVE")!, /caches answers/, "Cloudflare's default is on");
  assert.match(hyperdriveProblem(JSON.stringify({ ...ok, origin: { user: "neondb_owner" } }), "HYPERDRIVE")!, /neondb_owner, not relay_runtime/);
  assert.match(hyperdriveProblem("Not signed in", "HYPERDRIVE")!, /signed in/);

  const before = process.env.RELAY_DEPLOY_DIR;
  process.env.RELAY_DEPLOY_DIR = mkdtempSync(join(tmpdir(), "relay-check-"));
  try {
    await generateKeys("staging");
    const secrets = await readSecrets("staging");
    await addSecrets("staging", { DATABASE_URL: "postgres://o:ownerpass@db.example/r", RELAY_OPERATOR_DATABASE_URL: "postgres://relay_runtime:runpass@db.example/r" });
    const { writeFileSync } = await import("node:fs");
    writeFileSync(join(process.env.RELAY_DEPLOY_DIR, "staging", "config.env"), Object.entries(settings).map(([k, v]) => `${k}=${v}`).join("\n"));
    const asked: string[] = [];
    const cloudflare = (listed: string[]): Run => async (args) => {
      asked.push(args.slice(0, 2).join(" "));
      return { code: 0, out: args[0] === "hyperdrive" ? JSON.stringify(ok) : JSON.stringify(listed.map((name) => ({ name }))) };
    };
    const built = (problems: string[]) => problems.filter((x) => !/isn't built/.test(x));
    assert.deepEqual(built(await checkDeployment("staging", cloudflare([...GENERATED, "RELAY_BRIDGE_SECRET"]), async () => [])), []);
    assert.deepEqual([...new Set(asked)].sort(), ["hyperdrive get", "secret list"], "it only reads");
    const problems = built(await checkDeployment("staging", cloudflare(["SESSION_SECRET"]), async () => ["Relay's database is missing 2 migrations."]));
    assert.ok(problems.some((x) => /missing 2 migrations/.test(x)) && problems.some((x) => /app Worker hasn't been given: RELAY_BRIDGE_SECRET/.test(x)));
    for (const secret of [...Object.values(secrets), "ownerpass", "runpass"]) assert.ok(!problems.join().includes(secret!));
  } finally {
    if (before === undefined) delete process.env.RELAY_DEPLOY_DIR;
    else process.env.RELAY_DEPLOY_DIR = before;
  }
});

test("where AI isn't set up, a customer Zoe can't answer goes to the team, and copilot's jobs end quietly", async () => {
  const db = await testDatabase();
  try {
    // What `aiAgent` in workers/relay.ts gives the jobs without Workers AI, an index or a key.
    const none = { run: async () => Promise.reject(new Error("Workers AI isn't set up here.")) };
    const ai: AiEnvironment = {
      model: failingModels("Not set up.", "relay").model,
      copilot: failingCopilotModel("Not set up.", "relay"),
      rerank: workersAiReranker(none as never),
      index: unavailableIndex(workersAiEmbedder(none)),
    };
    const handlers = {
      "ai.reply": (job: Job) => runAiReply(db.connect, ai, job),
      "copilot.triage": (job: Job) => runCopilotTriage(db.connect, ai, job),
      "copilot.summary": (job: Job) => runCopilotSummary(db.connect, ai, job),
    };
    const sql = <T = any>(text: string, values: unknown[] = []) => tenant(db.connect, "a", async (q) => (await q.query<T>(text, values)).rows);
    await tenant(db.connect, "a", (q) => seedFoundation(q, "a", "owner", { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    await sql("UPDATE workspace_features SET enabled=true WHERE workspace_id='a' AND name IN ('knowledge_v1','knowledge_index_v1','ai_agent_v1','copilot_v1')");
    const id = await tenant(db.connect, "a", async (q) => {
      const { identityId } = await getIdentity(q, "a", "anonymous", "customer");
      return ((await command(q, "a", { type: "contact", identityId, brandId: "default" }, crypto.randomUUID(), { action: "start", text: "How long do refunds take?" })) as { conversationId: string }).conversationId;
    });
    for (let i = 0; i < 10; i++) {
      const job = (await sql<{ id: string }>("SELECT id FROM jobs WHERE kind=ANY($1) AND state='queued' ORDER BY created_at LIMIT 1", [Object.keys(handlers)]))[0];
      if (!job) break;
      assert.equal((await runJob(db.connect, "a", job.id, handlers)).state, "succeeded");
    }
    assert.equal((await sql("SELECT outcome FROM ai_answers WHERE conversation_id=$1", [id]))[0].outcome, "escalated");
    // Which of the two depends on the team's hours.
    assert.match((await sql("SELECT ai_state FROM conversations WHERE id=$1", [id]))[0].ai_state, /^(escalated|needs_input)$/);
    assert.ok((await sql("SELECT kind FROM jobs WHERE kind LIKE 'copilot.%'")).length, "copilot's job was queued, and ended");
  } finally {
    await db.close();
  }
});

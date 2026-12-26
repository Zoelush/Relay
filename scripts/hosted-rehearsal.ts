import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import EmbeddedPostgres from "embedded-postgres";
import { chromium, type Page } from "@playwright/test";
import { errorFingerprint } from "../server/api";
import { createWorkspace } from "../server/workspaces";
import { tenant } from "../server/db";
import { hyperdriveConnection } from "../server/postgres";
import { prepareDatabase, ANALYTICS_DATABASE, onDatabase } from "./deploy-database";
import { workerConfigs } from "./worker-config.mjs";

/**
 * Hosting H1 (docs/HOSTING_STEP1.md): a hosted deployment rehearsed on this computer. The core Worker and
 * the app host, as `npm run build` made it, run in Cloudflare's own runtime (`wrangler dev`) with the
 * configuration staging would have, on a real PostgreSQL prepared by `npm run deploy`'s database step.
 * Then what a new customer does: accept the invitation, open the inbox, answer someone on a website.
 *
 *   npm run hosted:rehearsal        (after `npm run build`; nothing leaves this computer)
 */
const API = 9520, APP = 9521, SITE = 9522, PG = 9523;
const domain = `relay.localhost:${APP}`;
const apiOrigin = `http://127.0.0.1:${API}`;
const site = `http://localhost:${SITE}`;
const started = Date.now();
const say = (x: string) => console.log(`${((Date.now() - started) / 1000).toFixed(1).padStart(6)} s  ${x}`);
const folder = mkdtempSync(join(tmpdir(), "relay-rehearsal-"));
const children: ChildProcess[] = [];
const logs: Record<string, string> = { postgres: "" };

async function worker(name: "core" | "app", config: Record<string, unknown>, secrets: Record<string, string>, port: number) {
  const dir = join(folder, name);
  mkdirSync(dir);
  writeFileSync(join(dir, "wrangler.json"), JSON.stringify(config));
  writeFileSync(join(dir, ".dev.vars"), Object.entries(secrets).map(([k, v]) => `${k}="${v}"`).join("\n"), { mode: 0o600 });
  // Its own process, stopped by its id at the end.
  const child = spawn("node", ["node_modules/wrangler/bin/wrangler.js", "dev", "--config", join(dir, "wrangler.json"), "--port", String(port), "--ip", "127.0.0.1", "--persist-to", join(dir, "state"), "--test-scheduled", "--show-interactive-dev-session=false", "--inspector-port", String(port + 100)], {
    env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_REGISTRY_PATH: join(folder, "registry"), MINIFLARE_REGISTRY_PATH: join(folder, "registry"), CI: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  logs[name] = "";
  for (const s of [child.stdout, child.stderr]) s!.on("data", (x) => (logs[name] += x));
  for (let i = 0; i < 240; i++) {
    if (/Ready on/.test(logs[name])) return;
    if (child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.fail(`The ${name} Worker didn't start:\n${logs[name].slice(-3000)}`);
}

async function main() {
  const pg = new EmbeddedPostgres({ databaseDir: join(folder, "postgres"), user: "postgres", password: "postgres", port: PG, persistent: false, onLog: (x) => void (logs.postgres += String(x) + "\n"), onError: (x) => void (logs.postgres += String(x) + "\n") });
  const shopSite = createServer((_, res) => {
    res.setHeader("content-type", "text/html");
    res.end(`<!doctype html><title>Shop</title><h1>Shop</h1><button id="open">Contact support</button><script src="${apiOrigin}/messenger/loader.js"></script><script>Relay('boot',{api:${JSON.stringify(apiOrigin)},workspaceId:WORKSPACE,brandId:'default'});document.getElementById('open').onclick=()=>Relay('open')</script>`.replace("WORKSPACE", JSON.stringify(workspace)));
  });
  let workspace = "";
  const browser = await chromium.launch();
  try {
    await pg.initialise();
    await pg.start();
    const admin = pg.getPgClient();
    await admin.connect();
    await admin.query("CREATE ROLE neondb_owner LOGIN PASSWORD 'owner' NOSUPERUSER CREATEDB CREATEROLE BYPASSRLS; ");
    await admin.query("CREATE DATABASE neondb OWNER neondb_owner");
    await admin.end();
    const { runtimeUrl } = await prepareDatabase(`postgres://neondb_owner:owner@127.0.0.1:${PG}/neondb`);
    say("PostgreSQL prepared as a host's would be");

    const key = () => randomBytes(32).toString("hex");
    const secrets = { SESSION_SECRET: key(), IDENTITY_MASTER: key(), BRIDGE_SECRET: key(), RELAY_CONNECTOR_KEY: key() };
    const made = await createWorkspace(hyperdriveConnection({ connectionString: runtimeUrl }), { appDomain: domain, identityMaster: secrets.IDENTITY_MASTER } as never, { address: "acme", name: "Acme", ownerEmail: "ada@acme.example", ownerName: "Ada", website: site, plan: "pro", createdBy: "rehearsal" });
    workspace = made.workspace;
    const link = (made.invitation as { link?: string }).link!;
    say(`Made a workspace at ${made.origin}`);

    // Staging's configuration, with only what this computer needs changed: addresses and the database.
    const id = "0".repeat(32);
    const { core, app } = workerConfigs("staging", { RELAY_APP_DOMAIN: "relay.example", HYPERDRIVE_ID: id, ANALYTICS_HYPERDRIVE_ID: id, RELAY_WORKSPACE_KV_ID: id, RELAY_ONCALL_EMAIL: "ops@relay.example", RELAY_ENABLED: "true" }) as Record<string, any>;
    delete core.routes;
    delete app.routes;
    core.hyperdrive[0].localConnectionString = runtimeUrl;
    core.hyperdrive[1].localConnectionString = onDatabase(runtimeUrl, ANALYTICS_DATABASE);
    Object.assign(core.vars, { PUBLIC_ORIGIN: apiOrigin, RELAY_API_ORIGIN: apiOrigin, RELAY_APP_DOMAIN: domain });
    Object.assign(app.vars, { RELAY_API_ORIGIN: apiOrigin, RELAY_APP_DOMAIN: domain });
    await worker("core", core, secrets, API);
    say("The core Worker is running");
    await worker("app", app, { RELAY_BRIDGE_SECRET: secrets.BRIDGE_SECRET }, APP);
    say("The app host is running");
    await new Promise<void>((r) => shopSite.listen(SITE, "127.0.0.1", r));

    // Nobody gets in by saying who they are (docs/HOSTING_PLAN.md, finding 1).
    const inWorkspace = <T,>(sql: string) => tenant(hyperdriveConnection({ connectionString: runtimeUrl }), workspace, async (db) => (await db.query<T>(sql)).rows);
    const owner = (await inWorkspace<{ principal_id: string }>("SELECT principal_id FROM teammates LIMIT 1"))[0]?.principal_id ?? "relay:someone";
    const forged = { "oai-authenticated-user-id": owner, "oai-authenticated-user-email": "ada@acme.example", host: `acme.${domain}` };
    const { request } = await import("node:http");
    const ask = (path: string, headers: Record<string, string>) =>
      new Promise<{ status: number; location?: string; body: string }>((done, fail) => {
        const r = request({ host: "127.0.0.1", port: APP, path, headers }, (res) => {
          let body = "";
          res.on("data", (x) => (body += x));
          res.on("end", () => done({ status: res.statusCode!, location: res.headers.location, body }));
        });
        r.on("error", fail);
        r.end();
      });
    for (const path of ["/agent", "/", "/oauth/authorize?client_id=x"]) {
      const r = await ask(path, forged);
      assert.ok([302, 303, 307].includes(r.status) && r.location?.includes("/signin"), `${path}: ${r.status} ${r.location}`);
    }
    assert.equal((await ask("/api/agent/inbox", forged)).status, 401);
    say("A forged platform sign-in is turned away");
    // Every public address answers: drawn on the server first, so a page that needs a browser would be a 500.
    const here = { host: `acme.${domain}` };
    for (const [path, status] of [["/signin", 200], ["/invite", 200], ["/link?part=x&url=https%3A%2F%2Fshop.example", 200], ["/messenger/frame.html?preview=1", 200], ["/developers", 302], ["/embed", 404], ["/messenger", 404], ["/nothing-here", 404]] as const)
      assert.equal((await ask(path, here)).status, status, path);
    for (const [path, status] of [["/developers", 200], ["/messenger/loader.js", 200], ["/v1/agent/inbox", 401]] as const) assert.equal((await fetch(apiOrigin + path, { redirect: "manual" })).status, status, path);
    say("Every public address answers as it should");

    const agent = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    const problems: string[] = [];
    const watch = (page: Page, who: string) => page.on("pageerror", (e) => problems.push(`${who}: ${e.message}`));
    watch(agent, "inbox");
    await agent.goto(link);
    await agent.getByLabel("Password", { exact: true }).fill("a long rehearsal password");
    await agent.getByLabel(/again|Confirm|Repeat/i).fill("a long rehearsal password");
    await agent.locator("form button[type=submit]").click();
    await agent.waitForURL(/\/agent/, { timeout: 30000 });
    await agent.getByRole("navigation").first().waitFor({ timeout: 30000 });
    say("The owner accepted the invitation and is in the inbox");
    agent.setDefaultTimeout(15000);
    await agent.getByRole("button", { name: "Continue" }).click();
    await agent.getByRole("dialog", { name: "Get set up" }).getByRole("button", { name: "Close" }).click();
    await agent.locator(".pg-modal-backdrop").waitFor({ state: "detached" });

    const shop = await browser.newPage();
    watch(shop, "website");
    await shop.goto(site);
    await shop.locator("#open").click();
    const frame = async () => {
      for (let i = 0; i < 80; i++) {
        const f = shop.frames().find((x) => x.url().includes("/messenger/frame.html"));
        if (f) return f;
        await shop.waitForTimeout(250);
      }
      assert.fail("The messenger didn't open.");
    };
    const messenger = await frame();
    await messenger.getByRole("button", { name: "Start a conversation" }).click();
    await messenger.getByRole("textbox", { name: "Write your message" }).fill("Is anyone there?");
    let from = Date.now();
    await messenger.getByRole("button", { name: "Send message" }).click();
    await agent.getByText("Is anyone there?").first().waitFor({ timeout: 30000 });
    say(`A customer's message reached the inbox live, ${Date.now() - from} ms after it was sent`);
    await agent.getByText("Is anyone there?").first().click();
    const composer = agent.getByRole("textbox", { name: /reply|message/i }).last();
    await composer.click();
    await composer.pressSequentially("Yes, hello!");
    from = Date.now();
    await agent.getByRole("button", { name: /^Send/ }).first().click();
    await messenger.locator(".message", { hasText: "Yes, hello!" }).waitFor({ timeout: 30000 });
    say(`The reply reached the customer live, ${Date.now() - from} ms after it was sent`);

    // Signed out, and back in with the password: to the page they were after, and only with the right one.
    await agent.context().clearCookies();
    await agent.goto(`http://acme.${domain}/agent`);
    await agent.waitForURL(/\/signin\?next=%2Fagent/);
    await agent.getByLabel("Email").fill("ada@acme.example");
    await agent.getByLabel("Password", { exact: true }).fill("not the password");
    await agent.locator("form button[type=submit]").first().click();
    await agent.getByRole("alert").first().waitFor();
    await agent.getByLabel("Password", { exact: true }).fill("a long rehearsal password");
    await agent.locator("form button[type=submit]").first().click();
    await agent.waitForURL(/\/agent/);
    await agent.getByText("Yes, hello!").first().waitFor();
    say("Signed out, refused with a wrong password, and back in with the right one");

    const cron = await fetch(`${apiOrigin}/__scheduled?cron=*+*+*+*+*`);
    assert.equal(cron.status, 200);
    await new Promise((r) => setTimeout(r, 3000));
    say("The minute's sweep ran");
    // A job that gave up is what an operator would be paged for.
    const failed = await inWorkspace<{ kind: string; state: string; last_error: string | null; n: string }>("SELECT kind,state,last_error,count(*) AS n FROM jobs WHERE state NOT IN ('succeeded','queued','running') OR last_error IS NOT NULL GROUP BY 1,2,3");
    assert.deepEqual(failed, [], "every background job worked");
    assert.deepEqual(problems, []);
    const errors = [...logs.core.matchAll(/^.*(?:✘ \[ERROR\]|Uncaught|workspace sweep|job message).*$/gm), ...logs.app.matchAll(/^.*(?:✘ \[ERROR\]|Uncaught).*$/gm)].map((m) => m[0]);
    assert.deepEqual([...new Set(errors)], [], "neither Worker logged an error");
    say("Done: nothing failed.");
  } catch (e) {
    for (const [name, log] of Object.entries(logs)) console.error(`--- ${name}\n${log.slice(-2500)}`);
    for (const [i, p] of browser.contexts().flatMap((c) => c.pages()).entries()) await p.screenshot({ path: join(process.env.RELAY_REHEARSAL_OUT ?? folder, `failed-${i}.png`) }).catch(() => undefined);
    throw e;
  } finally {
    // The Workers' full logs, when asked for (they hold timings and ids, on this computer only).
    if (process.env.RELAY_REHEARSAL_OUT) for (const [name, log] of Object.entries(logs)) writeFileSync(join(process.env.RELAY_REHEARSAL_OUT, `rehearsal-${name}.log`), log);
    await browser.close();
    shopSite.close();
    for (const child of children) child.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 1000));
    await pg.stop().catch(() => undefined);
    rmSync(folder, { recursive: true, force: true });
  }
}
main().then(() => process.exit(0), (e) => {
  // What a step expected, in its own words (all of it made up here); anything else by its fingerprint.
  if (e instanceof assert.AssertionError) console.error("The rehearsal failed.", e.message);
  else console.error("The rehearsal failed.", errorFingerprint(e));
  process.exit(1);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { testDatabase } from "./database";
import { AGENT_ROUTES, AUTH_ACTIONS, SIGNUP_ACTIONS, bridgeAgentRequest, bridgeAuthRequest, type AgentBridgeConfig } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { handleOps } from "../server/ops-access";

/**
 * Phase 17 L4a (docs/LAUNCH_STEP8.md; decision 6): a write that a cookie signs in can't come from
 * another site. Every place that reads a cookie is listed here with how its writes are checked, and a
 * new one fails until it's listed. Each check is tried with a forged request: another site's origin,
 * and no origin at all where the check demands one. Nothing may reach the API when it's refused.
 */
const COOKIE_READERS: Record<string, string> = {
  "server/agent-bridge.ts": "bridgeAgentRequest and bridgeAuthRequest: the page's own origin, never cross-site (below)",
  "app/api/agent/[...path]/route.ts": "hands the session to bridgeAgentRequest",
  "app/page.tsx": "reads only, to choose the inbox; writes nothing",
  "app/oauth/authorize/page.tsx": "reads only, to show the consent screen or sign-in; its answer goes through bridgeAgentRequest",
  "server/api.ts": "the portal: every POST from its own origin (below)",
  "server/ops-access.ts": "/ops: every POST same-site (below)",
  "server/help-site.tsx": "article feedback: refused from another origin or cross-site (tests/help-search.test.ts)",
};

/** Files that read a request's cookies. */
async function cookieReaders() {
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) await walk(path);
      else if (/\.tsx?$/.test(e.name) && /get\(\s*["']cookie["']\s*\)|\bsessionCookie\(|\bcookies\(\)/.test(await readFile(path, "utf8"))) found.push(path);
    }
  };
  for (const dir of ["server", "lib", "app", "workers"]) await walk(dir);
  return found.sort();
}

test("every place that reads a cookie is listed with how its writes refuse another site", async () => {
  const found = await cookieReaders();
  for (const file of found) assert.ok(COOKIE_READERS[file], `${file} reads a cookie: add it to COOKIE_READERS with how its writes check their origin`);
  for (const file of Object.keys(COOKIE_READERS)) assert.ok(found.includes(file), `${file} no longer reads a cookie: remove it`);
});

const CONFIG: AgentBridgeConfig = {
  RELAY_AGENT_INBOX_V1: "true",
  RELAY_STORAGE_AUTHORITY: "postgres",
  RELAY_API_ORIGIN: "https://relay.test",
  RELAY_WORKSPACE_ID: "a",
  RELAY_BRIDGE_SECRET: "b".repeat(40),
  RELAY_SIGNUP: "on",
  RELAY_APP_DOMAIN: "relay.test",
};
const FORGED: [string, Record<string, string>][] = [
  ["another site", { origin: "https://evil.test", "sec-fetch-site": "cross-site" }],
  ["another site, no fetch metadata", { origin: "https://evil.test" }],
  ["no origin", {}],
  ["its own origin claimed by a cross-site request", { origin: "https://a.relay.test", "sec-fetch-site": "cross-site" }],
];

test("every agent write refuses another site before anything reaches the API", async () => {
  assert.ok(AGENT_ROUTES.POST.size > 90, "the agent's write routes");
  for (const route of AGENT_ROUTES.POST)
    for (const [why, headers] of FORGED) {
      let sent = 0;
      const res = await bridgeAgentRequest(
        new Request("https://a.relay.test/api/agent/" + route, { method: "POST", headers: { ...headers, "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: "{}" }),
        "owner-a",
        CONFIG,
        async () => (sent++, new Response("{}")),
      );
      assert.equal(res.status, 403, `${route}, ${why}`);
      assert.equal(((await res.json()) as { error: { code: string } }).error.code, "ORIGIN_NOT_ALLOWED", `${route}, ${why}`);
      assert.equal(sent, 0, `${route}, ${why}: nothing sent`);
    }
  // Its own page is let through.
  let sent = 0;
  await bridgeAgentRequest(
    new Request("https://a.relay.test/api/agent/presence", { method: "POST", headers: { origin: "https://a.relay.test", "sec-fetch-site": "same-origin", "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: "{}" }),
    "owner-a",
    CONFIG,
    async () => (sent++, new Response("{}")),
  );
  assert.equal(sent, 1);
});

test("every sign-in and sign-up step refuses another site before anything reaches the API", async () => {
  for (const action of [...AUTH_ACTIONS, ...SIGNUP_ACTIONS]) {
    // Sign-up's form is on the bare domain; its link opens at the new address.
    const host = ["signup-read", "signup-complete"].includes(action) || !action.startsWith("signup") ? "a.relay.test" : "relay.test";
    for (const [why, headers] of FORGED) {
      let sent = 0;
      const res = await bridgeAuthRequest(
        new Request(`https://${host}/auth/${action}`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: "{}" }),
        CONFIG,
        async () => (sent++, new Response("{}")),
      );
      assert.equal(res.status, 403, `${action}, ${why}`);
      assert.equal(sent, 0, `${action}, ${why}: nothing sent`);
    }
  }
});

test("the portal, /ops and the legacy inbox refuse writes from another site", async () => {
  const db = await testDatabase();
  try {
    const env: ApiEnvironment = { connect: db.connect, sessionSecret: "s".repeat(40), identityMaster: "m".repeat(40), bridgeSecret: "b".repeat(40) };
    for (const route of ["session", "conversations", "messages", "signout"])
      for (const origin of ["https://evil.test", null]) {
        const res = await handleApi(new Request("https://relay.test/v1/portal/" + route, { method: "POST", headers: { ...(origin ? { origin } : {}), cookie: "relay_portal=x", "content-type": "application/json" }, body: "{}" }), env);
        assert.equal(res.status, 403, `portal ${route} from ${origin}`);
      }
    for (const path of ["/ops/signout", "/ops/status/incidents"]) {
      const res = await handleOps(new Request("https://relay.test" + path, { method: "POST", headers: { cookie: "relay_ops=x", "sec-fetch-site": "cross-site" }, body: "" }), { connect: db.connect });
      assert.equal(res.status, 403, path);
    }
  } finally {
    await db.close();
  }
  // The legacy inbox (D1, signed in by the hosting platform) checks the origin first in each write.
  // Its module needs the platform's runtime, so its source is read instead.
  for (const file of ["app/api/inbox/route.ts", "app/api/visitor/route.ts"])
    assert.match(await readFile(file, "utf8"), /export async function POST\(request:Request\)\{try\{sameOrigin\(request\);/, file);
  assert.match(await readFile("lib/relay-server.ts", "utf8"), /export function sameOrigin\(request:Request\)\{const origin=request\.headers\.get\('origin'\);if\(origin&&origin!==new URL\(request\.url\)\.origin\)th/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { decodeJwt, decodeProtectedHeader } from "jose";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { seedFoundation } from "../server/people";
import { saveAttribute } from "../server/workspace-data";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { messengerAsset } from "../server/assets";
import { HELP_ATTRIBUTES, helpParent, helpShown, helpToken, helpUserId } from "../server/help";
import { SUPPORT_PREFIX } from "../server/policy";

/**
 * Phase 17 L3b (docs/LAUNCH_STEP7.md): Relay supports Relay. Help signs a teammate in to Relay's own
 * workspace's messenger, with their workspace id and role as attributes and nothing else; only a
 * deployment that names Relay's workspace has it, never Relay's workspace itself, never without a
 * sign-in email; only workspace addresses may frame Relay's messenger page, and the public boot's
 * website check is unchanged.
 */
const DOMAIN = "relay.test";
const ORIGIN = "https://a." + DOMAIN;

test("Help's frame: only this deployment's workspace addresses, or hosts named for it", () => {
  const parents = { appDomain: DOMAIN, origins: ["https://inbox.example"] };
  assert.equal(helpParent("https://acme.relay.test", parents), true);
  assert.equal(helpParent("https://inbox.example", parents), true);
  for (const no of [null, "http://acme.relay.test", "https://relay.test", "https://a.b.relay.test", "https://acme.relay.test.evil.example", "https://evil.example", "https://acme.relay.test/path", "not a url"])
    assert.equal(helpParent(no, parents), false, String(no));
  // Locally, a localhost domain is served over http.
  assert.equal(helpParent("http://demo.relay.localhost:8789", { appDomain: "relay.localhost:8789" }), true);
  assert.equal(helpParent("http://demo.relay.localhost:8790", { appDomain: "relay.localhost:8789" }), false);
  assert.equal(helpParent("https://acme.relay.test", {}), false);
});

test("Help's identity token: who the teammate is, their workspace and role, and nothing else", async () => {
  const now = Date.UTC(2026, 11, 10, 12);
  const jwt = await helpToken({ kid: "initial", secret: new TextEncoder().encode("k".repeat(32)) }, { workspace: "relay", brand: "default" }, "acme", { id: "t1", name: "Ada Lovelace", role: "admin", email: "ada@acme.example" }, now);
  assert.deepEqual(decodeProtectedHeader(jwt), { alg: "HS256", kid: "initial" });
  const claims = decodeJwt(jwt);
  assert.deepEqual(Object.keys(claims).sort(), ["attributes", "aud", "email", "exp", "iat", "iss", "name", "sub", "workspace_id"]);
  assert.equal(claims.sub, helpUserId("acme", "t1"));
  assert.equal(claims.iss, "relay-customer:relay");
  assert.equal(claims.aud, "relay-messenger");
  assert.equal(claims.workspace_id, "relay");
  assert.deepEqual(claims.attributes, { [HELP_ATTRIBUTES.workspace]: "acme", [HELP_ATTRIBUTES.role]: "admin" });
  assert.ok((claims.exp as number) - (claims.iat as number) <= 300);
});

test("Help: a teammate is signed in to Relay's workspace with their workspace and role, only where it's set up, never as Relay support", async () => {
  const db = await testDatabase();
  const base: ApiEnvironment = {
    connect: db.connect,
    sessionSecret: "s".repeat(40),
    identityMaster: "m".repeat(40),
    bridgeSecret: "b".repeat(40),
    storageTransport: "local-pglite",
  };
  const helpOn: ApiEnvironment = { ...base, help: { workspace: "relay", brand: "default" } };
  const q = <T = any>(w: string, sql: string, values: unknown[] = []) => tenant(db.connect, w, async (x) => (await x.query<T>(sql, values)).rows);
  const config = (w: string) => ({ RELAY_AGENT_INBOX_V1: "true", RELAY_STORAGE_AUTHORITY: "postgres", RELAY_API_ORIGIN: "https://api.relay.test", RELAY_WORKSPACE_ID: w, RELAY_BRIDGE_SECRET: base.bridgeSecret });
  const agent = async (env: ApiEnvironment, path: string, data?: unknown, principal = "owner-a", w = "a") => {
    const r = await bridgeAgentRequest(
      new Request(ORIGIN + "/api/agent/" + path, {
        method: data === undefined ? "GET" : "POST",
        headers: { origin: ORIGIN, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      }),
      principal,
      config(w),
      (x) => handleApi(x, env),
    );
    return { status: r.status, body: (await r.json()) as any };
  };
  const open = (env: ApiEnvironment, principal = "owner-a", w = "a") =>
    agent(env, "help", { deviceToken: "d".repeat(40), pageUrl: ORIGIN + "/agent", timezone: "Europe/London", locale: "en-GB" }, principal, w);

  for (const w of ["a", "relay"]) {
    await tenant(db.connect, w, (x) => seedFoundation(x, w, "owner-" + w, { origins: [], master: base.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), allFeatures: true }));
  }
  // Relay's workspace defines the two attributes, with the messenger allowed to write them.
  await tenant(db.connect, "relay", async (x) => {
    for (const name of Object.values(HELP_ATTRIBUTES)) {
      const { id } = await saveAttribute(x, "relay", "owner-relay", { owner: "contact", name, valueType: "string" });
      await saveAttribute(x, "relay", "owner-relay", { id, action: "protect", messenger: true });
    }
  });
  await q("a", "INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES('a','agent-1','agent-1-a','Agent One','agent')");

  // Not set up: no Help in the menu, and the route says so.
  let account = (await agent(base, "inbox")).body.account;
  assert.equal(account.help, false);
  assert.equal(account.supportAccess, false);
  assert.equal((await open(base)).status, 503);

  // Set up: every teammate sees Help; only those who may manage security are offered support access.
  account = (await agent(helpOn, "inbox")).body.account;
  assert.equal(account.help, true);
  assert.equal(account.supportAccess, true);
  account = (await agent(helpOn, "inbox", undefined, "agent-1-a")).body.account;
  assert.equal(account.help, true);
  assert.equal(account.supportAccess, false);
  // Relay support's read-only session never gets Help (and the API refuses its writes before any route).
  assert.equal(helpShown(helpOn.help, "a", SUPPORT_PREFIX + "session"), false);
  // Relay's own workspace has no Help: it would be writing to itself.
  account = (await agent(helpOn, "inbox", undefined, "owner-relay", "relay")).body.account;
  assert.equal(account.help, false);
  assert.equal((await open(helpOn, "owner-relay", "relay")).status, 503);

  // Without a sign-in email, Help says why, in words, and nothing is written in Relay's workspace.
  const noEmail = await open(helpOn);
  assert.equal(noEmail.status, 409);
  assert.equal(noEmail.body.error.code, "HELP_NO_EMAIL");
  assert.match(noEmail.body.error.message, /email you sign in with/);
  assert.equal((await q("relay", "SELECT 1 FROM contacts WHERE role='user'")).length, 0);

  // With one, Help boots Relay's messenger for them, verified.
  await q("a", "INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) VALUES('a','owner','owner@a.example','x')");
  const opened = await open(helpOn);
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  assert.equal(opened.body.api, "https://api.relay.test");
  assert.equal(opened.body.workspace, "relay");
  assert.equal(opened.body.brand, "default");
  assert.equal(typeof opened.body.boot.token, "string");
  assert.equal(opened.body.boot.session.workspace, "relay");
  assert.equal(opened.body.boot.session.verified, true);
  // In Relay's workspace: one person, by their sign-in email, with their workspace id and role.
  const people = await q<{ id: string; name: string; external_id: string }>("relay", "SELECT id,name,external_id FROM contacts WHERE role='user'");
  assert.equal(people.length, 1);
  assert.equal(people[0].name, "Support teammate");
  const values = await q<{ name: string; text_value: string }>(
    "relay",
    "SELECT d.name,v.text_value FROM contact_attribute_values v JOIN attribute_definitions d ON d.workspace_id=v.workspace_id AND d.id=v.attribute_id WHERE v.contact_id=$1 ORDER BY d.name",
    [people[0].id],
  );
  assert.deepEqual(values, [
    { name: HELP_ATTRIBUTES.role, text_value: "owner" },
    { name: HELP_ATTRIBUTES.workspace, text_value: "a" },
  ]);
  // The page it opened on is the app's address, never which conversation was open.
  const sessions = await q<{ page_url: string }>("relay", "SELECT page_url FROM messenger_sessions");
  assert.deepEqual(sessions.map((s) => s.page_url), [ORIGIN + "/agent"]);
  // Nothing was written in the teammate's own workspace's people.
  assert.equal((await q("a", "SELECT 1 FROM contacts WHERE role='user'")).length, 0);

  // Opening it again is the same person, with a new session.
  assert.equal((await open(helpOn)).status, 200);
  assert.equal((await q("relay", "SELECT 1 FROM contacts WHERE role='user'")).length, 1);

  // An agent without a sign-in email is told why; a principal who isn't a teammate is refused.
  assert.equal((await open(helpOn, "agent-1-a")).status, 409);
  assert.equal((await open(helpOn, "nobody")).status, 403);

  // The public boot's website check is unchanged: a workspace address can't boot Relay's messenger itself.
  const boot = await handleApi(
    new Request("https://api.relay.test/v1/messenger/boot", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
      body: JSON.stringify({ workspaceId: "relay", brandId: "default", deviceToken: "e".repeat(40), pageUrl: ORIGIN + "/agent" }),
    }),
    helpOn,
  );
  assert.equal(boot.status, 403);
  assert.equal(((await boot.json()) as any).error.code, "ORIGIN_NOT_ALLOWED");
});

test("Help's frame page: Relay's workspace may be framed by a workspace address, no other workspace and no other page", async () => {
  const db = await testDatabase();
  for (const w of ["a", "relay"])
    await tenant(db.connect, w, (x) => seedFoundation(x, w, "owner-" + w, { origins: ["https://shop.example"], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
  const load = async () => new Response("<!doctype html>", { headers: { "content-type": "text/html" } });
  const help = { workspace: "relay", parent: (o: string | null) => helpParent(o, { appDomain: DOMAIN }) };
  const frame = (w: string, parent: string) =>
    messengerAsset(new Request(`https://api.relay.test/messenger/frame.html?workspace=${w}&brand=default&parent=${encodeURIComponent(parent)}&channel=c`), db.connect, load, [], help);

  const ok = await frame("relay", ORIGIN);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("content-security-policy")!, new RegExp(`frame-ancestors https://shop\\.example ${ORIGIN.replace(/\./g, "\\.")}$`));
  // Its own websites still frame it, as before.
  assert.equal((await frame("relay", "https://shop.example")).status, 200);
  // Another workspace's messenger isn't opened up to workspace addresses.
  assert.equal((await frame("a", ORIGIN)).status, 403);
  // Nor is Relay's to any other page.
  assert.equal((await frame("relay", "https://evil.example")).status, 403);
  // Without Help set up, nothing changes.
  assert.equal((await messengerAsset(new Request(`https://api.relay.test/messenger/frame.html?workspace=relay&brand=default&parent=${encodeURIComponent(ORIGIN)}&channel=c`), db.connect, load)).status, 403);
});

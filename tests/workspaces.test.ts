import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { seedFoundation } from "../server/people";
import { handleApi, type ApiEnvironment } from "../server/api";
import { bridgeAgentRequest, bridgeAuthRequest, workspaceClaim } from "../server/agent-bridge";
import { ADDRESSES, addressOf, addressProblem, assignAddress, createWorkspace, workspaceAt, workspaceFromProof, workspaceOrigin } from "../server/workspaces";

/**
 * Phase 17 L1a (docs/LAUNCH_STEP1.md): workspace addresses, and making a workspace for a customer.
 */
const env = { identityMaster: "m".repeat(40), key: "k".repeat(40), appDomain: "relay.test" };

test("an address is lowercase letters, numbers and single hyphens, and Relay's own names are kept", () => {
  for (const ok of ["acme", "acme-support", "a1b", "northwind-traders-2026"]) assert.equal(addressProblem(ok), null, ok);
  for (const bad of ["ab", "-acme", "acme-", "ac--me", "1acme", "Acme Co", "acme.example", "a".repeat(41), "", 42]) assert.ok(addressProblem(bad), String(bad));
  for (const kept of ["www", "app", "api", "status", "ops", "help", "signup"]) assert.match(addressProblem(kept)!, /kept by Relay/);
  assert.equal(workspaceOrigin("acme", "relay.example"), "https://acme.relay.example");
  assert.equal(workspaceOrigin("acme", "relay.localhost:8789"), "http://acme.relay.localhost:8789");
});

test("the bridge names a host's address on Relay's domain, else its one configured workspace", () => {
  const config = { RELAY_APP_DOMAIN: "relay.example", RELAY_WORKSPACE_ID: "fixed" };
  assert.deepEqual(workspaceClaim(config, new URL("https://acme.relay.example/agent")), { address: "acme" });
  assert.deepEqual(workspaceClaim(config, new URL("https://ACME.Relay.Example/x")), { address: "acme" });
  assert.deepEqual(workspaceClaim(config, new URL("https://app.example/agent")), { workspace: "fixed" });
  // A deeper host, or the bare domain, isn't an address.
  assert.equal(workspaceClaim({ RELAY_APP_DOMAIN: "relay.example" }, new URL("https://a.b.relay.example/")), null);
  assert.equal(workspaceClaim({ RELAY_APP_DOMAIN: "relay.example" }, new URL("https://relay.example/")), null);
  assert.deepEqual(workspaceClaim({ RELAY_APP_DOMAIN: "relay.localhost:8789" }, new URL("http://demo.relay.localhost:8789/")), { address: "demo" });
});

test("making a workspace: its address, its foundation and nobody in it until the owner accepts; an address is taken once", async () => {
  const db = await testDatabase();
  const made = await createWorkspace(db.connect, env, { address: "Acme", name: "Acme Ltd", ownerEmail: "Owner@Acme.Example", ownerName: "Ada", website: "https://acme.example", plan: "pro", createdBy: "Sam" });
  assert.match(made.workspace, /^ws_[a-z2-7]{12}$/);
  assert.deepEqual([made.address, made.origin, made.invitation.emailed], ["acme", "https://acme.relay.test", true]);
  assert.equal(await workspaceAt(db.connect, "acme"), made.workspace);
  assert.equal(await addressOf(db.connect, made.workspace), "acme");
  assert.equal(await workspaceFromProof(db.connect, { address: "acme" }), made.workspace);
  await assert.rejects(workspaceFromProof(db.connect, { address: "nobody" }), /no Relay workspace at this address/);
  assert.equal(await workspaceFromProof(db.connect, { workspace: "fixed" }), "fixed");

  const q = <T = Record<string, unknown>>(sql: string) => tenant(db.connect, made.workspace, async (x) => (await x.query<T>(sql)).rows);
  assert.deepEqual(await q("SELECT brand FROM workspace"), [{ brand: "Acme Ltd" }]);
  assert.deepEqual(await q("SELECT name,settings->'allowedOrigins' AS origins FROM brands"), [{ name: "Acme Ltd", origins: ["https://acme.example"] }]);
  assert.deepEqual(await q("SELECT plan,updated_by FROM workspace_plans"), [{ plan: "pro", updated_by: "operator:Sam" }]);
  assert.deepEqual(await q("SELECT count(*)::int AS n FROM teammates"), [{ n: 0 }], "no placeholder teammate: no seat taken");
  assert.deepEqual(await q("SELECT count(*)::int AS n FROM workspace_features WHERE NOT enabled"), [{ n: 0 }], "every product flag on; the plan decides");
  assert.deepEqual(await q("SELECT email,name,role_id,invited_by FROM teammate_invitations"), [{ email: "owner@acme.example", name: "Ada", role_id: "owner", invited_by: "relay-operator" }]);
  assert.deepEqual(await q("SELECT kind,address,status FROM email_alerts"), [{ kind: "invitation", address: "owner@acme.example", status: "queued" }]);
  assert.deepEqual(await q("SELECT kind FROM jobs"), [{ kind: "email.alert" }]);
  const [created] = await q<{ actor_name: string; via: string; details: { address: string; plan: string } }>("SELECT actor_name,via,details FROM audit_events WHERE action='workspace.created'");
  assert.deepEqual([created.actor_name, created.via, created.details.address, created.details.plan], ["Relay operator: Sam", "operator", "acme", "pro"]);
  assert.ok(!JSON.stringify(await q("SELECT * FROM email_alerts")).includes("relay_inv_"), "the link is sealed, never stored in the clear");

  // An address is taken once; bad input changes nothing.
  await assert.rejects(createWorkspace(db.connect, env, { address: "acme", name: "Other", ownerEmail: "x@y.example", createdBy: "Sam" }), /That address is taken/);
  await assert.rejects(createWorkspace(db.connect, env, { address: "www", name: "Other", ownerEmail: "x@y.example", createdBy: "Sam" }), /kept by Relay/);
  await assert.rejects(createWorkspace(db.connect, env, { address: "beta", name: "", ownerEmail: "x@y.example", createdBy: "Sam" }), /name/);
  await assert.rejects(createWorkspace(db.connect, env, { address: "beta", name: "Beta", ownerEmail: "x@y.example", plan: "gold", createdBy: "Sam" }), /Choose a plan/);
  // A failure after the address is claimed (here, the owner's email) releases it: nothing is kept.
  await assert.rejects(createWorkspace(db.connect, env, { address: "beta", name: "Beta", ownerEmail: "not an email", createdBy: "Sam" }), /email address/);
  assert.equal(await workspaceAt(db.connect, "beta"), null);
  const all = await tenant(db.connect, ADDRESSES, async (x) => (await x.query<{ address: string }>("SELECT address FROM workspace_addresses ORDER BY address")).rows);
  assert.deepEqual(all.map((r) => r.address), ["acme"]);
  // The addresses tenant is invisible from any workspace.
  assert.deepEqual(await q("SELECT count(*)::int AS n FROM workspace_addresses"), [{ n: 0 }]);
});

test("the owner accepts at the workspace's address, and a session from one address is refused at another", async () => {
  const db = await testDatabase();
  const api: ApiEnvironment = { connect: db.connect, sessionSecret: "s".repeat(40), identityMaster: env.identityMaster, bridgeSecret: "b".repeat(40), realtimeUrl: "wss://relay.test/realtime", storageTransport: "local-pglite" };
  // Without the key the link comes back (local use); with it, it's only emailed.
  const made = await createWorkspace(db.connect, { identityMaster: env.identityMaster, appDomain: "relay.test" }, { address: "acme", name: "Acme", ownerEmail: "owner@acme.example", createdBy: "Sam" });
  assert.equal(made.invitation.emailed, false);
  const token = made.invitation.link.split("#")[1];
  assert.ok(made.invitation.link.startsWith("https://acme.relay.test/invite#relay_inv_"));
  // An existing workspace with its own address, beside it.
  await tenant(db.connect, "a", (x) => seedFoundation(x, "a", "owner-a", { origins: [], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
  await assignAddress(db.connect, "a", "alpha", "test");

  const config = { RELAY_AGENT_INBOX_V1: "true", RELAY_STORAGE_AUTHORITY: "postgres", RELAY_API_ORIGIN: "https://relay.test", RELAY_BRIDGE_SECRET: api.bridgeSecret, RELAY_APP_DOMAIN: "relay.test" };
  const auth = (host: string, action: string, body: unknown) =>
    bridgeAuthRequest(new Request(`https://${host}/auth/${action}`, { method: "POST", headers: { origin: `https://${host}`, "content-type": "application/json" }, body: JSON.stringify(body) }), config, (r) => handleApi(r, api));
  const inbox = (host: string, session: string) => bridgeAgentRequest(new Request(`https://${host}/api/agent/inbox`), undefined, config, (r) => handleApi(r, api), session);

  // The invitation is read and accepted only at its own workspace's address.
  assert.equal(((await (await auth("alpha.relay.test", "invitation", { token })).json()) as { error: { code: string } }).error.code, "INVITATION_INVALID");
  const read = (await (await auth("acme.relay.test", "invitation", { token })).json()) as { workspace: string; role: string; email: string };
  assert.deepEqual([read.workspace, read.role, read.email], ["Acme", "owner", "owner@acme.example"]);
  const accepted = await auth("acme.relay.test", "accept", { token, name: "Ada Owner", password: "a long enough passphrase" });
  assert.equal(accepted.status, 200);
  const session = accepted.headers.get("set-cookie")!.split(";")[0].split("=")[1];
  const opened = await inbox("acme.relay.test", session);
  assert.equal(opened.status, 200);
  const body = (await opened.json()) as { teammate: { name: string; role: string } };
  assert.equal(body.teammate.name, "Ada Owner");
  // The same session at another workspace's address, or an address that isn't anyone's: refused.
  assert.equal((await inbox("alpha.relay.test", session)).status, 401);
  const nowhere = await inbox("nobody.relay.test", session);
  assert.equal(nowhere.status, 404);
  assert.equal(((await nowhere.json()) as { error: { code: string } }).error.code, "NO_WORKSPACE");
  assert.equal((await auth("nobody.relay.test", "signin", { email: "owner@acme.example", password: "a long enough passphrase" })).status, 404);
  // Signing in at the right address works; at another, the account isn't there.
  assert.equal((await auth("acme.relay.test", "signin", { email: "owner@acme.example", password: "a long enough passphrase" })).status, 200);
  assert.equal((await auth("alpha.relay.test", "signin", { email: "owner@acme.example", password: "a long enough passphrase" })).status, 401);
  // The owner is the workspace's owner, the only teammate, with every capability an owner has.
  const [t] = await tenant(db.connect, made.workspace, async (x) => (await x.query<{ role_id: string; n: number }>("SELECT role_id,(SELECT count(*)::int FROM teammates) AS n FROM teammates")).rows);
  assert.deepEqual([t.role_id, t.n], ["owner", 1]);
});

test("the rollback removes the addresses, and the earlier code never reads them", async () => {
  const db = await testDatabase();
  await createWorkspace(db.connect, env, { address: "acme", name: "Acme", ownerEmail: "o@acme.example", createdBy: "Sam" });
  const rollback = await readFile("db/rollback/0124_workspace_addresses.sql", "utf8");
  for (const line of rollback.split("\n").filter((l) => l.startsWith("--"))) assert.doesNotMatch(line, /;/);
  await db.pg.exec(rollback);
  assert.equal((await db.pg.query<{ t: string | null }>("SELECT to_regclass('workspace_addresses')::text AS t")).rows[0].t, null);
});

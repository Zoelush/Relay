import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { seedFoundation } from "../server/people";
import { handleApi, type ApiEnvironment } from "../server/api";
import { bridgeAgentRequest, bridgeAuthRequest } from "../server/agent-bridge";
import { completeSignup, pruneSignups, readSignup, requestSignup, SIGNUPS, STAND_IN_PASS, standInHumanCheck, turnstile, type SignupEnvironment } from "../server/signup";
import { createWorkspace, workspaceAt } from "../server/workspaces";
import { checkOperations } from "../server/ops";
import { changeChecklist, finishFirstRun, readOnboarding } from "../server/onboarding";
import { planInForce, planRow } from "../server/plans";
import { suggestAddress } from "../lib/workspace-address";

/**
 * Phase 17 L1b (docs/LAUNCH_STEP2.md): self-serve sign-up, the first run and the checklist.
 */
const master = "m".repeat(40);
const env = (over: Partial<SignupEnvironment> = {}): SignupEnvironment => ({ enabled: true, humanCheck: standInHumanCheck, identityMaster: master, key: "k".repeat(40), appDomain: "relay.test", ...over });
const form = (over: Record<string, unknown> = {}) => ({ email: "Ada@Acme.Example", company: "Acme Ltd", address: "acme", check: STAND_IN_PASS, ...over });
const client = (ip = "203.0.113.7") => ({ ip, userAgent: "test", origin: "https://relay.test" });
const tokenOf = (link: string) => link.split("#")[1];
const q = <T = Record<string, unknown>>(db: Awaited<ReturnType<typeof testDatabase>>, w: string, sql: string, values: unknown[] = []) => tenant(db.connect, w, async (x) => (await x.query<T>(sql, values)).rows);

test("an address is suggested from the company's name", () => {
  assert.equal(suggestAddress("Acme Ltd"), "acme-ltd");
  assert.equal(suggestAddress("  Café & Co. "), "cafe-and-co");
  assert.equal(suggestAddress("3M Europe"), "m-europe");
  assert.equal(suggestAddress("Ab"), "");
  assert.ok(suggestAddress("The Very Long Name of a Company That Goes On and On Forever").length <= 40);
});

test("off unless turned on: nothing answers, and nothing is kept", async () => {
  const db = await testDatabase();
  await assert.rejects(requestSignup(db.connect, env({ enabled: false }), form(), client()), /Endpoint unavailable/);
  await assert.rejects(requestSignup(db.connect, undefined, form(), client()), /Endpoint unavailable/);
  const api: ApiEnvironment = { connect: db.connect, sessionSecret: "s".repeat(40), identityMaster: master, bridgeSecret: "b".repeat(40), realtimeUrl: "wss://x", storageTransport: "local-pglite" };
  const config = { RELAY_API_ORIGIN: "https://api.relay.test", RELAY_BRIDGE_SECRET: api.bridgeSecret, RELAY_APP_DOMAIN: "relay.test" };
  const call = (cfg: Record<string, string>, a: ApiEnvironment) =>
    bridgeAuthRequest(new Request("https://relay.test/auth/signup-info", { method: "POST", headers: { origin: "https://relay.test" }, body: "{}" }), cfg, (r) => handleApi(r, a));
  // Neither the host's switch nor the API's alone opens it.
  assert.equal((await call(config, api)).status, 404);
  assert.equal((await call({ ...config, RELAY_SIGNUP: "on" }, api)).status, 404);
  assert.equal((await call(config, { ...api, signup: { enabled: true, humanCheck: standInHumanCheck, appDomain: "relay.test" } })).status, 404);
  assert.equal((await call({ ...config, RELAY_SIGNUP: "on" }, { ...api, signup: { enabled: true, humanCheck: standInHumanCheck, appDomain: "relay.test" } })).status, 200);
});

test("the form's checks: fields, the bot check, a taken or held address, then one link by email", async () => {
  const db = await testDatabase();
  await assert.rejects(requestSignup(db.connect, env(), form({ email: "nope" }), client()), /work email/);
  await assert.rejects(requestSignup(db.connect, env(), form({ company: "" }), client()), /company's name/);
  await assert.rejects(requestSignup(db.connect, env(), form({ address: "www" }), client()), /kept by Relay/);
  await assert.rejects(requestSignup(db.connect, env(), form({ address: "-x" }), client()), /lowercase letters/);
  await assert.rejects(requestSignup(db.connect, env(), form({ check: "stand-in-fail" }), client()), /couldn't confirm you're a person/);
  await createWorkspace(db.connect, env(), { address: "taken", name: "Taken", ownerEmail: "o@taken.example", createdBy: "Sam" });
  await assert.rejects(requestSignup(db.connect, env(), form({ address: "taken" }), client()), /That address is taken/);

  const sent = await requestSignup(db.connect, env(), form(), client());
  assert.equal(sent.email, "ada@acme.example");
  assert.match(sent.link, /^https:\/\/acme\.relay\.test\/welcome#relay_sup_[A-Za-z0-9]{40}$/);
  const [r] = await q<{ email: string; company: string; token_hash: string; ip_hash: string; outcome: string }>(db, SIGNUPS, "SELECT email,company,token_hash,ip_hash,outcome FROM signup_requests");
  assert.deepEqual([r.email, r.company, r.outcome], ["ada@acme.example", "Acme Ltd", "sent"]);
  assert.ok(!r.ip_hash.includes("203.0.113.7") && r.ip_hash.length === 64, "a keyed hash of the IP, never the IP");
  assert.ok(!JSON.stringify(await q(db, SIGNUPS, "SELECT * FROM signup_requests")).includes(tokenOf(sent.link)), "the token is kept only as a hash");
  const [alert] = await q<{ kind: string; address: string; link_sealed: string }>(db, SIGNUPS, "SELECT kind,address,link_sealed FROM email_alerts");
  assert.deepEqual([alert.kind, alert.address], ["signup", "ada@acme.example"]);
  assert.ok(!alert.link_sealed.includes("relay_sup_"), "the link is sealed until the email is sent");
  assert.deepEqual(await q(db, SIGNUPS, "SELECT kind FROM jobs"), [{ kind: "email.alert" }]);
  // The address is held for the link's day: someone else can't sign up for it.
  await assert.rejects(requestSignup(db.connect, env(), form({ email: "eve@elsewhere.example" }), client("198.51.100.1")), /That address is taken/);
  // The same person asking again gets a new link; the old one stops working.
  const again = await requestSignup(db.connect, env(), form(), client());
  await assert.rejects(readSignup(db.connect, env(), tokenOf(sent.link), "acme"), /isn't valid any more/);
  assert.equal((await readSignup(db.connect, env(), tokenOf(again.link), "acme")).company, "Acme Ltd");
});

test("rate limits: five an hour from one address, three a day to one email, and the daily cap alerts operations", async () => {
  const db = await testDatabase();
  for (let i = 0; i < 5; i++) await requestSignup(db.connect, env(), form({ email: `p${i}@x.example`, address: `shop-${i}` }), client("192.0.2.1"));
  await assert.rejects(requestSignup(db.connect, env(), form({ email: "p9@x.example", address: "shop-9" }), client("192.0.2.1")), /Too many sign-ups from here/);
  for (let i = 0; i < 3; i++) await requestSignup(db.connect, env(), form({ email: "same@x.example", address: `same-${i}` }), client(`192.0.2.${10 + i}`));
  await assert.rejects(requestSignup(db.connect, env(), form({ email: "same@x.example", address: "same-9" }), client("192.0.2.99")), /several links today/);

  // The cap counts workspaces made in the last day; past it, the request is refused and kept as capped.
  const capped = env({ dailyCap: 1 });
  const first = await requestSignup(db.connect, capped, form({ email: "one@y.example", address: "first-co" }), client("198.51.100.20"));
  await completeSignup(db.connect, capped, { token: tokenOf(first.link), name: "One", password: "a long enough passphrase" }, "first-co", client());
  await assert.rejects(requestSignup(db.connect, capped, form({ email: "two@y.example", address: "second-co" }), client("198.51.100.21")), /all the sign-ups it can for today/);
  assert.deepEqual(await q(db, SIGNUPS, "SELECT email,token_hash FROM signup_requests WHERE outcome='capped'"), [{ email: "two@y.example", token_hash: null }]);
  const check = await checkOperations(db.connect, { signupCap: 1 }, { everyMs: 0 });
  const [alert] = await q<{ rule: string; volume: number }>(db, "relay-ops", "SELECT rule,volume FROM ops_alerts WHERE rule='signup_cap'");
  assert.ok(check.opened.length >= 1);
  assert.deepEqual([alert.rule, Number(alert.volume)], ["signup_cap", 1]);
});

test("the link: at its own address only, makes the workspace with its owner signed in on the trial, and works once", async () => {
  const db = await testDatabase();
  const sent = await requestSignup(db.connect, env(), form(), client());
  const token = tokenOf(sent.link);
  await assert.rejects(readSignup(db.connect, env(), token, "other"), /isn't valid any more/);
  await assert.rejects(readSignup(db.connect, env(), "relay_sup_nope", "acme"), /isn't valid any more/);
  assert.deepEqual(await readSignup(db.connect, env(), token, "acme"), { email: "ada@acme.example", company: "Acme Ltd", address: "acme", origin: "https://acme.relay.test" });
  // A weak password changes nothing: the link still works.
  await assert.rejects(completeSignup(db.connect, env(), { token, name: "Ada", password: "short" }, "acme", client()), /12 characters/);
  await assert.rejects(completeSignup(db.connect, env(), { token, name: "", password: "a long enough passphrase" }, "acme", client()), /Enter your name/);
  const made = await completeSignup(db.connect, env(), { token, name: "Ada Owner", password: "a long enough passphrase" }, "acme", client());
  assert.match(made.token, /^relay_ses_/);
  assert.equal(made.origin, "https://acme.relay.test");
  const w = made.workspace;
  assert.equal(await workspaceAt(db.connect, "acme"), w);
  assert.deepEqual(await q(db, w, "SELECT name,role_id FROM teammates"), [{ name: "Ada Owner", role_id: "owner" }]);
  assert.deepEqual(await q(db, w, "SELECT email FROM teammate_credentials"), [{ email: "ada@acme.example" }]);
  assert.deepEqual(await q(db, w, "SELECT brand FROM workspace"), [{ brand: "Acme Ltd" }]);
  assert.equal(await tenant(db.connect, w, async (x) => planInForce(await planRow(x, w))), "pro", "the fortnight's trial is running");
  assert.deepEqual(await q(db, w, "SELECT kind,actor_name FROM plan_changes"), [{ kind: "trial_started", actor_name: "Ada Owner" }]);
  assert.deepEqual(await q(db, w, "SELECT enabled FROM ai_agents"), [{ enabled: false }], "Zoe starts off");
  assert.deepEqual(await q(db, w, "SELECT first_run_done_at FROM workspace_onboarding"), [{ first_run_done_at: null }]);
  const audit = await q<{ action: string; actor_name: string; via: string }>(db, w, "SELECT action,actor_name,via FROM audit_events WHERE action IN ('workspace.created','workspace.signed_up','session.signed_in') ORDER BY seq");
  assert.deepEqual(audit.map((a) => [a.action, a.actor_name]), [["workspace.created", "Ada Owner"], ["workspace.signed_up", "Ada Owner"], ["session.signed_in", "Ada Owner"]]);
  assert.equal(audit[0].via, "signup");
  assert.deepEqual(await q(db, w, "SELECT count(*)::int AS n FROM teammate_invitations"), [{ n: 0 }], "no invitation: the email is already verified");
  // Used once.
  await assert.rejects(completeSignup(db.connect, env(), { token, name: "Eve", password: "a long enough passphrase" }, "acme", client()), /isn't valid any more/);
  assert.deepEqual(await q(db, SIGNUPS, "SELECT target FROM signup_requests"), [{ target: w }]);
});

test("if the address was taken before the link is used, nothing is made and the person is told to start again", async () => {
  const db = await testDatabase();
  const sent = await requestSignup(db.connect, env(), form(), client());
  await createWorkspace(db.connect, env(), { address: "acme", name: "Operator's Acme", ownerEmail: "o@acme.example", createdBy: "Sam" });
  await assert.rejects(completeSignup(db.connect, env(), { token: tokenOf(sent.link), name: "Ada", password: "a long enough passphrase" }, "acme", client()), /Someone took this address/);
  assert.deepEqual(await q(db, SIGNUPS, "SELECT used_at,target FROM signup_requests"), [{ used_at: null, target: null }]);
});

test("through the host: the form on Relay's domain, the link at the new address, and the session cookie there", async () => {
  const db = await testDatabase();
  const api: ApiEnvironment = {
    connect: db.connect,
    sessionSecret: "s".repeat(40),
    identityMaster: master,
    bridgeSecret: "b".repeat(40),
    realtimeUrl: "wss://x",
    storageTransport: "local-pglite",
    signup: { enabled: true, humanCheck: standInHumanCheck, appDomain: "relay.test" },
  };
  const config = { RELAY_API_ORIGIN: "https://api.relay.test", RELAY_BRIDGE_SECRET: api.bridgeSecret, RELAY_APP_DOMAIN: "relay.test", RELAY_SIGNUP: "on", RELAY_AGENT_INBOX_V1: "true", RELAY_STORAGE_AUTHORITY: "postgres" };
  const call = (host: string, action: string, body: unknown) =>
    bridgeAuthRequest(new Request(`https://${host}/auth/${action}`, { method: "POST", headers: { origin: `https://${host}`, "content-type": "application/json" }, body: JSON.stringify(body) }), config, (r) => handleApi(r, api));
  assert.deepEqual(await (await call("relay.test", "signup-info", {})).json(), { open: true, siteKey: null, domain: "relay.test" });
  assert.deepEqual(await (await call("relay.test", "signup-check", { address: "acme" })).json(), { address: "acme", available: true, problem: null });
  assert.equal(((await (await call("relay.test", "signup-check", { address: "api" })).json()) as { problem: string }).problem, "That address is kept by Relay. Choose another.");
  // The form only on Relay's own domain; the link's steps only at an address.
  assert.equal((await call("acme.relay.test", "signup-request", form())).status, 404);
  assert.equal((await call("relay.test", "signup-read", { token: "x" })).status, 404);
  const sent = await call("relay.test", "signup-request", form());
  assert.equal(sent.status, 200);
  const body = await sent.text();
  assert.ok(!body.includes("relay_sup_"), "the link never comes back to the browser");
  // The link itself comes only by email; here, made again for the test from the API directly.
  const direct = await requestSignup(db.connect, { ...api.signup!, identityMaster: master }, form(), client());
  const token = tokenOf(direct.link);
  assert.equal((await call("other.relay.test", "signup-read", { token })).status, 404);
  assert.equal((await call("acme.relay.test", "signup-read", { token })).status, 200);
  const done = await call("acme.relay.test", "signup-complete", { token, name: "Ada Owner", password: "a long enough passphrase" });
  assert.equal(done.status, 200);
  const cookie = done.headers.get("set-cookie")!;
  assert.match(cookie, /^relay_session=relay_ses_[^;]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  assert.ok(!(await done.text()).includes("relay_ses_"), "the session token reaches only the cookie");
  // Signed in at the new address, the first run is due.
  const session = cookie.split(";")[0].split("=")[1];
  const onboarding = await bridgeAgentRequest(new Request("https://acme.relay.test/api/agent/onboarding"), undefined, config, (r) => handleApi(r, api), session);
  assert.equal(onboarding.status, 200);
  assert.deepEqual(((await onboarding.json()) as { firstRun: unknown }).firstRun, { name: "Acme Ltd", website: "" });
});

test("the first run and the checklist: due once, steps tick from records, shown only to those who can act", async () => {
  const db = await testDatabase();
  const sent = await requestSignup(db.connect, env(), form(), client());
  const made = await completeSignup(db.connect, env(), { token: tokenOf(sent.link), name: "Ada", password: "a long enough passphrase" }, "acme", client());
  const w = made.workspace;
  const owner = (await q<{ principal_id: string; id: string }>(db, w, "SELECT principal_id,id FROM teammates"))[0];
  const read = () => tenant(db.connect, w, (x) => readOnboarding(x, w, owner.principal_id));
  let o = await read();
  assert.deepEqual(o.firstRun, { name: "Acme Ltd", website: "" });
  assert.equal(o.banner, false, "no banner before the first run");
  assert.deepEqual(o.steps.map((s) => [s.id, s.done]), [["messenger", false], ["teammate", false], ["email", false], ["help", false], ["zoe", false]]);
  await assert.rejects(tenant(db.connect, w, (x) => finishFirstRun(x, w, owner.principal_id, { name: "" })), /name of up to 80/);
  o = await tenant(db.connect, w, (x) => finishFirstRun(x, w, owner.principal_id, { name: "  Acme   Support ", website: "acme.example" }));
  assert.equal(o.firstRun, null);
  assert.equal(o.banner, true);
  assert.deepEqual(await q(db, w, "SELECT brand FROM workspace"), [{ brand: "Acme Support" }]);
  assert.deepEqual(await q(db, w, "SELECT name,settings->'allowedOrigins' AS origins FROM brands"), [{ name: "Acme Support", origins: ["https://acme.example"] }]);
  assert.deepEqual((await q<{ action: string }>(db, w, "SELECT action FROM audit_events WHERE action='onboarding.first_run'")).length, 1);
  await assert.rejects(tenant(db.connect, w, (x) => finishFirstRun(x, w, owner.principal_id, { name: "Again" })), /already set up/);

  // Each step ticks itself from what's really there.
  await tenant(db.connect, w, async (x) => {
    await x.query("INSERT INTO identities(workspace_id,id,kind,identifier_hash) VALUES($1,'i1','anonymous','h1'),($1,'i2','anonymous','h2')", [w]);
    // A session from somewhere that isn't the brand's website doesn't count.
    await x.query("INSERT INTO messenger_sessions(workspace_id,id,brand_id,identity_id,secret_hash,expires_at,page_url,locale) VALUES($1,'s1','default','i1','x',now()+interval '1 day','https://elsewhere.example/p','en')", [w]);
  });
  assert.equal((await read()).steps.find((s) => s.id === "messenger")!.done, false);
  await tenant(db.connect, w, async (x) => {
    await x.query("INSERT INTO messenger_sessions(workspace_id,id,brand_id,identity_id,secret_hash,expires_at,page_url,locale) VALUES($1,'s2','default','i2','x',now()+interval '1 day','https://acme.example/pricing','en')", [w]);
    await x.query("INSERT INTO teammate_invitations(workspace_id,id,email,name,role_id,token_hash,invited_by,expires_at) VALUES($1,'v1','bo@acme.example','Bo','agent','th',$2,now()+interval '1 day')", [w, owner.id]);
    await x.query("INSERT INTO email_domains(workspace_id,domain,ownership_token,status) VALUES($1,'acme.example','t','verified')", [w]);
    await x.query("INSERT INTO knowledge_records(workspace_id,id,source,owner_id) VALUES($1,'k1','snippet',$2)", [w, owner.id]);
    await x.query("UPDATE ai_agents SET enabled=true WHERE workspace_id=$1", [w]);
  });
  o = await read();
  assert.deepEqual(o.steps.map((s) => s.done), [true, true, true, true, true]);
  assert.equal(o.banner, false, "nothing left: no banner");

  // An agent may do none of the steps: no checklist, no first run.
  await tenant(db.connect, w, (x) => x.query("INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES($1,'t-bo','relay:t-bo','Bo','agent')", [w]));
  const agent = await tenant(db.connect, w, (x) => readOnboarding(x, w, "relay:t-bo"));
  assert.deepEqual([agent.firstRun, agent.steps, agent.banner], [null, [], false]);
  await assert.rejects(tenant(db.connect, w, (x) => finishFirstRun(x, w, "relay:t-bo", { name: "X" })), /permission/);
});

test("hiding the checklist is each teammate's own; a workspace made before L1b has no first run or banner", async () => {
  const db = await testDatabase();
  const sent = await requestSignup(db.connect, env(), form(), client());
  const made = await completeSignup(db.connect, env(), { token: tokenOf(sent.link), name: "Ada", password: "a long enough passphrase" }, "acme", client());
  const w = made.workspace;
  const owner = (await q<{ principal_id: string }>(db, w, "SELECT principal_id FROM teammates"))[0].principal_id;
  await tenant(db.connect, w, (x) => finishFirstRun(x, w, owner, { name: "Acme" }));
  await tenant(db.connect, w, (x) => x.query("INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES($1,'t-cy','relay:t-cy','Cy','admin')", [w]));
  let o = await tenant(db.connect, w, (x) => changeChecklist(x, w, owner, { dismissed: true }));
  assert.deepEqual([o.dismissed, o.banner], [true, false]);
  assert.ok(o.steps.length > 0, "still reachable from the account menu");
  assert.equal((await tenant(db.connect, w, (x) => readOnboarding(x, w, "relay:t-cy"))).banner, true, "another teammate still sees it");
  o = await tenant(db.connect, w, (x) => changeChecklist(x, w, owner, { dismissed: false }));
  assert.equal(o.banner, true);
  await assert.rejects(tenant(db.connect, w, (x) => changeChecklist(x, w, owner, {})), /Say whether/);

  await tenant(db.connect, "a", (x) => seedFoundation(x, "a", "owner-a", { origins: [], master, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
  const old = await tenant(db.connect, "a", (x) => readOnboarding(x, "a", "owner-a"));
  assert.deepEqual([old.firstRun, old.banner], [null, false]);
  assert.ok(old.steps.length > 0);
});

test("Turnstile's check is asked of Cloudflare with the secret, and a failure to reach it is said plainly", async () => {
  const asked: { url: string; body: string }[] = [];
  const ok = turnstile("site", "secret", (async (url: string, init: RequestInit) => {
    asked.push({ url, body: String(init.body) });
    return Response.json({ success: (init.body as URLSearchParams).get("response") === "good" });
  }) as typeof fetch);
  assert.equal(await ok.verify("good", "203.0.113.9"), true);
  assert.equal(await ok.verify("bad", null), false);
  assert.equal(await ok.verify("", null), false);
  assert.equal(asked.length, 2);
  assert.equal(asked[0].url, "https://challenges.cloudflare.com/turnstile/v0/siteverify");
  assert.match(asked[0].body, /secret=secret&response=good&remoteip=203\.0\.113\.9/);
  const down = turnstile("site", "secret", (async () => new Response("", { status: 500 })) as unknown as typeof fetch);
  await assert.rejects(down.verify("good", null), /isn't answering/);
});

test("old requests are pruned, and the rollback removes sign-up and onboarding", async () => {
  const db = await testDatabase();
  const sent = await requestSignup(db.connect, env(), form(), client());
  await completeSignup(db.connect, env(), { token: tokenOf(sent.link), name: "Ada", password: "a long enough passphrase" }, "acme", client());
  await requestSignup(db.connect, env(), form({ email: "bo@b.example", address: "bravo" }), client("192.0.2.200"));
  await tenant(db.connect, SIGNUPS, (x) => x.query("UPDATE signup_requests SET created_at=now()-interval '3 days' WHERE workspace_id=$1 AND address='bravo'", [SIGNUPS]));
  assert.equal(await pruneSignups(db.connect), 1);
  assert.deepEqual(await q(db, SIGNUPS, "SELECT address FROM signup_requests"), [{ address: "acme" }]);
  const rollback = await readFile("db/rollback/0125_signup_onboarding.sql", "utf8");
  for (const line of rollback.split("\n").filter((l) => l.startsWith("--"))) assert.doesNotMatch(line, /;/);
  await db.pg.exec(rollback);
  for (const t of ["signup_requests", "workspace_onboarding", "checklist_dismissals"])
    assert.equal((await db.pg.query<{ t: string | null }>(`SELECT to_regclass('${t}')::text AS t`)).rows[0].t, null);
  // The workspace sign-up made keeps working.
  assert.ok(await workspaceAt(db.connect, "acme"));
});

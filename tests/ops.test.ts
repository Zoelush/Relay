import test from "node:test";
import assert from "node:assert/strict";
import PostalMime from "postal-mime";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { seedFoundation } from "../server/people";
import type { Job } from "../server/jobs";
import { sendAlert } from "../server/email-out";
import { localEmailProvider } from "../scripts/local-email";
import { handleApi, type ApiEnvironment } from "../server/api";
import { checkOperations, countRequest, RECORD_QUERIES, flushCounters, OPS_TENANT, readOperations, requestSignals, resetOpsMemory, rollupWorkspace } from "../server/ops";
import { admitOps, handleOps, resolveOps, signOutOps } from "../server/ops-access";
import { alertWords, emptyWindows, evaluate, p95Bound, type Counts, type Windowed } from "../server/ops-rules";

/** Phase 17 O2 (docs/OBSERVABILITY_PLAN.md, decisions 9 to 12): rollups, the Operations page and alerts. */
const windows = (counts: Partial<Record<5 | 15 | 30 | 60 | 360, Counts>>): Windowed => ({ ...emptyWindows(), ...counts });

test("ops rules: multi-window burn rates, business signals with minimum volumes, and alerts in words", () => {
  // 99.9% available: 2% bad is a 20× burn. Urgent needs both 1 hour and 5 minutes over 14×.
  const burning = windows({ 5: { total: 100, bad: 2 }, 15: { total: 300, bad: 6 }, 30: { total: 600, bad: 12 }, 60: { total: 1200, bad: 24 }, 360: { total: 7200, bad: 50 } });
  const fired = evaluate({ service: { request: burning }, workspaces: {}, usual: { handover: {}, outbound: {} } });
  assert.deepEqual(
    fired.map((f) => [f.rule, f.severity]),
    [
      ["burn_fast:available", "urgent"],
      ["burn_slow:available", "warning"],
    ],
    "6 hours at 6.9× and 30 minutes at 20× are a warning too",
  );
  // A short blip alone (the hour is fine) doesn't page; nor does a burst below the minimum volume.
  assert.deepEqual(evaluate({ service: { request: windows({ 5: { total: 100, bad: 5 }, 60: { total: 10_000, bad: 5 } }) }, workspaces: {}, usual: { handover: {}, outbound: {} } }), []);
  assert.deepEqual(evaluate({ service: { request: windows({ 5: { total: 10, bad: 5 }, 60: { total: 10, bad: 5 } }) }, workspaces: {}, usual: { handover: {}, outbound: {} } }), []);
  // Latency objectives allow 5% slow: 10% slow is a 2× burn, no alert.
  assert.deepEqual(evaluate({ service: { message: windows({ 5: { total: 100, bad: 10 }, 60: { total: 1000, bad: 100 } }) }, workspaces: {}, usual: { handover: {}, outbound: {} } }), []);

  const usual = { handover: { a: { total: 400, bad: 40 }, b: { total: 5, bad: 0 } }, outbound: { a: 10 } };
  const business = evaluate({
    service: { delivery: windows({ 15: { total: 40, bad: 3 } }) },
    workspaces: {
      webhook: { a: windows({ 15: { total: 20, bad: 6 } }), b: windows({ 15: { total: 19, bad: 19 } }) },
      handover: { a: windows({ 15: { total: 30, bad: 9 } }), b: windows({ 15: { total: 30, bad: 30 } }) },
      outbound: { a: windows({ 15: { total: 31, bad: 0 } }), c: windows({ 15: { total: 5000, bad: 0 } }) },
      outbound_waiting: { d: windows({ 5: { total: 12, bad: 0 } }), a: windows({ 5: { total: 3, bad: 0 } }) },
    },
    usual,
  });
  assert.deepEqual(
    business.map((f) => `${f.rule}/${f.subject}`),
    ["delivery_failures/", "webhook_failures/a", "handover_spike/a", "outbound_surge/a", "outbound_stalled/d"],
    "b's webhooks are under the volume and its usual handovers too thin; c has no usual; a is sending, so not stalled",
  );
  const words = alertWords(business[1]);
  assert.equal(words.title, "Webhooks failing in workspace a: 30%");
  assert.match(alertWords(fired[0]).title, /available: error budget burning 20\.0× too fast/);
  assert.equal(p95Bound(100, { 100: 50, 300: 96, 1000: 100, 2000: 100, 5000: 100 }), 300);
  assert.equal(p95Bound(0, { 100: 0, 300: 0, 1000: 0, 2000: 0, 5000: 0 }), null);
  assert.deepEqual(requestSignals("POST", "/v1/messenger/command"), ["message"]);
  assert.deepEqual(requestSignals("GET", "/v1/agent/view-page"), ["inbox"]);
});

test("ops rollups: requests counted in memory and records per workspace, kept in the operations tenant only", async () => {
  resetOpsMemory();
  const db = await testDatabase();
  for (const w of ["a", "b"]) await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: ["https://shop.test"], master: "m".repeat(32), identitySecret: new TextEncoder().encode("i".repeat(32)) }));
  const now = Date.parse("2026-12-08T12:30:30Z");
  const at = (secondsAgo: number) => new Date(now - secondsAgo * 1000).toISOString();

  // Requests: two processes' worth, added together.
  countRequest("POST", "/v1/messenger/command", 200, 120, now);
  countRequest("POST", "/v1/messenger/command", 200, 450, now);
  countRequest("GET", "/v1/agent/inbox", 503, 20, now);
  assert.equal(await flushCounters(db.connect, now), 3, "request, message and inbox rows");
  countRequest("GET", "/v1/agent/views", 200, 40, now);
  await flushCounters(db.connect, now);
  const ops = <T = Record<string, unknown>>(text: string, values: unknown[] = []) => tenant(db.connect, OPS_TENANT, async (q) => (await q.query<T>(text, values)).rows);
  const rows = await ops<{ signal: string; total: string; bad: string; under_300: string }>("SELECT signal,total,bad,under_300 FROM ops_minutes WHERE subject='' ORDER BY signal");
  assert.deepEqual(
    rows.map((r) => [r.signal, Number(r.total), Number(r.bad), Number(r.under_300)]),
    [
      ["inbox", 1, 1, 1],
      ["message", 2, 1, 1],
      ["request", 4, 1, 3],
    ],
  );

  // Records: Zoe's reply jobs (one waited 5 s), live updates (one 3 s late), webhook attempts (one failed).
  await tenant(db.connect, "a", async (q) => {
    await q.query("INSERT INTO jobs(workspace_id,id,kind,state,created_at,started_at,lane) VALUES('a','j1','ai.reply','succeeded',$1,$2,'interactive'),('a','j2','ai.reply','succeeded',$1,$3,'interactive')", [at(60), at(59.5), at(55)]);
    await q.query("INSERT INTO outbox(workspace_id,id,kind,resource_id,payload,created_at,published_at) VALUES('a','o1','conversation','c','{}',$1,$2),('a','o2','conversation','c','{}',$1,$3)", [at(120), at(119.8), at(117)]);
    await q.query("INSERT INTO webhook_attempts(workspace_id,id,delivery_id,attempted_at,status_code,duration_ms,error) VALUES('a','w1','d',$1,200,80,''),('a','w2','d',$1,500,90,'The receiver answered 500.'),('a','w3','d',$2,200,10,'')", [at(30), at(3600)]);
  });
  assert.equal(await rollupWorkspace(db.connect, "a", { now }), true);
  assert.equal(await rollupWorkspace(db.connect, "a", { now: now + 1000 }), false, "at most once a minute per workspace");
  const derived = await ops<{ signal: string; subject: string; total: string; bad: string }>("SELECT signal,subject,sum(total) AS total,sum(bad) AS bad FROM ops_minutes WHERE subject<>'' GROUP BY 1,2 ORDER BY 1");
  assert.deepEqual(
    derived.map((r) => [r.signal, r.subject, Number(r.total), Number(r.bad)]),
    [
      ["live", "a", 2, 1],
      ["webhook", "a", 2, 1],
      ["zoe", "a", 2, 1],
    ],
    "the hour-old attempt is outside the 16 minutes re-derived",
  );
  // Derived again later, replaced rather than added.
  await rollupWorkspace(db.connect, "a", { now: now + 61_000 });
  assert.equal(Number((await ops<{ n: string }>("SELECT sum(total) AS n FROM ops_minutes WHERE signal='webhook'"))[0].n), 2);

  // Tenancy: a workspace can't read the operations tenant, and it can't read a workspace.
  assert.equal((await tenant(db.connect, "a", async (q) => (await q.query("SELECT * FROM ops_minutes")).rows)).length, 0);
  assert.equal((await ops("SELECT * FROM jobs")).length, 0);
  await assert.rejects(tenant(db.connect, "a", (q) => q.query("INSERT INTO ops_minutes(workspace_id,signal,minute) VALUES('relay-ops','request',now())")));

  // Each record query reads one index range (migration 0123's indexes, 0121's and 0094's), never the table.
  for (const q of RECORD_QUERIES) {
    const plan = await tenant(db.connect, "a", async (x) => {
      await x.query("SET LOCAL enable_seqscan=off");
      return (await x.query<{ "QUERY PLAN": string }>("EXPLAIN " + q.sql.replace("$1", "'a'").replace("$2", "now()"))).rows.map((r) => r["QUERY PLAN"]).join("\n");
    });
    assert.doesNotMatch(plan, /Seq Scan/, q.signal + "\n" + plan);
  }

  const view = await readOperations(db.connect, now);
  const available = view.objectives.find((o) => o.id === "available")!;
  assert.equal(available.hour.total, 4);
  assert.equal(view.objectives.find((o) => o.id === "zoe")!.hour.bad, 1);
  assert.deepEqual(view.webhooks, [{ subject: "a", total: 2, bad: 1 }]);
});

test("ops alerts: opened once per rule and workspace, emailed on opening and resolving through the alert path", async () => {
  resetOpsMemory();
  const db = await testDatabase();
  await tenant(db.connect, "a", (q) => seedFoundation(q, "a", "owner-a", { origins: ["https://shop.test"], master: "m".repeat(32), identitySecret: new TextEncoder().encode("i".repeat(32)) }));
  // L4c: a pager is set too, but a warning never pages (the outbox counts below hold that).
  const env = { oncall: "oncall@relay.test", pager: "pager@relay.test", minimumVolume: 2 };
  let now = Date.parse("2026-12-08T12:30:30Z");
  const failing = async (n: number) =>
    tenant(db.connect, "a", (q) =>
      q.query(
        `INSERT INTO webhook_attempts(workspace_id,id,delivery_id,attempted_at,status_code,duration_ms,error)
         SELECT 'a',gen_random_uuid()::text,'d',$1,500,50,'The receiver answered 500.' FROM generate_series(1,$2)`,
        [new Date(now - 10_000).toISOString(), n],
      ),
    );
  const ops = <T = Record<string, unknown>>(text: string, values: unknown[] = []) => tenant(db.connect, OPS_TENANT, async (q) => (await q.query<T>(text, values)).rows);

  await failing(3);
  await rollupWorkspace(db.connect, "a", { now });
  const first = await checkOperations(db.connect, env, { now });
  assert.equal(first.checked, true);
  assert.equal(first.opened.length, 1);
  assert.equal((await checkOperations(db.connect, env, { now: now + 1000 })).checked, false, "one check a minute, whichever sweep claims it");
  now += 60_000;
  await failing(2);
  await rollupWorkspace(db.connect, "a", { now });
  const second = await checkOperations(db.connect, env, { now });
  assert.deepEqual([second.opened.length, second.resolved.length], [0, 0], "still failing: the same alert, not a second");
  const [alert] = await ops<{ id: string; rule: string; subject: string; volume: string }>("SELECT id,rule,subject,volume FROM ops_alerts");
  assert.deepEqual([alert.rule, alert.subject, Number(alert.volume)], ["webhook_failures", "a", 5]);

  // The email: kind 'ops', through the suppression list and the stand-in provider.
  const provider = localEmailProvider();
  const emailEnv = { sender: provider.sender, inboundDomain: "in.test", sendingDomain: "relay.test", region: "eu-west-2" };
  const send = async () => {
    for (const job of await ops<Job>("SELECT * FROM jobs WHERE kind='email.alert' AND state='queued' ORDER BY created_at")) {
      await sendAlert(db.connect, emailEnv, job);
      await ops("UPDATE jobs SET state='succeeded' WHERE id=$1", [job.id]);
    }
  };
  await send();
  const opened = await PostalMime.parse(provider.outbox.at(-1)!.raw);
  assert.equal(opened.subject, "Warning: Webhooks failing in workspace a: 100%");
  assert.match(opened.text ?? "", /100% of 5 webhook attempts in workspace a failed in the last 15 minutes/);
  assert.equal(provider.outbox.at(-1)!.to, "oncall@relay.test");

  // Back to normal: resolved after two normal checks in a row, and emailed once more.
  now += 20 * 60_000;
  await rollupWorkspace(db.connect, "a", { now });
  assert.deepEqual((await checkOperations(db.connect, env, { now })).resolved, []);
  now += 60_000;
  await rollupWorkspace(db.connect, "a", { now });
  assert.deepEqual((await checkOperations(db.connect, env, { now })).resolved, [alert.id]);
  await send();
  assert.match((await PostalMime.parse(provider.outbox.at(-1)!.raw)).subject ?? "", /^Resolved: Webhooks failing in workspace a/);
  assert.equal(provider.outbox.length, 2);

  // A suppressed on-call address is sent nothing (the same list as every send).
  await ops("INSERT INTO suppressions(workspace_id,id,channel,address,reason) VALUES($1,'s1','email','oncall@relay.test','hard_bounce')", [OPS_TENANT]);
  now += 60_000;
  await failing(4);
  await rollupWorkspace(db.connect, "a", { now });
  assert.equal((await checkOperations(db.connect, env, { now })).opened.length, 1, "a new alert after the last resolved");
  await send();
  assert.equal(provider.outbox.length, 2);
  assert.deepEqual((await ops<{ status: string }>("SELECT status FROM email_alerts ORDER BY created_at DESC LIMIT 1"))[0].status, "suppressed");
  // Hours are rolled up from the minutes, for the usual-for-this-hour baselines.
  assert.ok(Number((await ops<{ n: string }>("SELECT sum(total) AS n FROM ops_hours WHERE signal='webhook'"))[0].n) >= 9);
});

test("ops paging: an urgent alert's opening also goes to the pager, once; its resolving doesn't (L4c, decision 46)", async () => {
  resetOpsMemory();
  const db = await testDatabase();
  await tenant(db.connect, "a", (q) => seedFoundation(q, "a", "owner-a", { origins: ["https://shop.test"], master: "m".repeat(32), identitySecret: new TextEncoder().encode("i".repeat(32)) }));
  const env = { oncall: "oncall@relay.test", pager: "Pager@Relay.test", minimumVolume: 2 };
  let now = Date.parse("2026-12-08T12:30:30Z");
  await tenant(db.connect, "a", (q) =>
    q.query("INSERT INTO conversations(workspace_id,id,brand_id,token_hash,name,email,title,status,assigned,created_at,updated_at) VALUES('a','c1','default','','Customer','','Sent by email','open','',now(),now())"),
  );
  // Channel deliveries failing service-wide: an urgent alert.
  const deliveries = async (status: string, n: number) =>
    tenant(db.connect, "a", (q) =>
      q.query(
        `INSERT INTO channel_deliveries(workspace_id,id,part_id,conversation_id,channel,identity_id,address,status,created_at)
         SELECT 'a',gen_random_uuid()::text,gen_random_uuid()::text,'c1','email','i','x@shop.test',$1,$2 FROM generate_series(1,$3)`,
        [status, new Date(now - 10_000).toISOString(), n],
      ),
    );
  const ops = <T = Record<string, unknown>>(text: string, values: unknown[] = []) => tenant(db.connect, OPS_TENANT, async (q) => (await q.query<T>(text, values)).rows);
  await deliveries("failed", 4);
  await rollupWorkspace(db.connect, "a", { now });
  const first = await checkOperations(db.connect, env, { now });
  assert.equal(first.opened.length, 1);
  assert.deepEqual(first.firing.map((f) => [f.rule, f.severity]), [["delivery_failures", "urgent"]]);
  const opened = await ops<{ address: string; ops_event: string }>("SELECT address,ops_event FROM email_alerts WHERE kind='ops' ORDER BY address");
  assert.deepEqual(opened, [
    { address: "oncall@relay.test", ops_event: "opened" },
    { address: "pager@relay.test", ops_event: "opened" },
  ]);
  // Still failing next minute: nobody is paged again.
  now += 60_000;
  await rollupWorkspace(db.connect, "a", { now });
  await checkOperations(db.connect, env, { now });
  assert.equal((await ops("SELECT 1 FROM email_alerts WHERE address='pager@relay.test'")).length, 1);
  // Resolved: the on-call email says so; the pager gets nothing (a second email would page again).
  now += 20 * 60_000;
  await deliveries("sent", 50);
  for (let i = 0; i < 2; i++) {
    now += 60_000;
    await rollupWorkspace(db.connect, "a", { now });
    await checkOperations(db.connect, env, { now });
  }
  const after = await ops<{ address: string; ops_event: string }>("SELECT address,ops_event FROM email_alerts WHERE kind='ops' ORDER BY address,ops_event");
  assert.deepEqual(after, [
    { address: "oncall@relay.test", ops_event: "opened" },
    { address: "oncall@relay.test", ops_event: "resolved" },
    { address: "pager@relay.test", ops_event: "opened" },
  ]);
});

test("ops access: staff only, sessions hashed and ended on sign-out, every view audited, the page says nothing without a session", async () => {
  resetOpsMemory();
  const db = await testDatabase();
  const support = { issuer: "http://127.0.0.1:1", clientId: "c", clientSecret: "s", staff: ["Rae@relay-staff.test"] };
  const client = { ip: "203.0.113.9", userAgent: "test" };
  await assert.rejects(admitOps(db.connect, support, { email: "ada@example.test", subject: "ada" }, client), /isn't on Relay's staff list/);
  const s = await admitOps(db.connect, support, { email: "rae@relay-staff.test", subject: "rae" }, client);
  assert.match(s.token, /^relay_ops_[A-Za-z0-9]{40}$/);
  assert.equal((await resolveOps(db.connect, s.token))?.email, "rae@relay-staff.test");
  const ops = <T = Record<string, unknown>>(text: string) => tenant(db.connect, OPS_TENANT, async (q) => (await q.query<T>(text)).rows);
  assert.equal((await ops<{ n: number }>(`SELECT count(*)::int AS n FROM ops_sessions WHERE token_hash LIKE 'relay_ops_%'`))[0].n, 0, "kept as a hash");

  const page = (path: string, init: RequestInit = {}) => handleOps(new Request("https://relay.test" + path, init), { connect: db.connect, support });
  const anonymous = await page("/ops");
  const body = await anonymous.text();
  assert.match(body, /Sign in with your Relay staff account/);
  assert.doesNotMatch(body, /Service objectives/);
  assert.match(anonymous.headers.get("content-security-policy") ?? "", /default-src 'none'; style-src 'sha256-/);
  assert.match(await (await page("/ops", { headers: { cookie: "relay_ops=relay_ops_" + "x".repeat(40) } })).text(), /Sign in with your Relay staff account/, "a made-up token is no session");
  const signedIn = await page("/ops", { headers: { cookie: "relay_ops=" + s.token } });
  const html = await signedIn.text();
  assert.equal(signedIn.status, 200);
  assert.match(html, /Service objectives/);
  assert.match(html, /The messenger and the inbox available/);
  assert.match(html, /No open alerts\./);
  assert.match(await (await page("/ops?error=OPS_NOT_STAFF")).text(), /isn&#39;t on Relay&#39;s staff list/);
  assert.equal((await page("/ops/anything")).status, 404);
  // Signing out from another site is refused; from the page it ends the session.
  assert.equal((await page("/ops/signout", { method: "POST", headers: { cookie: "relay_ops=" + s.token, "sec-fetch-site": "cross-site" } })).status, 403);
  assert.ok(await resolveOps(db.connect, s.token));
  await signOutOps(db.connect, s.token);
  assert.equal(await resolveOps(db.connect, s.token), null);
  const audit = await ops<{ action: string; actor_name: string | null }>("SELECT action,actor_name FROM audit_events WHERE action LIKE 'ops.%' ORDER BY seq");
  assert.deepEqual(
    audit.map((a) => a.action),
    ["ops.sign_in_refused", "ops.signed_in", "ops.viewed", "ops.signed_out"],
  );
  assert.equal(audit[2].actor_name, "Relay staff (rae@relay-staff.test)");
  // Not set up: the page says so and offers no sign-in.
  const off = await handleOps(new Request("https://relay.test/ops"), { connect: db.connect });
  assert.match(await off.text(), /Staff sign-in isn't set up for this deployment\./);
  // handleApi routes /ops and counts its requests like any other.
  const env = { connect: db.connect, sessionSecret: "s".repeat(32), identityMaster: "m".repeat(32), bridgeSecret: "b".repeat(32), support } as ApiEnvironment;
  assert.equal((await handleApi(new Request("https://relay.test/ops"), env)).status, 200);
});

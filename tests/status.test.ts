import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { OPS_TENANT, afterCheck, ensureOpsTenant, resetOpsMemory } from "../server/ops";
import { emptyWindows, type Counts, type Windowed } from "../server/ops-rules";
import { buildSnapshot, dayVerdict, partStates } from "../server/status";
import { postIncident, readIncidents, type StatusEnvironment } from "../server/status-client";
import { feed, handleStatus, memoryStore, STATUS_STYLE, type StatusStore } from "../server/status-site";
import { admitOps, handleOps } from "../server/ops-access";
import { PARTS, postProblem, signStatus, snapshotProblem, SIGNATURE_HEADER, verifyStatus, type Snapshot } from "../lib/status";
import { argsToPost } from "../scripts/status-post";

/** Phase 17 L3a (docs/LAUNCH_STEP6.md; docs/LAUNCH_PLAN.md, decisions 25 to 29): the status page. */
const SECRET = "s".repeat(40);
const windows = (counts: Partial<Record<5 | 15 | 30 | 60 | 360, Counts>>): Windowed => ({ ...emptyWindows(), ...counts });
const T0 = Date.parse("2026-12-09T12:00:00Z");
/** A status Worker in memory, reached through `fetch` as Relay reaches the real one. */
function statusWorker(now = () => T0, staleAfterMs?: number) {
  const store = memoryStore();
  const env: StatusEnvironment = {
    origin: "https://status.relay.test",
    secret: SECRET,
    fetch: (async (url: string, init?: RequestInit) => handleStatus(new Request(url, init), store, { secret: SECRET, now, staleAfterMs })) as typeof fetch,
  };
  const get = async (path: string) => handleStatus(new Request(env.origin + path), store, { secret: SECRET, now, staleAfterMs });
  return { store, env, get };
}
const snapshot = (at: number, parts: Partial<Snapshot["parts"]> = {}): Snapshot => ({
  v: 1,
  at: new Date(at).toISOString(),
  parts: { messenger: "operational", inbox: "operational", live: "operational", zoe: "operational", ...parts },
  days: [
    { date: "2026-12-08", parts: { messenger: "met", inbox: "missed", live: "none", zoe: "met" } },
    { date: "2026-12-09", parts: { messenger: "met", inbox: "met", live: "met", zoe: "met" } },
  ],
});
async function signedPost(store: StatusStore, path: string, payload: unknown, now = T0, secret = SECRET) {
  const body = JSON.stringify(payload);
  return handleStatus(new Request("https://status.relay.test" + path, { method: "POST", body, headers: { [SIGNATURE_HEADER]: await signStatus(secret, body, now) } }), store, { secret: SECRET, now: () => now });
}

test("each part's state comes from its objectives: an outage, a burn rate over either line, or fine", () => {
  const min = 20;
  assert.deepEqual(partStates({}, min), { messenger: "operational", inbox: "operational", live: "operational", zoe: "operational" });
  // Half of the last 5 minutes' requests failing is an outage of both parts that depend on them.
  const failing = partStates({ request: windows({ 5: { total: 100, bad: 60 }, 60: { total: 1000, bad: 70 } }) }, min);
  assert.equal(failing.messenger, "outage");
  assert.equal(failing.inbox, "outage");
  assert.equal(failing.live, "operational");
  // Too few to judge stays operational.
  assert.equal(partStates({ request: windows({ 5: { total: 4, bad: 4 }, 60: { total: 4, bad: 4 } }) }, min).messenger, "operational");
  // A fast burn on Zoe's objective (14× over 5 minutes and an hour) is degraded, not an outage.
  const zoe = partStates({ zoe: windows({ 5: { total: 40, bad: 40 }, 60: { total: 400, bad: 300 } }) }, min);
  assert.equal(zoe.zoe, "degraded");
  assert.equal(zoe.messenger, "operational");
  // A slow burn (6× over 30 minutes and 6 hours) on the inbox's first screen.
  assert.equal(partStates({ inbox: windows({ 30: { total: 100, bad: 40 }, 360: { total: 1000, bad: 400 } }) }, min).inbox, "degraded");
  // A day's verdict: missed if any objective went over its budget, none without traffic.
  const messenger = PARTS.find((p) => p.id === "messenger")!;
  assert.equal(dayVerdict(messenger, {}), "none");
  assert.equal(dayVerdict(messenger, { request: { total: 10_000, bad: 5 }, message: { total: 100, bad: 4 } }), "met");
  assert.equal(dayVerdict(messenger, { request: { total: 10_000, bad: 20 } }), "missed", "over 0.1% of requests failed");
});

test("writes are signed with the shared secret, within five minutes, and checked before anything is kept", async () => {
  const body = JSON.stringify(snapshot(T0));
  const header = await signStatus(SECRET, body, T0);
  assert.ok(await verifyStatus(SECRET, body, header, T0));
  assert.ok(await verifyStatus(SECRET, body, header, T0 + 4 * 60_000));
  assert.equal(await verifyStatus(SECRET, body, header, T0 + 6 * 60_000), false, "too old");
  assert.equal(await verifyStatus(SECRET, body + " ", header, T0), false, "body changed");
  assert.equal(await verifyStatus("t".repeat(40), body, header, T0), false, "another secret");
  assert.equal(await verifyStatus("short", body, await signStatus("short", body, T0), T0), false, "a short secret signs nothing");
  assert.equal(await verifyStatus(SECRET, body, null, T0), false);
  assert.equal(snapshotProblem(snapshot(T0)), null);
  assert.match(snapshotProblem({ ...snapshot(T0), parts: { messenger: "fine" } }) ?? "", /every part's state/);
  assert.match(snapshotProblem({ ...snapshot(T0), workspace: "acme", days: [{ date: "2026-12-09", parts: { messenger: "met" } }] }) ?? "", /every part's verdict/);
  assert.equal(postProblem({ key: "k".repeat(16), title: "Slow", state: "investigating", message: "Looking." }), null);
  assert.match(postProblem({ key: "k".repeat(16), state: "investigating", message: "Looking." }) ?? "", /title/);
  assert.match(postProblem({ key: "k".repeat(16), title: "Slow", state: "panicking", message: "x" }) ?? "", /investigating/);
  assert.match(postProblem({ key: "k".repeat(16), title: "Slow", state: "identified", message: "x", impact: { billing: "outage" } }) ?? "", /no part called/);
  assert.match(postProblem({ title: "Slow", state: "identified", message: "x" }) ?? "", /idempotency key/);

  const { store } = statusWorker();
  const unsigned = await handleStatus(new Request("https://status.relay.test/v1/snapshot", { method: "POST", body }), store, { secret: SECRET, now: () => T0 });
  assert.equal(unsigned.status, 401);
  assert.equal((await signedPost(store, "/v1/snapshot", snapshot(T0), T0, "t".repeat(40))).status, 401);
  assert.equal((await signedPost(store, "/v1/snapshot", { v: 1 })).status, 400);
  assert.equal((await store.read()).snapshot, null, "nothing kept");
  assert.equal((await signedPost(store, "/v1/snapshot", snapshot(T0))).status, 200);
  // A late retry never replaces a newer snapshot.
  assert.deepEqual(await (await signedPost(store, "/v1/snapshot", snapshot(T0 - 60_000, { zoe: "outage" }))).json(), { kept: false });
  assert.equal((await store.read()).snapshot?.parts.zoe, "operational");
  // Without a secret configured, nothing can be written at all.
  const r = await handleStatus(new Request("https://status.relay.test/v1/snapshot", { method: "POST", body, headers: { [SIGNATURE_HEADER]: await signStatus(SECRET, body, T0) } }), store, { secret: "", now: () => T0 });
  assert.equal(r.status, 401);
});

test("the page shows each part in words with its bars, says so itself when snapshots stop, and has no script", async () => {
  let now = T0;
  const { store, get } = statusWorker(() => now);
  // Before any snapshot: it says Relay hasn't reported, and each part is unknown.
  let html = await (await get("/")).text();
  assert.match(html, /We can't see Relay's state right now\./);
  assert.match(html, /Relay hasn't reported yet\./);
  await signedPost(store, "/v1/snapshot", snapshot(T0, { live: "degraded" }));
  const page = await get("/");
  html = await page.text();
  assert.match(html, /Part of Relay is degraded\./);
  assert.match(html, /<h3>Live updates<\/h3><span class="degraded">Degraded<\/span>/);
  assert.match(html, /<h3>Messenger<\/h3><span class="operational">Operational<\/span>/);
  assert.match(html, /<ol class="bars" aria-label="Inbox, the last 2 days"><li class="missed" title="8 Dec 2026: below its objectives">/);
  assert.match(html, /Over 2 days, it met its objectives on 1 of the 2 days with traffic\./);
  assert.doesNotMatch(html, /<script/);
  // The CSP allows exactly the one stylesheet.
  const hash = createHash("sha256").update(STATUS_STYLE).digest("base64");
  assert.equal(page.headers.get("content-security-policy"), `default-src 'none'; style-src 'sha256-${hash}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`);
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  // Three minutes without a snapshot: the page says it can't see, rather than showing the old one as current.
  now = T0 + 3 * 60_000 + 1000;
  html = await (await get("/")).text();
  assert.match(html, /We can't see Relay's state right now\./);
  assert.match(html, /Relay last reported at <time datetime="2026-12-09T12:00:00.000Z">9 Dec 2026, 12:00 UTC<\/time>\./);
  assert.match(html, /<h3>Live updates<\/h3><span class="unknown">Unknown<\/span>/);
  assert.equal((await get("/elsewhere")).status, 404);
});

test("incidents: posted once per key, their stated effect wins until resolved, and every update is in the feed", async () => {
  let now = T0;
  const { store, env, get } = statusWorker(() => now);
  await signedPost(store, "/v1/snapshot", snapshot(T0));
  const key = "ops_" + "a".repeat(32);
  const { incident } = await postIncident(env, { key, title: "Messages <slow> to arrive", state: "investigating", message: "We're looking into it & will update.", impact: { messenger: "degraded" } }, now);
  assert.match(incident.id, /^inc_/);
  // The same post sent again (a double click, a retry) is kept once.
  const again = await postIncident(env, { key, title: "Messages <slow> to arrive", state: "investigating", message: "We're looking into it & will update.", impact: { messenger: "degraded" } }, now);
  assert.equal(again.incident.id, incident.id);
  assert.equal((await store.read()).incidents.length, 1);
  let html = await (await get("/")).text();
  assert.match(html, /Open incidents/);
  assert.match(html, /Messages &lt;slow&gt; to arrive/);
  assert.match(html, /Affects Messenger: degraded\./);
  assert.match(html, /<h3>Messenger<\/h3><span class="degraded">Degraded<\/span>/, "the incident wins over the measured state");
  assert.match(html, /Part of Relay is degraded\./);
  // An update that makes it an outage; then one that resolves it.
  now += 60_000;
  await postIncident(env, { key: "ops_" + "b".repeat(32), incident: incident.id, state: "identified", message: "A queue is backed up.", impact: { messenger: "outage", inbox: "degraded" } }, now);
  assert.match(await (await get("/")).text(), /<h3>Messenger<\/h3><span class="outage">Outage<\/span>/);
  // Snapshots stopped meanwhile? The incident still shows its effect, the rest are unknown.
  now += 5 * 60_000;
  html = await (await get("/")).text();
  assert.match(html, /<h3>Messenger<\/h3><span class="outage">Outage<\/span>/);
  assert.match(html, /<h3>Zoe, the AI agent<\/h3><span class="unknown">Unknown<\/span>/);
  await signedPost(store, "/v1/snapshot", snapshot(now), now);
  now += 60_000;
  await postIncident(env, { key: "ops_" + "c".repeat(32), incident: incident.id, state: "resolved", message: "Messages arrive as usual." }, now);
  html = await (await get("/")).text();
  assert.match(html, /Relay is working normally\./);
  assert.doesNotMatch(html, /Open incidents/);
  assert.match(html, /Past incidents[\s\S]*Messages &lt;slow&gt; to arrive[\s\S]*Resolved/);
  // An update to an incident that isn't there is refused.
  await assert.rejects(postIncident(env, { key: "ops_" + "d".repeat(32), incident: "inc_" + "x".repeat(20), state: "resolved", message: "?" }, now), /There's no such incident/);
  // The feed: each update, newest first, escaped; nothing about subscribers.
  const atom = await get("/feed.atom");
  assert.equal(atom.headers.get("content-type"), "application/atom+xml; charset=utf-8");
  const xml = await atom.text();
  const titles = [...xml.matchAll(/<entry><id>[^<]+<\/id><title>([^<]+)<\/title>/g)].map((m) => m[1]);
  assert.deepEqual(titles, ["Resolved: Messages &lt;slow&gt; to arrive", "Identified: Messages &lt;slow&gt; to arrive", "Investigating: Messages &lt;slow&gt; to arrive"]);
  assert.match(xml, /We&#39;re looking into it &amp; will update\./);
  assert.equal(feed({ snapshot: null, incidents: [], posts: {} }, "https://s.test").includes("<entry>"), false);
  // /ops reads the same incidents.
  assert.equal((await readIncidents(env))[0].updates.length, 3);
});

test("Relay's snapshot is read from the operations tenant's rollups, names no workspace, and is pushed after the check", async () => {
  resetOpsMemory();
  const db = await testDatabase();
  const ops = (text: string, values: unknown[] = []) => tenant(db.connect, OPS_TENANT, (q) => q.query(text, values));
  const { store, env } = statusWorker(() => Date.now());
  const now = Date.now();
  const minute = new Date(Math.floor(now / 60_000) * 60_000).toISOString();
  const hour = new Date(Math.floor(now / 3_600_000) * 3_600_000).toISOString();
  const yesterday = new Date(Math.floor(now / 3_600_000) * 3_600_000 - 86_400_000).toISOString();
  // Not set up: nothing is pushed.
  assert.equal(await afterCheck(db.connect, {}, now), false);
  await ensureOpsTenant(db.connect);
  // Requests in two workspaces this minute and hour; yesterday, the inbox's first screen was slow.
  for (const [subject, total, bad] of [["acme", 30, 20], ["globex", 30, 15]] as const) {
    await ops("INSERT INTO ops_minutes(workspace_id,signal,subject,minute,total,bad) VALUES($1,'request',$2,$3,$4,$5)", [OPS_TENANT, subject, minute, total, bad]);
    await ops("INSERT INTO ops_hours(workspace_id,signal,subject,hour,total,bad) VALUES($1,'request',$2,$3,$4,$5)", [OPS_TENANT, subject, hour, total, bad]);
  }
  await ops("INSERT INTO ops_hours(workspace_id,signal,subject,hour,total,bad) VALUES($1,'inbox','',$2,100,40)", [OPS_TENANT, yesterday]);
  const snap = await tenant(db.connect, OPS_TENANT, (q) => buildSnapshot(q, now, 20));
  assert.equal(snapshotProblem(snap), null);
  assert.equal(snap.parts.messenger, "outage", "35 of 60 requests failed in the last 5 minutes");
  assert.equal(snap.days.length, 90);
  const today = snap.days[89];
  assert.equal(today.date, new Date(now).toISOString().slice(0, 10));
  assert.equal(today.parts.messenger, "missed");
  assert.equal(today.parts.zoe, "none");
  assert.equal(snap.days[88].parts.inbox, "missed");
  assert.doesNotMatch(JSON.stringify(snap), /acme|globex/, "no workspace id leaves Relay");

  // Pushed after the check: the status Worker keeps it, and /ops knows when.
  assert.equal(await afterCheck(db.connect, { status: env, minimumVolume: 20 }, now), true);
  assert.equal((await store.read()).snapshot?.parts.messenger, "outage");
  assert.equal(((await ops("SELECT at FROM ops_marks WHERE name='status_pushed'")).rows[0] as { at: Date }).at.toISOString(), new Date(now).toISOString());
  // When the status Worker can't be reached, the push says so by fingerprint only and the sweep carries on.
  const logged: unknown[][] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void logged.push(a);
  try {
    const down = { ...env, fetch: (async () => Promise.reject(new Error("connect ECONNREFUSED 10.1.2.3:443 secret=" + SECRET))) as typeof fetch };
    assert.equal(await afterCheck(db.connect, { status: down, minimumVolume: 20 }, now + 60_000), false);
  } finally {
    console.error = real;
  }
  assert.equal(logged.length, 1);
  assert.doesNotMatch(JSON.stringify(logged), /ECONNREFUSED|10\.1\.2\.3|sss/);
});

test("/ops posts incidents for signed-in staff only, from its own page, and keeps an audit copy", async () => {
  resetOpsMemory();
  const db = await testDatabase();
  const support = { issuer: "http://127.0.0.1:1", clientId: "c", clientSecret: "s", staff: ["rae@relay-staff.test"] };
  const s = await admitOps(db.connect, support, { email: "rae@relay-staff.test", subject: "rae" }, { ip: null, userAgent: null });
  const { store, env } = statusWorker(() => Date.now());
  const page = (path: string, init: RequestInit = {}, status: StatusEnvironment | null = env) =>
    handleOps(new Request("https://relay.test" + path, init), { connect: db.connect, support, ops: { status: status ?? undefined } });
  const form = (fields: Record<string, string>) => new URLSearchParams(fields).toString();
  const signedIn = { cookie: "relay_ops=" + s.token, "content-type": "application/x-www-form-urlencoded" };
  const fields = { key: "ops_" + "k".repeat(32), title: "Live updates are late", state: "investigating", impact_live: "degraded", impact_zoe: "", message: "Updates take about a minute." };

  // The page: no reload of its own while staff may be typing, and the form.
  let html = await (await page("/ops", { headers: signedIn })).text();
  assert.match(html, /<h2 id="status">Status page<\/h2>/);
  assert.match(html, /It hasn't taken Relay's state yet\./);
  assert.match(html, /<button type="submit">Post incident<\/button>/);
  assert.doesNotMatch(html, /http-equiv="refresh"/);
  // Not signed in, or from another site: nothing is posted.
  assert.equal((await page("/ops/status/incidents", { method: "POST", body: form(fields), headers: { "content-type": "application/x-www-form-urlencoded" } })).status, 302);
  assert.equal((await page("/ops/status/incidents", { method: "POST", body: form(fields), headers: { ...signedIn, "sec-fetch-site": "cross-site" } })).status, 403);
  assert.equal((await store.read()).incidents.length, 0);
  // Missing a message: said, with what was typed kept.
  const missing = await page("/ops/status/incidents", { method: "POST", body: form({ ...fields, message: "" }), headers: signedIn });
  assert.equal(missing.status, 400);
  html = await missing.text();
  assert.match(html, /<p role="alert">Say what&#39;s happening\.<\/p>/);
  assert.match(html, /value="Live updates are late"/);
  // Posted: the status page has it, the audit log has a copy, and the page says so.
  const posted = await page("/ops/status/incidents", { method: "POST", body: form(fields), headers: signedIn });
  assert.equal(posted.status, 303);
  assert.equal(posted.headers.get("location"), "/ops?status=posted#status");
  const [incident] = (await store.read()).incidents;
  assert.deepEqual(incident.impact, { live: "degraded" });
  html = await (await page("/ops?status=posted", { headers: signedIn })).text();
  assert.match(html, /Posted to the status page\./);
  assert.match(html, new RegExp(`action="/ops/status/incidents/${incident.id}"`));
  const audit = (await tenant(db.connect, OPS_TENANT, (q) => q.query<{ actor_name: string; target_id: string; details: Record<string, unknown> }>("SELECT actor_name,target_id,details FROM audit_events WHERE action='ops.status_posted'"))).rows;
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_name, "Relay staff (rae@relay-staff.test)");
  assert.equal(audit[0].target_id, incident.id);
  assert.deepEqual(audit[0].details, { email: "rae@relay-staff.test", state: "investigating", message: "Updates take about a minute.", impact: { live: "degraded" }, title: "Live updates are late" });
  // Resolved from its own form.
  await page(`/ops/status/incidents/${incident.id}`, { method: "POST", body: form({ key: "ops_" + "r".repeat(32), state: "resolved", message: "Back to normal." }), headers: signedIn });
  assert.ok((await store.read()).incidents[0].resolvedAt);
  // The status page can't be reached: nothing posted, and staff are told how else to post.
  const down = { ...env, fetch: (async () => Promise.reject(new Error("down"))) as typeof fetch };
  const failed = await page("/ops/status/incidents", { method: "POST", body: form({ ...fields, key: "ops_" + "z".repeat(32) }), headers: signedIn }, down);
  assert.equal(failed.status, 502);
  html = await failed.text();
  assert.match(html, /couldn&#39;t be reached, so nothing was posted\. Try again, or use npm run status:post\./);
  assert.match(html, /The status page couldn't be read just now/);
  // Not set up: the section says so and offers no form.
  html = await (await page("/ops", { headers: signedIn }, null)).text();
  assert.match(html, /The status page isn't set up for this deployment\./);
  assert.doesNotMatch(html, /Post incident/);
  assert.match(html, /http-equiv="refresh"/);
});

test("npm run status:post turns its arguments into the same post, and refuses what the page would", () => {
  const post = argsToPost(["--title", "Email is delayed", "--state", "investigating", "--affects", "messenger=degraded", "--message", "Looking into it."]);
  assert.ok(post !== "list");
  assert.equal(post.title, "Email is delayed");
  assert.deepEqual(post.impact, { messenger: "degraded" });
  assert.match(post.key, /^cli_[a-f0-9]{32}$/);
  assert.equal(argsToPost(["--list"]), "list");
  assert.throws(() => argsToPost(["--title", "x", "--state", "investigating", "--affects", "billing=outage", "--message", "m"]), /--affects takes part=degraded or part=outage/);
  assert.throws(() => argsToPost(["--title", "x", "--state", "fine", "--message", "m"]), /--state investigating\|identified\|monitoring\|resolved/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { setContactAttributes } from "../server/contact-attributes";
import { command } from "../server/conversations";
import { erase, findSubject } from "../server/erasure";
import { runJob, type Job } from "../server/jobs";
import { dueInApp, outboundSweep } from "../server/outbound";
import { getIdentity, mergeVisitorIdentity, seedFoundation } from "../server/people";
import { setSubscription } from "../server/subscriptions";
import { resumeWorkflow, startWorkflows } from "../server/workflow-engine";
import { watchSegments } from "../server/workflow-openings";
import { pageVisited, runTimedWorkflows } from "../server/workflow-triggers";
import { blankDefinition } from "../lib/outbound";
import { opensWithMessage, problems, validate } from "../lib/workflow-definition";

/**
 * Outbound's links to workflows (phase 13, O9b; docs/OUTBOUND_STEP16.md): people joining and leaving
 * segments, conversations a workflow starts (as outbound messages, by outbound's rules), what it may
 * say before they answer, and series it starts. Times are given or quiet hours off: nothing here
 * depends on when it runs.
 */
const MIN = 60_000, DAY = 86_400_000;
type Who = { identityId: string; contactId: string };
const step = (type: string, options: Record<string, unknown> = {}) => ({ id: crypto.randomUUID(), type, options });
const path = (id: string, steps: unknown[], next: unknown = { type: "end" }) => ({ id, label: "", steps, next });
const hello = step("message", { text: "Hello! Need a hand?" });
const group = (value: string) => ({ match: "all", rules: [{ field: "attribute", key: "group", op: "is", value }] });

async function setup() {
  const db = await testDatabase();
  const env: ApiEnvironment = { connect: db.connect, sessionSecret: "s".repeat(40), identityMaster: "m".repeat(40), bridgeSecret: "b".repeat(40), realtimeUrl: "wss://relay.test/realtime", storageTransport: "local-pglite" };
  const sql = <T = any>(q: string, values: unknown[] = [], w = "a") => tenant(db.connect, w, async (x) => (await x.query<T>(q, values)).rows);
  const agent = async (to: string, data?: unknown, w = "a") => {
    const r = await bridgeAgentRequest(
      new Request("https://app.test/api/agent/" + to, {
        method: data === undefined ? "GET" : "POST",
        headers: { origin: "https://app.test", "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      }),
      "owner-" + w,
      { RELAY_AGENT_INBOX_V1: "true", RELAY_STORAGE_AUTHORITY: "postgres", RELAY_API_ORIGIN: "https://relay.test", RELAY_WORKSPACE_ID: w, RELAY_BRIDGE_SECRET: env.bridgeSecret },
      (x) => handleApi(x, env),
    );
    return { status: r.status, body: (await r.json()) as any };
  };
  for (const w of ["a", "b"]) {
    await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: [], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    await sql("UPDATE workspace_features SET enabled=true WHERE name IN ('settings_v1','segments_v1','outbound_v1','outbound_series_v1','workflows_v1')", [], w);
    await agent("subscription-settings", { action: "create", name: "Tips", consent: "opt_out", channel: "in_app" }, w);
  }
  const limits = (capCount: number, quiet = ["00:00", "00:00"]) => agent("outbound-settings", { capCount, capDays: 7, quietStart: quiet[0], quietEnd: quiet[1], timezone: "UTC" });
  await limits(50);
  await sql("INSERT INTO tags(workspace_id,id,name) VALUES('a','vip','VIP')");
  const TIPS = ((await agent("subscription-settings")).body.types as { id: string; name: string }[]).find((t) => t.name === "Tips")!.id;
  const flag = (on: boolean) => sql("UPDATE workspace_features SET enabled=$1 WHERE name='outbound_workflows_v1'", [on]);
  const open = (x: Record<string, unknown> = {}) => ({ subscriptionTypeId: TIPS, quietHours: false, repeatDays: null, ...x });
  /** `seen`: they've had the messenger open. */
  const person = (name: string, attributes: Record<string, string> = {}, seen = true, kind: "user" | "anonymous" = "user") =>
    tenant(db.connect, "a", async (q) => {
      const who = (await getIdentity(q, "a", kind, name, { name, email: `${name}@example.com` })) as Who;
      if (Object.keys(attributes).length) await setContactAttributes(q, "a", who.contactId, attributes, { define: true });
      if (seen)
        await q.query("INSERT INTO messenger_sessions(workspace_id,id,identity_id,brand_id,secret_hash,page_url,locale,expires_at) VALUES('a',$1,$2,'default','x','https://shop.test','en',now()+interval '1 day')", [crypto.randomUUID(), who.identityId]);
      return who;
    });
  const set = (who: Who, attributes: Record<string, string>) => tenant(db.connect, "a", (q) => setContactAttributes(q, "a", who.contactId, attributes, { define: true }));
  const handlers = {
    "workflow.start": (j: Job) => startWorkflows(db.connect, j),
    "workflow.resume": (j: Job) => resumeWorkflow(db.connect, j),
    "workflow.timed": (j: Job) => runTimedWorkflows(db.connect, j),
  };
  const drain = async () => {
    for (let i = 0; i < 200; i++) {
      const job = (await sql<{ id: string }>("SELECT id FROM jobs WHERE kind LIKE 'workflow.%' AND state IN ('queued','running') ORDER BY created_at LIMIT 1"))[0];
      if (!job) return;
      await runJob(db.connect, "a", job.id, handlers);
    }
    throw new Error("Jobs never settled");
  };
  const publish = async (name: string, trigger: unknown, paths: unknown[], when?: unknown) => {
    const made = await agent("workflow", { action: "create", name, definition: { trigger, ...(when ? { when } : {}), paths } });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const r = await agent("workflow", { action: "publish", id: made.body.workflow.id, version: made.body.workflow.version });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return made.body.workflow.id as string;
  };
  const act = async (id: string, action: string) => {
    const r = await agent("workflow", { action, id, version: (await agent(`workflows?id=${id}`)).body.workflow.version });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  const visit = async (who: Who, url = "https://shop.test/pricing") => {
    const r = await tenant(db.connect, "a", (q) => pageVisited(q, "a", { identityId: who.identityId, brandId: "default" }, url));
    await drain();
    return r;
  };
  const runs = (id: string) => sql<{ id: string; status: string; reason: string; error: string; conversation_id: string | null; contact_id: string | null; trigger: string }>("SELECT id,status,reason,error,conversation_id,contact_id,trigger FROM workflow_runs WHERE workflow_id=$1 ORDER BY started_at,id", [id]);
  const steps = (run: string) => sql<{ label: string; result: string; detail: any }>("SELECT label,result,detail FROM workflow_run_steps WHERE run_id=$1 ORDER BY seq", [run]);
  const talks = (who: Who) => sql<{ id: string; status: string; title: string; outbound_message_id: string | null }>("SELECT id,status,title,outbound_message_id FROM conversations WHERE primary_identity_id=$1 ORDER BY created_at,id", [who.identityId]);
  const said = async (conversation: string) => (await sql<{ body: string }>("SELECT body FROM conversation_parts WHERE conversation_id=$1 AND kind='workflow_message' ORDER BY seq", [conversation])).map((r) => r.body);
  const reply = (who: Who, conversationId: string, text = "Yes please") => tenant(db.connect, "a", (q) => command(q, "a", { type: "contact", identityId: who.identityId, brandId: "default" }, crypto.randomUUID(), { action: "reply", conversationId, text } as never));
  const write = (who: Who, text = "Hi") => tenant(db.connect, "a", (q) => command(q, "a", { type: "contact", identityId: who.identityId, brandId: "default" }, crypto.randomUUID(), { action: "start", text })) as Promise<{ conversationId: string }>;
  const segment = async (name: string, definition: unknown = group(name)) => {
    const id = crypto.randomUUID();
    await sql("INSERT INTO segments(workspace_id,id,name,definition,created_by,updated_by) VALUES('a',$1,$2,$3,'owner','owner')", [id, name, JSON.stringify(definition)]);
    return id;
  };
  const watch = async (at: Date) => {
    const n = await watchSegments(db.connect, "a", at);
    await drain();
    return n;
  };
  return { db, sql, agent, flag, limits, open, person, set, drain, publish, act, visit, runs, steps, talks, said, reply, write, segment, watch, TIPS };
}

test("outbound's links to workflows: their definitions, off by default, and what publishing refuses", async () => {
  // Only one whose first words are to the person may start a conversation.
  const opens = (paths: unknown[]) => opensWithMessage(validate({ trigger: { type: "page_visit" }, paths }));
  assert.equal(opens([path("A", [hello])]), true);
  assert.equal(opens([path("A", [], { type: "goto", path: "B" }), path("B", [hello])]), true);
  assert.equal(opens([path("A", [step("tag_add", { tagId: "x" }), hello])]), false);
  assert.equal(opens([path("A", [])]), false);
  const bad = problems(validate({ trigger: { type: "segment_entered", options: { open: { subscriptionTypeId: "" } } }, paths: [path("A", [step("tag_add", { tagId: "x" })])] }));
  assert.match(bad.join(" "), /Choose the segment/);
  assert.match(bad.join(" "), /Choose the subscription/);
  assert.match(bad.join(" "), /first thing it does/);
  assert.throws(() => validate({ trigger: { type: "page_visit", options: { open: { subscriptionTypeId: "x", repeatDays: 0 } } }, paths: [path("A", [hello])] }), /1 to 365 days/);
  assert.equal(validate({ trigger: { type: "first_message", options: { open: { subscriptionTypeId: "x" } } }, paths: [path("A", [hello])] }).trigger.options.open, undefined, "only triggers that find people may");

  const t = await setup();
  try {
    const who = await t.person("ada");
    const def = { trigger: { type: "page_visit", options: { open: t.open() } }, paths: [path("A", [hello])] };
    const make = async (definition: unknown) => {
      const made = await t.agent("workflow", { action: "create", name: "W " + crypto.randomUUID().slice(0, 8), definition });
      if (!made.body.workflow) return made;
      return t.agent("workflow", { action: "publish", id: made.body.workflow.id, version: made.body.workflow.version });
    };
    // Off: refused in words, and nothing offered.
    const refused = await make(def);
    assert.notEqual(refused.status, 200);
    assert.match(JSON.stringify(refused.body), /aren't turned on for workflows/);
    const made = await t.agent("workflow", { action: "create", name: "Plain", trigger: "page_visit" });
    const offered = (await t.agent(`workflows?id=${made.body.workflow.id}`)).body.options;
    assert.deepEqual([offered.links, offered.segments, offered.series], [false, [], []]);
    assert.ok(!(await t.agent("workflows")).body.triggers.some((x: any) => x.trigger === "segment_entered"));
    await t.flag(true);
    const now = (await t.agent(`workflows?id=${made.body.workflow.id}`)).body.options;
    assert.equal(now.links, true);
    assert.ok(now.segments.length && now.subscriptions.some((s: any) => s.id === t.TIPS));
    // What it names must be there.
    const company = crypto.randomUUID();
    await t.sql("INSERT INTO segments(workspace_id,id,name,target,definition,created_by,updated_by) VALUES('a',$1,'Firms','companies','{\"match\":\"all\",\"rules\":[]}','owner','owner')", [company]);
    for (const [d, says] of [
      [{ ...def, trigger: { type: "segment_entered", options: { segmentId: "gone" } } }, /segment doesn't exist/],
      [{ ...def, trigger: { type: "segment_entered", options: { segmentId: company } } }, /segment is of companies/],
      [{ ...def, trigger: { type: "page_visit", options: { open: t.open({ subscriptionTypeId: "gone" }) } } }, /isn't available/],
      [{ trigger: { type: "first_message" }, paths: [path("A", [step("series_start", { seriesId: "gone" })])] }, /series doesn't exist/],
    ] as const) {
      const r = await make(d);
      assert.notEqual(r.status, 200);
      assert.match(JSON.stringify(r.body), says);
    }
    // Turned off again, a live one starts nothing; another workspace has none of it.
    const id = await t.publish("Pricing", def.trigger, def.paths);
    await t.flag(false);
    assert.equal(await t.visit(who), false);
    assert.equal((await t.talks(who)).length, 0);
    assert.equal((await t.runs(id)).length, 0);
    assert.equal((await t.agent(`workflows?id=${id}`, undefined, "b")).status, 404);
    assert.equal((await t.agent(`workflow-runs?workflow=${id}`, undefined, "b")).body.runs?.length ?? 0, 0);
  } finally {
    await t.db.close();
  }
});

test("a page visit starts a conversation: an outbound message, closed until they reply, once each, by outbound's limits", async () => {
  const t = await setup();
  try {
    await t.flag(true);
    const [ada, bob, cat, dan, eve] = [await t.person("ada"), await t.person("bob"), await t.person("cat"), await t.person("dan"), await t.person("eve")];
    const trigger = { type: "page_visit", options: { url: "/pricing", open: t.open() } };
    const id = await t.publish("Pricing help", trigger, [path("A", [hello, step("message", { text: "Ask away." })])]);

    assert.equal(await t.visit(ada, "https://shop.test/about"), false, "another page");
    assert.equal(await t.visit(ada), true, "the messenger is told to ask again");
    const [c] = await t.talks(ada);
    assert.equal(c.status, "closed");
    assert.equal(c.title, "Hello! Need a hand?");
    assert.deepEqual(await t.said(c.id), ["Hello! Need a hand?", "Ask away."]);
    const [run] = await t.runs(id);
    assert.deepEqual([run.status, run.conversation_id, run.contact_id], ["completed", c.id, null]);
    // One outbound entry, on the workflow's own message, which Outbound doesn't list and the audit log leaves out.
    const [m] = await t.sql("SELECT id,type,state,workflow_id FROM outbound_messages WHERE workflow_id=$1", [id]);
    assert.equal(c.outbound_message_id, m.id);
    assert.deepEqual((await t.sql("SELECT status,conversation_id FROM outbound_entries WHERE message_id=$1", [m.id])), [{ status: "sent", conversation_id: c.id }]);
    assert.ok(!JSON.stringify((await t.agent("outbound")).body).includes(m.id));
    assert.equal((await t.agent(`outbound-message?id=${m.id}`)).status, 404);
    assert.equal((await t.sql("SELECT 1 FROM audit_events WHERE target_id=$1", [m.id])).length, 0);
    // The messenger opens on it until they've seen it.
    const ctx = { pageUrl: "https://shop.test/pricing", device: "desktop" as const, locale: "en" };
    assert.equal((await tenant(t.db.connect, "a", (q) => dueInApp(q, "a", { ...ada, brandId: "default" }, ctx)))[0]?.conversationId, c.id);
    assert.equal((await tenant(t.db.connect, "a", (q) => dueInApp(q, "a", { ...bob, brandId: "default" }, ctx))).length, 0);

    // Once: not on the next visit, nor in a conversation of their own, though others get it there.
    await t.visit(ada, "https://shop.test/pricing?again");
    assert.equal((await t.talks(ada)).length, 1);
    await t.reply(ada, c.id);
    assert.equal((await t.talks(ada))[0].status, "open", "their reply opens it");
    await t.visit(ada, "https://shop.test/pricing/team");
    assert.equal((await t.said(c.id)).length, 2);
    const theirs = (await t.write(bob)).conversationId;
    assert.equal(await t.visit(bob), false);
    assert.equal((await t.said(theirs)).length, 2);
    assert.equal((await t.talks(bob)).length, 1);

    // Unsubscribed: it doesn't start, and the log says so once however many pages they open. Subscribed again, it does.
    await tenant(t.db.connect, "a", (q) => setSubscription(q, "a", cat.contactId, t.TIPS, "opted_out", "teammate", "owner"));
    await t.visit(cat);
    await t.visit(cat, "https://shop.test/pricing/2");
    assert.equal((await t.talks(cat)).length, 0);
    const skipped = (await t.runs(id)).filter((r) => r.contact_id === cat.contactId);
    assert.equal(skipped.length, 1);
    assert.deepEqual([skipped[0].status, skipped[0].reason], ["skipped", "Not subscribed to Tips."]);
    const shown = (await t.agent(`workflow-runs?workflow=${id}`)).body.runs.find((r: any) => r.id === skipped[0].id);
    assert.deepEqual([shown.person, shown.conversationId], ["cat", null]);
    await tenant(t.db.connect, "a", (q) => setSubscription(q, "a", cat.contactId, t.TIPS, "opted_in", "teammate", "owner"));
    await t.visit(cat);
    assert.equal((await t.talks(cat)).length, 1);

    // Over the workspace's cap; and quiet hours, when it keeps to them.
    await t.limits(0 + 1);
    await t.sql("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,live_version,created_by,updated_by) VALUES('a','other','banner','Other','live','{}',1,'owner','owner')");
    await t.sql("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) VALUES('a','other',1,'{}','owner')");
    await t.sql("INSERT INTO outbound_entries(workspace_id,id,message_id,version,contact_id,entry_key,variant,status,entered_at) VALUES('a','cap','other',1,$1,'k','message','sent',now())", [dan.contactId]);
    await t.visit(dan);
    assert.equal((await t.talks(dan)).length, 0);
    assert.match((await t.runs(id)).find((r) => r.contact_id === dan.contactId)!.reason, /Over the workspace's cap/);
    await t.act(id, "pause");
    // Quiet from an hour ago until an hour from now, whenever this runs.
    const clock = (n: number) => new Date(Date.now() + n).toISOString().slice(11, 16);
    await t.limits(50, [clock(-60 * MIN), clock(60 * MIN)]);
    const quiet = await t.publish("Quiet", { type: "page_visit", options: { open: t.open({ quietHours: true }) } }, [path("A", [hello])]);
    await t.visit(eve);
    assert.equal((await t.talks(eve)).length, 0);
    assert.match((await t.runs(quiet))[0].reason, /Quiet hours/);
    await t.limits(50);
    await t.visit(eve);
    assert.equal((await t.talks(eve)).length, 1);

    // Blocked people are left alone, and a removed person's skipped runs go with them.
    const fay = await t.person("fay");
    await t.sql("UPDATE contacts SET blocked_at=now(),blocked_by='owner' WHERE id=$1", [fay.contactId]);
    await t.visit(fay);
    assert.equal((await t.talks(fay)).length, 0);
    await tenant(t.db.connect, "a", async (q) => erase(q, "a", (await findSubject(q, "a", { contactId: dan.contactId }))!));
    assert.equal((await t.sql("SELECT 1 FROM workflow_runs WHERE contact_id=$1", [dan.contactId])).length, 0);
  } finally {
    await t.db.close();
  }
});

test("until they answer, what a workflow says later is outbound too; again after some days; only the first workflow starts one", async () => {
  const t = await setup();
  try {
    await t.flag(true);
    const ada = await t.person("ada", { group: "vip" });
    const first = await t.publish(
      "First",
      { type: "page_visit", options: { open: t.open({ repeatDays: 7 }) } },
      [path("A", [hello, step("wait", { seconds: 600 }), step("message", { text: "Still there?" }), step("snooze", { seconds: 600 }), step("tag_add", { tagId: "vip" })])],
      { match: "all", items: [{ field: "conversation.channel", op: "is", value: "messenger" }, { field: "contact.attribute", key: "group", op: "is", value: "vip" }] },
    );
    const second = await t.publish("Second", { type: "page_visit", options: { open: t.open() } }, [path("A", [step("message", { text: "Second" })])]);
    await t.visit(ada);
    const [c] = await t.talks(ada);
    assert.deepEqual(await t.said(c.id), ["Hello! Need a hand?"]);
    assert.equal((await t.runs(second)).length, 0, "only one starts a conversation");
    await t.visit(ada, "https://shop.test/next");
    assert.equal((await t.talks(ada)).length, 1, "nor does another a moment later");
    assert.deepEqual((await t.runs(second)).map((r) => [r.status, r.reason]), [["skipped", "Another workflow had just started a conversation with them."]]);
    // Ten minutes on, they haven't answered and they're over the cap: not said, and the workflow goes on.
    const later = async (run: string) => {
      await t.sql("UPDATE workflow_runs SET wait_until=now()-interval '1 second' WHERE id=$1", [run]);
      await t.sql("UPDATE outbound_entries SET entered_at=entered_at-interval '10 minutes' WHERE conversation_id=$1", [c.id]);
      await tenant(t.db.connect, "a", async (q) => (await import("../server/jobs")).enqueueJob(q, "a", "workflow.resume", { runId: run, due: true }, {}));
      await t.drain();
    };
    await t.limits(1);
    const [run] = await t.runs(first);
    assert.equal(run.status, "waiting");
    await later(run.id);
    assert.deepEqual(await t.said(c.id), ["Hello! Need a hand?"]);
    const trace = await t.steps(run.id);
    assert.match(trace.find((s) => s.result === "not sent")!.detail.reason, /cap/);
    assert.ok(trace.some((s) => s.result === "skipped" && /haven't answered/.test(s.detail?.reason ?? "")), "it can't be snoozed open");
    assert.equal((await t.runs(first))[0].status, "completed");
    assert.equal((await t.talks(ada))[0].status, "closed");

    // Allowed again after a week, which hasn't passed; then it has.
    await t.limits(50);
    await t.act(second, "pause");
    await t.visit(ada, "https://shop.test/2");
    assert.equal((await t.talks(ada)).length, 1);
    await t.sql("UPDATE outbound_entries SET entered_at=entered_at-interval '8 days'");
    await t.sql("UPDATE workflow_runs SET started_at=started_at-interval '8 days'");
    await t.visit(ada, "https://shop.test/3");
    assert.equal((await t.talks(ada)).length, 2);
    // Answered: what it says is an ordinary message, whatever the limits.
    const [again] = (await t.runs(first)).filter((r) => r.status === "waiting");
    await t.limits(1);
    await t.sql("UPDATE conversations SET last_contact_reply_at=now(),status='open' WHERE id=$1", [again.conversation_id]);
    await later(again.id);
    assert.deepEqual(await t.said(again.conversation_id!), ["Hello! Need a hand?", "Still there?"]);
  } finally {
    await t.db.close();
  }
});

test("segments: joining and leaving are noticed; whoever was in it, an edit of its rules, a pause and a merge set nothing off", async () => {
  const t = await setup();
  try {
    await t.flag(true);
    const vip = await t.segment("vip");
    const [old, ada, bob] = [await t.person("old", { group: "vip" }), await t.person("ada", { group: "none" }), await t.person("bob", { group: "none" }, false)];
    const joined = await t.publish("Joined", { type: "segment_entered", options: { segmentId: vip, open: t.open() } }, [path("A", [hello])]);
    const left = await t.publish("Left", { type: "segment_left", options: { segmentId: vip } }, [path("A", [step("tag_add", { tagId: "vip" })])]);
    let at = Date.now();
    const next = (ms = 6 * MIN) => new Date((at += ms));
    assert.equal(await t.watch(new Date(at)), 0, "the first look only takes note");
    assert.equal((await t.talks(old)).length, 0);

    await t.set(ada, { group: "vip" });
    await t.set(bob, { group: "vip" });
    assert.equal(await t.watch(next(2 * MIN)), 0, "not due for five minutes");
    assert.equal(await t.watch(next()), 2);
    assert.equal((await t.talks(ada)).length, 1);
    assert.equal((await t.talks(old)).length, 0);
    // Someone who has never opened the messenger has nowhere to be shown it.
    const bobs = (await t.runs(joined)).find((r) => r.contact_id === bob.contactId)!;
    assert.deepEqual([bobs.status, /haven't opened the messenger/.test(bobs.reason)], ["skipped", true]);
    assert.equal(await t.watch(next()), 0, "noticed once");

    // Leaving: without permission to start a conversation it runs only in one that's open.
    const theirs = (await t.write(old)).conversationId;
    await t.set(old, { group: "none" });
    await t.set(bob, { group: "none" });
    assert.equal(await t.watch(next()), 2);
    const gone = await t.runs(left);
    assert.deepEqual(gone.map((r) => [r.status, r.conversation_id]), [["completed", theirs]]);

    // Its rules edited: whoever that brings in or drops didn't join or leave.
    await t.sql("UPDATE segments SET definition=$2 WHERE id=$1", [vip, JSON.stringify(group("none"))]);
    assert.equal(await t.watch(next()), 0);
    await t.set(ada, { group: "none" });
    assert.equal(await t.watch(next()), 1, "changes after the edit count");
    assert.equal((await t.talks(ada)).length, 1, "but she's had it");

    // Paused, then live again: who came in meanwhile didn't join while it was watching.
    await t.act(joined, "pause");
    await t.act(left, "pause");
    await t.watch(next());
    const cat = await t.person("cat", { group: "none" });
    await t.watch(next());
    await t.act(joined, "resume");
    assert.equal(await t.watch(next()), 0);
    assert.equal((await t.talks(cat)).length, 0);
    // A merge moves their place with them.
    const visitor = await t.person("visitor", { group: "none" }, true, "anonymous");
    assert.equal(await t.watch(next()), 1, "a visitor joins");
    const signedIn = await t.person("signedin");
    await tenant(t.db.connect, "a", (q) => mergeVisitorIdentity(q, "a", visitor.identityId, signedIn.contactId));
    assert.equal(await t.watch(next()), 0);
    assert.deepEqual((await t.sql("SELECT contact_id FROM segment_watch_members WHERE contact_id=ANY($1::text[])", [[visitor.contactId, signedIn.contactId]])).map((r: any) => r.contact_id), [signedIn.contactId]);
    // Brought in by an import: they were like that where they came from.
    const moved = await t.person("moved", { group: "none" });
    await t.sql("INSERT INTO import_map(workspace_id,object_type,source_id,relay_id,run_id,created_at) VALUES('a','contact','ic-1',$1,'run',$2)", [moved.contactId, new Date(at + MIN).toISOString()]);
    assert.equal(await t.watch(next()), 0);
    // Not looked at for over a day: taken as it is.
    await t.person("eve", { group: "none" });
    assert.equal(await t.watch(next(2 * DAY)), 0);
    // One archived is watched by nobody, and it's safe.
    await t.sql("UPDATE segments SET archived_at=now() WHERE id=$1", [vip]);
    assert.equal(await t.watch(next()), 0);
    // The bookkeeping isn't in the audit log.
    assert.equal((await t.sql("SELECT 1 FROM audit_events WHERE details ? 'watch_segment' OR details::text LIKE '%watch_segment%'")).length, 0);
  } finally {
    await t.db.close();
  }
});

test("starting a series: by the series' own rules, and the log says why not; its preview; and the rollback", async () => {
  const t = await setup();
  try {
    await t.flag(true);
    const make = async (name: string, value: string) => {
      const id = (await t.agent("outbound-series", { action: "create", name })).body.series.id as string;
      const definition = {
        entry: { on: "workflow", event: null, segmentId: null, rules: group(value) },
        leaveWhenNoMatch: true, repeatDays: null, goal: null, holdoutPercent: 0, start: "one",
        blocks: [
          { id: "one", name: "one", kind: "message", messageId: crypto.randomUUID(), type: "banner", content: { ...blankDefinition("banner", "owner").content, text: "Welcome" }, subscriptionTypeId: t.TIPS, sendTime: [], quietHours: false, giveUpDays: 7, next: "exit", notSeen: "" },
          { id: "exit", kind: "exit", name: "Exit" },
        ],
      };
      const saved = await t.agent("outbound-series", { action: "save", id, name, definition, layout: {}, revision: (await t.agent(`outbound-series?id=${id}`)).body.series.revision });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      return id;
    };
    const series = await make("Onboarding", "vip");
    const draft = await make("Draft", "vip");
    assert.equal((await t.agent("outbound-series", { action: "publish", id: series })).status, 200);
    const [ada, bob] = [await t.person("ada", { group: "vip" }), await t.person("bob", { group: "none" })];
    // Nobody is brought in by matching alone.
    await outboundSweep(t.db.connect, "a", new Date());
    const members = () => t.sql("SELECT contact_id,status FROM outbound_series_members WHERE series_id=$1", [series]);
    assert.equal((await members()).length, 0);

    const id = await t.publish("Begin", { type: "first_message" }, [path("A", [step("series_start", { seriesId: draft }), step("series_start", { seriesId: series }), step("series_start", { seriesId: series }), step("message", { text: "Done" })])]);
    const theirs = (await t.write(ada)).conversationId;
    await t.drain();
    const trace = (await t.steps((await t.runs(id))[0].id)).filter((s) => /series/.test(s.label));
    assert.deepEqual(trace.map((s) => s.result), ["not started", "ok", "not started"]);
    assert.match(trace[0].detail.reason, /“Draft” isn't live/);
    assert.match(trace[2].detail.reason, /been through it/);
    assert.deepEqual(await t.said(theirs), ["Done"], "the workflow carries on");
    assert.deepEqual((await members()).map((m: any) => m.contact_id), [ada.contactId]);
    const bobs = (await t.write(bob)).conversationId;
    await t.drain();
    const run = (await t.runs(id)).find((r) => r.conversation_id === bobs)!;
    assert.match((await t.steps(run.id)).filter((s) => s.result === "not started").at(-1)!.detail.reason, /don't match who/);
    assert.equal((await members()).length, 1);

    // The rollback leaves nothing the earlier code would trip on.
    await t.publish("Opens", { type: "page_visit", options: { open: t.open() } }, [path("A", [hello, step("wait", { seconds: 600 })])]);
    await t.visit(await t.person("eve"));
    for (const s of readFileSync("db/rollback/0143_outbound_workflows.sql", "utf8").split(";").map((x) => x.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await t.sql(s);
    assert.deepEqual((await t.sql("SELECT name,state FROM workflows WHERE state<>'draft' ORDER BY name")), [{ name: "Begin", state: "paused" }, { name: "Opens", state: "paused" }]);
    assert.equal((await t.sql("SELECT 1 FROM workflow_runs WHERE status IN ('running','waiting')")).length, 0);
    assert.equal((await t.sql("SELECT state FROM outbound_series WHERE id=$1", [series]))[0].state, "paused");
    assert.equal((await t.sql("SELECT state FROM outbound_messages WHERE workflow_id IS NOT NULL"))[0].state, "archived");
  } finally {
    await t.db.close();
  }
});

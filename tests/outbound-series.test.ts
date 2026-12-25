import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { setContactAttributes } from "../server/contact-attributes";
import { exportDocument } from "../server/data-requests";
import { erase, findSubject } from "../server/erasure";
import { checkEvent, recordEvent } from "../server/events";
import { dueBanner, dueInApp, outboundAction, outboundSeen, outboundSweep } from "../server/outbound";
import { dueTours, startTour } from "../server/outbound-tours";
import { getIdentity, mergeVisitorIdentity, seedFoundation } from "../server/people";
import { setSubscription } from "../server/subscriptions";
import { blankDefinition, bucket, type OutboundContent } from "../lib/outbound";
import type { MessageBlock, SeriesBlock, SeriesCheck, SeriesDefinition, SeriesMessageType } from "../lib/series";

/**
 * Outbound series (phase 13, O9a; docs/OUTBOUND_STEP15.md) through the API and the sweep: off by
 * default and per workspace; messages, waits, conditions, splits and exits; why each person went where
 * they did; leaving for the goal or for no longer matching; pausing and resuming; versions; the control
 * group; limits, subscriptions and messages never seen; merges, the export, erasure and the rollback.
 */
const MIN = 60_000, DAY = 86_400_000;
type Who = { identityId: string; contactId: string };
async function setup() {
  const db = await testDatabase();
  const env: ApiEnvironment = { connect: db.connect, sessionSecret: "s".repeat(40), identityMaster: "m".repeat(40), bridgeSecret: "b".repeat(40), realtimeUrl: "wss://relay.test/realtime", storageTransport: "local-pglite", emailDomain: "inbound.relay.test", emailSending: { sendingDomain: "inbound.relay.test", region: "eu-west-2" } };
  const sql = <T = any>(w: string, q: string, values: unknown[] = []) => tenant(db.connect, w, async (x) => (await x.query<T>(q, values)).rows);
  const agent = async (path: string, data?: unknown, w = "a") => {
    const r = await bridgeAgentRequest(
      new Request("https://app.test/api/agent/" + path, {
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
    await sql(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('settings_v1','segments_v1','outbound_v1','outbound_tour_v1')");
    await agent("subscription-settings", { action: "create", name: "Tips", consent: "opt_out", channel: "in_app" }, w);
    await agent("subscription-settings", { action: "create", name: "News", consent: "opt_out", channel: "email" }, w);
  }
  await agent("outbound-settings", { capCount: 50, capDays: 7, quietStart: "00:00", quietEnd: "00:00", timezone: "UTC" });
  const types = (await agent("subscription-settings")).body.types as { id: string; name: string }[];
  const [TIPS, NEWS] = ["Tips", "News"].map((n) => types.find((t) => t.name === n)!.id);
  const person = (name: string, attributes: Record<string, string> = {}) =>
    tenant(db.connect, "a", async (q) => {
      const who = await getIdentity(q, "a", "user", name, { name, email: `${name}@example.com` });
      if (Object.keys(attributes).length) await setContactAttributes(q, "a", who.contactId, attributes, { define: true });
      return who as Who;
    });
  const did = (who: Who, name: string, at?: Date) => tenant(db.connect, "a", (q) => recordEvent(q, "a", who.contactId, checkEvent({ name, ...(at ? { occurredAt: at.toISOString() } : {}) }), "api", crypto.randomUUID()));
  const message = (id: string, type: SeriesMessageType, content: Partial<OutboundContent>, next: string, x: Partial<MessageBlock> = {}): MessageBlock => ({
    id, name: id, kind: "message", messageId: crypto.randomUUID(), type,
    content: { ...blankDefinition(type, "owner").content, ...content },
    subscriptionTypeId: type === "email" ? NEWS : TIPS, sendTime: [], quietHours: false, giveUpDays: 7, next, notSeen: "", ...x,
  });
  const exit: SeriesBlock = { id: "exit", kind: "exit", name: "Exit" };
  const on = (segment: string) => ({ on: "audience" as const, event: null, segmentId: null, rules: { match: "all" as const, rules: [{ field: "attribute", key: "group", op: "is" as const, value: segment }] } });
  const define = (group: string, blocks: SeriesBlock[], x: Partial<SeriesDefinition> = {}): SeriesDefinition => ({ entry: on(group), leaveWhenNoMatch: true, repeatDays: null, goal: null, holdoutPercent: 0, start: blocks[0].id, blocks: [...blocks, exit], ...x });
  const save = async (id: string, definition: SeriesDefinition, name = "S") => agent("outbound-series", { action: "save", id, name, definition, layout: {}, revision: (await agent(`outbound-series?id=${id}`)).body.series.revision });
  const live = async (name: string, definition: SeriesDefinition) => {
    const id = (await agent("outbound-series", { action: "create", name })).body.series.id as string;
    assert.equal((await save(id, definition, name)).status, 200);
    const r = await agent("outbound-series", { action: "publish", id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return id;
  };
  const sweep = async (now?: Date) => {
    for (let i = 0; i < 2; i++) await outboundSweep(db.connect, "a", now ?? new Date());
  };
  const ctx = { pageUrl: "https://shop.test/", device: "desktop" as const, locale: "en" };
  const seesBanner = async (who: Who, now = new Date()) => (await tenant(db.connect, "a", (q) => dueBanner(q, "a", who, ctx, now)))[0];
  const seesChat = async (who: Who, now = new Date()) => (await tenant(db.connect, "a", (q) => dueInApp(q, "a", { ...who, brandId: "default" }, ctx, now)))[0];
  const place = async (id: string, who: Who) => {
    const all = (await agent(`outbound-series-people?id=${id}`)).body.people as any[];
    return all.filter((p) => p.contactId === who.contactId).map((p) => (p.block ? p.block.id : p.reason ? `${p.status}: ${p.reason}` : p.status));
  };
  const way = async (id: string, who: Who) => {
    const p = ((await agent(`outbound-series-people?id=${id}`)).body.people as any[]).find((x) => x.contactId === who.contactId);
    return (await agent(`outbound-series-people?id=${id}&member=${p.id}`)).body.steps as any[];
  };
  const ids = async (id: string) => Object.fromEntries((await sql("a", "SELECT m.id,b->>'id' AS block FROM outbound_series s,jsonb_array_elements(s.draft->'blocks') b JOIN outbound_messages m ON m.id=b->>'messageId' WHERE s.id=$1", [id])).map((r: any) => [r.block, r.id]));
  return { db, sql, agent, person, did, message, define, save, live, sweep, seesBanner, seesChat, place, way, ids, TIPS, NEWS, ctx, exit };
}

test("series: off by default, checked, per workspace; a person's way through messages, a wait, a condition and an exit, with why; edits keep people on their version", async () => {
  const t = await setup();
  try {
    // Off by default, and nothing of the area says otherwise.
    assert.equal((await t.sql("a", "SELECT enabled FROM workspace_features WHERE name='outbound_series_v1'"))[0].enabled, false);
    assert.equal((await t.agent("outbound-series")).status, 404);
    assert.equal((await t.agent("outbound")).body.choices.series, false);
    for (const w of ["a", "b"]) await t.sql(w, "UPDATE workspace_features SET enabled=true WHERE name='outbound_series_v1'");
    assert.equal((await t.agent("outbound")).body.choices.series, true);

    const ada = await t.person("ada", { group: "new", plan: "pro" });
    const sam = await t.person("sam", { group: "new", plan: "free" });
    const pro: SeriesCheck = { by: "rules", rules: { match: "all", rules: [{ field: "attribute", key: "plan", op: "is", value: "pro" }] } };
    const blocks = [
      t.message("hello", "banner", { text: "Welcome" }, "pause"),
      { id: "pause", kind: "wait", name: "pause", minutes: 60, next: "plan" },
      { id: "plan", kind: "condition", name: "plan", ways: [{ id: "w1", name: "Pro", check: pro, to: "chat" }], else: "exit" },
      t.message("chat", "chat", { text: "How is Pro going?" }, "exit"),
    ] as SeriesBlock[];
    const def = t.define("new", blocks);

    // A draft says what stops it, and can't go live until it's put right.
    const id = (await t.agent("outbound-series", { action: "create", name: "Welcome" })).body.series.id as string;
    assert.match((await t.agent("outbound-series", { action: "publish", id })).body.error.message, /Add at least one message/);
    const draft = await t.save(id, { ...def, blocks: def.blocks.map((b) => (b.kind === "message" && b.id === "chat" ? { ...b, content: { ...b.content, senderId: "nobody" }, subscriptionTypeId: t.NEWS } : b)) });
    assert.deepEqual(draft.body.problems, [{ block: "chat", text: "chat: an in-app message needs an in-app subscription type." }, { block: "chat", text: "chat: choose a teammate to send it." }]);
    assert.equal((await t.agent("outbound-series", { action: "save", id, definition: { blocks: 1 }, revision: draft.body.series.revision })).status, 400);
    // Someone else's change isn't saved over.
    const stale = await t.agent("outbound-series", { action: "save", id, definition: def, revision: 0 });
    assert.deepEqual([stale.status, stale.body.error.code], [409, "SERIES_CHANGED"]);
    assert.equal((await t.save(id, def, "Welcome")).body.problems.length, 0);
    assert.equal((await t.agent("outbound-series", { action: "audience", definition: def })).body.count, 2);
    // Nothing of it moves until it's live.
    await t.sweep();
    assert.deepEqual((await t.agent(`outbound-series-people?id=${id}`)).body.people, []);

    assert.equal((await t.agent("outbound-series", { action: "publish", id })).body.series.state, "live");
    await t.sweep();
    assert.deepEqual([await t.place(id, ada), await t.place(id, sam)], [["hello"], ["hello"]]);
    // Its messages are its own: not in the list, not changed on their own, not entered by anyone else.
    assert.deepEqual((await t.agent("outbound")).body.messages, []);
    const own = await t.ids(id);
    assert.equal((await t.agent(`outbound-message?id=${own.hello}`)).status, 404);
    assert.equal((await t.agent("outbound-message", { action: "pause", id: own.hello })).status, 404);
    assert.equal(await t.seesBanner(await t.person("eve")), undefined);

    // Seen, then an hour, then by their plan: Ada (Pro) gets the chat, Sam goes out.
    assert.equal((await t.seesBanner(ada))!.text, "Welcome");
    await t.seesBanner(sam);
    await t.sweep();
    assert.deepEqual([await t.place(id, ada), await t.place(id, sam)], [["pause"], ["pause"]]);
    await t.sweep(new Date(Date.now() + 50 * MIN));
    assert.deepEqual(await t.place(id, ada), ["pause"]);

    // Changed meanwhile: they finish the version they started, and new people get the new one.
    const words = blocks.map((b) => (b.id === "chat" || b.id === "hello" ? { ...(b as MessageBlock), content: { ...(b as MessageBlock).content, text: "New words" } } : b));
    await t.save(id, { ...def, blocks: [...words, t.exit] }, "Welcome");
    assert.equal((await t.agent("outbound-series", { action: "publish", id })).body.series.liveVersion, 2);
    const lin = await t.person("lin", { group: "new" });
    const later = new Date(Date.now() + 61 * MIN);
    await t.sweep(later);
    assert.deepEqual([await t.place(id, ada), await t.place(id, sam), await t.place(id, lin)], [["chat"], ["finished"], ["hello"]]);
    assert.equal((await t.seesBanner(lin, later))!.text, "New words");
    const chat = (await t.seesChat(ada, later))!;
    assert.equal((await t.sql("a", "SELECT body FROM conversation_parts WHERE conversation_id=$1", [chat.conversationId]))[0].body, "How is Pro going?");
    // Sent isn't seen: she goes on once it's read.
    await t.sweep(later);
    assert.deepEqual(await t.place(id, ada), ["chat"]);
    await tenant(t.db.connect, "a", (q) => outboundSeen(q, "a", chat.conversationId));
    await t.sweep(later);
    assert.deepEqual(await t.place(id, ada), ["finished"]);

    // Why each went the way they did, never with their own values.
    assert.deepEqual((await t.way(id, ada)).map((x) => [x.name, x.label, x.why]), [
      ["hello", "Once seen", { seen: true }],
      ["pause", "Then", { waited: 60 }],
      ["plan", "Pro", { matched: true }],
      ["chat", "Once seen", { seen: true }],
    ]);
    const hers = (await t.way(id, sam))[2];
    assert.deepEqual([hers.label, hers.why, hers.check], ["Everyone else", { matched: false }, null]);
    // The wait ran from when the banner was seen, not from the sweep that noticed.
    const steps = await t.way(id, ada);
    assert.equal(Date.parse(steps[1].leftAt) - Date.parse(steps[0].leftAt), 60 * MIN);

    // The numbers, by block and by message.
    const { numbers, versions } = (await t.agent(`outbound-series?id=${id}`)).body;
    assert.deepEqual(numbers.totals, { active: 1, finished: 2, left: 0, goal: 0, control: 0 });
    assert.deepEqual([numbers.blocks.plan.ways, numbers.blocks.hello.ways], [{ w1: 1, else: 1 }, { next: 3 }]);
    assert.deepEqual([numbers.messages[own.hello].sent, numbers.messages[own.chat].seen, versions.length], [3, 1, 2]);
    // Through once, and no more.
    await t.sweep(new Date(Date.now() + 40 * DAY));
    assert.equal((await t.place(id, sam)).length, 1);

    // Another workspace has none of it.
    for (const path of [`outbound-series?id=${id}`, `outbound-series-people?id=${id}`]) assert.equal((await t.agent(path, undefined, "b")).status, 404);
    for (const action of ["save", "publish", "pause", "archive"]) assert.equal((await t.agent("outbound-series", { action, id, definition: def }, "b")).status, 404);
    assert.deepEqual((await t.agent("outbound-series", undefined, "b")).body.series, []);
    // And can't take one of its messages' ids for its own.
    const theirs = (await t.agent("outbound-series", { action: "create", name: "Second" })).body.series.id;
    await t.save(theirs, t.define("x", [{ ...t.message("m", "banner", { text: "x" }, "exit"), messageId: own.hello }]));
    assert.match((await t.agent("outbound-series", { action: "publish", id: theirs })).body.error.message, /it can't be this message/);

    // Turned off, it holds: no message of it is shown.
    const mel = await t.person("mel", { group: "new" });
    await t.sweep();
    await t.sql("a", "UPDATE workspace_features SET enabled=false WHERE name='outbound_series_v1'");
    assert.equal(await t.seesBanner(mel), undefined);
  } finally {
    await t.db.close();
  }
});

test("series: the goal and no longer matching end it at once, an event starts it, an until, a split, a message never seen, no subscription, limits, a tour, an email, repeats, pausing and resuming", async () => {
  const t = await setup();
  try {
    await t.sql("a", "UPDATE workspace_features SET enabled=true WHERE name='outbound_series_v1'");
    const ada = await t.person("ada", { group: "g" });
    const sam = await t.person("sam", { group: "g" });
    const lin = await t.person("lin", { group: "g" });
    for (const e of ["bought", "joined", "invited"]) await t.did(await t.person("zed"), e);

    // The goal: out at once, and what waited to reach them doesn't.
    const goal = await t.live("Goal", t.define("g", [t.message("one", "banner", { text: "Buy now" }, "two"), t.message("two", "banner", { text: "Still thinking?" }, "exit")], { goal: { event: "bought", days: 14 } }));
    await t.sweep();
    await t.did(ada, "bought", new Date(Date.now() - DAY));
    assert.deepEqual(await t.place(goal, ada), ["one"], "one from before they entered doesn't count");
    await t.did(ada, "bought");
    assert.deepEqual(await t.place(goal, ada), ["left: Reached the goal."]);
    assert.equal(await t.seesBanner(ada), undefined);
    // One already up is taken down.
    const shown = (await t.seesBanner(sam))!;
    assert.equal((await t.seesBanner(sam))!.entryId, shown.entryId);
    await t.did(sam, "bought");
    assert.equal(await t.seesBanner(sam), undefined);
    // No longer who it's for: found while they wait, whatever they wait for.
    await tenant(t.db.connect, "a", (q) => setContactAttributes(q, "a", lin.contactId, { group: "other" }, { define: true }));
    await t.sweep(new Date(Date.now() + 6 * MIN));
    assert.deepEqual(await t.place(goal, lin), ["left: Stopped matching who it's for."]);
    const g = (await t.agent(`outbound-series?id=${goal}`)).body.numbers;
    assert.deepEqual([g.totals, g.goal.sent], [{ active: 0, finished: 0, left: 3, goal: 2, control: 0 }, { n: 3, converted: 2 }]);
    await t.agent("outbound-series", { action: "archive", id: goal });
    assert.equal((await t.agent(`outbound-series?id=${goal}`)).status, 404);

    // Started by an event; until another one, or too late; no subscription is passed over.
    const until = (check: SeriesCheck, met: string, timedOut: string): SeriesBlock => ({ id: "until", kind: "until", name: "until", check, minutes: 2880, met, timedOut });
    const started = await t.live("Started", {
      ...t.define("g", [t.message("hi", "banner", { text: "Invite your team" }, "until"), until({ by: "event", event: "invited" }, "exit", "nudge"), t.message("nudge", "banner", { text: "Nobody yet?" }, "exit")]),
      entry: { on: "event", event: "joined", segmentId: null, rules: { match: "all", rules: [] } },
      repeatDays: 10,
    });
    await t.did(ada, "joined", new Date(Date.now() - DAY));
    await t.sweep();
    assert.deepEqual(await t.place(started, ada), [], "one from before it was live starts nothing");
    for (const p of [ada, sam, lin]) await t.did(p, "joined");
    await tenant(t.db.connect, "a", (q) => setSubscription(q, "a", lin.contactId, t.TIPS, "opted_out", "preference_page", null));
    await t.sweep();
    assert.deepEqual([await t.place(started, ada), await t.place(started, lin)], [["hi"], ["until"]], "Lin said no to it, and goes on");
    assert.deepEqual((await t.way(started, lin))[0].why, { skipped: "Not subscribed to Tips." });
    for (const p of [ada, sam]) await t.seesBanner(p);
    // Before the next sweep has moved him on: it still counts, since he'd seen the banner.
    await t.did(sam, "invited");
    await t.sweep();
    assert.deepEqual([await t.place(started, ada), await t.place(started, sam)], [["until"], ["finished"]]);
    const late = new Date(Date.now() + 2 * DAY + MIN);
    await t.sweep(late);
    assert.deepEqual([await t.place(started, ada), (await t.way(started, ada))[1].label], [["nudge"], "Not in 2 days"]);
    // Never seen: seven days, and it's over. It isn't offered to her after that.
    await t.sweep(new Date(late.getTime() + 6 * DAY));
    assert.deepEqual(await t.place(started, ada), ["nudge"]);
    const never = new Date(late.getTime() + 7 * DAY + MIN);
    await t.sweep(never);
    assert.deepEqual([await t.place(started, ada), (await t.way(started, ada))[2].why, await t.seesBanner(ada, never)?.then((b) => b?.text)], [["finished"], { notSeen: 7 }, "Invite your team"]);
    // Again, once ten days have passed since: not sooner.
    await t.did(sam, "joined");
    assert.equal((await t.place(started, sam)).length, 1);
    await t.sql("a", "UPDATE outbound_series_members SET ended_at=ended_at-interval '11 days' WHERE contact_id=$1", [sam.contactId]);
    await t.did(sam, "joined");
    assert.deepEqual((await t.place(started, sam)).length, 2);
    await t.agent("outbound-series", { action: "archive", id: started });
    for (const p of [ada, sam]) await t.sql("a", "UPDATE outbound_entries SET dismissed_at=now() WHERE contact_id=$1 AND status='sent'", [p.contactId]);

    // Pausing holds everyone: nothing is shown and no wait runs out; resuming goes on from there.
    const kim = await t.person("kim", { group: "p" });
    const jo = await t.person("jo", { group: "p" });
    const paused = await t.live("Paused", t.define("p", [t.message("first", "banner", { text: "First" }, "wait"), { id: "wait", kind: "wait", name: "wait", minutes: 60, next: "second" }, t.message("second", "banner", { text: "Second" }, "exit")]));
    await t.sweep();
    const first = (await t.seesBanner(kim))!;
    await tenant(t.db.connect, "a", (q) => outboundAction(q, "a", kim.identityId, first.entryId, "dismissed"));
    await t.sweep();
    await t.agent("outbound-series", { action: "pause", id: paused });
    assert.equal(await t.seesBanner(jo), undefined);
    await t.sweep(new Date(Date.now() + 2 * DAY));
    assert.deepEqual([await t.place(paused, kim), await t.place(paused, jo)], [["wait"], ["first"]]);
    // As if it had been paused three hours ago.
    await t.sql("a", "UPDATE outbound_series SET paused_at=paused_at-interval '3 hours' WHERE id=$1", [paused]);
    await t.agent("outbound-series", { action: "resume", id: paused });
    await t.sweep(new Date(Date.now() + 2 * 60 * MIN));
    assert.deepEqual(await t.place(paused, kim), ["wait"]);
    await t.sweep(new Date(Date.now() + 4 * 60 * MIN + MIN));
    assert.deepEqual(await t.place(paused, kim), ["second"]);
    assert.equal((await t.seesBanner(jo))!.text, "First");

    // The workspace's cap holds a message, which waits; and who goes which way of a split never changes.
    await t.agent("outbound-settings", { capCount: 1, capDays: 7, quietStart: "00:00", quietEnd: "00:00", timezone: "UTC" });
    assert.equal(await t.seesBanner(kim, new Date(Date.now() + 5 * 60 * MIN)), undefined);
    assert.match((await t.agent(`outbound-series-people?id=${paused}&block=second`)).body.people[0].waiting, /Over the workspace's cap/);
    await t.agent("outbound-settings", { capCount: 50, capDays: 7, quietStart: "00:00", quietEnd: "00:00", timezone: "UTC" });
    const many = await Promise.all(Array.from({ length: 12 }, (_, i) => t.person("p" + i, { group: "s" })));
    const split = await t.live("Split", t.define("s", [{ id: "split", kind: "split", name: "split", ways: [{ id: "w1", name: "A", percent: 50, to: "tour" }, { id: "w2", name: "B", percent: 50, to: "exit" }] }, t.message("tour", "tour", { steps: [{ id: "s1", title: "Hello", text: "Here", targets: [], side: "auto", page: null, advance: "button", event: null, buttons: [], then: "end" }] as never }, "exit")], { goal: { event: "bought", days: 7 }, holdoutPercent: 30 }));
    await t.sweep();
    for (const p of many) {
      const held = (await bucket(p.contactId, split)) < 30;
      const a = (await bucket(p.contactId, `${split}:split`)) < 50;
      assert.deepEqual(await t.place(split, p), [held ? "control: In the control group." : a ? "tour" : "finished"]);
      // Its tour is offered only to those it brought there, and once.
      const offered = await tenant(t.db.connect, "a", (q) => dueTours(q, "a", p, t.ctx));
      assert.equal(offered.length, !held && a ? 1 : 0);
      if (!offered.length) continue;
      const start = (asked: boolean) => tenant(t.db.connect, "a", (q) => startTour(q, "a", p, { id: offered[0].id, asked }, t.ctx));
      await assert.rejects(() => start(true), /isn't available/);
      assert.ok(await start(false));
      assert.equal(await start(false), null);
    }
    const numbers = (await t.agent(`outbound-series?id=${split}`)).body.numbers;
    assert.equal(numbers.totals.control + (numbers.blocks.split.ways.w1 ?? 0) + (numbers.blocks.split.ways.w2 ?? 0), 12);
    assert.equal(numbers.goal.control.n, numbers.totals.control);

    // An email goes out with the sweep, and they go on once it's sent; clicked, by a condition after it.
    await t.sql("a", "UPDATE workspace_features SET enabled=true WHERE name IN ('outbound_email_v1','channels_v1','channel_email_v1')");
    const doc = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Read on", marks: [{ type: "link", attrs: { href: "https://acme.example/x" } }] }] }] } as never;
    const mailed = (next: string) => [t.message("mail", "email", { subject: "Hello", doc }, next)];
    const mia = await t.person("mia", { group: "m" });
    const gus = await t.person("gus", { group: "m" });
    const mail = t.define("m", [...mailed("wait"), { id: "wait", kind: "until", name: "wait", check: { by: "message", block: "mail", did: "clicked" }, minutes: 1440, met: "thanks", timedOut: "exit" }, t.message("thanks", "banner", { text: "Thanks for reading" }, "exit")]);
    const id = (await t.agent("outbound-series", { action: "create", name: "Mail" })).body.series.id;
    assert.match((await t.save(id, mail)).body.problems[0].text, /^mail: Relay has no support address|^mail: relay has no support address/i);
    await t.agent("email-settings");
    await t.agent("email-settings", { action: "save", brandId: "default", supportAddress: "news@acme.example" });
    await t.sql("a", "UPDATE email_domains SET status='verified'");
    await t.agent("outbound-email", { action: "brand", brandId: "default", postalAddress: "1 Main St", defaultTemplate: "plain" });
    await t.sql("a", "INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) VALUES('a','owner','owner@acme.example','x')");
    assert.deepEqual((await t.agent("outbound-series", { action: "test", id, block: mail.blocks[0] })).body, { sentTo: "owner@acme.example" });
    const up = await t.agent("outbound-series", { action: "publish", id });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    await t.sweep();
    assert.deepEqual([await t.place(id, mia), (await t.sql("a", "SELECT count(*)::int AS n FROM channel_deliveries WHERE purpose='campaign'"))[0].n], [["wait"], 2]);
    await t.sql("a", "UPDATE outbound_entries SET clicked_at=now(),seen_at=now() WHERE contact_id=$1 AND channel='email'", [mia.contactId]);
    await t.sweep();
    assert.deepEqual([await t.place(id, mia), await t.place(id, gus)], [["thanks"], ["wait"]]);
  } finally {
    await t.db.close();
  }
});

test("series: a visitor who signs in goes on where they were, the export, erasure, one person's trouble, and the rollback", async () => {
  const t = await setup();
  try {
    await t.sql("a", "UPDATE workspace_features SET enabled=true WHERE name='outbound_series_v1'");
    const everyone = { on: "audience" as const, event: null, segmentId: null, rules: { match: "all" as const, rules: [] } };
    const id = await t.live("All", { ...t.define("", [t.message("hello", "banner", { text: "Hello" }, "wait"), { id: "wait", kind: "wait", name: "A day", minutes: 1440, next: "exit" }]), entry: everyone });
    const ada = await t.person("ada");
    const visitor = (await tenant(t.db.connect, "a", (q) => getIdentity(q, "a", "anonymous", "device-1"))) as Who;
    await t.sweep();
    await t.seesBanner(visitor);
    await t.sweep();
    assert.deepEqual([await t.place(id, visitor), await t.place(id, ada)], [["wait"], ["hello"]]);
    // Both were in it: hers goes on, theirs ends; neither starts again.
    await tenant(t.db.connect, "a", (q) => mergeVisitorIdentity(q, "a", visitor.identityId, ada.contactId));
    assert.deepEqual((await t.place(id, ada)).sort(), ["hello", "left: Merged with someone who was in it already."]);
    // Only the visitor was: the user takes their place, and gets what waited for them.
    const second = (await tenant(t.db.connect, "a", (q) => getIdentity(q, "a", "anonymous", "device-2"))) as Who;
    await t.sweep();
    const sam = await t.person("sam");
    await tenant(t.db.connect, "a", (q) => mergeVisitorIdentity(q, "a", second.identityId, sam.contactId));
    assert.deepEqual(await t.place(id, sam), ["hello"]);
    assert.equal((await t.seesBanner({ ...sam, identityId: second.identityId }))!.text, "Hello");
    await t.sweep();
    assert.deepEqual([await t.place(id, sam), (await t.sql("a", "SELECT count(*)::int AS n FROM outbound_series_members WHERE contact_id=$1", [second.contactId]))[0].n], [["wait"], 0]);

    // One person's trouble holds nobody else up.
    const lin = await t.person("lin");
    await t.sweep();
    await t.seesBanner(ada);
    await t.sql("a", "INSERT INTO outbound_series_steps(workspace_id,member_id,seq,series_id,block_id,arrived_at,left_at) SELECT workspace_id,id,steps+1,series_id,'hello',now(),now() FROM outbound_series_members WHERE contact_id=$1 AND status='active'", [ada.contactId]);
    await t.seesBanner(lin);
    const said = console.error;
    const lines: string[] = [];
    console.error = (...x: unknown[]) => void lines.push(x.join(" "));
    await t.sweep().finally(() => (console.error = said));
    assert.deepEqual([await t.place(id, lin), lines.length], [["wait"], 1]);

    // The export, then erasure.
    const exported = await tenant(t.db.connect, "a", async (q) => (await exportDocument(q, "a", (await findSubject(q, "a", { contactId: sam.contactId }))!)).document.series);
    assert.deepEqual(exported.map((x) => [x.name, x.status, x.steps.map((s) => [s.step, s.way])]), [["All", "active", [["hello", "next"]]]]);
    await tenant(t.db.connect, "a", async (q) => erase(q, "a", (await findSubject(q, "a", { contactId: sam.contactId }))!));
    assert.equal((await t.sql("a", "SELECT count(*)::int AS n FROM outbound_series_members WHERE contact_id=$1", [sam.contactId]))[0].n, 0);
    assert.equal((await t.sql("a", "SELECT count(*)::int AS n FROM outbound_series_steps x WHERE NOT EXISTS (SELECT 1 FROM outbound_series_members m WHERE m.id=x.member_id)"))[0].n, 0);

    // A published version is kept as it was; the rollback stops its messages and holds everyone.
    await assert.rejects(() => t.sql("a", "UPDATE outbound_series_versions SET definition='{}'"));
    for (const s of readFileSync("db/rollback/0142_outbound_series.sql", "utf8").split(";").map((x) => x.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await t.sql("a", s);
    assert.deepEqual((await t.sql("a", "SELECT DISTINCT state FROM outbound_messages")).map((r: any) => r.state), ["archived"]);
    assert.equal((await t.agent(`outbound-series?id=${id}`)).body.series.state, "paused");
    assert.ok((await t.place(id, ada)).length);
  } finally {
    await t.db.close();
  }
});

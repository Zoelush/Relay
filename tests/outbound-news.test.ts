import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { getIdentity, mergeVisitorIdentity, seedFoundation } from "../server/people";
import { exportDocument } from "../server/data-requests";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { setSubscription } from "../server/subscriptions";
import { erase, findSubject } from "../server/erasure";
import { dueNews, newsFor, newsStats, reactToNews, readNews } from "../server/outbound-news";
import { blankDefinition, outboundProblems, type OutboundDefinition } from "../lib/outbound";
import type { RichDoc } from "../lib/rich-doc";

/**
 * Outbound news items (phase 13, O6a; docs/OUTBOUND_STEP8.md): a news item's checks; then through
 * the API: off by default, browsing by audience (no subscription needed), pushing through `admit`
 * (the subscription, once, never to someone who read it), read and unread, reactions, the editor's
 * numbers, a new version and a pause, another workspace refused over the messenger's own routes,
 * erasure, and the rollback. Then who's unread and when an item was published, as people come and
 * go: someone who leaves the audience, an item scheduled ahead, a visitor who signs in (one person,
 * notified and counted once), and what a person's data export says.
 */
const doc = (...paragraphs: unknown[][]): RichDoc => ({ type: "doc", content: paragraphs.map((content) => ({ type: "paragraph", content })) }) as RichDoc;
const text = (t: string, href?: string) => ({ type: "text", text: t, ...(href ? { marks: [{ type: "link", attrs: { href } }] } : {}) });
const variable = (name: string, fallback = "") => ({ type: "variable", attrs: { name, fallback } });

test("a news item's checks", () => {
  const base = blankDefinition("news", "owner");
  assert.deepEqual(base.content, { text: "", senderId: "owner", title: "", doc: null, push: false });
  assert.equal(base.delivery.mode, "ongoing");
  assert.deepEqual(outboundProblems(base), ["Write the news item's title (120 characters at most).", "Write the news item.", "Choose its subscription type: every message has one."]);
  const ok: OutboundDefinition = { ...base, subscriptionTypeId: "tips", content: { ...base.content, title: "Shared reports", doc: doc([text("Hi "), variable("contact.first_name", "there")]) } };
  assert.deepEqual(outboundProblems(ok), []);
  assert.deepEqual(outboundProblems({ ...ok, content: { ...ok.content, push: true } }), []);
  const content = (c: Partial<OutboundDefinition["content"]>) => outboundProblems({ ...ok, content: { ...ok.content, ...c } });
  assert.deepEqual(content({ title: "x".repeat(121) }), ["Write the news item's title (120 characters at most)."]);
  assert.deepEqual(content({ senderId: "" }), ["Choose who it's from."]);
  assert.deepEqual(content({ push: "yes" as never }), ["Say whether to notify the audience."]);
  const image = { type: "image", attrs: { attachmentId: "00000000-0000-4000-8000-000000000000" } } as RichDoc["content"][number];
  assert.deepEqual(content({ doc: { type: "doc", content: [...doc([text("See:")]).content, image] } }), ["News items can't hold images yet: link to them instead."]);
  // What doesn't apply to news, each in words.
  assert.deepEqual(outboundProblems({ ...ok, delivery: { mode: "once" } }), ["A news item is shown while it's live: it has no other delivery."]);
  assert.deepEqual(outboundProblems({ ...ok, audience: { ...ok.audience, sendTime: [{ field: "device", op: "is", value: "mobile" }] } }), ["A news item shows on every page: page rules don't apply."]);
  assert.deepEqual(outboundProblems({ ...ok, reentry: { mode: "period", days: 7 } }), ["A news item is pushed to each person once."]);
  const goal = { event: "exported report", days: 14 };
  assert.deepEqual(outboundProblems({ ...ok, goal }), [], "a goal is allowed");
  assert.deepEqual(outboundProblems({ ...ok, goal, holdoutPercent: 10 }), ["A news item can't have a control group: anyone in its audience can open News."]);
  const b = { ...ok.content, title: "Shared reports, now" };
  assert.deepEqual(outboundProblems({ ...ok, goal, test: { content: b, expectedPercent: 10, minPoints: 5 } }), ["A news item can't be A/B tested: anyone in its audience can open News."]);
});

test("news items: off by default, browsed by audience, pushed through admit, read and unread, reactions, the numbers, per workspace, erasure, the rollback", async () => {
  const db = await testDatabase();
  const env: ApiEnvironment = {
    connect: db.connect,
    sessionSecret: "s".repeat(40),
    identityMaster: "m".repeat(40),
    bridgeSecret: "b".repeat(40),
    realtimeUrl: "wss://relay.test/realtime",
    storageTransport: "local-pglite",
  };
  const sql = <T = any>(w: string, q: string, values: unknown[] = []) => tenant(db.connect, w, async (x) => (await x.query<T>(q, values)).rows);
  const agent = async (path: string, data?: unknown, principal = "owner-a", workspace = "a") => {
    const response = await bridgeAgentRequest(
      new Request("https://app.test/api/agent/" + path, {
        method: data === undefined ? "GET" : "POST",
        headers: { origin: "https://app.test", "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      }),
      principal,
      { RELAY_AGENT_INBOX_V1: "true", RELAY_STORAGE_AUTHORITY: "postgres", RELAY_API_ORIGIN: "https://relay.test", RELAY_WORKSPACE_ID: workspace, RELAY_BRIDGE_SECRET: env.bridgeSecret },
      (r) => handleApi(r, env),
    );
    return { status: response.status, body: (await response.json()) as any };
  };
  const page = { pageUrl: "https://shop.test/home", device: "desktop" as const, locale: "en" };
  const session = (identityId: string) => ({ identityId, brandId: "default" });
  const list = (identityId: string, w = "a") => tenant(db.connect, w, (q) => newsFor(q, w, session(identityId)));
  const due = (identityId: string, w = "a") => tenant(db.connect, w, (q) => dueNews(q, w, session(identityId), page));
  const read = (identityId: string, id: string, w = "a") => tenant(db.connect, w, (q) => readNews(q, w, session(identityId), id));
  const react = (identityId: string, id: string, reaction: unknown, w = "a") => tenant(db.connect, w, (q) => reactToNews(q, w, session(identityId), id, reaction));
  const refused = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return { code: (e as { code?: string }).code, message: (e as Error).message };
    }
    assert.fail("expected a refusal");
  };
  // The messenger's own routes, as a visitor on the shop's site.
  const visitor = async (w: string) => {
    const boot = (await handleApi(
      new Request("https://relay.test/v1/messenger/boot", {
        method: "POST",
        headers: { origin: "https://shop.test", "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({ workspaceId: w, brandId: "default", deviceToken: crypto.randomUUID().replace(/-/g, ""), pageUrl: "https://shop.test" }),
      }),
      env,
    ).then((r) => r.json())) as any;
    return async (path: string, body?: unknown) => {
      const r = await handleApi(
        new Request("https://relay.test/v1/messenger/" + path, {
          method: body === undefined ? "GET" : "POST",
          headers: { origin: "https://shop.test", authorization: "Bearer " + boot.token, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        env,
      );
      return { status: r.status, body: (await r.json()) as any };
    };
  };
  try {
    for (const w of ["a", "b"]) {
      await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: ["https://shop.test"], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('settings_v1','segments_v1','outbound_v1')");
    }
    await sql("a", "UPDATE teammates SET name='Owner Ann' WHERE id='owner'");
    await agent("subscription-settings", { action: "create", name: "Tips", consent: "opt_out", channel: "in_app" });
    const TIPS = ((await agent("subscription-settings")).body.types as { id: string; name: string }[]).find((t) => t.name === "Tips")!.id;

    // Off by default: none made, and the messenger is given none.
    assert.equal((await sql("a", "SELECT enabled FROM workspace_features WHERE name='outbound_news_v1'"))[0].enabled, false);
    assert.equal((await agent("outbound-message", { action: "create", type: "news", title: "News" })).body.error.message, "News items are not enabled for this workspace.");
    assert.equal((await agent("outbound")).body.choices.news, false);
    await sql("a", "UPDATE workspace_features SET enabled=true WHERE name='outbound_news_v1'");
    assert.equal((await agent("outbound")).body.choices.news, true);

    // Ada, Sam (opted out of Tips) and Lin are users; Grace is a lead, outside "All users".
    const [ada, sam, lin, grace] = await tenant(db.connect, "a", async (q) => [
      await getIdentity(q, "a", "user", "ada", { name: "Ada Lovelace", email: "ada@x.test" }),
      await getIdentity(q, "a", "user", "sam", { name: "Sam Smith", email: "sam@x.test" }),
      await getIdentity(q, "a", "user", "lin", { name: "Lin" }),
      await getIdentity(q, "a", "anonymous", "device-grace", { name: "Grace Hopper", email: "grace@x.test" }),
    ]);
    await tenant(db.connect, "a", (q) => setSubscription(q, "a", sam.contactId, TIPS, "opted_out", "preference_page", null));

    const made = (await agent("outbound-message", { action: "create", type: "news", title: "Launch news" })).body;
    const ID = made.message.id as string;
    assert.deepEqual(made.draft.content, { text: "", senderId: "owner", title: "", doc: null, push: false });
    const def: OutboundDefinition = {
      ...made.draft,
      content: { text: "", senderId: "owner", title: "Shared reports are here", doc: doc([text("Hi "), variable("contact.first_name", "there"), text(", reports can be shared now.")], [text("See how", "https://acme.example/reports")]), push: true },
      subscriptionTypeId: TIPS,
      audience: { segmentId: "all-users", rules: { match: "all", rules: [] }, sendTime: [] },
      quietHours: false,
      goal: { event: "exported report", days: 14 },
    };
    // A control group is refused in words, as the editor lists it.
    await agent("outbound-message", { action: "save", id: ID, definition: { ...def, holdoutPercent: 10 } });
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).body.error.message, "A news item can't have a control group: anyone in its audience can open News.");
    await agent("outbound-message", { action: "save", id: ID, definition: def });
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).status, 200);

    // Browsing: everyone in the audience, before anything is pushed (and not unread).
    const first = await list(ada.identityId);
    assert.equal(first.unread, 0);
    assert.deepEqual({ ...first.items[0], publishedAt: "" }, {
      id: ID,
      title: "Shared reports are here",
      sender: "Owner Ann",
      publishedAt: "",
      excerpt: "Hi Ada, reports can be shared now. See how (https://acme.example/reports)",
      unread: false,
      reactions: {},
      mine: null,
    });
    assert.deepEqual(await list(grace.identityId), { items: [], unread: 0 }, "Grace isn't in the audience");
    assert.deepEqual(await refused(read(grace.identityId, ID)), { code: "OUTBOUND_NOT_FOUND", message: "That news item isn't available." });

    // Pushing: through admit, once; unread until read.
    assert.deepEqual(await due(ada.identityId), { pushed: 1, unread: 1 });
    assert.deepEqual(await due(ada.identityId), { pushed: 0, unread: 1 }, "once");
    assert.equal((await list(ada.identityId)).unread, 1);
    assert.equal((await list(ada.identityId)).items[0].unread, true);
    // Sam opted out: never pushed (the entry says why), but can still read it.
    assert.deepEqual(await due(sam.identityId), { pushed: 0, unread: 0 });
    assert.equal((await sql("a", "SELECT status FROM outbound_entries WHERE message_id=$1 AND contact_id=$2", [ID, sam.contactId]))[0].status, "suppressed");
    assert.equal((await list(sam.identityId)).items.length, 1);
    // Lin reads it first: never pushed afterwards.
    await read(lin.identityId, ID);
    assert.deepEqual(await due(lin.identityId), { pushed: 0, unread: 0 });
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM outbound_entries WHERE message_id=$1 AND contact_id=$2", [ID, lin.contactId]))[0].n, 0);

    // Reading: the full item, personalised; read once; the pushed entry seen.
    const opened = await read(ada.identityId, ID);
    assert.equal(opened.title, "Shared reports are here");
    assert.match(JSON.stringify(opened.doc), /"text":"Ada"/);
    assert.equal((await list(ada.identityId)).unread, 0);
    assert.deepEqual(await due(ada.identityId), { pushed: 0, unread: 0 });
    assert.ok((await sql("a", "SELECT seen_at FROM outbound_entries WHERE message_id=$1 AND contact_id=$2", [ID, ada.contactId]))[0].seen_at);
    await read(ada.identityId, ID);
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM outbound_news_views WHERE message_id=$1 AND contact_id=$2", [ID, ada.contactId]))[0].n, 1);

    // Reactions: one per person, changed or taken back; reacting reads it.
    assert.deepEqual((await react(ada.identityId, ID, "🎉")).reactions, { "🎉": 1 });
    const changed = await react(ada.identityId, ID, "👍");
    assert.deepEqual({ reactions: changed.reactions, mine: changed.mine }, { reactions: { "👍": 1 }, mine: "👍" });
    assert.deepEqual((await react(sam.identityId, ID, "👍")).reactions, { "👍": 2 });
    const back = await react(ada.identityId, ID, null);
    assert.deepEqual({ reactions: back.reactions, mine: back.mine }, { reactions: { "👍": 1 }, mine: null });
    assert.deepEqual(await refused(react(ada.identityId, ID, "💩")), { code: "INVALID_REACTION", message: "React with 👍 ❤️ 🎉 😄 😮, or take it back." });
    assert.deepEqual(await refused(react(grace.identityId, ID, "👍")), { code: "OUTBOUND_NOT_FOUND", message: "That news item isn't available." });

    // The editor's numbers: read by three, one reaction, pushed to one (seen), Sam not subscribed.
    const detail = (await agent(`outbound-message?id=${ID}`)).body;
    assert.deepEqual(detail.stats.news, { read: 3, reactions: { "👍": 1 } });
    assert.deepEqual([detail.stats.sent, detail.stats.seen, detail.stats.suppressed], [1, 1, 1]);
    assert.equal((await agent("outbound")).body.messages.find((m: { id: string }) => m.id === ID).stats.news.read, 3);

    // A new version: News shows the live one. Paused: gone from News; resumed: back.
    await agent("outbound-message", { action: "save", id: ID, definition: { ...def, content: { ...def.content, title: "Shared reports: now for everyone" } } });
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).status, 200);
    assert.equal((await list(sam.identityId)).items[0].title, "Shared reports: now for everyone");
    await agent("outbound-message", { action: "pause", id: ID });
    assert.deepEqual(await list(ada.identityId), { items: [], unread: 0 });
    await agent("outbound-message", { action: "resume", id: ID });
    assert.equal((await list(ada.identityId)).items.length, 1);

    // The messenger's own routes: a visitor in another workspace can't reach it; nor can one here
    // outside the audience; another workspace's flag is off.
    await sql("b", "UPDATE workspace_features SET enabled=true WHERE name='outbound_news_v1'");
    const other = await visitor("b");
    assert.deepEqual((await other("news")).body, { items: [], unread: 0 });
    assert.equal((await other("news-read", { id: ID })).status, 404);
    assert.equal((await other("news-react", { id: ID, reaction: "👍" })).status, 404);
    const here = await visitor("a");
    assert.equal((await here("news-read", { id: ID })).status, 404, "a visitor isn't in All users");
    assert.ok("news" in (await here("due", { pageUrl: "https://shop.test/" })).body);
    // Everyone can read an item for everyone, over the routes.
    await agent("outbound-message", { action: "save", id: ID, definition: { ...def, audience: { ...def.audience, segmentId: null } } });
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).status, 200);
    assert.equal((await here("news")).body.items.length, 1);
    const reacted = await here("news-react", { id: ID, reaction: "❤️" });
    assert.equal(reacted.status, 200, JSON.stringify(reacted.body));
    assert.deepEqual(reacted.body.item.reactions, { "👍": 1, "❤️": 1 });
    assert.equal((await sql("b", "SELECT count(*)::int AS n FROM outbound_news_views"))[0].n, 0);

    // Erasure: Sam's read and reaction go with him.
    await tenant(db.connect, "a", async (x) => erase(x, "a", (await findSubject(x, "a", { contactId: sam.contactId }))!));
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM outbound_news_views WHERE contact_id=$1", [sam.contactId]))[0].n, 0);
    assert.deepEqual((await agent(`outbound-message?id=${ID}`)).body.stats.news.reactions, { "❤️": 1 });

    // The rollback: live news paused, waiting entries suppressed; views stay.
    await sql("a", "INSERT INTO outbound_entries(workspace_id,id,message_id,version,contact_id,entry_key,variant,status,reason,occurrence,due_at) VALUES('a',$1,$2,1,$3,'waiting','message','pending','','',now())", [crypto.randomUUID(), ID, grace.contactId]);
    const rollback = readFileSync("db/rollback/0135_outbound_news.sql", "utf8");
    for (const statement of rollback.split(";").map((x) => x.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await sql("a", statement);
    assert.equal((await sql("a", "SELECT state FROM outbound_messages WHERE id=$1", [ID]))[0].state, "paused");
    assert.deepEqual(await sql("a", "SELECT status,reason FROM outbound_entries WHERE entry_key='waiting'"), [{ status: "suppressed", reason: "News items were rolled back." }]);
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM outbound_news_views"))[0].n, 3);
  } finally {
    await db.close();
  }
});

test("news items as people change: leaving the audience, a scheduled item, a visitor who signs in, their export", async () => {
  const db = await testDatabase();
  const sql = <T = any>(q: string, values: unknown[] = []) => tenant(db.connect, "a", async (x) => (await x.query<T>(q, values)).rows);
  const page = { pageUrl: "https://shop.test/home", device: "desktop" as const, locale: "en" };
  const session = (identityId: string) => ({ identityId, brandId: "default" });
  const list = (identityId: string, now?: Date) => tenant(db.connect, "a", (q) => newsFor(q, "a", session(identityId), now));
  const due = (identityId: string) => tenant(db.connect, "a", (q) => dueNews(q, "a", session(identityId), page));
  const read = (identityId: string, id: string) => tenant(db.connect, "a", (q) => readNews(q, "a", session(identityId), id));
  const react = (identityId: string, id: string, reaction: unknown) => tenant(db.connect, "a", (q) => reactToNews(q, "a", session(identityId), id, reaction));
  try {
    await tenant(db.connect, "a", (q) => seedFoundation(q, "a", "owner-a", { origins: ["https://shop.test"], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    await sql("UPDATE workspace_features SET enabled=true WHERE name IN ('settings_v1','segments_v1','outbound_v1','outbound_news_v1')");
    await sql("INSERT INTO subscription_types(workspace_id,id,name,consent,channel,created_by) VALUES('a','tips','Tips','opt_out','in_app','owner')");
    const publish = async (id: string, title: string, change: Partial<OutboundDefinition> = {}, version = 1, effective = "2026-12-01T09:00:00Z") => {
      const base = blankDefinition("news", "owner");
      const def = { ...base, subscriptionTypeId: "tips", quietHours: false, audience: { ...base.audience, segmentId: null }, content: { ...base.content, title, push: true, doc: doc([text("From "), variable("teammate.name", "us"), text(" to "), variable("contact.first_name", "you")]) }, ...change };
      if (version === 1) await sql("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,live_version,created_by,updated_by) VALUES('a',$1,'news',$2,'live',$3,1,'owner','owner')", [id, title, JSON.stringify(def)]);
      await sql("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,effective_at,published_by) VALUES('a',$1,$2,$3,$4,'owner')", [id, version, JSON.stringify(def), effective]);
      await sql("UPDATE outbound_messages SET live_version=$2 WHERE id=$1", [id, version]);
      return def;
    };
    const [ada, visitor] = await tenant(db.connect, "a", async (q) => [
      await getIdentity(q, "a", "user", "ada", { name: "Ada Lovelace", email: "ada@x.test" }),
      await getIdentity(q, "a", "anonymous", "device-ada", {}),
    ]);

    // Out of the audience before reading it: the badge counts only what News still lists.
    const def = await publish("first", "First");
    assert.deepEqual(await due(ada.identityId), { pushed: 1, unread: 1 });
    await publish("first", "First", { audience: { ...def.audience, listId: crypto.randomUUID() } }, 2);
    assert.deepEqual(await list(ada.identityId), { items: [], unread: 0 });
    assert.deepEqual(await due(ada.identityId), { pushed: 0, unread: 0 }, "no badge News can't clear");
    await publish("first", "First", {}, 3);
    assert.deepEqual(await due(ada.identityId), { pushed: 0, unread: 1 }, "back in it: unread, not notified again");

    // Published when people could first read it, however early it was written and whatever was edited since.
    await publish("ahead", "Written first, starts last", { startAt: "2027-02-01T09:00:00Z" });
    await publish("scheduled", "Scheduled", {}, 1, "2027-01-15T09:00:00Z");
    assert.deepEqual((await list(ada.identityId)).items.map((x) => x.id), ["first"]);
    assert.deepEqual(
      (await list(ada.identityId, new Date("2027-02-02T09:00:00Z"))).items.map((x) => [x.id, x.publishedAt]),
      [["ahead", "2027-02-01T09:00:00.000Z"], ["scheduled", "2027-01-15T09:00:00.000Z"], ["first", "2026-12-01T09:00:00.000Z"]],
    );
    await sql("UPDATE outbound_messages SET state='paused' WHERE id IN ('ahead','scheduled')");

    // As a visitor they read and react; then they sign in as Ada, who had reacted too. One person.
    await react(visitor.identityId, "first", "🎉");
    await publish("second", "Second");
    assert.deepEqual(await due(visitor.identityId), { pushed: 1, unread: 1 });
    assert.deepEqual((await react(ada.identityId, "first", "👍")).reactions, { "👍": 1, "🎉": 1 });
    await tenant(db.connect, "a", (q) => mergeVisitorIdentity(q, "a", visitor.identityId, ada.contactId));
    for (const who of [ada.identityId, visitor.identityId]) {
      assert.deepEqual(await due(who), { pushed: 0, unread: 1 }, "Second was notified once, and is still unread");
      assert.deepEqual((await list(who)).items.map((x) => [x.id, x.unread, x.mine]).sort(), [["first", false, "👍"], ["second", true, null]], "their latest reaction");
    }
    assert.deepEqual(await tenant(db.connect, "a", (q) => newsStats(q, "a", "first")), { read: 1, reactions: { "👍": 1, "🎉": 1 } }, "read by one person");
    // Changing it leaves them one reaction, not one from each side.
    const changed = await react(ada.identityId, "first", "😮");
    assert.deepEqual([changed.reactions, changed.mine], [{ "😮": 1 }, "😮"]);
    const gone = await react(ada.identityId, "first", null);
    assert.deepEqual([gone.reactions, gone.mine], [{}, null]);
    await react(ada.identityId, "first", "❤️");
    // Reading Second marks the visitor's entry seen, and nothing is unread.
    await read(ada.identityId, "second");
    assert.deepEqual(await due(ada.identityId), { pushed: 0, unread: 0 });
    assert.ok((await sql("SELECT seen_at FROM outbound_entries WHERE message_id='second'"))[0].seen_at);
    // Read by nobody: no rows, not an error.
    assert.deepEqual(await tenant(db.connect, "a", (q) => newsStats(q, "a", "ahead")), { read: 0, reactions: {} });

    // Their export says what they read and how they reacted.
    const exported = await tenant(db.connect, "a", async (q) => (await exportDocument(q, "a", (await findSubject(q, "a", { contactId: ada.contactId }))!)).document);
    assert.deepEqual(
      exported.news.map((n) => [n.title, n.reaction, typeof n.readAt]).filter(([, r]) => r !== null),
      [["First", "❤️", "string"]],
    );
    assert.deepEqual([...new Set(exported.news.map((n) => n.title))].sort(), ["First", "Second"]);
  } finally {
    await db.close();
  }
});

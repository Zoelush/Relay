import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { getIdentity, mergeVisitorIdentity, seedFoundation } from "../server/people";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { setSubscription } from "../server/subscriptions";
import { erase, findSubject } from "../server/erasure";
import { dueInApp } from "../server/outbound";
import { dueTooltips, tooltipAction, tooltipStats } from "../server/outbound-tooltips";
import { blankDefinition, bucket, outboundProblems, type AnchorTarget, type OutboundDefinition } from "../lib/outbound";

/**
 * Outbound tooltips (phase 13, O7a; docs/OUTBOUND_STEP11.md): a tooltip's checks; then through the
 * API: off by default, who gets one and on which pages, opting out and back in, never counted against
 * a cap nor held by one, opened, its element found and missing (by version), another workspace and
 * other people refused over the messenger's own routes, a new version, a pause, the control group,
 * a visitor who signs in, erasure and the rollback.
 */
test("a tooltip's checks", () => {
  const base = blankDefinition("tooltip", "owner");
  assert.deepEqual(base.content, { text: "", title: "", action: null, targets: [{ by: "tag", value: "" }], show: "hover", side: "auto" });
  assert.equal(base.delivery.mode, "ongoing");
  assert.equal(base.quietHours, false);
  const tag = "the tag your developer gave it (60 letters, digits and _ . : - at most).";
  assert.deepEqual(outboundProblems(base), ["Write the tooltip (300 characters at most).", `Its element: ${tag}`, "Choose its subscription type: every message has one."]);
  const ok: OutboundDefinition = { ...base, subscriptionTypeId: "tips", content: { ...base.content, text: "Exports every report.", targets: [{ by: "tag", value: "export-button" }] } };
  assert.deepEqual(outboundProblems(ok), []);
  const content = (c: Partial<OutboundDefinition["content"]>) => outboundProblems({ ...ok, content: { ...ok.content, ...c } });
  assert.deepEqual(content({ text: "x".repeat(301) }), ["Write the tooltip (300 characters at most)."]);
  assert.deepEqual(content({ title: "x".repeat(81) }), ["Keep the tooltip's title to 80 characters."]);
  assert.deepEqual(content({ action: { label: "", url: "http://acme.example" } }), ["Label the tooltip's link (40 characters at most).", "The tooltip's link opens an https address."]);
  assert.deepEqual(content({ action: { label: "Read more", url: "javascript:alert(1)" } }), ["The tooltip's link opens an https address."]);
  assert.deepEqual(content({ action: { label: "Read more", url: "https://acme.example/exports" } }), []);
  const targets = (...t: AnchorTarget[]) => content({ targets: t });
  assert.deepEqual(targets(), ["Say which element it's on, in one to three ways."]);
  assert.deepEqual(targets(...Array(4).fill({ by: "tag", value: "a" })), ["Say which element it's on, in one to three ways."]);
  assert.deepEqual(targets({ by: "tag", value: 'a"]' }), [`Its element: ${tag}`]);
  assert.deepEqual(targets({ by: "tag", value: "a" }, { by: "selector", value: "#a{}" }), ["Way 2 to find its element: one CSS selector (300 characters at most)."]);
  assert.deepEqual(targets({ by: "text", value: " " }), ["Its element: the text on its button or link (80 characters at most)."]);
  assert.deepEqual(targets({ by: "xpath" as never, value: "//a" }), ["Its element: choose a tag, a CSS selector or a button's text."]);
  assert.deepEqual(targets({ by: "tag", value: "export" }, { by: "selector", value: ".toolbar > .export" }, { by: "text", value: "Export report" }), []);
  assert.deepEqual(content({ show: "click" as never, side: "middle" as never }), ["Choose how the tooltip opens.", "Choose the side it opens on."]);
  // What doesn't apply to a tooltip, each in words; page rules and a control group do.
  assert.deepEqual(outboundProblems({ ...ok, delivery: { mode: "once" } }), ["A tooltip is there while it's live: it has no other delivery."]);
  assert.deepEqual(outboundProblems({ ...ok, cap: { count: 1, days: 7 } }), ["People open a tooltip as often as they like: it has no limit."]);
  assert.deepEqual(outboundProblems({ ...ok, reentry: { mode: "period", days: 7 } }), ["People open a tooltip as often as they like: it has no limit."]);
  const goal = { event: "exported report", days: 14 };
  assert.deepEqual(outboundProblems({ ...ok, goal, test: { content: { ...ok.content, text: "Another" }, expectedPercent: 10, minPoints: 5 } }), ["Tooltips can't be A/B tested yet."]);
  assert.deepEqual(outboundProblems({ ...ok, goal, holdoutPercent: 10, audience: { ...ok.audience, sendTime: [{ field: "page_url", op: "contains", value: "/reports" }] } }), []);
});

test("tooltips: off by default, who and where, opting out, no caps, opened, found and missing, versions, per workspace, the control group, signing in, erasure, the rollback", async () => {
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
  const page = (path = "/reports") => ({ pageUrl: "https://shop.test" + path, device: "desktop" as const, locale: "en" });
  type Who = { identityId: string };
  const due = (who: Who, path?: string, now?: Date, w = "a") => tenant(db.connect, w, (q) => dueTooltips(q, w, who, page(path), now));
  const act = (who: Who, entryId: string, action: string, version: unknown = 1, now?: Date, path = "/reports") =>
    tenant(db.connect, "a", (q) => tooltipAction(q, "a", who.identityId, { entryId, action, version, page: "https://shop.test" + path }, now));
  const health = (id: string, now?: Date) => tenant(db.connect, "a", (q) => tooltipStats(q, "a", id, now));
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
    await agent("subscription-settings", { action: "create", name: "Tips", consent: "opt_out", channel: "in_app" });
    const TIPS = ((await agent("subscription-settings")).body.types as { id: string; name: string }[]).find((t) => t.name === "Tips")!.id;

    // Off by default: none made.
    assert.equal((await sql("a", "SELECT enabled FROM workspace_features WHERE name='outbound_tooltip_v1'"))[0].enabled, false);
    assert.equal((await agent("outbound-message", { action: "create", type: "tooltip", title: "Export" })).body.error.message, "Tooltips are not enabled for this workspace.");
    assert.equal((await agent("outbound")).body.choices.tooltips, false);
    await sql("a", "UPDATE workspace_features SET enabled=true WHERE name='outbound_tooltip_v1'");
    assert.equal((await agent("outbound")).body.choices.tooltips, true);

    const person = (name: string, kind: "user" | "anonymous" = "user") => tenant(db.connect, "a", (q) => getIdentity(q, "a", kind, name, { name, ...(kind === "user" ? { email: `${name}@example.com` } : {}) }));
    const [ada, sam, lin, grace] = [await person("ada"), await person("sam"), await person("lin"), await person("grace", "anonymous")];

    // Made, checked, saved, and set live on pages with "/reports" in the address.
    const made = (await agent("outbound-message", { action: "create", type: "tooltip", title: "Export" })).body;
    const ID = made.message.id as string;
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).status, 400);
    const def: OutboundDefinition = {
      ...made.draft,
      subscriptionTypeId: TIPS,
      content: { ...made.draft.content, title: "Export", text: "Sends the report to your email.", action: { label: "Read more", url: "https://shop.test/help" }, targets: [{ by: "tag", value: "export" }] },
      audience: { ...made.draft.audience, sendTime: [{ field: "page_url", op: "contains", value: "/reports" }] },
    };
    const save = async (d: OutboundDefinition, id = ID) => {
      assert.deepEqual((await agent("outbound-message", { action: "save", id, definition: d })).body.problems, []);
      assert.equal((await agent("outbound-message", { action: "publish", id })).status, 200);
    };
    await save(def);
    assert.deepEqual((await agent(`outbound-message?id=${ID}`)).body.stats.anchor, { state: "waiting", found: 0, missing: 0, lastFoundAt: null, missingPage: null });

    // Ada (a user) has it on a report, not at home; Grace (a visitor) is outside "All users".
    const [hers, ...rest] = await due(ada);
    assert.equal(rest.length, 0);
    assert.deepEqual(
      { ...hers, entryId: "" },
      { entryId: "", version: 1, title: "Export", text: "Sends the report to your email.", action: { label: "Read more", url: "https://shop.test/help" }, targets: [{ by: "tag", value: "export" }], show: "hover", side: "auto", check: true },
    );
    assert.deepEqual(await due(ada, "/home"), []);
    assert.deepEqual(await due(grace), []);
    // Asked again, it's the same entry: one person who could open it.
    assert.equal((await due(ada))[0].entryId, hers.entryId);
    assert.equal((await agent(`outbound-message?id=${ID}`)).body.stats.sent, 1);

    // Opted out, Sam has nothing, and nothing is written; opting out takes it from Ada; back in, both have it.
    const subscribe = (who: { contactId: string }, state: "opted_in" | "opted_out") => tenant(db.connect, "a", (q) => setSubscription(q, "a", who.contactId, TIPS, state, "preference_page", null));
    await subscribe(sam, "opted_out");
    assert.deepEqual(await due(sam), []);
    await subscribe(ada, "opted_out");
    assert.deepEqual(await due(ada), []);
    assert.deepEqual(await sql("a", "SELECT status,count(*)::int AS n FROM outbound_entries GROUP BY 1"), [{ status: "sent", n: 1 }]);
    await subscribe(ada, "opted_in");
    await subscribe(sam, "opted_in");
    assert.equal((await due(ada))[0].entryId, hers.entryId);
    const his = (await due(sam))[0];
    assert.ok(his && his.entryId !== hers.entryId);

    // Caps: a chat still reaches Ada, whose cap is one message; and that chat doesn't take the
    // tooltip away, nor keep it from Lin, who's had her one, in what are quiet hours for her.
    await sql("a", "UPDATE outbound_settings SET cap_count=1,cap_days=7,quiet_start='00:00',quiet_end='23:59'");
    const chat = (await agent("outbound-message", { action: "create", type: "chat", title: "Hello" })).body;
    await save({ ...chat.draft, subscriptionTypeId: TIPS, content: { ...chat.draft.content, text: "Hello" }, delivery: { mode: "ongoing" }, quietHours: false }, chat.message.id);
    const chats = (who: Who) => tenant(db.connect, "a", (q) => dueInApp(q, "a", { ...who, brandId: "default" }, page()));
    assert.equal((await chats(ada)).length, 1, "the tooltip took none of her cap");
    assert.equal((await chats(lin)).length, 1);
    assert.equal((await due(ada)).length, 1);
    assert.equal((await due(lin)).length, 1, "over the cap, in quiet hours: it's hers to open");

    // Opened once, whatever they do again; nobody else can say so for her, nor of another message.
    await act(ada, hers.entryId, "opened");
    const first = (await sql("a", "SELECT seen_at FROM outbound_entries WHERE id=$1", [hers.entryId]))[0].seen_at;
    await act(ada, hers.entryId, "opened", 1, new Date(Date.now() + 60_000));
    assert.deepEqual((await sql("a", "SELECT seen_at FROM outbound_entries WHERE id=$1", [hers.entryId]))[0].seen_at, first);
    await assert.rejects(act(sam, hers.entryId, "opened"), /isn't yours/);
    const hello = (await sql("a", "SELECT id FROM outbound_entries WHERE message_id=$1 AND contact_id=$2", [chat.message.id, ada.contactId]))[0].id;
    await assert.rejects(act(ada, hello, "opened"), /isn't yours/);
    assert.equal((await agent(`outbound-message?id=${ID}`)).body.stats.seen, 1);

    // Its element: nobody's page has had it; then Ada's does, which isn't asked again for a day.
    const at = (hours: number) => new Date(Date.now() + hours * 3_600_000);
    await act(sam, his.entryId, "missing", 1, at(0), "/reports/7");
    assert.deepEqual(await health(ID), { state: "never", found: 0, missing: 1, lastFoundAt: null, missingPage: "https://shop.test/reports/7" });
    const foundAt = at(1);
    await act(ada, hers.entryId, "found", 1, foundAt);
    assert.deepEqual(await health(ID), { state: "ok", found: 1, missing: 0, lastFoundAt: foundAt.toISOString(), missingPage: null });
    assert.equal((await due(ada, undefined, at(2)))[0].check, false);
    assert.equal((await due(ada, undefined, at(26)))[0].check, true);
    await assert.rejects(act(ada, hers.entryId, "found", 7), /which version/);
    await assert.rejects(act(ada, hers.entryId, "found", "1"), /which version/);
    // A redesign: five people miss it, and nobody has found it for two days.
    const extra = [];
    for (const n of ["p1", "p2", "p3", "p4"]) extra.push(await person(n));
    for (const p of extra) await act(p, (await due(p))[0].entryId, "missing", 1, at(48));
    assert.equal((await health(ID, at(60))).state, "ok", "four people, which can happen");
    await act(sam, his.entryId, "missing", 1, at(49), "/reports/new");
    assert.equal((await health(ID, at(40))).state, "ok", "not two days yet");
    assert.deepEqual(await health(ID, at(60)), { state: "lost", found: 1, missing: 5, lastFoundAt: foundAt.toISOString(), missingPage: "https://shop.test/reports/new" });

    // Corrected: everyone has the new version at once, and what's known about the old one is set aside.
    await save({ ...def, content: { ...def.content, targets: [{ by: "text", value: "Export report" }] } });
    const next = (await due(ada))[0];
    assert.deepEqual([next.entryId, next.version, next.check, next.targets], [hers.entryId, 2, true, [{ by: "text", value: "Export report" }]]);
    assert.equal((await health(ID)).state, "waiting");
    await act(ada, hers.entryId, "missing", 2, at(1));
    assert.deepEqual([(await health(ID)).state, (await health(ID)).missing], ["never", 1]);
    await act(ada, hers.entryId, "found", 2, at(2));
    // A page left open on the old version is too late to say anything about this one.
    await act(ada, hers.entryId, "missing", 1, at(3));
    assert.deepEqual([(await health(ID)).state, (await health(ID)).found, (await health(ID)).missing], ["ok", 1, 0]);

    // Over the messenger's own routes: a visitor is outside this audience, and can't touch Ada's; one for everyone is theirs.
    const everyone = (await agent("outbound-message", { action: "create", type: "tooltip", title: "Prices" })).body;
    await save({ ...def, content: { ...def.content, targets: [{ by: "selector", value: "#prices" }] }, audience: { segmentId: null, rules: { match: "all", rules: [] }, sendTime: [] } }, everyone.message.id);
    const someone = await visitor("a");
    assert.deepEqual((await someone("outbound", { entryId: hers.entryId, action: "opened" })).status, 404);
    const theirs = (await someone("due", { pageUrl: "https://shop.test/prices?plan=pro&email=x@y.z" })).body.tooltips;
    assert.deepEqual(theirs.map((t: { targets: unknown }) => t.targets), [[{ by: "selector", value: "#prices" }]]);
    assert.equal((await someone("outbound", { entryId: theirs[0].entryId, action: "missing", version: 1, pageUrl: "https://shop.test/prices?email=x@y.z" })).status, 200);
    assert.equal((await health(everyone.message.id)).missingPage, "https://shop.test/prices", "never what follows the ?");
    for (const action of ["opened", "clicked"]) assert.equal((await someone("outbound", { entryId: theirs[0].entryId, action })).status, 200);
    assert.deepEqual(await sql("a", "SELECT seen_at IS NOT NULL AS opened,clicked_at IS NOT NULL AS clicked FROM outbound_entries WHERE id=$1", [theirs[0].entryId]), [{ opened: true, clicked: true }]);
    // Another workspace has none of it, whatever its own flag.
    const other = await visitor("b");
    assert.deepEqual((await other("due", { pageUrl: "https://shop.test/reports" })).body.tooltips, []);
    await sql("b", "UPDATE workspace_features SET enabled=true WHERE name='outbound_tooltip_v1'");
    assert.deepEqual((await other("due", { pageUrl: "https://shop.test/reports" })).body.tooltips, []);
    assert.equal((await other("outbound", { entryId: theirs[0].entryId, action: "opened" })).status, 404);
    assert.equal((await agent(`outbound-message?id=${ID}`, undefined, "owner-b", "b")).status, 404);

    // A visitor who signs in is one person: the same entry, theirs under either identity.
    const mia = await person("mia-device", "anonymous");
    const before = (await due(mia, "/prices"))[0];
    const signedIn = await person("mia");
    await tenant(db.connect, "a", (q) => mergeVisitorIdentity(q, "a", mia.identityId, signedIn.contactId));
    assert.equal((await due(signedIn, "/prices"))[0].entryId, before.entryId);
    await act(signedIn, before.entryId, "opened");

    await agent("outbound-message", { action: "pause", id: everyone.message.id });

    // The control group never sees it, and its goal is counted.
    await sql("a", "INSERT INTO event_definitions(workspace_id,name) VALUES('a','exported report') ON CONFLICT DO NOTHING");
    const tested = (await agent("outbound-message", { action: "create", type: "tooltip", title: "Tested" })).body;
    await save({ ...def, goal: { event: "exported report", days: 14 }, holdoutPercent: 50, audience: { ...def.audience, sendTime: [{ field: "page_url", op: "contains", value: "/tested" }] } }, tested.message.id);
    let control = 0;
    for (const p of [ada, sam, lin, ...extra]) {
      const held = (await bucket(p.contactId, tested.message.id)) < 50;
      if (held) control++;
      for (let i = 0; i < 2; i++) assert.equal((await due(p, "/tested")).length, held ? 0 : 1);
    }
    const numbers = (await agent(`outbound-message?id=${tested.message.id}`)).body.stats;
    assert.deepEqual([numbers.sent, numbers.heldOut, numbers.goal.control.n], [7 - control, control, control]);

    // Twenty on a page, at most.
    for (let i = 0; i < 21; i++) {
      const id = `many-${String(i).padStart(2, "0")}`;
      await sql("a", "INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,live_version,created_by,updated_by) VALUES('a',$1,'tooltip',$1,'live',$2,1,'owner','owner')", [id, JSON.stringify({ ...def, audience: { ...def.audience, sendTime: [{ field: "page_url", op: "contains", value: "/many" }] } })]);
      await sql("a", "INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) SELECT 'a',id,1,draft,'owner' FROM outbound_messages WHERE id=$1", [id]);
    }
    assert.equal((await due(ada, "/many")).length, 20);

    // Paused, it's gone at once; live again, it's back.
    await agent("outbound-message", { action: "pause", id: ID });
    assert.deepEqual(await due(ada), []);
    await agent("outbound-message", { action: "resume", id: ID });
    assert.equal((await due(ada))[0].entryId, hers.entryId);

    // Erasure: Sam's entries, and the pages they name, go with him.
    await tenant(db.connect, "a", async (x) => erase(x, "a", (await findSubject(x, "a", { contactId: sam.contactId }))!));
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM outbound_entries WHERE contact_id=$1", [sam.contactId]))[0].n, 0);

    // The rollback: live tooltips are paused; entries stay.
    const entries = async () => (await sql("a", "SELECT count(*)::int AS n FROM outbound_entries e JOIN outbound_messages m ON m.id=e.message_id WHERE m.type='tooltip' AND e.status='sent'"))[0].n;
    const kept = await entries();
    for (const statement of readFileSync("db/rollback/0138_outbound_tooltips.sql", "utf8").split(";").map((x) => x.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await sql("a", statement);
    assert.deepEqual(await sql("a", "SELECT DISTINCT type,state FROM outbound_messages ORDER BY 1"), [{ type: "chat", state: "live" }, { type: "tooltip", state: "paused" }]);
    assert.equal(await entries(), kept);
    assert.deepEqual(await due(ada), []);
  } finally {
    await db.close();
  }
});

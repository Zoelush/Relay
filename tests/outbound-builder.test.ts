import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { seedFoundation } from "../server/people";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { messengerAsset } from "../server/assets";
import { openBuilder, readBuilder, saveBuilder, startBuilding } from "../server/outbound-builder";
import type { TourStep } from "../lib/outbound";

/**
 * Building tours and tooltips on the customer's site (phase 13, O8b; docs/OUTBOUND_STEP14.md),
 * through the API: off by default; only managers, only tours and tooltips, only allowed websites; a
 * link that works once, on its own site, for two hours; the panel's page framed only by those sites
 * and its route closed to them; what it saves (its words, elements and steps, never what's live, its
 * audience or the rest); a change made meanwhile never lost, from either side; what ends it at once;
 * another workspace refused; the rollback.
 */
const step = (id: string, x: Partial<TourStep> = {}): TourStep => ({ id, title: "", text: `See ${id}`, targets: [], side: "auto", page: null, advance: "button", event: null, buttons: [], then: "next", ...x });
const SITE = "https://shop.test";

test("building on the site: off by default, one link once, only allowed sites, drafts only, no lost edits, per workspace, the rollback", async () => {
  const db = await testDatabase();
  const env: ApiEnvironment = { connect: db.connect, sessionSecret: "s".repeat(40), identityMaster: "m".repeat(40), bridgeSecret: "b".repeat(40), realtimeUrl: "wss://relay.test/realtime", storageTransport: "local-pglite" };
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
  /** The panel's own calls: from Relay's origin, with its token. */
  const panel = async (body: Record<string, unknown>, token?: string, origin = "https://relay.test") => {
    const r = await handleApi(
      new Request("https://relay.test/v1/messenger/builder", { method: "POST", headers: { origin, "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) }, body: JSON.stringify({ workspaceId: "a", ...body }) }),
      env,
    );
    return { status: r.status, body: (await r.json()) as any, headers: r.headers };
  };
  const codeOf = (url: string) => /[#&]relay-builder=([A-Za-z0-9_-]{43})$/.exec(url)?.[1] ?? "";
  const link = async (id: string, url = SITE + "/reports") => agent("outbound-builder", { id, url });
  const open = async (id: string) => (await panel({ action: "open", code: codeOf((await link(id)).body.url), origin: SITE })).body;
  try {
    for (const w of ["a", "b"]) {
      await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: [SITE], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('settings_v1','segments_v1','outbound_v1','outbound_tour_v1','outbound_tooltip_v1')");
    }
    const make = async (type: string) => (await agent("outbound-message", { action: "create", type, title: "My " + type })).body;
    const tour = await make("tour");
    const T = tour.message.id as string;

    // Off by default: no link, no panel, nothing offered.
    assert.equal((await sql("a", "SELECT enabled FROM workspace_features WHERE name='outbound_builder_v1'"))[0].enabled, false);
    assert.equal((await agent("outbound")).body.choices.builder, null);
    assert.equal((await link(T)).status, 404);
    const page = (parent: string | null, w = "a") =>
      messengerAsset(new Request(`https://relay.test/messenger/builder.html?workspace=${w}&brand=default&channel=c${parent ? "&parent=" + encodeURIComponent(parent) : ""}`), db.connect, async () => new Response("<html>"));
    assert.equal((await page(SITE)).status, 404);
    for (const w of ["a", "b"]) await sql(w, "UPDATE workspace_features SET enabled=true WHERE name='outbound_builder_v1'");
    assert.deepEqual((await agent("outbound")).body.choices.builder, { sites: [SITE] });

    // The panel's page: framed by the brand's own websites only.
    const framed = await page(SITE);
    assert.equal(framed.status, 200);
    assert.match(framed.headers.get("content-security-policy")!, /frame-ancestors https:\/\/shop\.test$/);
    assert.equal((await page("https://evil.test")).status, 403);
    assert.equal((await page(null)).status, 403);

    // Only allowed websites, only tours and tooltips, only managers.
    for (const url of ["https://evil.test/", "https://shop.test.evil.test/", "http://shop.test/", "javascript:alert(1)", "/reports", "https://me:pw@shop.test/"]) assert.equal((await link(T, url)).status, 400, url);
    assert.match((await link(T, "https://evil.test/x")).body.error.message, /evil\.test isn't one of your websites/);
    assert.equal((await link((await make("chat")).message.id)).status, 404);
    assert.equal((await link("nothing")).status, 404);
    await sql("a", "INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) SELECT 'a','mate','mate-a','Mate',id FROM roles WHERE workspace_id='a' AND id NOT IN (SELECT role_id FROM role_capabilities WHERE workspace_id='a' AND capability='workspace.manage') LIMIT 1");
    assert.equal((await agent("outbound-builder", { id: T, url: SITE }, "mate-a")).status, 403);
    assert.equal((await agent("outbound-builder", { id: T, url: SITE }, "owner-b", "b")).status, 404);

    // The page's own address is kept, with the code last; only hashes are stored.
    const made = (await link(T, SITE + "/app?tab=2#/settings")).body;
    assert.match(made.url, /^https:\/\/shop\.test\/app\?tab=2#\/settings&relay-builder=[A-Za-z0-9_-]{43}$/);
    const kept = (await sql("a", "SELECT * FROM outbound_builder_sessions"))[0];
    assert.ok(!JSON.stringify(kept).includes(codeOf(made.url)));
    assert.equal(Math.round((new Date(kept.expires_at).getTime() - new Date(kept.created_at).getTime()) / 60_000), 120);

    // The code: from Relay's own frame, on its own site, in its own workspace, once.
    const code = codeOf(made.url);
    const fromSite = await panel({ action: "open", code, origin: SITE }, undefined, SITE);
    assert.deepEqual([fromSite.status, fromSite.headers.get("access-control-allow-origin")], [403, null]);
    assert.equal((await panel({ action: "open", code, origin: "https://other.test" })).status, 401);
    assert.equal((await panel({ action: "open", code, origin: SITE, workspaceId: "b" })).status, 401);
    const s = await panel({ action: "open", code, origin: SITE });
    assert.deepEqual([s.status, s.body.message, s.body.content, s.body.revision], [200, { id: T, title: "My tour", type: "tour", live: false }, { steps: [] }, 0]);
    assert.deepEqual(s.body.problems, ["Add its steps: 1 to 20."]);
    assert.equal((await panel({ action: "open", code, origin: SITE })).status, 401);
    const token = s.body.token as string;
    assert.ok(!JSON.stringify(await sql("a", "SELECT * FROM outbound_builder_sessions")).includes(token));
    for (const [t, w] of [["nonsense", "a"], ["", "a"], [token, "b"], [code, "a"]]) assert.equal((await panel({ action: "read", workspaceId: w }, t)).status, 401);

    // It changes the steps only: not who it's for, how it starts, or anything else sent along.
    const before = (await sql("a", "SELECT draft FROM outbound_messages WHERE id=$1", [T]))[0].draft;
    const steps = [step("one", { targets: [{ by: "tag", value: "export" }] })];
    const saved = await panel({ action: "save", revision: 0, content: { steps, autoStart: false, senderId: "x" }, definition: { audience: "all" }, title: "Mine" }, token);
    assert.deepEqual([saved.status, saved.body.revision, saved.body.problems, saved.body.content.steps[0].id], [200, 1, [], "one"]);
    const now = (await sql("a", "SELECT title,draft,updated_by,live_version FROM outbound_messages WHERE id=$1", [T]))[0];
    assert.deepEqual(now, { title: "My tour", draft: { ...before, content: { ...before.content, steps } }, updated_by: "owner", live_version: null });
    // The same again is no change; what isn't a tour is refused.
    assert.equal((await panel({ action: "save", revision: 1, content: { steps } }, token)).body.revision, 1);
    for (const content of [null, "x", [], { steps: "x" }, { steps: [null] }]) assert.equal((await panel({ action: "save", revision: 1, content }, token)).status, 400);
    assert.equal((await panel({ action: "save", revision: 1, content: { steps: Array.from({ length: 110 }, (_, i) => step("s" + i, { text: "x".repeat(400) })) } }, token)).status, 400);
    assert.equal((await panel({ action: "publish" }, token)).status, 400);

    // Someone else's change meanwhile: said, with who, and not saved over; from Relay's editor too.
    const editor = (await agent(`outbound-message?id=${T}`)).body;
    assert.equal(editor.revision, 1);
    const theirs = { ...editor.draft, content: { ...editor.draft.content, steps: [step("theirs")] } };
    const inRelay = await agent("outbound-message", { action: "save", id: T, title: "My tour", definition: theirs, revision: 1 });
    assert.equal(inRelay.body.revision, 2);
    const late = await panel({ action: "save", revision: 1, content: { steps } }, token);
    assert.equal(late.status, 409);
    assert.deepEqual([late.body.error.code, /^You changed this draft somewhere else/.test(late.body.error.message)], ["OUTBOUND_CHANGED", true]);
    await sql("a", "UPDATE outbound_messages SET draft_by='mate' WHERE id=$1", [T]);
    assert.equal((await panel({ action: "save", content: { steps } }, token)).body.error.message, "Mate changed this draft after you opened it, so yours isn't saved.");
    assert.equal((await panel({ action: "read" }, token)).body.content.steps[0].id, "theirs");
    assert.equal((await panel({ action: "save", revision: 2, content: { steps } }, token)).body.revision, 3);
    assert.equal((await agent("outbound-message", { action: "save", id: T, title: "My tour", definition: theirs, revision: 2 })).status, 409);
    // Without a revision (the API as it was), a save works as before.
    assert.equal((await agent("outbound-message", { action: "save", id: T, title: "Renamed", definition: theirs })).body.revision, 4);

    // What's live stays as it is: the panel changes the draft only.
    const TIPS = (await sql("a", "SELECT id FROM subscription_types WHERE channel='in_app' LIMIT 1"))[0]?.id ?? (await agent("subscription-settings", { action: "create", name: "Tips", consent: "opt_out", channel: "in_app" }), (await sql("a", "SELECT id FROM subscription_types WHERE name='Tips'"))[0].id);
    await agent("outbound-message", { action: "save", id: T, title: "My tour", definition: { ...theirs, subscriptionTypeId: TIPS } });
    assert.equal((await agent("outbound-message", { action: "publish", id: T })).status, 200);
    const live = (await panel({ action: "read" }, token)).body;
    assert.equal(live.message.live, true);
    await panel({ action: "save", revision: live.revision, content: { steps } }, token);
    assert.equal((await sql("a", "SELECT definition FROM outbound_versions WHERE message_id=$1", [T]))[0].definition.content.steps[0].id, "theirs");

    // A tooltip: its words, element and side.
    const tip = (await make("tooltip")).message.id as string;
    const p = await open(tip);
    assert.equal(p.message.type, "tooltip");
    const tipped = await panel({ action: "save", revision: 0, content: { ...p.content, text: "Export it", targets: [{ by: "selector", value: "#x" }], steps } }, p.token);
    assert.deepEqual([tipped.body.problems, tipped.body.content.text, "steps" in tipped.body.content], [[], "Export it", false]);

    // Two hours, and no more: the link, and the panel.
    const later = (h: number) => new Date(Date.now() + h * 3_600_000);
    const raw = <T,>(work: (q: any) => Promise<T>) => tenant(db.connect, "a", work);
    await assert.rejects(raw((q) => readBuilder(q, "a", token, later(2.1))), /has ended/);
    await assert.rejects(raw((q) => saveBuilder(q, "a", token, { revision: 0, content: { steps } }, later(2.1))), /has ended/);
    const unused = codeOf((await link(T)).body.url);
    await assert.rejects(raw((q) => openBuilder(q, "a", { code: unused, origin: SITE }, later(2.1))), /has ended/);
    // Starting another clears that teammate's ended ones.
    await raw((q) => startBuilding(q, "a", "owner-a", { id: T, url: SITE }, later(2.1)));
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM outbound_builder_sessions"))[0].n, 1);

    // It ends at once when they close it, when the website is taken off the list, when their role no
    // longer allows it, when the message is archived, and when building is turned off.
    const a = await open(T);
    const read = async (t = a.token) => (await panel({ action: "read" }, t)).status;
    assert.equal(await read(), 200);
    await sql("a", `UPDATE brands SET settings=jsonb_set(settings,'{allowedOrigins}','["https://new.test"]')`);
    assert.equal(await read(), 401);
    await sql("a", `UPDATE brands SET settings=jsonb_set(settings,'{allowedOrigins}','["https://shop.test"]')`);
    assert.equal(await read(), 200);
    const role = (await sql("a", "SELECT role_id FROM teammates WHERE id='owner'"))[0].role_id;
    await sql("a", "UPDATE teammates SET role_id=(SELECT role_id FROM teammates WHERE id='mate') WHERE id='owner'");
    assert.equal(await read(), 403);
    await sql("a", "UPDATE teammates SET role_id=$1 WHERE id='owner'", [role]);
    await sql("a", "UPDATE workspace_features SET enabled=false WHERE name='outbound_builder_v1'");
    assert.equal(await read(), 401);
    await sql("a", "UPDATE workspace_features SET enabled=true WHERE name='outbound_builder_v1'");
    assert.equal(await read(), 200);
    await agent("outbound-message", { action: "archive", id: T });
    assert.equal(await read(), 404);
    const b = await open(tip);
    assert.equal((await panel({ action: "end" }, b.token)).status, 200);
    assert.equal(await read(b.token), 401);

    // The rollback: every panel stops, and the drafts stay.
    const c = await open(tip);
    await sql("a", readFileSync("db/rollback/0141_outbound_builder.sql", "utf8").replace(/^--.*$/gm, "").trim());
    assert.equal(await read(c.token), 401);
    assert.equal((await sql("a", "SELECT draft FROM outbound_messages WHERE id=$1", [tip]))[0].draft.content.text, "Export it");
  } finally {
    await db.close();
  }
});

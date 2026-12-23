import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { getIdentity, seedFoundation } from "../server/people";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { checkEvent, recordEvent } from "../server/events";
import { dueBanner, dueInApp, outboundAction } from "../server/outbound";
import { abReadout, blankDefinition, entryDefinition, outboundProblems, sampleSize, variantOf, type OutboundDefinition } from "../lib/outbound";

/**
 * Outbound A/B tests (phase 13, O5; docs/OUTBOUND_STEP7.md): a test's checks, the split, the
 * sample size and the honest readout; then through the API: off by default, the size fixed as it
 * goes live, each person on one version (a banner's text, whether it closes, a chat's text), the
 * running test locked, the readout before and at the sample, a manager choosing B, per workspace,
 * and the rollback.
 */
test("A/B tests: the checks, the split, the sample size and the readout", async () => {
  const banner: OutboundDefinition = {
    ...blankDefinition("banner", "owner"),
    content: { text: "Share reports", position: "top", dismissible: true, action: null },
    subscriptionTypeId: "t",
    goal: { event: "exported report", days: 14 },
  };
  const b = { text: "Your team can see your reports now", position: "top" as const, dismissible: true, action: null };
  const tested: OutboundDefinition = { ...banner, test: { content: b, expectedPercent: 10, minPoints: 5 } };
  assert.deepEqual(outboundProblems(tested), []);
  const one = (x: Partial<OutboundDefinition>) => outboundProblems({ ...tested, ...x });
  assert.deepEqual(one({ goal: null }), ["An A/B test needs a goal to decide it."]);
  assert.deepEqual(one({ test: { ...tested.test!, content: banner.content } }), ["Version B is the same as A: change it, or remove the test."]);
  assert.deepEqual(one({ test: { ...tested.test!, content: { ...b, text: "" } } }), ["Version B: Write the banner (300 characters at most)."]);
  assert.deepEqual(one({ reentry: { mode: "every" }, cap: { count: 1, days: 1 } }), ["An A/B test needs someone to enter once, or once a period."]);
  assert.deepEqual(one({ test: { ...tested.test!, expectedPercent: 0 } }), ["Expect a goal rate of 0.1% to 95%."]);
  assert.deepEqual(one({ test: { ...tested.test!, minPoints: 60 } }), ["Look for a difference of 0.1 to 50 points (the two rates under 99%)."]);
  assert.deepEqual(one({ test: { ...tested.test!, expectedPercent: 40, minPoints: 0.1 } }), ["A difference that small needs 3,769,024 people in each version: look for a larger one."]);
  // A's own problem is said once, as A's (not again as B's).
  assert.deepEqual(one({ content: { ...banner.content, text: "" } }), ["Write the banner (300 characters at most)."]);

  // B's content for B; A's (the message's own) otherwise.
  assert.equal(entryDefinition(tested, "b").content.text, b.text);
  assert.equal(entryDefinition(tested, "a").content.text, "Share reports");
  assert.equal(entryDefinition(banner, "b").content.text, "Share reports", "no test: the message's own");

  // The size: 80% power at 5% for 10% against 15%.
  assert.equal(sampleSize(10, 5), 683);
  assert.equal(sampleSize(10, 30), 29);

  // The split: stable, about even, and only with a test.
  const ids = Array.from({ length: 1000 }, (_, i) => `contact-${i}`);
  const split = await Promise.all(ids.map((id) => variantOf(tested, id, "message-1")));
  const bs = split.filter((v) => v === "b").length;
  assert.ok(bs > 450 && bs < 550, `about half in B (${bs})`);
  assert.equal(await variantOf(tested, "contact-7", "message-1"), split[7], "the same person, the same version");
  assert.equal(await variantOf(banner, "contact-7", "message-1"), "message");

  // The readout: nothing before the sample, then a test at 5%.
  assert.deepEqual(abReadout({ n: 300, converted: 30 }, { n: 683, converted: 110 }, 683), {
    ready: false,
    winner: null,
    aRate: null,
    bRate: null,
    difference: null,
    low: null,
    high: null,
    verdict: "Not enough data yet: 300 of 683 in A, 683 of 683 in B.",
  });
  const won = abReadout({ n: 683, converted: 68 }, { n: 683, converted: 110 }, 683);
  assert.equal(won.winner, "b");
  assert.equal(won.verdict, "B reached the goal more often: 6.1 points more (between 2.6 points and 9.7 points).");
  assert.equal(abReadout({ n: 683, converted: 110 }, { n: 683, converted: 68 }, 683).winner, "a");
  const even = abReadout({ n: 683, converted: 70 }, { n: 683, converted: 75 }, 683);
  assert.equal(even.winner, null);
  assert.match(even.verdict, /^No clear difference between A and B \(B minus A: between -2\.5 points and 4\.0 points\)\.$/);
});

test("A/B tests through the API: off by default, the split as delivered, the lock, the readout, choosing B, per workspace, the rollback", async () => {
  const db = await testDatabase();
  const env: ApiEnvironment = {
    connect: db.connect,
    sessionSecret: "s".repeat(40),
    identityMaster: "m".repeat(40),
    bridgeSecret: "b".repeat(40),
    realtimeUrl: "wss://relay.test/realtime",
    storageTransport: "local-pglite",
  };
  const sql = <T = any>(w: string, text: string, values: unknown[] = []) => tenant(db.connect, w, async (q) => (await q.query<T>(text, values)).rows);
  const agent = async (path: string, data?: unknown, principal = "owner-a", workspace = "a") => {
    const response = await bridgeAgentRequest(
      new Request("https://app.test/api/agent/" + path, {
        method: data === undefined ? "GET" : "POST",
        headers: { origin: "https://app.test", "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      }),
      principal,
      {
        RELAY_AGENT_INBOX_V1: "true",
        RELAY_STORAGE_AUTHORITY: "postgres",
        RELAY_API_ORIGIN: "https://relay.test",
        RELAY_WORKSPACE_ID: workspace,
        RELAY_BRIDGE_SECRET: env.bridgeSecret,
      },
      (r) => handleApi(r, env),
    );
    return { status: response.status, body: (await response.json()) as any };
  };
  const page = { pageUrl: "https://shop.test/app", device: "desktop" as const, locale: "en" };
  const visitor = (name: string) => tenant(db.connect, "a", (q) => getIdentity(q, "a", "anonymous", name));
  const showBanner = (identityId: string) => tenant(db.connect, "a", (q) => dueBanner(q, "a", { identityId }, page));
  try {
    for (const w of ["a", "b"]) {
      await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: [], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('settings_v1','segments_v1','outbound_v1')");
    }
    assert.deepEqual(await sql("a", "SELECT enabled FROM workspace_features WHERE name='outbound_ab_v1'"), [{ enabled: false }], "off by default");
    const TIPS = (await agent("subscription-settings", { action: "create", name: "Tips", consent: "opt_out", channel: "in_app" })).body.types.find((t: any) => t.name === "Tips").id;

    // A banner with a test: refused while A/B tests are off.
    const made = (await agent("outbound-message", { action: "create", type: "banner", title: "Shared reports" })).body;
    const A = { text: "Share any report with your team.", position: "top", dismissible: true, action: null };
    const B = { text: "Your team can see your reports now.", position: "top", dismissible: false, action: null };
    const def = {
      ...made.draft,
      content: A,
      test: { content: B, expectedPercent: 10, minPoints: 30 },
      subscriptionTypeId: TIPS,
      audience: { segmentId: null, rules: { match: "all", rules: [] }, sendTime: [] },
      delivery: { mode: "ongoing" },
      quietHours: false,
      goal: { event: "exported report", days: 7 },
    };
    const ID = made.message.id as string;
    await agent("outbound-message", { action: "save", id: ID, definition: def });
    assert.equal((await agent(`outbound-message?id=${ID}`)).body.problems[0], "A/B tests are not enabled for this workspace.");
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).body.error.message, "A/B tests are not enabled for this workspace.");
    await sql("a", "UPDATE workspace_features SET enabled=true WHERE name='outbound_ab_v1'");
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).status, 200);
    // The sample size is fixed as it goes live.
    assert.equal((await sql("a", "SELECT definition->'test'->>'sampleSize' AS n FROM outbound_versions WHERE message_id=$1", [ID]))[0].n, "29");

    // Each person gets one version: its text, and whether it closes.
    const people: { identityId: string; entryId: string; text: string }[] = [];
    // 100 visitors, split by a hash of random ids: both versions get the 29 they need in all but about one run in 50,000 (80 fell short about once in 100).
    for (let i = 0; i < 100; i++) {
      const v = await visitor(`ab-${i}`);
      const [shown] = await showBanner(v.identityId);
      people.push({ identityId: v.identityId, entryId: shown.entryId, text: shown.text });
    }
    const entries = await sql<{ id: string; variant: string; contact_id: string }>("a", "SELECT id,variant,contact_id FROM outbound_entries WHERE message_id=$1", [ID]);
    for (const p of people) {
      const e = entries.find((x) => x.id === p.entryId)!;
      assert.equal(p.text, e.variant === "b" ? B.text : A.text, "the text is the entry's version");
    }
    const inB = people.filter((p) => p.text === B.text);
    const inA = people.filter((p) => p.text === A.text);
    assert.ok(inA.length >= 29 && inB.length >= 29, `both versions reach the sample (${inA.length}, ${inB.length})`);
    assert.equal((await showBanner(inB[0].identityId))[0].text, B.text, "the same version on the next page");
    await assert.rejects(tenant(db.connect, "a", (q) => outboundAction(q, "a", inB[0].identityId, inB[0].entryId, "dismissed")), /can't be closed/, "B can't be closed");
    await tenant(db.connect, "a", (q) => outboundAction(q, "a", inA[0].identityId, inA[0].entryId, "dismissed"));

    // A running test is locked: its versions and goal stay as they are.
    await agent("outbound-message", { action: "save", id: ID, definition: { ...def, test: { ...def.test, content: { ...B, text: "Changed" } } } });
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).body.error.message, "A running A/B test's versions and goal stay as they are: send only A or only B to change them.");
    await agent("outbound-message", { action: "save", id: ID, definition: { ...def, goal: { event: "exported report", days: 14 } } });
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).status, 400, "nor its goal");
    // Its other settings can change (a new version of the same test).
    await agent("outbound-message", { action: "save", id: ID, definition: { ...def, stopAt: "2099-01-01T00:00:00Z" } });
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).status, 200);

    // The readout: nothing yet, as no one's goal window has closed.
    let detail = (await agent(`outbound-message?id=${ID}`)).body;
    assert.equal(detail.stats.test.running, true);
    assert.equal(detail.stats.test.sampleSize, 29);
    assert.equal(detail.stats.test.ready, false);
    assert.equal(detail.stats.test.verdict, "Not enough data yet: 0 of 29 in A, 0 of 29 in B.");
    assert.equal(detail.stats.test.a.n + detail.stats.test.b.n, 100);
    // Their windows close (entered 10 days ago); half of B exported a report, a few of A.
    await sql("a", "UPDATE outbound_entries SET entered_at=now()-interval '10 days' WHERE message_id=$1", [ID]);
    const convert = async (list: typeof people, count: number) => {
      for (const p of list.slice(0, count)) {
        const contact = entries.find((x) => x.id === p.entryId)!.contact_id;
        await tenant(db.connect, "a", (q) => recordEvent(q, "a", contact, checkEvent({ name: "exported report" }), "api", `x-${p.entryId}`));
      }
    };
    // The first 29 of each count (by when they entered); later ones aren't looked at.
    const order = await sql<{ id: string }>("a", "SELECT id FROM outbound_entries WHERE message_id=$1 ORDER BY entered_at,id", [ID]);
    const sorted = (list: typeof people) => [...list].sort((x, y) => order.findIndex((o) => o.id === x.entryId) - order.findIndex((o) => o.id === y.entryId));
    await convert(sorted(inB), 15);
    await convert(sorted(inA), 2);
    await sql("a", "UPDATE contact_events SET occurred_at=now()-interval '9 days' WHERE name='exported report'");
    detail = (await agent(`outbound-message?id=${ID}`)).body;
    assert.equal(detail.stats.test.ready, true);
    assert.equal(detail.stats.test.winner, "b");
    assert.match(detail.stats.test.verdict, /^B reached the goal more often: 44\.8 points more \(between /);
    assert.equal(detail.stats.goal.sent.n, 100, "A and B together are the ones sent it");

    // Choosing: only B from now; people already in keep theirs.
    assert.equal((await agent("outbound-message", { action: "choose", id: ID, variant: "c" })).body.error.message, "Choose A or B.");
    assert.equal((await agent("outbound-message", { action: "choose", id: ID, variant: "b" }, "owner-b", "b")).status, 404, "another workspace's message");
    detail = (await agent("outbound-message", { action: "choose", id: ID, variant: "b" })).body;
    assert.deepEqual(detail.draft.content, B);
    assert.equal(detail.draft.test, null);
    assert.equal(detail.stats.test.running, false);
    assert.equal(detail.stats.test.winner, "b", "the test's readout stays");
    assert.equal((await agent("outbound-message", { action: "choose", id: ID, variant: "a" })).body.error.message, "This message has no A/B test running.");
    const late = await visitor("ab-late");
    assert.equal((await showBanner(late.identityId))[0].text, B.text);
    assert.equal((await sql("a", "SELECT variant FROM outbound_entries WHERE message_id=$1 AND contact_id=(SELECT contact_id FROM identity_contact_mappings WHERE identity_id=$2)", [ID, late.identityId]))[0].variant, "message");
    assert.equal((await showBanner(inA[1].identityId))[0].text, A.text, "already in A: still A");

    // A chat's text is its version's too.
    const chat = (await agent("outbound-message", { action: "create", type: "chat", title: "Hello" })).body;
    await agent("outbound-message", {
      action: "save",
      id: chat.message.id,
      definition: {
        ...chat.draft,
        content: { text: "Hello from A", senderId: "owner" },
        test: { content: { text: "Hello from B", senderId: "owner" }, expectedPercent: 10, minPoints: 5 },
        subscriptionTypeId: TIPS,
        audience: { segmentId: null, rules: { match: "all", rules: [] }, sendTime: [] },
        delivery: { mode: "ongoing" },
        quietHours: false,
        goal: { event: "exported report", days: 7 },
      },
    });
    assert.equal((await agent("outbound-message", { action: "publish", id: chat.message.id })).status, 200);
    for (let i = 0; i < 6; i++) {
      const v = await visitor(`chat-${i}`);
      const [got] = await tenant(db.connect, "a", (q) => dueInApp(q, "a", { identityId: v.identityId, brandId: "default" }, page));
      const e = (await sql("a", "SELECT variant FROM outbound_entries WHERE id=$1", [got.entryId]))[0];
      const body = (await sql("a", "SELECT body FROM conversation_parts WHERE conversation_id=$1 AND kind='teammate_reply'", [got.conversationId]))[0].body;
      assert.equal(body, e.variant === "b" ? "Hello from B" : "Hello from A");
    }

    // The rollback: entries in A or B become the message's.
    const rollback = readFileSync("db/rollback/0134_outbound_ab_tests.sql", "utf8");
    for (const statement of rollback.split(";").map((x) => x.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await sql("a", statement);
    assert.deepEqual(await sql("a", "SELECT DISTINCT variant FROM outbound_entries WHERE message_id=$1", [ID]), [{ variant: "message" }]);
  } finally {
    await db.close();
  }
});

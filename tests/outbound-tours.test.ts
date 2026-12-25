import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { getIdentity, seedFoundation } from "../server/people";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { setSubscription } from "../server/subscriptions";
import { erase, findSubject } from "../server/erasure";
import { exportDocument } from "../server/data-requests";
import { checkEvent, recordEvent } from "../server/events";
import { checklistsFor } from "../server/outbound-checklists";
import { dueTours, resumeTour, startTour, tourAbsent, tourAction } from "../server/outbound-tours";
import { blankDefinition, bucket, outboundProblems, tourGoes, type OutboundDefinition, type TourStep } from "../lib/outbound";

/**
 * Outbound product tours (phase 13, O8a; docs/OUTBOUND_STEP13.md): a tour's checks; then through the
 * API: off by default, its events checked, offered by page without using anyone's one time, started
 * once within the caps, asked for whatever the caps, opt-outs and control group say, each step,
 * branch, event and ending recorded, versions, another workspace and other people refused over the
 * messenger's own routes, the numbers, a checklist's task, the export, erasure and the rollback.
 */
const step = (id: string, x: Partial<TourStep> = {}): TourStep => ({ id, title: "", text: `See ${id}`, targets: [], side: "auto", page: null, advance: "button", event: null, buttons: [], then: "next", ...x });
const at = (value: string) => [{ by: "tag" as const, value }];

test("a tour's checks", () => {
  const base = blankDefinition("tour", "owner");
  assert.deepEqual(base.content, { text: "", steps: [], autoStart: true });
  assert.equal(base.delivery.mode, "ongoing");
  assert.equal(base.quietHours, true);
  assert.deepEqual(outboundProblems(base), ["Add its steps: 1 to 20.", "Choose its subscription type: every message has one."]);
  const ok: OutboundDefinition = { ...base, subscriptionTypeId: "tips", content: { ...base.content, steps: [step("one")] } };
  assert.deepEqual(outboundProblems(ok), []);
  const steps = (...s: TourStep[]) => outboundProblems({ ...ok, content: { ...ok.content, steps: s } });
  assert.deepEqual(steps(...Array.from({ length: 20 }, (_, i) => step("s" + i))), []);
  assert.deepEqual(steps(...Array.from({ length: 21 }, (_, i) => step("s" + i))), ["Add its steps: 1 to 20."]);
  for (const ids of [["a", "a"], ["next", "b"], ["end", "b"]]) assert.deepEqual(steps(...ids.map((id) => step(id))), ["Each step needs its own id."]);
  assert.deepEqual(steps(step("a", { text: " " }), step("b", { title: "x".repeat(81) })), ["Step 1: write what it says (400 characters at most).", "Step 2: keep its title to 80 characters."]);
  assert.deepEqual(steps(step("a", { targets: [{ by: "selector", value: "a{b" }] })), ["Step 1: its element: one CSS selector (300 characters at most)."]);
  for (const page of ["//evil.example", "https://evil.example", "reports"]) assert.deepEqual(steps(step("a", { page })), ["Step 1: its page is one of your site's (/settings)."], page);
  assert.deepEqual(steps(step("a", { advance: "press" })), ["Step 1: choose the element people press to go on."]);
  assert.deepEqual(steps(step("a", { advance: "press", targets: at("x") })), []);
  assert.deepEqual(steps(step("a", { advance: "event" })), ["Step 1: choose the event that moves it on."]);
  assert.deepEqual(steps(step("a", { buttons: Array.from({ length: 4 }, () => ({ label: "Go", to: "end" })) })), ["Step 1: 3 buttons at most."]);
  assert.deepEqual(steps(step("a", { buttons: [{ label: "", to: "gone" }] })), ["Step 1: label button 1 (40 characters at most).", "Step 1: choose where button 1 goes."]);
  assert.deepEqual(steps(step("a", { then: "gone" })), ["Step 1: choose what comes after it."]);
  // Going back is fine; a step nothing leads to isn't.
  assert.deepEqual(steps(step("a"), step("b", { buttons: [{ label: "Again", to: "a" }, { label: "Done", to: "end" }] })), []);
  assert.deepEqual(steps(step("a", { then: "end" }), step("b")), ["Step 2: nothing leads to it."]);
  assert.deepEqual([tourGoes([{ id: "a" }, { id: "b" }], 0, "next"), tourGoes([{ id: "a" }, { id: "b" }], 1, "next"), tourGoes([{ id: "a" }, { id: "b" }], 1, "a"), tourGoes([{ id: "a" }], 0, "end")], [1, -1, 0, -1]);
  // What doesn't apply to a tour, in words.
  assert.deepEqual(outboundProblems({ ...ok, delivery: { mode: "once" } }), ["A tour is there while it's live: it has no other delivery."]);
  assert.deepEqual(outboundProblems({ ...ok, cap: { count: 1, days: 7 } }), ["A tour starts by itself once a person: it has no other limit of its own."]);
  assert.deepEqual(outboundProblems({ ...ok, holdoutPercent: 10, content: { ...ok.content, autoStart: false } }), ["A control group is for a tour that starts by itself.", "A control group needs a goal to compare."]);
  const goal = { event: "upgraded plan", days: 14 };
  assert.deepEqual(outboundProblems({ ...ok, goal, test: { content: { ...ok.content, steps: [step("two")] }, expectedPercent: 10, minPoints: 5 } }), ["Tours can't be A/B tested yet."]);
  assert.deepEqual(outboundProblems({ ...ok, goal, holdoutPercent: 10 }), []);
});

test("tours: off by default, offered, started once within the caps, asked for, steps and endings, versions, numbers, per workspace, the control group, a checklist's task, the export, erasure, the rollback", async () => {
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
  type Who = { identityId: string; contactId: string };
  const ctx = (path = "/tours") => ({ pageUrl: "https://shop.test" + path, device: "desktop" as const, locale: "en" });
  const offered = async (who: Who, path?: string) => (await tenant(db.connect, "a", (q) => dueTours(q, "a", who, ctx(path)))).map((t) => t.id);
  const start = (who: Who, id: string, asked = false) => tenant(db.connect, "a", (q) => startTour(q, "a", who, { id, asked }, ctx()));
  const resume = (who: Who, entryId: string) => tenant(db.connect, "a", (q) => resumeTour(q, "a", who, entryId));
  const act = (who: Who, tour: { entryId: string; version: number }, action: string, stepId: string, x: { choice?: number; page?: string } = {}) =>
    tenant(db.connect, "a", (q) => tourAction(q, "a", who, { entryId: tour.entryId, version: tour.version, action, stepId, choice: x.choice, page: x.page ?? null }));
  const did = (who: Who, name: string, occurredAt?: string) => tenant(db.connect, "a", (q) => recordEvent(q, "a", who.contactId, checkEvent({ name, ...(occurredAt ? { occurredAt } : {}) }), "api", crypto.randomUUID()));
  const entry = async (id: string) => (await sql("a", "SELECT status,asked,tour_state,tour_step,finished_at IS NOT NULL AS finished,seen_at IS NOT NULL AS seen FROM outbound_entries WHERE id=$1", [id]))[0];
  const visitor = async (w: string) => {
    const call = async (path: string, body: unknown, token?: string) => {
      const r = await handleApi(
        new Request("https://relay.test/v1/messenger/" + path, {
          method: "POST",
          headers: { origin: "https://shop.test", "content-type": "application/json", "idempotency-key": crypto.randomUUID(), ...(token ? { authorization: "Bearer " + token } : {}) },
          body: JSON.stringify(body),
        }),
        env,
      );
      return { status: r.status, body: (await r.json()) as any };
    };
    const boot = await call("boot", { workspaceId: w, brandId: "default", deviceToken: crypto.randomUUID().replace(/-/g, ""), pageUrl: "https://shop.test" });
    return (path: string, body: unknown) => call(path, body, boot.body.token);
  };
  try {
    for (const w of ["a", "b"]) {
      await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: ["https://shop.test"], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('settings_v1','segments_v1','outbound_v1')");
    }
    await agent("subscription-settings", { action: "create", name: "Tips", consent: "opt_out", channel: "in_app" });
    const TIPS = ((await agent("subscription-settings")).body.types as { id: string; name: string }[]).find((t) => t.name === "Tips")!.id;

    // Off by default: none made.
    assert.equal((await sql("a", "SELECT enabled FROM workspace_features WHERE name='outbound_tour_v1'"))[0].enabled, false);
    assert.equal((await agent("outbound-message", { action: "create", type: "tour", title: "Welcome" })).body.error.message, "Product tours are not enabled for this workspace.");
    assert.equal((await agent("outbound")).body.choices.tours, false);
    await sql("a", "UPDATE workspace_features SET enabled=true WHERE name='outbound_tour_v1'");
    assert.equal((await agent("outbound")).body.choices.tours, true);

    const person = (name: string) => tenant(db.connect, "a", (q) => getIdentity(q, "a", "user", name, { name, email: `${name}@example.com` }));
    const [ada, sam, lin, mel] = [await person("ada"), await person("sam"), await person("lin"), await person("mel")];
    const make = async (title: string, content: Partial<OutboundDefinition["content"]>, x: Partial<OutboundDefinition> = {}) => {
      const made = (await agent("outbound-message", { action: "create", type: "tour", title })).body;
      const id = made.message.id as string;
      const def: OutboundDefinition = { ...made.draft, subscriptionTypeId: TIPS, quietHours: false, ...x, content: { ...made.draft.content, ...content } };
      const publish = async (d: OutboundDefinition) => {
        await agent("outbound-message", { action: "save", id, title, definition: d });
        return agent("outbound-message", { action: "publish", id });
      };
      return { id, def, publish, first: await publish(def) };
    };
    const stats = async (id: string) => (await agent(`outbound-message?id=${id}`)).body.stats.tour;

    // Its events must be tracked.
    const steps = [
      step("hello", { targets: at("menu"), buttons: [{ label: "Show me", to: "next" }, { label: "Skip", to: "end" }] }),
      step("press", { targets: at("export"), advance: "press" }),
      step("wait", { advance: "event", event: "exported report", page: "/reports" }),
    ];
    const onTours = { segmentId: null, rules: { match: "all" as const, rules: [] }, sendTime: [{ field: "page_url" as const, op: "contains" as const, value: "/tours" }] };
    const T = await make("Welcome", { steps }, { audience: onTours });
    assert.match(JSON.stringify(T.first.body), /Step 3: the event “exported report” isn't tracked/);
    await did(ada, "exported report", new Date(Date.now() - 86_400_000).toISOString());
    assert.equal((await T.publish(T.def)).status, 200);

    // Offered on its pages, without using anyone's one time: nothing's entered until it starts.
    assert.deepEqual([await offered(ada), await offered(ada, "/other")], [[T.id], []]);
    assert.deepEqual(await offered(ada), [T.id]);
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM outbound_entries"))[0].n, 0);
    // Its first element isn't on the page: kept as its health, and still nobody's one time.
    await tenant(db.connect, "a", (q) => tourAbsent(q, "a", ada, { id: T.id, version: 1 }, ctx(), "https://shop.test/tours"));
    let numbers = await stats(T.id);
    assert.deepEqual([numbers.people, numbers.steps[0].anchor.state, numbers.steps[0].anchor.missing, numbers.steps[0].anchor.missingPage], [0, "never", 1, "https://shop.test/tours"]);
    assert.deepEqual(await offered(ada), [T.id]);

    // Started: once, however often it's asked for by the page.
    const hers = (await start(ada, T.id))!;
    assert.deepEqual([hers.version, hers.plain, hers.steps.map((s) => s.id)], [1, false, ["hello", "press", "wait"]]);
    assert.deepEqual([await offered(ada), await start(ada, T.id)], [[], null]);
    assert.deepEqual(await entry(hers.entryId), { status: "sent", asked: false, tour_state: "running", tour_step: "hello", finished: false, seen: false });
    // Its steps, a choice, and the next page.
    await act(ada, hers, "step", "hello");
    await assert.rejects(act(ada, hers, "chose", "hello", { choice: 2 }), /which button/);
    await act(ada, hers, "chose", "hello", { choice: 0 });
    await act(ada, hers, "step", "press");
    await assert.rejects(act(ada, hers, "step", "nope"), /which step/);
    await assert.rejects(act(ada, hers, "dance", "press"), /Say step/);
    assert.equal((await resume(ada, hers.entryId))?.entryId, hers.entryId);
    // An event moves a step on only if it happened since the step was shown.
    await act(ada, hers, "step", "wait");
    assert.equal((await act(ada, hers, "happened", "wait")).happened, false, "yesterday's doesn't count");
    await did(ada, "exported report");
    assert.equal((await act(ada, hers, "happened", "wait")).happened, true);
    await act(ada, hers, "finished", "wait");
    assert.deepEqual(await entry(hers.entryId), { status: "sent", asked: false, tour_state: "finished", tour_step: "wait", finished: true, seen: true });
    assert.equal(await resume(ada, hers.entryId), null, "finished, it isn't taken up again");
    numbers = await stats(T.id);
    assert.deepEqual([numbers.people, numbers.asked, numbers.finished], [1, 0, 1]);
    assert.deepEqual(numbers.steps.map((s: any) => [s.shown, s.stopped]), [[1, 0], [1, 0], [1, 0]]);
    assert.deepEqual(numbers.steps[0].buttons, [{ label: "Show me", people: 1 }, { label: "Skip", people: 0 }]);
    assert.equal(numbers.steps[0].anchor.state, "ok", "shown since it was missing");

    // Asked for again: the same entry, and still finished once.
    const again = (await start(ada, T.id, true))!;
    assert.equal(again.entryId, hers.entryId);
    await act(ada, again, "step", "hello");
    await act(ada, again, "closed", "hello");
    assert.deepEqual([(await stats(T.id)).finished, (await stats(T.id)).closed], [1, 0]);

    // Nobody else's.
    await assert.rejects(act(sam, hers, "step", "hello"), /isn't available/);
    assert.equal(await resume(sam, hers.entryId), null);

    // Sam closes it at the second step; Lin's third isn't there; Mel leaves it.
    const his = (await start(sam, T.id))!;
    await act(sam, his, "step", "press");
    await act(sam, his, "closed", "press");
    const lins = (await start(lin, T.id))!;
    await act(lin, lins, "missing", "press", { page: "https://shop.test/reports" });
    const mels = (await start(mel, T.id))!;
    await act(mel, mels, "step", "hello");
    await sql("a", "UPDATE outbound_entries SET tour_at=now()-interval '40 minutes' WHERE id=$1", [mels.entryId]);
    numbers = await stats(T.id);
    assert.deepEqual([numbers.people, numbers.finished, numbers.closed, numbers.missing, numbers.left, numbers.now], [4, 1, 1, 1, 1, 0]);
    assert.deepEqual(numbers.steps.map((s: any) => s.stopped), [1, 2, 0]);
    assert.equal(numbers.steps[1].anchor.missing, 1);

    // The workspace's cap: a tour that starts by itself counts, and is held by it; one asked for neither.
    await sql("a", "UPDATE outbound_settings SET cap_count=1,cap_days=7");
    const second = await make("Second", { steps: [step("only")] }, { audience: onTours });
    assert.equal(second.first.status, 200);
    const kim = await person("kim");
    const asked = (await start(kim, T.id, true))!;
    assert.equal((await entry(asked.entryId)).asked, true);
    const own = await start(kim, second.id);
    assert.ok(own, "what they asked for used up none of the cap");
    assert.equal(own.plain, true);
    assert.equal(await start(sam, second.id), null, "over the cap");
    assert.deepEqual(await offered(sam), [second.id], "and still to come");
    assert.ok(await start(sam, second.id, true));
    // Taken, by their own doing: it won't start by itself any more.
    assert.deepEqual(await offered(sam), []);

    // Opted out: never by itself, though it's there if they ask.
    const ola = await person("ola");
    await tenant(db.connect, "a", (q) => setSubscription(q, "a", ola.contactId, TIPS, "opted_out", "preference_page", null));
    assert.deepEqual([await offered(ola), await start(ola, second.id)], [[], null]);
    assert.ok(await start(ola, second.id, true));

    // A new version: people in the tour go on in it, by what they've seen; what an old page says late is kept out.
    const kims = (await start(kim, T.id, true))!;
    await T.publish({ ...T.def, content: { ...T.def.content, steps: [steps[0], step("extra"), ...steps.slice(1)] } });
    assert.deepEqual([(await resume(kim, kims.entryId))!.version, (await resume(kim, kims.entryId))!.steps.length], [2, 4]);
    await act(kim, kims, "step", "press");
    numbers = await stats(T.id);
    assert.deepEqual(numbers.steps.map((s: any) => s.shown), [0, 0, 0, 0]);
    await act(kim, { ...kims, version: 2 }, "step", "extra");
    assert.equal((await stats(T.id)).steps[1].shown, 1);

    // The control group: never by itself, its entry kept as it is even when they ask for the tour.
    await sql("a", "UPDATE outbound_settings SET cap_count=50");
    const tested = await make("Tested", { steps: [step("only")] }, { audience: onTours, goal: { event: "exported report", days: 14 }, holdoutPercent: 50 });
    let control = 0;
    const group = [ada, sam, lin, mel, kim];
    for (const p of group) {
      const held = (await bucket(p.contactId, tested.id)) < 50;
      if (held) control++;
      const t = await start(p, tested.id);
      assert.equal(!!t, !held);
      if (held) {
        const theirs = (await start(p, tested.id, true))!;
        assert.equal((await entry(theirs.entryId)).status, "held_out");
      }
    }
    const read = (await agent(`outbound-message?id=${tested.id}`)).body.stats;
    assert.deepEqual([read.sent, read.heldOut, read.tour.people], [group.length - control, control, group.length - control]);

    // A checklist's task starts a tour that's live, and has no button once it isn't.
    await sql("a", "UPDATE workspace_features SET enabled=true WHERE name='outbound_checklist_v1'");
    assert.deepEqual((await agent("outbound")).body.choices.liveTours.map((t: any) => t.title), ["Second", "Tested", "Welcome"]);
    const list = (await agent("outbound-message", { action: "create", type: "checklist", title: "Start" })).body;
    const listDef = (tourId: string) => ({ ...list.draft, subscriptionTypeId: TIPS, content: { ...list.draft.content, title: "Start", tasks: [{ id: "t", title: "Look around", text: "", event: null, action: { kind: "tour", label: "Show me", tourId } }] } });
    await agent("outbound-message", { action: "save", id: list.message.id, title: "Start", definition: listDef("nope") });
    assert.match(JSON.stringify((await agent("outbound-message", { action: "publish", id: list.message.id })).body), /Task 1: its tour isn't live/);
    await agent("outbound-message", { action: "save", id: list.message.id, title: "Start", definition: listDef(second.id) });
    assert.equal((await agent("outbound-message", { action: "publish", id: list.message.id })).status, 200);
    const task = async () => (await tenant(db.connect, "a", (q) => checklistsFor(q, { workspace: "a", brand: "default", identity: ada.identityId, verified: true, locale: "en" })))[0].tasks[0].action;
    assert.deepEqual(await task(), { kind: "tour", label: "Show me", tourId: second.id });

    // Over the messenger's routes: offered to a visitor, unless they're in one or the messenger's open.
    const someone = await visitor("a");
    const due = async (x: object = {}) => (await someone("due", { pageUrl: "https://shop.test/tours", ...x })).body.tours.map((t: any) => t.id).sort();
    assert.deepEqual(await due(), [T.id, second.id, tested.id].sort());
    assert.deepEqual([await due({ tour: true }), await due({ open: true })], [[], []]);
    const theirs = (await someone("tour", { action: "start", id: second.id, pageUrl: "https://shop.test/tours" })).body.tour;
    assert.equal((await someone("tour", { action: "step", entryId: theirs.entryId, version: 1, stepId: "only", pageUrl: "https://shop.test/tours" })).status, 200);
    assert.equal((await someone("tour", { action: "resume", entryId: theirs.entryId })).body.tour.entryId, theirs.entryId);
    assert.equal((await someone("tour", { action: "step", entryId: hers.entryId, version: 1, stepId: "hello" })).status, 404);
    // Another workspace has none of it, whatever its own flag.
    const other = await visitor("b");
    for (const on of [false, true]) {
      await sql("b", "UPDATE workspace_features SET enabled=$1 WHERE name='outbound_tour_v1'", [on]);
      assert.deepEqual((await other("due", { pageUrl: "https://shop.test/tours" })).body.tours, []);
      assert.equal((await other("tour", { action: "start", id: second.id, asked: true })).status, 404);
      assert.equal((await other("tour", { action: "start", id: second.id, pageUrl: "https://shop.test/tours" })).body.tour, null);
      assert.equal((await other("tour", { action: "resume", entryId: theirs.entryId })).body.tour, null);
      assert.equal((await other("tour", { action: "closed", entryId: theirs.entryId, version: 1, stepId: "only" })).status, 404);
    }
    assert.equal((await agent(`outbound-message?id=${T.id}`, undefined, "owner-b", "b")).status, 404);

    // Paused, it ends on the next page, can't be started, and its checklist's task has no button.
    await agent("outbound-message", { action: "pause", id: second.id });
    assert.equal((await someone("tour", { action: "resume", entryId: theirs.entryId })).body.tour, null);
    assert.equal((await someone("tour", { action: "start", id: second.id, asked: true })).status, 404);
    assert.equal(await task(), null);

    // The export, then erasure: Ada's entries and steps go with her.
    const exported = await tenant(db.connect, "a", async (q) => (await exportDocument(q, "a", (await findSubject(q, "a", { contactId: ada.contactId }))!)).document.tours);
    const welcome = exported.find((x) => x.title === "Welcome")!;
    assert.deepEqual([welcome.startedByThem, !!welcome.finishedAt, welcome.steps.map((s) => s.step).sort()], [false, true, ["See hello", "See press", "See wait"]]);
    await tenant(db.connect, "a", async (x) => erase(x, "a", (await findSubject(x, "a", { contactId: ada.contactId }))!));
    for (const t of ["outbound_entries", "outbound_tour_steps"]) assert.equal((await sql("a", `SELECT count(*)::int AS n FROM ${t} WHERE contact_id=$1`, [ada.contactId]))[0].n, 0, t);

    // The rollback: live tours are paused; entries and steps stay.
    const kept = async () => sql("a", "SELECT (SELECT count(*)::int FROM outbound_entries) AS entries,(SELECT count(*)::int FROM outbound_tour_steps) AS steps");
    const count = await kept();
    for (const statement of readFileSync("db/rollback/0140_outbound_tours.sql", "utf8").split(";").map((x) => x.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await sql("a", statement);
    assert.deepEqual(await sql("a", "SELECT DISTINCT type,state FROM outbound_messages ORDER BY 1"), [{ type: "checklist", state: "live" }, { type: "tour", state: "paused" }]);
    assert.deepEqual(await kept(), count);
  } finally {
    await db.close();
  }
});

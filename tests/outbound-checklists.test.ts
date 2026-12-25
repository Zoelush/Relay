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
import { exportDocument } from "../server/data-requests";
import { checkEvent, recordEvent } from "../server/events";
import { dueInApp } from "../server/outbound";
import { checklistAction, checklistsFor } from "../server/outbound-checklists";
import { blankDefinition, bucket, isSitePath, outboundProblems, type ChecklistTask, type OutboundDefinition } from "../lib/outbound";

/**
 * Outbound checklists (phase 13, O7b; docs/OUTBOUND_STEP12.md): a checklist's checks; then through
 * the API: off by default, its events and articles checked, who gets one and keeps it, tasks done by
 * an event (past and new) and by hand, finishing, hiding, versions, opting out, no caps, another
 * workspace and other people refused over the messenger's own routes, the numbers, the control group,
 * a visitor who signs in, the export, erasure and the rollback.
 */
const task = (id: string, x: Partial<ChecklistTask> = {}): ChecklistTask => ({ id, title: `Do ${id}`, text: "", event: null, action: null, ...x });

test("a checklist's checks", () => {
  const base = blankDefinition("checklist", "owner");
  assert.deepEqual(base.content, { text: "", title: "", tasks: [], thanks: "All done. Nice work!", dismissible: true });
  assert.equal(base.delivery.mode, "ongoing");
  assert.equal(base.quietHours, false);
  assert.deepEqual(outboundProblems(base), ["Write the checklist's title (80 characters at most).", "Add its tasks: 1 to 10.", "Choose its subscription type: every message has one."]);
  const ok: OutboundDefinition = { ...base, subscriptionTypeId: "tips", content: { ...base.content, title: "Get started", tasks: [task("one")] } };
  assert.deepEqual(outboundProblems(ok), []);
  const tasks = (...t: ChecklistTask[]) => outboundProblems({ ...ok, content: { ...ok.content, tasks: t } });
  assert.deepEqual(tasks(...Array.from({ length: 10 }, (_, i) => task("t" + i))), []);
  assert.deepEqual(tasks(...Array.from({ length: 11 }, (_, i) => task("t" + i))), ["Add its tasks: 1 to 10."]);
  assert.deepEqual(tasks(task("a"), task("a")), ["Each task needs its own id."]);
  assert.deepEqual(tasks(task("a", { title: " " }), task("b", { text: "x".repeat(301) })), ["Task 1: say what to do (100 characters at most).", "Task 2: keep its explanation to 300 characters."]);
  assert.deepEqual(tasks(task("a", { event: "" })), ["Task 1: choose the event that completes it, or let people mark it."]);
  const link = (url: string, label = "Open") => tasks(task("a", { action: { kind: "link", label, url } }));
  for (const url of ["/settings", "/", "/a?b=c#d", "https://acme.example/x"]) assert.deepEqual(link(url), [], url);
  for (const url of ["//evil.example", "/\\evil.example", "http://acme.example", "javascript:alert(1)", "settings", "/a b", ""]) assert.deepEqual(link(url), ["Task 1: its button opens a page of your site (/settings) or an https address."], url);
  assert.equal(isSitePath("/" + "x".repeat(500)), false);
  assert.deepEqual(link("/settings", ""), ["Task 1: label its button (40 characters at most)."]);
  assert.deepEqual(tasks(task("a", { action: { kind: "article", label: "Read", articleId: "" } })), ["Task 1: choose the article its button opens."]);
  assert.deepEqual(tasks(task("a", { action: { kind: "video", label: "Watch" } as never })), ["Task 1: its button opens a link or a help article, or starts a tour."]);
  // What doesn't apply to a checklist, each in words; a goal and a control group do.
  assert.deepEqual(outboundProblems({ ...ok, delivery: { mode: "once" } }), ["A checklist is there while it's live: it has no other delivery."]);
  assert.deepEqual(outboundProblems({ ...ok, cap: { count: 1, days: 7 } }), ["Someone gets a checklist once and keeps it: it has no limit."]);
  assert.deepEqual(outboundProblems({ ...ok, audience: { ...ok.audience, sendTime: [{ field: "page_url", op: "contains", value: "/x" }] } }), ["A checklist is in the messenger on every page: page rules don't apply."]);
  const goal = { event: "upgraded plan", days: 14 };
  assert.deepEqual(outboundProblems({ ...ok, goal, test: { content: { ...ok.content, title: "Another" }, expectedPercent: 10, minPoints: 5 } }), ["Checklists can't be A/B tested yet."]);
  assert.deepEqual(outboundProblems({ ...ok, goal, holdoutPercent: 10 }), []);
});

test("checklists: off by default, getting and keeping one, events and marking, finishing, hiding, versions, numbers, per workspace, the control group, signing in, erasure, the rollback", async () => {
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
  const lists = (who: Who, now?: Date) => tenant(db.connect, "a", (q) => checklistsFor(q, { workspace: "a", brand: "default", identity: who.identityId, verified: true, locale: "en" }, now));
  const act = (who: Who, entryId: string, action: string, taskId = "") => tenant(db.connect, "a", (q) => checklistAction(q, "a", who.identityId, { entryId, action, taskId }));
  const did = (who: Who, name: string, at?: string) => tenant(db.connect, "a", (q) => recordEvent(q, "a", who.contactId, checkEvent({ name, ...(at ? { occurredAt: at } : {}) }), "api", crypto.randomUUID()));
  const ticks = (l: { tasks: { id: string; done: boolean }[] }) => l.tasks.filter((t) => t.done).map((t) => t.id);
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
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('settings_v1','segments_v1','outbound_v1','knowledge_v1','help_center_v1')");
    }
    await agent("subscription-settings", { action: "create", name: "Tips", consent: "opt_out", channel: "in_app" });
    const TIPS = ((await agent("subscription-settings")).body.types as { id: string; name: string }[]).find((t) => t.name === "Tips")!.id;

    // Off by default: none made.
    assert.equal((await sql("a", "SELECT enabled FROM workspace_features WHERE name='outbound_checklist_v1'"))[0].enabled, false);
    assert.equal((await agent("outbound-message", { action: "create", type: "checklist", title: "Start" })).body.error.message, "Checklists are not enabled for this workspace.");
    assert.equal((await agent("outbound")).body.choices.checklists, false);
    await sql("a", "UPDATE workspace_features SET enabled=true WHERE name='outbound_checklist_v1'");

    // Two articles in a help center: one for everyone, one for signed-in customers.
    await sql("a", "INSERT INTO help_centers(workspace_id,id,brand_id,name,slug,default_locale,locales) VALUES('a','hc','default','Help','help','en',ARRAY['en'])");
    await sql("a", "UPDATE help_centers SET live=true WHERE id='hc'");
    await sql("a", "INSERT INTO help_nodes(workspace_id,id,center_id,kind) VALUES('a','col','hc','collection')");
    for (const [id, audience] of [["guide", "public"], ["private", "signed_in"]]) {
      await sql("a", "INSERT INTO knowledge_records(workspace_id,id,source,owner_id,audience,for_help_center) VALUES('a',$1,'article',(SELECT id FROM teammates LIMIT 1),$2,true)", [id, audience]);
      await sql(
        "a",
        "INSERT INTO knowledge_locales(workspace_id,record_id,locale,status,slug,draft_title,draft_body,draft_updated_by,published_title,published_text,published_at) VALUES('a',$1,'en','published',$1,$1,'{\"type\":\"doc\",\"content\":[]}','owner',$1,'',now())",
        [id],
      );
      await sql("a", "INSERT INTO help_placements(workspace_id,node_id,record_id) VALUES('a','col',$1)", [id]);
    }
    const choices = (await agent("outbound")).body.choices;
    assert.deepEqual([choices.checklists, choices.articles], [true, [{ id: "guide", title: "guide" }, { id: "private", title: "private" }]]);

    const person = (name: string, kind: "user" | "anonymous" = "user") => tenant(db.connect, "a", (q) => getIdentity(q, "a", kind, name, { name, ...(kind === "user" ? { email: `${name}@example.com` } : {}) }));
    const [ada, sam, lin] = [await person("ada"), await person("sam"), await person("lin")];
    // Ada exported a report long before there was a checklist.
    await did(ada, "exported report", new Date(Date.now() - 20 * 86_400_000).toISOString());

    // Made; its events must be tracked and its articles published.
    const made = (await agent("outbound-message", { action: "create", type: "checklist", title: "Start" })).body;
    const ID = made.message.id as string;
    const def: OutboundDefinition = {
      ...made.draft,
      subscriptionTypeId: TIPS,
      content: {
        ...made.draft.content,
        title: "Get started",
        dismissible: false,
        tasks: [task("export", { event: "exported report" }), task("read", { action: { kind: "article", label: "Read", articleId: "guide" } }), task("team", { event: "invited teammate", action: { kind: "link", label: "Invite", url: "/team" } })],
      },
    };
    const saved = async (d: OutboundDefinition, id = ID) => (await agent("outbound-message", { action: "save", id, definition: d })).body.problems as string[];
    assert.deepEqual(await saved(def), ["Task 3: the event “invited teammate” isn't tracked, so it would never be done."]);
    await sql("a", "INSERT INTO event_definitions(workspace_id,name) VALUES('a','invited teammate')");
    const bad = structuredClone(def);
    bad.content.tasks![1].action = { kind: "article", label: "Read", articleId: "nope" };
    assert.deepEqual(await saved(bad), ["Task 2: its article isn't published in a help center."]);
    const publish = async (d: OutboundDefinition, id = ID) => {
      assert.deepEqual(await saved(d, id), []);
      assert.equal((await agent("outbound-message", { action: "publish", id })).status, 200);
    };
    await publish(def);

    // Ada's: what she'd already done is ticked. Asking again changes nothing: one entry.
    const [hers] = await lists(ada);
    assert.deepEqual([hers.title, ticks(hers), hers.done, hers.finished, hers.canHide], ["Get started", ["export"], 1, false, false]);
    assert.deepEqual(hers.tasks[1].action, { kind: "article", label: "Read", articleId: "guide" });
    assert.equal((await lists(ada))[0].entryId, hers.entryId);
    // Sam's starts empty; an event ticks one at once, before his messenger asks again.
    const [his] = await lists(sam);
    assert.deepEqual(ticks(his), []);
    await did(sam, "invited teammate");
    assert.deepEqual(await sql("a", "SELECT task_id,how FROM outbound_checklist_tasks WHERE contact_id=$1", [sam.contactId]), [{ task_id: "team", how: "event" }]);
    // An event of someone who doesn't have it isn't recorded as progress, until they do.
    await did(lin, "invited teammate");
    assert.deepEqual(await sql("a", "SELECT 1 FROM outbound_checklist_tasks WHERE contact_id=$1", [lin.contactId]), []);
    assert.deepEqual(ticks((await lists(lin))[0]), ["team"]);

    // Marked by hand only where there's no event; hidden only when that's allowed, or it's done.
    await act(ada, hers.entryId, "opened");
    await assert.rejects(act(ada, hers.entryId, "done", "team"), /ticked off once you've done it/);
    await assert.rejects(act(ada, hers.entryId, "done", "gone"), /isn't on the checklist/);
    await assert.rejects(act(ada, hers.entryId, "hide"), /can't be hidden until it's done/);
    await assert.rejects(act(ada, hers.entryId, "undo"), /Say opened, done or hide/);
    await assert.rejects(act(sam, hers.entryId, "done", "read"), /isn't available any more/);
    await act(ada, hers.entryId, "done", "read");
    await act(ada, hers.entryId, "done", "read");
    const stats = async (id = ID) => (await agent(`outbound-message?id=${id}`)).body.stats.checklist;
    assert.deepEqual(await stats(), {
      people: 3,
      opened: 1,
      started: 3,
      finished: 0,
      hidden: 0,
      tasks: [
        { id: "export", title: "Do export", done: 1, stopped: 2 },
        { id: "read", title: "Do read", done: 1, stopped: 0 },
        { id: "team", title: "Do team", done: 2, stopped: 1 },
      ],
    });
    // Her last task: finished, and it can be hidden.
    await did(ada, "invited teammate");
    const [finished] = await lists(ada);
    assert.deepEqual([finished.done, finished.finished, finished.canHide], [3, true, true]);
    assert.equal((await stats()).finished, 1);
    const row = (await agent(`outbound-message?id=${ID}`)).body.entries.find((e: any) => e.contactId === ada.contactId);
    assert.deepEqual([row.tasksDone, !!row.finishedAt, !!row.seenAt], [3, true, true]);

    // A new version reaches everyone: tasks done stay done, by their id; someone who finished stays finished.
    const longer = structuredClone(def);
    longer.content.dismissible = true;
    longer.content.tasks = [longer.content.tasks![2], longer.content.tasks![0], task("extra")];
    await publish(longer);
    const [again] = await lists(ada);
    assert.deepEqual([again.tasks.map((t) => t.id), again.done, again.finished], [["team", "export", "extra"], 2, true]);
    assert.deepEqual(ticks((await lists(sam))[0]), ["team"]);
    // Done, it leaves Home a week later.
    assert.equal((await lists(ada, new Date(Date.now() + 6 * 86_400_000))).length, 1);
    assert.deepEqual(await lists(ada, new Date(Date.now() + 8 * 86_400_000)), []);

    // Out of the audience, whoever has it keeps it; nobody new gets it.
    const [mel] = [await person("mel")];
    await publish({ ...longer, audience: { ...longer.audience, rules: { match: "all", rules: [{ field: "email", op: "is", value: "nobody@example.com" }] } as never } });
    assert.equal((await lists(sam)).length, 1);
    assert.deepEqual(await lists(mel), []);
    await publish(longer);

    // Opting out takes it away, and opting back in returns it. It uses none of a cap.
    await tenant(db.connect, "a", (q) => setSubscription(q, "a", sam.contactId, TIPS, "opted_out", "preference_page", null));
    assert.deepEqual(await lists(sam), []);
    await tenant(db.connect, "a", (q) => setSubscription(q, "a", sam.contactId, TIPS, "opted_in", "preference_page", null));
    assert.equal((await lists(sam))[0].entryId, his.entryId);
    await agent("outbound-settings", { capCount: 1, capDays: 7, quietStart: "00:00", quietEnd: "00:00", timezone: "UTC" });
    const chat = (await agent("outbound-message", { action: "create", type: "chat", title: "Hello" })).body;
    await publish({ ...chat.draft, subscriptionTypeId: TIPS, quietHours: false, delivery: { mode: "ongoing" }, content: { ...chat.draft.content, text: "Hello" } }, chat.message.id);
    assert.equal((await tenant(db.connect, "a", (q) => dueInApp(q, "a", { identityId: sam.identityId, brandId: "default" }, { pageUrl: "https://shop.test/", device: "desktop", locale: "en" }))).length, 1);
    assert.equal((await lists(await person("late"))).length, 1, "over no cap either");

    // Hidden: gone for good, though what they do still counts.
    await act(sam, his.entryId, "hide");
    assert.deepEqual(await lists(sam), []);
    assert.equal((await stats()).hidden, 1);

    // Over the messenger's routes: a visitor gets one for everyone, without the signed-in article.
    const everyone = (await agent("outbound-message", { action: "create", type: "checklist", title: "Look around" })).body;
    await publish(
      { ...longer, audience: { ...longer.audience, segmentId: null }, content: { ...longer.content, title: "Look around", tasks: [task("see", { action: { kind: "article", label: "Read", articleId: "private" } }), task("read", { action: { kind: "article", label: "Read", articleId: "guide" } })] } },
      everyone.message.id,
    );
    const someone = await visitor("a");
    const theirs = (await someone("checklists", {})).body.checklists;
    assert.deepEqual(theirs.map((c: any) => [c.title, c.tasks.map((t: any) => t.action?.articleId ?? null)]), [["Look around", [null, "guide"]]]);
    const after = (await someone("checklists", { entryId: theirs[0].entryId, action: "done", taskId: "see" })).body.checklists;
    assert.deepEqual(ticks(after[0]), ["see"]);
    assert.equal((await someone("checklists", { entryId: hers.entryId, action: "opened" })).status, 404);
    // Another workspace has none of it, whatever its own flag.
    const other = await visitor("b");
    assert.deepEqual((await other("checklists", {})).body.checklists, []);
    await sql("b", "UPDATE workspace_features SET enabled=true WHERE name='outbound_checklist_v1'");
    assert.deepEqual((await other("checklists", {})).body.checklists, []);
    assert.equal((await other("checklists", { entryId: theirs[0].entryId, action: "done", taskId: "read" })).status, 404);
    assert.equal((await agent(`outbound-message?id=${ID}`, undefined, "owner-b", "b")).status, 404);

    // A visitor who signs in is one person, with what they did in both.
    const mia = await person("mia-device", "anonymous");
    const [before] = await lists(mia);
    await act(mia, before.entryId, "done", "see");
    const signedIn = await person("mia");
    await tenant(db.connect, "a", (q) => mergeVisitorIdentity(q, "a", mia.identityId, signedIn.contactId));
    const mias = (await lists(signedIn)).find((c) => c.title === "Look around")!;
    assert.deepEqual([mias.entryId, ticks(mias)], [before.entryId, ["see"]]);
    await act(signedIn, mias.entryId, "done", "read");
    assert.deepEqual([(await stats(everyone.message.id)).people, (await stats(everyone.message.id)).finished], [2, 1]);
    const exported = await tenant(db.connect, "a", async (q) => (await exportDocument(q, "a", (await findSubject(q, "a", { contactId: signedIn.contactId }))!)).document.checklists);
    assert.deepEqual(exported.map((x) => [x.title, x.task, x.markedByThem]), [["Look around", "Do see", true], ["Look around", "Do read", true]]);

    // Three on Home at most; hiding one makes room for the next.
    for (let i = 0; i < 3; i++) {
      const more = (await agent("outbound-message", { action: "create", type: "checklist", title: "More " + i })).body;
      await publish({ ...longer, content: { ...longer.content, title: "More " + i, tasks: [task("x")] } }, more.message.id);
    }
    const full = await lists(mel);
    assert.equal(full.length, 3);
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM outbound_entries e JOIN outbound_messages m ON m.workspace_id=e.workspace_id AND m.id=e.message_id WHERE m.type='checklist' AND e.contact_id=$1", [mel.contactId]))[0].n, 3, "nobody has one they weren't shown");
    await act(mel, full[0].entryId, "hide");
    assert.equal((await lists(mel)).length, 3);

    // Paused, it's gone at once, and nothing more can be done with it; live again, it's back.
    await agent("outbound-message", { action: "pause", id: everyone.message.id });
    assert.equal((await someone("checklists", {})).body.checklists.length, 0);
    assert.equal((await someone("checklists", { entryId: theirs[0].entryId, action: "done", taskId: "read" })).status, 404);
    await agent("outbound-message", { action: "resume", id: everyone.message.id });
    assert.deepEqual(ticks((await someone("checklists", {})).body.checklists[0]), ["see"]);

    // The control group never sees it, has no progress, and its goal is counted.
    for (const m of (await agent("outbound")).body.messages) if (m.type === "checklist" && m.state === "live") await agent("outbound-message", { action: "pause", id: m.id });
    const tested = (await agent("outbound-message", { action: "create", type: "checklist", title: "Tested" })).body;
    await publish({ ...def, goal: { event: "exported report", days: 14 }, holdoutPercent: 50 }, tested.message.id);
    let control = 0;
    const group = [ada, sam, lin, mel, signedIn];
    for (const p of group) {
      const held = (await bucket(p.contactId, tested.message.id)) < 50;
      if (held) control++;
      for (let i = 0; i < 2; i++) assert.equal((await lists(p)).length, held ? 0 : 1);
      await did(p, "exported report");
      const n = (await sql("a", "SELECT count(*)::int AS n FROM outbound_checklist_tasks WHERE message_id=$1 AND contact_id=$2 AND task_id='export'", [tested.message.id, p.contactId]))[0].n;
      assert.equal(n, held ? 0 : 1);
    }
    const numbers = (await agent(`outbound-message?id=${tested.message.id}`)).body.stats;
    assert.deepEqual([numbers.sent, numbers.heldOut, numbers.goal.control], [group.length - control, control, { n: control, converted: control }]);

    // Erasure: Ada's entries and progress go with her.
    await tenant(db.connect, "a", async (x) => erase(x, "a", (await findSubject(x, "a", { contactId: ada.contactId }))!));
    for (const t of ["outbound_entries", "outbound_checklist_tasks"]) assert.equal((await sql("a", `SELECT count(*)::int AS n FROM ${t} WHERE contact_id=$1`, [ada.contactId]))[0].n, 0, t);

    // The rollback: live checklists are paused; entries and progress stay.
    const kept = async () => sql("a", "SELECT (SELECT count(*)::int FROM outbound_entries WHERE status='sent') AS entries,(SELECT count(*)::int FROM outbound_checklist_tasks) AS tasks");
    const count = await kept();
    for (const statement of readFileSync("db/rollback/0139_outbound_checklists.sql", "utf8").split(";").map((x) => x.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await sql("a", statement);
    assert.deepEqual(await sql("a", "SELECT DISTINCT type,state FROM outbound_messages ORDER BY 1"), [{ type: "chat", state: "live" }, { type: "checklist", state: "paused" }]);
    assert.deepEqual(await kept(), count);
  } finally {
    await db.close();
  }
});

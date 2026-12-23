import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { getIdentity, seedFoundation } from "../server/people";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { outboundAction } from "../server/outbound";
import { duePost, postReply, postsFor } from "../server/outbound-posts";
import { blankDefinition, outboundProblems, type OutboundDefinition } from "../lib/outbound";
import { csvCell, CsvError, headerKey, parseCsv } from "../lib/csv";
import type { RichDoc } from "../lib/rich-doc";

/**
 * Outbound posts and lists (phase 13, O4b; docs/OUTBOUND_STEP5.md): the CSV reader and a post's
 * checks; then through the API: off by default, a list uploaded (matched by verified email, then
 * any email, then user id; nobody created; the unmatched rows given back), the audience as list
 * AND segment AND rules (merges followed), a post admitted once and shown until dismissed, a
 * reply that makes its conversation (the post first), the numbers, replacing a list, another
 * workspace refused, and the rollback.
 */
const doc = (...paragraphs: unknown[][]): RichDoc => ({ type: "doc", content: paragraphs.map((content) => ({ type: "paragraph", content })) }) as RichDoc;
const text = (t: string, href?: string) => ({ type: "text", text: t, ...(href ? { marks: [{ type: "link", attrs: { href } }] } : {}) });
const variable = (name: string, fallback = "") => ({ type: "variable", attrs: { name, fallback } });

test("the CSV reader, and a post's checks", () => {
  assert.deepEqual(parseCsv('\uFEFFemail,name\r\n"a@x.test","Smith, Ann"\n\nb@x.test,"say ""hi"""\n'), [
    ["email", "name"],
    ["a@x.test", "Smith, Ann"],
    ["b@x.test", 'say "hi"'],
  ]);
  assert.deepEqual(parseCsv("email;name\ra@x.test;Ann"), [["email", "name"], ["a@x.test", "Ann"]], "semicolons, as some spreadsheets save, and CR line ends");
  assert.deepEqual(parseCsv("user_id\tplan\nu1\tpro"), [["user_id", "plan"], ["u1", "pro"]], "tabs");
  assert.deepEqual(parseCsv('email,note\na@x.test,"two\nlines"\nb@x.test,'), [["email", "note"], ["a@x.test", "two\nlines"], ["b@x.test", ""]]);
  assert.throws(() => parseCsv('email\n"a@x.test\nb@x.test'), (e: Error) => e instanceof CsvError && /line 2/.test(e.message));
  assert.equal(headerKey(" User ID "), "user_id");
  assert.equal(headerKey("E-mail"), "e_mail");
  assert.deepEqual(["a,b", 'say "hi"', "plain"].map(csvCell), ['"a,b"', '"say ""hi"""', "plain"]);

  const base = blankDefinition("post", "owner");
  assert.deepEqual(outboundProblems(base), ["Write the post's title (120 characters at most).", "Write the post.", "Choose its subscription type: every message has one."]);
  const ok: OutboundDefinition = { ...base, subscriptionTypeId: "tips", content: { ...base.content, title: "Shared reports", doc: doc([text("Hi "), variable("contact.first_name", "there")]) } };
  assert.deepEqual(outboundProblems(ok), []);
  const content = (c: Partial<OutboundDefinition["content"]>) => outboundProblems({ ...ok, content: { ...ok.content, ...c } });
  assert.deepEqual(content({ title: "x".repeat(121) }), ["Write the post's title (120 characters at most)."]);
  assert.deepEqual(content({ doc: doc([text("Hi "), variable("contact.name")]) }), ["Give “Name” a fallback, for people it isn't known for."]);
  const image = { type: "image", attrs: { attachmentId: "00000000-0000-4000-8000-000000000000" } } as RichDoc["content"][number];
  assert.deepEqual(content({ doc: { type: "doc", content: [...doc([text("See:")]).content, image] } }), ["Posts can't hold images yet: link to them instead."]);
  assert.deepEqual(content({ senderId: "" }), ["Choose who it's from."]);
  // Page rules apply to posts as to chats and banners; a list must be one uploaded.
  assert.deepEqual(outboundProblems({ ...ok, audience: { ...ok.audience, sendTime: [{ field: "device", op: "is", value: "mobile" }] } }), []);
  assert.deepEqual(outboundProblems({ ...ok, audience: { ...ok.audience, listId: "not-a-list" } }), ["Upload the list again."]);
});

test("posts and lists: off by default, a list matched to people, the audience, a post shown until dismissed, a reply that becomes a conversation, the numbers, per workspace, the rollback", async () => {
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
  const due = (identityId: string, w = "a") => tenant(db.connect, w, (q) => duePost(q, w, session(identityId), page));
  const shown = (identityId: string, w = "a") => tenant(db.connect, w, (q) => postsFor(q, w, session(identityId)));
  const reply = (identityId: string, entryId: string, t: string, w = "a") =>
    tenant(db.connect, w, (q) => postReply(q, w, { type: "contact", identityId, brandId: "default", verified: true }, crypto.randomUUID(), entryId, t));
  try {
    for (const w of ["a", "b"]) {
      await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: [], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('settings_v1','segments_v1','outbound_v1')");
    }
    await sql("a", "UPDATE teammates SET name='Owner Ann' WHERE id='owner'");
    await agent("subscription-settings", { action: "create", name: "Tips", consent: "opt_out", channel: "in_app" });
    const TIPS = ((await agent("subscription-settings")).body.types as { id: string; name: string }[]).find((t) => t.name === "Tips")!.id;

    // Off by default: no posts made; the messenger is given none.
    assert.equal((await sql("a", "SELECT enabled FROM workspace_features WHERE name='outbound_post_v1'"))[0].enabled, false);
    assert.equal((await agent("outbound-message", { action: "create", type: "post", title: "News" })).body.error.message, "Posts are not enabled for this workspace.");
    assert.equal((await agent("outbound")).body.choices.posts, false);
    await sql("a", "UPDATE workspace_features SET enabled=true WHERE name='outbound_post_v1'");
    assert.equal((await agent("outbound")).body.choices.posts, true);

    // People: Ada (a user), a lead and a user sharing an address (the user's is verified), Lin
    // (a user id, no address), and Grace (not on the list).
    const [ada, lead, dup, lin, grace, sam] = await tenant(db.connect, "a", async (q) => [
      await getIdentity(q, "a", "user", "ada", { name: "Ada Lovelace", email: "ada@x.test" }),
      await getIdentity(q, "a", "anonymous", "device-dup", { name: "Lead", email: "dup@x.test" }),
      await getIdentity(q, "a", "user", "dup", { name: "Dee", email: "dup@x.test" }),
      await getIdentity(q, "a", "user", "lin", { name: "Lin" }),
      await getIdentity(q, "a", "user", "grace", { name: "Grace Hopper", email: "grace@x.test" }),
      await getIdentity(q, "a", "user", "sam", { name: "Sam" }),
    ]);
    await sql("a", "UPDATE contact_emails SET verified=(contact_id=$1) WHERE email='dup@x.test'", [dup.contactId]);
    const people = (await sql<{ n: number }>("a", "SELECT count(*)::int AS n FROM contacts"))[0].n;

    const made = (await agent("outbound-message", { action: "create", type: "post", title: "Beta news" })).body;
    const ID = made.message.id as string;
    assert.deepEqual(made.draft.content, { text: "", senderId: "owner", title: "", doc: null });
    assert.equal(made.list, null);

    // A list: its header names the columns (any case); rows matched, nobody created, the rest given back.
    const csv = "Email,User ID,Plan\nADA@x.test,,pro\ndup@x.test,,free\n,lin,pro\nnobody@x.test,,free\n";
    const up = await agent("outbound-list", { id: ID, fileName: "beta.csv", csv });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    assert.deepEqual({ ...up.body.upload, listId: "" }, { listId: "", rows: 4, matched: 3, header: ["Email", "User ID", "Plan"], unmatched: [["nobody@x.test", "", "free"]] });
    assert.equal(up.body.draft.audience.listId, up.body.upload.listId);
    assert.deepEqual({ ...up.body.list, uploadedAt: "" }, { id: up.body.upload.listId, fileName: "beta.csv", rows: 4, matched: 3, people: 3, uploadedAt: "" });
    const LIST = up.body.upload.listId as string;
    const members = (await sql<{ contact_id: string }>("a", "SELECT contact_id FROM outbound_list_members WHERE list_id=$1 ORDER BY contact_id", [LIST])).map((r) => r.contact_id);
    assert.deepEqual(members, [ada.contactId, dup.contactId, lin.contactId].sort(), "the verified address first; the lead isn't");
    assert.notEqual(members.includes(lead.contactId), true);
    assert.equal((await sql<{ n: number }>("a", "SELECT count(*)::int AS n FROM contacts"))[0].n, people, "nobody created");
    assert.equal(JSON.stringify(await sql("a", "SELECT * FROM outbound_lists")).includes("nobody@x.test"), false, "unmatched rows aren't kept");

    // What isn't a list, in words.
    const bad = async (c: string) => (await agent("outbound-list", { id: ID, fileName: "x.csv", csv: c })).body.error.message;
    assert.equal(await bad("name,plan\nAda,pro"), "The first row names its columns: include one called email or user_id.");
    assert.equal(await bad("email\n"), "The file has a header row but no people.");
    assert.equal(await bad(""), "Choose a CSV file with a header row.");
    assert.equal(await bad('email\n"ada@x.test'), "A quoted field from line 2 never ends: check its quotes.");
    assert.equal(await bad("email\n" + "a@x.test\n".repeat(20_001)), "Upload 20,000 rows at most.");
    assert.equal((await agent("outbound-list", { id: "missing", csv })).body.error.message, "That message doesn't exist.");
    assert.equal((await agent("outbound-list", { id: ID, csv }, "grace-a")).status, 403, "managers only");
    // Larger than other routes allow: a list of 150 KB is fine.
    assert.equal((await agent("outbound-list", { id: ID, csv: "email\n" + "someone@x.test\n".repeat(10_000) })).status, 200);
    await agent("outbound-message", { action: "save", id: ID, definition: { ...made.draft, audience: { ...made.draft.audience, listId: LIST } } });

    // The audience: the list AND the segment AND the rules.
    const def: OutboundDefinition = {
      ...made.draft,
      content: { text: "", senderId: "owner", title: "Shared reports are here", doc: doc([text("Hi "), variable("contact.first_name", "there"), text(", from "), variable("teammate.name")], [text("See how", "https://acme.example/reports")]) },
      subscriptionTypeId: TIPS,
      audience: { segmentId: "all-users", rules: { match: "all", rules: [] }, sendTime: [], listId: LIST },
      delivery: { mode: "ongoing" },
      quietHours: false,
    };
    const size = async (d: OutboundDefinition) => (await agent("outbound-message", { action: "audience", definition: d })).body.count;
    assert.equal(await size(def), 3);
    assert.equal(await size({ ...def, audience: { ...def.audience, rules: { match: "all", rules: [{ field: "name", op: "is", value: "Lin" }] } } }), 1, "and its rules");
    assert.equal(await size({ ...def, audience: { ...def.audience, listId: null } }), 5, "without the list: every user");
    await agent("outbound-message", { action: "save", id: ID, definition: def });
    const published = await agent("outbound-message", { action: "publish", id: ID });
    assert.equal(published.status, 200, JSON.stringify(published.body));

    // Ada visits: the post, once; seen as it opens; personalised on Home until dismissed.
    const [entry] = await due(ada.identityId);
    assert.ok(entry?.entryId);
    assert.deepEqual(await due(ada.identityId), [], "counted once");
    assert.deepEqual(await due(grace.identityId), [], "Grace isn't on the list");
    const [card] = await shown(ada.identityId);
    assert.deepEqual({ ...card, doc: null }, { entryId: entry.entryId, title: "Shared reports are here", sender: "Owner Ann", doc: null, text: "Hi Ada, from Owner Ann\n\nSee how (https://acme.example/reports)", conversationId: null });
    assert.equal((await sql("a", "SELECT seen_at FROM outbound_entries WHERE id=$1", [entry.entryId]))[0].seen_at !== null, true);
    assert.deepEqual(await shown(grace.identityId), []);
    await tenant(db.connect, "a", (q) => outboundAction(q, "a", ada.identityId, entry.entryId, "clicked"));

    // A merge: Lin is merged into Sam (who isn't on the list): Sam is in it now; Lin, as Sam, too.
    await sql("a", "UPDATE contacts SET merged_into_contact_id=$1 WHERE id=$2", [sam.contactId, lin.contactId]);
    assert.equal(await size(def), 3, "Ada, Dee and Sam");
    assert.equal((await due(sam.identityId)).length, 1);
    // O5: an entry in version B of a test is shown B's post, then the message's again. (Versions
    // are append-only: one with the test is added, not made live, and Sam's entry moved to it.)
    const samEntry = (await sql<{ id: string; version: number }>("a", "SELECT id,version FROM outbound_entries WHERE message_id=$1 AND contact_id=$2", [ID, sam.contactId]))[0];
    await sql(
      "a",
      "INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) SELECT workspace_id,message_id,version+100,jsonb_set(definition,'{test}',$3::jsonb),'owner' FROM outbound_versions WHERE message_id=$1 AND version=$2",
      [ID, samEntry.version, JSON.stringify({ content: { ...def.content, title: "Share any report", doc: doc([text("Version B.")]) }, expectedPercent: 10, minPoints: 5 })],
    );
    await sql("a", "UPDATE outbound_entries SET version=version+100,variant='b' WHERE id=$1", [samEntry.id]);
    const [bCard] = await shown(sam.identityId);
    assert.deepEqual([bCard.title, bCard.text], ["Share any report", "Version B."]);
    assert.equal((await shown(ada.identityId))[0].title, "Shared reports are here", "Ada's, the message's own");
    await sql("a", "UPDATE outbound_entries SET version=$2,variant='message' WHERE id=$1", [samEntry.id, samEntry.version]);

    // A reply: the conversation starts with the post, from its sender; then the reply, for the team.
    await assert.rejects(reply(grace.identityId, entry.entryId, "Hi"), /isn't yours/);
    await assert.rejects(reply(ada.identityId, entry.entryId, " "), /Write your reply/);
    const r1 = await reply(ada.identityId, entry.entryId, "Love it!");
    const parts = await sql<{ kind: string; body: string; author_type: string; data: any }>("a", "SELECT kind,body,author_type,data FROM conversation_parts WHERE conversation_id=$1 AND kind<>'state_change' ORDER BY created_at,id", [r1.conversationId]);
    assert.deepEqual(parts.map((p) => [p.kind, p.author_type, p.body]), [
      ["teammate_reply", "teammate", "Hi Ada, from Owner Ann\n\nSee how (https://acme.example/reports)"],
      ["customer_message", "contact", "Love it!"],
    ]);
    assert.deepEqual(parts[0].data.post, { title: "Shared reports are here" });
    assert.equal(parts[0].data.outbound.entryId, entry.entryId);
    const c = (await sql("a", "SELECT status,outbound_message_id,title FROM conversations WHERE id=$1", [r1.conversationId]))[0];
    assert.deepEqual(c, { status: "open", outbound_message_id: ID, title: "Shared reports are here" });
    const r2 = await reply(ada.identityId, entry.entryId, "One more thing");
    assert.equal(r2.conversationId, r1.conversationId, "the same conversation");
    assert.equal((await shown(ada.identityId))[0].conversationId, r1.conversationId, "Home's card goes to it");

    // Dismissed: gone from Home for good, counted once.
    await tenant(db.connect, "a", (q) => outboundAction(q, "a", ada.identityId, entry.entryId, "dismissed"));
    assert.deepEqual(await shown(ada.identityId), []);
    const detail = (await agent(`outbound-message?id=${ID}`)).body;
    assert.deepEqual([detail.stats.sent, detail.stats.seen, detail.stats.clicked, detail.stats.replied, detail.stats.dismissed], [2, 2, 1, 1, 1]);

    // Replacing the list makes a new one: the live version keeps its own until published again.
    const again = (await agent("outbound-list", { id: ID, fileName: "two.csv", csv: "email\ngrace@x.test\n" })).body;
    assert.notEqual(again.upload.listId, LIST);
    assert.deepEqual(await due(grace.identityId), [], "not until it's published");
    await agent("outbound-message", { action: "save", id: ID, definition: { ...def, audience: { ...def.audience, listId: again.upload.listId } } });
    await agent("outbound-message", { action: "publish", id: ID });
    assert.equal((await due(grace.identityId)).length, 1);

    // Another message's list can't be borrowed.
    const other = (await agent("outbound-message", { action: "create", type: "post", title: "Other" })).body;
    await agent("outbound-message", { action: "save", id: other.message.id, definition: { ...def, audience: { ...def.audience, listId: LIST } } });
    assert.equal((await agent("outbound-message", { action: "publish", id: other.message.id })).body.error.message, "Its list isn't available: upload it again.");

    // Another workspace: a's messages, lists and posts aren't its.
    assert.equal((await agent("outbound-list", { id: ID, csv }, "owner-b", "b")).body.error.message, "That message doesn't exist.");
    const vb = await tenant(db.connect, "b", (q) => getIdentity(q, "b", "user", "ada", { name: "Ada", email: "ada@x.test" }));
    await assert.rejects(reply(vb.identityId, entry.entryId, "Hi", "b"), /isn't yours/);
    assert.deepEqual(await shown(vb.identityId, "b"), []);

    // The rollback: live posts paused, their waiting entries suppressed; lists stay.
    await sql("a", "INSERT INTO outbound_entries(workspace_id,id,message_id,version,contact_id,entry_key,variant,status,reason,occurrence) VALUES('a','waiting',$1,(SELECT live_version FROM outbound_messages WHERE id=$1),$2,'c:waiting','message','pending','','')", [ID, grace.contactId]);
    const rollback = readFileSync("db/rollback/0132_outbound_posts.sql", "utf8");
    for (const statement of rollback.split(";").map((x) => x.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await sql("a", statement);
    assert.equal((await sql("a", "SELECT state FROM outbound_messages WHERE id=$1", [ID]))[0].state, "paused");
    assert.deepEqual((await sql("a", "SELECT status,reason FROM outbound_entries WHERE id='waiting'"))[0], { status: "suppressed", reason: "Posts and lists were rolled back." });
    assert.equal((await sql<{ n: number }>("a", "SELECT count(*)::int AS n FROM outbound_lists"))[0].n > 0, true);
  } finally {
    await db.close();
  }
});

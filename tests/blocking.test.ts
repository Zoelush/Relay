import test from "node:test";
import assert from "node:assert/strict";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { getIdentity, seedFoundation } from "../server/people";
import { command, conversation } from "../server/conversations";
import { changeBlock } from "../server/blocking";
import { conversationContext } from "../server/context";
import { queueAiReply } from "../server/ai-agent";
import { receiveInbound, registerChannel, type ChannelAdapter, type Inbound } from "../server/channels";
import { handleRest } from "../server/rest";
import { changeDeveloperTokens } from "../server/developer";

/**
 * Blocked contacts (docs/PEOPLE_STEP7.md, phase 01 P4a): who works on conversations blocks and
 * unblocks, audited; blocking closes the person's open conversations; a blocked person is refused
 * in the messenger (start and reply) in words; on another channel what they send is kept, filed
 * away — a closed conversation that nothing opens, with no unread, Zoe or webhook — and a reply on
 * an existing thread doesn't reopen it; unblocking loses nothing; per workspace.
 */
const mail: ChannelAdapter = {
  id: "blockmail",
  capabilities: { richText: false, attachments: false, buttons: false, maxLength: 1000, windowHours: null, ai: true, receipts: "none", address: "email" },
  address: (raw) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw.trim()) ? raw.trim().toLowerCase() : null),
  async send() {
    return { status: "sent", providerId: "x" };
  },
};
const message = (m: Partial<Inbound> & { externalId: string; text: string }): Inbound => ({ address: "ada@example.com", verified: true, threadKeys: [], brandId: "default", ...m });

test("blocked contacts: refused in the messenger, filed away elsewhere, audited and reversible; per workspace", async () => {
  const off = registerChannel(mail);
  const db = await testDatabase();
  const q = <T = any>(w: string, sql: string, values: unknown[] = []) => tenant(db.connect, w, async (x) => (await x.query<T>(sql, values)).rows);
  const as = <T>(w: string, f: (x: Parameters<Parameters<typeof tenant>[2]>[0]) => Promise<T>) => tenant(db.connect, w, f);
  try {
    for (const w of ["a", "b"]) {
      await as(w, (x) => seedFoundation(x, w, "owner-" + w, { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await q(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('channels_v1','developer_api_v1')");
    }
    await q("a", "INSERT INTO webhook_subscriptions(workspace_id,id,url,topics,version,secret_sealed,created_by) VALUES('a','hook','https://hooks.test/x',$1,'2026-10-20','x','owner-a')", [["conversation.created", "conversation.customer_replied"]]);
    // A role that reads conversations but doesn't work on them.
    await q("a", "INSERT INTO roles(workspace_id,id,name) VALUES('a','reader','Reader')");
    await q("a", "INSERT INTO role_capabilities(workspace_id,role_id,capability) VALUES('a','reader','conversations.read')");
    await q("a", "INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES('a','t-reader','p-reader','Reader','reader')");

    const ada = await as("a", (x) => getIdentity(x, "a", "user", "ada", { name: "Ada", email: "ada@example.com" }));
    const messenger = { type: "contact" as const, identityId: ada.identityId, brandId: "default", verified: true };
    const say = (p: Record<string, unknown>) => as("a", (x) => command(x, "a", messenger, crypto.randomUUID(), p as never));
    const open = ((await say({ action: "start", text: "First question" })) as { conversationId: string }).conversationId;
    const other = ((await say({ action: "start", text: "Second question" })) as { conversationId: string }).conversationId;

    /* ---- Blocking: who may, the audit, and their open conversations closed -------------------- */
    await assert.rejects(as("a", (x) => changeBlock(x, "a", "p-reader", crypto.randomUUID(), { contactId: ada.contactId, blocked: true })), (e: any) => e.status === 403);
    const blocked = await as("a", (x) => changeBlock(x, "a", "owner-a", crypto.randomUUID(), { contactId: ada.contactId, blocked: true }));
    assert.deepEqual(blocked, { contactId: ada.contactId, blocked: true, closed: 2 });
    for (const id of [open, other]) assert.equal((await as("a", (x) => conversation(x, "a", id))).status, "closed");
    const context = (await as("a", (x) => conversationContext(x, "a", "owner-a", open))).customer as any;
    assert.deepEqual([context.blocked, context.canBlock], [true, true]);
    assert.equal(((await as("a", (x) => conversationContext(x, "a", "p-reader", open))).customer as any).canBlock, false);

    /* ---- The messenger: refused in words, start and reply alike ------------------------------- */
    await assert.rejects(say({ action: "start", text: "Let me in" }), (e: any) => e.code === "CONTACT_BLOCKED" && e.status === 403 && e.message === "You can't send messages here.");
    await assert.rejects(say({ action: "reply", conversationId: open, text: "Hello?" }), (e: any) => e.code === "CONTACT_BLOCKED");
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM conversation_parts WHERE conversation_id=$1 AND kind='customer_message'", [open]))[0].n, 1, "nothing was written");

    /* ---- Another channel: kept, filed away ---------------------------------------------------- */
    const before = (await q("a", "SELECT count(*)::int AS n FROM webhook_events"))[0].n;
    const filed = await as("a", (x) => receiveInbound(x, "a", mail, message({ externalId: "e1", text: "Emailing instead", threadKeys: ["t1"] })));
    const c = await as("a", (x) => conversation(x, "a", filed.conversationId!));
    assert.equal(c.status, "closed", "a new conversation, made closed");
    assert.ok(c.filed_away_at, "and filed away");
    const parts = await q<{ kind: string; body: string; data: any }>("a", "SELECT kind,body,data FROM conversation_parts WHERE conversation_id=$1 ORDER BY seq", [c.id]);
    assert.deepEqual(parts.map((p) => [p.kind, p.body || p.data.event]), [["customer_message", "Emailing instead"], ["system_event", "filed_away"]], "the message is kept, with a note saying why");
    assert.deepEqual(await q("a", "SELECT * FROM conversation_unread WHERE conversation_id=$1", [c.id]), [], "nothing unread for teammates");
    assert.equal(await as("a", (x) => queueAiReply(x, "a", c, filed.partId!)), null, "Zoe never takes it");
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM webhook_events"))[0].n, before, "no webhook announces it");
    // Their next email on the thread is kept too, and doesn't reopen it.
    await as("a", (x) => receiveInbound(x, "a", mail, message({ externalId: "e2", text: "Still here", threadKeys: ["t1"] })));
    assert.equal((await as("a", (x) => conversation(x, "a", c.id))).status, "closed");
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM conversation_parts WHERE conversation_id=$1 AND kind='customer_message'", [c.id]))[0].n, 2);

    /* ---- The API says so -------------------------------------------------------------------- */
    const { token } = (await as("a", (x) => changeDeveloperTokens(x, "a", "owner-a", { action: "create", name: "t", scopes: ["contacts.personal_data"] }))) as { token: string };
    const contact = await handleRest(new Request(`http://api.test/rest/contacts/${ada.contactId}`, { headers: { authorization: "Bearer " + token } }), { connect: db.connect });
    assert.equal(((await contact.json()) as any).blocked, true);

    /* ---- Unblocking: audited, and nothing lost ------------------------------------------------ */
    assert.deepEqual(await as("a", (x) => changeBlock(x, "a", "owner-a", crypto.randomUUID(), { contactId: ada.contactId, blocked: false })), { contactId: ada.contactId, blocked: false, closed: 0 });
    const back = ((await say({ action: "start", text: "Thanks for unblocking" })) as { conversationId: string }).conversationId;
    assert.equal((await as("a", (x) => conversation(x, "a", back))).status, "open", "an ordinary conversation again");
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM conversation_parts WHERE conversation_id=$1 AND kind='customer_message'", [c.id]))[0].n, 2, "what was filed away is still there");
    assert.deepEqual(
      (await q<{ action: string; target_name: string; details: any }>("a", "SELECT action,target_name,details FROM audit_events WHERE action LIKE 'contact.%blocked' ORDER BY action")).map((e) => [e.action, e.target_name, e.details]),
      [
        ["contact.blocked", "Ada", { conversationsClosed: 2 }],
        ["contact.unblocked", "Ada", {}],
      ],
    );

    /* ---- Per workspace ----------------------------------------------------------------------- */
    await assert.rejects(as("b", (x) => changeBlock(x, "b", "owner-b", crypto.randomUUID(), { contactId: ada.contactId, blocked: true })), (e: any) => e.status === 404);
    assert.equal((await q("a", "SELECT blocked_at FROM contacts WHERE id=$1", [ada.contactId]))[0].blocked_at, null);
  } finally {
    off();
    await db.close();
  }
});

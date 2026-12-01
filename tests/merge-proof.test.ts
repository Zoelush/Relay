import test from "node:test";
import assert from "node:assert/strict";
import { testDatabase } from "./database";
import { tenant, type Sql } from "../server/db";
import { getIdentity, mergeVisitorIdentity, reverseContactMerge, seedFoundation } from "../server/people";
import { command } from "../server/conversations";
import { changeDeveloperTokens } from "../server/developer";
import { handleRest } from "../server/rest";
import { conversationContext } from "../server/context";
import { inSegment } from "../server/segments";
import { setContactAttributes } from "../server/contact-attributes";
import { tagContact } from "../server/people-tags";
import { attachCompany, upsertCompany } from "../server/companies";

/**
 * The brief's merge proof (docs/PEOPLE_STEP7.md, phase 01 P4a): a visitor who becomes a signed-in
 * user keeps everything — every conversation, every event, their custom data, tags, companies and
 * the records that refer to them — and the merge leaves no orphan row anywhere in the schema: every
 * column named `contact_id`, `identity_id` or `conversation_id` points at a row that exists. Its
 * reversal puts everything back, with no orphans either.
 */
async function orphans(db: Sql, w: string) {
  const parents: Record<string, string> = { contact_id: "contacts", identity_id: "identities", conversation_id: "conversations" };
  const columns = (
    await db.query<{ table_name: string; column_name: string }>(
      `SELECT c.table_name,c.column_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_name=c.table_name AND t.table_schema=c.table_schema
       WHERE c.table_schema='public' AND t.table_type='BASE TABLE' AND c.column_name IN ('contact_id','identity_id','conversation_id')
         AND EXISTS (SELECT 1 FROM information_schema.columns x WHERE x.table_schema='public' AND x.table_name=c.table_name AND x.column_name='workspace_id')
       ORDER BY 1,2`,
    )
  ).rows;
  const found: string[] = [];
  for (const { table_name: t, column_name: col } of columns) {
    const n = (
      await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${t} x WHERE x.workspace_id=$1 AND x.${col} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${parents[col]} p WHERE p.workspace_id=x.workspace_id AND p.id=x.${col})`,
        [w],
      )
    ).rows[0].n;
    if (n) found.push(`${t}.${col}: ${n}`);
  }
  // References from custom object records (polymorphic, so no foreign key holds them).
  const links = (
    await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM object_record_links l WHERE l.workspace_id=$1 AND l.target='contact' AND NOT EXISTS (SELECT 1 FROM contacts k WHERE k.workspace_id=l.workspace_id AND k.id=l.target_id)`,
      [w],
    )
  ).rows[0].n;
  if (links) found.push(`object_record_links (contact): ${links}`);
  return { checked: columns.length, found };
}

test("a visitor's merge into a user keeps every conversation, event and fact, and leaves no orphan row; so does its reversal", async () => {
  const db = await testDatabase();
  const q = <T = any>(sql: string, values: unknown[] = []) => tenant(db.connect, "a", async (x) => (await x.query<T>(sql, values)).rows);
  const as = <T>(f: (x: Sql) => Promise<T>) => tenant(db.connect, "a", f);
  try {
    await as((x) => seedFoundation(x, "a", "owner-a", { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    await q("UPDATE workspace_features SET enabled=true WHERE name IN ('developer_api_v1','segments_v1','custom_objects_v1')");
    const { token } = (await as((x) => changeDeveloperTokens(x, "a", "owner-a", { action: "create", name: "t", scopes: ["contacts.personal_data"] }))) as { token: string };
    const rest = async (method: string, path: string, body?: unknown) => {
      const r = await handleRest(
        new Request("http://api.test/rest" + path, { method, headers: { authorization: "Bearer " + token, "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, ...(body ? { body: JSON.stringify(body) } : {}) }),
        { connect: db.connect },
      );
      return { status: r.status, body: (await r.json()) as any };
    };

    // The user, with a conversation and an event of their own.
    const user = await as((x) => getIdentity(x, "a", "user", "ada", { name: "Ada", email: "ada@example.com" }));
    const start = (identityId: string, text: string, verified: boolean) =>
      as(async (x) => ((await command(x, "a", { type: "contact", identityId, brandId: "default", verified }, crypto.randomUUID(), { action: "start", text } as never)) as { conversationId: string }).conversationId);
    const userConversation = await start(user.identityId, "As Ada", true);
    await rest("POST", `/contacts/${user.contactId}/events`, { id: "u1", name: "logged in" });
    // The visitor before signing in: two conversations, three events, data, a tag, a company, an order.
    const visitor = await as((x) => getIdentity(x, "a", "anonymous", "device-ada-0000000000000000000000", {}));
    const visitorConversations = [await start(visitor.identityId, "Browsing pricing", false), await start(visitor.identityId, "A question first", false)];
    for (const [id, name] of [["v1", "viewed pricing"], ["v2", "viewed pricing"], ["v3", "started trial"]]) assert.equal((await rest("POST", `/contacts/${visitor.contactId}/events`, { id, name })).status, 201);
    await as((x) => setContactAttributes(x, "a", visitor.contactId, { source: "ads" }, { define: true }));
    await q("INSERT INTO tags(workspace_id,id,name) VALUES('a','trial','Trial')");
    await as((x) => tagContact(x, "a", visitor.contactId, "trial", "api"));
    await as(async (x) => attachCompany(x, "a", visitor.contactId, (await upsertCompany(x, "a", { company_id: "acme", name: "Acme" })).id, "", "api"));
    await as(async (x) => {
      const { changeObjectTypes, typeByKey, upsertRecord } = await import("../server/custom-objects");
      const t = (await changeObjectTypes(x, "a", "owner-a", crypto.randomUUID(), { action: "create_type", key: "cart", name: "Cart" })).types[0];
      await changeObjectTypes(x, "a", "owner-a", crypto.randomUUID(), { action: "add_reference", typeId: t.id, name: "shopper", target: "contact", cardinality: "one" });
      await upsertRecord(x, "a", await typeByKey(x, "a", "cart", true), { external_id: "CART-1", references: { shopper: visitor.contactId } });
    });
    const before = await as((x) => orphans(x, "a"));
    assert.ok(before.checked > 40, `the check covers the schema (${before.checked} columns)`);
    assert.deepEqual(before.found, []);

    /* ---- The merge (as the messenger does when the visitor signs in) -------------------------- */
    const merge = (await as((x) => mergeVisitorIdentity(x, "a", visitor.identityId, user.contactId)))!;

    // Every conversation is now the user's: the inbox's recent list for Ada has all of them.
    const recent = ((await as((x) => conversationContext(x, "a", "owner-a", userConversation))) as any).recent.map((r: any) => r.id).sort();
    assert.deepEqual(recent, [...visitorConversations].sort(), "the visitor's conversations are Ada's");
    // Every event is the user's (they move with the merge), through the API, People and segments.
    assert.deepEqual((await rest("GET", `/contacts/${user.contactId}/events`)).body.data.map((e: any) => e.name).sort(), ["logged in", "started trial", "viewed pricing", "viewed pricing"]);
    assert.deepEqual(await q("SELECT id FROM contact_events WHERE contact_id=$1", [visitor.contactId]), [], "none left on the merged-away visitor");
    assert.equal(await as((x) => inSegment(x, "a", { match: "all", rules: [{ field: "event", key: "viewed pricing", op: "performed", count: 2 }] }, user.contactId)), true);
    // And their data, tag, company and order.
    const ada = (await rest("GET", `/contacts/${user.contactId}`)).body;
    assert.deepEqual([ada.custom_attributes.source, ada.tags.map((t: any) => t.id)], ["ads", ["trial"]]);
    assert.deepEqual((await rest("GET", `/contacts/${user.contactId}/companies`)).body.data.map((c: any) => c.name), ["Acme"]);
    assert.deepEqual((await rest("GET", `/custom_objects/cart/records?contact_id=${user.contactId}`)).body.data.map((r: any) => r.external_id), ["CART-1"]);
    // The merged-away visitor's id still leads to Ada.
    assert.equal((await rest("GET", `/contacts/${visitor.contactId}`)).body.id, user.contactId);
    assert.deepEqual((await as((x) => orphans(x, "a"))).found, [], "no orphan row after the merge");

    /* ---- Its reversal -------------------------------------------------------------------------- */
    await as((x) => reverseContactMerge(x, "a", merge));
    assert.deepEqual((await rest("GET", `/contacts/${user.contactId}/events`)).body.data.map((e: any) => e.name), ["logged in"], "the visitor's events went back");
    assert.equal((await rest("GET", `/contacts/${visitor.contactId}/events`)).body.data.length, 3);
    assert.deepEqual((await rest("GET", `/contacts/${user.contactId}`)).body.tags, [], "the tag the merge gave is taken back");
    assert.deepEqual((await as((x) => orphans(x, "a"))).found, [], "no orphan row after the reversal");
  } finally {
    await db.close();
  }
});

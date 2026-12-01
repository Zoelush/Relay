import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { testDatabase } from "./database";
import { tenant, type Sql } from "../server/db";
import { seedFoundation } from "../server/people";
import { changeDeveloperTokens } from "../server/developer";
import { handleRest } from "../server/rest";
import { command } from "../server/conversations";
import { conversationContext } from "../server/context";
import { listAttributes, saveAttribute } from "../server/workspace-data";
import { editAttribute } from "../server/attribute-edits";
import { applyMessengerAttributes, readContactAttributes } from "../server/contact-attributes";
import { saveTicketType } from "../server/tickets";
import { changeObjectTypes } from "../server/custom-objects";

/**
 * The teammate attribute type (docs/PEOPLE_STEP9.md, phase 01 P4b2, decision 23): a customer's,
 * company's or conversation's attribute whose value is a current teammate, set by the API and the
 * inbox, never the messenger; refused for anyone who isn't a teammate here; one who leaves stays as
 * the value until it's changed; not a ticket field or a custom object's; the rollback keeps values.
 */
test("teammate attributes: made in Settings, set by the API and the inbox to a current teammate, kept when they leave; per workspace", async () => {
  const db = await testDatabase();
  const q = <T = any>(w: string, sql: string, values: unknown[] = []) => tenant(db.connect, w, async (x) => (await x.query<T>(sql, values)).rows);
  const as = <T>(w: string, f: (x: Sql) => Promise<T>) => tenant(db.connect, w, f);
  try {
    for (const w of ["a", "b"]) {
      await as(w, (x) => seedFoundation(x, w, "owner-" + w, { origins: ["https://shop.test"], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await q(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('developer_api_v1','settings_v1','tickets_v1','custom_objects_v1')");
    }
    await q("a", "INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES('a','t-grace','p-grace','Grace','owner'),('a','t-leaver','p-leaver','Lee','owner')");
    await q("b", "INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES('b','t-bea','p-bea','Bea','owner')");
    const { token } = (await as("a", (x) => changeDeveloperTokens(x, "a", "owner-a", { action: "create", name: "t", scopes: ["contacts.personal_data", "workspace.manage", "conversations.read"] }))) as { token: string };
    const rest = async (method: string, path: string, body?: unknown) => {
      const r = await handleRest(
        new Request("http://api.test/rest" + path, { method, headers: { authorization: "Bearer " + token, "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, ...(body ? { body: JSON.stringify(body) } : {}) }),
        { connect: db.connect },
      );
      return { status: r.status, body: (await r.json()) as any };
    };
    const settings = (p: Record<string, unknown>, w = "a") => as(w, (x) => saveAttribute(x, w, "owner-" + w, p));
    const byName = (rows: { name: string }[], name: string) => rows.find((r) => r.name === name) as any;

    /* ---- Settings: made for customers, companies and conversations; never the messenger's -------- */
    await settings({ owner: "contact", name: "account_owner", valueType: "teammate" });
    await settings({ owner: "company", name: "csm", valueType: "teammate" });
    const reviewer = (await settings({ name: "Reviewer", valueType: "teammate" })) as { id: string };
    let all = await as("a", (x) => listAttributes(x, "a", "owner-a"));
    const owner = byName(all.customer, "account_owner");
    assert.equal(owner.valueType, "teammate");
    assert.deepEqual(owner.protections, { api: true, messenger: false, inbox: true }, "the API and the inbox set it");
    await assert.rejects(settings({ id: owner.id, action: "protect", messenger: true }), /set by the API and the inbox, never the messenger/);
    await assert.rejects(q("a", "UPDATE attribute_definitions SET messenger_writes=true WHERE id=$1", [owner.id]), /attribute_definitions_teammate_check/, "and the database holds it");
    await as("a", (x) => changeObjectTypes(x, "a", "owner-a", crypto.randomUUID(), { action: "create_type", name: "Order", key: "order" }));
    const orderType = (await q<{ id: string }>("a", "SELECT id FROM object_types WHERE key='order'"))[0].id;
    await assert.rejects(
      as("a", (x) => changeObjectTypes(x, "a", "owner-a", crypto.randomUUID(), { action: "add_field", typeId: orderType, name: "packer", valueType: "teammate" })),
      /Choose text/,
      "a custom object's fields don't have the type",
    );
    // The API makes one too.
    const made = await rest("POST", "/data_attributes", { name: "Escalation owner", value_type: "teammate" });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body.value_type, "teammate");

    /* ---- The API: a current teammate's id; anything else refused, naming the attribute ---------- */
    const ada = (await rest("POST", "/contacts", { external_id: "ada", name: "Ada", custom_attributes: { account_owner: "t-grace" } })).body;
    assert.equal(ada.custom_attributes.account_owner, "t-grace");
    const acme = (await rest("POST", "/companies", { company_id: "acme", name: "Acme" })).body;
    assert.equal((await rest("PATCH", `/companies/${acme.id}`, { custom_attributes: { csm: "owner" } })).body.custom_attributes.csm, "owner");
    for (const [value, words] of [
      ["t-nobody", /account_owner is a teammate, and there's no teammate t-nobody here/],
      ["t-bea", /no teammate t-bea here/], // another workspace's teammate
      [7, /account_owner is a teammate: give their id/],
    ] as const) {
      const r = await rest("PATCH", `/contacts/${ada.id}`, { custom_attributes: { account_owner: value } });
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.errors[0].field, "custom_attributes.account_owner");
      assert.match(r.body.errors[0].message, words);
    }
    assert.equal((await rest("GET", `/contacts/${ada.id}`)).body.custom_attributes.account_owner, "t-grace", "a refusal writes nothing");
    assert.equal((await rest("GET", "/data_attributes?model=contact")).body.data.find((a: any) => a.name === "account_owner").value_type, "teammate");

    /* ---- The messenger never sets one -------------------------------------------------------------- */
    assert.deepEqual(await as("a", (x) => applyMessengerAttributes(x, "a", ada.id, { account_owner: "owner" })), []);
    assert.equal((await as("a", (x) => readContactAttributes(x, "a", [ada.id])))[ada.id].account_owner, "t-grace");

    /* ---- The inbox: the panel offers the teammates; edits are checked the same way ---------------- */
    const identity = (await q<{ id: string }>("a", "SELECT m.identity_id AS id FROM identity_contact_mappings m WHERE m.contact_id=$1 LIMIT 1", [ada.id]))[0]?.id;
    assert.ok(identity, "Ada has an identity");
    const started = ((await as("a", (x) => command(x, "a", { type: "contact", identityId: identity, brandId: "default", verified: true }, crypto.randomUUID(), { action: "start", text: "Hi" } as never))) as { conversationId: string }).conversationId;
    const context = async () => (await as("a", (x) => conversationContext(x, "a", "owner-a", started))) as any;
    let ctx = await context();
    const field = ctx.customer.attributeFields.find((f: any) => f.name === "account_owner");
    assert.equal(field.value, "t-grace");
    assert.deepEqual(
      field.teammates.map((t: any) => t.name),
      ["Grace", "Lee", "Support teammate"],
      "the teammates it may be set to, by name",
    );
    assert.equal(ctx.attributes.find((a: any) => a.id === reviewer.id).teammates.length, 3, "a conversation's teammate attribute too");
    assert.equal(ctx.attributes.find((a: any) => a.valueType === "string")?.teammates, undefined, "other types carry no list");
    const edit = (p: Record<string, unknown>) => as("a", (x) => editAttribute(x, "a", "owner-a", crypto.randomUUID(), p));
    await edit({ contactId: ada.id, name: "account_owner", value: "t-leaver" });
    await assert.rejects(edit({ contactId: ada.id, name: "account_owner", value: "t-bea" }), /no teammate t-bea here/);
    await edit({ companyId: acme.id, name: "csm", value: "t-grace" });
    assert.equal((await rest("GET", `/companies/${acme.id}`)).body.custom_attributes.csm, "t-grace");

    /* ---- A conversation's teammate attribute: set by a teammate to a current teammate ------------- */
    const set = (value: unknown) =>
      as("a", (x) => command(x, "a", { type: "teammate", principal: "owner-a" }, crypto.randomUUID(), { action: "attribute_set", conversationId: started, attributeId: reviewer.id, value } as never));
    await set("t-grace");
    assert.equal((await q("a", "SELECT string_value FROM conversation_attribute_values WHERE conversation_id=$1 AND attribute_id=$2", [started, reviewer.id]))[0].string_value, "t-grace");
    await assert.rejects(set("t-bea"), /Reviewer is a teammate, and there's no teammate t-bea here/);
    await assert.rejects(set(["t-grace"]), /does not match the attribute definition/);
    await set(null);
    assert.equal((await q("a", "SELECT 1 FROM conversation_attribute_values WHERE conversation_id=$1 AND attribute_id=$2", [started, reviewer.id])).length, 0, "cleared");

    /* ---- A teammate who leaves stays as the value until it's changed ------------------------------ */
    // Relay has no way yet for a teammate to leave (their row is kept), so the test takes the row away,
    // with what refers to it, as the hardest case: the value names someone not in the workspace at all.
    await q(
      "a",
      `DO $do$ DECLARE t text; BEGIN
        FOR t IN SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='teammate_id' AND table_name<>'teammates' LOOP
          BEGIN EXECUTE format('DELETE FROM %I WHERE teammate_id=%L', t, 't-leaver'); EXCEPTION WHEN others THEN NULL; END;
        END LOOP;
        DELETE FROM teammates WHERE id='t-leaver';
      END $do$`,
    );
    ctx = await context();
    const kept = ctx.customer.attributeFields.find((f: any) => f.name === "account_owner");
    assert.equal(kept.value, "t-leaver", "still the value");
    assert.ok(!kept.teammates.some((t: any) => t.id === "t-leaver"), "and no longer offered");
    await assert.rejects(edit({ contactId: ada.id, name: "account_owner", value: "t-leaver" }), /no teammate t-leaver here/, "nor set again");
    await edit({ contactId: ada.id, name: "account_owner", value: null });
    assert.equal((await rest("GET", `/contacts/${ada.id}`)).body.custom_attributes.account_owner, undefined, "cleared like any value");

    /* ---- Not a ticket field; not offered to workflows ---------------------------------------------- */
    await assert.rejects(
      as("a", (x) =>
        saveTicketType(x, "a", "owner-a", {
          name: "Escalation",
          category: "customer",
          states: [
            { key: "new", name: "New", kind: "submitted" },
            { key: "done", name: "Done", kind: "resolved" },
          ],
          transitions: [["new", "done"]],
          fields: [{ attributeId: reviewer.id }],
        }),
      ),
      /A teammate attribute can't be a ticket field/,
    );

    /* ---- Per workspace ---------------------------------------------------------------------------- */
    all = await as("b", (x) => listAttributes(x, "b", "owner-b"));
    assert.deepEqual([all.customer, all.company], [[], []]);
    await assert.rejects(settings({ id: owner.id, action: "protect", api: false }, "b"), /Attribute unavailable/);

    /* ---- The rollback: each teammate attribute becomes text, its values kept ---------------------- */
    await edit({ contactId: ada.id, name: "account_owner", value: "t-grace" });
    const rollback = await readFile("db/rollback/0114_teammate_attributes.sql", "utf8");
    for (const statement of rollback
      .split("\n")
      .filter((l) => !l.startsWith("--"))
      .join("\n")
      .split(";")
      .filter((s) => s.trim()))
      await db.pg.exec(statement);
    assert.deepEqual((await q("a", "SELECT DISTINCT value_type FROM attribute_definitions WHERE name IN ('account_owner','csm','Reviewer')")).map((r) => r.value_type), ["string"]);
    assert.equal((await rest("GET", `/contacts/${ada.id}`)).body.custom_attributes.account_owner, "t-grace");
  } finally {
    await db.close();
  }
});

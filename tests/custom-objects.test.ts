import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { getIdentity, mergeVisitorIdentity, seedFoundation } from "../server/people";
import { changeDeveloperTokens } from "../server/developer";
import { handleRest } from "../server/rest";
import { command } from "../server/conversations";
import { conversationContext } from "../server/context";
import { erase, findSubject } from "../server/erasure";
import { deleteCompany } from "../server/companies";
import { changeObjectTypes, readObjectTypes } from "../server/custom-objects";

/**
 * Custom objects (docs/PEOPLE_STEP6.md, phase 01 P3): off by default; types and their typed and
 * reference fields made and archived in Settings, keys and names checked; records written only
 * through the API, by the customer's own id, typed and refused in words naming the field, their
 * references checked and replaced; listed by what they refer to (a merged contact's included);
 * shown in the sidebar to who may see personal data; deleted with an audit entry and every reference
 * to them; a company's deletion and a person's erasure take what they should; per workspace; one writer.
 */
test("custom objects: types in Settings, records through the API, references, the sidebar, deletion and erasure; per workspace", async () => {
  const db = await testDatabase();
  const q = <T = any>(w: string, sql: string, values: unknown[] = []) => tenant(db.connect, w, async (x) => (await x.query<T>(sql, values)).rows);
  const as = <T>(w: string, f: (x: Parameters<Parameters<typeof tenant>[2]>[0]) => Promise<T>) => tenant(db.connect, w, f);
  try {
    for (const w of ["a", "b"]) {
      await as(w, (x) => seedFoundation(x, w, "owner-" + w, { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await q(w, "UPDATE workspace_features SET enabled=true WHERE name='developer_api_v1'");
    }
    const { token } = (await as("a", (x) => changeDeveloperTokens(x, "a", "owner-a", { action: "create", name: "t", scopes: ["contacts.personal_data"] }))) as { token: string };
    const rest = async (method: string, path: string, body?: unknown) => {
      const r = await handleRest(
        new Request("http://api.test/rest" + path, {
          method,
          headers: { authorization: "Bearer " + token, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
        { connect: db.connect },
      );
      return { status: r.status, body: (await r.json()) as any };
    };
    const settings = (p: Record<string, unknown>, principal = "owner-a") => as("a", (x) => changeObjectTypes(x, "a", principal, crypto.randomUUID(), p));

    /* ---- Off by default -------------------------------------------------------------------- */
    assert.equal((await rest("GET", "/custom_objects")).status, 404);
    await assert.rejects(as("a", (x) => readObjectTypes(x, "a", "owner-a")), /aren't enabled/);
    for (const w of ["a", "b"]) await q(w, "UPDATE workspace_features SET enabled=true WHERE name='custom_objects_v1'");

    /* ---- Settings: types and fields ---------------------------------------------------------- */
    await assert.rejects(settings({ action: "create_type", key: "Order!", name: "Order" }), /lower-case letters/);
    let types = (await settings({ action: "create_type", key: "product", name: "Product" })).types;
    types = (await settings({ action: "create_type", key: "order", name: "Order", description: "Shop orders" })).types;
    await assert.rejects(settings({ action: "create_type", key: "order", name: "Another" }), /already a type with the key order/);
    const order = types.find((t) => t.key === "order")!;
    const product = types.find((t) => t.key === "product")!;
    await settings({ action: "add_field", typeId: product.id, name: "sku", valueType: "string" });
    await settings({ action: "add_field", typeId: order.id, name: "status", valueType: "options", options: ["placed", "shipped", "refunded"] });
    await settings({ action: "add_field", typeId: order.id, name: "total", valueType: "float" });
    await settings({ action: "add_field", typeId: order.id, name: "placed", valueType: "date" });
    await settings({ action: "add_field", typeId: order.id, name: "gift_note", valueType: "string" });
    await assert.rejects(settings({ action: "add_field", typeId: order.id, name: "Status", valueType: "string" }), /already has a field called Status/, "a name is unique in its type, whatever its case");
    await settings({ action: "add_reference", typeId: order.id, name: "customer", target: "contact", cardinality: "one" });
    await settings({ action: "add_reference", typeId: order.id, name: "company", target: "company", cardinality: "one" });
    await settings({ action: "add_reference", typeId: order.id, name: "conversation", target: "conversation", cardinality: "one" });
    await settings({ action: "add_reference", typeId: order.id, name: "items", target: "object", targetTypeId: product.id, cardinality: "many" });
    await assert.rejects(settings({ action: "add_reference", typeId: order.id, name: "customer", target: "contact", cardinality: "one" }), /already has a field called customer/);
    // Archived: kept, not written.
    const gift = (await as("a", (x) => readObjectTypes(x, "a", "owner-a"))).types.find((t) => t.key === "order")!.fields.find((f) => f.name === "gift_note")!;
    await settings({ action: "archive_field", id: gift.id });
    // Only who manages the workspace.
    await q("a", "INSERT INTO roles(workspace_id,id,name) VALUES('a','reader','Reader')");
    await q("a", "INSERT INTO role_capabilities(workspace_id,role_id,capability) VALUES('a','reader','conversations.read')");
    await q("a", "INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES('a','t-reader','p-reader','Reader','reader')");
    await assert.rejects(settings({ action: "create_type", key: "x", name: "X" }, "p-reader"), (e: any) => e.status === 403);
    const api = (await rest("GET", "/custom_objects")).body.data;
    assert.deepEqual(api.find((t: any) => t.key === "order").references.map((r: any) => [r.name, r.target, r.target_type, r.cardinality]), [
      ["company", "company", null, "one"],
      ["conversation", "conversation", null, "one"],
      ["customer", "contact", null, "one"],
      ["items", "object", "product", "many"],
    ]);

    /* ---- Records through the API -------------------------------------------------------------- */
    const ada = (await rest("POST", "/contacts", { external_id: "ada", name: "Ada" })).body;
    const acme = (await rest("POST", "/companies", { company_id: "acme", name: "Acme" })).body;
    for (const sku of ["P1", "P2"]) assert.equal((await rest("POST", "/custom_objects/product/records", { external_id: sku, attributes: { sku } })).status, 200);
    const made = await rest("POST", "/custom_objects/order/records", {
      external_id: "ORD-1",
      attributes: { status: "placed", total: 59.5, placed: "2026-11-30" },
      references: { customer: ada.id, company: acme.id, items: ["P1", "P2"] },
    });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.deepEqual(made.body.attributes, { status: "placed", total: 59.5, placed: "2026-11-30T00:00:00.000Z" });
    assert.deepEqual(made.body.references.customer, { type: "contact", id: ada.id });
    assert.deepEqual(made.body.references.items.map((i: any) => i.external_id).sort(), ["P1", "P2"]);
    assert.equal(made.body.references.conversation, null);
    // Again by its id: the same record, updated; what isn't named is kept; a list replaces.
    const again = await rest("POST", "/custom_objects/order/records", { external_id: "ORD-1", attributes: { status: "shipped", total: null }, references: { items: ["P2"] } });
    assert.equal(again.body.id, made.body.id);
    assert.deepEqual(again.body.attributes, { status: "shipped", placed: "2026-11-30T00:00:00.000Z" });
    assert.deepEqual([again.body.references.customer?.id, again.body.references.items.map((i: any) => i.external_id)], [ada.id, ["P2"]]);
    // Refused in words, naming the field, and nothing written.
    for (const [body, field, words] of [
      [{ external_id: "ORD-2", attributes: { status: "lost" } }, "attributes.status", /one of: placed, shipped, refunded/],
      [{ external_id: "ORD-2", attributes: { total: "lots" } }, "attributes.total", /total is a number/],
      [{ external_id: "ORD-2", attributes: { colour: "red" } }, "attributes.colour", /Order has no field called colour/],
      [{ external_id: "ORD-2", attributes: { gift_note: "hi" } }, "attributes.gift_note", /archived/],
      [{ external_id: "ORD-2", references: { customer: "nobody" } }, "references.customer", /no contact nobody/],
      [{ external_id: "ORD-2", references: { customer: [ada.id] } }, "references.customer", /refers to one/],
      [{ external_id: "ORD-2", references: { items: ["P9"] } }, "references.items", /no product with the id P9/],
      [{ external_id: "ORD-2", references: { owner: ada.id } }, "references.owner", /no reference field called owner/],
    ] as const) {
      const r = await rest("POST", "/custom_objects/order/records", body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.body.errors[0].field, field);
      assert.match(r.body.errors[0].message, words);
    }
    assert.equal((await rest("GET", "/custom_objects/order/records?external_id=ORD-2")).body.data.length, 0, "a refused record isn't half-made");
    assert.equal((await rest("POST", "/custom_objects/shipment/records", { external_id: "S1" })).status, 404);

    /* ---- Lookups, the sidebar, and a merge -------------------------------------------------- */
    const visitor = await as("a", (x) => getIdentity(x, "a", "anonymous", "device-ada", {}));
    await rest("POST", "/custom_objects/order/records", { external_id: "ORD-3", attributes: { status: "placed" }, references: { customer: visitor.contactId } });
    await as("a", (x) => mergeVisitorIdentity(x, "a", visitor.identityId, ada.id));
    const adas = (await rest("GET", `/custom_objects/order/records?contact_id=${ada.id}`)).body.data.map((r: any) => r.external_id).sort();
    assert.deepEqual(adas, ["ORD-1", "ORD-3"], "a contact's records include those of contacts merged into it");
    assert.deepEqual((await rest("GET", `/custom_objects/order/records?company_id=${acme.id}`)).body.data.map((r: any) => r.external_id), ["ORD-1"]);
    assert.deepEqual((await rest("GET", "/custom_objects/product/records?per_page=1")).body.data.length, 1);
    const identity = (await q<{ id: string }>("a", "SELECT identity_id AS id FROM identity_contact_mappings WHERE contact_id=$1 LIMIT 1", [ada.id]))[0].id;
    const started = ((await as("a", (x) => command(x, "a", { type: "contact", identityId: identity, brandId: "default" }, crypto.randomUUID(), { action: "start", text: "Where's my order?" } as never))) as { conversationId: string }).conversationId;
    await rest("POST", "/custom_objects/order/records", { external_id: "ORD-4", attributes: { status: "refunded" }, references: { conversation: started } });
    assert.deepEqual((await rest("GET", `/custom_objects/order/records?conversation_id=${started}`)).body.data.map((r: any) => r.external_id), ["ORD-4"]);
    const sidebar = (await as("a", (x) => conversationContext(x, "a", "owner-a", started))) as any;
    const orders = sidebar.customObjects.find((t: any) => t.key === "order");
    // ORD-1 is found through its customer or its company (either names the first field it matched).
    assert.deepEqual(orders.records.map((r: any) => r.externalId).sort(), ["ORD-1", "ORD-3", "ORD-4"]);
    assert.equal(orders.records.find((r: any) => r.externalId === "ORD-4").via, "conversation");
    assert.equal(orders.records.find((r: any) => r.externalId === "ORD-3").via, "customer", "found through the merged contact");
    assert.equal(sidebar.customObjects.some((t: any) => t.key === "product"), false, "products refer to nobody here");
    assert.equal(((await as("a", (x) => conversationContext(x, "a", "p-reader", started))) as any).customObjects, undefined, "nor to a role without personal data");

    /* ---- Deleting a record, a company, a type ------------------------------------------------- */
    const p2 = (await rest("GET", "/custom_objects/product/records?external_id=P2")).body.data[0];
    assert.deepEqual((await rest("DELETE", `/custom_objects/product/records/${p2.id}`)).body, { id: p2.id, deleted: true });
    assert.deepEqual((await rest("GET", `/custom_objects/order/records/${made.body.id}`)).body.references.items, [], "a deleted record's references go with it");
    const audit = (await q<{ target_name: string; details: any }>("a", "SELECT target_name,details FROM audit_events WHERE action='custom_object.record_deleted'"))[0];
    assert.deepEqual([audit.target_name, audit.details], ["P2", { objectType: "product" }], "its type and your id for it, never its values");
    await as("a", (x) => deleteCompany(x, "a", acme.id));
    assert.equal((await rest("GET", `/custom_objects/order/records/${made.body.id}`)).body.references.company, null, "a deleted company's references go; the record stays");
    await settings({ action: "archive_type", id: product.id });
    assert.equal((await rest("POST", "/custom_objects/product/records", { external_id: "P3" })).status, 409, "an archived type isn't written");
    assert.equal((await rest("GET", "/custom_objects/product/records")).status, 200, "but is read");

    /* ---- Erasure: the records that refer to them go, with references to those ---------------- */
    await settings({ action: "restore_type", id: product.id });
    await settings({ action: "add_reference", typeId: product.id, name: "best_order", target: "object", targetTypeId: order.id, cardinality: "one" });
    await rest("POST", "/custom_objects/product/records", { external_id: "P1", references: { best_order: "ORD-1" } });
    const other = (await rest("POST", "/contacts", { external_id: "bo", name: "Bo" })).body;
    await rest("POST", "/custom_objects/order/records", { external_id: "ORD-9", attributes: { status: "placed" }, references: { customer: other.id } });
    await as("a", async (x) => erase(x, "a", (await findSubject(x, "a", { contactId: ada.id }))!));
    assert.deepEqual((await rest("GET", "/custom_objects/order/records")).body.data.map((r: any) => r.external_id).sort(), ["ORD-4", "ORD-9"], "Ada's orders went (ORD-4 refers to her conversation, which went too, so it stays without it)");
    assert.equal((await rest("GET", "/custom_objects/order/records?external_id=ORD-4")).body.data[0].references.conversation, null);
    assert.equal((await rest("GET", "/custom_objects/product/records?external_id=P1")).body.data[0].references.best_order, null, "a reference to an erased record goes");

    /* ---- Per workspace -------------------------------------------------------------------- */
    for (const table of ["object_types", "object_reference_fields", "object_records", "object_record_values", "object_record_links"]) assert.deepEqual(await q("b", `SELECT * FROM ${table}`), [], `${table}: another workspace sees none`);
    assert.deepEqual((await as("b", (x) => readObjectTypes(x, "b", "owner-b"))).types, []);
    await assert.rejects(as("b", (x) => changeObjectTypes(x, "b", "owner-b", crypto.randomUUID(), { action: "archive_type", id: order.id })), /isn't available/, "another workspace can't touch a's types");

    /* ---- One writer -------------------------------------------------------------------------- */
    const offenders: string[] = [];
    for (const dir of ["server", "workers", "scripts", "lib", "app", "tests"]) {
      let files: string[] = [];
      try {
        files = (await readdir(dir, { recursive: true })) as string[];
      } catch {
        continue;
      }
      for (const f of files.filter((x) => /\.(ts|tsx)$/.test(x))) {
        const path = `${dir}/${f}`;
        if (["server/custom-objects.ts", "server/contact-attributes.ts", "server/erasure.ts", "tests/custom-objects.test.ts"].includes(path)) continue;
        if (/(INSERT INTO|UPDATE|DELETE FROM) (object_types|object_reference_fields|object_records|object_record_values|object_record_links)\b/.test(await readFile(path, "utf8"))) offenders.push(path);
      }
    }
    assert.deepEqual(offenders, [], "write custom objects through server/custom-objects.ts");
  } finally {
    await db.close();
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { SignJWT } from "jose";
import { testDatabase } from "./database";
import { tenant, type Sql } from "../server/db";
import { seedFoundation } from "../server/people";
import { changeDeveloperTokens } from "../server/developer";
import { handleRest } from "../server/rest";
import { handleApi, type ApiEnvironment } from "../server/api";
import { identityIssuer } from "../server/identity";
import { command } from "../server/conversations";
import { conversationContext } from "../server/context";
import { listAttributes, saveAttribute } from "../server/workspace-data";
import { editAttribute } from "../server/attribute-edits";
import { readContactAttributes, setContactAttributes } from "../server/contact-attributes";

/**
 * Attribute protections (docs/PEOPLE_STEP8.md, phase 01 P4b1): every customer, company and
 * conversation attribute says whether the API, the messenger and the inbox may write it — the API
 * and the inbox by default, the messenger never by default and only through the signed token's
 * `attributes` claim (never HMAC); Settings lists, makes and protects them (audited); the API and
 * the inbox are refused in words naming the attribute; workflows aren't bound; per workspace.
 */
const secret = new TextEncoder().encode("i".repeat(32));
const jwt = (userId: string, claims: Record<string, unknown>) =>
  new SignJWT({ email: userId + "@example.test", workspace_id: "a", ...claims })
    .setProtectedHeader({ alg: "HS256", kid: "initial" })
    .setSubject(userId)
    .setIssuer(identityIssuer("a"))
    .setAudience("relay-messenger")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(secret);

test("attribute protections: Settings, the API, the messenger's signed claim and the inbox; workflows unbound; per workspace", async () => {
  const db = await testDatabase();
  const env: ApiEnvironment = { connect: db.connect, sessionSecret: "s".repeat(40), identityMaster: "m".repeat(40), bridgeSecret: "b".repeat(40), realtimeUrl: "wss://relay.test/realtime", storageTransport: "local-pglite" };
  const q = <T = any>(w: string, sql: string, values: unknown[] = []) => tenant(db.connect, w, async (x) => (await x.query<T>(sql, values)).rows);
  const as = <T>(w: string, f: (x: Sql) => Promise<T>) => tenant(db.connect, w, f);
  try {
    for (const w of ["a", "b"]) {
      await as(w, (x) => seedFoundation(x, w, "owner-" + w, { origins: ["https://shop.test"], master: env.identityMaster, identitySecret: secret, enable: true }));
      await q(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('developer_api_v1','settings_v1')");
    }
    const { token } = (await as("a", (x) => changeDeveloperTokens(x, "a", "owner-a", { action: "create", name: "t", scopes: ["contacts.personal_data"] }))) as { token: string };
    const rest = async (method: string, path: string, body?: unknown) => {
      const r = await handleRest(
        new Request("http://api.test/rest" + path, { method, headers: { authorization: "Bearer " + token, "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, ...(body ? { body: JSON.stringify(body) } : {}) }),
        { connect: db.connect },
      );
      return { status: r.status, body: (await r.json()) as any };
    };
    const settings = (p: Record<string, unknown>, w = "a") => as(w, (x) => saveAttribute(x, w, "owner-" + w, p));
    const list = async () => as("a", (x) => listAttributes(x, "a", "owner-a"));
    const byName = (rows: { name: string }[], name: string) => rows.find((r) => r.name === name) as any;

    /* ---- Settings: customers' and companies' attributes, with their protections ----------------- */
    const ada = (await rest("POST", "/contacts", { external_id: "ada", name: "Ada", custom_attributes: { plan: "pro", seats: 3 } })).body;
    const acme = (await rest("POST", "/companies", { company_id: "acme", name: "Acme", custom_attributes: { industry: "Retail" } })).body;
    let all = await list();
    assert.deepEqual(byName(all.customer, "plan").protections, { api: true, messenger: false, inbox: true }, "the API and the inbox may write it; the messenger may not");
    assert.deepEqual(byName(all.company, "industry").protections, { api: true, messenger: false, inbox: true });
    await assert.rejects(settings({ owner: "contact", name: "Has spaces", valueType: "string" }), /letters, digits/);
    await settings({ owner: "contact", name: "tier", valueType: "options", options: ["silver", "gold"] });
    await assert.rejects(settings({ owner: "contact", name: "TIER", valueType: "string" }), /already an attribute called/);
    await assert.rejects(settings({ id: byName(all.company, "industry").id, action: "protect", messenger: true }), /Only a customer's attributes/);
    all = await list();
    const tier = byName(all.customer, "tier"),
      plan = byName(all.customer, "plan"),
      seats = byName(all.customer, "seats");
    await settings({ id: plan.id, action: "protect", api: false });
    await settings({ id: tier.id, action: "protect", messenger: true });
    await settings({ id: seats.id, action: "protect", inbox: false });
    await settings({ id: byName(all.company, "industry").id, action: "protect", api: false });
    all = await list();
    assert.deepEqual(byName(all.customer, "plan").protections, { api: false, messenger: false, inbox: true });
    assert.deepEqual(byName(all.customer, "tier").protections, { api: true, messenger: true, inbox: true });
    assert.ok((await q("a", "SELECT 1 FROM audit_events WHERE action LIKE 'attribute.%' AND details::text LIKE '%api_writes%'")).length, "a protection's change is audited");

    /* ---- The API: refused in words naming the attribute, clearing included ------------------------ */
    for (const [path, body, field] of [
      [`/contacts/${ada.id}`, { custom_attributes: { plan: "free" } }, "custom_attributes.plan"],
      [`/contacts/${ada.id}`, { custom_attributes: { plan: null } }, "custom_attributes.plan"],
      [`/companies/${acme.id}`, { custom_attributes: { industry: "Tech" } }, "custom_attributes.industry"],
    ] as const) {
      const r = await rest("PATCH", path, body);
      assert.equal(r.status, 400, JSON.stringify(r.body));
      assert.equal(r.body.errors[0].field, field);
      assert.match(r.body.errors[0].message, /is protected: the API can't change it/);
    }
    assert.equal((await rest("PATCH", `/contacts/${ada.id}`, { custom_attributes: { seats: 4 } })).body.custom_attributes.seats, 4, "what isn't protected still is written");
    assert.equal((await rest("GET", `/contacts/${ada.id}`)).body.custom_attributes.plan, "pro");

    /* ---- The messenger: only through the signed claim, only where allowed, never from HMAC -------- */
    const boot = async (userId: string, user: Record<string, unknown>) => {
      const r = await handleApi(
        new Request("https://relay.test/v1/messenger/boot", {
          method: "POST",
          headers: { origin: "https://shop.test", "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
          body: JSON.stringify({ workspaceId: "a", brandId: "default", deviceToken: (userId + "-device-").repeat(4), pageUrl: "https://shop.test", user: { userId, email: userId + "@example.test", ...user } }),
        }),
        env,
      );
      assert.equal(r.status, 200, await r.clone().text());
    };
    await boot("ada", { jwt: await jwt("ada", { attributes: { tier: "gold", plan: "enterprise", seats: 99, invented: "x" } }) });
    const after = (await as("a", (x) => readContactAttributes(x, "a", [ada.id])))[ada.id];
    assert.deepEqual([after.tier, after.plan, after.seats, after.invented], ["gold", "pro", 4, undefined], "only tier allows the messenger; nothing is defined by it");
    await boot("ada", { jwt: await jwt("ada", { attributes: { tier: "platinum" } }) });
    assert.equal((await as("a", (x) => readContactAttributes(x, "a", [ada.id])))[ada.id].tier, "gold", "a value that doesn't fit is skipped, not written");
    await q("a", "UPDATE brands SET legacy_hmac_enabled=true WHERE id='default'");
    const expiresAt = Math.floor(Date.now() / 1000) + 600;
    const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(JSON.stringify(["relay-identity-v1", "a", "ada", "ada@example.test", expiresAt]))))]
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    await boot("ada", { hmac: { kid: "initial", expiresAt, signature }, attributes: { tier: "silver" } });
    assert.equal((await as("a", (x) => readContactAttributes(x, "a", [ada.id])))[ada.id].tier, "gold", "an HMAC proof never writes attributes");

    /* ---- The inbox: the details panel, where the inbox may write ------------------------------- */
    const identity = (await q<{ id: string }>("a", "SELECT m.identity_id AS id FROM identity_contact_mappings m JOIN identities i ON i.workspace_id=m.workspace_id AND i.id=m.identity_id WHERE m.contact_id=$1 AND i.kind='user'", [ada.id]))[0].id;
    const started = ((await as("a", (x) => command(x, "a", { type: "contact", identityId: identity, brandId: "default", verified: true }, crypto.randomUUID(), { action: "start", text: "Hi" } as never))) as { conversationId: string }).conversationId;
    const fields = ((await as("a", (x) => conversationContext(x, "a", "owner-a", started))).customer as any).attributeFields;
    assert.deepEqual(
      fields.map((f: any) => [f.name, f.value, f.editable]),
      [
        ["plan", "pro", true],
        ["seats", 4, false],
        ["tier", "gold", true],
      ],
    );
    const edit = (p: Record<string, unknown>, principal = "owner-a") => as("a", (x) => editAttribute(x, "a", principal, crypto.randomUUID(), p));
    await edit({ contactId: ada.id, name: "plan", value: "enterprise" });
    assert.equal((await rest("GET", `/contacts/${ada.id}`)).body.custom_attributes.plan, "enterprise", "the inbox may write what the API may not");
    await assert.rejects(edit({ contactId: ada.id, name: "seats", value: 5 }), (e: any) => e.code === "ATTRIBUTE_PROTECTED" && /the inbox can't change it/.test(e.message));
    await assert.rejects(edit({ contactId: ada.id, name: "tier", value: "bronze" }), /one of: silver, gold/);
    await assert.rejects(edit({ contactId: ada.id, name: "nonsense", value: 1 }), /no customer attribute called nonsense/, "the inbox never defines one");
    await edit({ companyId: acme.id, name: "industry", value: "Tech" });
    assert.equal((await rest("GET", `/companies/${acme.id}`)).body.custom_attributes.industry, "Tech");
    // Who may see personal data may edit it; nobody else.
    await q("a", "INSERT INTO roles(workspace_id,id,name) VALUES('a','reader','Reader')");
    await q("a", "INSERT INTO role_capabilities(workspace_id,role_id,capability) VALUES('a','reader','conversations.read')");
    await q("a", "INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES('a','t-reader','p-reader','Reader','reader')");
    await assert.rejects(edit({ contactId: ada.id, name: "plan", value: "free" }, "p-reader"), (e: any) => e.status === 403);

    /* ---- A conversation's attributes: the inbox switch; workflows unbound ----------------------- */
    const order = (await settings({ name: "Order number", valueType: "string" })) as { id: string };
    await settings({ id: order.id, action: "protect", inbox: false });
    await assert.rejects(
      as("a", (x) => command(x, "a", { type: "teammate", principal: "owner-a" }, crypto.randomUUID(), { action: "attribute_set", conversationId: started, attributeId: order.id, value: "A-1" } as never)),
      /Order number is protected: the inbox can't change it/,
    );
    await as("a", (x) =>
      command(x, "a", { type: "workflow", workflowId: "wf", runId: "run-1", name: "Intake" } as never, crypto.randomUUID(), { action: "attribute_set", conversationId: started, attributeId: order.id, value: "A-1" } as never),
    );
    assert.equal((await q<{ value: unknown }>("a", "SELECT string_value AS value FROM conversation_attribute_values WHERE conversation_id=$1 AND attribute_id=$2", [started, order.id]))[0]?.value, "A-1", "a workflow is the workspace's own automation");
    // And the workspace's own writes (a workflow's set-attribute step) to a customer aren't bound either.
    await as("a", (x) => setContactAttributes(x, "a", ada.id, { plan: "team", seats: 7 }, { define: false }));
    assert.deepEqual([(await rest("GET", `/contacts/${ada.id}`)).body.custom_attributes.plan, (await rest("GET", `/contacts/${ada.id}`)).body.custom_attributes.seats], ["team", 7]);

    /* ---- Per workspace ------------------------------------------------------------------------- */
    await assert.rejects(settings({ id: plan.id, action: "protect", api: true }, "b"), /Attribute unavailable/);
    assert.deepEqual((await as("b", (x) => listAttributes(x, "b", "owner-b"))).customer, []);
    await assert.rejects(as("b", (x) => editAttribute(x, "b", "owner-b", crypto.randomUUID(), { contactId: ada.id, name: "plan", value: "x" })), (e: any) => e.status === 404);
  } finally {
    await db.close();
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { testDatabase } from "./database";
import { tenant, type Sql } from "../server/db";
import { getIdentity, seedFoundation } from "../server/people";
import { changeDeveloperTokens } from "../server/developer";
import { handleRest } from "../server/rest";
import { operations } from "../lib/api-spec";
import { attachCompany, changeCompanies, findCompanies, upsertCompany } from "../server/companies";
import { changePeopleTags, tagCompany, tagContact } from "../server/people-tags";
import { changeObjectTypes, typeByKey, upsertRecord } from "../server/custom-objects";
import { changeBlock } from "../server/blocking";
import { changePeople } from "../server/segments";
import { changeKnowledge } from "../server/knowledge";
import { changeOutboundMessage } from "../server/outbound";
import { changeContentTags, tagArticle, tagOutbound } from "../server/content-tags";

/**
 * The brief's isolation proof for phase 01 (docs/PEOPLE_STEP7.md, P4a): every API operation phase
 * 01 added — taken from the spec, so a new one can't be missed — and every agent route it added,
 * called from workspace b with workspace a's ids. Each is refused as not found (or lists nothing of
 * a's), and a's data is untouched afterwards.
 */
const PHASE_01_TAGS = ["Companies", "Custom objects"];
const PHASE_01_OPS = ["tagContact", "untagContact", "tagCompany", "untagCompany", "listSegmentCompanies", "tagArticle", "untagArticle"];

test("workspace isolation: every phase 01 API operation and agent route, from another workspace with this one's ids", async () => {
  const db = await testDatabase();
  const as = <T>(w: string, f: (x: Sql) => Promise<T>) => tenant(db.connect, w, f);
  try {
    for (const w of ["a", "b"]) {
      await as(w, (x) => seedFoundation(x, w, "owner-" + w, { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await as(w, (x) => x.query("UPDATE workspace_features SET enabled=true WHERE name IN ('developer_api_v1','segments_v1','custom_objects_v1','knowledge_v1','outbound_v1')"));
    }
    // a's things: a person in a company, both tagged; an order type and a record; a company segment.
    const a = await as("a", async (x) => {
      const contact = (await getIdentity(x, "a", "user", "ada", { name: "Ada Secret" })).contactId;
      const company = (await upsertCompany(x, "a", { company_id: "acme-secret", name: "Acme Secret" })).id;
      await attachCompany(x, "a", contact, company, "", "api");
      await x.query("INSERT INTO tags(workspace_id,id,name) VALUES('a','vip-secret','VIP Secret')");
      await tagContact(x, "a", contact, "vip-secret", "api");
      await tagCompany(x, "a", company, "vip-secret", "api");
      const type = (await changeObjectTypes(x, "a", "owner-a", crypto.randomUUID(), { action: "create_type", key: "order", name: "Order" })).types[0];
      await changeObjectTypes(x, "a", "owner-a", crypto.randomUUID(), { action: "add_reference", typeId: type.id, name: "customer", target: "contact", cardinality: "one" });
      const record = (await upsertRecord(x, "a", await typeByKey(x, "a", "order", true), { external_id: "ORD-SECRET", references: { customer: contact } })).id;
      const segment = ((await changePeople(x, "a", "owner-a", crypto.randomUUID(), { action: "save", target: "companies", name: "Secret companies", definition: { match: "all", rules: [] } })) as unknown as { id: string }).id;
      // P4c: a tagged article and a tagged outbound message.
      const article = ((await changeKnowledge(x, "a", "owner-a", { op: "create", source: "article", title: "Article Secret", locale: "en" })) as { id: string }).id;
      await tagArticle(x, "a", article, "vip-secret", "teammate", "owner");
      const message = ((await changeOutboundMessage(x, "a", "owner-a", crypto.randomUUID(), { action: "create", type: "chat", title: "Message Secret" })) as { message: { id: string } }).message.id;
      await tagOutbound(x, "a", message, "vip-secret", "owner");
      return { contact, company, tag: "vip-secret", type: type.id, record, segment, article, message };
    });
    const secrets = [a.contact, a.company, a.record, a.segment, a.article, a.message, "Ada Secret", "Acme Secret", "VIP Secret", "ORD-SECRET", "Secret companies", "Article Secret", "Message Secret"];

    /* ---- The API, from b ------------------------------------------------------------------- */
    const { token } = (await as("b", (x) => changeDeveloperTokens(x, "b", "owner-b", { action: "create", name: "t", scopes: ["contacts.personal_data", "workspace.manage", "knowledge.manage"] }))) as { token: string };
    const params: Record<string, string> = { tag_id: a.tag, company_id: a.company, type: "order", segment: a.segment };
    const ops = operations().filter((o) => o.operation.tags.some((t) => PHASE_01_TAGS.includes(t)) || PHASE_01_OPS.includes(o.operation.operationId));
    const ran: string[] = [];
    const wrong: string[] = [];
    for (const { path, method, operation } of ops) {
      // An `{id}` is the company's, the contact's, the record's or the segment's, by the path.
      const id = path.startsWith("/contacts/") ? a.contact : path.startsWith("/custom_objects/") ? a.record : path.startsWith("/segments/") ? a.segment : path.startsWith("/articles/") ? a.article : a.company;
      const url = path.replace(/\{([a-z_]+)\}/g, (_, n: string) => (n === "id" ? id : params[n]));
      // A body that gets past validation, naming a's things where it can.
      const body =
        method === "GET" || method === "DELETE"
          ? undefined
          : operation.operationId === "createCompany"
            ? { company_id: "acme-secret", name: "Mine now" }
            : operation.operationId === "attachContactToCompany"
              ? { company_id: a.company }
              : operation.operationId.startsWith("tag")
                ? { tag_id: a.tag }
                : operation.operationId === "upsertCustomObjectRecord"
                  ? { external_id: "ORD-SECRET", references: { customer: a.contact } }
                  : { name: "Changed" };
      const r = await handleRest(
        new Request("http://api.test/rest" + url, {
          method,
          headers: { authorization: "Bearer " + token, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
        { connect: db.connect },
      );
      const text = await r.text();
      ran.push(operation.operationId);
      const leaked = secrets.filter((s) => text.includes(s) && !(operation.operationId === "createCompany" && s === "Acme Secret"));
      // A list answers with nothing of a's; anything naming one of a's things is not found.
      const fine = path.includes("{") ? r.status === 404 : r.status < 300 || r.status === 404;
      if (!fine || leaked.length) wrong.push(`${method} ${url} (${operation.operationId}): ${r.status}${leaked.length ? ` leaked ${leaked.join(", ")}` : ""}`);
    }
    assert.deepEqual(wrong, [], "nothing of a's reached or changed from b");
    // Every phase 01 operation was called: a new one joins this list (and is held to the same rule).
    assert.deepEqual(ran.sort(), [
      "attachContactToCompany", "createCompany", "deleteCompany", "deleteCustomObjectRecord", "detachContactFromCompany", "getCompany",
      "getCustomObjectRecord", "listCompanies", "listCompanyContacts", "listContactCompanies", "listCustomObjectRecords", "listCustomObjectTypes",
      "listSegmentCompanies", "tagArticle", "tagCompany", "tagContact", "untagArticle", "untagCompany", "untagContact", "updateCompany", "upsertCustomObjectRecord",
    ]);

    /* ---- The agent routes, from b ------------------------------------------------------------ */
    const refused = async (name: string, f: () => Promise<unknown>) => {
      try {
        const r = await f();
        const text = JSON.stringify(r);
        assert.ok(!secrets.some((s) => text.includes(s)), `${name} showed a's data: ${text}`);
      } catch (e) {
        assert.equal((e as { status?: number }).status, 404, `${name}: ${(e as Error).message}`);
      }
    };
    await refused("GET companies", () => as("b", (x) => findCompanies(x, "b", "owner-b", "Acme")));
    await refused("POST companies", () => as("b", (x) => changeCompanies(x, "b", "owner-b", crypto.randomUUID(), { action: "attach", contactId: a.contact, companyId: a.company })));
    await refused("POST people-tags", () => as("b", (x) => changePeopleTags(x, "b", "owner-b", crypto.randomUUID(), { action: "add", contactId: a.contact, tagId: a.tag })));
    await refused("POST people-tags (company)", () => as("b", (x) => changePeopleTags(x, "b", "owner-b", crypto.randomUUID(), { action: "add", companyId: a.company, tagId: a.tag })));
    await refused("POST object-types", () => as("b", (x) => changeObjectTypes(x, "b", "owner-b", crypto.randomUUID(), { action: "archive_type", id: a.type })));
    await refused("POST contact-block", () => as("b", (x) => changeBlock(x, "b", "owner-b", crypto.randomUUID(), { contactId: a.contact, blocked: true })));
    await refused("POST content-tags (article)", () => as("b", (x) => changeContentTags(x, "b", "owner-b", crypto.randomUUID(), { kind: "article", action: "remove", id: a.article, tagId: a.tag })));
    await refused("POST content-tags (outbound)", () => as("b", (x) => changeContentTags(x, "b", "owner-b", crypto.randomUUID(), { kind: "outbound", action: "remove", id: a.message, tagId: a.tag })));
    await refused("POST people (a's segment)", () => as("b", (x) => changePeople(x, "b", "owner-b", crypto.randomUUID(), { action: "list", segmentId: a.segment })));

    /* ---- a is as it was --------------------------------------------------------------------- */
    const after = await as("a", async (x) => ({
      company: (await x.query<{ name: string }>("SELECT name FROM companies WHERE id=$1", [a.company])).rows[0]?.name,
      member: (await x.query("SELECT 1 FROM contact_companies WHERE contact_id=$1", [a.contact])).rows.length,
      tags: (await x.query("SELECT 1 FROM contact_tags WHERE contact_id=$1 UNION ALL SELECT 1 FROM company_tags WHERE company_id=$2 UNION ALL SELECT 1 FROM article_tags WHERE record_id=$3 UNION ALL SELECT 1 FROM outbound_message_tags WHERE message_id=$4", [a.contact, a.company, a.article, a.message])).rows.length,
      record: (await x.query("SELECT 1 FROM object_records WHERE id=$1", [a.record])).rows.length,
      blocked: (await x.query<{ b: boolean }>("SELECT blocked_at IS NOT NULL AS b FROM contacts WHERE id=$1", [a.contact])).rows[0].b,
      type: (await x.query<{ archived: boolean }>("SELECT archived_at IS NOT NULL AS archived FROM object_types WHERE id=$1", [a.type])).rows[0].archived,
    }));
    assert.deepEqual(after, { company: "Acme Secret", member: 1, tags: 4, record: 1, blocked: false, type: false });
  } finally {
    await db.close();
  }
});

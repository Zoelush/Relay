import { assert, DomainError, once, type Sql } from "./db";
import { authorize } from "./policy";
import { featureOn } from "./plans";
import { resolveContact } from "./people";
import { recordAudit } from "./audit";
import { deleteObjectRecordValues, objectAttributesJson, setObjectAttributes, type ValueType } from "./contact-attributes";

/**
 * Custom objects (docs/PEOPLE_STEP6.md, phase 01 P3), behind `custom_objects_v1`: a workspace's own
 * kinds of record — orders, subscriptions, shipments — each a type with typed fields and reference
 * fields (to a contact, company, conversation or another type's records; one or many).
 *
 * Types and fields are defined in Settings by who manages the workspace, archived, never deleted.
 * Records are written only through the API (created or updated by the customer's own id, so their
 * syncs are safe to repeat) and read in the inbox; a record can be deleted, and that's audited.
 *
 * This module is the only writer of `object_types`, `object_reference_fields`, `object_records`
 * and `object_record_links` (and of object fields in `attribute_definitions`); record values go
 * through `setObjectAttributes`. Erasing a person deletes the records that refer to them
 * (`server/erasure.ts`, the one other place these rows are deleted).
 */
export const objectsOn = (db: Sql, w: string) => featureOn(db, w, "custom_objects_v1");
async function requireObjects(db: Sql, w: string) {
  assert(await objectsOn(db, w), "NOT_FOUND", "Custom objects aren't enabled for this workspace.", 404);
}

export const MAX_TYPES = 20;
export const MAX_FIELDS = 50;
export const MAX_REFERENCES = 20;
export const MAX_LINKS = 100;
const VALUE_TYPES: ValueType[] = ["string", "integer", "float", "boolean", "date", "options"];
const NAME = /^[A-Za-z0-9_.-]{1,64}$/;
type Target = "contact" | "company" | "conversation" | "object";

const invalid = (field: string, message: string): never => {
  throw new DomainError("INVALID_FIELD", message, 400, { field });
};

/* ------------------------------------------------------------------------------------------ */
/* Types and their fields                                                                      */
/* ------------------------------------------------------------------------------------------ */

type TypeRow = { id: string; key: string; name: string; description: string; archived: boolean };
type FieldRow = { id: string; object_type_id: string; name: string; value_type: ValueType; options: string[] | null; archived: boolean };
type ReferenceRow = { id: string; object_type_id: string; name: string; target: Target; target_type_id: string | null; cardinality: "one" | "many"; archived: boolean };

/** Every type with its fields and reference fields (archived ones marked), and how many records each has. */
export async function objectSchema(db: Sql, w: string) {
  const types = (await db.query<TypeRow & { records: number }>(
    "SELECT t.id,t.key,t.name,t.description,t.archived_at IS NOT NULL AS archived,(SELECT count(*)::int FROM object_records r WHERE r.workspace_id=t.workspace_id AND r.object_type_id=t.id) AS records FROM object_types t WHERE t.workspace_id=$1 ORDER BY t.archived_at IS NOT NULL,lower(t.name),t.id",
    [w],
  )).rows;
  const fields = (await db.query<FieldRow>(
    "SELECT id,object_type_id,name,value_type,options,archived_at IS NOT NULL AS archived FROM attribute_definitions WHERE workspace_id=$1 AND owner_type='object' ORDER BY lower(name),id",
    [w],
  )).rows;
  const references = (await db.query<ReferenceRow>(
    "SELECT id,object_type_id,name,target,target_type_id,cardinality,archived_at IS NOT NULL AS archived FROM object_reference_fields WHERE workspace_id=$1 ORDER BY lower(name),id",
    [w],
  )).rows;
  const keyOf = new Map(types.map((t) => [t.id, t.key]));
  return types.map((t) => ({
    id: t.id,
    key: t.key,
    name: t.name,
    description: t.description,
    archived: t.archived,
    records: t.records,
    fields: fields.filter((f) => f.object_type_id === t.id).map((f) => ({ id: f.id, name: f.name, valueType: f.value_type, options: f.options ?? [], archived: f.archived })),
    references: references
      .filter((r) => r.object_type_id === t.id)
      .map((r) => ({ id: r.id, name: r.name, target: r.target, targetType: r.target_type_id ? (keyOf.get(r.target_type_id) ?? null) : null, cardinality: r.cardinality, archived: r.archived })),
  }));
}
export type ObjectType = Awaited<ReturnType<typeof objectSchema>>[number];

/** Settings: the types, for who manages the workspace. */
export async function readObjectTypes(db: Sql, w: string, principal: string) {
  await authorize(db, w, principal, "workspace.manage");
  await requireObjects(db, w);
  return { types: await objectSchema(db, w), limits: { types: MAX_TYPES, fields: MAX_FIELDS, references: MAX_REFERENCES } };
}

/**
 * Settings: a type made, renamed, archived or restored; a field or reference field added or
 * archived. A type's key and a field's type are fixed once made, because the API and stored values
 * depend on them.
 */
export async function changeObjectTypes(db: Sql, w: string, principal: string, key: string, p: Record<string, unknown>) {
  await authorize(db, w, principal, "workspace.manage");
  await requireObjects(db, w);
  return once(db, w, "object-types:" + principal, key, p, async () => {
    const text = (v: unknown, field: string, max: number, required = true) => {
      const s = typeof v === "string" ? v.trim() : "";
      if (required && !s) invalid(field, `Give ${field === "key" ? "the type a key" : `a ${field}`}.`);
      if (s.length > max) invalid(field, `${field} is up to ${max} characters.`);
      return s;
    };
    const typeOf = async (id: unknown) => {
      const t = (await db.query<TypeRow>("SELECT id,key,name,description,archived_at IS NOT NULL AS archived FROM object_types WHERE workspace_id=$1 AND id=$2", [w, String(id ?? "")])).rows[0];
      assert(t, "NOT_FOUND", "That object type isn't available.", 404);
      return t;
    };
    switch (p.action) {
      case "create_type": {
        const k = text(p.key, "key", 40);
        if (!/^[a-z][a-z0-9_]{0,39}$/.test(k)) invalid("key", "A key is lower-case letters, digits and underscores, starting with a letter (order, support_plan).");
        const name = text(p.name, "name", 80);
        if ((await db.query("SELECT 1 FROM object_types WHERE workspace_id=$1 AND key=$2", [w, k])).rows.length) invalid("key", `There's already a type with the key ${k}.`);
        const n = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM object_types WHERE workspace_id=$1 AND archived_at IS NULL", [w])).rows[0].n;
        if (n >= MAX_TYPES) invalid("key", `A workspace has up to ${MAX_TYPES} object types. Archive one first.`);
        await db.query("INSERT INTO object_types(workspace_id,id,key,name,description) VALUES($1,$2,$3,$4,$5)", [w, crypto.randomUUID(), k, name, text(p.description, "description", 500, false)]);
        break;
      }
      case "update_type": {
        const t = await typeOf(p.id);
        await db.query("UPDATE object_types SET name=$3,description=$4,updated_at=now() WHERE workspace_id=$1 AND id=$2", [w, t.id, text(p.name, "name", 80), text(p.description, "description", 500, false)]);
        break;
      }
      case "archive_type":
      case "restore_type": {
        const t = await typeOf(p.id);
        await db.query(`UPDATE object_types SET archived_at=${p.action === "archive_type" ? "COALESCE(archived_at,now())" : "NULL"},updated_at=now() WHERE workspace_id=$1 AND id=$2`, [w, t.id]);
        break;
      }
      case "add_field": {
        const t = await typeOf(p.typeId);
        assert(!t.archived, "TYPE_ARCHIVED", "That type is archived: restore it first.", 409);
        const name = text(p.name, "name", 64);
        if (!NAME.test(name)) invalid("name", "A field's name is letters, digits, dots, dashes and underscores, up to 64.");
        const valueType = p.valueType as ValueType;
        if (!VALUE_TYPES.includes(valueType)) invalid("valueType", "Choose text, a whole number, a number, yes or no, a date or a list of options.");
        const options = valueType === "options" ? [...new Set((Array.isArray(p.options) ? p.options : []).map((o) => String(o).trim()).filter(Boolean))] : null;
        if (options && (!options.length || options.length > 50 || options.some((o) => o.length > 60))) invalid("options", "A list has 1 to 50 options, each up to 60 characters.");
        await nameFree(db, w, t.id, name);
        const n = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM attribute_definitions WHERE workspace_id=$1 AND object_type_id=$2 AND archived_at IS NULL", [w, t.id])).rows[0].n;
        if (n >= MAX_FIELDS) invalid("name", `A type has up to ${MAX_FIELDS} fields.`);
        await db.query("INSERT INTO attribute_definitions(workspace_id,id,name,owner_type,value_type,options,object_type_id) VALUES($1,$2,$3,'object',$4,$5,$6)", [
          w,
          crypto.randomUUID(),
          name,
          valueType,
          options ? JSON.stringify(options) : null,
          t.id,
        ]);
        break;
      }
      case "add_reference": {
        const t = await typeOf(p.typeId);
        assert(!t.archived, "TYPE_ARCHIVED", "That type is archived: restore it first.", 409);
        const name = text(p.name, "name", 64);
        if (!NAME.test(name)) invalid("name", "A field's name is letters, digits, dots, dashes and underscores, up to 64.");
        const target = p.target as Target;
        if (!["contact", "company", "conversation", "object"].includes(target)) invalid("target", "Choose a contact, a company, a conversation or an object type.");
        const targetType = target === "object" ? await typeOf(p.targetTypeId) : null;
        const cardinality = p.cardinality === "many" ? "many" : p.cardinality === "one" ? "one" : invalid("cardinality", "Choose one or many.");
        await nameFree(db, w, t.id, name);
        const n = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM object_reference_fields WHERE workspace_id=$1 AND object_type_id=$2 AND archived_at IS NULL", [w, t.id])).rows[0].n;
        if (n >= MAX_REFERENCES) invalid("name", `A type has up to ${MAX_REFERENCES} reference fields.`);
        await db.query("INSERT INTO object_reference_fields(workspace_id,id,object_type_id,name,target,target_type_id,cardinality) VALUES($1,$2,$3,$4,$5,$6,$7)", [
          w,
          crypto.randomUUID(),
          t.id,
          name,
          target,
          targetType?.id ?? null,
          cardinality,
        ]);
        break;
      }
      case "archive_field": {
        const r = await db.query("UPDATE attribute_definitions SET archived_at=COALESCE(archived_at,now()) WHERE workspace_id=$1 AND id=$2 AND owner_type='object' RETURNING id", [w, String(p.id ?? "")]);
        if (!r.rows.length) {
          const ref = await db.query("UPDATE object_reference_fields SET archived_at=COALESCE(archived_at,now()) WHERE workspace_id=$1 AND id=$2 RETURNING id", [w, String(p.id ?? "")]);
          assert(ref.rows.length, "NOT_FOUND", "That field isn't available.", 404);
        }
        break;
      }
      default:
        throw new DomainError("INVALID_REQUEST", "Unknown change.", 400);
    }
    return { types: await objectSchema(db, w), limits: { types: MAX_TYPES, fields: MAX_FIELDS, references: MAX_REFERENCES } };
  });
}
/** A field's name is unique within its type, across typed and reference fields, whatever its case. */
async function nameFree(db: Sql, w: string, typeId: string, name: string) {
  const taken = (
    await db.query(
      "SELECT 1 FROM attribute_definitions WHERE workspace_id=$1 AND object_type_id=$2 AND lower(name)=lower($3) UNION ALL SELECT 1 FROM object_reference_fields WHERE workspace_id=$1 AND object_type_id=$2 AND lower(name)=lower($3)",
      [w, typeId, name],
    )
  ).rows.length;
  if (taken) invalid("name", `This type already has a field called ${name}.`);
}

/* ------------------------------------------------------------------------------------------ */
/* Records                                                                                     */
/* ------------------------------------------------------------------------------------------ */

type RecordRow = { id: string; object_type_id: string; external_id: string; attributes: Record<string, unknown>; created_at: Date; updated_at: Date };
const RECORD_SELECT = `SELECT r.id,r.object_type_id,r.external_id,${objectAttributesJson("r")} AS attributes,r.created_at,r.updated_at FROM object_records r`;

/** A type by its key, for the API. An archived type's records can be read, never written. */
export async function typeByKey(db: Sql, w: string, key: string, writing = false) {
  await requireObjects(db, w);
  const t = (await objectSchema(db, w)).find((x) => x.key === key);
  assert(t, "NOT_FOUND", `There's no object type ${key}.`, 404);
  if (writing) assert(!t.archived, "TYPE_ARCHIVED", `${t.name} is archived, so its records aren't written any more.`, 409);
  return t;
}

/** Records in the API's shape, references included (an object reference by the record's own id and your id for it). */
export async function recordsOut(db: Sql, w: string, type: ObjectType, rows: RecordRow[]) {
  const links = rows.length
    ? (
        await db.query<{ record_id: string; field_id: string; target: Target; target_id: string; external_id: string | null }>(
          `SELECT l.record_id,l.field_id,l.target,l.target_id,o.external_id FROM object_record_links l
           LEFT JOIN object_records o ON l.target='object' AND o.workspace_id=l.workspace_id AND o.id=l.target_id
           WHERE l.workspace_id=$1 AND l.record_id=ANY($2::text[]) ORDER BY l.target_id`,
          [w, rows.map((r) => r.id)],
        )
      ).rows
    : [];
  return rows.map((r) => {
    const references: Record<string, unknown> = {};
    for (const f of type.references.filter((x) => !x.archived)) {
      const mine = links
        .filter((l) => l.record_id === r.id && l.field_id === f.id)
        .map((l) => ({ type: l.target === "object" ? f.targetType : l.target, id: l.target_id, ...(l.target === "object" ? { external_id: l.external_id } : {}) }));
      references[f.name] = f.cardinality === "one" ? (mine[0] ?? null) : mine;
    }
    return {
      type: "custom_object" as const,
      object_type: type.key,
      id: r.id,
      external_id: r.external_id,
      attributes: r.attributes ?? {},
      references,
      created_at: new Date(r.created_at).toISOString(),
      updated_at: new Date(r.updated_at).toISOString(),
    };
  });
}

/** One record, or not found. */
export async function readRecord(db: Sql, w: string, type: ObjectType, id: string) {
  const row = (await db.query<RecordRow>(`${RECORD_SELECT} WHERE r.workspace_id=$1 AND r.object_type_id=$2 AND r.id=$3`, [w, type.id, id])).rows[0];
  assert(row, "NOT_FOUND", `No such ${type.name.toLowerCase()}.`, 404);
  return (await recordsOut(db, w, type, [row]))[0];
}

/** A page of a type's records, by id; filtered by your id for one, or by what they refer to. */
export async function listRecords(db: Sql, w: string, type: ObjectType, f: { externalId?: string; contactId?: string; companyId?: string; conversationId?: string; after?: string; limit: number }) {
  const values: unknown[] = [w, type.id];
  const where = ["r.workspace_id=$1", "r.object_type_id=$2"];
  if (f.externalId) where.push(`r.external_id=$${values.push(f.externalId)}`);
  const linked = (target: Target, ids: string[]) =>
    where.push(`EXISTS (SELECT 1 FROM object_record_links l WHERE l.workspace_id=r.workspace_id AND l.record_id=r.id AND l.target='${target}' AND l.target_id=ANY($${values.push(ids)}::text[]))`);
  // A contact's records include those of the contacts merged into it.
  if (f.contactId) linked("contact", await familyOf(db, w, f.contactId));
  if (f.companyId) linked("company", [f.companyId]);
  if (f.conversationId) linked("conversation", [f.conversationId]);
  if (f.after) where.push(`r.id>$${values.push(f.after)}`);
  const rows = (await db.query<RecordRow>(`${RECORD_SELECT} WHERE ${where.join(" AND ")} ORDER BY r.id LIMIT ${f.limit + 1}`, values)).rows;
  const page = rows.slice(0, f.limit);
  return { records: await recordsOut(db, w, type, page), next: rows.length > f.limit ? page.at(-1)!.id : null };
}
/** A contact and every contact merged into it. */
async function familyOf(db: Sql, w: string, contactId: string) {
  const live = await resolveContact(db, w, contactId);
  return (
    await db.query<{ id: string }>(
      "WITH RECURSIVE family AS (SELECT id FROM contacts WHERE workspace_id=$1 AND id=$2 UNION SELECT k.id FROM contacts k JOIN family f ON k.merged_into_contact_id=f.id WHERE k.workspace_id=$1) SELECT id FROM family",
      [w, live],
    )
  ).rows.map((r) => r.id);
}

/**
 * A record created, or updated if its type has one with this `external_id` (so syncs are safe to
 * repeat). `attributes` are typed by the type's fields (`null` clears one; a name it hasn't is
 * refused). `references` set reference fields by name: a contact, company or conversation by
 * Relay's id, another type's record by your id for it; a "one" field takes one id or null, a
 * "many" field a list (replacing what it held). What isn't named is left as it is.
 */
export async function upsertRecord(db: Sql, w: string, type: ObjectType, body: { external_id?: unknown; attributes?: unknown; references?: unknown }) {
  const externalId = typeof body.external_id === "string" && body.external_id.trim() && body.external_id.length <= 200 ? body.external_id.trim() : invalid("external_id", "Give external_id: your id for the record, up to 200 characters.");
  const attributes = (body.attributes ?? {}) as Record<string, unknown>;
  if (typeof attributes !== "object" || Array.isArray(attributes)) invalid("attributes", "attributes is an object of field names and values.");
  const references = (body.references ?? {}) as Record<string, unknown>;
  if (typeof references !== "object" || Array.isArray(references)) invalid("references", "references is an object of reference field names and ids.");
  // Every reference checked before anything is written.
  const planned: { fieldId: string; target: Target; ids: string[] }[] = [];
  for (const [name, raw] of Object.entries(references)) {
    const f = type.references.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!f) invalid(`references.${name}`, `${type.name} has no reference field called ${name}.`);
    if (f!.archived) invalid(`references.${name}`, `${f!.name} is archived, so nothing writes it any more.`);
    const list = raw === null ? [] : f!.cardinality === "one" ? (typeof raw === "string" ? [raw] : invalid(`references.${name}`, `${f!.name} refers to one: give an id or null.`)) : Array.isArray(raw) ? raw : invalid(`references.${name}`, `${f!.name} refers to many: give a list of ids.`);
    if (list.length > MAX_LINKS) invalid(`references.${name}`, `${f!.name} holds up to ${MAX_LINKS}.`);
    if (list.some((x) => typeof x !== "string" || !x || x.length > 200)) invalid(`references.${name}`, `${f!.name}'s ids are text.`);
    planned.push({ fieldId: f!.id, target: f!.target, ids: await resolveTargets(db, w, f!, [...new Set(list as string[])], `references.${name}`) });
  }
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`${w}:object:${type.id}:${externalId}`]);
  let id = (await db.query<{ id: string }>("SELECT id FROM object_records WHERE workspace_id=$1 AND object_type_id=$2 AND external_id=$3", [w, type.id, externalId])).rows[0]?.id;
  const created = !id;
  if (!id) {
    id = crypto.randomUUID();
    await db.query("INSERT INTO object_records(workspace_id,id,object_type_id,external_id) VALUES($1,$2,$3,$4)", [w, id, type.id, externalId]);
  }
  try {
    await setObjectAttributes(db, w, type.id, id, attributes);
  } catch (e) {
    // The API names a record's fields `attributes.<name>`.
    if (e instanceof DomainError && typeof (e.details as { field?: string })?.field === "string")
      throw new DomainError(e.code, e.message.replace(/^There's no field on this object attribute called (.+)\.$/, `${type.name} has no field called $1.`), e.status, {
        field: (e.details as { field: string }).field.replace(/^custom_attributes\./, "attributes."),
      });
    throw e;
  }
  for (const plan of planned) {
    await db.query("DELETE FROM object_record_links WHERE workspace_id=$1 AND record_id=$2 AND field_id=$3", [w, id, plan.fieldId]);
    for (const target of plan.ids)
      await db.query("INSERT INTO object_record_links(workspace_id,record_id,field_id,target,target_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [w, id, plan.fieldId, plan.target, target]);
  }
  await db.query("UPDATE object_records SET updated_at=now(),version=version+1 WHERE workspace_id=$1 AND id=$2", [w, id]);
  return { id, created };
}
/** The ids a reference field will hold: each target found in this workspace (a merged contact's survivor), or refused naming the field. */
async function resolveTargets(db: Sql, w: string, f: ObjectType["references"][number], ids: string[], field: string) {
  const out: string[] = [];
  for (const raw of ids) {
    if (f.target === "contact") {
      const found = (await db.query("SELECT 1 FROM contacts WHERE workspace_id=$1 AND id=$2", [w, raw])).rows.length;
      if (!found) invalid(field, `There's no contact ${raw}.`);
      out.push(await resolveContact(db, w, raw));
    } else if (f.target === "company") {
      if (!(await db.query("SELECT 1 FROM companies WHERE workspace_id=$1 AND id=$2", [w, raw])).rows.length) invalid(field, `There's no company ${raw}.`);
      out.push(raw);
    } else if (f.target === "conversation") {
      if (!(await db.query("SELECT 1 FROM conversations WHERE workspace_id=$1 AND id=$2", [w, raw])).rows.length) invalid(field, `There's no conversation ${raw}.`);
      out.push(raw);
    } else {
      const target = (
        await db.query<{ id: string }>("SELECT r.id FROM object_records r JOIN object_types t ON t.workspace_id=r.workspace_id AND t.id=r.object_type_id WHERE r.workspace_id=$1 AND t.key=$2 AND r.external_id=$3", [w, f.targetType, raw])
      ).rows[0];
      if (!target) invalid(field, `There's no ${f.targetType} with the id ${raw}: create it first.`);
      out.push(target!.id);
    }
  }
  return [...new Set(out)];
}

/** A record deleted, with its values and every reference to or from it; audited (its type and your id for it, never its values). */
export async function deleteRecord(db: Sql, w: string, type: ObjectType, id: string) {
  const r = (await db.query<{ external_id: string }>("SELECT external_id FROM object_records WHERE workspace_id=$1 AND object_type_id=$2 AND id=$3 FOR UPDATE", [w, type.id, id])).rows[0];
  assert(r, "NOT_FOUND", `No such ${type.name.toLowerCase()}.`, 404);
  await db.query("DELETE FROM object_record_links WHERE workspace_id=$1 AND (record_id=$2 OR (target='object' AND target_id=$2))", [w, id]);
  await deleteObjectRecordValues(db, w, [id]);
  await db.query("DELETE FROM object_records WHERE workspace_id=$1 AND id=$2", [w, id]);
  await recordAudit(db, w, "custom_object.record_deleted", { type: "custom_object", id, name: r.external_id }, { objectType: type.key });
  return { id, deleted: true };
}

/** A company's deletion takes the references to it (`server/companies.ts`); the records stay. */
export async function unlinkCompany(db: Sql, w: string, companyId: string) {
  await db.query("DELETE FROM object_record_links WHERE workspace_id=$1 AND target='company' AND target_id=$2", [w, companyId]);
}

/* ------------------------------------------------------------------------------------------ */
/* The inbox                                                                                   */
/* ------------------------------------------------------------------------------------------ */

/**
 * What the details sidebar shows (P3): the records that refer to the customer (or a contact merged
 * into them), their companies, or this conversation, by type, each with the field it's found
 * through; 10 per type at most, newest first.
 */
export async function objectsForSidebar(db: Sql, w: string, where: { contacts: string[]; companies: string[]; conversationId: string }) {
  if (!(await objectsOn(db, w))) return [];
  const schema = (await objectSchema(db, w)).filter((t) => !t.archived);
  if (!schema.length) return [];
  const rows = (
    await db.query<RecordRow & { field_id: string; total: number }>(
      `WITH hits AS (
         SELECT DISTINCT ON (l.record_id) l.record_id,l.field_id FROM object_record_links l
         WHERE l.workspace_id=$1 AND ((l.target='contact' AND l.target_id=ANY($2::text[])) OR (l.target='company' AND l.target_id=ANY($3::text[])) OR (l.target='conversation' AND l.target_id=$4))
         ORDER BY l.record_id,l.field_id
       ), ranked AS (
         SELECT h.record_id,h.field_id,r.object_type_id,row_number() OVER (PARTITION BY r.object_type_id ORDER BY r.updated_at DESC,r.id) AS n,count(*) OVER (PARTITION BY r.object_type_id)::int AS total
         FROM hits h JOIN object_records r ON r.workspace_id=$1 AND r.id=h.record_id
       )
       ${RECORD_SELECT.replace("FROM object_records r", "")},k.field_id,k.total FROM ranked k JOIN object_records r ON r.workspace_id=$1 AND r.id=k.record_id WHERE k.n<=10 ORDER BY r.updated_at DESC,r.id`,
      [w, where.contacts, where.companies, where.conversationId],
    )
  ).rows;
  return schema
    .map((t) => {
      const mine = rows.filter((r) => r.object_type_id === t.id);
      return {
        key: t.key,
        name: t.name,
        total: mine[0]?.total ?? 0,
        records: mine.map((r) => ({
          id: r.id,
          externalId: r.external_id,
          attributes: r.attributes ?? {},
          via: t.references.find((f) => f.id === r.field_id)?.name ?? "",
          updatedAt: new Date(r.updated_at).toISOString(),
        })),
      };
    })
    .filter((t) => t.records.length);
}

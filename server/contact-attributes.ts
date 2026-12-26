import { DomainError, type Sql } from "./db";

/**
 * A contact's custom data, as typed values (docs/PEOPLE_STEP1.md, phase 01 P1a), and a
 * company's (docs/PEOPLE_STEP2.md, P1b).
 *
 * Each value is a row in `contact_attribute_values`, apart from its definition in
 * `attribute_definitions` (owner `contact`), in the one typed column the definition's type picks,
 * and indexed per type so segments can filter at scale. A definition's name is the value's key in
 * the API, the messenger and workflows.
 *
 * **This module is the only writer.** Every source — the API, workflows, merges and their
 * reversal — writes through `setContactAttributes` or `replaceContactAttributes`, which keep
 * `contacts.profile` in step as a plain object of the same values. `profile` stays readable for
 * one release, for what still reads it (the analytical snapshots, reports, workflow facts and
 * exports); segments, the inbox sidebar and the API read the typed store
 * (`contactAttributesJson`). A test fails if anything else writes `profile`.
 */
export type ValueType = "string" | "integer" | "float" | "boolean" | "date" | "options" | "teammate";
type Definition = { id: string; name: string; value_type: ValueType; options: string[] | null; archived_at: Date | null; api_writes?: boolean; messenger_writes?: boolean; inbox_writes?: boolean };
/**
 * P4b1 (docs/PEOPLE_STEP8.md): who is writing. An attribute's protections say whether the API, the
 * messenger and the inbox may write it; anything else (workflows, merges and their reversal, the
 * demo seed) is the workspace's own and isn't bound (decision 26).
 */
export type WriteSource = "api" | "messenger" | "inbox";
const SOURCE_WORDS: Record<WriteSource, string> = { api: "the API", messenger: "the messenger", inbox: "the inbox" };
type Typed = { text_value: string | null; number_value: string | null; bool_value: boolean | null; date_value: string | null };

const KEY = /^[A-Za-z0-9_.-]{1,64}$/;
const refuse = (key: string, message: string): never => {
  throw new DomainError("INVALID_FIELD", message, 400, { field: `custom_attributes.${key}` });
};

/** A value as JSON, from its typed columns `v` — the one place a typed value becomes its JSON form. */
const VALUE_JSON = `CASE WHEN v.text_value IS NOT NULL THEN to_jsonb(v.text_value)
  WHEN v.number_value IS NOT NULL THEN to_jsonb(trim_scale(v.number_value))
  WHEN v.bool_value IS NOT NULL THEN to_jsonb(v.bool_value)
  ELSE to_jsonb(to_char(v.date_value AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) END`;
/** A value as text, the way segments' text rules read it: a number as JavaScript writes it, a boolean as true or false. */
export const VALUE_TEXT = `COALESCE(v.text_value, trim_scale(v.number_value)::text, v.bool_value::text,
  to_char(v.date_value AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`;

/**
 * P1b: companies' custom data is typed the same way, in `company_attribute_values` (owner
 * `company`), and written here too, so every typed value has the one writer.
 */
type Owner = "contact" | "company" | "object";
const OWNERS = {
  contact: { table: "contact_attribute_values", column: "contact_id", noun: "customer" },
  company: { table: "company_attribute_values", column: "company_id", noun: "company" },
  // P3: a custom object's records, their fields belonging to the record's type.
  object: { table: "object_record_values", column: "record_id", noun: "field on this object" },
} as const;

const attributesJson = (owner: Owner, alias: string) => `COALESCE((SELECT jsonb_object_agg(d.name, ${VALUE_JSON})
  FROM ${OWNERS[owner].table} v JOIN attribute_definitions d ON d.workspace_id=v.workspace_id AND d.id=v.attribute_id
  WHERE v.workspace_id=${alias}.workspace_id AND v.${OWNERS[owner].column}=${alias}.id AND d.archived_at IS NULL),'{}'::jsonb)`;
/**
 * SQL for a contact's values as one object (`{name: value}`), for a contact row aliased `alias`.
 * Archived attributes are left out, as they are everywhere a value is read.
 */
export const contactAttributesJson = (alias: string) => attributesJson("contact", alias);
/** The same for a company row aliased `alias` (P1b). */
export const companyAttributesJson = (alias: string) => attributesJson("company", alias);
/** The same for a custom object record aliased `alias` (P3). */
export const objectAttributesJson = (alias: string) => attributesJson("object", alias);

/** The type a first value implies, for an attribute defined by being written (as the API and workflows may). */
function inferred(value: unknown): ValueType {
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "float";
  return "string";
}

/** A value checked and put in its typed column, or refused in words that name what was wrong. */
export function typedValue(def: Pick<Definition, "name" | "value_type" | "options">, value: unknown): Typed {
  const none: Typed = { text_value: null, number_value: null, bool_value: null, date_value: null };
  const key = def.name;
  switch (def.value_type) {
    case "string": {
      if (!["string", "number", "boolean"].includes(typeof value)) return refuse(key, `${key} is text: give a string, number or boolean.`);
      const s = String(value);
      if (s.length > 255) return refuse(key, `${key} is up to 255 characters.`);
      return { ...none, text_value: s };
    }
    case "options": {
      const s = typeof value === "string" ? value : "";
      if (!(def.options ?? []).includes(s)) return refuse(key, `${key} is one of: ${(def.options ?? []).join(", ")}.`);
      return { ...none, text_value: s };
    }
    case "integer":
    case "float": {
      const n = typeof value === "number" ? value : typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : NaN;
      if (!Number.isFinite(n)) return refuse(key, `${key} is a number.`);
      if (def.value_type === "integer" && !Number.isInteger(n)) return refuse(key, `${key} is a whole number.`);
      return { ...none, number_value: String(n) };
    }
    case "boolean": {
      const b = value === true || value === "true" ? true : value === false || value === "false" ? false : null;
      if (b === null) return refuse(key, `${key} is true or false.`);
      return { ...none, bool_value: b };
    }
    case "date": {
      // An ISO date or date-time, or Unix seconds (as Intercom's API sends dates).
      const t = typeof value === "number" ? value * 1000 : typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) ? Date.parse(value) : NaN;
      if (!Number.isFinite(t)) return refuse(key, `${key} is a date (ISO 8601, or Unix seconds).`);
      return { ...none, date_value: new Date(t).toISOString() };
    }
    case "teammate": {
      // P4b2: a teammate's id. Whether they're a current teammate is the writer's to check
      // (`currentTeammate`), since this is pure.
      if (typeof value !== "string" || !/^[A-Za-z0-9_.:@-]{1,128}$/.test(value)) return refuse(key, `${key} is a teammate: give their id.`);
      return { ...none, text_value: value };
    }
  }
  return refuse(key, `${key} has a type Relay doesn't know.`);
}

/**
 * P4b2 (docs/PEOPLE_STEP9.md, decision 23): a teammate attribute is set only to a current teammate of
 * this workspace. Checked when it's written, never after: one who leaves stays as the value until
 * it's changed. The conversation attribute writer (`command`) asks this too.
 */
export async function currentTeammate(db: Sql, w: string, name: string, id: string, field: string) {
  const found = (await db.query("SELECT 1 FROM teammates WHERE workspace_id=$1 AND id=$2", [w, id])).rows.length > 0;
  if (!found) throw new DomainError("INVALID_FIELD", `${name} is a teammate, and there's no teammate ${id} here.`, 400, { field });
}

async function definitionOf(db: Sql, w: string, owner: Owner, key: string, typeId: string | null = null) {
  return (
    await db.query<Definition>(
      "SELECT id,name,value_type,options,archived_at,api_writes,messenger_writes,inbox_writes FROM attribute_definitions WHERE workspace_id=$1 AND owner_type=$2 AND lower(name)=lower($3) AND object_type_id IS NOT DISTINCT FROM $4",
      [w, owner, key, typeId],
    )
  ).rows[0];
}

/**
 * Sets some of a contact's values; `null` clears one. A key with no definition is defined by its
 * first value when `define` is on (the API and workflows), and refused otherwise. An archived
 * attribute is refused: archived means nothing writes it any more.
 */
export async function setContactAttributes(db: Sql, w: string, contactId: string, values: Record<string, unknown>, opts: { define: boolean; source?: WriteSource }) {
  await setValues(db, w, "contact", contactId, values, opts);
  await syncProfile(db, w, contactId);
}

/** Sets some of a company's values, as `setContactAttributes` does a contact's (P1b). */
export async function setCompanyAttributes(db: Sql, w: string, companyId: string, values: Record<string, unknown>, opts: { define: boolean; source?: WriteSource }) {
  await setValues(db, w, "company", companyId, values, opts);
}

/**
 * Sets some of a custom object record's values (P3). Its fields are its type's, declared in
 * Settings: a name the type hasn't is refused, never defined by being written.
 */
export async function setObjectAttributes(db: Sql, w: string, typeId: string, recordId: string, values: Record<string, unknown>) {
  await setValues(db, w, "object", recordId, values, { define: false, typeId });
}
/** A record's values go with it when it's deleted (P3). */
export async function deleteObjectRecordValues(db: Sql, w: string, recordIds: string[]) {
  await db.query("DELETE FROM object_record_values WHERE workspace_id=$1 AND record_id=ANY($2::text[])", [w, recordIds]);
}

async function setValues(db: Sql, w: string, owner: Owner, ownerId: string, values: Record<string, unknown>, opts: { define: boolean; typeId?: string; source?: WriteSource }) {
  const { table, column, noun } = OWNERS[owner];
  for (const [key, raw] of Object.entries(values)) {
    if (!KEY.test(key)) refuse(key, "Names are letters, digits, dots, dashes and underscores, up to 64.");
    let def = await definitionOf(db, w, owner, key, opts.typeId ?? null);
    if (def?.archived_at) refuse(key, `${def.name} is archived, so nothing writes it any more.`);
    // P4b1: its protections, for the API, the messenger and the inbox.
    if (def && opts.source && def[`${opts.source}_writes`] === false)
      throw new DomainError("ATTRIBUTE_PROTECTED", `${def.name} is protected: ${SOURCE_WORDS[opts.source]} can't change it.`, 400, { field: `custom_attributes.${key}` });
    if (raw === null || raw === undefined) {
      if (def) await db.query(`DELETE FROM ${table} WHERE workspace_id=$1 AND ${column}=$2 AND attribute_id=$3`, [w, ownerId, def.id]);
      continue;
    }
    if (!def) {
      if (!opts.define) refuse(key, `There's no ${noun} attribute called ${key}.`);
      const id = crypto.randomUUID();
      await db.query("INSERT INTO attribute_definitions(workspace_id,id,name,owner_type,value_type) VALUES($1,$2,$3,$4,$5)", [w, id, key, owner, inferred(raw)]);
      def = (await definitionOf(db, w, owner, key))!;
    }
    const t = typedValue(def, raw);
    if (def.value_type === "teammate") await currentTeammate(db, w, def.name, t.text_value!, `custom_attributes.${key}`);
    await db.query(
      `INSERT INTO ${table}(workspace_id,${column},attribute_id,text_value,number_value,bool_value,date_value) VALUES($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT(workspace_id,${column},attribute_id) DO UPDATE SET text_value=excluded.text_value,number_value=excluded.number_value,
         bool_value=excluded.bool_value,date_value=excluded.date_value,updated_at=now()`,
      [w, ownerId, def.id, t.text_value, t.number_value, t.bool_value, t.date_value],
    );
  }
}

/** All of a contact's values replaced by `values` (a merge's reversal puts back what was there). */
export async function replaceContactAttributes(db: Sql, w: string, contactId: string, values: Record<string, unknown>) {
  await db.query("DELETE FROM contact_attribute_values WHERE workspace_id=$1 AND contact_id=$2", [w, contactId]);
  const scalars = Object.fromEntries(Object.entries(values ?? {}).filter(([k, v]) => KEY.test(k) && ["string", "number", "boolean"].includes(typeof v)));
  await setContactAttributes(db, w, contactId, scalars, { define: true });
}

/**
 * A merge's values: the survivor keeps its own, and gains the loser's where it has none (the
 * survivor's always win, false and 0 and empty text included). The loser keeps its rows, so a
 * reversal finds them as they were.
 */
export async function mergeContactAttributes(db: Sql, w: string, loserId: string, survivorId: string) {
  await db.query(
    `INSERT INTO contact_attribute_values(workspace_id,contact_id,attribute_id,text_value,number_value,bool_value,date_value)
     SELECT workspace_id,$3,attribute_id,text_value,number_value,bool_value,date_value FROM contact_attribute_values
     WHERE workspace_id=$1 AND contact_id=$2 ON CONFLICT DO NOTHING`,
    [w, loserId, survivorId],
  );
  await syncProfile(db, w, survivorId);
}

/** O4d: what a merge gave the survivor (`names`), taken away again where it's still the loser's value. */
export async function unmergeContactAttributes(db: Sql, w: string, loserId: string, survivorId: string, names: string[]) {
  if (!names.length) return;
  await db.query(
    `DELETE FROM contact_attribute_values s USING contact_attribute_values l, attribute_definitions d
     WHERE s.workspace_id=$1 AND s.contact_id=$3 AND l.workspace_id=$1 AND l.contact_id=$2 AND l.attribute_id=s.attribute_id AND d.workspace_id=$1 AND d.id=s.attribute_id AND d.name=ANY($4::text[])
      AND (s.text_value,s.number_value,s.bool_value,s.date_value) IS NOT DISTINCT FROM (l.text_value,l.number_value,l.bool_value,l.date_value)`,
    [w, loserId, survivorId, names],
  );
  await syncProfile(db, w, survivorId);
}

/** `contacts.profile` rewritten from the typed values: kept readable for one release (see above). */
async function syncProfile(db: Sql, w: string, contactId: string) {
  await db.query(`UPDATE contacts c SET profile=${contactAttributesJson("c")} WHERE c.workspace_id=$1 AND c.id=$2`, [w, contactId]);
}

/** Each contact's values (`{name: value}`), for several contacts at once. */
export async function readContactAttributes(db: Sql, w: string, contactIds: string[]) {
  const rows = (
    await db.query<{ id: string; values: Record<string, unknown> }>(`SELECT c.id,${contactAttributesJson("c")} AS values FROM contacts c WHERE c.workspace_id=$1 AND c.id=ANY($2::text[])`, [
      w,
      contactIds,
    ])
  ).rows;
  return Object.fromEntries(rows.map((r) => [r.id, r.values])) as Record<string, Record<string, unknown>>;
}

/** A company's values go with it when it's deleted (P1b). */
export async function deleteCompanyAttributes(db: Sql, w: string, companyId: string) {
  await db.query("DELETE FROM company_attribute_values WHERE workspace_id=$1 AND company_id=$2", [w, companyId]);
}

/**
 * P4b1: the signed identity token's `attributes` claim, for a verified user (decision 22). Each
 * value is written only to an attribute that exists, isn't archived and lets the messenger write
 * it (off by default for every attribute); anything else is skipped, never defined, and a value
 * that doesn't fit its type is skipped too. Returns the names written.
 */
export async function applyMessengerAttributes(db: Sql, w: string, contactId: string, claim: unknown) {
  if (!claim || typeof claim !== "object" || Array.isArray(claim)) return [];
  const written: string[] = [];
  for (const [key, value] of Object.entries(claim as Record<string, unknown>).slice(0, 50)) {
    if (!KEY.test(key)) continue;
    const def = await definitionOf(db, w, "contact", key);
    if (!def || def.archived_at || !def.messenger_writes) continue;
    try {
      typedValue(def, value);
    } catch {
      continue;
    }
    await setValues(db, w, "contact", contactId, { [def.name]: value }, { define: false, source: "messenger" });
    written.push(def.name);
  }
  if (written.length) await syncProfile(db, w, contactId);
  return written;
}

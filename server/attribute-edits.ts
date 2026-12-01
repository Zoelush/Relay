import { assert, DomainError, once, type Sql } from "./db";
import { authorize } from "./policy";
import { resolveContact } from "./people";
import { setCompanyAttributes, setContactAttributes, type ValueType } from "./contact-attributes";
import { companyChanged } from "./companies";

/**
 * Inline editing of a customer's and their companies' attributes in the details panel
 * (docs/PEOPLE_STEP8.md, phase 01 P4b1), as the inbox: each attribute only where its inbox switch is
 * on (decision 25), through the one writer, which refuses otherwise. For who may see personal data,
 * as the panel's details are.
 */
export type EditableAttribute = { id: string; name: string; valueType: ValueType; options: string[]; value: unknown; editable: boolean };

/** Every live attribute of an owner, with a row's values and whether the inbox may write each. */
export async function attributeFields(db: Sql, w: string, owner: "contact" | "company", values: Record<string, unknown>): Promise<EditableAttribute[]> {
  const defs = (
    await db.query<{ id: string; name: string; value_type: ValueType; options: string[] | null; inbox_writes: boolean }>(
      "SELECT id,name,value_type,options,inbox_writes FROM attribute_definitions WHERE workspace_id=$1 AND owner_type=$2 AND archived_at IS NULL ORDER BY lower(name),id LIMIT 50",
      [w, owner],
    )
  ).rows;
  return defs.map((d) => ({ id: d.id, name: d.name, valueType: d.value_type, options: d.options ?? [], value: values[d.name] ?? null, editable: d.inbox_writes }));
}

/** A teammate sets (or, with null, clears) one of a customer's or one of their companies' attributes. */
export async function editAttribute(db: Sql, w: string, principal: string, key: string, p: Record<string, unknown>) {
  await authorize(db, w, principal, "contacts.personal_data");
  const name = String(p.name ?? "");
  assert(name, "INVALID_REQUEST", "Name the attribute.", 400);
  return once(db, w, "attribute-edit:" + principal, key, p, async () => {
    if (p.companyId) {
      const companyId = String(p.companyId);
      assert((await db.query("SELECT 1 FROM companies WHERE workspace_id=$1 AND id=$2", [w, companyId])).rows.length, "NOT_FOUND", "No such company.", 404);
      await setCompanyAttributes(db, w, companyId, { [name]: p.value ?? null }, { define: false, source: "inbox" });
      await companyChanged(db, w, companyId);
      return { saved: true };
    }
    if (!p.contactId) throw new DomainError("INVALID_REQUEST", "Choose the customer or company.", 400);
    const contactId = await resolveContact(db, w, String(p.contactId));
    await setContactAttributes(db, w, contactId, { [name]: p.value ?? null }, { define: false, source: "inbox" });
    await db.query("UPDATE contacts SET version=version+1 WHERE workspace_id=$1 AND id=$2", [w, contactId]);
    return { saved: true };
  });
}

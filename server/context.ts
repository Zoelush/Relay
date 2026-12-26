import { contactAttributesJson } from "./contact-attributes";
import type { Sql } from "./db";
import { ticketContext } from "./tickets";
import { slaContext } from "./sla";
import { authorize, can, scopeSql } from "./policy";
import { access, conversation } from "./conversations";
import { resolveContact } from "./people";
import { recordContactView } from "./audit";
import { companiesOf } from "./companies";
import { objectsForSidebar } from "./custom-objects";
import { attributeFields, withTeammates } from "./attribute-edits";
import { companyTagsOf, contactTagsOf } from "./people-tags";
import { recognitionOf } from "./recognition";

/** Recent conversations shown for the customer, besides the open one. */
const RECENT_LIMIT = 5;

/**
 * Everything the context sidebar shows for a conversation: the customer (resolved through
 * merges), participants, the customer's other recent conversations and conversation attributes.
 * Apps' cards (Canvas, phase 15 D5) are loaded by the sidebar on their own (`server/canvas.ts`).
 * Personal data (names, emails, phones, external id, profile) is included only for teammates with `contacts.personal_data`; customer type, times and timezone always are.
 */
export async function conversationContext(
  db: Sql,
  w: string,
  principal: string,
  conversationId: string,
) {
  const me = await authorize(db, w, principal, "conversations.read");
  const c = await conversation(db, w, conversationId);
  await access(db, w, c, { type: "teammate", principal });
  const personal = await can(db, w, principal, "contacts.personal_data");
  const mapped = c.primary_identity_id
    ? (
        await db.query<{ contact_id: string }>(
          "SELECT contact_id FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2",
          [w, c.primary_identity_id],
        )
      ).rows[0]?.contact_id
    : undefined;
  const contactId = mapped ? await resolveContact(db, w, mapped) : undefined;
  const contact = contactId
    ? (
        await db.query<{
          id: string;
          role: string;
          name: string;
          external_id: string | null;
          profile: Record<string, unknown>;
          first_seen_at: string;
          last_seen_at: string;
          signed_up_at: string | null;
          origin_timezone: string | null;
          global_unsubscribe: boolean;
          blocked_at: string | null;
        }>(
          // P1a: the sidebar reads custom attributes from the typed store.
          `SELECT c.id,c.role,c.name,c.external_id,${contactAttributesJson("c")} AS profile,c.first_seen_at,c.last_seen_at,c.signed_up_at,c.origin_timezone,c.global_unsubscribe,c.blocked_at
           FROM contacts c WHERE c.workspace_id=$1 AND c.id=$2`,
          [w, contactId],
        )
      ).rows[0]
    : undefined;
  // Phase 16 C1: a teammate opened this customer's record (once an hour in the audit log).
  if (contact) await recordContactView(db, w, contact.id, { where: "inbox", personalData: personal, conversationId: c.id });
  // The customer's whole merged family: the surviving contact and every contact merged into it.
  const family = contact
    ? (
        await db.query<{ id: string }>(
          `WITH RECURSIVE family AS (SELECT id FROM contacts WHERE workspace_id=$1 AND id=$2
          UNION SELECT k.id FROM contacts k JOIN family f ON k.merged_into_contact_id=f.id WHERE k.workspace_id=$1)
          SELECT id FROM family`,
          [w, contact.id],
        )
      ).rows.map((r) => r.id)
    : [];
  const list = async (
    table: "contact_emails" | "contact_phones",
    column: "email" | "phone",
  ) =>
    personal && family.length
      ? (
          await db.query<{ value: string; verified: boolean }>(
            `SELECT DISTINCT ${column} AS value,verified FROM ${table} WHERE workspace_id=$1 AND contact_id=ANY($2::text[]) ORDER BY verified DESC,value`,
            [w, family],
          )
        ).rows
      : [];
  // Phase 16 C2: only the customer's conversations this teammate's role may see.
  const scoped: unknown[] = [w, family, c.id, RECENT_LIMIT];
  const scope = scopeSql(me, "c", scoped);
  const recent = family.length
    ? (
        await db.query(
          `SELECT DISTINCT c.id,c.title,c.status,c.updated_at AS "updatedAt" FROM conversations c
          JOIN identity_contact_mappings m ON m.workspace_id=c.workspace_id AND m.identity_id=c.primary_identity_id
          WHERE c.workspace_id=$1 AND m.contact_id=ANY($2::text[]) AND c.id<>$3 AND c.merged_into_id IS NULL AND ${scope}
          ORDER BY c.updated_at DESC,c.id LIMIT $4`,
          scoped,
        )
      ).rows
    : [];
  const participants = (
    await db.query<{
      contact_id: string | null;
      name: string | null;
      role: string | null;
    }>(
      `SELECT m.contact_id,k.name,k.role FROM conversation_participants p
      LEFT JOIN identity_contact_mappings m ON m.workspace_id=p.workspace_id AND m.identity_id=p.identity_id
      LEFT JOIN contacts k ON k.workspace_id=m.workspace_id AND k.id=m.contact_id
      WHERE p.workspace_id=$1 AND p.conversation_id=$2 ORDER BY k.name NULLS LAST,m.contact_id`,
      [w, c.id],
    )
  ).rows.map((p) => ({
    role: p.role ?? "visitor",
    ...(personal ? { name: p.name ?? "" } : {}),
  }));
  const attributes = await withTeammates(db, w, (
    await db.query<{
      id: string;
      name: string;
      value_type: string;
      options: string[] | null;
    }>(
      // Ticket fields are shown with the ticket, not with the general attributes.
      "SELECT id,name,value_type,options FROM attribute_definitions a WHERE workspace_id=$1 AND owner_type='conversation' AND archived_at IS NULL AND NOT EXISTS(SELECT 1 FROM ticket_type_attributes f WHERE f.workspace_id=a.workspace_id AND f.attribute_id=a.id) ORDER BY name,id",
      [w],
    )
  ).rows.map((a) => ({
    id: a.id,
    name: a.name,
    valueType: a.value_type,
    options: a.options ?? [],
    value: (c.attributes as Record<string, unknown>)[a.id] ?? null,
  })));
  // P3: the custom object records that refer to the customer (or a contact merged into them), their
  // companies, or this conversation — personal data, like the rest of the customer block.
  const customObjects =
    personal && contact
      ? await objectsForSidebar(db, w, {
          contacts: family,
          companies: (await companiesOf(db, w, [contact.id]))[contact.id].map((m) => m.id),
          conversationId: c.id,
        })
      : undefined;
  return {
    personalData: personal,
    customer: contact
      ? {
          id: contact.id,
          role: contact.role,
          firstSeenAt: contact.first_seen_at,
          lastSeenAt: contact.last_seen_at,
          signedUpAt: contact.signed_up_at,
          timezone: contact.origin_timezone,
          unsubscribed: contact.global_unsubscribe,
          // P4a: whether they're blocked, and whether this teammate may block or unblock them.
          blocked: contact.blocked_at !== null,
          canBlock: await can(db, w, principal, "conversations.manage"),
          ...(personal
            ? {
                name: contact.name,
                externalId: contact.external_id,
                emails: await list("contact_emails", "email"),
                phones: await list("contact_phones", "phone"),
                // O4d: whom the email this visitor came from was sent to, for a teammate to say if it's them.
                recognition: await recognitionOf(db, w, principal, c.primary_identity_id, contact.id),
                // P1a: their custom data, from the typed store — personal data, like the rest of this block.
                customAttributes: contact.profile,
                // P4b1: every customer attribute, with whether the inbox may edit it.
                attributeFields: await attributeFields(db, w, "contact", contact.profile),
                // P1c: their tags.
                tags: (await contactTagsOf(db, w, [contact.id]))[contact.id],
                // P1b: the companies they're in, with their role in each (P1c: and each one's tags).
                companies: (await companyContext(db, w, contact.id)).map((m) => ({
                  id: m.id,
                  companyId: m.company_id,
                  name: m.name,
                  plan: m.plan,
                  seats: m.seats,
                  monthlySpend: m.monthly_spend,
                  website: m.website,
                  customAttributes: m.custom_attributes,
                  people: m.contact_count,
                  role: m.role,
                  source: m.source,
                  tags: m.personTags,
                  attributeFields: m.fields,
                })),
              }
            : {}),
        }
      : null,
    participants,
    recent,
    attributes,
    ...(customObjects ? { customObjects } : {}),
    canEditAttributes: await can(db, w, principal, "conversations.manage"),
    tickets: await ticketContext(db, w, c),
    sla: await slaContext(db, w, c),
  };
}

/** P1b/P1c: a customer's companies, each with its tags (archived ones marked). */
async function companyContext(db: Sql, w: string, contactId: string) {
  const companies = (await companiesOf(db, w, [contactId]))[contactId];
  const tags = await companyTagsOf(db, w, companies.map((c) => c.id));
  const out = [];
  for (const c of companies) out.push({ ...c, personTags: tags[c.id] ?? [], fields: await attributeFields(db, w, "company", c.custom_attributes) });
  return out;
}

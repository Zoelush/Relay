# Finishing phase 01, P3: custom objects

Branch `feature/people-objects`. Plan: `docs/PEOPLE_PLAN.md` (decisions 15 to 19, of 1 December
2026). Migration `0111_custom_objects.sql`. Behind `custom_objects_v1`, off by default (on in the
local relay). A rollout flag only, not a plan feature: it's data your systems send through the API,
which every plan has.

## What changed

A workspace defines its own **kinds of record** — orders, subscriptions, shipments, policies — and
its systems send the records:

- **A type** (`object_types`) has a key that names it in the API (`order`, fixed once made), a name
  and a description; it's archived, never deleted.
- **Its typed fields** are attribute definitions with owner `object` (which 0002 reserved), each
  belonging to its type: text, whole number, number, yes or no, date, or a list of options. Values
  are typed exactly as contacts' and companies' are (`object_record_values`), written by the same
  one writer (`setObjectAttributes` in `server/contact-attributes.ts`).
- **Its reference fields** (decision 15, as Intercom's) point at a contact, a company, a
  conversation or another type's records, holding **one** or **many** (`object_reference_fields`,
  values in `object_record_links`, looked up both ways).
- A field's name is unique within its type (typed and reference alike), whatever its case; a type
  has up to 50 fields and 20 reference fields, a workspace up to 20 types, a "many" field up to 100.

## Who writes what

- **Types and fields:** Settings › Custom objects (who manages the workspace). Both are audited.
- **Records** (decision 16): only the API. `POST /custom_objects/{type}/records` creates a record,
  or updates the one with that `external_id`, so syncs are safe to repeat. `attributes` are typed
  by the type's fields and refused in words naming the field (`attributes.total`), and a name the
  type hasn't is refused, never defined by being written. `references` set reference fields by name:
  a contact, company or conversation by Relay's id (a merged contact becomes the one it joined),
  another type's record by your id for it; a "one" field takes an id or null, a "many" field a
  list, replacing what it held. Every reference is checked before anything is written.
- `GET /custom_objects` lists the types; `GET /custom_objects/{type}/records` lists records — all,
  by `external_id`, or those referring to a contact (and contacts merged into it), a company or a
  conversation; `GET` and `DELETE /custom_objects/{type}/records/{id}`. An archived type's records
  are read, never written.
- **Teammates read records** in the inbox's details panel: a **Records** section with every record
  that refers to the customer (or a contact merged into them), their companies or this
  conversation, by type (10 each, newest first), each with its fields and the reference it was
  found through. Like the rest of the customer's details, only for who may see personal data.

## Deleting (decisions 18 and 19)

- **A record** can be deleted through the API: its values and every reference to or from it go, and
  the audit log records its type and your id for it, never its values.
- **A company's** deletion takes the references to it; the records stay.
- **Erasing a person** deletes the records that refer to them (taken as the privacy-preserving
  reading: a record pointing at a person is about them), every reference to or from those records,
  and references to their conversations from records that stay.
- Types and fields are archived, never deleted.

## Not in this step

Segment and workflow rules on custom objects (decision 17): segments still refuse a
`custom_object.*` rule, now saying they come later. No webhooks for records yet.

## Checks

- **`tests/custom-objects.test.ts`:** off by default; types made, a bad or taken key refused, fields
  of each kind, a name taken in another case refused, a field archived, only who manages the
  workspace; the API's types with their references; records created and updated by `external_id`
  (kept, cleared, a list replaced); eight refusals naming the field, none half-writing a record; an
  unknown type; lookups by contact (a merged one's included), company and conversation; the sidebar
  (through which reference, and nothing for a role without personal data); deleting a record (its
  references and the audit entry), a company, an archived type refused for writing but read;
  erasure taking a person's records and references to them; another workspace; one writer.
- **`tests/browser/custom-objects.spec.ts`:** the demo's Order type in Settings; a taken key
  refused in words; a Subscription type made with a list field and a reference; a record written
  through the API and one with a value its field doesn't allow refused naming the field; Ada's
  orders and subscription in her conversation's sidebar, and nothing of the refused one.
- **Updated:** the erasure, copy and audit registries, the route-policy table, the segment refusal.
- **Typecheck, eslint, `npm test`, `npm run test:postgres`, `npm run test:e2e`.**

## What's next

**P4:** the remaining audit items — blocked contacts, attribute write sources, the teammate
attribute type, tags on articles and outbound messages, and the merge and isolation proofs.

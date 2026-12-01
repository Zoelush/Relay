# Finishing phase 01, P4b1: attribute protections

Branch `feature/people-protections`. Plan: `docs/PEOPLE_PLAN.md` (decisions 22 and 24 to 27).
Migration `0113_attribute_protections.sql`.

## What changed

Every customer, company and conversation attribute now says **who may write it**: the API, the
messenger and the inbox (`attribute_definitions.api_writes`, `messenger_writes`, `inbox_writes`).
Every attribute keeps what could write it before: the API and the inbox may, the messenger may not.
Changes are audited (0081's trigger on attribute definitions).

- **The API** (`POST`/`PATCH /contacts`, `POST`/`PATCH /companies`) is refused for a protected
  attribute — setting or clearing it — in words naming it: *"plan is protected: the API can't change
  it."* (`ATTRIBUTE_PROTECTED`, field `custom_attributes.plan`). Others in the same request are
  refused with it, so nothing is half-written. `GET /data_attributes` lists company attributes too,
  each with `writable_by`.
- **The messenger** (decision 22) writes a customer's attributes only through the signed identity
  token's `attributes` claim, and only to an attribute whose messenger switch is on (off by default
  for every attribute). It never defines one; a value that doesn't fit its type is skipped; an HMAC
  proof or an unsigned field never writes anything. Companies' attributes are never the messenger's.
- **The inbox** (decision 25): the details panel lists every customer attribute and each company's,
  and edits one in place where its inbox switch is on — a click turns its value into a field (a
  list for options and yes-or-no), Enter or leaving it saves, Escape cancels, a refusal is said
  beside it and the value goes back. One the inbox may not write is shown, not editable. For who
  may see personal data. A conversation attribute whose inbox switch is off can't be set by a
  teammate either.
- **Workflows aren't bound** (decision 26): they're the workspace's own automation, as are merges and
  their reversal.
- **Settings › Attributes** (decision 24) gains **Customer attributes** and **Company attributes**
  beside the conversation ones: each attribute's type and its switches (API, Messenger and Inbox for
  a customer's; API and Inbox for a company's), making new ones (their name is their key in the API)
  and archiving and restoring them. A conversation attribute gets its *Teammates can edit* switch.
  Switches show the choice at once and go back if it's refused.

## Checks

- **`tests/protections.test.ts`:** the defaults; Settings making, refusing a bad or taken name,
  refusing a messenger switch on a company attribute, protecting, and the audit entry; the API
  refused (setting and clearing, customers and companies) naming the attribute while the rest is
  written; the messenger's claim writing only where allowed, defining nothing, skipping a value that
  doesn't fit, and never from HMAC; the details panel's fields with their switches; inline edits
  allowed, protected, mistyped, unknown, on a company, and refused to a role without personal data; a
  conversation attribute's switch for teammates but not workflows; the workspace's own writes
  unbound; another workspace.
- **`tests/browser/protections.spec.ts`:** Settings lists Ada's attributes with their switches;
  seats protected from the inbox and plan from the API; a new list attribute made; the API refused
  for plan in words and writing the new one; plan edited in place in Ada's conversation; seats shown
  but not editable.
- **Updated:** the route-policy table.
- **Typecheck, eslint, `npm test`, `npm run test:postgres`, `npm run test:e2e`.**

## What's next

**P4b2:** the teammate attribute type (e.g. a customer's account owner), set by the API and the
inbox to a current teammate.

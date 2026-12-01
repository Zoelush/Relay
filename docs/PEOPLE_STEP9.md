# Finishing phase 01, P4b2: teammate attributes

Branch `feature/people-teammate-attributes`. Plan: `docs/PEOPLE_PLAN.md` (decisions 23 and 27).
Migration `0114_teammate_attributes.sql`.

## What changed

A customer's, a company's or a conversation's attribute can now be of the type **Teammate**, for
an account owner, a customer success manager or a reviewer (decision 23).

- **Stored as the teammate's id**, as text, in the typed text column of `contact_attribute_values`
  and `company_attribute_values`, or in `string_value` for a conversation. There's no foreign key,
  so **a teammate who leaves stays as the value until it's changed**. The panel says so (*"A
  teammate no longer here"*) and no longer offers them.
- **Checked when it's written, never after:** the value must be a current teammate of this
  workspace (`currentTeammate` in `server/contact-attributes.ts`). The typed writer asks it for
  customers and companies, and `command`'s `attribute_set` asks it for conversations. Anything else
  is refused, naming the attribute: *"account_owner is a teammate, and there's no teammate t-9 here."*
  (`INVALID_FIELD`, field `custom_attributes.account_owner`). A value that isn't an id gets *"…is a
  teammate: give their id."* Another workspace's teammate is refused the same way.
- **Set by the API and the inbox:**
  - The API sets one on contacts and companies (`custom_attributes`). `POST /data_attributes`
    accepts `value_type: "teammate"`, and `GET /data_attributes` reports it.
  - The details panel edits one in place with a picker of the workspace's teammates, by name: a
    customer's and their companies' (where the inbox switch is on), and a conversation's.
  - The conversation context sends the teammate list only with the fields of this type.
- **Never the messenger:** a teammate attribute has no Messenger switch in Settings. The switch is
  refused if asked for, and the database holds it (`attribute_definitions_teammate_check`). So the
  signed claim never writes one.
- **Not everywhere attributes go:**
  - Custom objects' fields don't have the type; the same database check holds that too.
  - A teammate attribute can't be a ticket field, because ticket fields can reach the customer's
    portal form. Settings doesn't offer it, and saving a ticket type refuses it.
  - The workflow builder doesn't offer conversation teammate attributes.
  - A workflow's customer-attribute step isn't bound (decision 26), but its value is checked the
    same way.
- **Segments** compare a teammate attribute as text, that is, by the teammate's id. A picker in the
  rules editor isn't part of this step.
- **Settings › Attributes** offers *Teammate* as a type for customer, company and conversation
  attributes.

Relay has no way yet for a teammate to leave a workspace: their row is kept. So "no longer here"
covers an id that isn't a teammate here at all. The unit test makes that case by taking the row away.

## Rollback

`db/rollback/0114_teammate_attributes.sql` turns each teammate attribute into text and keeps its
values (each a teammate's id) where they are. The earlier code reads them as text.

## Checks

- **`tests/teammate-attributes.test.ts`:**
  - Settings makes the type for customers, companies and conversations. The Messenger switch is
    refused, and the database check refuses it too. A custom object field of the type is refused.
    The API makes one.
  - The API sets a current teammate. It refuses an unknown id, another workspace's teammate and a
    number, naming the attribute and writing nothing. `GET /data_attributes` shows the type.
  - The messenger's claim never writes one.
  - The panel's fields carry the teammates by name, for customers and conversations, and no list
    for other types.
  - Inbox edits on a customer and a company are checked the same way.
  - A conversation's value is set, refused for another workspace's teammate or a list, and cleared.
  - A teammate who leaves stays as the value, isn't offered, and can't be set again, and the value
    can be cleared.
  - A ticket type refuses the attribute as a field.
  - Isolation from another workspace.
  - The rollback keeps the values as text.
- **`tests/browser/teammate-attributes.spec.ts`:**
  - Settings makes `account_owner` as a Teammate, with no Messenger switch.
  - The API sets it to the Support teammate, and is refused in words for someone who isn't a
    teammate, with nothing changed.
  - In Ada's conversation the panel shows "Support teammate", a teammate picks Grace, and the API
    reads Grace's id.
- **Typecheck, eslint, `npm test`, `npm run test:postgres`, `npm run test:e2e`.**

## What's next

**P4c:** tags on articles and outbound messages (decision 20).

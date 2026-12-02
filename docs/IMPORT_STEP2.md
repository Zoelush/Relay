# Phase 17, I2a: imported conversations

Branch `feature/import-conversations`. Plan: `docs/IMPORT_PLAN.md` (decisions 6 and 9 to 12).
Migration `0117_imported_conversations.sql`. Behind `import_v1`, as I1 is.

## What changed

An import now brings conversations after people: each one with every part, at its original time
and by its original author, ready for the team to carry on in Relay.

- **A new stage, `conversations`,** after contacts.
  - Intercom's list, 25 a step, then each conversation retrieved with `display_as=plaintext`.
  - Each is written by `importConversation` (`server/conversations.ts`), the one writer of
    imported conversations, which refuses unless the transaction is an import's. It's marked
    `imported_from = 'intercom'`.
- **Parts go through `append`** with their original time and an "imported" flag, so redaction, the
  search index and reporting's sources see them as any other part.
  - The flag skips what an imported part mustn't set off (decision 6): the link check and lookup,
    the workflow trigger and the delivery.
  - The conversation itself gets no Zoe, SLA clock, routing or unread marks.
  - Webhooks are already stopped by I1's `relay.importing`.
- **What becomes what:**
  - The opening message, and comments, are customer messages or teammate replies (an email's
    subject is kept). Notes are internal notes.
  - Assignments are assignment changes, and open, close and snooze parts are state changes, with
    the conversation's cycles following them.
  - The rating becomes a rating part and the conversation's rating.
  - Tags come too, except any archived in Relay.
  - Other kinds of part (attribute updates and the like) are skipped, each counted with its kind.
  - A message that's only attachments names them (*"(Attachment: receipt.pdf)"*); I2b re-hosts the
    files.
  - Intercom sends at most 500 parts; when it sent fewer than a conversation has, that's a conflict
    in the report.
- **Authors** (decisions 5 and 11):
  - A matched admin is the Relay teammate.
  - Any other admin is a former author (`intercom:<id>`, by name).
  - A bot is `intercom-bot:<id>`, named for it (*"Fin (Intercom)"*). It's never an AI reply, so it
    never counts as Zoe's.
  - Every imported teammate part is marked `imported`.
- **As Intercom had it** (decision 9): open, snoozed (until Intercom's time) or closed; priority;
  assigned to the matched teammate, otherwise unassigned. The last replies and the first response
  come from the parts.
- **Channels** (decision 10): an email conversation stays email where Relay's email channel is on,
  so a reply after the cutover goes by email. Chat is the messenger. Anything else arrives as
  messenger history, a conflict in the report. Only email is mapped so far: WhatsApp, SMS and
  social channels need verified addresses and consent that an import can't establish.
- **Reports:**
  - The snapshot reports use is taken as the conversation is inserted, dated by its original time.
  - Reporting's projection reads conversations changed since its watermark, which imported history
    is behind. So each page's conversations are named to `analytics.project`, which now also takes
    a list of ids.
- **The inbox** says *"Imported from Intercom"* beside the conversation's title. The timeline
  already names a reply's author from the part, so former teammates and bots show by name.
- **The Settings page** counts conversations, and messages, notes and changes, and says when it's
  reading conversations.
- **The stand-in** serves conversations in Intercom's shapes. Its made-up history includes:
  - chat, email and one channel Relay doesn't import;
  - a matched teammate, a former teammate and a bot;
  - notes, assignments, open, snoozed and closed conversations;
  - ratings, tags and priority;
  - an attachment-only message, a kind of part that isn't imported, and one conversation Intercom
    truncates.

  The local relay's own stand-in has 12 conversations.
- **Moved to I2b:** conversation attributes, which are typed like ticket fields, with tickets.

## Rollback

`db/rollback/0117_imported_conversations.sql` drops `imported_from`. The conversations stay, as
ordinary conversations.

## Checks

- **`tests/import-conversations.test.ts`**, against the stand-in with everything an imported
  conversation could set off turned on (Zoe, workflows, SLAs, routing, email, reports and a
  webhook):
  - A dry run counts 40 conversations and writes none.
  - **The import:**
    - every count accounted for, and the skipped kinds of part named;
    - one conversation in full: closed, rated, priority, tagged, and left unassigned because its
      assignee is a former teammate;
    - its original time, its first response, and its parts in order;
    - a former teammate's reply and a bot's, each by name;
    - a note that's internal and by the matched teammate;
    - the attachment-only message named, the closed cycle, and the truncation reported.
  - **States:** an open conversation assigned to the teammate; a snoozed one until Intercom's time.
  - **Channels:** an email kept as email with its subject; a Twitter conversation as reported
    messenger history.
  - **Search:** the conversation is searchable.
  - **Nothing set off:** no job but the import's and reporting's, and no deliveries, webhook events,
    SLA clocks, notifications, unread marks or workflow runs.
  - **Reports:** all 40 conversations in the analytical store, 32 closed, ratings counted.
  - **The rest:** a second import writes nothing; only an import writes one; another workspace; the
    rollback.
- **`tests/importer.test.ts`** (I1) still passes. Its guard now holds that only the importer *sets*
  `relay.importing`; `importConversation` reads it to refuse anyone else.
- **`tests/browser/importer.spec.ts`** adds I2a's happy path:
  - 12 conversations counted;
  - one opened in the inbox, still open and said to be imported;
  - its original reply (by the former teammate, by name) and its note shown.

  The wrong token is still its failure path.
- **Typecheck, eslint, `npm test`, `npm run test:postgres`, `npm run test:e2e`.**

## What's next

**I2b:**
- attachments re-hosted in Relay's storage, and scanned as uploads are;
- conversation attributes;
- tickets with their types and states.

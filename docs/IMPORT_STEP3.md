# Phase 17, I2b: imported attachments, conversation attributes and tickets

Branch `feature/import-tickets`. Plan: `docs/IMPORT_PLAN.md` (decisions 13 to 16). Behind
`import_v1`, as before.

No migration: I2b needed no schema change. Attachments, conversation attributes, ticket types,
tickets and ticket links already had their tables, and I1's id map holds the new kinds. I2a's
`imported_from` marks every conversation the importer writes, tickets' own included.

## What changed

- **Attachments** (decision 16):
  - **Re-hosting.** Each of Intercom's attachments is brought across as an upload is: only PNG,
    JPEG, PDF and plain text up to 10 MB.
    - It's downloaded through `safeFetch`: address checks, redirects checked, size-capped. A new
      `binary` option returns the bytes.
    - It must be the type Intercom says. Relay recognises the type from the bytes, as it does for
      uploads.
    - It's scanned, then stored as a clean object, with a preview for images. All of this happens
      before the page's transaction, so the file arrives already clean: there's no scan job, and no
      part appears late with today's time.
  - **In the conversation,** each file is an attachment part at its message's time (internal under
    a note). It's recorded as a clean upload: `customer_visible` from a customer or teammate, and
    `internal` under a note or on an internal ticket.
  - **Anything else** keeps its name in the message (*"(Attachment: notes.docx, virus.txt)"*), and
    the report says why:
    - a type Relay doesn't take;
    - over 10 MB;
    - contents that aren't the stated type;
    - the scan rejected it;
    - it couldn't be downloaded;
    - no storage.
  - **A dry run** only judges type and size.
  - **Storage:** the importer stores into the inbox's file storage (`storage` in its environment).
    Downloads reach only public addresses when deployed; tests and the local relay allow the
    stand-in's loopback host.
- **Conversation attributes** (decision 15):
  - Defined from Intercom's `/conversations/attributes` in the attributes stage:
    - text stays text;
    - integers and booleans keep their type;
    - decimals become numbers and datetimes dates;
    - lists become options.
  - Relationship and file attributes are skipped and reported.
  - One Relay already has is matched by name, ignoring case.
  - **Values** are written as `attribute_set` writes them; a value that doesn't fit is a conflict.
  - **Ticket fields** are conversation attributes too: matched or defined the same way.
- **Tickets** (decisions 13 and 14), a new stage after conversations:
  - **Reading:** Intercom's ticket search (its one read by POST), 25 per step, then each ticket in
    full.
  - **Ticket types** are matched by name. The rest are made with their states (each of its kind,
    named as Intercom names them, every state reachable from every other, since Intercom has no
    transitions) and their fields. A type is made only when a ticket uses it.
  - **States** map through the id map, or by name and kind, or by kind.
  - **A conversation Intercom converted** becomes its ticket, with no second copy. That's either
    the conversation already imported with the ticket's id, or one whose `ticket` field names it.
  - **A customer ticket of its own** is a conversation for its person, with:
    - its title;
    - its description as the first message;
    - its parts and files;
    - its state, assignee and fields.
  - **Back-office and tracker tickets** are internal conversations, with no customer. Every part is
    internal there.
  - **Links:** a customer ticket is linked to its tracker or back-office ticket as Intercom linked
    them, once both are here.
  - **Each ticket is numbered** as Relay numbers them. It's recorded as created by whoever started
    the run, at Intercom's time, with nothing told to the customer.
  - Tickets need Relay's `tickets_v1`; without it, they're skipped and reported.
- **Nothing set off:** no Zoe, workflow, SLA, delivery, notification or webhook, and no scan job.
- **The Settings page** counts conversation attributes, files, ticket types and tickets, and says
  when it's reading tickets.
- **The stand-in serves:**
  - conversation attributes (one of them a relationship);
  - conversations' attribute values (one that doesn't fit its type);
  - files at its own addresses: a PDF, a PNG, a Word document, the antivirus test file, a "PNG"
    that isn't one, and one over 10 MB;
  - ticket types and tickets, through the ticket search: a converted conversation, a customer
    ticket with a file, a tracker and a back-office ticket, with links between them.

  The local relay's own stand-in has the tickets too.

## Checks

- **`tests/import-tickets.test.ts`**, against the stand-in with Zoe, workflows, SLAs, tickets and
  reports on:
  - **A dry run** counts 4 tickets and writes no ticket or file.
  - **Files:**
    - a PNG and a PDF re-hosted clean, at their message's time;
    - a Word document, the test virus, a mislabelled PNG and a 20 MB PDF kept as names, each
      reason reported;
    - 4 files brought across and 4 not.
  - **Conversation attributes:**
    - matched (Relay's own *order number*) and defined, typed;
    - the relationship skipped;
    - values written, and a misfit reported.
  - **Ticket types:** made as customer, tracker and back-office, with four states by kind, every
    transition, and fields.
  - **Tickets:**
    - the converted conversation became its ticket, *Investigating*, with no copy;
    - a customer ticket with its description, file and reply, resolved and closed, with its field;
    - the tracker and back-office tickets internal with no customer, linked as in Intercom;
    - four numbered tickets.
  - **The rest:**
    - nothing set off, not even a scan job;
    - a second import writes nothing;
    - another workspace stays empty.
- **`tests/importer.test.ts`** (I1) now reads only people's and companies' attribute definitions.
- **`tests/import-conversations.test.ts`** (I2a) follows the stand-in's extra message.
- **`tests/browser/importer.spec.ts`** adds 4 tickets and 4 files in the run's counts, and the 4
  imported tickets in the database.
- **Typecheck, eslint, `npm test`, `npm run test:postgres`, `npm run test:e2e`.**

## What's next

**I3:**
- help center collections and articles across locales;
- macros;
- the cutover runbook;
- the 100,000-conversation acceptance run, timed.

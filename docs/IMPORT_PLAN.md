# Phase 17, part one: the Intercom importer

Phase 17 (`docs/BUILD_PHASES.md`) has four parts: scale and degradation, observability and
restore, migration importers, and the launch checklist. The cut list says to build the Intercom
importer "no matter what", so it goes first. The other three parts wait until they're asked for.

The goal: a team leaving Intercom brings its history without rewriting anything. That covers
people, companies, tags, attributes, conversations with every part, attachments, notes, tickets,
the help center and macros. The run is resumable and idempotent, checked first with a dry run,
and verified afterwards.

## Decisions (asked, 2 December 2026)

1. **Scope now: the importer only.** Scale and degradation, observability and restore, and the
   launch checklist wait until asked.
2. **Relay reads Intercom's REST API** with an access token the workspace gives it.
   - The token is sealed and never returned.
   - Calls go through `safeRequest`, aware of Intercom's rate limits, with progress shown.
   - Tests and local runs use a stand-in of Intercom's API seeded with made-up data, never a real
     Intercom workspace. Relay's own live Intercom account is never touched.
3. **Hosting-dependent work is local now, hosted later:** what can run and be measured locally is
   built; anything needing provisioned infrastructure gets a runbook and a named TODO.
4. **The 100,000-conversation acceptance run is its own script** (`npm run import:acceptance`, on a
   throwaway PostgreSQL 17, timed in the step doc), outside `npm test` and `npm run test:postgres`.
5. **Intercom's admins:**
   - An admin whose email matches a Relay teammate becomes that teammate.
   - Anyone else stays as a named former author on their old replies and notes. They get no
     account and no seat, and can't be assigned anything.
6. **Imported history sets off nothing:**
   - No messages, notifications, webhooks, workflows, Zoe, SLA clocks, outbound or routing.
   - It does reach the analytical store, so reports show the history.
7. **Existing people and companies are matched, and gaps filled:**
   - A person is matched by external id, then by a verified email; a company by its company id.
   - Attributes Relay hasn't got are filled in; Relay's own values are kept.
   - The dry run lists every match and conflict first.
8. **Three steps**, one pull request each (below).

## Decisions for I2 (asked, 2 December 2026)

9. **Open and snoozed conversations arrive as they were,** with the same assignee where they're a
   Relay teammate (otherwise unassigned). No routing or SLA clock starts for them; an SLA starts only
   on the next customer message in Relay.
10. **Each conversation keeps its own channel where Relay has it** (email stays email, so a reply
    after the cutover goes by email; chat is the messenger). A channel Relay hasn't set up, or doesn't
    have, arrives as messenger history, noted in the report.
11. **Intercom's bots' replies are kept as replies by a former author named for the bot** (for
    example "Fin (Intercom)"); they never count as Zoe's answers or resolutions.
12. **I2 is two steps:** I2a conversations (every part with its original time and author, notes,
    tags, attributes, state and assignee, without side effects, counted in reports); I2b attachments
    re-hosted and tickets.

## Decisions for I2b (asked, 2 December 2026)

13. **Ticket types are matched by name; the rest are created** with Intercom's states (each by its
    category: submitted, in progress, waiting on customer, resolved) and fields. Archived types come
    only if a ticket uses them.
14. **Back-office and tracker tickets come as Relay's internal tickets,** never visible to customers,
    and customer tickets are linked to their tracker as in Intercom.
15. **Conversation and ticket attributes Relay hasn't got are defined from Intercom's,** typed as
    Intercom's are (lists, numbers, dates); relationship and file attributes are skipped and
    reported.
16. **Attachments Relay doesn't take** (types other than PNG, JPEG, PDF and plain text, or over
    10 MB) **keep their name in the message and are listed in the report;** Relay's file rules stay
    as they are.

## Decisions for I3 (asked, 2 December 2026)

17. **Articles arrive as they were:** published ones published, drafts as drafts, in each language;
    old Intercom article links are redirected to the new ones.
18. **Each Intercom help center becomes a Relay help center,** on the brand with the same name or on
    the default brand; collections keep their nesting and order.
19. **Macros keep their visibility:** shared ones shared; a personal one belongs to its owner when
    they're a Relay teammate, otherwise it becomes shared and is listed in the report.
20. **I3 is two steps:** I3a the help center (collections, articles in every language, images,
    redirects) and macros; I3b the cutover runbook and the timed 100,000-conversation acceptance run.

## Decisions for I3b (asked, 2 December 2026)

21. **The acceptance run imports a whole made-up workspace:** 100,000 conversations (6 parts on
    average, some with hundreds), 25,000 people, 2,500 companies, 1,000 tickets, 300 articles in two
    languages, 50 macros, and small files on 1% of conversations.
22. **Under an hour on this Mac:** each stage is measured; if the run takes longer, the slow parts
    are sped up before it's done. The timings go in the step doc.
23. **The cutover runbook is a document,** `docs/CUTOVER.md`: before, dual running, the switch, after,
    and rolling back, each step with how to check it.

## Shape (common to the steps)

- **A run is a background job,** resumable from a checkpoint (each object type's cursor), with a
  status the Settings page reads. It's started, paused, resumed or cancelled by someone with
  `workspace.manage`. Running it twice duplicates nothing.
- **The id map:** each imported thing records Intercom's id beside Relay's, unique per workspace,
  object type and Intercom id. That's what makes a second run a no-op, and what lets a customer
  reconcile old links, exports and reports.
- **A dry run** reads everything and writes only its report: what would be created, matched,
  skipped or conflicted, by object type, with examples. A real run ends with a verification
  report: counts read against counts written, by type, with every discrepancy listed.
- **Imported writes go through the owning modules' writers** (people, companies, tags,
  attributes, conversations, knowledge), passing that they're imported, so the guard rails that
  exist hold. Side effects are stopped where they start (decision 6), never patched afterwards.
- **Registries:** every new table goes into erasure (the id map names people, so an erased person's
  rows go), test-copy and audit, as any new table does.

## The steps

- **I1 (done) — the foundation, then people** (`docs/IMPORT_STEP1.md`):
  - the connection (token checked against Intercom's `/me`, sealed);
  - runs as resumable jobs, the id map, and the dry-run and verification reports;
  - the local Intercom stand-in;
  - then admins to teammates (decision 5), tags, data attribute definitions, contacts with their
    attributes and tags, and companies with theirs and their people;
  - the Settings page (connect, dry run, import, and each run's counts), moved forward from I3.
- **I2a (merged, #134) and I2b (done) — conversations, then attachments and tickets** (decision 12; I2a `docs/IMPORT_STEP2.md`, I2b `docs/IMPORT_STEP3.md`, with conversation attributes moved to I2b):
  - conversations with every part, kept with their original times and authors;
  - notes, conversation tags and attributes, state and assignee;
  - attachments re-hosted in Relay's storage;
  - tickets with their types and states;
  - all without side effects (decision 6), and projected for reports.
- **I3a (merged, #136) and I3b (done) — the help center and macros, then the finish** (decision 20; I3a `docs/IMPORT_STEP4.md`, I3b `docs/IMPORT_STEP5.md` and `docs/CUTOVER.md`):
  - help center collections and articles across locales, and macros (as far as Intercom's API
    exposes them);
  - progress and verification in Settings;
  - the cutover runbook (dual running, moving the messenger snippet, forwarding the support
    address, rolling back);
  - the 100,000-conversation acceptance run, timed.

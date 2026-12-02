# Finishing phase 01: the people model

Asked for on 24 November 2026, after the paired test workspace plan ("Finish phase 01"). Phase 01's
brief is in `docs/BUILD_PHASES.md`; what was missing is in `docs/STATUS.md` and
`docs/LOCAL_READINESS.md` §2. Phase 13 (`docs/OUTBOUND_STEP1.md`) already added events, the
event-name registry, subscription types and flat segments.

## Decisions (asked, 24 November 2026)

1. **Foundations first.** Typed values and companies, then segments and the acceptance run, then
   custom objects, then the rest of the brief's audit items.
2. **Custom contact data moves into typed values.** Every key in `contacts.profile` becomes a
   defined attribute, its type inferred from the values (mixed types become text), copied into the
   typed store by a migration. `profile` stays readable for one release, kept in step by the one
   writer, then is no longer written. Segments, the inbox sidebar and the API read only the typed
   store.
3. **A contact's companies are set by the API and teammates; the messenger only for verified
   users, and only when the workspace allows it** — off by default, so nobody can claim a company
   by typing into the messenger.
4. **Blocking refuses and keeps out of sight.** A blocked person can't start or reply in the
   messenger; what they send on other channels is kept but filed away — no inbox, no notification,
   no Zoe, no SLA. Audited and reversible, and unblocking loses nothing.

## Decisions for P1b (asked, 25 November 2026)

5. **Companies and tags on people are two steps:** P1b companies, P1c tags on contacts and companies.
6. **The messenger sets companies only through the signed identity token** (a `companies` claim in
   the JWT), never from legacy HMAC proofs or unsigned fields, and only while the workspace has
   turned it on.
7. **The portal's company visibility works in P1b.** A customer sees the requests of people who
   share a company with them; a membership the messenger set counts only while the workspace allows
   the messenger to set companies.
8. **A company can be deleted,** taking its memberships and values with it; the deletion is in the
   audit log. A company isn't personal data.

## Defaults for P1c (25 November 2026, the obvious ones, not asked)

9. **Tags on people come from the API and teammates,** not from the messenger.
10. **An archived tag behaves as on conversations:** it stays, can be taken off, isn't put on again.

## Decisions for P2 (asked, 25 November 2026)

11. **Two steps:** P2a the features (nested and/or groups, tag and company filters on people,
    segments over companies, a cheap single-contact check); P2b the acceptance run at scale and
    whatever index or compiler work it shows is needed.
12. **A company filter on a person means "any one of their companies matches", literally,** for
    negative rules too: someone at a Pro and a Free company matches "company plan is not Pro". A
    person in no company never matches a company rule; "in no company" is its own rule.
13. **Segments over companies are saved, counted and listed** like people segments, in the People
    area (a People / Companies switch) and the API. Outbound still sends only to people.
14. **The acceptance run is part of `npm run test:postgres`:** seeded on real PostgreSQL 17, its plan
    printed, failing over 500 ms.

## Decisions for P3 (asked, 1 December 2026)

15. **References are fields of the type,** as Intercom's: each names its target (contact, company,
    conversation or another object type) and whether it holds one or many.
16. **Records are written through the API only** (created or updated by your own id) and read in the
    inbox; teammates don't edit them, so Relay never disagrees with the system they come from.
17. **Segment and workflow rules on objects come later** (P4 or after).
18. **Types and fields are archived, never deleted; a record can be deleted** through the API, and
    the deletion is audited (which type and id, never its values).
19. **Erasing a person deletes the records that refer to them** (taken without asking, as the
    privacy-preserving reading: a record pointing at a person is about them), and the links to those
    records; their own system stays the source.

## Decisions for P4 (asked, 1 December 2026)

20. **Three steps:** P4a blocked contacts, the visitor-to-user merge proof and an isolation sweep over
    every route phase 01 added; P4b attribute write sources and the teammate attribute type; P4c
    tags on articles and outbound messages.
21. **Who works on conversations may block and unblock** (`conversations.manage`), as in Intercom;
    every block and unblock is in the audit log.
22. **The messenger writes an attribute only through a signed `attributes` claim**, and only an
    attribute whose messenger flag is on (off by default for every attribute); never from HMAC
    proofs or unsigned fields.
23. **A teammate attribute is set by the API and the inbox,** on contacts, companies and
    conversations, to a current teammate; one who leaves stays as the value until it's changed.

## Decisions for P4b (asked, 1 December 2026)

24. **Protections are set in Settings › Attributes,** which gains Customer and Company sections
    beside Conversation: each attribute's type and its switches, making new ones and archiving them.
25. **The details panel edits customer and company attributes inline,** each only where its inbox
    switch is on.
26. **Workflows aren't bound by protections,** as in Intercom: they're the workspace's own
    automation; protections govern the API, the messenger and the inbox.
27. **Two steps:** P4b1 protections (with the Settings sections and inline editing), P4b2 the
    teammate attribute type.

How P4b2 reads decision 23 (`docs/PEOPLE_STEP9.md`), since it names only the API and the inbox:
the messenger never sets a teammate attribute (a database check); it isn't a ticket field (those
can reach the customer's portal form) or a custom object's field; the workflow builder doesn't offer
it; segments compare it as text (the teammate's id) until the rules editor gets a picker.

## Decisions for P4c (asked, 1 December 2026)

28. **Articles and internal articles take tags;** snippets, files and synced pages don't.
29. **Tags are added and removed in the article editor and the outbound editor, and by the API**:
    the API reads tags on articles and outbound messages, and tags and untags articles (the outbound
    API stays read-only, as it is). Filtering lists by tag, per-type counts and webhooks aren't part
    of P4c.
30. **A tag belongs to the item, not to a version:** it applies at once and isn't drafted or
    published, as in Intercom; tags organise, they don't change what customers see.
31. **Tags on Zoe's answers and hiding tags for yourself come after phase 01.**

## The steps

- **P1a (merged, #122) — typed values for contacts** (`docs/PEOPLE_STEP1.md`): a value table apart from the
  definitions, indexed per type; `profile` migrated into it; one writer for every source (API,
  workflows, merges); segments, the sidebar and the API reading it.
- **P1b (merged, #123) — companies** (`docs/PEOPLE_STEP2.md`): companies with their plan, seats, monthly spend and
  typed attributes; contacts in many companies, with a role on each; the API, the inbox sidebar,
  the messenger's signed claim, merges, webhooks and the portal's company visibility.
- **P1c (merged, #124) — tags on people** (`docs/PEOPLE_STEP3.md`): tags on contacts and companies, in
  the same namespace as conversations', with `contact.tagged` and its siblings.
- **P2a (merged, #125) — segments: groups, tags, companies** (`docs/PEOPLE_STEP4.md`). **P2b (merged, #126)
  — the acceptance run** (`docs/PEOPLE_STEP5.md`: the brief's segment in 58 ms). Together: nested and/or groups, tags, company filters on people
  (any one company matching), segments over companies; then 50,000 contacts, 5,000 companies, 20
  attributes and 2 million events, with the plan and timing of the brief's segment under 500 ms.
- **P3 (merged, #127) — custom objects** (`docs/PEOPLE_STEP6.md`): object types with typed attributes, instances, references from contacts,
  companies and conversations, lookup by external id, in the API and the sidebar.
- **P4a (merged, #128) — blocked contacts and the proofs** (`docs/PEOPLE_STEP7.md`), **P4b1 (merged, #129) — protections**
  (`docs/PEOPLE_STEP8.md`), **P4b2 (merged, #130) — teammate attributes** (`docs/PEOPLE_STEP9.md`), **P4c (merged, #131) — tags on articles and outbound** (`docs/PEOPLE_STEP10.md`; decisions 20, 28 to 31). Together, the rest
  of the audit items: blocked contacts, attribute write sources, the teammate
  attribute type, tags on articles and outbound messages, and the merge and isolation proofs the
  brief asks for.

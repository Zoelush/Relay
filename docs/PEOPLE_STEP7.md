# Finishing phase 01, P4a: blocked contacts, and the merge and isolation proofs

Branch `feature/people-blocking`. Plan: `docs/PEOPLE_PLAN.md` (decisions 4, 20 and 21).
Migration `0112_blocked_contacts.sql`.

## Blocked contacts

Who works on conversations (`conversations.manage`, decision 21) blocks a person from the
conversation's details panel, after confirming, and unblocks them there. Both go in the audit log
(*Person blocked*, with how many conversations it closed; *Person unblocked*).

- **Blocking closes their open conversations,** as the teammate's own close would (each in the
  timeline), so nothing of theirs waits in the inbox. One the teammate may not see or may not close
  yet (a ticket's required fields) is left as it is.
- **The messenger and the portal refuse them,** start and reply alike: *"You can't send messages
  here."* Nothing is written.
- **On any other channel, what they send is kept, filed away** (decision 4): a new conversation is
  made closed and filed away (`conversations.filed_away_at`); a message on an existing thread is
  added without reopening it. Nothing else happens: no workflow (the engine ignores a filed-away
  conversation), no Zoe (nor does she), no SLA clock, no routing, nothing unread for teammates, and no
  webhook (0112 has the database's webhook functions skip it). A note in the timeline says why.
  Teammates find it on the person's record or by search.
- **Unblocking loses nothing:** what was filed away stays, and the next message is an ordinary one.
- The API's contact says `blocked`; the details panel marks a blocked person.
- One check in `command` covers every way in, since every channel's message goes through it; a
  person merged into a blocked one is blocked too (their identity leads to the survivor).

## The merge proof

`tests/merge-proof.test.ts`: a visitor with two conversations, three events, custom data, a tag, a
company and a custom object record merges into a user (as the messenger does at sign-in). The user
then has every conversation, every event (through the API, People and segments), the data, tag,
company and record; the visitor's id leads to the user. No orphan row is left anywhere: the test
checks **every column in the schema** named `contact_id`, `identity_id` or `conversation_id` (in
tables with a workspace) points at a row that exists, plus custom objects' contact references. The
reversal puts everything back, with no orphans either.

**It found a gap:** a merge didn't move the visitor's events. They stayed on the merged-away
contact, so the user's event list, People and segment event rules missed them. The brief's merge
moves "conversations, events and attributes"; it now moves events too, recording which, so a
reversal moves exactly those back.

## The isolation proof

`tests/isolation-people.test.ts`: every API operation phase 01 added — taken from the spec (the
Companies and Custom objects groups, and the tag and company-segment operations), so a new one
can't be missed; 19 today, listed in the test — called from workspace b with workspace a's ids,
reads and writes alike; and every agent route phase 01 added (companies, people tags, object types,
blocking, a's segment). Each is refused as not found or lists nothing of a's, no response contains
anything of a's, and a's data is unchanged afterwards.

## Checks

- **`tests/blocking.test.ts`:** who may block (a role without the permission refused); the audit
  entries; open conversations closed; the details panel's flags; the messenger refused in words for
  start and reply, with nothing written; another channel's message kept in a closed, filed-away
  conversation with its note, nothing unread, no Zoe and no webhook; a later message on the thread
  not reopening it; the API's `blocked`; unblocking (an ordinary conversation again, nothing lost);
  another workspace can't block a's person.
- **`tests/merge-proof.test.ts`** and **`tests/isolation-people.test.ts`**, above.
- **`tests/browser/blocking.spec.ts`:** a teammate blocks a customer from the details panel (after
  confirming; their conversation closed); the customer's messenger refuses their next message in
  words and nothing reaches the inbox; unblocked, they write again.
- **Updated:** the route-policy table and the audit actions.
- **Typecheck, eslint, `npm test`, `npm run test:postgres`, `npm run test:e2e`.**

## What's next

**P4b:** attribute write sources (API, messenger through a signed `attributes` claim, inbox) and
the teammate attribute type.

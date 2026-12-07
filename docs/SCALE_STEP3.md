# Phase 17, S3a: the load model, the objectives and the index review

Branch `feature/scale-load-model`. Plan: `docs/SCALE_PLAN.md` (decisions 13 to 18). Migration
`db/postgres/0120_index_review.sql`, rollback `db/rollback/0120_index_review.sql`. The reference
this step wrote is `docs/SCALE.md`.

## What it does

- **The load model and the objectives** (decisions 13 and 14) are in `docs/SCALE.md`: the first
  year's numbers with 10× headroom, what follows from them (rates, rows a year, writes and reads,
  live connections), and the service objectives with what each leaves the database.
- **The index review** (decision 16): `npm run index:review` (`scripts/index-review.ts`). It builds
  the acceptance-size workspace through the real importer, runs a fixed workload through Relay's
  own handlers with `pg_stat_statements` and `auto_explain`, and compares each statement before and
  after `0120`. The results are in `docs/SCALE.md`.
- **What the review found, fixed:**
  - the inbox's search within a view timed out (15 s) from about 5,000 conversations;
  - the messenger's list of a customer's conversations scanned the whole workspace;
  - erasure, and deleting a conversation, scanned whole tables for a conversation's or a person's
    rows.
- **What it found, listed with reasons:** `docs/SCALE.md`, "Listed, not added".

## The inbox's search within a view

`viewPage` (`server/inbox-views.ts`) filtered the view's members with a per-row `EXISTS`: for each
member, "do this conversation's documents, or those of anything merged into it, match the words?".
`conversation_search_documents` had no index by conversation, so each check scanned again, and the
list walked every member of the view when few matched.

Now the filter starts from the matching documents (the GIN index on the words), follows each up its
merges to the conversation that's listed, and keeps the view's members among them. What is found is
the same: a conversation by its own words and by those merged into it. `searchConversations`
(`server/search.ts`, the API's search) already worked this way.

Measured on synthetic rows (10 documents a conversation; "order" in 30% of documents):

| Query | 5,000 conversations | 100,000 conversations |
|---|---|---|
| Before | 7 to 19 s | (not run) |
| Before, with the new index | up to 1.1 s | up to 101 s |
| After, with the new index | under 15 ms | under 400 ms |

## The messenger's conversation list

`GET /v1/messenger/conversations` (`server/api.ts`) chose a customer's conversations with
`primary_identity_id IN (…) OR EXISTS (… conversation_participants …)`. With the `OR` the planner
could use neither index, and walked the workspace's conversations newest first, filtering each: on the
100,000-conversation workspace it removed 101,000 rows to return one (64 ms on average, 240 ms at
worst). Now it is `id IN (the customer's own UNION those they take part in)`, each found by its index
(`conversation_identity_filter`, `conversation_participant_identity`). On 100,000 synthetic
conversations: about 25 ms before, 0.6 ms after, the same rows.

## Migration 0120

Three indexes, each measured before and after on the full workspace (`docs/SCALE.md` has the
numbers):
- `conversation_search_by_conversation` on `conversation_search_documents(workspace_id,conversation_id)`;
- `inbox_filter_by_conversation` on `inbox_filter_members(workspace_id,conversation_id)`;
- `conversation_snapshots_by_contact` on `conversation_snapshots(workspace_id,contact_id)`.

Erasure deletes a person's rows by conversation and by contact, and deleting a conversation makes
PostgreSQL check every table that refers to it. Without these, each of those looked through the
workspace's whole table. A person's erasure took 2,325 ms before and 1,832 ms after; the workload's
reads didn't change. A fourth candidate, contact changes by contact, didn't pay on this workspace and
was left out. The rollback drops all three; the earlier code runs without them, erasing more slowly
at size.

Additive and safe to apply live: `CREATE INDEX IF NOT EXISTS` (1.1 s on the full workspace; it
holds writes on the three tables for that long). On a much larger database, build them
`CONCURRENTLY` by hand first, and the migration then finds them.

## The error after a refused search

The view's list kept a failed page's error after the next page loaded, so a search the server refused
(over 300 characters) left its alert on screen once the search was changed. A first page that loads
now clears it (`agent/views.tsx`).

## Running the review

```bash
npm run index:review
```

- About 35 minutes to build, then two workloads of 150 rounds and one erasure each. Keep the Mac on
  power with its lid open: a closed lid sleeps it, and `caffeinate` can't prevent that. The first
  full run was spoiled exactly so (its second half ran in the brief wakes between sleeps).
- `REVIEW_SCALE=0.05` builds a twentieth in under two minutes; `REVIEW_ROUNDS` sets the workload's
  length; `REVIEW_HISTORY=project` includes reporting's projection of the imported history (about
  70 ms a conversation, so about two hours at full size; skipped by default from half size).
- `test-results/index-review.txt` is the summary; `test-results/index-review-plans.txt` holds every
  plan slower than 20 ms. `npm run test:e2e` empties `test-results/`, so copy them first.
- `scripts/acceptance-workspace.ts` is the made-up workspace, shared with `npm run import:acceptance`.
  `tests/postgres/server.ts` gained `statements` (the two extensions and their logs) and `skip`
  (migrations held back).

## Tests

- `tests/index-review.test.ts`: each index in 0120 is the one the planner takes for its lookup;
  applying 0120 again changes nothing; the rollback removes every one and keeps the tables' own
  indexes. The acceptance workspace is the same every time, at any scale.
- `tests/inbox-views.test.ts`: search within a view finds a conversation by words merged into it, and
  nothing for words nowhere.
- `tests/messenger-device.test.ts`: a conversation a customer takes part in is in their list, and
  still in its owner's.
- `tests/browser/view-search.spec.ts` (ports 9254/9255):
  - **happy path:** searching a view finds conversations by their words and by words merged into
    them, narrows as words are added, and shows the empty state for words nowhere;
  - **failure path:** a search the server refuses shows why, and changing it brings the list back
    with the alert gone (this fails without the fix above).

## Not in S3a

S3b: the partitioning rehearsal (decision 15), live-connection limits (decision 17) and the hosted
runbook.

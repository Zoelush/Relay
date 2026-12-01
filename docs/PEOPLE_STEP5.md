# Finishing phase 01, P2b: the acceptance run

Branch `feature/people-scale`. Plan: `docs/PEOPLE_PLAN.md` (decision 14: the run lives in
`npm run test:postgres`). The brief (`docs/BUILD_PHASES.md`, phase 01): *seed a workspace with 50,000
contacts, 5,000 companies, 20 custom attributes and 2 million events, then show the query plan and
timing for a segment combining an attribute filter, a tag, and an event count in the last 30 days. If
it is slower than 500 ms, fix the indexing before moving on.*

## The run

`tests/postgres/people-scale.test.ts`, on real PostgreSQL 17 (the embedded server the concurrency
tests use), through the runtime role with row-level security on, as a request would be:

- **Seeded with SQL** as the owner, triggers off, then analysed: 50,000 contacts (three in five
  users), 20 attributes (8 text, 6 whole numbers, 3 numbers, 3 yes-or-no) with every contact having
  every one (1 million typed values), 5,000 companies with every contact in one and a fifth in a
  second, 10 tags (one contact in eight a VIP), and 2 million events of 20 names over 180 days. Values
  are spread with `hashint8`, so no two rules pick the same people by accident (a first try with
  `g % n` patterns made "VIP", "plan pro" and "event 3" disjoint, and the segment matched nobody).
  Seeding takes about 35 seconds.
- **The brief's segment:** plan is pro, has the VIP tag, and "event 3" at least twice in the last 30
  days. Its count's plan is printed (`EXPLAIN (ANALYZE, BUFFERS)`); then what People asks for — the
  count and the first page — is timed, 5 runs inside one transaction (the database's time) and 5 each
  as its own request (connection included). **It fails over 500 ms** either way.
- **One person's membership** (`inSegment`, which targeting calls on every message) is timed too,
  and fails over 20 ms.
- Two broader segments are timed for the record, not asserted.
- The plan and timings are written to `test-results/people-scale.txt` as well as printed.

## The result (1 December 2026, this machine)

| Segment | People | In the database | As a request |
|---|---|---|---|
| **The brief's: plan pro, VIP, event 3 ≥ 2 in 30 days** | 72 | **58 ms** | **88 ms** |
| For the record: plan pro, event 3 ≥ 2 in 30 days | 554 | 403 ms | 433 ms |
| For the record: event 3 at least once in 30 days | 14,218 | 347 ms | 380 ms |
| One person's membership (the brief's) | — | 0.5 ms | — |

**Under 500 ms, so no indexing change was needed.** The plan: PostgreSQL starts from the tag
(`contact_tags_by_tag`, 6,212 VIPs), finds each contact by its key, and checks the event count
(`contact_events_contact`, an index-only scan on contact, name and time) and the plan
(`contact_attribute_values_pkey`) per contact, stopping at the first failing rule.

## Where it would be improved next

The broader segments are under the limit but not by much, and the plan shows why: every rule is a
subquery per contact, so a segment with no selective rule visits all 50,000. The text-attribute
rule also evaluates its value three times (the "is set" check twice, then the comparison). The
next step, when a workspace's size calls for it: compile positive rules as semi-joins that use the
per-type value indexes P1a added (`contact_values_text` and its siblings) and an event's count as a
grouped semi-join on `contact_events_name`, and evaluate a value once. The corpus test would hold
that rewrite to the same meaning.

## Checks

- **`npm run test:postgres`:** the acceptance run passes alongside the concurrency and outbound
  burst tests (61 ms and 91 ms this time); the files run side by side, so the suite still takes
  about a minute.
- **Updated:** the companies and tags writer guards name the acceptance run as their one exemption
  (it seeds with SQL on purpose; through the writers it would take minutes).
- **Typecheck, eslint, `npm test`.** No product code changed in this step, so the end-to-end suite
  wasn't rerun (it passed at P2a's merge, `7181d9f`).

## What's next

**P3:** custom objects — object types with typed attributes, instances, references from contacts,
companies and conversations, lookup by external id, in the API and the sidebar.

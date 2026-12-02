# Phase 17, I1: the importer's foundation, and people

Branch `feature/import-foundation`. Plan: `docs/IMPORT_PLAN.md` (decisions 1 to 8). Migration
`0116_intercom_import.sql`, behind `import_v1` (off by default; on in the local relay).

## What changed

A workspace manager can connect Intercom and bring across its teammates (as matches or names),
tags, customer and company attributes, companies and people, with a dry run first.

- **The connection** (`import_connections`, Settings › Workspace › Import from Intercom):
  - An access token and the region (US, EU or Australia).
  - Checked against Intercom's `/me` before it's kept, then sealed with the connector key.
  - Never returned: the page shows the Intercom app's name, the admin's email and the token's last
    four characters.
  - Connecting and disconnecting are in the audit log, without the token.
- **Intercom's API** is read only by `server/intercom.ts`:
  - through `safeRequest`, with `Intercom-Version: 2.11`;
  - a 429 waits as Intercom says (up to 15 seconds, then the run waits from its checkpoint);
  - failures are told by status, never Intercom's text.
- **A run** (`import_runs`) is a dry run or an import, one at a time.
  - The job `import.run` takes one step per invocation: one page from Intercom, read outside any
    transaction, then written with the checkpoint in one transaction.
  - So it resumes anywhere, and pausing, resuming and cancelling act between steps.
  - Each step acts as the teammate who started it, checked again each time; that teammate is also
    the audit log's actor.
  - A 401 or 403 fails the run in words. Other failures are retried; five in a row fail it. An
    expired company scroll starts over, and the id map skips what's done.
- **Stages:** admins, tags, attribute definitions, companies (Intercom's scroll), then people (150 a
  page). A contact's tags and companies beyond the ten Intercom sends inline are fetched from their
  own lists.
- **The id map** (`import_map`) holds each imported thing's Intercom id beside Relay's. A second
  run finds everything there and writes nothing; a customer reconciles old links with it.
- **Admins** (decision 5, `import_admins`): one whose email is a Relay teammate's sign-in email
  becomes them; the rest are kept as names for I2's parts, with no account or seat.
- **Tags** match Relay's by name, ignoring case; the rest are created. A tag archived in Relay is
  matched but not put on anything (a conflict in the report).
- **Attributes:**
  - Intercom's custom attributes become Relay's, typed:
    - strings with options become lists; other strings stay text;
    - integers, floats and booleans keep their type;
    - dates and datetimes become dates;
    - relationships are skipped, with the reason.
  - A name Relay can't use as a key (*"Seats used"*) is renamed (*Seats_used*), and the report
    lists every rename.
  - An attribute Relay already has is matched. A type that disagrees, or an archived attribute, is
    a conflict, and values that don't fit are skipped and reported.
- **Companies and people** (decision 7):
  - A company is matched by its company id (`intercom-<id>` when Intercom has none). A person is
    matched by external id, then by a verified email; an external id and email that point at
    different people is a conflict, and the external id wins.
  - Matched: what Relay hasn't got is filled in (plan, monthly spend, website, attributes, an empty
    name), and what it has is kept, each difference a conflict.
  - New: users come with their external id and verified email; leads with an unverified email.
    Both keep Intercom's first-seen, signed-up and last-seen times and their phone (unverified).
  - Tags and memberships are recorded as the import's (`source` `import`, a new value on
    `contact_tags`, `company_tags` and `contact_companies`). Imported memberships are trusted, as
    the API's are.
- **No side effects** (decision 6):
  - The import's write transactions set `relay.importing`, which stops webhooks at their source:
    `webhook_emit` returns early.
  - Imported writes go through the owning writers (people, companies, tags, attributes) with no
    write source, as the workspace's own writes do. So protections don't bind them, and no message,
    workflow, Zoe reply or outbound send is set off.
  - Only `server/importer.ts` sets `relay.importing`; a test fails on another.
- **Reports hold Intercom ids, never names or emails.**
  - Each run counts, per kind: read, added (or would add), matched, already imported, skipped and
    conflicts, with up to ten examples of each.
  - An import ends with its verification: every kind's read count against what it accounts for,
    and against the id map. The page says *"Everything read is accounted for."*, or what didn't add
    up.
- **The Settings page** (moved forward from I3, since this step needs a way in):
  - connecting;
  - *Start a dry run* and *Import*;
  - each run's stage and counts, refreshed every two seconds while it runs;
  - its conflicts, skips and renames;
  - pause, resume and cancel.
- **The stand-in** (`scripts/local-intercom.ts`):
  - Intercom's endpoints and paging, from made-up data.
  - It can refuse every nth request with a 429 and fail chosen requests once.
  - The local relay starts one by itself (60 people, 8 companies; token
    `local-intercom-token-00000000`), so a local run never reaches a real Intercom. Tests start
    their own.
- **Registries:**
  - **Erasure:** an erased person's id-map line is deleted. The connection, the runs (ids and
    counts only) and the admins (Intercom's teammates, not customers) hold no customer's data.
  - **Test workspace:** none of the tables is copied. The connection is a secret, the runs are
    runtime, and the id map is customers.
  - **Audit:** `import_connection` in `TABLE_ACTIONS`; `import.started` and `import.cancelled` as
    explicit actions.
  - **Permissions:** the route policy has `GET`/`POST import` (`workspace.manage`).

## Rollback

`db/rollback/0116_intercom_import.sql`:
- restores `webhook_emit`;
- relabels imported tags and memberships as the API's and narrows the checks back;
- drops the four tables and the flag.

What was imported stays, as ordinary people, companies and tags.

## Checks

- **`tests/importer.test.ts`** runs against the stand-in, which refuses every 17th request with a
  429 and fails one request with a 500. It covers:
  - **The connection:** a wrong token refused in words. The right one connected, with the token
    never returned, sealed, and not in the audit log.
  - **A dry run** of 320 people, 60 companies and 12 tags: counts, matches and conflicts (Relay's
    own `plan_name`), and nothing written.
  - **The import:**
    - all accounted for and in the id map, with attributes typed and one renamed;
    - a user with Intercom's times, attributes and company;
    - a lead unverified;
    - twelve tags on one person, through the follow-up list.
  - **Matching:** people by external id and by verified email, with Relay's values and name kept
    and an empty name filled; a company's plan kept and its website filled.
  - **Admins and side effects:** admins as a teammate and as names; no webhook events.
  - **Running again:** a second import writes nothing.
  - **Run control:** pause holds a run, resume carries on, cancel ends it (audited); one run at a
    time; no disconnecting during a run.
  - **The rest:** another workspace; only the importer sets `relay.importing`; the rollback.
- **`tests/browser/importer.spec.ts`**, against the local relay's own stand-in:
  - a wrong token refused in words;
  - connected in the EU region;
  - a dry run counting 60 people and writing nothing;
  - an import bringing all 60 and 8 companies across, every count accounted for.
- **Updated:** the route-policy table, the erasure and test-copy registries, the audit actions, and
  the settings overview.
- **Typecheck, eslint, `npm test`, `npm run test:postgres`, `npm run test:e2e`.**

## What's next

**I2:**
- conversations with every part, at their original times and by their original authors (former
  ones by name);
- notes, conversation tags and attributes, state and assignee;
- attachments re-hosted;
- tickets with their types and states;
- all without side effects, and projected for reports.

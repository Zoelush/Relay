# Phase 17, O3: the backup and restore rehearsal

Branch `feature/observability-restore`. Plan: `docs/OBSERVABILITY_PLAN.md` (decisions 13 to 15, asked
8 December 2026). How to restore hosted: `docs/RUNBOOK.md`, "Backups and restores (O3)".

**No migration.** The schema doesn't change. The one new database object is a role,
`relay_restore`, which belongs to the cluster rather than the schema. It is created like
`relay_runtime`, once per server by its administrator: `db/roles/relay_restore.sql`, with its rollback
`db/roles/relay_restore.rollback.sql`. No feature flag either: these are operator tools, never part of
Relay's running code.

## What it does

- **Physical backup and restore with the server alone** (decision 13; `scripts/restore-tools.ts`).
  - `archiveFlags`: WAL archiving on (`wal_level=replica`, `archive_mode=on`, an `archive_command` that
    won't overwrite, `archive_timeout`).
  - `baseBackup`: PostgreSQL's low-level API, the same as `pg_basebackup`.
    1. `pg_backup_start`.
    2. A copy of the data directory, without the live WAL and the postmaster's own files.
    3. `pg_backup_stop`, whose label is written into the copy.

    The server keeps serving throughout.
  - `restoreCluster`: a copy of the base backup with `recovery.signal`, a `restore_command` reading
    the archive and, for point-in-time recovery, `recovery_target_time` (exclusive). It is started on
    its own port and resolves once recovery ends and it is promoted.
- **One workspace back** (decision 14; `scripts/workspace-restore.ts`, `npm run restore:workspace`).
  - The source is a copy: a recovered cluster, or a Neon branch hosted. The target is live, reached as
    `relay_restore`, which can't bypass row-level security, so it sees and writes one workspace only.
  - **Replace** sets the workspace's tables back to the copy. Every live row it removes is first written
    to an aside folder, one JSONL file a table, with `restore.json` describing the restore.
  - **Undelete** only adds the copy's rows that are missing, and changes nothing live. In the rehearsal
    it brings back the deleted tags, but not the closed conversations: they still exist, so only
    replace reopens them.
  - **Never set back, in either mode** (`LIVE_ONLY`, each with its reason): anything restoring would
    make dangerous again.
    - Sessions, passwords, second factors, recovery codes, API, OAuth and connector tokens and secrets,
      identity keys, single sign-on settings and identities, support grants. A signed-out session, a
      revoked key or an old password never comes back.
    - Jobs, the outbox and webhook events, deliveries and attempts, and idempotency receipts. Nothing
      runs or is sent twice.

    A unit test fails on a credential-like table that isn't in `LIVE_ONLY`.
  - **The audit log is never set back** (`MERGED`): its missing rows are added and none removed. The
    restore itself is recorded there (`workspace.restored`) as the operator's: `Relay restore: <name>`,
    via `operator`, as the directory review records its operator. It notes the mode, the copy's time
    and the rows added and removed.
  - **One transaction, checked before the commit.** It runs with `session_replication_role = replica`,
    so no trigger fires: no webhook, no audit row per change, no foreign-key check mid-copy. Then:
    - in replace, each restored table matches the copy (row count and an order-independent checksum
      of `to_jsonb` of every row); in undelete, each grew by exactly what was added;
    - every `LIVE_ONLY` table is unchanged;
    - no row of the workspace points at a missing row, for every foreign key from its tables, in SQL.

    Any failure rolls the whole restore back and reports what failed: tables and counts, never a row.
    The column lists of the copy and live must match, so a copy is only ever restored at the same
    migration.
  - **After the commit,** the inbox's projection and the knowledge index are marked dirty for every
    conversation and record of the workspace, since their triggers were off. The sweep rebuilds them.
- **The rehearsal** (decision 15; `scripts/restore-rehearsal.ts`, `npm run restore:rehearsal`).
  - Workspace a is built through the real importer at acceptance size (100,000 conversations), with b
    beside it at a tenth, on PostgreSQL 17 with archiving (`archive_timeout` 60 s).
  - A base backup is taken while serving, and a heartbeat row is written every 500 ms.
  - At T, the bad change: a's conversations lose their tags and every open conversation is closed.
    Writes carry on in a and b.
  - It then measures three recoveries:
    - point-in-time recovery to just before T, checked against checksums taken at T;
    - undelete and replace from that copy into live, with b checked unchanged;
    - a crash (immediate shutdown) followed by a full restore from the backup and the archive, with
      the heartbeat measuring what was lost.

    Results go to `test-results/restore-rehearsal.txt`.
  - The small version is `tests/postgres/restore.test.ts`, in `npm run test:postgres` (30 s alone, 74 s beside the other files): 500
    conversations, `archive_timeout` 1 s, and the same three recoveries. It also covers the failure
    path:
    - a row pointing at nothing makes an undelete roll back;
    - a table that no longer matches the copy makes a replace roll back;
    - a replace without an aside folder is refused before it starts;
    - nothing of any of them is committed or audited.

## The full-size run (9 December 2026)

Measured with `npm run restore:rehearsal` on this Mac (PostgreSQL 17.10, `archive_timeout` 60 s). The
setup:
- workspace a: 101,000 conversations, 10,750 of them open, and 33,334 tags on conversations;
- workspace b: 10,100 conversations;
- the database: 2.1 GB, after a 36-minute build through the importer.

| Recovery | Time | Lost | Checked |
|---|---|---|---|
| Base backup, taken while serving | 6.6 s (2.2 GB) | n/a | n/a |
| Point in time, to just before the bad change | 3.5 s | nothing before T | a and b match T in all 262 tables (counts and checksums) |
| One workspace, undelete | 65.5 s | nothing | 33,334 tags back; the 10,750 closed conversations stay closed |
| One workspace, replace | 237.6 s | writes since T, set aside (2.6 million rows) | a matches T in every restored table; b unchanged; no orphans |
| The server lost: crash, then full restore | 115.4 s (1.9 min from the crash) | 0.5 s (the heartbeat) | n/a |

- **Against the targets:**
  - The worst recovery was 5.1 minutes: an undelete and a replace one after the other. The target is
    1 hour.
  - 0.5 s of writes was lost when the server went, against a target of 5 minutes.
- **The loss depends on timing.** A busy server had just finished a segment, and nothing was waiting
  to be archived. A quiet one can lose up to `archive_timeout`, 60 s, plus one segment's copy. The
  rehearsal now reports where the archive stood at the crash.
- **Copying is most of the time.** The copies here are on a laptop SSD. Hosted, Neon's branch restore
  replaces both copies, and its times must be measured when provisioning.
- **Replace dominates the one-workspace restore.** It writes the live rows aside, deletes, inserts,
  and checksums 262 tables twice. It is about 9,000 rows a second, so a workspace ten times this size
  would still fit in the hour.
- **A measuring mistake, fixed:** the first full run reported 270 s lost, because it read the last
  restored heartbeat in text order. The figures above are from the corrected run.

## Tests

- `tests/restore.test.ts` (3, PGlite):
  - every workspace table has an action, the `LIVE_ONLY` and `MERGED` tables exist, and credential-like
    tables are all `LIVE_ONLY`;
  - generated columns are skipped and identity columns written;
  - the orphan check finds a dangling row in its own workspace only;
  - the role can't bypass row-level security, and its rollback drops it.
- `tests/postgres/restore.test.ts` (1, PostgreSQL 17): the happy and failure paths above.
- **End to end:** this step has no screen and no browser path. The happy-path and failure-path test is
  the PostgreSQL one, which runs the real tools against a real server, backup and archive.

## Not done here

- **Nothing is provisioned.** Neon's branch restore is written from Neon's documentation and is
  unverified. Whether Neon lets `relay_restore` be granted `SET` on `session_replication_role` is
  unknown: check it when provisioning (see the runbook).
- **Reporting's store isn't set back.** After a replace, its numbers for the workspace still count
  what was set aside, until the store is rebuilt for that workspace. There's no tool for that yet:
  it's the launch checklist's. The knowledge index is rebuilt from the dirty marks.
- **Files in R2** aren't versioned by this. A restored row naming an object that was deleted has no
  bytes. R2 object versioning is the launch checklist's.

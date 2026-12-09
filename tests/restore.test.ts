import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { seedFoundation } from "../server/people";
import { EXPLICIT_ACTIONS } from "../lib/audit-actions";
import { LIVE_ONLY, MERGED, actionOf, countOrphans, foreignKeys, orphanQuery, restorePlan } from "../scripts/workspace-restore";

/**
 * Phase 17 O3 (docs/OBSERVABILITY_STEP3.md): what a one-workspace restore does with each table,
 * decided against the real schema. The restore itself, on PostgreSQL 17 with a real backup and
 * archive, is `tests/postgres/restore.test.ts`.
 */

// A table that holds a way in (a credential, a session, a single-use code) is never set back.
const WAYS_IN = /token|secret|credential|password|recovery|two_factor|challenge|_logins$|_sessions$|_grants$|_codes$|identity_keys|^sso_/;

test("every workspace table has a decided restore action, and nothing that signs someone in is ever set back", async () => {
  const db = await testDatabase();
  const plans = await restorePlan(db.pg);
  const tables = new Set(plans.map((p) => p.table));
  assert.ok(tables.size > 200, "the catalog finds the workspace's tables");
  for (const t of [...Object.keys(LIVE_ONLY), ...Object.keys(MERGED)]) assert.ok(tables.has(t), `${t} is a workspace table`);
  const unprotected = plans.filter((p) => WAYS_IN.test(p.table) && p.action !== "live").map((p) => p.table);
  assert.deepEqual(unprotected, [], "a credential-like table must be in LIVE_ONLY, with why");
  // The queues that would run or send something again.
  for (const t of ["jobs", "outbox", "webhook_events", "webhook_deliveries"]) assert.equal(actionOf(t), "live");
  assert.equal(actionOf("audit_events"), "merge");
  assert.equal(actionOf("conversations"), "restore");
  // Generated columns are never written, identity columns are written as they were.
  const audit = plans.find((p) => p.table === "audit_events")!;
  assert.ok(audit.identity && audit.columns.includes("seq"));
  for (const p of plans) assert.ok(p.columns.includes("workspace_id"), p.table);
  assert.ok(EXPLICIT_ACTIONS["workspace.restored"], "the restore is recorded in the audit log");
});

test("the orphan check finds a row pointing at a missing one, in its own workspace only", async () => {
  const db = await testDatabase();
  for (const w of ["a", "b"]) await tenant(db.connect, w, (sql) => seedFoundation(sql, w, `owner-${w}`, { origins: ["https://shop.test"], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
  const fks = await foreignKeys(db.pg, new Set((await restorePlan(db.pg)).map((p) => p.table)));
  const tagFk = fks.find((f) => f.child === "conversation_tags" && f.parent === "conversations")!;
  assert.deepEqual(tagFk.childColumns, ["workspace_id", "conversation_id"]);
  assert.match(orphanQuery(tagFk), /NOT EXISTS \(SELECT 1 FROM "conversations" p WHERE p\."workspace_id"=c\."workspace_id" AND p\."id"=c\."conversation_id"\)/);
  assert.deepEqual(await countOrphans(db.pg, "a", fks), []);
  // An orphan, made as the owner with the foreign keys off, as a restore with triggers off could.
  await db.pg.exec(
    "SET session_replication_role=replica; INSERT INTO tags(workspace_id,id,name) VALUES('b','t1','x'); INSERT INTO conversation_tags(workspace_id,conversation_id,tag_id) VALUES('b','missing','t1'); SET session_replication_role=origin;",
  );
  assert.deepEqual(await countOrphans(db.pg, "a", fks), []);
  const found = await countOrphans(db.pg, "b", fks);
  assert.deepEqual(found.map((o) => [o.child, o.parent, o.rows]), [["conversation_tags", "conversations", 1]]);
});

test("the restore role can't bypass row-level security and is supplied with its rollback", () => {
  const role = readFileSync("db/roles/relay_restore.sql", "utf8");
  assert.match(role, /NOBYPASSRLS/);
  assert.doesNotMatch(role, /GRANT[^;]*\bUPDATE\b[^;]*ALL TABLES/);
  assert.match(role, /NOSUPERUSER/);
  const rollback = readFileSync("db/roles/relay_restore.rollback.sql", "utf8");
  assert.match(rollback, /DROP ROLE IF EXISTS relay_restore/);
  for (const line of rollback.split("\n").filter((l) => l.startsWith("--"))) assert.doesNotMatch(line, /;/);
});

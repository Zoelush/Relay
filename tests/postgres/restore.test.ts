import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { tenant } from "../../server/db";
import { server } from "./server";
import { archiveFlags, baseBackup, restoreCluster, workspaceChecksums, type Restored } from "../../scripts/restore-tools";
import { RestoreError, RestoreRefused, restoreWorkspace } from "../../scripts/workspace-restore";
import { applyRestoreRole, archiveNow, badChange, buildWorkspace, counts, crash, heartbeat, laterWrite, sameSums } from "../../scripts/restore-rehearsal";

/**
 * Phase 17 O3 (docs/OBSERVABILITY_STEP3.md): the restore rehearsal, small, on real PostgreSQL 17 with
 * WAL archiving (`archive_timeout` 1 s). Workspace a (500 conversations, through the importer) and b
 * beside it; a base backup; a bad change in a at T; then point-in-time recovery to T, a's tags
 * undeleted and a replaced from that copy as `relay_restore` (b untouched), a restore whose checks
 * fail rolled back whole, and a full restore after a crash. The full-size run is `npm run restore:rehearsal`.
 */
test("backup and restore: point in time, one workspace (undelete and replace), checks that roll back, and a lost server", async () => {
  const work = mkdtempSync(join(tmpdir(), "relay-restore-"));
  const archive = join(work, "archive");
  mkdirSync(archive);
  const live = await server({ postgresFlags: archiveFlags(archive, 1) });
  const ownerUrl = `postgres://postgres:postgres@127.0.0.1:${live.port}/relay`;
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  owner.on("error", () => {});
  const started: Restored[] = [];
  try {
    const a0 = await buildWorkspace(live.connect, "a", 0.005);
    const b0 = await buildWorkspace(live.connect, "b", 0.001);
    assert.ok(a0.conversations >= 500 && a0.tagged > 0 && a0.open > 0, JSON.stringify(a0));
    assert.ok(b0.conversations >= 100);
    await owner.query("CREATE TABLE rehearsal_heartbeat(n bigint PRIMARY KEY, at timestamptz NOT NULL)");
    await applyRestoreRole(owner, "restore");
    const backupDir = join(work, "base");
    await baseBackup(owner, live.dataDir, backupDir);
    const beatClient = new pg.Client({ connectionString: ownerUrl });
    await beatClient.connect();
    beatClient.on("error", () => {});
    const beat = heartbeat(beatClient, 200);

    const atT = { a: await workspaceChecksums(owner, "a"), b: await workspaceChecksums(owner, "b") };
    const T = (await owner.query<{ t: string }>("SELECT clock_timestamp()::text AS t")).rows[0].t;
    await new Promise((r) => setTimeout(r, 300));
    const bad = await badChange(live.connect, "a");
    assert.deepEqual(bad, { untagged: a0.tagged, closed: a0.open });
    await laterWrite(live.connect, "a", "after-incident-a");
    await laterWrite(live.connect, "b", "after-incident-b");
    const bLive = await workspaceChecksums(owner, "b");
    await archiveNow(owner);

    // Point-in-time recovery: a second server, just before T.
    const side = await restoreCluster({ backup: backupDir, archive, into: join(work, "side"), port: live.port + 1000, target: { time: T } });
    started.push(side);
    const sideOwner = new pg.Client({ connectionString: side.connectionString() });
    await sideOwner.connect();
    assert.deepEqual(sameSums(atT.a, await workspaceChecksums(sideOwner, "a")), [], "a, as it was at T");
    assert.deepEqual(sameSums(atT.b, await workspaceChecksums(sideOwner, "b")), [], "b, as it was at T");
    await sideOwner.end();

    const restoreUrl = `postgres://relay_restore:restore@127.0.0.1:${live.port}/relay`;
    const from = side.connectionString();
    const restoredEvents = async () =>
      tenant(live.connect, "a", async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_events WHERE action='workspace.restored'")).rows[0].n);

    // The failure path: a check that fails rolls everything back — a row pointing at nothing (undelete)…
    await assert.rejects(
      restoreWorkspace({
        from,
        to: restoreUrl,
        workspace: "a",
        mode: "undelete",
        operator: "test",
        beforeChecks: async (c) => {
          await c.query("INSERT INTO tags(workspace_id,id,name) VALUES('a','orphan-tag','Orphan')");
          await c.query("INSERT INTO conversation_tags(workspace_id,conversation_id,tag_id) VALUES('a','no-such-conversation','orphan-tag')");
        },
      }),
      (e: unknown) => e instanceof RestoreRefused && e.report.orphans.some((o) => o.child === "conversation_tags" && o.parent === "conversations") && !e.report.committed,
    );
    // …and a table that no longer matches the copy (replace).
    await assert.rejects(
      restoreWorkspace({ from, to: restoreUrl, workspace: "a", mode: "replace", aside: join(work, "aside-refused"), operator: "test", beforeChecks: (c) => c.query("DELETE FROM tags WHERE workspace_id='a' AND id IN (SELECT id FROM tags WHERE workspace_id='a' LIMIT 1)").then(() => {}) }),
      (e: unknown) => e instanceof RestoreRefused && e.report.mismatches.some((m) => m.startsWith("tags ")),
    );
    await assert.rejects(restoreWorkspace({ from, to: restoreUrl, workspace: "a", mode: "replace", operator: "test" }), RestoreError, "replace needs somewhere to set live rows aside");
    assert.deepEqual(await counts(live.connect, "a"), { conversations: a0.conversations + 1, open: 1, tagged: 0 }, "nothing of the refused restores was committed");
    assert.equal(await restoredEvents(), 0);

    // Undelete: the tags come back, the closed conversations stay closed, the later one stays.
    const undelete = await restoreWorkspace({ from, to: restoreUrl, workspace: "a", mode: "undelete", operator: "test", copyAt: T });
    assert.ok(undelete.committed);
    assert.deepEqual(await counts(live.connect, "a"), { conversations: a0.conversations + 1, open: 1, tagged: a0.tagged });
    assert.equal(undelete.tables.find((t) => t.table === "conversation_tags")!.added, a0.tagged);

    // Replace: a is as it was at T, and what came after is in the aside folder.
    const aside = join(work, "aside");
    const replace = await restoreWorkspace({ from, to: restoreUrl, workspace: "a", mode: "replace", aside, operator: "test", copyAt: T });
    assert.deepEqual(await counts(live.connect, "a"), a0);
    assert.match(readFileSync(join(aside, "conversations.jsonl"), "utf8"), /after-incident-a/);
    assert.ok(JSON.parse(readFileSync(join(aside, "restore.json"), "utf8")).committed);
    const notCompared = new Set([...replace.tables.filter((x) => x.action !== "restore").map((x) => x.table), "inbox_projection_dirty", "knowledge_index_dirty"]);
    const aNow = await workspaceChecksums(owner, "a");
    assert.deepEqual(sameSums(Object.fromEntries(Object.entries(atT.a).filter(([k]) => !notCompared.has(k))), aNow), [], "every restored table of a matches T");
    assert.deepEqual(sameSums(bLive, await workspaceChecksums(owner, "b")), [], "b untouched by both restores");
    // Recorded as the operator's, once per restore; the projections are told; the sessions, credentials and queues stayed live.
    assert.equal(await restoredEvents(), 2);
    const [event] = await tenant(live.connect, "a", async (db) => (await db.query<{ actor_name: string; via: string; details: { mode: string } }>("SELECT actor_name,via,details FROM audit_events WHERE action='workspace.restored' ORDER BY seq DESC LIMIT 1")).rows);
    assert.deepEqual([event.actor_name, event.via, event.details.mode], ["Relay restore: test", "operator", "replace"]);
    const dirty = await tenant(live.connect, "a", async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM inbox_projection_dirty")).rows[0].n);
    assert.equal(dirty, a0.conversations);
    for (const t of ["jobs", "teammate_sessions", "api_tokens"]) {
      const row = replace.tables.find((x) => x.table === t)!;
      assert.deepEqual([row.action, row.added, row.removed], ["live", 0, 0], t);
    }

    // Losing the server: a crash, then everything back from the backup and the archive.
    await archiveNow(owner);
    const beforeCrash = { a: await workspaceChecksums(owner, "a"), b: await workspaceChecksums(owner, "b") };
    await new Promise((r) => setTimeout(r, 1500)); // archive_timeout (1 s) archives the heartbeat's latest segment
    const lastWritten = beat.last();
    await crash(live.pg);
    await beat.stop();
    const full = await restoreCluster({ backup: backupDir, archive, into: join(work, "full"), port: live.port + 2000 });
    started.push(full);
    const fullOwner = new pg.Client({ connectionString: full.connectionString() });
    await fullOwner.connect();
    assert.deepEqual(sameSums(beforeCrash.a, await workspaceChecksums(fullOwner, "a")), []);
    assert.deepEqual(sameSums(beforeCrash.b, await workspaceChecksums(fullOwner, "b")), []);
    const lastRestored = (await fullOwner.query<{ at: Date }>("SELECT at FROM rehearsal_heartbeat ORDER BY n DESC LIMIT 1")).rows[0];
    await fullOwner.end();
    const lostMs = lastWritten.at - new Date(lastRestored.at).getTime();
    assert.ok(lostMs < 5000, `at most a few seconds lost with archive_timeout 1 s (${lostMs} ms)`);
  } finally {
    for (const s of started) await s.stop().catch(() => {});
    await owner.end().catch(() => {});
    await crash(live.pg).catch(() => {});
    rmSync(work, { recursive: true, force: true });
    rmSync(live.dataDir, { recursive: true, force: true });
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import { ANALYTICS_DATABASE, checkDatabase, connected, onDatabase, prepareDatabase } from "../../scripts/deploy-database";
import { hyperdriveConnection } from "../../server/postgres";
import { tenant } from "../../server/db";
import { seedFoundation } from "../../server/people";

/**
 * Hosting H1 (docs/HOSTING_STEP1.md): `npm run deploy`'s database step on a real PostgreSQL 17, run the
 * way Neon runs it: as an owner that is no superuser, but may make roles and bypasses row-level security.
 */
test("a hosted database is prepared by an owner who is no superuser, and only the runtime role is let near it", async () => {
  const port = 56100 + Math.floor(Math.random() * 800);
  const pg = new EmbeddedPostgres({ databaseDir: mkdtempSync(join(tmpdir(), "relay-deploy-")), user: "postgres", password: "postgres", port, persistent: false, onLog: () => {} });
  await pg.initialise();
  await pg.start();
  try {
    const admin = pg.getPgClient();
    await admin.connect();
    await admin.query("CREATE ROLE neondb_owner LOGIN PASSWORD 'owner' NOSUPERUSER CREATEDB CREATEROLE BYPASSRLS REPLICATION");
    await admin.query("CREATE DATABASE neondb OWNER neondb_owner");
    await admin.end();
    const owner = `postgres://neondb_owner:owner@127.0.0.1:${port}/neondb`;
    await assert.rejects(prepareDatabase("postgres://o:p@ep-x-pooler.eu-west-2.aws.neon.tech/neondb"), /pooled address/);

    const log: string[] = [];
    const { runtimeUrl, restore } = await prepareDatabase(owner, { log: (x) => log.push(x) });
    const password = new URL(runtimeUrl).password;
    assert.ok(!log.join().includes(password), "the password is never logged");
    assert.equal(restore, false, "as on Neon, the restore role is refused, and that's said");
    assert.match(log.join("\n"), /doesn't allow the restore role/);
    assert.deepEqual(await checkDatabase(owner, runtimeUrl), []);

    // Relay's own path to it: a workspace made, and invisible from another.
    const connect = hyperdriveConnection({ connectionString: runtimeUrl });
    const names = (w: string) => tenant(connect, w, async (q) => (await q.query<{ id: string }>("SELECT id FROM workspace")).rows.map((r) => r.id));
    for (const w of ["a", "b"]) await tenant(connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: ["https://shop.example"], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    assert.deepEqual([await names("a"), await names("b")], [["a"], ["b"]]);
    await connected(runtimeUrl, async (q) => {
      assert.equal((await q.query("SELECT 1 FROM workspace")).rows.length, 0, "with no workspace named, nothing");
      await assert.rejects(q.query("CREATE TABLE x(id int)"), /permission denied/);
      await assert.rejects(q.query("SELECT * FROM relay_schema_migrations"), /permission denied/);
      assert.equal((await q.query("SELECT nextval('invoice_number_seq') AS n")).rows.length, 1, "invoices can be numbered");
    });

    // Again, as every later deploy does: nothing applied twice, the same password kept.
    const again: string[] = [];
    assert.equal((await prepareDatabase(owner, { password, log: (x) => again.push(x) })).runtimeUrl, runtimeUrl);
    assert.match(again.join("\n"), /0 migrations applied/);
    assert.deepEqual(await names("a"), ["a"]);

    // What the check is for: connecting as the owner, and a table with nothing keeping workspaces apart.
    const asOwner = await checkDatabase(owner, owner);
    assert.ok(asOwner.some((x) => /connect as neondb_owner/.test(x)) && asOwner.some((x) => /can bypass row-level security/.test(x)), asOwner.join("\n"));
    await connected(owner, (q) => q.query("CREATE TABLE left_open(id int); REVOKE ALL ON SEQUENCE invoice_number_seq FROM relay_runtime"));
    await connected(onDatabase(owner, ANALYTICS_DATABASE), (q) => q.query("SELECT set_config('relay.workspace_id','__schema__',false)").then(() => q.query("DELETE FROM relay_schema_migrations WHERE name='0002_datasets.sql'")));
    const wrong = await checkDatabase(owner, runtimeUrl);
    assert.ok(wrong.some((x) => /can't use invoice_number_seq/.test(x)), wrong.join("\n"));
    assert.ok(wrong.some((x) => /without row-level security: left_open/.test(x)) && wrong.some((x) => /reporting database is missing 1 migrations, from 0002_datasets.sql/.test(x)), wrong.join("\n"));
  } finally {
    await pg.stop();
  }
});

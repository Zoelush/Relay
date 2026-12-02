import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { testDatabase } from "./database";
import { tenant, type Sql } from "../server/db";
import { getIdentity, seedFoundation } from "../server/people";
import { runJob } from "../server/jobs";
import { upsertCompany } from "../server/companies";
import { setContactAttributes, readContactAttributes } from "../server/contact-attributes";
import { changeImport, readImport, runImport, type ImportEnvironment } from "../server/importer";
import { seedStandIn, startIntercomStandIn } from "../scripts/local-intercom";

/**
 * The Intercom importer, I1 (docs/IMPORT_STEP1.md, phase 17; plan docs/IMPORT_PLAN.md): the
 * connection (checked, sealed, never returned); a dry run that writes nothing; an import of admins,
 * tags, attributes, companies and people through the stand-in, paged, rate-limited and failing
 * once on the way; matching and filling gaps (decision 7); admins as teammates or names (5); no
 * webhooks (6); a second import writing nothing; pause, resume and cancel; per workspace; the one
 * place that sets `relay.importing`; the rollback.
 */
const TOKEN = "dG9rOmltcG9ydC10ZXN0LXRva2VuLTEyMzQ1Ng==";

test("the Intercom importer: connect, dry run, import, match and fill, no side effects, run again, pause and cancel; per workspace", async () => {
  const db = await testDatabase();
  const data = seedStandIn({ contacts: 320, companies: 60, tags: 12 });
  const standIn = await startIntercomStandIn({ token: TOKEN, data, scrollPage: 25, rateLimit: { every: 17, retryAfter: 1 }, failOn: [6] });
  const env: ImportEnvironment = { key: "k".repeat(40), intercom: { baseUrl: standIn.baseUrl, policy: { allowHosts: [standIn.host] }, maxWaitMs: 3000 } };
  const q = <T = any>(w: string, sql: string, values: unknown[] = []) => tenant(db.connect, w, async (x) => (await x.query<T>(sql, values)).rows);
  const as = <T>(w: string, f: (x: Sql) => Promise<T>) => tenant(db.connect, w, f);
  const act = (p: Record<string, unknown>, w = "a") => as(w, (x) => changeImport(x, w, "owner-" + w, crypto.randomUUID(), p, env)) as Promise<any>;
  const drain = async (runId: string, w = "a") => {
    for (let i = 0; i < 400; i++) {
      const [run] = await q<{ status: string; job_id: string }>(w, "SELECT status,job_id FROM import_runs WHERE id=$1", [runId]);
      if (run.status !== "running") return run.status;
      await runJob(db.connect, w, run.job_id, { "import.run": (job) => runImport(db.connect, env, job) });
    }
    throw new Error("the run never finished");
  };
  const run = async (mode: "dry_run" | "import") => {
    const { runId } = await act({ action: "start", mode });
    assert.equal(await drain(runId), "succeeded");
    return (await as("a", (x) => readImport(x, "a", "owner-a"))).runs.find((r) => r.id === runId) as any;
  };
  try {
    for (const w of ["a", "b"]) {
      await as(w, (x) => seedFoundation(x, w, "owner-" + w, { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await q(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('import_v1','developer_api_v1')");
    }
    // What Relay already has (decision 7): a person by external id, one by verified email, a company, a tag.
    const existing = await as("a", async (x) => {
      const byExternal = (await getIdentity(x, "a", "user", "user-1", { name: "Relay's Person 1", email: "relay-1@example.test" })).contactId;
      await setContactAttributes(x, "a", byExternal, { plan_name: "enterprise" }, { define: true });
      const byEmail = (await getIdentity(x, "a", "user", "relay-five", { name: "", email: "person5@example.test" })).contactId;
      const company = (await upsertCompany(x, "a", { company_id: "acme-1", name: "Acme in Relay", plan: "Legacy" })).id;
      await x.query("INSERT INTO tags(workspace_id,id,name) VALUES('a','vip','vip')");
      await x.query("INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) VALUES('a','owner','owner@example.test','x')");
      // A webhook listening for everything imports could set off (decision 6: nothing is).
      await x.query("INSERT INTO webhook_subscriptions(workspace_id,id,url,topics,version,secret_sealed,created_by) VALUES('a','hook','https://hooks.test/x',$1,'2026-10-20','x','owner-a')", [
        ["contact.created", "contact.tagged", "company.created", "company.updated", "company.tagged", "company.contact_attached"],
      ]);
      return { byExternal, byEmail, company };
    });
    const contactsBefore = (await q("a", "SELECT count(*)::int AS n FROM contacts"))[0].n;

    /* ---- The connection: checked with Intercom, sealed, never returned ---------------------------- */
    await assert.rejects(act({ action: "connect", token: "wrong-token-wrong-token-wrong", region: "us" }), /Intercom refused the token \(401\)/);
    await assert.rejects(act({ action: "start", mode: "dry_run" }), /Connect Intercom first/);
    await act({ action: "connect", token: TOKEN, region: "eu" });
    const page = await as("a", (x) => readImport(x, "a", "owner-a"));
    assert.deepEqual([page.connection?.appName, page.connection?.adminEmail, page.connection?.region, page.connection?.tokenHint], ["Example Co (Intercom)", "owner@example.test", "eu", "…Ng=="]);
    assert.ok(!JSON.stringify(page).includes(TOKEN), "the token never comes back");
    const [sealed] = await q("a", "SELECT token_sealed FROM import_connections");
    assert.ok(!sealed.token_sealed.includes(TOKEN), "and is sealed");
    const audit = await q("a", "SELECT action,details::text AS d FROM audit_events WHERE action LIKE 'import_connection.%'");
    assert.equal(audit.length, 1);
    assert.ok(!audit[0].d.includes(TOKEN), "the audit log never has it");

    /* ---- A dry run: everything read and judged, nothing written ------------------------------------ */
    const dry = await run("dry_run");
    assert.deepEqual(dry.counts.contact, { read: 320, created: 318, matched: 2, already: 0, skipped: 0, conflicts: 1 }, "Relay's own plan_name is already a conflict in the dry run");
    assert.ok(dry.report.examples.contact!.conflicts!.some((c: { id: string; why: string }) => c.id === "c1" && c.why === "kept Relay's plan_name"));
    assert.deepEqual([dry.counts.company.read, dry.counts.company.created, dry.counts.company.matched], [60, 59, 1]);
    assert.deepEqual([dry.counts.tag.created, dry.counts.tag.matched], [11, 1], "VIP matches vip");
    assert.deepEqual([dry.counts.admin.matched, dry.counts.admin.created], [1, 2], "the owner by email; two kept as names");
    assert.deepEqual(dry.report.discrepancies, []);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM contacts"))[0].n, contactsBefore, "a dry run writes no one");
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM import_map"))[0].n, 0);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM tags"))[0].n, 1);

    /* ---- The import -------------------------------------------------------------------------------- */
    const requestsBefore = standIn.requests();
    const done = await run("import");
    assert.ok(standIn.requests() - requestsBefore > 30, "paged, with each long tag list fetched on its own");
    assert.deepEqual([done.counts.contact.read, done.counts.contact.created, done.counts.contact.matched], [320, 318, 2]);
    assert.deepEqual(done.report.discrepancies, [], "everything read is accounted for, and in the id map");
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM contacts"))[0].n, contactsBefore + 318);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM import_map WHERE object_type='contact'"))[0].n, 320);
    // Attributes, typed as Intercom's; a name Relay can't use is renamed and reported.
    const defs = await q<{ owner_type: string; name: string; value_type: string }>("a", "SELECT owner_type,name,value_type FROM attribute_definitions WHERE owner_type IN ('contact','company') ORDER BY owner_type,name");
    assert.deepEqual(defs.map((d) => `${d.owner_type}:${d.name}:${d.value_type}`), [
      "company:Account_tier:string",
      "company:renewal_date:date",
      "contact:Seats_used:integer",
      "contact:beta_user:boolean",
      "contact:plan_name:string",
    ], "plan_name was Relay's already (text), and stays");
    assert.ok(done.report.renamed!.some((r: { from: string; to: string }) => r.from === "Seats used" && r.to === "Seats_used"));
    // A new person: a user with their external id and verified email, Intercom's times, tags and company.
    const [p3] = await q("a", "SELECT c.id,c.role,c.name,c.first_seen_at,(SELECT verified FROM contact_emails e WHERE e.contact_id=c.id) AS verified FROM contacts c WHERE c.external_id='user-3'");
    assert.deepEqual([p3.role, p3.name, p3.verified, new Date(p3.first_seen_at).toISOString()], ["user", "Person 3", true, new Date((1700000000 + 2 * 3600) * 1000).toISOString()]);
    assert.deepEqual((await as("a", (x) => readContactAttributes(x, "a", [p3.id])))[p3.id], { plan_name: "free", Seats_used: 2, beta_user: true });
    assert.equal((await q("a", "SELECT source FROM contact_companies WHERE contact_id=$1", [p3.id]))[0].source, "import");
    // A lead: unverified email, no external id.
    const [lead] = await q("a", "SELECT c.role,(SELECT verified FROM contact_emails e WHERE e.contact_id=c.id) AS verified FROM contacts c JOIN contact_emails e ON e.contact_id=c.id WHERE e.email='person10@example.test'");
    assert.deepEqual([lead.role, lead.verified], ["lead", false]);
    // More than ten tags: the rest fetched from the contact's own list.
    const [p13] = await q("a", "SELECT id FROM contacts WHERE external_id='user-13'");
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM contact_tags WHERE contact_id=$1 AND source='import'", [p13.id]))[0].n, 12);
    // Matched people: Relay's values kept (a conflict), gaps filled, Intercom's tags and companies added.
    assert.equal((await as("a", (x) => readContactAttributes(x, "a", [existing.byExternal])))[existing.byExternal].plan_name, "enterprise");
    assert.ok(done.report.examples.contact!.conflicts!.some((c: { id: string; why: string }) => c.id === "c1" && c.why === "kept Relay's plan_name"));
    assert.equal((await q("a", "SELECT name FROM contacts WHERE id=$1", [existing.byExternal]))[0].name, "Relay's Person 1", "a name Relay has is kept");
    assert.equal((await q("a", "SELECT relay_id FROM import_map WHERE object_type='contact' AND source_id='c5'"))[0].relay_id, existing.byEmail, "a lead matched by a verified email");
    assert.equal((await q("a", "SELECT name FROM contacts WHERE id=$1", [existing.byEmail]))[0].name, "Person 5", "an empty name is filled");
    // The matched company: its plan kept, its empty website filled.
    assert.deepEqual(Object.values((await q("a", "SELECT name,plan,website FROM companies WHERE id=$1", [existing.company]))[0]), ["Acme in Relay", "Legacy", "https://company1.example"]);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM companies"))[0].n, 60);
    // Admins (decision 5).
    assert.deepEqual(await q("a", "SELECT source_id,teammate_id FROM import_admins ORDER BY source_id"), [
      { source_id: "a1", teammate_id: "owner" },
      { source_id: "a2", teammate_id: null },
      { source_id: "a3", teammate_id: null },
    ]);
    // Decision 6: nothing set off.
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM webhook_events"))[0].n, 0, "no webhooks");
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM conversations"))[0].n, 0);

    /* ---- Again: nothing written twice --------------------------------------------------------------- */
    const again = await run("import");
    assert.deepEqual([again.counts.contact.already, again.counts.contact.created, again.counts.company.already, again.counts.tag.already], [320, 0, 60, 12]);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM contacts"))[0].n, contactsBefore + 318);

    /* ---- Pause, resume, cancel; one run at a time -------------------------------------------------- */
    const { runId } = await act({ action: "start", mode: "dry_run" });
    await assert.rejects(act({ action: "start", mode: "import" }), /already going/);
    await act({ action: "pause", runId });
    const [paused] = await q<{ job_id: string }>("a", "SELECT job_id FROM import_runs WHERE id=$1", [runId]);
    await runJob(db.connect, "a", paused.job_id, { "import.run": (job) => runImport(db.connect, env, job) });
    assert.equal((await q("a", "SELECT checkpoint->>'stage' AS s FROM import_runs WHERE id=$1", [runId]))[0].s, null, "a paused run doesn't move");
    await act({ action: "resume", runId });
    const [resumed] = await q<{ job_id: string }>("a", "SELECT job_id FROM import_runs WHERE id=$1", [runId]);
    await runJob(db.connect, "a", resumed.job_id, { "import.run": (job) => runImport(db.connect, env, job) });
    assert.equal((await q("a", "SELECT checkpoint->>'stage' AS s FROM import_runs WHERE id=$1", [runId]))[0].s, "tags", "it carries on");
    await assert.rejects(act({ action: "disconnect" }), /Finish or cancel the run first/);
    await act({ action: "cancel", runId });
    assert.equal(await drain(runId), "cancelled");
    assert.ok((await q("a", "SELECT 1 FROM audit_events WHERE action='import.cancelled'")).length);

    /* ---- Per workspace ------------------------------------------------------------------------------ */
    assert.equal((await as("b", (x) => readImport(x, "b", "owner-b"))).connection, null);
    assert.deepEqual((await as("b", (x) => readImport(x, "b", "owner-b"))).runs, []);
    await assert.rejects(act({ action: "cancel", runId }, "b"), /No such run/);
    await assert.rejects(act({ action: "start", mode: "import" }, "b"), /Connect Intercom first/);
    assert.equal((await q("b", "SELECT count(*)::int AS n FROM import_map"))[0].n, 0);

    /* ---- Only the importer sets relay.importing (importConversation reads it, to refuse anyone else) ----------------------------------------------------- */
    const offenders: string[] = [];
    for (const dir of ["server", "workers", "scripts", "lib", "app"]) {
      const files = (await readdir(dir, { recursive: true }).catch(() => [])) as string[];
      for (const f of files.filter((x) => /\.(ts|tsx)$/.test(x)))
        if (`${dir}/${f}` !== "server/importer.ts" && (await readFile(`${dir}/${f}`, "utf8")).includes("set_config('relay.importing'")) offenders.push(`${dir}/${f}`);
    }
    assert.deepEqual(offenders, [], "only server/importer.ts stops side effects for an import");

    /* ---- The rollback --------------------------------------------------------------------------------- */
    const rollback = await readFile("db/rollback/0116_intercom_import.sql", "utf8");
    // Run whole, as a migration is: the function's body has semicolons of its own.
    await db.pg.exec(rollback);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM contact_companies WHERE source='import'"))[0].n, 0, "imported memberships count as the API's");
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM contacts"))[0].n, contactsBefore + 318, "what was imported stays");
  } finally {
    await standIn.close();
    await db.close();
  }
});

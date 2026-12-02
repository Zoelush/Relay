import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { analyticsDatabase, testDatabase } from "./database";
import { tenant, type Sql } from "../server/db";
import { seedFoundation } from "../server/people";
import { runJob } from "../server/jobs";
import { projectJob } from "../server/analytics";
import { changeImport, readImport, runImport, type ImportEnvironment } from "../server/importer";
import { importConversation } from "../server/conversations";
import { seedStandIn, startIntercomStandIn } from "../scripts/local-intercom";

/**
 * Importing conversations, I2a (docs/IMPORT_STEP2.md, phase 17; decisions 6 and 9 to 11): every
 * part at its original time and by its original author (a teammate, a former teammate or a bot by
 * name); notes internal; states, cycles, assignee, rating, priority and tags as Intercom had them;
 * email kept as email where Relay has it, other channels as messenger history (reported); nothing
 * set off (no workflow, Zoe, delivery, SLA, unread mark or webhook); reports count the history; a
 * second run writes nothing; only an import writes one; the rollback.
 */
const TOKEN = "dG9rOmNvbnZlcnNhdGlvbnMtdGVzdC10b2tlbg==";

test("imported conversations: original times and authors, states and cycles, channels, nothing set off, counted in reports; per workspace", async () => {
  const db = await testDatabase();
  const store = await analyticsDatabase();
  const data = seedStandIn({ contacts: 30, companies: 4, conversations: 40 });
  const standIn = await startIntercomStandIn({ token: TOKEN, data });
  const env: ImportEnvironment = { key: "k".repeat(40), intercom: { baseUrl: standIn.baseUrl, policy: { allowHosts: [standIn.host] } } };
  const q = <T = any>(w: string, sql: string, values: unknown[] = []) => tenant(db.connect, w, async (x) => (await x.query<T>(sql, values)).rows);
  const as = <T>(w: string, f: (x: Sql) => Promise<T>) => tenant(db.connect, w, f);
  const act = (p: Record<string, unknown>, w = "a") => as(w, (x) => changeImport(x, w, "owner-" + w, crypto.randomUUID(), p, env)) as Promise<any>;
  const run = async (mode: "dry_run" | "import") => {
    const { runId } = await act({ action: "start", mode });
    for (let i = 0; i < 200; i++) {
      const [r] = await q<{ status: string; job_id: string }>("a", "SELECT status,job_id FROM import_runs WHERE id=$1", [runId]);
      if (r.status !== "running") break;
      await runJob(db.connect, "a", r.job_id, { "import.run": (job) => runImport(db.connect, env, job) });
    }
    return (await as("a", (x) => readImport(x, "a", "owner-a"))).runs.find((r) => r.id === runId) as any;
  };
  try {
    for (const w of ["a", "b"]) {
      await as(w, (x) => seedFoundation(x, w, "owner-" + w, { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      // Everything an imported conversation could set off, on.
      await q(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('import_v1','channels_v1','channel_email_v1','ai_agent_v1','workflows_v1','sla_v1','routing_v1','reports_v1','knowledge_v1')");
    }
    await q("a", "INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) VALUES('a','owner','owner@example.test','x')");
    await q("a", "INSERT INTO webhook_subscriptions(workspace_id,id,url,topics,version,secret_sealed,created_by) VALUES('a','hook','https://hooks.test/x',$1,'2026-10-20','x','owner-a')", [
      ["conversation.created", "conversation.customer_replied", "conversation.teammate_replied", "conversation.closed", "conversation.assigned", "conversation.rated"],
    ]);
    await act({ action: "connect", token: TOKEN, region: "us" });

    /* ---- A dry run counts the conversations and their parts, and writes none ---------------------- */
    const dry = await run("dry_run");
    assert.equal(dry.status, "succeeded");
    assert.deepEqual([dry.counts.conversation.read, dry.counts.conversation.created], [40, 40]);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM conversations"))[0].n, 0);

    /* ---- The import ---------------------------------------------------------------------------------- */
    const done = await run("import");
    assert.equal(done.status, "succeeded", done.error ?? "");
    assert.deepEqual(done.report.discrepancies, []);
    assert.deepEqual([done.counts.conversation.read, done.counts.conversation.created, done.counts.conversation.skipped], [40, 40, 0]);
    assert.ok(done.counts.part.skipped >= 40, "Intercom's attribute-update parts aren't imported");
    assert.ok(done.report.examples.part.skipped.some((s: any) => s.why === "Intercom's conversation_attribute_updated_by_admin parts aren't imported"));
    const id = async (source: string) => (await q<{ relay_id: string }>("a", "SELECT relay_id FROM import_map WHERE object_type='conversation' AND source_id=$1", [source]))[0].relay_id;

    // conv1 (i=0): closed, assigned to the former teammate, rated, a bot's reply, an attachment, tagged, priority, truncated.
    const c1 = await id("conv1");
    const [conv] = await q("a", "SELECT status,assigned,rating,priority,channel,imported_from,created_at,updated_at,first_response_ms,last_contact_reply_at,sla_policy_id FROM conversations WHERE id=$1", [c1]);
    assert.deepEqual(
      [conv.status, conv.assigned, conv.rating, conv.priority, conv.channel, conv.imported_from, conv.sla_policy_id],
      ["closed", "", 4, true, "messenger", "intercom", null],
      "the former teammate isn't assignable, so it's unassigned",
    );
    assert.equal(new Date(conv.created_at).toISOString(), new Date(1750000000 * 1000).toISOString(), "its original time");
    assert.equal(Number(conv.first_response_ms), 300_000);
    const parts = await q<{ kind: string; author_type: string; author_id: string; audience: string; body: string; data: any; created_at: Date }>(
      "a",
      "SELECT kind,author_type,author_id,audience,body,data,created_at FROM conversation_parts WHERE conversation_id=$1 ORDER BY seq",
      [c1],
    );
    assert.deepEqual(
      parts.map((p) => p.kind),
      ["state_change", "customer_message", "teammate_reply", "internal_note", "customer_message", "teammate_reply", "customer_message", "customer_message", "state_change", "rating"],
      "an assignment to a former teammate leaves it unassigned, so it's no change",
    );
    assert.ok((await q("a", "SELECT 1 FROM conversation_parts WHERE conversation_id=$1 AND kind='assignment_change'", [await id("conv2")])).length, "an assignment to a teammate is kept");
    const reply = parts.find((p) => p.kind === "teammate_reply")!;
    assert.deepEqual([reply.author_id, reply.data.authorName, reply.data.imported, new Date(reply.created_at).toISOString()], ["intercom:a2", "Former Agent", "intercom", new Date((1750000000 + 300) * 1000).toISOString()]);
    const bot = parts.filter((p) => p.kind === "teammate_reply")[1];
    assert.deepEqual([bot.author_id, bot.data.authorName], ["intercom-bot:fin", "Fin (Intercom)"], "a bot, by name (decision 11)");
    assert.equal(parts.find((p) => p.kind === "internal_note")!.audience, "internal");
    assert.equal(parts.find((p) => p.kind === "internal_note")!.author_id, "owner", "a matched admin is the teammate");
    assert.ok(parts.some((p) => p.body === "(Attachment: receipt.pdf)"), "an attachment-only message names its file (I2b re-hosts it)");
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM conversation_cycles WHERE conversation_id=$1 AND closed_at IS NOT NULL", [c1]))[0].n, 1);
    assert.equal((await q("a", "SELECT tag_id FROM conversation_tags WHERE conversation_id=$1", [c1]))[0].tag_id, (await q("a", "SELECT relay_id FROM import_map WHERE object_type='tag' AND source_id='t1'"))[0].relay_id);
    assert.ok(done.report.examples.conversation.conflicts.some((c: any) => c.id === "conv1" && c.why === "Intercom sent 9 of its 12 parts"));
    // Open and snoozed ones as they were (decision 9), with their assignee where they're a teammate.
    const [open] = await q("a", "SELECT status,assigned FROM conversations WHERE id=$1", [await id("conv2")]);
    assert.deepEqual([open.status, open.assigned], ["open", "owner"]);
    const [snoozed] = await q("a", "SELECT status,snooze_until FROM conversations WHERE id=$1", [await id("conv3")]);
    assert.deepEqual([snoozed.status, new Date(snoozed.snooze_until).toISOString()], ["snoozed", "2030-01-01T00:00:00.000Z"]);
    // Channels (decision 10): email stays email; Twitter is messenger history, reported.
    assert.equal((await q("a", "SELECT channel FROM conversations WHERE id=$1", [await id("conv4")]))[0].channel, "email");
    assert.equal((await q("a", "SELECT data->>'subject' AS s FROM conversation_parts WHERE conversation_id=$1 AND kind='customer_message' ORDER BY seq LIMIT 1", [await id("conv4")]))[0].s, "Order 1003");
    assert.equal((await q("a", "SELECT channel FROM conversations WHERE id=$1", [await id("conv9")]))[0].channel, "messenger");
    assert.ok(done.report.examples.conversation.conflicts.some((c: any) => c.id === "conv9" && c.why === "arrived on Intercom's twitter, kept as messenger history"));
    // Searchable, as any conversation.
    assert.ok((await q("a", "SELECT 1 FROM conversation_search_documents WHERE conversation_id=$1", [c1])).length);

    /* ---- Nothing set off (decision 6) --------------------------------------------------------------- */
    const kinds = (await q<{ kind: string }>("a", "SELECT DISTINCT kind FROM jobs ORDER BY kind")).map((r) => r.kind);
    assert.deepEqual(kinds, ["analytics.project", "import.run"], "no Zoe, workflow, delivery or link job");
    for (const table of ["channel_deliveries", "webhook_events", "sla_clocks", "notifications", "conversation_unread", "workflow_runs"])
      assert.equal((await q("a", `SELECT count(*)::int AS n FROM ${table}`))[0].n, 0, `nothing in ${table}`);

    /* ---- Reports count the history ------------------------------------------------------------------ */
    const projections = await q<{ id: string }>("a", "SELECT id FROM jobs WHERE kind='analytics.project'");
    for (const j of projections) await runJob(db.connect, "a", j.id, { "analytics.project": (job) => projectJob(db.connect, { connect: store.connect }, job) });
    const facts = (await tenant(store.connect, "a", (x) => x.query<{ n: number; rated: number; closed: number }>("SELECT count(*)::int AS n,count(rating)::int AS rated,count(first_closed_at)::int AS closed FROM a_conversations"))).rows[0];
    assert.deepEqual([facts.n, facts.closed], [40, 32]);
    assert.ok(facts.rated > 0);

    /* ---- Again: nothing twice ------------------------------------------------------------------------ */
    const again = await run("import");
    assert.deepEqual([again.counts.conversation.already, again.counts.conversation.created], [40, 0]);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM conversations"))[0].n, 40);

    /* ---- Only an import writes one; per workspace ------------------------------------------------------ */
    await assert.rejects(
      as("a", (x) => importConversation(x, "a", { brandId: "default", identityId: "x", channel: "messenger", title: "x", createdAt: new Date().toISOString(), parts: [], final: { status: "open", snoozeUntil: null, assigned: "", priority: false }, tagIds: [] })),
      /Only an import writes imported conversations/,
    );
    assert.equal((await q("b", "SELECT count(*)::int AS n FROM conversations"))[0].n, 0);
    assert.deepEqual((await as("b", (x) => readImport(x, "b", "owner-b"))).runs, []);

    /* ---- The rollback --------------------------------------------------------------------------------- */
    await db.pg.exec(await readFile("db/rollback/0117_imported_conversations.sql", "utf8"));
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM conversations"))[0].n, 40, "they stay, as ordinary conversations");
  } finally {
    await standIn.close();
    await store.close();
    await db.close();
  }
});

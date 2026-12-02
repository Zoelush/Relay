import test from "node:test";
import assert from "node:assert/strict";
import { testDatabase } from "./database";
import { tenant, type Sql } from "../server/db";
import { seedFoundation } from "../server/people";
import { runJob } from "../server/jobs";
import { changeImport, readImport, runImport, type ImportEnvironment } from "../server/importer";
import { localAttachmentStorage } from "../scripts/local-storage";
import { seedStandIn, startIntercomStandIn } from "../scripts/local-intercom";

/**
 * Importing attachments, conversation attributes and tickets, I2b (docs/IMPORT_STEP3.md, phase 17;
 * decisions 13 to 16): files re-hosted as uploads are (checked, scanned, stored clean) or kept as
 * names with the reason; conversation attributes defined from Intercom's, misfits reported; ticket
 * types matched or made with their states and fields; a converted conversation becomes its ticket;
 * back-office and tracker tickets internal and linked; nothing set off; a second run writes nothing.
 */
const TOKEN = "dG9rOnRpY2tldHMtdGVzdC10b2tlbi0xMjM0NQ==";

test("imported attachments, conversation attributes and tickets: re-hosted or reported, typed, linked, nothing set off; per workspace", async () => {
  const db = await testDatabase();
  const files = localAttachmentStorage();
  const data = seedStandIn({ contacts: 12, companies: 2, conversations: 8, tickets: true });
  const standIn = await startIntercomStandIn({ token: TOKEN, data });
  const env: ImportEnvironment = {
    key: "k".repeat(40),
    intercom: { baseUrl: standIn.baseUrl, policy: { allowHosts: [standIn.host] } },
    storage: files.storage,
    downloads: { allowHosts: [standIn.host] },
  };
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
  const conversationOf = async (kind: string, source: string) => (await q<{ relay_id: string }>("a", "SELECT relay_id FROM import_map WHERE object_type=$1 AND source_id=$2", [kind, source]))[0]?.relay_id;
  try {
    for (const w of ["a", "b"]) {
      await as(w, (x) => seedFoundation(x, w, "owner-" + w, { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await q(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('import_v1','tickets_v1','reports_v1','workflows_v1','ai_agent_v1','sla_v1')");
    }
    await q("a", "INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) VALUES('a','owner','owner@example.test','x')");
    // A ticket type Relay has already, by Intercom's name, and a conversation attribute too.
    await q("a", "INSERT INTO attribute_definitions(workspace_id,id,name,owner_type,value_type) VALUES('a','order-number','order number','conversation','string')");
    await act({ action: "connect", token: TOKEN, region: "us" });

    /* ---- A dry run: judged, nothing written or downloaded --------------------------------------------- */
    const dry = await run("dry_run");
    assert.equal(dry.status, "succeeded", dry.error ?? "");
    assert.deepEqual([dry.counts.ticket.read, dry.counts.ticket.created], [4, 4]);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM tickets"))[0].n, 0);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM attachments"))[0].n, 0);

    /* ---- The import ------------------------------------------------------------------------------------ */
    const done = await run("import");
    assert.equal(done.status, "succeeded", done.error ?? "");
    assert.deepEqual(done.report.discrepancies, []);

    // Files (decision 16): re-hosted as uploads are, or kept as names with the reason.
    const c1 = await conversationOf("conversation", "conv1");
    const hosted = await q<{ name: string; status: string; clean_key: string; audience: string; size: string }>("a", "SELECT name,status,clean_key,audience,size FROM attachments WHERE conversation_id=$1 ORDER BY name", [c1]);
    assert.deepEqual(hosted.map((h) => [h.name, h.status, h.audience]), [
      ["photo.png", "clean", "customer_visible"],
      ["receipt.pdf", "clean", "customer_visible"],
    ]);
    assert.ok(hosted.every((h) => h.clean_key.endsWith("/clean")), "stored as clean objects");
    const filePart = (await q<{ data: any; created_at: Date }>("a", "SELECT data,created_at FROM conversation_parts WHERE conversation_id=$1 AND kind='attachment' AND data->>'name'='photo.png'", [c1]))[0];
    assert.equal(new Date(filePart.created_at).toISOString(), new Date((1750000000 + 965) * 1000).toISOString(), "at its message's time");
    assert.equal(filePart.data.imported, "intercom");
    const rest = (await q<{ body: string }>("a", "SELECT body FROM conversation_parts WHERE conversation_id=$1 AND body LIKE 'Here are the rest.%'", [c1]))[0].body;
    assert.equal(rest, "Here are the rest.\n(Attachment: notes.docx, virus.txt, fake.png, huge.pdf)");
    const why = done.report.examples.attachment.skipped.map((s: any) => s.why);
    for (const reason of ["a type Relay doesn't take (application/vnd.openxmlformats-officedocument.wordprocessingml.document)", "the scan rejected it", "its contents aren't the type Intercom says", "over 10 MB"])
      assert.ok(why.includes(reason), reason);
    assert.deepEqual([done.counts.attachment.created, done.counts.attachment.skipped], [4, 4], "receipts on two conversations, a photo on a conversation and on a ticket");

    // Conversation attributes (decision 15): matched or defined, typed; relationships skipped; misfits reported.
    const defs = await q<{ name: string; value_type: string; options: string[] | null }>("a", "SELECT name,value_type,options FROM attribute_definitions WHERE owner_type='conversation' ORDER BY lower(name)");
    assert.deepEqual(
      defs.map((d) => `${d.name}:${d.value_type}`),
      ["Approved by finance:boolean", "order number:string", "Refund amount:float", "Region:options", "Severity:options"],
      "Relay's own order number is matched by name",
    );
    assert.ok(done.report.examples.conversation_attribute.skipped.some((s: any) => s.id === "Linked record"));
    const values = await q<{ attribute_id: string; string_value: string | null; float_value: number | null; option_values: string[] | null }>("a", "SELECT attribute_id,string_value,float_value,option_values FROM conversation_attribute_values WHERE conversation_id=$1 ORDER BY attribute_id", [c1]);
    assert.equal(values.length, 3);
    assert.ok(values.some((v) => v.attribute_id === "order-number" && v.string_value === "A-1000"));
    assert.ok(values.some((v) => Number(v.float_value) === 12.5));
    assert.ok(values.some((v) => JSON.stringify(v.option_values) === '["EMEA"]'));
    assert.ok(done.report.examples.conversation.conflicts.some((c: any) => c.id === "conv3" && c.why === "its Refund amount doesn't fit Relay's (float)"));

    // Ticket types (decision 13): made with their states (by kind) and fields.
    const types = await q<{ id: string; name: string; category: string }>("a", "SELECT id,name,category FROM ticket_types ORDER BY name");
    assert.deepEqual(types.map((t) => [t.name, t.category]), [
      ["Bug report", "customer"],
      ["Engineering tracker", "tracker"],
      ["Refund approval", "back_office"],
    ]);
    const bug = types[0].id;
    assert.deepEqual((await q<{ name: string; kind: string }>("a", "SELECT name,kind FROM ticket_states WHERE type_id=$1 ORDER BY position", [bug])).map((s) => [s.name, s.kind]), [
      ["New", "submitted"],
      ["Investigating", "in_progress"],
      ["Waiting on you", "waiting_on_customer"],
      ["Fixed", "resolved"],
    ]);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM ticket_transitions WHERE type_id=$1", [bug]))[0].n, 12, "every state to every other");
    assert.deepEqual((await q<{ attribute_id: string }>("a", "SELECT attribute_id FROM ticket_type_attributes WHERE type_id=$1 ORDER BY position", [bug])).map((r) => r.attribute_id).length, 2, "Severity and order number");

    // A converted conversation becomes its ticket, not a second copy.
    const c5 = await conversationOf("conversation", "conv5");
    assert.equal(await conversationOf("ticket", "conv5"), c5);
    const [t5] = await q<{ state: string; kind: string }>("a", "SELECT s.name AS state,s.kind FROM tickets t JOIN ticket_states s ON s.workspace_id=t.workspace_id AND s.id=t.state_id WHERE t.conversation_id=$1", [c5]);
    assert.deepEqual([t5.state, t5.kind], ["Investigating", "in_progress"]);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM conversations"))[0].n, 8 + 3, "eight conversations and three new tickets");

    // A customer ticket of its own: its description, its file, the reply; resolved and closed.
    const k1 = await conversationOf("ticket", "tk-1");
    const [k1c] = await q("a", "SELECT title,status,visibility FROM conversations WHERE id=$1", [k1]);
    assert.deepEqual([k1c.title, k1c.status, k1c.visibility], ["The app crashes on login", "closed", "customer"]);
    assert.deepEqual(
      (await q<{ kind: string; body: string }>("a", "SELECT kind,body FROM conversation_parts WHERE conversation_id=$1 AND kind IN ('customer_message','teammate_reply','attachment') ORDER BY seq", [k1])).map((p) => p.kind),
      ["customer_message", "customer_message", "attachment", "teammate_reply"],
    );
    assert.equal((await q<{ s: string }>("a", "SELECT s.kind AS s FROM tickets t JOIN ticket_states s ON s.workspace_id=t.workspace_id AND s.id=t.state_id WHERE t.conversation_id=$1", [k1]))[0].s, "resolved");
    assert.ok((await q("a", "SELECT 1 FROM conversation_attribute_values WHERE conversation_id=$1 AND attribute_id='order-number' AND string_value='A-77'", [k1])).length);

    // Back-office and tracker tickets (decision 14): internal, no customer, linked as in Intercom.
    const track = await conversationOf("ticket", "tk-track");
    const refund = await conversationOf("ticket", "tk-refund");
    for (const id of [track, refund]) {
      const [row] = await q("a", "SELECT visibility,primary_identity_id FROM conversations WHERE id=$1", [id]);
      assert.deepEqual([row.visibility, row.primary_identity_id], ["internal", null]);
    }
    assert.equal((await q("a", "SELECT audience FROM conversation_parts WHERE conversation_id=$1 AND kind='internal_note'", [track]))[0].audience, "internal");
    const links = await q<{ ticket_id: string; conversation_id: string; kind: string }>("a", "SELECT ticket_id,conversation_id,kind FROM ticket_links ORDER BY kind,conversation_id");
    assert.deepEqual(
      links.map((l) => [l.ticket_id, l.conversation_id, l.kind]).sort(),
      [
        [refund, k1, "back_office"],
        [track, c5, "tracker"],
        [track, k1, "tracker"],
      ].sort(),
    );
    assert.equal((await q("a", "SELECT count(DISTINCT number)::int AS n FROM tickets"))[0].n, 4, "each numbered");

    /* ---- Nothing set off -------------------------------------------------------------------------------- */
    assert.deepEqual((await q<{ kind: string }>("a", "SELECT DISTINCT kind FROM jobs ORDER BY kind")).map((r) => r.kind), ["analytics.project", "import.run"], "no scan job either: files were scanned as they came");
    for (const table of ["channel_deliveries", "webhook_events", "sla_clocks", "notifications"]) assert.equal((await q("a", `SELECT count(*)::int AS n FROM ${table}`))[0].n, 0, table);

    /* ---- Again: nothing twice ------------------------------------------------------------------------------ */
    const again = await run("import");
    assert.deepEqual([again.counts.ticket.already, again.counts.ticket.created], [4, 0]);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM tickets"))[0].n, 4);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM attachments"))[0].n, 4);

    /* ---- Per workspace --------------------------------------------------------------------------------------- */
    for (const table of ["tickets", "ticket_types", "attachments", "ticket_links"]) assert.equal((await q("b", `SELECT count(*)::int AS n FROM ${table}`))[0].n, 0, table);
  } finally {
    await standIn.close();
    await db.close();
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { getIdentity, seedFoundation } from "../server/people";
import { command } from "../server/conversations";
import { runJob, type Job } from "../server/jobs";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { memoryVectorStore, testEmbedder, type IndexEnvironment } from "../server/knowledge-index";
import { standInAnswerModel, standInClassifier, standInReranker, type RerankPort } from "../server/ai-model";
import type { AiEnvironment } from "../server/ai-agent";
import { parseTriage, runCopilotTriage } from "../server/copilot";
import { standInCopilotModel, type CopilotModel, type CopilotPrompt } from "../server/copilot-model";

/** The agent copilot, K4 (phase 10; docs/COPILOT_STEP4.md): titles, topics and similar conversations. */

test("copilot's title and topic: read from the reply as given, cut to length, only Zoe's topics", () => {
  const topics = [
    { name: "Shipping", description: "", keywords: [] },
    { name: "Billing", description: "", keywords: [] },
  ];
  assert.deepEqual(parseTriage("Title: \"Parcel never arrived\"\nTopic: shipping", topics), { title: "Parcel never arrived", topic: "Shipping" });
  assert.deepEqual(parseTriage("Title: Refund   for order\nTopic: none", topics), { title: "Refund for order", topic: null });
  assert.deepEqual(parseTriage("Title: x\nTopic: Returns", topics), { title: "x", topic: null });
  assert.equal(parseTriage("Title: " + "word ".repeat(40), topics).title!.length <= 80, true);
  assert.deepEqual(parseTriage("I can't help with that.", topics), { title: null, topic: null });
});

test("copilot titles and topics once a conversation reaches the team, never over a teammate's, records corrections; finds similar resolved conversations within scope; shows each teammate's copilot", async () => {
  const db = await testDatabase();
  const index: IndexEnvironment = { embedders: [testEmbedder()], vectors: memoryVectorStore() };
  const reranked: string[][] = [];
  let rerankFails = false;
  const stand = standInReranker();
  const rerank: RerankPort = {
    model: "stand-in-rerank",
    score: async (q, texts) => {
      if (rerankFails) throw new Error("reranker down");
      reranked.push([q, ...texts]);
      return stand.score(q, texts);
    },
  };
  const prompts: CopilotPrompt[] = [];
  const written = standInCopilotModel({ pieceDelayMs: 0 });
  const copilot: CopilotModel = { ...written, write: (p, onText, o) => (prompts.push(p), written.write(p, onText, o)) };
  const ai: AiEnvironment = { model: standInAnswerModel(), rerank, index, classify: standInClassifier(), copilot };
  const env: ApiEnvironment = {
    connect: db.connect,
    sessionSecret: "s".repeat(40),
    identityMaster: "m".repeat(40),
    bridgeSecret: "b".repeat(40),
    realtimeUrl: "wss://relay.test/realtime",
    storageTransport: "local-pglite",
    knowledgeIndex: index,
    ai,
  };
  const sql = <T = any>(w: string, text: string, values: unknown[] = []) => tenant(db.connect, w, async (q) => (await q.query<T>(text, values)).rows);
  const handlers = { "copilot.triage": (job: Job) => runCopilotTriage(db.connect, ai, job) };
  const queued = async (w = "a") => (await sql<{ id: string }>(w, "SELECT id FROM jobs WHERE kind='copilot.triage' AND state='queued' ORDER BY created_at")).map((r) => r.id);
  const runQueued = async (w = "a") => {
    for (const j of await queued(w)) await runJob(db.connect, w, j, handlers);
  };
  const agent = async (path: string, data?: unknown, principal = "owner-a", workspace = "a") => {
    const r = await bridgeAgentRequest(
      new Request("https://app.test/api/agent/" + path, {
        method: data === undefined ? "GET" : "POST",
        headers: { origin: "https://app.test", "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      }),
      principal,
      { RELAY_AGENT_INBOX_V1: "true", RELAY_STORAGE_AUTHORITY: "postgres", RELAY_API_ORIGIN: "https://relay.test", RELAY_WORKSPACE_ID: workspace, RELAY_BRIDGE_SECRET: env.bridgeSecret },
      (r) => handleApi(r, env),
    );
    return { status: r.status, body: (await r.json()) as any };
  };
  let n = 0;
  const as = (principal: string) => ({ type: "teammate" as const, principal });
  /** A customer starts a conversation (and optionally it's resolved). */
  const start = (w: string, text: string, opts: { closed?: boolean; reply?: string } = {}) =>
    tenant(db.connect, w, async (q) => {
      const identity = await getIdentity(q, w, "user", "k4-" + ++n, { name: "Ada Lovelace", email: `k4-${n}@customer.example` });
      const contact = { type: "contact" as const, identityId: identity.identityId, brandId: "default" };
      const { conversationId } = (await command(q, w, contact, "copilot-k4-start-" + n, { action: "start", text })) as { conversationId: string };
      if (opts.reply) await command(q, w, as("owner-" + w), "copilot-k4-reply-" + n, { action: "reply", conversationId, text: opts.reply });
      if (opts.closed) await command(q, w, as("owner-" + w), "copilot-k4-close-" + n, { action: "close", conversationId });
      return { conversationId, contact };
    });
  const say = (w: string, principal: string, p: Record<string, unknown>) => tenant(db.connect, w, (q) => command(q, w, as(principal), "copilot-k4-cmd-" + ++n, p as unknown as Parameters<typeof command>[4]));
  try {
    for (const w of ["a", "b"]) {
      await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: [], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE workspace_id=$1 AND name IN ('ai_agent_v1','settings_v1','copilot_v1')", [w]);
      // Zoe's topics (decision 4); she isn't answering.
      await sql(
        w,
        `INSERT INTO ai_agents(workspace_id,id,name,enabled,never_handle) VALUES($1,'default','Zoe',false,$2)
         ON CONFLICT(workspace_id,id) DO UPDATE SET enabled=false,never_handle=EXCLUDED.never_handle`,
        [w, JSON.stringify([
          { name: "Shipping", description: "Parcels and delivery", keywords: ["parcel", "delivery"] },
          { name: "Billing", description: "Refunds and invoices", keywords: ["refund", "invoice"] },
        ])],
      );
    }
    await sql("a", "INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES('a','agent-1','agent-1-a','Agent one','agent')");
    await sql("a", "INSERT INTO teammates(workspace_id,id,principal_id,name,role_id,seat) VALUES('a','light-1','light-1-a','Light one','agent','limited')");

    // A conversation reaches the team: one job, which titles it and chooses its topic.
    const { conversationId: id, contact } = await start("a", "My parcel never arrived. It was due on Monday and the tracking hasn't moved.");
    assert.equal((await queued()).length, 1);
    await tenant(db.connect, "a", (q) => command(q, "a", contact, "copilot-k4-more", { action: "reply", conversationId: id, text: "Any news?" }));
    assert.equal((await queued()).length, 1, "one job waits; another message queues no second");
    await runQueued();
    const [c] = await sql("a", "SELECT title,title_source,topics FROM conversations WHERE id=$1", [id]);
    assert.deepEqual(c, { title: "My parcel never arrived", title_source: "copilot", topics: ["Shipping"] });
    assert.match(prompts[0].user, /<topics>\n- Shipping: Parcels and delivery\n- Billing: Refunds and invoices\n<\/topics>/);
    assert.match(prompts[0].system, /Title: /);
    // Timeline events by Copilot, for teammates only; and the call recorded with no teammate.
    assert.deepEqual(
      await sql("a", "SELECT author_type,author_id,audience,data->>'attribute' AS attribute FROM conversation_parts WHERE conversation_id=$1 AND kind='attribute_change' ORDER BY seq", [id]),
      [
        { author_type: "system", author_id: "copilot", audience: "internal", attribute: "title" },
        { author_type: "system", author_id: "copilot", audience: "internal", attribute: "topics" },
      ],
    );
    assert.deepEqual(await sql("a", "SELECT capability,teammate_id FROM ai_model_calls WHERE kind='copilot' AND conversation_id=$1", [id]), [{ capability: "triage", teammate_id: null }]);
    // Done once: a later message queues nothing.
    await tenant(db.connect, "a", (q) => command(q, "a", contact, "copilot-k4-later", { action: "reply", conversationId: id, text: "Hello?" }));
    assert.equal((await queued()).length, 0);

    // The header reads it; the agent app sees who gave the title.
    assert.deepEqual((await agent("copilot-triage?conversation=" + id)).body, { titleSource: "copilot", title: "My parcel never arrived", topic: "Shipping", topics: ["Shipping", "Billing"] });
    assert.equal((await agent("copilot-triage?conversation=" + id, undefined, "owner-b", "b")).status, 404);

    // A teammate corrects both: each correction recorded once, with what copilot suggested.
    await say("a", "agent-1-a", { action: "title", conversationId: id, title: "Lost parcel, order 1234" });
    await say("a", "agent-1-a", { action: "topics", conversationId: id, value: ["Billing"] });
    await say("a", "agent-1-a", { action: "topics", conversationId: id, value: [] });
    await say("a", "agent-1-a", { action: "title", conversationId: id, title: "Lost parcel" });
    assert.deepEqual(await sql("a", "SELECT field,suggested,corrected,teammate_id FROM copilot_corrections ORDER BY field"), [
      { field: "title", suggested: "My parcel never arrived", corrected: "Lost parcel, order 1234", teammate_id: "agent-1" },
      { field: "topic", suggested: "Shipping", corrected: "Billing", teammate_id: "agent-1" },
    ]);
    assert.equal((await sql("a", "SELECT title_source FROM conversations WHERE id=$1", [id]))[0].title_source, "human");

    // A title a teammate gave first is kept; topics already chosen are kept.
    const { conversationId: named } = await start("a", "I was charged twice for my invoice this month.");
    await say("a", "owner-a", { action: "title", conversationId: named, title: "Double charge" });
    await runQueued();
    assert.deepEqual(await sql("a", "SELECT title,title_source,topics FROM conversations WHERE id=$1", [named]), [{ title: "Double charge", title_source: "human", topics: ["Billing"] }]);
    const { conversationId: chosen } = await start("a", "Where is my parcel? I need a refund if it's lost.");
    await say("a", "owner-a", { action: "topics", conversationId: chosen, value: ["VIP"] });
    await say("a", "owner-a", { action: "title", conversationId: chosen, title: "Chosen by hand" });
    const before = prompts.length;
    await runQueued();
    assert.equal(prompts.length, before, "nothing left to set: no call");
    assert.deepEqual(await sql("a", "SELECT title,topics FROM conversations WHERE id=$1", [chosen]), [{ title: "Chosen by hand", topics: ["VIP"] }]);

    // While Zoe answers, it waits; her handover queues it again, and then it runs.
    await sql("a", "UPDATE ai_agents SET enabled=true WHERE workspace_id='a'");
    const { conversationId: zoes } = await start("a", "My delivery is late, can you check the parcel?");
    const [waiting] = await queued();
    assert.equal((await runJob(db.connect, "a", waiting, handlers), (await sql("a", "SELECT result FROM jobs WHERE id=$1", [waiting]))[0].result.skipped), "zoe");
    assert.equal((await sql("a", "SELECT title_source FROM conversations WHERE id=$1", [zoes]))[0].title_source, "generated");
    await runCopilotTriage(db.connect, ai, { workspace_id: "a", payload: { conversationId: zoes, reason: "handover" } });
    assert.deepEqual(await sql("a", "SELECT title_source,topics FROM conversations WHERE id=$1", [zoes]), [{ title_source: "copilot", topics: ["Shipping"] }]);
    await sql("a", "UPDATE ai_agents SET enabled=false WHERE workspace_id='a'");

    // Closed before the job ran: nothing set and nothing kept, so the customer's next message queues it again.
    const { conversationId: shut, contact: shutContact } = await start("a", "My parcel was damaged in delivery.");
    await say("a", "owner-a", { action: "close", conversationId: shut });
    await runQueued();
    assert.deepEqual(await sql("a", "SELECT title_source,topics FROM conversations WHERE id=$1", [shut]), [{ title_source: "generated", topics: [] }]);
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM copilot_triage WHERE conversation_id=$1", [shut]))[0].n, 0);
    await tenant(db.connect, "a", (q) => command(q, "a", shutContact, "copilot-k4-reopened", { action: "reply", conversationId: shut, text: "It's still broken." }));
    await runQueued();
    assert.equal((await sql("a", "SELECT title_source FROM conversations WHERE id=$1", [shut]))[0].title_source, "copilot");

    // Switched off for the workspace: nothing queued, and a waiting job does nothing.
    await agent("copilot-settings", { off: ["triage"] });
    await start("a", "My parcel is damaged.");
    assert.equal((await queued()).length, 0);
    await agent("copilot-settings", { off: [] });

    // Similar conversations: resolved ones only, by meaning, within what the teammate may see.
    await start("a", "My parcel never arrived and tracking is stuck.", { closed: true, reply: "Sorry! We've sent a replacement parcel today." });
    await start("a", "The parcel never arrived, I think it's lost.", { closed: true, reply: "We've refunded the order." });
    await start("a", "The delivery of my parcel was very late.", { closed: true, reply: "We've refunded the delivery charge." });
    await start("a", "How do I change my password?", { closed: true, reply: "Use the link on the sign-in page." });
    await start("a", "My parcel never arrived either, tracking stuck."); // still open
    await start("b", "My parcel never arrived and tracking is stuck.", { closed: true, reply: "Other workspace." });
    const { conversationId: open } = await start("a", "Hi, my parcel never arrived and the tracking is stuck since Monday.");
    const similar = (await agent("copilot-similar?conversation=" + open)).body;
    assert.equal(similar.degraded, false);
    assert.deepEqual(
      similar.conversations.map((s: any) => s.asked),
      // The late delivery shares a word but not the meaning: below the reranker's bar.
      ["My parcel never arrived and tracking is stuck.", "The parcel never arrived, I think it's lost."],
    );
    assert.equal(similar.conversations[0].answered, "Sorry! We've sent a replacement parcel today.");
    assert.ok(similar.conversations[0].resolvedAt);
    assert.ok(similar.conversations.every((s: any) => s.score >= 0.2));
    // What the reranker got is redacted: the customer's name never reaches it.
    assert.ok(reranked.length && reranked.every((call) => call.every((t) => !t.includes("Ada Lovelace"))));
    // Without the reranker, the search's order stands, and says so.
    rerankFails = true;
    const fallback = (await agent("copilot-similar?conversation=" + open)).body;
    assert.equal(fallback.degraded, true);
    assert.equal(fallback.conversations[0].asked, "My parcel never arrived and tracking is stuck.");
    rerankFails = false;
    // Another workspace's conversation, a limited seat, switched off: refused.
    assert.equal((await agent("copilot-similar?conversation=" + open, undefined, "owner-b", "b")).status, 404);
    assert.equal((await agent("copilot-similar?conversation=" + open, undefined, "light-1-a")).body.error.code, "COPILOT_OFF");
    await agent("copilot-settings", { off: ["similar"] });
    assert.equal((await agent("copilot-similar?conversation=" + open)).body.error.code, "COPILOT_OFF");

    // Settings › Teammates shows each teammate's copilot (decision 20).
    await agent("copilot-settings", { teammateId: "agent-1", off: ["translate"] });
    const people = Object.fromEntries((await agent("teammates")).body.teammates.map((t: any) => [t.id, t.copilot]));
    assert.deepEqual(people, {
      owner: { status: "some", off: ["Similar conversations"] },
      "agent-1": { status: "some", off: ["Translation", "Similar conversations"] },
      "light-1": { status: "limited", off: [] },
    });
    await agent("copilot-settings", { off: [] });
    assert.equal(Object.fromEntries((await agent("teammates")).body.teammates.map((t: any) => [t.id, t.copilot.status])).owner, "all");
    await sql("a", "UPDATE workspace_features SET enabled=false WHERE workspace_id='a' AND name='copilot_v1'");
    assert.ok((await agent("teammates")).body.teammates.every((t: any) => !("copilot" in t)));

    await db.pg.exec(await readFile("db/rollback/0130_copilot_triage.sql", "utf8"));
  } finally {
    await db.close();
  }
});

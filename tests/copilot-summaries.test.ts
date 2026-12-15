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
import { standInAnswerModel, standInClassifier, type RerankPort } from "../server/ai-model";
import type { AiEnvironment } from "../server/ai-agent";
import { runCopilotSummary } from "../server/copilot";
import { standInCopilotModel, type CopilotModel, type CopilotPrompt } from "../server/copilot-model";
import type { CopilotEvent } from "../lib/copilot";

/** The agent copilot, K2 (phase 10; docs/COPILOT_STEP2.md): summaries, catch-up, and copilot's uses. */

test("copilot summaries and catch-up: notes read, kept for the same messages, written as a note on reassignment, never for yourself", async () => {
  const db = await testDatabase();
  const index: IndexEnvironment = { embedders: [testEmbedder()], vectors: memoryVectorStore() };
  const rerank: RerankPort = { model: "fixed", score: async (_q, texts) => texts.map(() => 0.9) };
  const prompts: CopilotPrompt[] = [];
  const stand = standInCopilotModel({ pieceDelayMs: 0 });
  const copilot: CopilotModel = {
    model: "relay-stand-in-copilot",
    provider: "stand-in",
    keySource: "relay",
    write: (p, onText, o) => {
      prompts.push(p);
      return stand.write(p, onText, o);
    },
  };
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
  const handlers = { "copilot.summary": (job: Job) => runCopilotSummary(db.connect, ai, job) };
  const queued = async () => (await sql<{ id: string }>("a", "SELECT id FROM jobs WHERE kind='copilot.summary' AND state='queued' ORDER BY created_at")).map((r) => r.id);
  const raw = (path: string, data?: unknown, principal = "owner-a", workspace = "a") =>
    bridgeAgentRequest(
      new Request("https://app.test/api/agent/" + path, {
        method: data === undefined ? "GET" : "POST",
        headers: { origin: "https://app.test", "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      }),
      principal,
      { RELAY_AGENT_INBOX_V1: "true", RELAY_STORAGE_AUTHORITY: "postgres", RELAY_API_ORIGIN: "https://relay.test", RELAY_WORKSPACE_ID: workspace, RELAY_BRIDGE_SECRET: env.bridgeSecret },
      (r) => handleApi(r, env),
    );
  const ask = async (data: Record<string, unknown>, principal = "owner-a", workspace = "a") => {
    const r = await raw("copilot", data, principal, workspace);
    if (!r.headers.get("content-type")?.includes("ndjson")) return { status: r.status, error: ((await r.json()) as any).error, events: [] as CopilotEvent[], text: "" };
    const events = (await r.text())
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as CopilotEvent);
    return { status: r.status, error: null, events, text: events.map((e) => (e.type === "text" ? e.text : "")).join("") };
  };
  const calls = async () => (await sql("a", "SELECT count(*)::int AS n FROM ai_model_calls WHERE kind='copilot'"))[0].n as number;
  let n = 0;
  const as = (principal: string) => ({ type: "teammate" as const, principal });
  try {
    for (const w of ["a", "b"]) {
      await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: [], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE workspace_id=$1 AND name IN ('ai_agent_v1','settings_v1','copilot_v1')", [w]);
    }
    await sql("a", "INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES('a','agent-1','agent-1-a','Agent one','agent')");

    // A conversation: the customer, a reply, an internal note, the customer again.
    const { id, contact } = await tenant(db.connect, "a", async (q) => {
      const identity = await getIdentity(q, "a", "user", "ada", { name: "Ada Lovelace", email: "ada@lovelace.example" });
      const contact = { type: "contact" as const, identityId: identity.identityId, brandId: "default" };
      const r = (await command(q, "a", contact, "copilot-k2-start-" + ++n, { action: "start", text: "My order 1234 hasn't arrived. Where is it?" })) as { conversationId: string };
      await command(q, "a", as("owner-a"), "copilot-k2-reply-" + ++n, { action: "reply", conversationId: r.conversationId, text: "Sorry about that, I'm checking with the courier." });
      await command(q, "a", as("owner-a"), "copilot-k2-note-" + ++n, { action: "note", conversationId: r.conversationId, text: "Courier says it was left with a neighbour." });
      await command(q, "a", contact, "copilot-k2-again-" + ++n, { action: "reply", conversationId: r.conversationId, text: "Any news? I need it by Friday." });
      return { id: r.conversationId, contact };
    });
    const customerSays = (text: string) => tenant(db.connect, "a", (q) => command(q, "a", contact, "copilot-k2-c-" + ++n, { action: "reply", conversationId: id, text }));

    // A summary on request: streamed, from the messages and the internal note, for teammates only.
    const before = await calls();
    const s = await ask({ capability: "summarize", conversationId: id });
    assert.equal(s.status, 200, JSON.stringify(s.error));
    assert.match(s.text, /^- The customer asked "My order 1234 hasn't arrived\."/);
    assert.deepEqual(s.events.at(-1), { type: "done", caution: null });
    assert.equal((s.events[0] as { general: boolean }).general, false);
    const sent = prompts.at(-1)!;
    assert.match(sent.user, /Internal note: Courier says it was left with a neighbour\./);
    assert.match(sent.user, /<conversation>/);
    assert.doesNotMatch(sent.user, /<passages>/);
    assert.equal(await calls(), before + 1);
    const [call] = await sql("a", "SELECT capability,teammate_id,outcome FROM ai_model_calls WHERE kind='copilot' ORDER BY created_at DESC LIMIT 1");
    assert.deepEqual(call, { capability: "summarize", teammate_id: "owner", outcome: "ok" });

    // Asked again with nothing new: the same summary, kept, and the model isn't asked.
    const asked = prompts.length;
    const again = await ask({ capability: "summarize", conversationId: id });
    assert.equal(again.text, s.text);
    assert.deepEqual(again.events.at(-1), { type: "done", caution: null, cached: true });
    assert.equal(prompts.length, asked);
    assert.equal(await calls(), before + 1);
    // The teammate adds it as their own note: copilot doesn't read its own words back, so it's still current.
    await tenant(db.connect, "a", (q) => command(q, "a", as("owner-a"), "copilot-k2-copy-" + ++n, { action: "note", conversationId: id, text: "Summary by copilot:\n" + s.text }));
    assert.deepEqual((await ask({ capability: "summarize", conversationId: id })).events.at(-1), { type: "done", caution: null, cached: true });
    // Anything new makes it out of date.
    await customerSays("Friday is my daughter's birthday.");
    const fresh = await ask({ capability: "summarize", conversationId: id });
    assert.equal(fresh.events.at(-1)!.type, "done");
    assert.ok(!(fresh.events.at(-1) as { cached?: boolean }).cached);
    assert.equal(prompts.length, asked + 1);

    // A suggested reply still reads public messages only (decision 12).
    await ask({ capability: "suggest", conversationId: id });
    assert.doesNotMatch(prompts.at(-1)!.user, /neighbour/);

    // Catch-up: the read command says where this teammate had read to and how much is new.
    const read = (principal: string) => tenant(db.connect, "a", (q) => command(q, "a", as(principal), "copilot-k2-read-" + ++n, { action: "read", conversationId: id })) as Promise<{ previousSeq: number | null; newSince: number }>;
    assert.deepEqual(await read("agent-1-a"), { ok: true, previousSeq: null, newSince: 0 });
    await customerSays("Can you send it again?");
    await customerSays("Or refund me.");
    await tenant(db.connect, "a", (q) => command(q, "a", as("owner-a"), "copilot-k2-note2-" + ++n, { action: "note", conversationId: id, text: "Refund approved by Grace." }));
    const seen = await read("agent-1-a");
    assert.equal(seen.newSince, 3);
    const c = await ask({ capability: "catchup", conversationId: id, since: seen.previousSeq }, "agent-1-a");
    assert.equal(c.status, 200, JSON.stringify(c.error));
    assert.match(c.text, /^- 3 new since you last looked\./);
    assert.match(c.text, /An internal note was added/);
    const caught = prompts.at(-1)!.user;
    assert.match(caught, /<new>\nCustomer: Can you send it again\?\nCustomer: Or refund me\.\nInternal note: Refund approved by Grace\.\n<\/new>/);
    assert.match(caught, /<earlier>[\s\S]*Friday is my daughter's birthday\.[\s\S]*<\/earlier>/);
    // Nothing new: refused before any model is asked; a bad position is refused.
    const nothing = await ask({ capability: "catchup", conversationId: id, since: 10_000 }, "agent-1-a");
    assert.equal(nothing.error.code, "NOTHING_NEW");
    assert.equal((await ask({ capability: "catchup", conversationId: id, since: "x" }, "agent-1-a")).error.code, "INVALID_COPILOT");
    // Another workspace's teammate can't summarize it.
    assert.equal((await ask({ capability: "summarize", conversationId: id }, "owner-b", "b")).status, 404);

    // Taking it yourself queues nothing; reassigning it to someone else queues a summary.
    await tenant(db.connect, "a", (q) => command(q, "a", as("owner-a"), "copilot-k2-mine-" + ++n, { action: "assign", conversationId: id, teammateId: "owner" }));
    assert.equal((await queued()).length, 0);
    await tenant(db.connect, "a", (q) => command(q, "a", as("owner-a"), "copilot-k2-give-" + ++n, { action: "assign", conversationId: id, teammateId: "agent-1" }));
    const [job] = await queued();
    assert.ok(job);
    await runJob(db.connect, "a", job, handlers);
    const [note] = await sql(
      "a",
      "SELECT kind,audience,author_type,author_id,body,data FROM conversation_parts WHERE conversation_id=$1 AND data ? 'copilotSummary'",
      [id],
    );
    assert.equal(note.kind, "internal_note");
    assert.equal(note.audience, "internal");
    assert.deepEqual([note.author_type, note.author_id], ["system", "copilot"]);
    assert.deepEqual(note.data.copilotSummary, { reason: "reassigned" });
    assert.match(note.body, /^- The customer asked/);
    const [auto] = await sql("a", "SELECT capability,teammate_id FROM ai_model_calls WHERE kind='copilot' ORDER BY created_at DESC LIMIT 1");
    assert.deepEqual(auto, { capability: "summarize", teammate_id: null });
    const writtenBefore = prompts.length;
    // Reassigned again with nothing new said: the note isn't written twice, and nothing is spent.
    await tenant(db.connect, "a", (q) => command(q, "a", as("owner-a"), "copilot-k2-back-" + ++n, { action: "assign", conversationId: id, teammateId: "owner" }));
    await tenant(db.connect, "a", (q) => command(q, "a", as("owner-a"), "copilot-k2-again2-" + ++n, { action: "assign", conversationId: id, teammateId: "agent-1" }));
    for (const j of await queued()) await runJob(db.connect, "a", j, handlers);
    assert.equal(prompts.length, writtenBefore);
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM conversation_parts WHERE conversation_id=$1 AND data ? 'copilotSummary'", [id]))[0].n, 1);
    // A summary asked for by a teammate is used for the note as it is (no second call).
    await customerSays("Hello?");
    await ask({ capability: "summarize", conversationId: id });
    // (Copilot's own note isn't read back into the next summary.)
    assert.doesNotMatch(prompts.at(-1)!.user, /- The customer asked/);
    const kept = prompts.length;
    await tenant(db.connect, "a", (q) => command(q, "a", as("owner-a"), "copilot-k2-third-" + ++n, { action: "assign", conversationId: id, teammateId: "owner" }));
    await tenant(db.connect, "a", (q) => command(q, "a", as("owner-a"), "copilot-k2-fifth-" + ++n, { action: "assign", conversationId: id, teammateId: "agent-1" }));
    for (const j of await queued()) await runJob(db.connect, "a", j, handlers);
    assert.equal(prompts.length, kept);
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM conversation_parts WHERE conversation_id=$1 AND data ? 'copilotSummary'", [id]))[0].n, 2);

    // Switched off for the workspace: reassigning queues nothing, and asking is refused.
    await raw("copilot-settings", { off: ["summarize"] });
    await customerSays("Still waiting.");
    await tenant(db.connect, "a", (q) => command(q, "a", as("owner-a"), "copilot-k2-off-" + ++n, { action: "assign", conversationId: id, teammateId: "owner" }));
    await tenant(db.connect, "a", (q) => command(q, "a", as("owner-a"), "copilot-k2-off2-" + ++n, { action: "assign", conversationId: id, teammateId: "agent-1" }));
    assert.equal((await queued()).length, 0);
    const off = await ask({ capability: "summarize", conversationId: id });
    assert.equal(off.error.code, "COPILOT_OFF");
    assert.match(off.error.message, /switched off Summaries for this workspace/);
    await raw("copilot-settings", { off: [] });

    // A short conversation isn't summarized automatically.
    const short = await tenant(db.connect, "a", async (q) => {
      const r = (await command(q, "a", contact, "copilot-k2-short-" + ++n, { action: "start", text: "Quick question." })) as { conversationId: string };
      await command(q, "a", as("owner-a"), "copilot-k2-short-give-" + ++n, { action: "assign", conversationId: r.conversationId, teammateId: "agent-1" });
      return r.conversationId;
    });
    const before2 = prompts.length;
    for (const j of await queued()) {
      await runJob(db.connect, "a", j, handlers);
      assert.deepEqual((await sql("a", "SELECT result FROM jobs WHERE id=$1", [j]))[0].result, { skipped: true });
    }
    assert.equal(prompts.length, before2);
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM conversation_parts WHERE conversation_id=$1 AND data ? 'copilotSummary'", [short]))[0].n, 0);

    // Decision 6: a reply that started as copilot's suggestion is recorded beside the part, never in it.
    const reply = (await tenant(db.connect, "a", (q) =>
      command(q, "a", as("owner-a"), "copilot-k2-used-" + ++n, { action: "reply", conversationId: id, text: "It's on its way again.", copilot: { capability: "suggest", edited: true } }),
    )) as { partId: string };
    assert.deepEqual(await sql("a", "SELECT capability,edited,teammate_id FROM copilot_uses WHERE part_id=$1", [reply.partId]), [{ capability: "suggest", edited: true, teammate_id: "owner" }]);
    const [part] = await sql("a", "SELECT data FROM conversation_parts WHERE id=$1", [reply.partId]);
    assert.ok(!JSON.stringify(part.data).includes("copilot"));
    // A customer can't claim it.
    const theirs = (await tenant(db.connect, "a", (q) => command(q, "a", contact, "copilot-k2-theirs-" + ++n, { action: "reply", conversationId: id, text: "Thanks", copilot: { capability: "suggest" } }))) as { partId: string };
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM copilot_uses WHERE part_id=$1", [theirs.partId]))[0].n, 0);

    // The rollback leaves the tables and fails queued summaries.
    await sql("a", "INSERT INTO jobs(workspace_id,id,kind,state,payload,lane) VALUES('a',$1,'copilot.summary','queued','{}','background')", [crypto.randomUUID()]);
    await db.pg.exec(await readFile("db/rollback/0128_copilot_summaries.sql", "utf8"));
    assert.equal((await queued()).length, 0);
  } finally {
    await db.close();
  }
});

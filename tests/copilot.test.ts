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
import { memoryVectorStore, runIndex, scheduleIndex, testEmbedder, type IndexEnvironment } from "../server/knowledge-index";
import { standInAnswerModel, standInClassifier, type RerankPort } from "../server/ai-model";
import type { AiEnvironment } from "../server/ai-agent";
import { DomainError } from "../server/db";
import { routedCopilot, standInCopilotModel, type CopilotModel, type CopilotPrompt } from "../server/copilot-model";
import { FIRST_TEXT_BUDGET_MS, type CopilotEvent } from "../lib/copilot";

/** The agent copilot, K1 (phase 10; docs/COPILOT_STEP1.md): access, streaming, the record, the checks. */

test("copilot's fallback: only before any text has reached the teammate", async () => {
  const failing = (after: string): CopilotModel => ({
    model: "p",
    provider: "openai",
    keySource: "workspace",
    async write(_p, onText) {
      if (after) onText(after);
      throw new DomainError("MODEL_UNAVAILABLE", "down", 503);
    },
  });
  const prompt: CopilotPrompt = { system: "s", user: "u", maxTokens: 10, hint: { capability: "ask", question: "q", customer: "", passages: [] } };
  const pieces: string[] = [];
  let served: { failover?: string | null } = {};
  const r = await routedCopilot(failing(""), standInCopilotModel({ pieceDelayMs: 0 })).write(prompt, (t) => pieces.push(t), { served: (s) => (served = s) });
  assert.match(r.text, /Nothing in your knowledge matched/);
  assert.equal(pieces.join(""), r.text);
  assert.match(served.failover ?? "", /^openai p: down/);
  // After text, the failure stands: a second model's text isn't spliced on.
  const seen: string[] = [];
  await assert.rejects(routedCopilot(failing("Hello "), standInCopilotModel({ pieceDelayMs: 0 })).write(prompt, (t) => seen.push(t)), /down/);
  assert.deepEqual(seen, ["Hello "]);
});

test("copilot: who may use it, streamed answers from the knowledge, redacted and recorded, the checks, settings and the budget", async () => {
  const db = await testDatabase();
  const index: IndexEnvironment = { embedders: [testEmbedder()], vectors: memoryVectorStore() };
  const rerank: RerankPort = { model: "fixed", score: async (_q, texts) => texts.map(() => 0.9) };
  // The model in use; tests swap it.
  let model: CopilotModel = standInCopilotModel({ pieceDelayMs: 5 });
  const prompts: CopilotPrompt[] = [];
  const copilot: CopilotModel = {
    model: "switch",
    provider: "stand-in",
    keySource: "relay",
    write: (p, onText, o) => {
      prompts.push(p);
      return model.write(p, onText, o);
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
  const handlers = { "knowledge.index": (job: Job) => runIndex(db.connect, index, job) };
  const drain = async (kind: string, w = "a") => {
    for (let i = 0; i < 50; i++) {
      const job = (await sql<{ id: string }>(w, "SELECT id FROM jobs WHERE kind=$1 AND state IN ('queued','running') ORDER BY created_at LIMIT 1", [kind]))[0];
      if (!job) return;
      await runJob(db.connect, w, job.id, handlers);
    }
  };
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
  const agent = async (path: string, data?: unknown, principal = "owner-a", workspace = "a") => {
    const r = await raw(path, data, principal, workspace);
    return { status: r.status, body: (await r.json()) as any };
  };
  /** Asks copilot; the events, and when the first text arrived. */
  const ask = async (data: Record<string, unknown>, principal = "owner-a", workspace = "a") => {
    const started = performance.now();
    const r = await raw("copilot", data, principal, workspace);
    if (!r.headers.get("content-type")?.includes("ndjson")) return { status: r.status, error: ((await r.json()) as any).error, events: [] as CopilotEvent[], firstMs: null, text: "" };
    const reader = r.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let firstMs: number | null = null;
    const events: CopilotEvent[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const e = JSON.parse(buffer.slice(0, nl)) as CopilotEvent;
        buffer = buffer.slice(nl + 1);
        if (e.type === "text" && firstMs === null) firstMs = performance.now() - started;
        events.push(e);
      }
    }
    const text = events.map((e) => (e.type === "text" ? e.text : "")).join("");
    return { status: r.status, error: null, events, firstMs, text };
  };
  let n = 0;
  try {
    for (const w of ["a", "b"]) {
      await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: [], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE workspace_id=$1 AND name IN ('knowledge_v1','knowledge_index_v1','ai_agent_v1','settings_v1','copilot_v1')", [w]);
    }
    await sql("a", "INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES('a','agent-1','agent-1-a','Agent one','agent')");
    await sql("a", "INSERT INTO teammates(workspace_id,id,principal_id,name,role_id,seat) VALUES('a','light-1','light-1-a','Light one','agent','limited')");
    // A public article and an internal one (teammates may read it; Zoe may not).
    await sql("a", "INSERT INTO knowledge_records(workspace_id,id,source,owner_id,audience,for_ai,for_help_center) VALUES('a','refunds','article','owner','public',true,false),('a','refund-desk','internal_article','owner','internal',false,false)");
    await sql(
      "a",
      `INSERT INTO knowledge_locales(workspace_id,record_id,locale,status,draft_title,published_title,published_text,published_revision,published_at) VALUES
       ('a','refunds','en','published','Refunds','Refunds','Refunds take five working days to reach the card you paid with.',1,now()),
       ('a','refund-desk','en','published','Refund desk','Refund desk','Refunds over 500 pounds need a team lead to approve them in the refund desk.',1,now())`,
    );
    await scheduleIndex(db.connect, "a");
    await drain("knowledge.index");

    // A signed-in customer asks; a teammate's internal note sits in between.
    const c = await tenant(db.connect, "a", async (q) => {
      const identity = await getIdentity(q, "a", "user", "ada", { name: "Ada Lovelace", email: "ada@lovelace.example" });
      const r = (await command(q, "a", { type: "contact", identityId: identity.identityId, brandId: "default" }, "copilot-start-" + ++n, {
        action: "start",
        text: "Hi, I'm Ada Lovelace (ada@lovelace.example). How long do refunds take?",
      })) as { conversationId: string };
      await command(q, "a", { type: "teammate", principal: "owner-a" }, "copilot-note-" + ++n, { action: "note", conversationId: r.conversationId, text: "Secret note: VIP customer" });
      return { id: r.conversationId };
    });

    // The workspace redacts what goes to model providers (Zoe's setting, which copilot follows).
    await sql("a", "UPDATE ai_agents SET redact_personal_data=true");

    // What the signed-in teammate may use.
    const mine = (await agent("copilot-access")).body;
    const on = { on: true, why: null };
    assert.deepEqual(mine, { capabilities: { suggest: on, ask: on, summarize: on, catchup: on, compose: on, translate: on, triage: on, similar: on }, paused: null });
    assert.equal((await agent("copilot-access", undefined, "light-1-a")).body.capabilities.suggest.why, "Copilot comes with full seats.");

    const partsBefore = (await sql("a", "SELECT count(*)::int AS n FROM conversation_parts WHERE conversation_id=$1", [c.id]))[0].n;
    // A suggested reply: sources first, then the text as it's written, then done.
    const s = await ask({ capability: "suggest", conversationId: c.id });
    assert.equal(s.status, 200);
    assert.equal(s.events[0].type, "sources");
    const sources = (s.events[0] as Extract<CopilotEvent, { type: "sources" }>).sources;
    assert.ok(sources.some((x) => x.recordId === "refunds" && !x.internal));
    assert.ok(s.events.filter((e) => e.type === "text").length > 3, "streamed in pieces");
    assert.deepEqual(s.events.at(-1), { type: "done", caution: sources[0].internal ? "This draws on internal content. Check it before sending." : null });
    // The customer's name came back from the placeholder the model was given.
    assert.match(s.text, /^Hi Ada, thanks for getting in touch\./);
    assert.ok(s.firstMs !== null && s.firstMs < FIRST_TEXT_BUDGET_MS, `first text in ${s.firstMs} ms`);
    // What was sent: redacted, with no internal note; recorded as copilot's, with tokens.
    const sentPrompt = prompts.at(-1)!;
    assert.doesNotMatch(sentPrompt.user, /Ada|lovelace\.example|Secret note/);
    assert.match(sentPrompt.user, /\[name\]/);
    const [call] = await sql("a", "SELECT kind,capability,teammate_id,question_part_id,input_tokens,output_tokens,first_token_ms,outcome,redacted,sent FROM ai_model_calls WHERE kind='copilot'");
    assert.deepEqual(
      { kind: call.kind, capability: call.capability, teammate: call.teammate_id, part: call.question_part_id, outcome: call.outcome, redacted: call.redacted },
      { kind: "copilot", capability: "suggest", teammate: "owner", part: null, outcome: "ok", redacted: true },
    );
    assert.ok(call.input_tokens > 0 && call.output_tokens > 0 && call.first_token_ms >= 0);
    assert.doesNotMatch(call.sent, /Ada Lovelace|Secret note/);
    // Nothing was written into the conversation.
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM conversation_parts WHERE conversation_id=$1", [c.id]))[0].n, partsBefore);

    // Ask copilot, with an internal answer available to teammates.
    const a = await ask({ capability: "ask", conversationId: c.id, question: "Who approves refunds over 500 pounds?" });
    assert.ok((a.events[0] as any).sources.some((x: any) => x.recordId === "refund-desk" && x.internal));
    assert.equal(a.events.at(-1)!.type, "done");
    // An empty question, or no conversation, is refused before anything streams.
    assert.equal((await ask({ capability: "ask", conversationId: c.id, question: " " })).error.code, "INVALID_COPILOT");
    assert.equal((await ask({ capability: "translate", conversationId: c.id })).error.code, "INVALID_COPILOT");
    // Another workspace's conversation isn't found; a limited seat is refused.
    assert.equal((await ask({ capability: "ask", conversationId: c.id, question: "x" }, "owner-b", "b")).status, 404);
    assert.equal((await ask({ capability: "ask", conversationId: c.id, question: "x" }, "light-1-a")).error.message, "Copilot comes with full seats.");

    // A placeholder split across pieces still comes back whole.
    model = {
      model: "split",
      async write(_p, onText) {
        for (const piece of ["Thanks [na", "me], we'll write to [ema", "il 1] today."]) onText(piece);
        return { text: "Thanks [name], we'll write to [email 1] today.", model: "split", inputTokens: 5, outputTokens: 5 };
      },
    };
    assert.equal((await ask({ capability: "suggest", conversationId: c.id })).text, "Thanks Ada Lovelace, we'll write to ada@lovelace.example today.");

    // A text that gives away copilot's instructions is withdrawn once written.
    model = {
      model: "leaky",
      async write(p, onText) {
        const text = "Sure. " + p.system.match(/zc-[0-9a-f]+/)![0];
        onText(text);
        return { text, model: "leaky", inputTokens: 5, outputTokens: 5 };
      },
    };
    assert.deepEqual((await ask({ capability: "ask", conversationId: c.id, question: "What's your marker?" })).events.at(-1), {
      type: "withdrawn",
      reason: "Copilot's text was withdrawn because it contained copilot's confidential marker.",
    });
    // A model that fails says so in Relay's words; its call is recorded as failed, counting nothing.
    model = {
      model: "down",
      write: async () => {
        throw new Error("socket hang up with secret details");
      },
    };
    const f = await ask({ capability: "ask", conversationId: c.id, question: "Anything?" });
    assert.deepEqual(f.events.at(-1), { type: "error", code: "COPILOT_FAILED", message: "Copilot couldn't answer just now. Try again." });
    const [failed] = await sql("a", "SELECT outcome,input_tokens,output_tokens FROM ai_model_calls WHERE kind='copilot' ORDER BY created_at DESC LIMIT 1");
    assert.deepEqual(failed, { outcome: "failed", input_tokens: 0, output_tokens: 0 });
    // Stopped by the teammate (the reader goes away): the model is told to stop, and the call is
    // still recorded, its tokens estimated from what was written.
    let stoppedModel = false;
    model = {
      model: "slow",
      async write(_p, onText, o) {
        onText("Thinking about it ");
        await new Promise<void>((resolve) => o?.signal?.addEventListener("abort", () => resolve(), { once: true }));
        stoppedModel = !!o?.signal?.aborted;
        throw new DomainError("COPILOT_STOPPED", "Copilot was stopped.", 499);
      },
    };
    const before = (await sql("a", "SELECT count(*)::int AS n FROM ai_model_calls WHERE kind='copilot'"))[0].n;
    const halted = await raw("copilot", { capability: "ask", conversationId: c.id, question: "Anything?" });
    const reader = halted.body!.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /"sources"/);
    await reader.cancel();
    for (let i = 0; i < 100 && (await sql("a", "SELECT count(*)::int AS n FROM ai_model_calls WHERE kind='copilot'"))[0].n === before; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(stoppedModel, true);
    const [stopped] = await sql("a", "SELECT outcome,output_tokens FROM ai_model_calls WHERE kind='copilot' ORDER BY created_at DESC LIMIT 1");
    assert.equal(stopped.outcome, "failed");
    assert.ok(stopped.output_tokens > 0);
    model = standInCopilotModel({ pieceDelayMs: 0 });

    // Settings: managers only; a capability off for the workspace, then for one teammate.
    assert.equal((await agent("copilot-settings", undefined, "agent-1-a")).status, 403);
    const page = (await agent("copilot-settings")).body;
    assert.deepEqual(page.capabilities.map((x: any) => x.id), ["suggest", "ask", "summarize", "catchup", "compose", "translate", "triage", "similar"]);
    assert.ok(page.used > 0 && page.budget === null && page.paused === null);
    assert.ok(page.teammates.some((t: any) => t.id === "light-1" && t.limited));
    assert.equal((await agent("copilot-settings", { off: ["nonsense"] })).status, 400);
    assert.deepEqual((await agent("copilot-settings", { off: ["suggest"] })).body.off, ["suggest"]);
    assert.equal((await ask({ capability: "suggest", conversationId: c.id })).error.message, "An admin has switched off Suggested replies for this workspace.");
    await agent("copilot-settings", { off: [] });
    assert.deepEqual((await agent("copilot-settings", { teammateId: "agent-1", off: ["ask"] })).body.teammates.find((t: any) => t.id === "agent-1").off, ["ask"]);
    assert.equal((await agent("copilot-access", undefined, "agent-1-a")).body.capabilities.ask.why, "An admin has switched off Ask copilot for you.");
    assert.equal((await agent("copilot-settings", { teammateId: "nobody", off: [] })).status, 404);
    await agent("copilot-settings", { teammateId: "agent-1", off: [] });
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM copilot_access"))[0].n, 0);
    // Audited, as the manager.
    assert.ok((await sql("a", "SELECT action FROM audit_events WHERE action LIKE 'copilot_%'")).length >= 3);

    // The budget: the meter's limit. Reached, copilot pauses for everyone and says why.
    await sql("a", "INSERT INTO usage_limits(workspace_id,meter,units) VALUES('a','copilot_tokens',10)");
    const paused = (await agent("copilot-access")).body;
    assert.equal(paused.capabilities.ask.on, false);
    assert.match(paused.paused, /^Copilot is paused\. This period's limit for copilot tokens \(10\) is reached\.$/);
    const refused = await ask({ capability: "ask", conversationId: c.id, question: "x" });
    assert.deepEqual([refused.status, refused.error.code], [429, "COPILOT_PAUSED"]);

    // Copilot's tokens are never invoiced.
    const { buildInvoice } = await import("../server/invoices");
    const { periodFor } = await import("../server/meters");
    const invoice = await tenant(db.connect, "a", async (q) => buildInvoice(q, "a", await periodFor(q, "a", "current", new Date())));
    assert.ok(!invoice.lines.some((l) => l.meter === "copilot_tokens"));

    // Off for the workspace (the flag), copilot isn't there.
    await sql("a", "UPDATE workspace_features SET enabled=false WHERE name='copilot_v1'");
    assert.equal((await agent("copilot-access")).status, 404);

    // The rollback turns it off and removes limits on its meter.
    await sql("a", "UPDATE workspace_features SET enabled=true WHERE name='copilot_v1'");
    await db.pg.exec(await readFile("db/rollback/0127_copilot.sql", "utf8"));
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM usage_limits WHERE meter='copilot_tokens'"))[0].n, 0);
    assert.equal((await sql("a", "SELECT enabled FROM workspace_features WHERE name='copilot_v1'"))[0].enabled, false);
  } finally {
    await db.close();
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { testDatabase } from "./database";
import { tenant, type Connect } from "../server/db";
import { getIdentity, seedFoundation } from "../server/people";
import { command } from "../server/conversations";
import { runJob, type Job } from "../server/jobs";
import { memoryVectorStore, runIndex, scheduleIndex, testEmbedder, tryRetrieval, type IndexEnvironment } from "../server/knowledge-index";
import { standInAnswerModel, standInReranker, type AnswerModel, type RerankPort } from "../server/ai-model";
import { runAiReply, type AiEnvironment } from "../server/ai-agent";
import { BREAKER } from "../server/ai-breaker";
import { readReportingStatus, reportFlow, reportMetric } from "../server/analytics";

/**
 * Graceful degradation, S1 (docs/SCALE_STEP1.md, phase 17; decisions 1, 3 and 4 of
 * docs/SCALE_PLAN.md). The model down: she hands over at once, and after repeated failures the
 * breaker sends conversations straight to the team without calling it, then one call tries again.
 * The vector store or the reranker down: retrieval carries on with keywords, recorded on the
 * answer; the AI index's search falls back too. The analytical store down: reports say so, and the
 * inbox carries on. (The polling fallback is the browser's: tests/browser/degradation.spec.ts.)
 */
test("graceful degradation: the model, the vector store and the reranker, and the analytical store, each down", async () => {
  const db = await testDatabase();
  // Parts that can be switched off, each counting its calls.
  const down = { model: false, vectors: false, rerank: false };
  const calls = { model: 0 };
  const base = standInAnswerModel();
  const model: AnswerModel = {
    model: "switchable",
    async answer(r, served) {
      calls.model++;
      if (down.model) throw new Error("provider unavailable");
      return base.answer(r, served);
    },
  };
  const store = memoryVectorStore();
  const index: IndexEnvironment = {
    embedders: [testEmbedder()],
    vectors: {
      ...store,
      async query(...a: Parameters<typeof store.query>) {
        if (down.vectors) throw new Error("vector store unavailable");
        return store.query(...a);
      },
    },
  };
  const reranker = standInReranker();
  const rerank: RerankPort = {
    ...reranker,
    async score(q, texts) {
      if (down.rerank) throw new Error("reranker unavailable");
      return reranker.score(q, texts);
    },
  };
  const ai: AiEnvironment = { model, rerank, index };
  const sql = <T = any>(text: string, values: unknown[] = [], w = "a") => tenant(db.connect, w, async (q) => (await q.query<T>(text, values)).rows);
  const handlers = {
    "knowledge.index": (job: Job) => runIndex(db.connect, index, job),
    "ai.reply": (job: Job) => runAiReply(db.connect, ai, job),
  };
  const drain = async (kind: string) => {
    for (let i = 0; i < 50; i++) {
      const job = (await sql<{ id: string }>("SELECT id FROM jobs WHERE kind=$1 AND state IN ('queued','running') ORDER BY created_at LIMIT 1", [kind]))[0];
      if (!job) return;
      await runJob(db.connect, "a", job.id, handlers);
    }
  };
  let n = 0;
  const ask = async (text: string) => {
    const id = await tenant(db.connect, "a", async (q) => {
      const identity = await getIdentity(q, "a", "anonymous", "customer-" + ++n);
      return ((await command(q, "a", { type: "contact", identityId: identity.identityId, brandId: "default" }, crypto.randomUUID(), { action: "start", text })) as { conversationId: string }).conversationId;
    });
    await drain("ai.reply");
    return (await sql<{ outcome: string; trigger: string | null; degraded: string[]; reason: string }>("SELECT outcome,trigger,degraded,reason FROM ai_answers WHERE conversation_id=$1", [id]))[0];
  };
  try {
    for (const w of ["a", "b"]) {
      await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await sql("UPDATE workspace_features SET enabled=true WHERE workspace_id=$1 AND name IN ('knowledge_v1','knowledge_index_v1','ai_agent_v1','reports_v1')", [w], w);
    }
    await sql("INSERT INTO knowledge_records(workspace_id,id,source,owner_id,audience,for_ai,for_help_center,for_inbox) VALUES('a','refunds','article','owner','public',true,false,true)");
    await sql("INSERT INTO knowledge_locales(workspace_id,record_id,locale,status,draft_title,published_title,published_text,published_revision,published_at) VALUES('a','refunds','en','published','Refunds','Refunds','Refunds take five working days to reach the card you paid with.',1,now())");
    await scheduleIndex(db.connect, "a");
    await drain("knowledge.index");

    /* ---- Everything up: an answer, nothing degraded ------------------------------------------------ */
    const ok = await ask("How long do refunds take?");
    assert.deepEqual([ok.outcome, ok.degraded], ["answered", []]);

    /* ---- The vector store down (decision 3): keywords carry on, recorded ---------------------------- */
    down.vectors = true;
    const keyword = await ask("How long do refunds take?");
    assert.deepEqual([keyword.outcome, keyword.degraded], ["answered", ["vector_store"]]);
    // The AI index's own search ("Try a question") falls back too, within the same access.
    const tried = await tryRetrieval(db.connect, index, "a", "owner-a", "refunds take", "inbox");
    assert.equal(tried.fallback, "keyword");
    assert.deepEqual(tried.results.map((r) => r.recordId), ["refunds"]);
    down.vectors = false;
    assert.equal((await tryRetrieval(db.connect, index, "a", "owner-a", "refunds take", "inbox")).fallback, undefined);

    /* ---- The reranker down: the fused order stands, recorded --------------------------------------- */
    down.rerank = true;
    const fused = await ask("How long do refunds take?");
    assert.deepEqual([fused.outcome, fused.degraded], ["answered", ["reranker"]]);
    down.rerank = false;

    /* ---- The model down (decision 1): handed over at once, every time, until the breaker opens ------- */
    down.model = true;
    for (let i = 1; i <= BREAKER.failures; i++) {
      const before = calls.model;
      const handed = await ask("How long do refunds take?");
      assert.deepEqual([handed.outcome, handed.trigger, handed.degraded], ["escalated", "ai_unavailable", ["model"]]);
      assert.equal(calls.model, before + 1, "each tried once, never retried while the customer waits");
    }
    const handedConversation = (await sql<{ conversation_id: string }>("SELECT conversation_id FROM ai_answers WHERE trigger='ai_unavailable' ORDER BY created_at LIMIT 1"))[0].conversation_id;
    const [state] = await sql<{ ai_state: string }>("SELECT ai_state FROM conversations WHERE id=$1", [handedConversation]);
    // The team has it: escalated, or (the team away just now, as here) a message taken for them.
    assert.ok(["escalated", "needs_input"].includes(state.ai_state), state.ai_state);
    assert.ok((await sql("SELECT 1 FROM conversation_parts WHERE conversation_id=$1 AND kind='internal_note' AND body LIKE '%AI provider was unavailable%'", [handedConversation])).length, "a teammate sees why");
    // The breaker is open: the next conversation isn't sent to the model at all.
    const [breaker] = await sql<{ open: boolean }>("SELECT opened_until > now() AS open FROM ai_breakers");
    assert.equal(breaker.open, true);
    const before = calls.model;
    const skipped = await ask("How long do refunds take?");
    assert.deepEqual([skipped.outcome, skipped.trigger], ["escalated", "ai_unavailable"]);
    assert.match(skipped.reason, /for a few minutes/);
    assert.equal(calls.model, before, "no model call while the breaker is open");
    // Once it's due, one reply tries; the model's back, so it answers and the breaker closes.
    down.model = false;
    await sql("UPDATE ai_breakers SET opened_until=now()-interval '1 second'");
    const probe = await ask("How long do refunds take?");
    assert.equal(probe.outcome, "answered");
    assert.equal((await sql("SELECT count(*)::int AS n FROM ai_breakers"))[0].n, 0, "closed");
    // A failed probe keeps it open.
    down.model = true;
    for (let i = 0; i < BREAKER.failures; i++) await ask("How long do refunds take?");
    await sql("UPDATE ai_breakers SET opened_until=now()-interval '1 second'");
    await ask("How long do refunds take?");
    assert.equal((await sql<{ open: boolean }>("SELECT opened_until > now() AS open FROM ai_breakers"))[0].open, true, "the probe failed: open again");
    down.model = false;
    // Per workspace: b's breaker is its own.
    assert.equal((await sql("SELECT count(*)::int AS n FROM ai_breakers", [], "b"))[0].n, 0);

    /* ---- The analytical store down (decision 4): reports say so; the inbox carries on --------------- */
    const broken: Connect = () => Promise.reject(new Error("analytics unreachable")) as never;
    const unavailable = (e: any) => e.status === 503 && e.code === "REPORTS_UNAVAILABLE" && /inbox isn't affected/.test(e.message);
    await assert.rejects(reportMetric(db.connect, { connect: broken }, "a", "owner-a", { metric: "new_conversations", from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z" }), unavailable);
    await assert.rejects(reportFlow(db.connect, { connect: broken }, "a", "owner-a", { from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z" }), unavailable);
    await assert.rejects(readReportingStatus(db.connect, { connect: broken }, "a", "owner-a"), unavailable);
    // The inbox's own work doesn't touch the store: a conversation starts, is replied to and closed.
    const inbox = await tenant(db.connect, "a", async (q) => {
      const identity = await getIdentity(q, "a", "anonymous", "while-reports-down");
      const { conversationId } = (await command(q, "a", { type: "contact", identityId: identity.identityId, brandId: "default" }, crypto.randomUUID(), { action: "start", text: "Hello?" })) as { conversationId: string };
      await command(q, "a", { type: "teammate", principal: "owner-a" }, crypto.randomUUID(), { action: "reply", conversationId, text: "Hi! How can I help?" } as never);
      await command(q, "a", { type: "teammate", principal: "owner-a" }, crypto.randomUUID(), { action: "close", conversationId } as never);
      return conversationId;
    });
    assert.equal((await sql<{ status: string }>("SELECT status FROM conversations WHERE id=$1", [inbox]))[0].status, "closed");

    /* ---- The rollback --------------------------------------------------------------------------------- */
    await db.pg.exec(await readFile("db/rollback/0118_degradation.sql", "utf8"));
    assert.equal((await sql("SELECT count(*)::int AS n FROM conversations"))[0].n > 0, true, "conversations stay");
  } finally {
    await db.close();
  }
});

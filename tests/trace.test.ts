import test from "node:test";
import assert from "node:assert/strict";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { seedFoundation } from "../server/people";
import { runJob, type Job } from "../server/jobs";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { memoryVectorStore, runIndex, scheduleIndex, testEmbedder, type IndexEnvironment } from "../server/knowledge-index";
import { standInAnswerModel, standInClassifier, standInReranker, type AnswerModel, type ClassifierPort } from "../server/ai-model";
import { runAiReply, type AiEnvironment } from "../server/ai-agent";
import { drainConversationOutbox } from "../server/outbox";
import { runWebhooks, type WebhookEnvironment } from "../server/webhooks";
import { changeDeveloperTokens } from "../server/developer";
import { parseTraceparent, recordSpan, routeName, setSpanSink, span, traceCode, type SpanRecord } from "../server/trace";

/** Phase 17 O1 (docs/OBSERVABILITY_PLAN.md, decisions 1 to 4): trace context and spans. */
test("trace context: traceparent parsed strictly, spans nest and continue a recorded trace, and routes are named without ids", async () => {
  const spans: SpanRecord[] = [];
  setSpanSink((s) => spans.push(s));
  try {
    const t = "4bf92f3577b34da6a3ce929d0e0e4736";
    assert.deepEqual(parseTraceparent(`00-${t}-00f067aa0ba902b7-01`), { traceId: t, spanId: "00f067aa0ba902b7" });
    assert.deepEqual(parseTraceparent(` 00-${t.toUpperCase()}-00F067AA0BA902B7-00 `), { traceId: t, spanId: "00f067aa0ba902b7" });
    for (const bad of [null, "", "garbage", `00-${"0".repeat(32)}-00f067aa0ba902b7-01`, `00-${t}-${"0".repeat(16)}-01`, `ff-${t}-00f067aa0ba902b7-01`, `00-${t}-00f067aa0ba902b7`])
      assert.equal(parseTraceparent(bad), null, String(bad));
    assert.equal(traceCode(t), "4bf92f35");

    // A root, a child, a failing child: the children share the trace and name their parent.
    await span("root", { kind: "server" }, async (root, attributes) => {
      attributes.status = 200;
      await span("child", {}, async () => {});
      await assert.rejects(span("broken", {}, async () => Promise.reject(new Error("x"))));
      recordSpan("measured", root.traceId, 12.34, true, { waitedMs: 5 });
    });
    const [child, broken, measured, root] = spans;
    assert.equal(root.name, "root");
    assert.equal(root.parent, null);
    assert.equal(root.status, 200, "work adds attributes as it learns them");
    assert.equal(root.ok, true);
    for (const s of [child, broken, measured]) {
      assert.equal(s.trace, root.trace);
      assert.equal(s.parent, root.span);
    }
    assert.equal(broken.ok, false);
    assert.equal(measured.ms, 12.3);
    assert.equal(measured.waitedMs, 5);

    // Continuing a trace id read from a record (a job's), and a caller's traceparent.
    spans.length = 0;
    await span("job", {}, async () => {}, t);
    await span("api", {}, async () => {}, parseTraceparent(`00-${t}-00f067aa0ba902b7-01`));
    await span("fresh", {}, async () => {}, "not-a-trace-id");
    assert.equal(spans[0].trace, t);
    assert.equal(spans[0].parent, null);
    assert.equal(spans[1].trace, t);
    assert.equal(spans[1].parent, "00f067aa0ba902b7");
    assert.notEqual(spans[2].trace, t, "an invalid id starts a new trace");
    recordSpan("ignored", null, 1, true);
    assert.equal(spans.length, 3, "nothing is recorded without a trace id");

    assert.equal(routeName("GET", "/rest/conversations/123/parts"), "GET /rest/conversations/:id/parts");
    assert.equal(routeName("POST", "/v1/messenger/command"), "POST /v1/messenger/command");
    assert.equal(routeName("GET", "/rest/contacts/4bf92f35-77b3-4da6-a3ce-929d0e0e4736"), "GET /rest/contacts/:id");
  } finally {
    setSpanSink(null);
  }
});

test("one trace from the messenger's send through the API, the job, Zoe's model calls and her reply, back out as a live update; the Trace panel and the reference find it, for who may see it", async () => {
  const db = await testDatabase();
  const spans: SpanRecord[] = [];
  setSpanSink((s) => spans.push(s));
  const index: IndexEnvironment = { embedders: [testEmbedder()], vectors: memoryVectorStore() };
  let modelDown = false;
  const model: AnswerModel = {
    model: "stand-in",
    answer: async (r) => {
      if (modelDown) throw new Error("down");
      return standInAnswerModel().answer(r);
    },
  };
  const classify: ClassifierPort = {
    model: "stand-in-classify",
    classify: async (r, served) => {
      if (modelDown) throw new Error("down");
      return standInClassifier().classify(r, served);
    },
  };
  const ai: AiEnvironment = { model, rerank: standInReranker(), index, classify };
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
  const sql = <T = any>(text: string, values: unknown[] = [], w = "a") => tenant(db.connect, w, async (q) => (await q.query<T>(text, values)).rows);
  const handlers = {
    "knowledge.index": (job: Job) => runIndex(db.connect, index, job),
    "ai.reply": (job: Job) => runAiReply(db.connect, ai, job),
  };
  const drain = async (kind: string) => {
    for (let i = 0; i < 20; i++) {
      const job = (await sql<{ id: string }>("SELECT id FROM jobs WHERE kind=$1 AND state IN ('queued','running') ORDER BY created_at LIMIT 1", [kind]))[0];
      if (!job) return;
      await runJob(db.connect, "a", job.id, handlers);
    }
  };
  const agent = async (path: string, principal = "owner-a") => {
    const response = await bridgeAgentRequest(
      new Request("https://app.test/api/agent/" + path, { method: "GET", headers: { origin: "https://app.test" } }),
      principal,
      { RELAY_AGENT_INBOX_V1: "true", RELAY_STORAGE_AUTHORITY: "postgres", RELAY_API_ORIGIN: "https://relay.test", RELAY_WORKSPACE_ID: "a", RELAY_BRIDGE_SECRET: env.bridgeSecret },
      (r) => handleApi(r, env),
    );
    return { status: response.status, body: (await response.json()) as any };
  };
  try {
    for (const w of ["a", "b"]) {
      await tenant(db.connect, w, (q) =>
        seedFoundation(q, w, "owner-" + w, { origins: ["https://shop.test"], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }),
      );
      await sql("UPDATE workspace_features SET enabled=true WHERE workspace_id=$1 AND name IN ('knowledge_v1','knowledge_index_v1','ai_agent_v1')", [w], w);
    }
    await sql("INSERT INTO knowledge_records(workspace_id,id,source,owner_id,audience,for_ai,for_help_center) VALUES('a','refunds','article','owner','public',true,false)");
    await sql(
      "INSERT INTO knowledge_locales(workspace_id,record_id,locale,status,draft_title,published_title,published_text,published_revision,published_at) VALUES('a','refunds','en','published','Refunds','Refunds','Refunds take five working days to reach the card you paid with.',1,now())",
    );
    await scheduleIndex(db.connect, "a");
    await drain("knowledge.index");
    // Rows written outside any trace carry none.
    assert.equal((await sql("SELECT 1 FROM jobs WHERE trace_id IS NOT NULL")).length, 0);
    await sql("INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES('a','agent-1','agent-1-a','Agent one','agent')");

    const boot = (await handleApi(
      new Request("https://relay.test/v1/messenger/boot", {
        method: "POST",
        headers: { origin: "https://shop.test", "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({ workspaceId: "a", brandId: "default", deviceToken: "device-trace-".repeat(3), pageUrl: "https://shop.test" }),
      }),
      env,
    ).then((r) => r.json())) as any;
    const send = (traceparent: string | null, body: Record<string, unknown>) =>
      handleApi(
        new Request("https://relay.test/v1/messenger/command", {
          method: "POST",
          headers: {
            origin: "https://shop.test",
            authorization: "Bearer " + boot.token,
            "content-type": "application/json",
            "idempotency-key": crypto.randomUUID(),
            ...(traceparent ? { traceparent } : {}),
          },
          body: JSON.stringify(body),
        }),
        env,
      );

    // 1. The messenger's send: the API continues its trace and says so.
    const trace = "4bf92f3577b34da6a3ce929d0e0e4736";
    const sent = await send(`00-${trace}-00f067aa0ba902b7-01`, { action: "start", text: "How long do refunds take?" });
    assert.equal(sent.status, 200);
    assert.equal(parseTraceparent(sent.headers.get("traceparent"))?.traceId, trace, "the response names the trace it continued");
    assert.match(sent.headers.get("access-control-expose-headers") ?? "", /traceparent/);
    const conversation = ((await sent.json()) as any).conversationId as string;
    const api = spans.find((s) => s.name === "POST /v1/messenger/command")!;
    assert.equal(api.trace, trace);
    assert.equal(api.parent, "00f067aa0ba902b7");
    assert.equal(api.status, 200);

    // 2. The message saved, its job queued and the live update waiting: all on the trace.
    const saved = await sql<{ kind: string; trace_id: string }>("SELECT kind,trace_id FROM conversation_parts WHERE conversation_id=$1 ORDER BY seq", [conversation]);
    assert.ok(saved.some((p) => p.kind === "customer_message"));
    assert.ok(saved.every((p) => p.trace_id === trace), "every part the send wrote (its state too)");
    const job = (await sql<{ trace_id: string; started_at: string | null }>("SELECT trace_id,started_at FROM jobs WHERE kind='ai.reply'"))[0];
    assert.equal(job.trace_id, trace);
    assert.equal(job.started_at, null);
    assert.ok((await sql("SELECT 1 FROM outbox WHERE resource_id=$1 AND trace_id=$2", [conversation, trace])).length);

    // 3. The job runs within the trace: Zoe's model calls (with time and outcome) and her reply carry it.
    await drain("ai.reply");
    assert.ok((await sql<{ started_at: string }>("SELECT started_at FROM jobs WHERE kind='ai.reply'"))[0].started_at, "the job's start is kept");
    const jobSpan = spans.find((s) => s.name === "job ai.reply")!;
    assert.equal(jobSpan.trace, trace);
    assert.equal(jobSpan.done, true);
    assert.equal(jobSpan.lane, "interactive");
    const calls = await sql<{ kind: string; trace_id: string; duration_ms: number; outcome: string }>("SELECT kind,trace_id,duration_ms,outcome FROM ai_model_calls WHERE conversation_id=$1 ORDER BY kind", [conversation]);
    assert.deepEqual(calls.map((c) => [c.kind, c.trace_id, c.outcome]), [["answer", trace, "ok"], ["classify", trace, "ok"]]);
    assert.ok(calls.every((c) => Number.isInteger(c.duration_ms) && c.duration_ms >= 0));
    const modelSpans = spans.filter((s) => s.name.startsWith("model "));
    assert.deepEqual(modelSpans.map((s) => [s.name, s.trace, s.parent, s.outcome, s.model]).sort(), [
      ["model answer", trace, jobSpan.span, "ok", "stand-in"],
      ["model classify", trace, jobSpan.span, "ok", "stand-in-classify"],
    ].sort() as any);
    for (const s of modelSpans) assert.equal(JSON.stringify(s).includes("refunds"), false, "a span never carries what was sent");
    const reply = (await sql<{ trace_id: string }>("SELECT trace_id FROM conversation_parts WHERE conversation_id=$1 AND kind='ai_reply'", [conversation]))[0];
    assert.equal(reply.trace_id, trace);

    // 4. Back out: the live update published, as a span of the trace.
    await drainConversationOutbox(db.connect, "a", async () => {});
    const published = spans.filter((s) => s.name === "realtime publish" && s.trace === trace);
    assert.ok(published.length >= 1);
    assert.ok(typeof published[0].waitedMs === "number");

    // 5. A request without a traceparent starts its own trace; a failed model call is recorded so.
    modelDown = true;
    const second = await send(null, { action: "reply", conversationId: conversation, text: "And for a bank transfer?" });
    const other = parseTraceparent(second.headers.get("traceparent"))!.traceId;
    assert.notEqual(other, trace);
    await drain("ai.reply");
    assert.deepEqual(
      (await sql<{ outcome: string }>("SELECT outcome FROM ai_model_calls WHERE conversation_id=$1 AND trace_id=$2 AND kind='classify'", [conversation, other])).map((c) => c.outcome),
      ["failed"],
    );

    // 6. The Trace panel: each trace, newest first, every hop in order, no message text.
    const panel = await agent("trace?" + new URLSearchParams({ conversation }));
    assert.equal(panel.status, 200, JSON.stringify(panel.body));
    assert.equal(panel.body.allowed, true);
    assert.deepEqual(panel.body.traces.map((t: any) => t.traceId), [other, trace]);
    const first = panel.body.traces[1];
    assert.equal(first.code, "4bf92f35");
    const kinds = first.steps.map((s: any) => s.kind);
    for (const k of ["message", "job", "model", "live"]) assert.ok(kinds.includes(k), `${k} in ${kinds}`);
    assert.ok(first.steps.some((s: any) => s.label === "The customer's message saved"));
    assert.ok(first.steps.some((s: any) => s.label === "Zoe's reply saved"));
    const jobStep = first.steps.find((s: any) => s.kind === "job");
    assert.equal(jobStep.label, "Job ai.reply done");
    assert.match(jobStep.detail, /interactive lane, waited \d+ ms to start/);
    assert.ok(first.steps.some((s: any) => s.kind === "model" && s.ok === true && /stand-in/.test(s.detail)));
    assert.ok(panel.body.traces[0].steps.some((s: any) => s.kind === "model" && s.ok === false && /failed/.test(s.label)));
    const steps = first.steps.map((s: any) => s.at);
    assert.deepEqual(steps, [...steps].sort(), "in time order");
    assert.equal(JSON.stringify(panel.body).includes("refunds take"), false);
    assert.equal(JSON.stringify(panel.body).toLowerCase().includes("how long do refunds"), false, "never a message's text");

    // 7. The reference a customer quotes finds the conversation; a whole trace id too.
    const found = await agent("trace-lookup?" + new URLSearchParams({ code: " 4BF92F35 " }));
    assert.equal(found.status, 200, JSON.stringify(found.body));
    assert.deepEqual(found.body.matches.map((m: any) => [m.conversationId, m.code]), [[conversation, "4bf92f35"]]);
    assert.equal((await agent("trace-lookup?" + new URLSearchParams({ code: trace }))).body.matches.length, 1);
    assert.equal((await agent("trace-lookup?" + new URLSearchParams({ code: "00000000" }))).body.matches.length, 0);
    const invalid = await agent("trace-lookup?" + new URLSearchParams({ code: "nope" }));
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error.code, "INVALID_CODE");

    // 8. Only who manages the workspace: a teammate who can read the conversation sees no panel and can't look up.
    assert.deepEqual((await agent("trace?" + new URLSearchParams({ conversation }), "agent-1-a")).body, { allowed: false });
    assert.equal((await agent("trace-lookup?code=4bf92f35", "agent-1-a")).status, 403);
    // Another workspace's manager finds nothing of this one's.
    const elsewhere = await bridgeAgentRequest(
      new Request("https://app.test/api/agent/trace-lookup?code=4bf92f35", { headers: { origin: "https://app.test" } }),
      "owner-b",
      { RELAY_AGENT_INBOX_V1: "true", RELAY_STORAGE_AUTHORITY: "postgres", RELAY_API_ORIGIN: "https://relay.test", RELAY_WORKSPACE_ID: "b", RELAY_BRIDGE_SECRET: env.bridgeSecret },
      (r) => handleApi(r, env),
    );
    assert.deepEqual(((await elsewhere.json()) as any).matches, []);
    assert.equal((await agent("trace?" + new URLSearchParams({ conversation: "missing" }))).status, 404);
  } finally {
    setSpanSink(null);
    await db.close();
  }
});

test("a webhook keeps the trace of the change that raised it: the REST request's, through its fan-out and each attempt", async () => {
  const db = await testDatabase();
  const spans: SpanRecord[] = [];
  setSpanSink((s) => spans.push(s));
  const answers = [500, 200];
  const webhooks: WebhookEnvironment = {
    key: "k".repeat(40),
    policy: { allowHosts: ["hooks.test"], fetch: (async () => new Response("", { status: answers.shift() ?? 200 })) as typeof fetch },
  };
  const env = { connect: db.connect, sessionSecret: "s".repeat(40), identityMaster: "m".repeat(40), bridgeSecret: "b".repeat(40), realtimeUrl: "wss://relay.test/realtime", webhooks } as ApiEnvironment;
  const sql = <T = any>(text: string, values: unknown[] = []) => tenant(db.connect, "a", async (q) => (await q.query<T>(text, values)).rows);
  try {
    await tenant(db.connect, "a", (q) => seedFoundation(q, "a", "owner-a", { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    await sql("UPDATE workspace_features SET enabled=true WHERE name='developer_api_v1'");
    const { token } = (await tenant(db.connect, "a", (q) => changeDeveloperTokens(q, "a", "owner-a", { action: "create", name: "Hooks", scopes: ["contacts.personal_data", "workspace.manage"] }))) as { token: string };
    const rest = (path: string, body: unknown, traceparent?: string) =>
      handleApi(
        new Request("https://relay.test/rest/" + path, {
          method: "POST",
          headers: { authorization: "Bearer " + token, "content-type": "application/json", ...(traceparent ? { traceparent } : {}) },
          body: JSON.stringify(body),
        }),
        env,
      );
    assert.equal((await rest("webhooks", { url: "http://hooks.test/in", topics: ["contact.created"] })).status, 201);
    const trace = "0af7651916cd43dd8448eb211c80319c";
    const made = await rest("contacts", { external_id: "u-1", name: "Ada" }, `00-${trace}-b7ad6b7169203331-01`);
    assert.equal(made.status, 201);
    assert.equal(parseTraceparent(made.headers.get("traceparent"))?.traceId, trace);
    assert.equal((await sql<{ trace_id: string }>("SELECT trace_id FROM webhook_events"))[0].trace_id, trace, "the event is written in the request's transaction");
    // Fanned out and tried twice (a 500, then a 200), each attempt a span of the trace.
    for (let i = 0; i < 3; i++) {
      await runWebhooks(db.connect, webhooks, { workspace_id: "a" } as never);
      await sql("UPDATE webhook_deliveries SET next_attempt_at=now() WHERE status='pending'");
    }
    const delivery = (await sql<{ trace_id: string; status: string; attempts: number }>("SELECT trace_id,status,attempts FROM webhook_deliveries"))[0];
    assert.deepEqual(delivery, { trace_id: trace, status: "delivered", attempts: 2 });
    const attempts = spans.filter((s) => s.name === "webhook contact.created");
    assert.deepEqual(attempts.map((s) => [s.trace, s.status, s.delivered, s.attempt]), [[trace, 500, false, 1], [trace, 200, true, 2]]);
  } finally {
    setSpanSink(null);
    await db.close();
  }
});

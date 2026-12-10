import test from "node:test";
import assert from "node:assert/strict";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { getIdentity, seedFoundation } from "../server/people";
import { command } from "../server/conversations";
import { enqueueJob, runJob, type Job } from "../server/jobs";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { queueDefaultAssignment, runDefaultAssignment } from "../server/assignment-settings";
import { memoryVectorStore, testEmbedder } from "../server/knowledge-index";
import { standInAnswerModel, standInClassifier, standInReranker } from "../server/ai-model";
import { runAiReply, type AiEnvironment } from "../server/ai-agent";

/** Settings › Inbox › Assignments › General (docs/SETTINGS_STEP6.md). */
test("assignment settings: behind their flag; saved by managers, checked, idempotent and kept to the workspace; the default assignee waits for workflows and Zoe; replies self-assign; presence reaches the inbox", async () => {
  const db = await testDatabase();
  const ai: AiEnvironment = {
    model: standInAnswerModel(),
    rerank: standInReranker(),
    index: { embedders: [testEmbedder()], vectors: memoryVectorStore() },
    classify: standInClassifier(),
  };
  const env: ApiEnvironment = {
    connect: db.connect,
    sessionSecret: "s".repeat(40),
    identityMaster: "m".repeat(40),
    bridgeSecret: "b".repeat(40),
    realtimeUrl: "wss://relay.test/realtime",
    storageTransport: "local-pglite",
    ai,
  };
  const sql = <T = any>(w: string, text: string, values: unknown[] = []) =>
    tenant(db.connect, w, async (q) => (await q.query<T>(text, values)).rows);
  const agent = async (path: string, data?: unknown, principal = "owner-a", workspace = "a", key: string = crypto.randomUUID()) => {
    const response = await bridgeAgentRequest(
      new Request("https://app.test/api/agent/" + path, {
        method: data === undefined ? "GET" : "POST",
        headers: { origin: "https://app.test", "content-type": "application/json", "idempotency-key": key },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      }),
      principal,
      {
        RELAY_AGENT_INBOX_V1: "true",
        RELAY_STORAGE_AUTHORITY: "postgres",
        RELAY_API_ORIGIN: "https://relay.test",
        RELAY_WORKSPACE_ID: workspace,
        RELAY_BRIDGE_SECRET: env.bridgeSecret,
      },
      (r) => handleApi(r, env),
    );
    return { status: response.status, body: (await response.json()) as any };
  };
  const handlers = {
    "assignment.default": (job: Job) => runDefaultAssignment(db.connect, job),
    "ai.reply": (job: Job) => runAiReply(db.connect, ai, job),
  };
  /** Runs the queued jobs of a kind; returns their results. */
  const drain = async (kind: string) => {
    const results: any[] = [];
    for (let i = 0; i < 20; i++) {
      const job = (await sql<{ id: string }>("a", "SELECT id FROM jobs WHERE kind=$1 AND state IN ('queued','running') ORDER BY created_at LIMIT 1", [kind]))[0];
      if (!job) break;
      await runJob(db.connect, "a", job.id, handlers);
      results.push((await sql("a", "SELECT result FROM jobs WHERE id=$1", [job.id]))[0].result);
    }
    return results;
  };
  let n = 0;
  const start = (text = "Hello") =>
    tenant(db.connect, "a", async (q) => {
      const identity = await getIdentity(q, "a", "anonymous", "customer-" + ++n);
      const r = (await command(q, "a", { type: "contact", identityId: identity.identityId, brandId: "default" }, "start-" + crypto.randomUUID(), {
        action: "start",
        text,
      })) as { conversationId: string };
      return r.conversationId;
    });
  const holder = async (id: string) =>
    (await sql<{ assigned: string; team_id: string | null }>("a", "SELECT assigned,team_id FROM conversations WHERE id=$1", [id]))[0];
  const teammate = (p: Record<string, unknown>) =>
    tenant(db.connect, "a", (q) => command(q, "a", { type: "teammate", principal: "owner-a" }, crypto.randomUUID(), p as never));
  const OFF = { defaultAssignee: null, assignOnReply: false, showPresence: true };
  try {
    for (const w of ["a", "b"]) {
      await tenant(db.connect, w, (q) =>
        seedFoundation(q, w, "owner-" + w, {
          origins: ["https://shop.test"],
          master: env.identityMaster,
          identitySecret: new TextEncoder().encode("i".repeat(32)),
          enable: true,
        }),
      );
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE workspace_id=$1 AND name IN ('routing_v1','settings_v1')", [w]);
    }
    await sql("a", "INSERT INTO teams(workspace_id,id,name,method) VALUES('a','support','Support','round_robin')");
    await sql("a", "INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES('a','grace','grace-a','Grace','agent')");
    await sql("a", "INSERT INTO teammate_teams(workspace_id,teammate_id,team_id) VALUES('a','grace','support')");
    const save = (body: Record<string, unknown>, principal = "owner-a", workspace = "a", key?: string) =>
      agent("assignment-settings", { ...OFF, ...body }, principal, workspace, key);

    // Off by default: today's behaviour, nothing to save, nothing queued.
    assert.deepEqual((await agent("assignment-settings")).body, { enabled: false, settings: OFF });
    assert.equal((await save({})).body.error.code, "FEATURE_DISABLED");
    await start();
    assert.deepEqual(await drain("assignment.default"), [], "no default, no job");
    for (const w of ["a", "b"])
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE workspace_id=$1 AND name='assignments_general_v1'", [w]);

    // Saved by workspace managers only, and checked.
    assert.equal((await save({ assignOnReply: true }, "grace-a")).status, 403);
    assert.equal((await save({ defaultAssignee: { type: "team", id: "nope" } })).body.error.code, "INVALID_DEFAULT_ASSIGNEE");
    assert.equal((await save({ defaultAssignee: { type: "robot", id: "x" } })).body.error.code, "INVALID_DEFAULT_ASSIGNEE");
    assert.equal((await agent("assignment-settings", { defaultAssignee: null })).body.error.code, "INVALID_ASSIGN_ON_REPLY");
    // Another workspace can't name this one's team, and reads only its own settings.
    assert.equal((await save({ defaultAssignee: { type: "team", id: "support" } }, "owner-b", "b")).body.error.code, "INVALID_DEFAULT_ASSIGNEE");

    // A default team inbox: saved once for a retried key, in the audit log.
    const key = crypto.randomUUID();
    const body = { defaultAssignee: { type: "team", id: "support" }, assignOnReply: false };
    const saved = await save(body, "owner-a", "a", key);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual((await save(body, "owner-a", "a", key)).body, saved.body);
    assert.equal((await sql("a", "SELECT 1 FROM audit_events WHERE action LIKE 'assignment_settings.%'")).length, 1);
    assert.deepEqual((await agent("assignment-settings", undefined, "owner-b", "b")).body, { enabled: true, settings: OFF });
    assert.deepEqual((await agent("assignment-settings", undefined, "grace-a")).body.settings.defaultAssignee, { type: "team", id: "support" }, "anyone reads them");

    // A new conversation goes to the team inbox, whose routing assigns it (round robin: Grace).
    const toTeam = await start();
    assert.deepEqual(await drain("assignment.default"), [{ applied: true }]);
    assert.deepEqual(await holder(toTeam), { assigned: "grace", team_id: "support" });
    const change = (await sql("a", "SELECT author_type,author_id,data FROM conversation_parts WHERE conversation_id=$1 AND kind='assignment_change' ORDER BY seq", [toTeam]))[0];
    assert.deepEqual([change.author_type, change.author_id, change.data.reason], ["system", "default-assignee", "default_assignee"]);
    // Its second message queues nothing: it isn't new.
    const contact = (await sql("a", "SELECT primary_identity_id FROM conversations WHERE id=$1", [toTeam]))[0].primary_identity_id;
    await tenant(db.connect, "a", (q) =>
      command(q, "a", { type: "contact", identityId: contact, brandId: "default" }, crypto.randomUUID(), { action: "reply", conversationId: toTeam, text: "Still there?" }),
    );
    assert.deepEqual(await drain("assignment.default"), []);

    // A workflow about to start goes first; when it ends without assigning, the default applies.
    await save({ defaultAssignee: { type: "teammate", id: "grace" } });
    const waiting = await start();
    const flow = await tenant(db.connect, "a", (q) => enqueueJob(q, "a", "workflow.start", { conversationId: waiting }, {}));
    assert.deepEqual(await drain("assignment.default"), [{ applied: false, reason: "workflow" }]);
    assert.deepEqual(await holder(waiting), { assigned: "", team_id: null });
    await sql("a", "UPDATE jobs SET state='succeeded' WHERE id=$1", [flow]);
    await tenant(db.connect, "a", (q) => queueDefaultAssignment(q, "a", waiting));
    assert.deepEqual(await drain("assignment.default"), [{ applied: true }]);
    assert.deepEqual(await holder(waiting), { assigned: "grace", team_id: null }, "a teammate default: theirs, no team");
    // Assigned in the meantime: left alone.
    const taken = await start();
    const owner = (await sql("a", "SELECT id FROM teammates WHERE principal_id='owner-a'"))[0].id;
    await teammate({ action: "assign", conversationId: taken, teammateId: owner });
    assert.deepEqual(await drain("assignment.default"), [{ applied: false, reason: "routed" }]);
    assert.equal((await holder(taken)).assigned, owner);

    // Self-assign by replying: off, a reply changes nothing; on, it makes the conversation yours
    // (its team inbox stays); a note never does.
    await save({});
    const plain = await start();
    await teammate({ action: "reply", conversationId: plain, text: "Hi" });
    assert.equal((await holder(plain)).assigned, "");
    await save({ assignOnReply: true });
    await teammate({ action: "note", conversationId: plain, text: "Looking" });
    assert.equal((await holder(plain)).assigned, "", "a note doesn't assign");
    await teammate({ action: "reply", conversationId: plain, text: "On it" });
    assert.equal((await holder(plain)).assigned, owner);
    await sql("a", "UPDATE teams SET method='manual' WHERE id='support'");
    const inTeam = await start();
    await teammate({ action: "assign", conversationId: inTeam, teamId: "support" });
    await teammate({ action: "reply", conversationId: inTeam, text: "Hello from the team" });
    assert.deepEqual(await holder(inTeam), { assigned: owner, team_id: "support" });
    const reason = (await sql("a", "SELECT data FROM conversation_parts WHERE conversation_id=$1 AND kind='assignment_change' ORDER BY seq DESC LIMIT 1", [inTeam]))[0].data.reason;
    assert.equal(reason, "replied");

    // Presence reaches the inbox's snapshot.
    assert.equal((await agent("inbox")).body.capabilities.presence, true);
    await save({ showPresence: false });
    assert.equal((await agent("inbox")).body.capabilities.presence, false);
    assert.equal((await agent("inbox", undefined, "owner-b", "b")).body.capabilities.presence, true, "another workspace's own");

    // Zoe answers first; her handover without a team of her own goes to the default.
    await sql("a", "UPDATE teams SET method='round_robin' WHERE id='support'");
    await save({ defaultAssignee: { type: "team", id: "support" } });
    await sql("a", "UPDATE workspace_features SET enabled=true WHERE workspace_id='a' AND name IN ('ai_agent_v1','knowledge_v1','knowledge_index_v1')");
    const human = await start("Can I talk to a human please?");
    assert.deepEqual(await drain("assignment.default"), [{ applied: false, reason: "zoe" }]);
    assert.deepEqual(await holder(human), { assigned: "", team_id: null });
    await drain("ai.reply");
    assert.deepEqual(await holder(human), { assigned: "grace", team_id: "support" });
    // Handed over (escalated, or needs_input outside the seeded office hours).
    assert.ok(["escalated", "needs_input"].includes((await sql("a", "SELECT ai_state FROM conversations WHERE id=$1", [human]))[0].ai_state));
  } finally {
    await db.close();
  }
});

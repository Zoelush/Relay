/**
 * A conversation's traces, rebuilt from Relay's own records (phase 17 O1; docs/OBSERVABILITY_PLAN.md,
 * decisions 1 to 4), for who manages the workspace (`workspace.manage`) and Relay support under a
 * grant (read-only, each view audited by the API).
 *
 * - **`readTrace`**: each trace in the conversation, newest first (at most 30). For each, in the
 *   order things happened (a job when it started, a live update or delivery when it went out), the
 *   messages saved, the jobs queued and run (with their wait), Zoe's model calls
 *   (provider, model, time, outcome) and connector calls, the live update published, channel
 *   deliveries and webhooks. Internals only: never a message's text, what was sent to a model, or a
 *   connector's inputs.
 * - **`findTrace`**: the conversations behind the short code a customer quotes (decision 3).
 */
import { assert, type Sql } from "./db";
import { authorize, can, visibleTo } from "./policy";
import { TRACE_CODE, TRACE_ID, traceCode } from "./trace";

export type TraceStep = {
  at: string;
  /** What kind of record it came from. */
  kind: "message" | "job" | "model" | "connector" | "live" | "delivery" | "webhook";
  label: string;
  /** How long it took, where that's known. */
  ms: number | null;
  ok: boolean | null;
  detail: string;
};
export type ConversationTrace = { traceId: string; code: string; startedAt: string; steps: TraceStep[] };

const MAX_TRACES = 30;
const iso = (v: string | Date | null) => (v ? new Date(v).toISOString() : null);
const between = (a: string | Date | null, b: string | Date | null) => (a && b ? Math.max(0, new Date(b).getTime() - new Date(a).getTime()) : null);
const PART: Record<string, string> = {
  customer_message: "The customer's message saved",
  teammate_reply: "A teammate's reply saved",
  internal_note: "A note saved",
  ai_reply: "Zoe's reply saved",
  workflow_message: "A workflow's message saved",
  attachment: "An attachment saved",
  rating: "A rating saved",
  channel_handover: "Moved to another channel",
  merge_marker: "Merged",
};
const partLabel = (kind: string, author: string) =>
  PART[kind] ?? `${author === "ai" ? "Zoe's" : author === "teammate" ? "A teammate's" : author === "contact" ? "The customer's" : "Relay's"} ${kind.replace(/_change$/, " change").replace(/_/g, " ")}`;

async function allowed(db: Sql, w: string, principal: string) {
  return can(db, w, principal, "workspace.manage");
}
async function visibleConversation(db: Sql, w: string, principal: string, conversationId: string) {
  const me = await authorize(db, w, principal, "conversations.read");
  const c = (await db.query<{ assigned: string | null; team_id: string | null }>("SELECT assigned,team_id FROM conversations WHERE workspace_id=$1 AND id=$2", [w, conversationId])).rows[0];
  assert(c && visibleTo(me, c), "CONVERSATION_NOT_FOUND", "Conversation unavailable.", 404);
}

export async function readTrace(db: Sql, w: string, principal: string, conversationId: string): Promise<{ allowed: false } | { allowed: true; traces: ConversationTrace[] }> {
  if (!(await allowed(db, w, principal))) return { allowed: false };
  await visibleConversation(db, w, principal, conversationId);
  const parts = (
    await db.query<{ trace_id: string; kind: string; author_type: string; channel: string | null; created_at: string }>(
      `SELECT p.trace_id,p.kind,p.author_type,p.channel,p.created_at FROM conversation_parts p
       WHERE p.workspace_id=$1 AND p.conversation_id=$2 AND p.trace_id IN (
         SELECT trace_id FROM conversation_parts WHERE workspace_id=$1 AND conversation_id=$2 AND trace_id IS NOT NULL
         GROUP BY trace_id ORDER BY max(seq) DESC LIMIT ${MAX_TRACES})
       ORDER BY p.seq`,
      [w, conversationId],
    )
  ).rows;
  const ids = [...new Set(parts.map((p) => p.trace_id))];
  if (!ids.length) return { allowed: true, traces: [] };
  const steps = new Map<string, TraceStep[]>(ids.map((id) => [id, []]));
  const add = (trace: string, step: TraceStep) => steps.get(trace)?.push(step);
  for (const p of parts)
    add(p.trace_id, {
      at: iso(p.created_at)!,
      kind: "message",
      label: partLabel(p.kind, p.author_type),
      ms: null,
      ok: true,
      detail: p.channel ? `On ${p.channel}` : "",
    });
  const jobs = (
    await db.query<{ trace_id: string; kind: string; state: string; lane: string; attempts: number; created_at: string; started_at: string | null; completed_at: string | null; updated_at: string; last_error: string | null }>(
      "SELECT trace_id,kind,state,lane,attempts,created_at,started_at,completed_at,updated_at,last_error FROM jobs WHERE workspace_id=$1 AND trace_id=ANY($2::text[])",
      [w, ids],
    )
  ).rows;
  for (const j of jobs) {
    const done = j.completed_at ?? (["failed", "dead_letter"].includes(j.state) ? j.updated_at : null);
    add(j.trace_id, {
      // When it ran (its wait is in the detail): queued in the same transaction as a message, its
      // created_at is that transaction's start, before the message itself.
      at: iso(j.started_at ?? j.created_at)!,
      kind: "job",
      label: `Job ${j.kind} ${j.state === "succeeded" ? "done" : j.state === "dead_letter" ? "gave up" : j.state.replace(/_/g, " ")}`,
      ms: between(j.created_at, done),
      ok: j.state === "succeeded" ? true : ["failed", "dead_letter"].includes(j.state) ? false : null,
      detail: [
        `${j.lane} lane`,
        j.started_at ? `waited ${between(j.created_at, j.started_at)} ms to start` : "not started",
        j.attempts > 1 ? `${j.attempts} attempts` : "",
        j.last_error ? `last error ${j.last_error}` : "",
      ].filter(Boolean).join(", "),
    });
  }
  const models = (
    await db.query<{ trace_id: string; kind: string; model: string; provider: string | null; failover: string | null; duration_ms: number | null; outcome: string | null; created_at: string }>(
      "SELECT trace_id,kind,model,provider,failover,duration_ms,outcome,created_at FROM ai_model_calls WHERE workspace_id=$1 AND conversation_id=$2 AND trace_id=ANY($3::text[])",
      [w, conversationId, ids],
    )
  ).rows;
  for (const m of models)
    add(m.trace_id, {
      // Recorded once the message was handled: placed at its start where the time is known.
      at: iso(m.duration_ms !== null ? new Date(new Date(m.created_at).getTime() - m.duration_ms) : m.created_at)!,
      kind: "model",
      label: `Zoe's ${m.kind === "classify" ? "classifier" : "answer"} model ${m.outcome === "failed" ? "failed" : "answered"}`,
      ms: m.duration_ms,
      ok: m.outcome === null ? null : m.outcome === "ok",
      detail: [m.provider ?? "", m.model, m.failover ? `after ${m.failover} failed` : ""].filter(Boolean).join(", "),
    });
  const calls = (
    await db.query<{ trace_id: string; name: string | null; method: string; status: number | null; result: string; duration_ms: number; attempts: number; created_at: string }>(
      `SELECT c.trace_id,k.name,c.method,c.status,c.result,c.duration_ms,c.attempts,c.created_at FROM ai_connector_calls c
       LEFT JOIN ai_connectors k ON k.workspace_id=c.workspace_id AND k.id=c.connector_id
       WHERE c.workspace_id=$1 AND c.conversation_id=$2 AND c.trace_id=ANY($3::text[])`,
      [w, conversationId, ids],
    )
  ).rows;
  for (const c of calls)
    add(c.trace_id, {
      at: iso(new Date(new Date(c.created_at).getTime() - c.duration_ms))!,
      kind: "connector",
      label: `Connector ${c.name ?? "call"} ${c.result === "ok" ? "answered" : "failed"}`,
      ms: c.duration_ms,
      ok: c.result === "ok",
      detail: [c.method, c.status !== null ? `status ${c.status}` : "", c.result !== "ok" ? c.result.replace(/_/g, " ") : "", c.attempts > 1 ? `${c.attempts} attempts` : ""].filter(Boolean).join(", "),
    });
  const live = (
    await db.query<{ trace_id: string; created_at: string; published_at: string | null }>(
      "SELECT trace_id,min(created_at) AS created_at,max(published_at) AS published_at FROM outbox WHERE workspace_id=$1 AND kind='conversation' AND resource_id=$2 AND trace_id=ANY($3::text[]) GROUP BY trace_id",
      [w, conversationId, ids],
    )
  ).rows;
  for (const o of live)
    add(o.trace_id, {
      at: iso(o.published_at ?? o.created_at)!,
      kind: "live",
      label: o.published_at ? "Live update published" : "Live update waiting",
      ms: between(o.created_at, o.published_at),
      ok: o.published_at ? true : null,
      detail: "To the inbox and the messenger",
    });
  const deliveries = (
    await db.query<{ trace_id: string; channel: string; purpose: string; status: string; attempts: number; error: string; created_at: string; updated_at: string }>(
      "SELECT trace_id,channel,purpose,status,attempts,error,created_at,updated_at FROM channel_deliveries WHERE workspace_id=$1 AND conversation_id=$2 AND trace_id=ANY($3::text[])",
      [w, conversationId, ids],
    )
  ).rows;
  for (const d of deliveries)
    add(d.trace_id, {
      at: iso(d.status === "queued" ? d.created_at : d.updated_at)!,
      kind: "delivery",
      label: `Delivery by ${d.channel} ${d.status}`,
      ms: d.status === "queued" ? null : between(d.created_at, d.updated_at),
      ok: ["sent", "delivered", "read"].includes(d.status) ? true : ["failed", "suppressed"].includes(d.status) ? false : null,
      detail: [d.purpose.replace(/_/g, " "), d.attempts > 1 ? `${d.attempts} attempts` : "", d.error].filter(Boolean).join(", "),
    });
  const hooks = (
    await db.query<{ trace_id: string; topic: string; status: string; attempts: number; last_status: number | null; created_at: string; delivered_at: string | null }>(
      "SELECT trace_id,topic,status,attempts,last_status,created_at,delivered_at FROM webhook_deliveries WHERE workspace_id=$1 AND trace_id=ANY($2::text[])",
      [w, ids],
    )
  ).rows;
  for (const h of hooks)
    add(h.trace_id, {
      at: iso(h.delivered_at ?? h.created_at)!,
      kind: "webhook",
      label: `Webhook ${h.topic} ${h.status}`,
      ms: between(h.created_at, h.delivered_at),
      ok: h.status === "delivered" ? true : h.status === "abandoned" ? false : null,
      detail: [h.attempts ? `${h.attempts} ${h.attempts === 1 ? "attempt" : "attempts"}` : "not tried yet", h.last_status !== null ? `last answer ${h.last_status}` : ""].filter(Boolean).join(", "),
    });
  const traces = ids.map((traceId) => {
    const list = steps.get(traceId)!.sort((a, b) => a.at.localeCompare(b.at));
    return { traceId, code: traceCode(traceId), startedAt: list[0].at, steps: list };
  });
  return { allowed: true, traces: traces.sort((a, b) => b.startedAt.localeCompare(a.startedAt)) };
}

/** The conversations a quoted code (or a whole trace id) points to, within what the teammate may see. */
export async function findTrace(db: Sql, w: string, principal: string, code: string) {
  assert(await allowed(db, w, principal), "FORBIDDEN", "You do not have permission for this action.", 403);
  const c = code.trim().toLowerCase();
  assert(TRACE_CODE.test(c) || TRACE_ID.test(c), "INVALID_CODE", "A reference is 8 letters and numbers (0 to 9, a to f).", 400);
  const me = await authorize(db, w, principal, "conversations.read");
  const rows = (
    await db.query<{ conversation_id: string; title: string; trace_id: string; at: string; assigned: string | null; team_id: string | null }>(
      `SELECT p.conversation_id,c.title,p.trace_id,min(p.created_at) AS at,c.assigned,c.team_id FROM conversation_parts p
       JOIN conversations c ON c.workspace_id=p.workspace_id AND c.id=p.conversation_id
       WHERE p.workspace_id=$1 AND left(p.trace_id,8)=$2 AND p.trace_id IS NOT NULL ${TRACE_ID.test(c) ? "AND p.trace_id=$3" : ""}
       GROUP BY p.conversation_id,c.title,p.trace_id,c.assigned,c.team_id ORDER BY min(p.created_at) DESC LIMIT 20`,
      TRACE_ID.test(c) ? [w, c.slice(0, 8), c] : [w, c],
    )
  ).rows;
  return {
    matches: rows.filter((r) => visibleTo(me, r)).map((r) => ({ conversationId: r.conversation_id, title: r.title, traceId: r.trace_id, code: traceCode(r.trace_id), at: iso(r.at) })),
  };
}

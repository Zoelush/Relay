/**
 * Phase 17 S2 (docs/SCALE_STEP2.md; decisions 7, 8 and 10 of docs/SCALE_PLAN.md): every job kind's
 * lane. Interactive work (a person is waiting) is always taken first, then background work (soon,
 * nobody waiting), then bulk work (large and patient), which also gives way to interactive work in
 * its own workspace before each step. A new job kind gets its lane here; `tests/job-lanes.test.ts`
 * fails on a kind that's enqueued or handled without one.
 *
 * Imports nothing, so anything can read it.
 */
export type Lane = "interactive" | "background" | "bulk";
export const LANE_ORDER: readonly Lane[] = ["interactive", "background", "bulk"];

export const LANES: Record<string, Lane> = {
  // A customer or a teammate is waiting on it.
  "ai.reply": "interactive",
  // Phase 10 K2: copilot's summary when a conversation is reassigned or handed over (nobody waits on it).
  "copilot.summary": "background",
  "copilot.triage": "background",
  "channel.deliver": "interactive",
  "email.receive": "interactive",
  "sms.receive": "interactive",
  "whatsapp.receive": "interactive",
  "meta.receive": "interactive",
  "community.receive": "interactive",
  "attachment.scan": "interactive",
  "messenger.asset.process": "interactive",
  "workflow.start": "interactive",
  "workflow.resume": "interactive",
  // Assignments › General: a new conversation waiting for its default assignee.
  "assignment.default": "interactive",
  "procedure.resume": "interactive",
  "voice.record": "interactive",
  "voice.search": "interactive",
  "voice.buy": "interactive",
  "voice.number": "interactive",
  "sms.number": "interactive",
  "connector.test": "interactive",
  "ai.provider.test": "interactive",
  // Soon, but nobody is waiting on it.
  "inbox.views.project": "background",
  "inbox.views.rebuild": "background",
  "customer.unread.rebuild": "background",
  "search.reindex": "background",
  "conversation.metrics": "background",
  "bulk.apply": "background",
  "bulk.undo": "background",
  "ticket.broadcast": "background",
  "sla.reevaluate": "background",
  "invoice.charge": "background",
  "workflow.timed": "background",
  "voice.recording": "background",
  "webhooks.run": "background",
  "links.check": "background",
  "email.alert": "background",
  "email.domain.check": "background",
  "sso.domain.check": "background",
  "meta.check": "background",
  "whatsapp.check": "background",
  "sms.check": "background",
  "community.check": "background",
  "whatsapp.sync": "background",
  "whatsapp.template": "background",
  "app.uninstalled": "background",
  "knowledge.index": "background",
  "knowledge.duplicates": "background",
  "knowledge.file.process": "background",
  "dsr.export": "background",
  "dsr.delete": "background",
  // Large and patient.
  "import.run": "bulk",
  "outbound.launch": "bulk",
  "analytics.project": "bulk",
  "api.export": "bulk",
  "audit.export": "bulk",
  "retention.apply": "bulk",
  "help.brand.import": "bulk",
  "knowledge.sync.run": "bulk",
};

/** A kind's lane; one this list doesn't know is background (the test keeps the list complete). */
export const laneOf = (kind: string): Lane => LANES[kind] ?? "background";

/** A bulk job gives way to interactive work for at most this long, then takes one step anyway. */
export const YIELD_LIMIT_SECONDS = 30;
/** How soon a bulk job that gave way is offered again. */
export const YIELD_DELAY_MS = 2000;
/** At most this many bulk jobs run at once in one workspace, so workspaces take turns (decision 10). */
export const BULK_PER_WORKSPACE = 2;

export type Waiting = { workspace: string; id: string; kind: string; lane: Lane; created_at: Date | string };
/**
 * The order a runner takes waiting jobs in: lane by lane, and within a lane workspaces in turn
 * (each one's oldest first), so one workspace's thousand jobs don't wait out another's one.
 */
export function turnOrder<T extends Waiting>(waiting: T[]): T[] {
  const out: T[] = [];
  for (const lane of LANE_ORDER) {
    const byWorkspace = new Map<string, T[]>();
    for (const job of waiting.filter((j) => j.lane === lane).sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at) || a.id.localeCompare(b.id))) {
      const list = byWorkspace.get(job.workspace) ?? [];
      list.push(job);
      byWorkspace.set(job.workspace, list);
    }
    const queues = [...byWorkspace.values()];
    for (let round = 0; queues.some((q) => q.length > round); round++) for (const q of queues) if (q[round]) out.push(q[round]);
  }
  return out;
}

/**
 * Work that changes nothing a teammate's inbox shows (indexing, reporting's store): finishing it
 * refreshes nobody's screen. Shared by the hosted queue and the local relay.
 */
export const QUIET_KINDS: ReadonlySet<string> = new Set(["knowledge.index", "knowledge.duplicates", "analytics.project"]);

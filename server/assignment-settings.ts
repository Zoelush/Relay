/**
 * Settings › Inbox › Assignments › General (docs/SETTINGS_STEP6.md), behind `assignments_general_v1`:
 * the default assignee, self-assign by replying, and teammate presence.
 *
 * - The default assignee takes a new inbound conversation that nothing else takes: no workflow is
 *   running or about to start for it, and Zoe isn't answering it (her handover applies it when she has
 *   no team of her own). The check is the `assignment.default` job, queued by the first customer
 *   message and again when a workflow run ends; it looks again before it writes.
 * - Self-assign: a teammate's reply to a conversation nobody is assigned assigns it to them
 *   (`selfAssignOnReply`, from `command`'s reply).
 * - Presence is a display preference: the snapshot's `presence` capability.
 *
 * While the flag is off, `assignmentSettings` answers today's behaviour whatever is stored.
 */
import { assert, DomainError, once, tenant, type Connect, type Sql } from "./db";
import { authorize } from "./policy";
import { featureOn } from "./plans";
import { enqueueJob, type Job } from "./jobs";
import { append, type Conversation } from "./conversations";
import { afterChange } from "./routing";

export const FLAG = "assignments_general_v1";
export type DefaultAssignee = { type: "team" | "teammate"; id: string } | null;
export type AssignmentSettings = {
  defaultAssignee: DefaultAssignee;
  assignOnReply: boolean;
  showPresence: boolean;
};
const OFF: AssignmentSettings = { defaultAssignee: null, assignOnReply: false, showPresence: true };
/** The system actor a default assignment is written by. */
export const DEFAULT_ACTOR = { type: "system", id: "default-assignee" };

export async function assignmentSettings(db: Sql, w: string): Promise<AssignmentSettings> {
  if (!(await featureOn(db, w, FLAG))) return OFF;
  const row = (
    await db.query<{
      default_team_id: string | null;
      default_teammate_id: string | null;
      assign_on_reply: boolean;
      show_presence: boolean;
    }>(
      "SELECT default_team_id,default_teammate_id,assign_on_reply,show_presence FROM assignment_settings WHERE workspace_id=$1",
      [w],
    )
  ).rows[0];
  if (!row) return OFF;
  return {
    defaultAssignee: row.default_team_id
      ? { type: "team", id: row.default_team_id }
      : row.default_teammate_id
        ? { type: "teammate", id: row.default_teammate_id }
        : null,
    assignOnReply: row.assign_on_reply,
    showPresence: row.show_presence,
  };
}

/** What the General tab reads: whether the workspace has it, and the settings. */
export async function readAssignmentSettings(db: Sql, w: string, principal: string) {
  await authorize(db, w, principal, "conversations.read");
  return { enabled: await featureOn(db, w, FLAG), settings: await assignmentSettings(db, w) };
}

/** A workspace manager's save: every field is given each time (the page sends the whole form). */
export async function saveAssignmentSettings(
  db: Sql,
  w: string,
  principal: string,
  p: Record<string, unknown>,
) {
  const me = await authorize(db, w, principal, "workspace.manage");
  assert(await featureOn(db, w, FLAG), "FEATURE_DISABLED", "Assignment settings aren't on for this workspace.", 404);
  const d = p.defaultAssignee as { type?: unknown; id?: unknown } | null | undefined;
  assert(d === null || (typeof d === "object" && d !== undefined), "INVALID_DEFAULT_ASSIGNEE", "Choose a default assignee, or none.");
  assert(typeof p.assignOnReply === "boolean", "INVALID_ASSIGN_ON_REPLY", "Choose what happens when you reply.");
  assert(typeof p.showPresence === "boolean", "INVALID_PRESENCE", "Choose whether to show teammate presence.");
  let team: string | null = null;
  let teammate: string | null = null;
  if (d) {
    assert(
      (d.type === "team" || d.type === "teammate") && typeof d.id === "string" && d.id.length > 0,
      "INVALID_DEFAULT_ASSIGNEE",
      "Choose a team inbox or a teammate.",
    );
    const table = d.type === "team" ? "teams" : "teammates";
    const found = (await db.query(`SELECT 1 FROM ${table} WHERE workspace_id=$1 AND id=$2`, [w, d.id])).rows.length;
    if (!found)
      throw new DomainError(
        "INVALID_DEFAULT_ASSIGNEE",
        d.type === "team" ? "That team inbox is no longer here." : "That teammate is no longer here.",
        404,
      );
    if (d.type === "team") team = d.id as string;
    else teammate = d.id as string;
  }
  await db.query(
    `INSERT INTO assignment_settings(workspace_id,default_team_id,default_teammate_id,assign_on_reply,show_presence,updated_by)
     VALUES($1,$2,$3,$4,$5,$6)
     ON CONFLICT (workspace_id) DO UPDATE SET default_team_id=$2,default_teammate_id=$3,assign_on_reply=$4,show_presence=$5,
       updated_by=$6,updated_at=now()
     WHERE (assignment_settings.default_team_id,assignment_settings.default_teammate_id,assignment_settings.assign_on_reply,assignment_settings.show_presence)
       IS DISTINCT FROM ($2,$3,$4,$5)`,
    [w, team, teammate, p.assignOnReply, p.showPresence, me.id],
  );
  return { settings: await assignmentSettings(db, w) };
}

/** The route's save, applied once per idempotency key. */
export function saveAssignmentSettingsOnce(
  db: Sql,
  w: string,
  principal: string,
  key: string,
  p: Record<string, unknown>,
) {
  return once(db, w, "assignment-settings:" + principal, key, p, () => saveAssignmentSettings(db, w, principal, p));
}

/** Never assigned, open, a customer's and not filed away or merged: what a default may take. */
async function unrouted(db: Sql, w: string, id: string) {
  return (
    await db.query<Conversation>(
      `SELECT c.* FROM conversations c WHERE c.workspace_id=$1 AND c.id=$2 AND c.status='open' AND c.assigned='' AND c.team_id IS NULL
         AND c.merged_into_id IS NULL AND c.filed_away_at IS NULL AND COALESCE(c.visibility,'customer')='customer' AND c.outbound_message_id IS NULL
         AND NOT EXISTS(SELECT 1 FROM conversation_parts p WHERE p.workspace_id=c.workspace_id AND p.conversation_id=c.id AND p.kind='assignment_change')`,
      [w, id],
    )
  ).rows[0];
}

/**
 * Queues the default assignee's check for a conversation, in the caller's transaction: on its first
 * customer message, and when a workflow run on it ends. Nothing is queued without a default.
 */
export async function queueDefaultAssignment(
  db: Sql,
  w: string,
  conversationId: string,
  /** A customer message: only the conversation's first one queues it. */
  partId?: string,
) {
  const { defaultAssignee } = await assignmentSettings(db, w);
  if (!defaultAssignee || !(await unrouted(db, w, conversationId))) return null;
  if (partId) {
    const earlier = (
      await db.query(
        `SELECT 1 FROM conversation_parts p JOIN conversation_parts m ON m.workspace_id=p.workspace_id AND m.id=$3
         WHERE p.workspace_id=$1 AND p.conversation_id=$2 AND p.kind='customer_message' AND p.seq<m.seq LIMIT 1`,
        [w, conversationId, partId],
      )
    ).rows.length;
    if (earlier) return null;
  }
  return enqueueJob(db, w, "assignment.default", { conversationId }, {});
}

/**
 * Gives an unrouted conversation to the default assignee, as the given actor, and routes it. Returns
 * whether it did. The caller has decided nothing else takes it.
 */
export async function applyDefaultAssignee(
  db: Sql,
  w: string,
  c: Conversation,
  actor: { type: string; id: string; name?: string } = DEFAULT_ACTOR,
  /** False when the caller routes it itself afterwards (Zoe's handover). */
  route = true,
) {
  const { defaultAssignee: d } = await assignmentSettings(db, w);
  if (!d || c.assigned || c.team_id) return false;
  // A team or teammate that has gone since it was chosen is skipped.
  const table = d.type === "team" ? "teams" : "teammates";
  if (!(await db.query(`SELECT 1 FROM ${table} WHERE workspace_id=$1 AND id=$2`, [w, d.id])).rows.length) return false;
  const before = { assigned: c.assigned, status: c.status, team_id: c.team_id };
  const after = d.type === "team" ? { teammate: "", team: d.id } : { teammate: d.id, team: null };
  if (after.teammate)
    await append(db, w, c, actor, "system_event", "", { event: "human_joined", teammateId: after.teammate });
  await append(
    db,
    w,
    c,
    actor,
    "assignment_change",
    "",
    { before: { teammate: c.assigned, team: c.team_id }, after, reason: "default_assignee" },
    "internal",
  );
  await db.query("UPDATE conversations SET assigned=$3,team_id=$4 WHERE workspace_id=$1 AND id=$2", [
    w,
    c.id,
    after.teammate,
    after.team,
  ]);
  c.assigned = after.teammate;
  c.team_id = after.team;
  if (route) await afterChange(db, w, c.id, before);
  return true;
}

/** The `assignment.default` job: the default applies only if nothing else takes the conversation. */
export async function runDefaultAssignment(connect: Connect, job: Job) {
  const w = job.workspace_id;
  const id = String(job.payload.conversationId ?? "");
  return tenant(connect, w, async (db) => {
    const c = await unrouted(db, w, id);
    if (!c) return { done: true, result: { applied: false, reason: "routed" } };
    // A workflow goes first; the end of its run queues this again.
    const workflow = (
      await db.query(
        `SELECT 1 FROM workflow_runs WHERE workspace_id=$1 AND conversation_id=$2 AND status IN ('running','waiting')
         UNION ALL
         SELECT 1 FROM jobs WHERE workspace_id=$1 AND kind='workflow.start' AND state IN ('queued','running') AND payload->>'conversationId'=$2
         LIMIT 1`,
        [w, id],
      )
    ).rows.length;
    if (workflow) return { done: true, result: { applied: false, reason: "workflow" } };
    // Zoe is answering it: her handover applies the default when she has no team.
    const { zoeTakes } = await import("./ai-agent");
    if (await zoeTakes(db, w, c)) return { done: true, result: { applied: false, reason: "zoe" } };
    const applied = await applyDefaultAssignee(db, w, c);
    return { done: true, result: { applied } };
  });
}

/**
 * Self-assign by replying: called in a teammate's reply's transaction. A conversation nobody is
 * assigned (unassigned, or only with a team inbox) becomes theirs; the team inbox stays.
 */
export async function selfAssignOnReply(
  db: Sql,
  w: string,
  c: Conversation,
  who: { type: string; id: string; name?: string },
) {
  if (c.assigned || who.type !== "teammate") return false;
  if (!(await assignmentSettings(db, w)).assignOnReply) return false;
  await append(db, w, c, who, "system_event", "", { event: "human_joined", teammateId: who.id });
  await append(
    db,
    w,
    c,
    who,
    "assignment_change",
    "",
    { before: { teammate: "", team: c.team_id }, after: { teammate: who.id, team: c.team_id }, reason: "replied" },
    "internal",
  );
  await db.query("UPDATE conversations SET assigned=$3 WHERE workspace_id=$1 AND id=$2", [w, c.id, who.id]);
  c.assigned = who.id;
  return true;
}

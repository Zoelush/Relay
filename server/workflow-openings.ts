import { resolveContact } from "./people";
import { tenant, type Connect, type Sql } from "./db";
import { enqueueJob } from "./jobs";
import { admit, audienceWhere, outboundOn, settingsOf, type Admitted, type Deliver } from "./outbound";
import { featureOn } from "./plans";
import { evaluate, factsFor, log, workflowsEnabled } from "./workflow-engine";
import { type Conversation } from "./conversations";
import { blankDefinition, type OutboundDefinition } from "../lib/outbound";
import { PREDEFINED, type SegmentDefinition } from "../lib/segments";
import { TRIGGERS, customerFacing, type Definition, type Source, type Trigger, type TriggerOptions } from "../lib/workflow-definition";

/**
 * Outbound's links to workflows (phase 13, step O9b; docs/OUTBOUND_STEP16.md), behind
 * `outbound_workflows_v1` (with `workflows_v1`, `outbound_v1` and `segments_v1`):
 *
 * - **Starting a conversation.** A run always acts on a conversation. When a page visit or a segment
 *   finds someone with none open, a workflow set to may start one. That is an outbound message: it goes
 *   through `admit` (their subscription, quiet hours, the workspace's limits), as the workflow's own
 *   `outbound_messages` row, and it stays closed until they reply. Blocked, the workflow doesn't start,
 *   and its log says why. Each person gets it once, or again after some days.
 * - **Until they reply,** what the workflow says later on is outbound too (`mayStillSay`).
 * - **Segments.** Every five minutes, who is in each segment a live workflow watches is compared with
 *   who was. Only real changes count: not whoever was in it already, not an edit of its rules, not an import.
 */
export const LINKS_FLAG = "outbound_workflows_v1";
export async function linksOn(db: Sql, w: string) {
  return (await outboundOn(db, w)) && (await featureOn(db, w, LINKS_FLAG));
}
const DAY = 86_400_000;
/** What's said this soon after the message that started it (or the last one let through) goes with it, and nothing else starts one meanwhile. */
const TOGETHER_MS = 5 * 60_000;

/** Someone a trigger found, and where they are when that's known (a page visit). */
export type Person = { contactId: string; identityId?: string; brandId?: string };
export type Starting = { trigger: Trigger; options: { url?: string; segmentId?: string }; source: Source; key?: string; data?: Record<string, unknown>; workflowIds?: string[] };

/** Their latest conversation that isn't closed (for a page visit, with that brand). */
export async function openConversation(db: Sql, w: string, p: Person): Promise<string | null> {
  return (
    (
      await db.query<{ id: string }>(
        `SELECT c.id FROM conversations c WHERE c.workspace_id=$1 AND c.primary_identity_id IN (SELECT identity_id FROM identity_contact_mappings WHERE workspace_id=$1 AND contact_id=$2)
           AND ($3::text IS NULL OR c.brand_id=$3) AND c.status<>'closed' AND c.visibility='customer' AND c.merged_into_id IS NULL AND c.filed_away_at IS NULL
         ORDER BY c.updated_at DESC,c.id LIMIT 1`,
        [w, await resolveContact(db, w, p.contactId), p.brandId ?? null],
      )
    ).rows[0]?.id ?? null
  );
}

/** One at a time for each person, as `admit` does: two visits at once start one conversation. */
async function hold(db: Sql, w: string, contactId: string) {
  await db.query("SELECT 1 FROM contacts WHERE workspace_id=$1 AND id=$2 FOR KEY SHARE", [w, contactId]);
  await db.query("INSERT INTO outbound_contact_locks(workspace_id,contact_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [w, contactId]);
  await db.query("SELECT 1 FROM outbound_contact_locks WHERE workspace_id=$1 AND contact_id=$2 FOR UPDATE", [w, contactId]);
}
/** Whether they've had it (within `repeatDays`, when it may repeat): its run in any conversation of theirs, or one it started. */
async function had(db: Sql, w: string, workflowId: string, contactId: string, repeatDays: number | null, now: Date) {
  const since = repeatDays === null ? null : new Date(now.getTime() - repeatDays * DAY).toISOString();
  return (
    (
      await db.query(
        `SELECT 1 FROM workflow_runs r JOIN conversations c ON c.workspace_id=r.workspace_id AND c.id=r.conversation_id
         WHERE r.workspace_id=$1 AND r.workflow_id=$2 AND r.status<>'skipped' AND ($4::timestamptz IS NULL OR r.started_at>$4)
           AND c.primary_identity_id IN (SELECT identity_id FROM identity_contact_mappings WHERE workspace_id=$1 AND contact_id=$3)
         UNION ALL
         SELECT 1 FROM outbound_entries e JOIN outbound_messages m ON m.workspace_id=e.workspace_id AND m.id=e.message_id AND m.workflow_id=$2
         WHERE e.workspace_id=$1 AND e.status='sent' AND ($4::timestamptz IS NULL OR e.entered_at>$4) AND e.contact_id IN (
           WITH RECURSIVE family AS (SELECT $3::text AS id UNION SELECT k.id FROM contacts k JOIN family f ON k.merged_into_contact_id=f.id WHERE k.workspace_id=$1) SELECT id FROM family)
         LIMIT 1`,
        [w, workflowId, contactId, since],
      )
    ).rows.length > 0
  );
}
/** For a workflow that starts conversations, in one they have already: whether this person has had it. */
export async function hadAlready(db: Sql, w: string, workflowId: string, identityId: string, repeatDays: number | null) {
  const contactId = (await db.query<{ contact_id: string }>("SELECT contact_id FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2", [w, identityId])).rows[0]?.contact_id;
  if (!contactId) return false;
  await hold(db, w, contactId);
  return had(db, w, workflowId, contactId, repeatDays, new Date());
}

export type Candidate = { id: string; name: string; live_version: number; definition: Definition };
/** The live workflows for a trigger, in priority order (or the one asked for). */
export async function candidatesFor(db: Sql, w: string, trigger: Trigger, only: string | undefined, among?: string[]): Promise<Candidate[]> {
  return (
    await db.query<Candidate>(
      `SELECT w.id,w.name,w.live_version,v.definition FROM workflows w
       JOIN workflow_versions v ON v.workspace_id=w.workspace_id AND v.workflow_id=w.id AND v.version=w.live_version
       WHERE w.workspace_id=$1 AND w.trigger=$2 AND NOT w.archived AND (w.state='live' OR w.id=$3)
       ORDER BY w.priority,w.created_at,w.id`,
      [w, trigger, only ?? ""],
    )
  ).rows.filter((x) => (only ? x.id === only : true) && (!among || among.includes(x.id)));
}
export function optionsMatch(o: TriggerOptions, given: { tagId?: string; attributeId?: string; key?: string; url?: string; segmentId?: string }) {
  if (o.tagId && o.tagId !== given.tagId) return false;
  if (o.attributeId && o.attributeId !== given.attributeId) return false;
  if (o.key && o.key !== given.key) return false;
  if (o.url && !String(given.url ?? "").includes(o.url)) return false;
  return !o.segmentId || o.segmentId === given.segmentId;
}

/** The workflow's own message, at its live version: what `admit` judges and counts. Made when first needed. */
async function ownMessage(db: Sql, w: string, wf: Candidate, open: NonNullable<TriggerOptions["open"]>) {
  const blank = blankDefinition("chat", "");
  const def: OutboundDefinition = {
    ...blank,
    content: { ...blank.content, text: wf.name },
    subscriptionTypeId: open.subscriptionTypeId,
    audience: { segmentId: null, rules: { match: "all", rules: [] }, sendTime: [] },
    delivery: { mode: "workflow" },
    reentry: { mode: "every" },
    cap: null,
    quietHours: open.quietHours,
  };
  const by = (await db.query<{ published_by: string }>("SELECT published_by FROM workflow_versions WHERE workspace_id=$1 AND workflow_id=$2 AND version=$3", [w, wf.id, wf.live_version])).rows[0].published_by;
  // Written once for each version, so one person's never waits for another's.
  const same = (await db.query<{ id: string }>("SELECT id FROM outbound_messages WHERE workspace_id=$1 AND workflow_id=$2 AND live_version=$3 AND title=$4 AND state='live'", [w, wf.id, wf.live_version, wf.name])).rows[0];
  if (same) return { live: { id: same.id, title: wf.name, version: wf.live_version, def, effective_at: new Date() }, def };
  const id = (
    await db.query<{ id: string }>(
      `INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,live_version,workflow_id,created_by,updated_by) VALUES($1,$2,'chat',$3,'live',$4,$5,$6,$7,$7)
       ON CONFLICT (workspace_id,workflow_id) WHERE workflow_id IS NOT NULL DO UPDATE SET title=EXCLUDED.title,draft=EXCLUDED.draft,live_version=EXCLUDED.live_version,state='live',updated_by=EXCLUDED.updated_by RETURNING id`,
      [w, crypto.randomUUID(), wf.name, JSON.stringify(def), wf.live_version, wf.id, by],
    )
  ).rows[0].id;
  await db.query("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [w, id, wf.live_version, JSON.stringify(def), by]);
  return { live: { id, title: wf.name, version: wf.live_version, def, effective_at: new Date() }, def };
}
/**
 * `admit`, for a workflow. Refused once isn't refused for good (they may subscribe, or be under the limit
 * next time), so the entry that says why is looked at again; and one held back isn't kept waiting.
 */
async function ask(db: Sql, w: string, m: Awaited<ReturnType<typeof ownMessage>>, contactId: string, key: string, occurrence: string, deliver: Deliver, now: Date): Promise<Admitted> {
  const same = [w, m.live.id, key];
  await db.query("UPDATE outbound_entries SET status='pending' WHERE workspace_id=$1 AND message_id=$2 AND entry_key=$3 AND status='suppressed'", same);
  const r = await admit(db, w, m.live, m.def, m.live.version, contactId, key, deliver, now, occurrence);
  await db.query("UPDATE outbound_entries SET status='suppressed' WHERE workspace_id=$1 AND message_id=$2 AND entry_key=$3 AND status='pending'", same);
  return r;
}

/** What a new conversation is called: the first thing it says. */
function opening(def: Definition) {
  for (const p of def.paths) {
    const said = p.steps.find((s) => s.type === "message" || s.type === "collect")?.options.text ?? (p.next.type === "buttons" ? p.next.text : "");
    if (typeof said === "string" && said.trim()) return said.trim().slice(0, 70);
  }
  return "";
}

/**
 * Someone with no open conversation: the first workflow for the trigger, in priority order, that may start
 * one, is for them and isn't blocked starts it. The others don't run (as when customer-facing workflows compete).
 */
export async function startForPerson(db: Sql, w: string, person: Person, s: Starting, now = new Date()) {
  if (!(await workflowsEnabled(db, w)) || !(await linksOn(db, w))) return null;
  const wanted = (await candidatesFor(db, w, s.trigger, undefined, s.workflowIds)).filter((x) => x.definition.trigger.options.open && customerFacing(x.definition) && optionsMatch(x.definition.trigger.options, s.options));
  if (!wanted.length) return null;
  const contactId = await resolveContact(db, w, person.contactId);
  await hold(db, w, contactId);
  const who = (await db.query<{ blocked: boolean }>("SELECT blocked_at IS NOT NULL AS blocked FROM contacts WHERE workspace_id=$1 AND id=$2 AND merged_into_contact_id IS NULL", [w, contactId])).rows[0];
  if (!who || who.blocked) return null;
  // One at a time: whatever else sets a workflow off just after (another page, another segment) doesn't start a second.
  const last = (
    await db.query<{ trigger_key: string | null }>(
      `SELECT r.trigger_key FROM conversations c JOIN outbound_messages m ON m.workspace_id=c.workspace_id AND m.id=c.outbound_message_id AND m.workflow_id IS NOT NULL
       JOIN workflow_runs r ON r.workspace_id=c.workspace_id AND r.conversation_id=c.id AND r.workflow_id=m.workflow_id
       WHERE c.workspace_id=$1 AND c.primary_identity_id IN (SELECT identity_id FROM identity_contact_mappings WHERE workspace_id=$1 AND contact_id=$2) AND r.started_at>$3
       ORDER BY r.started_at DESC,r.id LIMIT 1`,
      [w, contactId, new Date(now.getTime() - TOGETHER_MS).toISOString()],
    )
  ).rows[0];
  // The very same visit or change: the first workflow had it.
  if (last && last.trigger_key === (s.key ?? null)) return null;
  // Where they'd see it: where they are, else where they last had the messenger.
  const place =
    person.identityId && person.brandId
      ? { identityId: person.identityId, brandId: person.brandId }
      : (
          await db.query<{ identityId: string; brandId: string }>(
            `SELECT s.identity_id AS "identityId",s.brand_id AS "brandId" FROM messenger_sessions s JOIN identity_contact_mappings m ON m.workspace_id=s.workspace_id AND m.identity_id=s.identity_id
             WHERE s.workspace_id=$1 AND m.contact_id=$2 ORDER BY s.expires_at DESC,s.id LIMIT 1`,
            [w, contactId],
          )
        ).rows[0];
  const at =
    place ??
    (
      await db.query<{ identityId: string; brandId: string }>(
        `SELECT m.identity_id AS "identityId",b.id AS "brandId" FROM identity_contact_mappings m JOIN brands b ON b.workspace_id=m.workspace_id WHERE m.workspace_id=$1 AND m.contact_id=$2 ORDER BY b.id='default' DESC,b.id,m.identity_id LIMIT 1`,
        [w, contactId],
      )
    ).rows[0];
  if (!at) return null;
  // Judged as the conversation it would be: new, closed until they reply, and empty.
  const none = { id: "", workspace_id: w, brand_id: at.brandId, primary_identity_id: at.identityId, status: "closed", priority: false, assigned: "", team_id: null, channel: "messenger", current_channel: "messenger", ai_state: null, attributes: {} } as unknown as Conversation;
  const facts = await factsFor(db, w, none, { source: s.source, partId: null, data: s.data });
  for (const wf of wanted) {
    const def = wf.definition;
    const open = def.trigger.options.open!;
    const for_ = await evaluate(db, w, def.when, facts);
    if (!for_.result || (await had(db, w, wf.id, contactId, open.repeatDays, now))) continue;
    // Not even its message is made while another has just started one.
    const m = last ? null : await ownMessage(db, w, wf, open);
    const before = m && (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM outbound_entries WHERE workspace_id=$1 AND message_id=$2 AND contact_id=$3 AND status='sent'", [w, m.live.id, contactId])).rows[0].n;
    const id = crypto.randomUUID();
    const r: Admitted | { status: "not"; reason: string } = last
      ? { status: "not", reason: "Another workflow had just started a conversation with them." }
      : m && place
      ? await ask(
          db,
          w,
          m,
          contactId,
          `c:${contactId}:n:${before}`,
          `${s.trigger}`,
          async (q) => {
            await q.query(
              `INSERT INTO conversations(workspace_id,id,brand_id,primary_identity_id,token_hash,name,email,title,channel,current_channel,status,outbound_message_id,created_at,updated_at)
               VALUES($1,$2,$3,$4,'','Customer','',$5,'messenger','messenger','closed',$6,now(),now())`,
              [w, id, place.brandId, place.identityId, opening(def) || wf.name.slice(0, 70), m.live.id],
            );
            return { channel: "in_app", conversationId: id, partId: null };
          },
          now,
        )
      : { status: "not", reason: "They haven't opened the messenger yet, so there's nowhere to show it." };
    const runId = crypto.randomUUID();
    const started = r.status === "sent";
    // Told once a day for each reason, however many pages they open.
    const key = started ? (s.key ?? null) : `not:${now.toISOString().slice(0, 10)}:${r.reason}`;
    const kept = await db.query(
      `INSERT INTO workflow_runs(workspace_id,id,workflow_id,workflow_version,conversation_id,contact_id,trigger,source,chain,status,wait,wait_until,path,reason,ended_at,duration_ms,trigger_key,trigger_data)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'{}',$9,$10,${started ? "now()" : "NULL"},$11,$12,${started ? "NULL,NULL" : "now(),0"},$13,$14) ON CONFLICT DO NOTHING RETURNING id`,
      [w, runId, wf.id, wf.live_version, started ? id : null, started ? null : contactId, s.trigger, s.source, started ? "waiting" : "skipped", started ? JSON.stringify({ kind: "duration" }) : null, def.paths[0].id, started ? "" : r.reason, key, JSON.stringify(started ? (s.data ?? {}) : {})],
    );
    if (!kept.rows.length) continue;
    await log(db, w, runId, { kind: "trigger", label: TRIGGERS[s.trigger].label, inputs: { source: s.source, ...s.options }, result: "fired" });
    if (for_.checks.length) await log(db, w, runId, { kind: "condition", label: "Who it runs for", inputs: for_.checks, result: "held" });
    if (!started) {
      await log(db, w, runId, { kind: "skip", label: "No conversation started", result: "skipped", detail: { reason: r.reason } });
      if (last) return null;
      continue;
    }
    await log(db, w, runId, { kind: "action", label: "Started a conversation", inputs: { subscriptionTypeId: open.subscriptionTypeId }, result: "ok" });
    // Its first steps, by the job that resumes runs (so one cut short is picked up again).
    await enqueueJob(db, w, "workflow.resume", { runId, due: true }, {});
    return { runId, conversationId: id };
  }
  return null;
}

/** The message of the workflow that started this conversation, while they haven't answered in it. */
export async function unanswered(db: Sql, w: string, c: Conversation) {
  const x = c as Conversation & { outbound_message_id?: string | null; last_contact_reply_at?: unknown };
  if (!x.outbound_message_id || x.last_contact_reply_at) return null;
  return (
    (
      await db.query<{ id: string; title: string; version: number; definition: OutboundDefinition }>(
        `SELECT m.id,m.title,v.version,v.definition FROM outbound_messages m JOIN outbound_versions v ON v.workspace_id=m.workspace_id AND v.message_id=m.id AND v.version=m.live_version
         WHERE m.workspace_id=$1 AND m.id=$2 AND m.workflow_id IS NOT NULL`,
        [w, x.outbound_message_id],
      )
    ).rows[0] ?? null
  );
}

/**
 * Whether a workflow may say more, in a conversation a workflow started that they haven't answered: that is
 * outbound too, so past its first messages it goes through `admit` again. Null: it may; else why not.
 */
export async function mayStillSay(db: Sql, w: string, c: Conversation, key: string, now = new Date()): Promise<string | null> {
  const m = await unanswered(db, w, c);
  if (!m) return null;
  const last = (await db.query<{ at: Date | null }>("SELECT max(entered_at) AS at FROM outbound_entries WHERE workspace_id=$1 AND conversation_id=$2 AND status='sent'", [w, c.id])).rows[0].at;
  if (last && now.getTime() - new Date(last).getTime() < TOGETHER_MS) return null;
  const mapped = (await db.query<{ contact_id: string }>("SELECT contact_id FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2", [w, c.primary_identity_id])).rows[0];
  if (!mapped) return "They're not in People any more.";
  const live = { id: m.id, title: m.title, version: m.version, def: m.definition, effective_at: now };
  const r = await ask(db, w, { live, def: m.definition }, await resolveContact(db, w, mapped.contact_id), key, "follow-up", async () => ({ channel: "in_app", conversationId: c.id, partId: null }), now);
  return r.status === "sent" || r.status === "already" ? null : r.reason;
}

/** O9b: a conversation a workflow started for them that they haven't opened, so the messenger opens on it, as on an outbound chat. */
export async function startedForThem(db: Sql, w: string, s: { identityId: string; brandId: string }) {
  return (
    await db.query<{ conversationId: string; entryId: string }>(
      `SELECT c.id AS "conversationId",e.id AS "entryId" FROM conversations c
       JOIN outbound_messages m ON m.workspace_id=c.workspace_id AND m.id=c.outbound_message_id AND m.workflow_id IS NOT NULL
       JOIN outbound_entries e ON e.workspace_id=c.workspace_id AND e.message_id=m.id AND e.conversation_id=c.id AND e.status='sent' AND e.seen_at IS NULL
       WHERE c.workspace_id=$1 AND c.primary_identity_id=$2 AND c.brand_id=$3 AND c.last_contact_reply_at IS NULL AND c.merged_into_id IS NULL
         AND EXISTS (SELECT 1 FROM conversation_parts p WHERE p.workspace_id=c.workspace_id AND p.conversation_id=c.id AND p.kind='workflow_message')
       ORDER BY e.entered_at DESC,e.id LIMIT 1`,
      [w, s.identityId, s.brandId],
    )
  ).rows;
}

/* ------------------------------------------------------------------------------------------ */
/* Segments                                                                                    */

export const WATCH_MS = 5 * 60_000;
type Watcher = { id: string; trigger: "segment_entered" | "segment_left"; watching: string | null; segment: string };

/** The segments live workflows watch, each looked at when it's due; a workflow's first look only takes note of who's in it. */
export async function watchSegments(connect: Connect, w: string, now = new Date()) {
  const due = await tenant(connect, w, async (db) => {
    if (!(await workflowsEnabled(db, w)) || !(await linksOn(db, w))) return null;
    const live = (
      await db.query<Watcher>(
        `SELECT w.id,w.trigger,w.watch_segment AS watching,v.definition->'trigger'->'options'->>'segmentId' AS segment FROM workflows w
         JOIN workflow_versions v ON v.workspace_id=w.workspace_id AND v.workflow_id=w.id AND v.version=w.live_version
         WHERE w.workspace_id=$1 AND w.state='live' AND NOT w.archived AND w.trigger IN ('segment_entered','segment_left') ORDER BY w.priority,w.created_at,w.id`,
        [w],
      )
    ).rows.filter((x) => x.segment);
    const used = [...new Set(live.map((x) => x.segment))];
    for (const t of ["segment_watch_members", "segment_watches"]) await db.query(`DELETE FROM ${t} WHERE workspace_id=$1 AND NOT (segment_id=ANY($2::text[]))`, [w, used]);
    const seen = new Map((await db.query<{ segment_id: string; checked_at: Date }>("SELECT segment_id,checked_at FROM segment_watches WHERE workspace_id=$1", [w])).rows.map((r) => [r.segment_id, new Date(r.checked_at).getTime()]));
    return used
      .filter((id) => live.some((x) => x.segment === id && x.watching !== id) || now.getTime() - (seen.get(id) ?? 0) >= WATCH_MS)
      .map((id) => ({ id, watchers: live.filter((x) => x.segment === id) }));
  });
  let changes = 0;
  for (const s of due ?? []) changes += await tenant(connect, w, (db) => look(db, w, s.id, s.watchers, now));
  return changes;
}

async function look(db: Sql, w: string, segmentId: string, watchers: Watcher[], now: Date) {
  const rules =
    PREDEFINED.find((x) => x.id === segmentId)?.definition ??
    (await db.query<{ definition: SegmentDefinition }>("SELECT definition FROM segments WHERE workspace_id=$1 AND id=$2 AND target='contacts' AND archived_at IS NULL", [w, segmentId])).rows[0]?.definition;
  // One that's gone has nobody to join or leave it.
  if (!rules) return 0;
  const at = now.toISOString();
  const fresh = (await db.query("INSERT INTO segment_watches(workspace_id,segment_id,definition,checked_at) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING segment_id", [w, segmentId, JSON.stringify(rules), at])).rows.length > 0;
  const was = (await db.query<{ checked_at: Date; same: boolean }>("SELECT checked_at,definition=$3::jsonb AS same FROM segment_watches WHERE workspace_id=$1 AND segment_id=$2 FOR UPDATE", [w, segmentId, JSON.stringify(rules)])).rows[0];
  const last = new Date(was.checked_at);
  // Its rules edited, or nobody looking for a day: who's in it now is taken as it is.
  const again = fresh || !was.same || now.getTime() - last.getTime() > DAY;
  const listening = (trigger: Watcher["trigger"]) => (again ? [] : watchers.filter((x) => x.trigger === trigger && x.watching === segmentId).map((x) => x.id));
  // Someone merged into another is that other person now.
  for (const m of (await db.query<{ id: string }>("SELECT m.contact_id AS id FROM segment_watch_members m JOIN contacts c ON c.workspace_id=m.workspace_id AND c.id=m.contact_id WHERE m.workspace_id=$1 AND m.segment_id=$2 AND c.merged_into_contact_id IS NOT NULL", [w, segmentId])).rows) {
    await db.query("INSERT INTO segment_watch_members(workspace_id,segment_id,contact_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING", [w, segmentId, await resolveContact(db, w, m.id)]);
    await db.query("DELETE FROM segment_watch_members WHERE workspace_id=$1 AND segment_id=$2 AND contact_id=$3", [w, segmentId, m.id]);
  }
  const params: unknown[] = [w];
  const matching = `SELECT c.id FROM contacts c WHERE ${await audienceWhere(db, w, { audience: { segmentId: null, rules } }, params, now.getTime())}`;
  params.push(segmentId);
  const seg = `$${params.length}`;
  const most = Math.min(500, (await settingsOf(db, w)).max_per_minute);
  const joined = `INSERT INTO segment_watch_members(workspace_id,segment_id,contact_id) SELECT $1,${seg},x.id FROM (${matching} AND NOT EXISTS (SELECT 1 FROM segment_watch_members y WHERE y.workspace_id=c.workspace_id AND y.segment_id=${seg} AND y.contact_id=c.id)`;
  const left = `SELECT m.contact_id FROM segment_watch_members m WHERE m.workspace_id=$1 AND m.segment_id=${seg} AND m.contact_id NOT IN (${matching})`;
  let changes = 0;
  let more = false;
  const start = async (trigger: Watcher["trigger"], contactId: string, workflowIds: string[]) => {
    await enqueueJob(db, w, "workflow.start", { conversationId: null, person: { contactId }, trigger, options: { segmentId }, partId: null, source: "system", causedBy: null, workflowIds, key: `segment:${segmentId}:${at}` }, {});
    changes++;
  };
  const entered = listening("segment_entered");
  if (entered.length) {
    const ids = (await db.query<{ contact_id: string }>(`${joined} ORDER BY c.id LIMIT ${most}) x RETURNING contact_id`, params)).rows.map((r) => r.contact_id);
    more ||= ids.length === most;
    // Whoever an import has just brought in didn't join: they were like that where they came from.
    const imported = new Set(
      (
        await db.query<{ id: string }>(
          `SELECT relay_id AS id FROM import_map WHERE workspace_id=$1 AND object_type='contact' AND relay_id=ANY($2::text[])
             AND (created_at>$3 OR EXISTS (SELECT 1 FROM import_runs r WHERE r.workspace_id=$1 AND r.status IN ('running','paused')))`,
          [w, ids, last.toISOString()],
        )
      ).rows.map((r) => r.id),
    );
    for (const id of ids) if (!imported.has(id)) await start("segment_entered", id, entered);
  } else await db.query(`${joined}) x`, params);
  const gone = listening("segment_left");
  if (gone.length) {
    const ids = (await db.query<{ contact_id: string }>(`${left} ORDER BY m.contact_id LIMIT ${most}`, params)).rows.map((r) => r.contact_id);
    more ||= ids.length === most;
    await db.query("DELETE FROM segment_watch_members WHERE workspace_id=$1 AND segment_id=$2 AND contact_id=ANY($3::text[])", [w, segmentId, ids]);
    for (const id of ids) await start("segment_left", id, gone);
  } else await db.query(`DELETE FROM segment_watch_members WHERE workspace_id=$1 AND segment_id=${seg} AND contact_id IN (${left})`, params);
  // More than one look's worth: the rest at the next minute, as of the same last look.
  if (more) return changes;
  await db.query("UPDATE segment_watches SET definition=$3,checked_at=$4 WHERE workspace_id=$1 AND segment_id=$2", [w, segmentId, JSON.stringify(rules), at]);
  await db.query("UPDATE workflows SET watch_segment=$3 WHERE workspace_id=$1 AND id=ANY($2::text[]) AND state='live'", [w, watchers.map((x) => x.id), segmentId]);
  return changes;
}

import { pausedFor } from "./limits";
import { outboundTagsOf } from "./content-tags";
import { assert, DomainError, once, tenant, type Connect, type Sql } from "./db";
import { enqueueJob, interactiveWaiting, type Job } from "./jobs";
import { authorize } from "./policy";
import { resolveContact } from "./people";
import { compileSegment, inSegment } from "./segments";
import { effectiveSubscriptions } from "./subscriptions";
import { PREDEFINED, type SegmentDefinition } from "../lib/segments";
import { abReadout, blankDefinition, bucket, entryDefinition, goalReadout, inQuietHours, isOpened, OUTBOUND_TYPES, outboundProblems, sampleSize, sendTimeMatches, sentBy, variantOf, type OutboundDefinition, type OutboundType, type PageContext } from "../lib/outbound";
import { featureOn } from "./plans";

/**
 * The outbound engine (phase 13, step O2; docs/OUTBOUND_STEP2.md), behind `outbound_v1` (and
 * `segments_v1`), with its first type, the in-app chat message.
 *
 * Every message type goes through `admit`, one transaction per contact:
 * 1. the contact's lock row is taken (`FOR UPDATE`), so caps hold when many messages match at once;
 * 2. an entry already decided by its re-entry key isn't decided again;
 * 3. the holdout (a stable bucket) is entered but never sent;
 * 4. the subscription type must be theirs (no bypass);
 * 5. quiet hours in their timezone, the workspace's cap and the message's cap are respected
 *    (the entry waits);
 * 6. then the type delivers it, and the ledger says so.
 *
 * In-app messages are delivered when the messenger asks what's due (`dueInApp`): a page view, with
 * its send-time rules. Audiences: a one-off's is fixed when it goes live (`outbound.launch`, in
 * batches), an ongoing one's is whoever matches when they visit, an event's is each event (after
 * its delay), a recurring one's is each occurrence (the sweep). A contact who entered stays on
 * that version.
 */
const DAY = 86_400_000;
export type Live = { id: string; title: string; version: number; def: OutboundDefinition; effective_at: Date };
type Settings = { cap_count: number; cap_days: number; quiet_start: string; quiet_end: string; timezone: string; max_per_minute: number };

export async function outboundOn(db: Sql, w: string) {
  // Phase 16 C8a: the rollout flag and the plan (`server/plans.ts`, the one gate).
  return (await featureOn(db, w, "segments_v1")) && (await featureOn(db, w, "outbound_v1"));
}
export async function settingsOf(db: Sql, w: string): Promise<Settings> {
  await db.query("INSERT INTO outbound_settings(workspace_id) VALUES($1) ON CONFLICT DO NOTHING", [w]);
  return (await db.query<Settings>("SELECT cap_count,cap_days,quiet_start,quiet_end,timezone,max_per_minute FROM outbound_settings WHERE workspace_id=$1", [w])).rows[0];
}

/** Live messages, each at the version in force `now` (an edit can be scheduled), within start and stop. */
export async function liveMessages(db: Sql, w: string, now: Date, id?: string): Promise<Live[]> {
  let rows = (
    await db.query<{ id: string; title: string; version: number; definition: OutboundDefinition; effective_at: Date; series_id: string | null }>(
      `SELECT m.id,m.title,m.series_id,v.version,v.definition,v.effective_at FROM outbound_messages m
       JOIN LATERAL (SELECT version,definition,effective_at FROM outbound_versions v WHERE v.workspace_id=m.workspace_id AND v.message_id=m.id AND v.effective_at<=$2 ORDER BY version DESC LIMIT 1) v ON true
       WHERE m.workspace_id=$1 AND m.state='live' AND m.workflow_id IS NULL AND ($3::text IS NULL OR m.id=$3)
         AND (m.series_id IS NULL OR EXISTS (SELECT 1 FROM outbound_series s WHERE s.workspace_id=m.workspace_id AND s.id=m.series_id AND s.state='live')) ORDER BY m.created_at,m.id`,
      [w, now.toISOString(), id ?? null],
    )
  ).rows;
  // O9a: a series' messages are live while it is, and series are on.
  if (rows.some((r) => r.series_id) && !(await featureOn(db, w, SERIES_FLAG))) rows = rows.filter((r) => !r.series_id);
  return rows
    .map((r) => ({ id: r.id, title: r.title, version: r.version, def: r.definition, effective_at: r.effective_at }))
    .filter((m) => (!m.def.startAt || Date.parse(m.def.startAt) <= now.getTime()) && (!m.def.stopAt || Date.parse(m.def.stopAt) > now.getTime()));
}
/** A version's definition; with an entry's `variant` (O5), its content is that version's (B's for `b`). */
export async function versionOf(db: Sql, w: string, messageId: string, version: number, variant?: string | null) {
  const def = (await db.query<{ definition: OutboundDefinition }>("SELECT definition FROM outbound_versions WHERE workspace_id=$1 AND message_id=$2 AND version=$3", [w, messageId, version])).rows[0]?.definition;
  return entryDefinition(def, variant);
}
/** O9a: what flags series (`server/outbound-series.ts`). */
export const SERIES_FLAG = "outbound_series_v1";
/** O5: what flags A/B tests. */
export const AB_FLAG = "outbound_ab_v1";

/** The audience's two halves: its segment (predefined or saved) and its own rules. */
type Audience = { audience: Pick<OutboundDefinition["audience"], "segmentId" | "rules" | "listId"> };
async function audienceOf(db: Sql, w: string, def: Audience): Promise<SegmentDefinition[]> {
  const out: SegmentDefinition[] = [def.audience.rules];
  const id = def.audience.segmentId;
  if (id) {
    const pre = PREDEFINED.find((s) => s.id === id)?.definition;
    // P2a: only a segment of people can be an audience; a company segment reaches nobody.
    const saved = pre ? null : (await db.query<{ definition: SegmentDefinition }>("SELECT definition FROM segments WHERE workspace_id=$1 AND id=$2 AND target='contacts'", [w, id])).rows[0]?.definition;
    // An archived segment's message reaches nobody, rather than everybody.
    out.push(pre ?? saved ?? { match: "all", rules: [{ field: "role", op: "is", value: "nobody" }] });
  }
  return out;
}
const LIST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export async function inAudience(db: Sql, w: string, def: Audience, contactId: string, now: number) {
  // O4b: an uploaded list first; a list that's gone reaches nobody. Merges don't move rows, so the
  // person is in it when anyone merged into them (at any depth) is.
  const list = def.audience.listId;
  if (
    list &&
    (!LIST_ID.test(list) ||
      !(
        await db.query(
          `WITH RECURSIVE family AS (SELECT $3::text AS id UNION SELECT k.id FROM contacts k JOIN family f ON k.merged_into_contact_id=f.id WHERE k.workspace_id=$1)
           SELECT 1 FROM outbound_list_members WHERE workspace_id=$1 AND list_id=$2 AND contact_id IN (SELECT id FROM family) LIMIT 1`,
          [w, list, contactId],
        )
      ).rows.length)
  )
    return false;
  // P2a: one indexed query per part (`inSegment`), the same meaning as `matches`.
  for (const part of await audienceOf(db, w, def)) if (!(await inSegment(db, w, part, contactId, now))) return false;
  return true;
}
/**
 * O4b: the list's half of `audienceWhere` (the same meaning as `inAudience`'s): its members and
 * whoever they've been merged into, worked out once (`c` is only ever a surviving contact).
 */
function listWhere(def: Audience, params: unknown[]) {
  const list = def.audience.listId;
  if (!list) return "";
  if (!LIST_ID.test(list)) return " AND false";
  params.push(list);
  const n = params.length;
  return ` AND c.id IN (WITH RECURSIVE up(id) AS (SELECT contact_id FROM outbound_list_members WHERE workspace_id=$1 AND list_id=$${n}
    UNION SELECT k.merged_into_contact_id FROM contacts k JOIN up ON k.id=up.id WHERE k.workspace_id=$1 AND k.merged_into_contact_id IS NOT NULL) SELECT id FROM up)`;
}
/** The contacts an audience reaches now, as SQL (for the live size, and a fixed audience's snapshot). */
export async function audienceWhere(db: Sql, w: string, def: Audience, params: unknown[], now: number) {
  const parts = await audienceOf(db, w, def);
  return `c.workspace_id=$1 AND c.merged_into_contact_id IS NULL AND ${parts.map((p) => compileSegment(p, params, now)).join(" AND ")}${listWhere(def, params)}`;
}

/** Each entry's key: once ever, once a period, or every occurrence. */
export function entryKey(def: OutboundDefinition, contactId: string, occurrence: string, now: number) {
  if (def.reentry.mode === "once") return `c:${contactId}`;
  if (def.reentry.mode === "period") return `c:${contactId}:p:${Math.floor(now / ((def.reentry.days ?? 1) * DAY))}`;
  return `c:${contactId}:o:${occurrence || crypto.randomUUID()}`;
}

export type Admitted = { status: "sent" | "held_out" | "suppressed" | "later" | "already"; reason: string; entryId?: string; conversationId?: string; variant?: string };
/** O5: `def` is the definition the entry gets (its variant's content). */
export type Deliver = (db: Sql, entryId: string, def: OutboundDefinition) => Promise<{ channel: string; conversationId: string | null; partId: string | null } | { refused: string }>;

/**
 * The one decision, per contact and entry (see above). `deliver` is the type's. O8a: one they `asked`
 * for (a tour they started) isn't sent to them: it's theirs whatever the control group, their
 * subscriptions and the limits say, and counts against none.
 */
export async function admit(db: Sql, w: string, m: Live, def: OutboundDefinition, version: number, contactId: string, key: string, deliver: Deliver, now = new Date(), occurrence = "", asked = false): Promise<Admitted> {
  await db.query("INSERT INTO outbound_contact_locks(workspace_id,contact_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [w, contactId]);
  await db.query("SELECT 1 FROM outbound_contact_locks WHERE workspace_id=$1 AND contact_id=$2 FOR UPDATE", [w, contactId]);
  const existing = (await db.query<{ id: string; status: string; variant: string }>("SELECT id,status,variant FROM outbound_entries WHERE workspace_id=$1 AND message_id=$2 AND entry_key=$3", [w, m.id, key])).rows[0];
  if (existing && existing.status !== "pending") return { status: "already", reason: "", entryId: existing.id };
  const entryId = existing?.id ?? crypto.randomUUID();
  // O5: A or B (decided once, when they enter); the control group is decided below.
  const variant = existing?.variant ?? (await variantOf(def, contactId, m.id));
  const write = async (status: string, reason: string, extra: { channel?: string; conversationId?: string; partId?: string; variant?: string } = {}) => {
    if (existing)
      await db.query(
        "UPDATE outbound_entries SET status=$3,reason=$4,channel=$5,conversation_id=$6,part_id=$7,entered_at=CASE WHEN $3 IN ('sent','held_out') THEN $8::timestamptz ELSE entered_at END WHERE workspace_id=$1 AND id=$2",
        [w, entryId, status, reason, extra.channel ?? null, extra.conversationId ?? null, extra.partId ?? null, now.toISOString()],
      );
    else
      await db.query(
        `INSERT INTO outbound_entries(workspace_id,id,message_id,version,contact_id,entry_key,variant,status,reason,occurrence,channel,conversation_id,part_id,entered_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,CASE WHEN $8 IN ('sent','held_out') THEN $14::timestamptz END)`,
        [w, entryId, m.id, version, contactId, key, extra.variant ?? variant, status, reason, occurrence, extra.channel ?? null, extra.conversationId ?? null, extra.partId ?? null, now.toISOString()],
      );
  };
  // The control group: entered (its goal is counted), never sent.
  if (!asked && def.holdoutPercent > 0 && (await bucket(contactId, m.id)) < def.holdoutPercent) {
    await write("held_out", "In the control group.", { variant: "control" });
    return { status: "held_out", reason: "In the control group.", entryId };
  }
  const type = (await db.query<{ name: string }>("SELECT name FROM subscription_types WHERE workspace_id=$1 AND id=$2", [w, def.subscriptionTypeId])).rows[0];
  if (!asked && (!type || (await effectiveSubscriptions(db, w, contactId, [def.subscriptionTypeId]))[def.subscriptionTypeId] !== "opted_in")) {
    const reason = `Not subscribed to ${type?.name ?? "its subscription"}.`;
    await write("suppressed", reason);
    return { status: "suppressed", reason, entryId, variant };
  }
  const s = await settingsOf(db, w);
  const later = async (reason: string): Promise<Admitted> => {
    if (existing) await db.query("UPDATE outbound_entries SET reason=$3 WHERE workspace_id=$1 AND id=$2", [w, entryId, reason]);
    return { status: "later", reason };
  };
  // O7: a tooltip or a checklist is there for them to open, not sent: no limit, quiet hours or cap holds it.
  const sentToThem = !asked && !isOpened(def.type);
  // Phase 16 C9b: over this period's limit for its type (or the spend cap), it waits.
  // O4a: an email is metered as an email (its delivery is one).
  // O4c: a text as SMS segments, a WhatsApp broadcast as a WhatsApp message.
  const limited = sentToThem && await pausedFor(db, w, def.type === "banner" ? "outbound_banners" : sentBy(def) === "email" ? "emails" : def.type === "sms" ? "sms_segments" : def.type === "whatsapp" ? "whatsapp" : "outbound_chats", now);
  if (limited) return later(limited);
  if (sentToThem && def.quietHours) {
    const tz = (await db.query<{ origin_timezone: string | null }>("SELECT origin_timezone FROM contacts WHERE workspace_id=$1 AND id=$2", [w, contactId])).rows[0]?.origin_timezone || s.timezone;
    if (inQuietHours(now, tz, s.quiet_start, s.quiet_end)) return later("Quiet hours where they are.");
  }
  const sentSince = async (days: number, messageId: string | null) =>
    (
      await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM outbound_entries e JOIN outbound_messages m ON m.workspace_id=e.workspace_id AND m.id=e.message_id AND m.type NOT IN ('tooltip','checklist')
         WHERE e.workspace_id=$1 AND e.contact_id=$2 AND e.status='sent' AND NOT e.asked AND e.entered_at>$3 AND ($4::text IS NULL OR e.message_id=$4)`,
        [w, contactId, new Date(now.getTime() - days * DAY).toISOString(), messageId],
      )
    ).rows[0].n;
  if (sentToThem && (await sentSince(s.cap_days, null)) >= s.cap_count) return later(`Over the workspace's cap (${s.cap_count} in ${s.cap_days} days).`);
  if (sentToThem && def.cap && (await sentSince(def.cap.days, m.id)) >= def.cap.count) return later(`Over this message's cap (${def.cap.count} in ${def.cap.days} days).`);
  // The entry exists before delivery, so what's delivered can point back to it.
  if (!existing) await write("pending", "");
  const d = await deliver(db, entryId, entryDefinition(def, variant));
  if ("refused" in d) {
    await db.query("UPDATE outbound_entries SET status='suppressed',reason=$3 WHERE workspace_id=$1 AND id=$2", [w, entryId, d.refused]);
    return { status: "suppressed", reason: d.refused, entryId, variant };
  }
  await db.query("UPDATE outbound_entries SET status='sent',reason='',channel=$3,conversation_id=$4,part_id=$5,entered_at=$6,asked=$7 WHERE workspace_id=$1 AND id=$2", [
    w,
    entryId,
    d.channel,
    d.conversationId,
    d.partId,
    now.toISOString(),
    asked,
  ]);
  return { status: "sent", reason: "", entryId, conversationId: d.conversationId ?? undefined, variant };
}

/** The in-app chat: a conversation from its sender, closed until they reply (then it's the team's). */
function chatDelivery(w: string, m: Live, version: number, identityId: string, brandId: string): Deliver {
  return async (db, entryId, def) => {
    const sender = (await db.query<{ id: string; name: string }>("SELECT id,name FROM teammates WHERE workspace_id=$1 AND id=$2", [w, def.content.senderId])).rows[0];
    if (!sender) return { refused: "Its sender isn't a teammate any more." };
    const { append } = await import("./conversations");
    const { customerReply } = await import("./unread");
    const id = crypto.randomUUID();
    const c = (
      await db.query(
        `INSERT INTO conversations(workspace_id,id,brand_id,primary_identity_id,token_hash,name,email,title,channel,current_channel,status,outbound_message_id,created_at,updated_at)
         VALUES($1,$2,$3,$4,'','Customer','',$5,'messenger','messenger','closed',$6,now(),now()) RETURNING *`,
        [w, id, brandId, identityId, (m.title || def.content.text).slice(0, 70), m.id],
      )
    ).rows[0];
    const part = await append(db, w, c as never, { type: "teammate", id: sender.id, name: sender.name }, "teammate_reply", def.content.text, { outbound: { messageId: m.id, version, entryId } });
    await customerReply(db, w, c as never, part.seq);
    return { channel: "in_app", conversationId: id, partId: part.id };
  };
}

export type Try = { m: Live; def: OutboundDefinition; version: number; key: string; occurrence: string };
/** Who's asking, on what page, and the live messages of a type they could get, in order. */
export async function prepare(db: Sql, w: string, identityId: string, type: OutboundDefinition["type"], ctx: Omit<PageContext, "openConversation">, now: Date) {
  if (!(await outboundOn(db, w))) return null;
  const mapping = (await db.query<{ contact_id: string }>("SELECT contact_id FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2", [w, identityId])).rows[0];
  if (!mapping) return null;
  const contactId = await resolveContact(db, w, mapping.contact_id);
  const live = (await liveMessages(db, w, now)).filter((m) => m.def.type === type);
  if (!live.length) return null;
  const open =
    (
      await db.query(
        `SELECT 1 FROM conversations c JOIN identity_contact_mappings x ON x.workspace_id=c.workspace_id AND x.identity_id=c.primary_identity_id
         WHERE c.workspace_id=$1 AND x.contact_id=$2 AND c.status='open' AND c.merged_into_id IS NULL LIMIT 1`,
        [w, contactId],
      )
    ).rows.length > 0;
  return { contactId, live, page: { ...ctx, openConversation: open } as PageContext };
}
/** Entries waiting for them (on the version they entered) first, then ongoing messages they match now. */
export async function tries(db: Sql, w: string, contactId: string, live: Live[], now: Date) {
  const pending = (
    await db.query<{ message_id: string; version: number; entry_key: string; occurrence: string }>(
      "SELECT message_id,version,entry_key,occurrence FROM outbound_entries WHERE workspace_id=$1 AND contact_id=$2 AND status='pending' AND due_at<=$3 AND message_id=ANY($4::text[]) ORDER BY due_at,id",
      [w, contactId, now.toISOString(), live.map((m) => m.id)],
    )
  ).rows;
  const out: Try[] = [];
  for (const e of pending) {
    const m = live.find((x) => x.id === e.message_id)!;
    const def = e.version === m.version ? m.def : await versionOf(db, w, m.id, e.version);
    if (def) out.push({ m, def, version: e.version, key: e.entry_key, occurrence: e.occurrence });
  }
  for (const m of live.filter((x) => x.def.delivery.mode === "ongoing"))
    if (await inAudience(db, w, m.def, contactId, now.getTime())) out.push({ m, def: m.def, version: m.version, key: entryKey(m.def, contactId, "", now.getTime()), occurrence: "" });
  return out;
}

/**
 * What the messenger shows now: at most one chat a page view. Entries waiting for this contact
 * (a fixed audience, an event, an occurrence) come first, on the version they entered; then
 * ongoing messages they match now. Send-time rules are checked against the page.
 */
export async function dueInApp(db: Sql, w: string, session: { identityId: string; brandId: string }, ctx: Omit<PageContext, "openConversation">, now = new Date()) {
  // O9b: a conversation a workflow started for them, not opened yet.
  if (await outboundOn(db, w)) {
    const started = await (await import("./workflow-openings")).startedForThem(db, w, session);
    if (started.length) return started;
  }
  const p = await prepare(db, w, session.identityId, "chat", ctx, now);
  if (!p) return [];
  for (const t of await tries(db, w, p.contactId, p.live, now)) {
    if (!sendTimeMatches(t.def.audience.sendTime, p.page)) continue;
    const r = await admit(db, w, t.m, t.def, t.version, p.contactId, t.key, chatDelivery(w, t.m, t.version, session.identityId, session.brandId), now, t.occurrence);
    if (r.status === "sent") return [{ conversationId: r.conversationId!, entryId: r.entryId! }];
  }
  return [];
}

/** O9a: a banner or a survey still up is taken down for someone who has left its series early (`e` is the entry). */
export const STILL_IN = "NOT EXISTS (SELECT 1 FROM outbound_series_members sm WHERE sm.workspace_id=e.workspace_id AND sm.id=e.series_member_id AND sm.status='left')";
export type ShownBanner = { entryId: string; text: string; position: "top" | "bottom"; dismissible: boolean; action: { label: string; url: string } | null };
const shown = (entryId: string, def: OutboundDefinition): ShownBanner => ({
  entryId,
  text: def.content.text,
  position: def.content.position ?? "top",
  dismissible: def.content.dismissible !== false,
  action: def.content.action ?? null,
});
/**
 * O3: the banner for this page, at most one. A banner already shown to them stays on every page
 * its send-time rules allow until they close it (or it stops being live): shown once, counted
 * once. Otherwise a new one goes through `admit` (caps, quiet hours, subscription and all).
 */
export async function dueBanner(db: Sql, w: string, session: { identityId: string }, ctx: Omit<PageContext, "openConversation">, now = new Date()): Promise<ShownBanner[]> {
  const p = await prepare(db, w, session.identityId, "banner", ctx, now);
  if (!p) return [];
  const showing = (
    await db.query<{ id: string; message_id: string; version: number; variant: string }>(
      `SELECT e.id,e.message_id,e.version,e.variant FROM outbound_entries e WHERE e.workspace_id=$1 AND e.contact_id=$2 AND e.status='sent' AND e.dismissed_at IS NULL AND e.message_id=ANY($3::text[]) AND ${STILL_IN} ORDER BY e.entered_at DESC,e.id`,
      [w, p.contactId, p.live.map((m) => m.id)],
    )
  ).rows;
  for (const e of showing) {
    const m = p.live.find((x) => x.id === e.message_id)!;
    const def = e.version === m.version ? entryDefinition(m.def, e.variant) : await versionOf(db, w, m.id, e.version, e.variant);
    if (def && sendTimeMatches(def.audience.sendTime, p.page)) return [shown(e.id, def)];
  }
  for (const t of await tries(db, w, p.contactId, p.live, now)) {
    if (!sendTimeMatches(t.def.audience.sendTime, p.page)) continue;
    const r = await admit(db, w, t.m, t.def, t.version, p.contactId, t.key, async () => ({ channel: "in_app", conversationId: null, partId: null }), now, t.occurrence);
    if (r.status === "sent") {
      await db.query("UPDATE outbound_entries SET seen_at=$3 WHERE workspace_id=$1 AND id=$2", [w, r.entryId, now.toISOString()]);
      return [shown(r.entryId!, entryDefinition(t.def, r.variant))];
    }
  }
  return [];
}

/**
 * O3: what the person did with an in-app message (`/v1/messenger/outbound`): clicked its action,
 * or closed it. Only their own entries; each is recorded once.
 */
export async function outboundAction(db: Sql, w: string, identityId: string, entryId: string, action: string) {
  assert(action === "clicked" || action === "dismissed", "INVALID_OUTBOUND", "Say clicked or dismissed.", 400);
  const mapping = (await db.query<{ contact_id: string }>("SELECT contact_id FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2", [w, identityId])).rows[0];
  // O7a: what they were shown as a visitor is still theirs once they've signed in.
  const family = mapping ? (await (await import("./outbound-news")).withFamily(db, w, await resolveContact(db, w, mapping.contact_id))).family : [];
  const e = (await db.query<{ id: string; message_id: string; version: number; variant: string }>("SELECT id,message_id,version,variant FROM outbound_entries WHERE workspace_id=$1 AND id=$2 AND contact_id=ANY($3::text[]) AND status='sent'", [w, entryId, family])).rows[0];
  assert(e, "OUTBOUND_NOT_FOUND", "That message isn't yours.", 404);
  if (action === "dismissed") {
    const def = await versionOf(db, w, e.message_id, e.version, e.variant);
    assert(def?.content.dismissible !== false, "OUTBOUND_NOT_DISMISSIBLE", "That banner can't be closed.", 409);
  }
  const column = action === "clicked" ? "clicked_at" : "dismissed_at";
  await db.query(`UPDATE outbound_entries SET ${column}=COALESCE(${column},now()) WHERE workspace_id=$1 AND id=$2`, [w, e.id]);
  return { ok: true };
}

/** Each entry starts pending, or in the control group (entered now, never sent). `memberId`: O9a, the time through a series it's part of. */
export async function enter(db: Sql, w: string, m: { id: string }, def: OutboundDefinition, version: number, contactId: string, occurrence: string, dueAt: Date, now: Date, memberId: string | null = null) {
  const control = def.holdoutPercent > 0 && (await bucket(contactId, m.id)) < def.holdoutPercent;
  const variant = control ? "control" : await variantOf(def, contactId, m.id);
  const id = crypto.randomUUID();
  await db.query(
    `INSERT INTO outbound_entries(workspace_id,id,message_id,version,contact_id,entry_key,variant,status,reason,occurrence,due_at,entered_at,series_member_id)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (workspace_id,message_id,entry_key) DO NOTHING`,
    [
      w,
      id,
      m.id,
      version,
      contactId,
      entryKey(def, contactId, occurrence, now.getTime()),
      variant,
      control ? "held_out" : "pending",
      control ? "In the control group." : "",
      occurrence,
      dueAt.toISOString(),
      control ? now.toISOString() : null,
      memberId,
    ],
  );
  return id;
}

/** The most people a launch enters a minute in a workspace, until plans set their own (phase 17 S2, decision 12). */
export const OUTBOUND_CEILING = 6000;
/**
 * Phase 17 S2 (decision 9): how long a launch waits before its next step. Its steps keep it within
 * the workspace's ceiling a minute, and it waits twice as long while interactive work is waiting in
 * the workspace, back to its pace once that clears.
 */
export function launchPace(step: number, perMinute: number, busy: boolean) {
  return Math.ceil(((step * 60_000) / Math.max(1, Math.min(perMinute, OUTBOUND_CEILING))) * (busy ? 2 : 1));
}

/**
 * `outbound.launch`: a fixed audience (a one-off, or one occurrence) entered, up to 500 at a time
 * (fewer when the ceiling is lower), paced by `launchPace` (phase 17 S2).
 */
export async function launchJob(connect: Connect, job: Job) {
  const w = job.workspace_id;
  const { messageId, version, occurrence } = job.payload as { messageId: string; version: number; occurrence: string };
  const after = String((job.result as { after?: string } | null)?.after ?? "");
  return tenant(connect, w, async (db) => {
    const def = await versionOf(db, w, messageId, version);
    if (!def || !(await outboundOn(db, w))) return { done: true, result: { entered: 0 } };
    const now = new Date();
    const params: unknown[] = [w];
    const where = await audienceWhere(db, w, def, params, now.getTime());
    params.push(after);
    const perMinute = (await settingsOf(db, w)).max_per_minute;
    const step = Math.min(500, perMinute);
    const ids = (await db.query<{ id: string }>(`SELECT c.id FROM contacts c WHERE ${where} AND c.id>$${params.length} ORDER BY c.id LIMIT ${step}`, params)).rows.map((r) => r.id);
    for (const id of ids) await enter(db, w, { id: messageId }, def, version, id, occurrence, now, now);
    const entered = Number((job.result as { entered?: number } | null)?.entered ?? 0) + ids.length;
    const done = ids.length < step;
    return { done, result: { after: ids.at(-1) ?? after, entered }, ...(done ? {} : { waitMs: launchPace(ids.length, perMinute, await interactiveWaiting(db, w)) }) };
  });
}

/** Phase 13 O2: an event enters its contact into the live messages it sends (after their delay). */
export async function outboundOnEvent(db: Sql, w: string, contactId: string, name: string, eventId: string, occurredAt: Date) {
  if (!(await outboundOn(db, w))) return;
  const now = new Date();
  for (const m of await liveMessages(db, w, now)) {
    // O7b: a checklist's task done, for someone who has it.
    if (m.def.type === "checklist" && m.def.content.tasks?.some((t) => t.event === name)) await (await import("./outbound-checklists")).checklistEvent(db, w, m, contactId, now);
    if (m.def.delivery.mode === "event" && m.def.delivery.event?.name === name && (await inAudience(db, w, m.def, contactId, now.getTime())))
      await enter(db, w, m, m.def, m.version, contactId, `event:${eventId}`, new Date(occurredAt.getTime() + m.def.delivery.event.delayMinutes * 60_000), now);
  }
  // O9a: the series it starts, ends or moves someone on in.
  await (await import("./outbound-series")).seriesOnEvent(db, w, contactId, name, occurredAt, now);
}

/** The local offset (minutes east of UTC) of `timezone` at `at`. */
function offsetMinutes(at: Date, timezone: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000;
}
/** The latest daily or weekly slot at or before `now`, in `timezone`. */
export function lastSlot(every: NonNullable<OutboundDefinition["delivery"]["every"]>, timezone: string, now: Date) {
  const [hh, mm] = every.at.split(":").map(Number);
  for (let back = 0; back <= 8; back++) {
    const day = new Date(now.getTime() - back * DAY);
    const local = new Date(day.getTime() + offsetMinutes(day, timezone) * 60_000);
    const guess = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), hh, mm);
    const slot = new Date(guess - offsetMinutes(new Date(guess), timezone) * 60_000);
    if (slot > now) continue;
    if (every.unit === "week" && local.getUTCDay() !== every.weekday) continue;
    return slot;
  }
  return null;
}

/**
 * The sweep: a one-off's audience is entered once it starts; each recurring occurrence once its
 * slot comes (never one from before its version went live).
 */
export async function outboundSweep(connect: Connect, w: string, now = new Date()) {
  return tenant(connect, w, async (db) => {
    if (!(await outboundOn(db, w))) return 0;
    const tz = (await settingsOf(db, w)).timezone;
    let launched = 0;
    for (const m of await liveMessages(db, w, now)) {
      let occurrence: string | null = null;
      if (m.def.delivery.mode === "once") occurrence = "launch";
      if (m.def.delivery.mode === "recurring") {
        const slot = lastSlot(m.def.delivery.every!, tz, now);
        if (slot && slot >= m.effective_at) occurrence = "at:" + slot.toISOString();
      }
      if (!occurrence) continue;
      const fresh = await db.query("INSERT INTO outbound_occurrences(workspace_id,message_id,occurrence,version) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING occurrence", [w, m.id, occurrence, m.version]);
      if (!fresh.rows.length) continue;
      await enqueueJob(db, w, "outbound.launch", { messageId: m.id, version: m.version, occurrence }, {});
      launched++;
    }
    return launched;
  }).then(async (launched) => {
    // O9a: people move on through their series first, so an email they've come to goes out now.
    await (await import("./outbound-series")).seriesSweep(connect, w, now);
    // O4a: emails aren't asked for by the messenger: their due entries are admitted here.
    const { emailSweep } = await import("./email-campaign");
    await emailSweep(connect, w, now);
    return launched;
  });
}

/** What the messenger tells: a chat seen (its conversation read), or replied to. */
export async function outboundSeen(db: Sql, w: string, conversationId: string) {
  await db.query("UPDATE outbound_entries SET seen_at=now() WHERE workspace_id=$1 AND conversation_id=$2 AND seen_at IS NULL", [w, conversationId]);
}
export async function outboundReplied(db: Sql, w: string, conversationId: string) {
  await db.query("UPDATE outbound_entries SET replied_at=now(),seen_at=COALESCE(seen_at,now()) WHERE workspace_id=$1 AND conversation_id=$2 AND replied_at IS NULL", [w, conversationId]);
}

/* ------------------------------------------------------------------------------------------ */
/* Managing messages (the Outbound area arrives in O3; O2 is the API)                          */

export async function managed(db: Sql, w: string, principal: string) {
  const t = await authorize(db, w, principal, "workspace.manage");
  assert(await outboundOn(db, w), "OUTBOUND_DISABLED", "Outbound is not enabled for this workspace.", 404);
  return t;
}
/** What's wrong with a definition here (on top of its own checks): its type, sender and segment. */
export async function problemsHere(db: Sql, w: string, def: OutboundDefinition, messageId?: string) {
  const out = await oneVersionProblems(db, w, def, messageId);
  // O5: a test only once A/B tests are on; version B gets the same checks here as A, said as B's.
  if (def?.test && !(await featureOn(db, w, AB_FLAG))) out.unshift("A/B tests are not enabled for this workspace.");
  if (!out.length && def.test?.content)
    out.push(...(await oneVersionProblems(db, w, { ...def, content: def.test.content, test: null }, messageId)).map((x) => `Version B: ${x}`));
  return out;
}
async function oneVersionProblems(db: Sql, w: string, def: OutboundDefinition, messageId?: string) {
  const out = outboundProblems(def);
  // O4a: what the brand lacks is said from the start, whatever the email still needs.
  if (out.length && def?.type && sentBy(def) === "email") return [...out, ...(await (await import("./email-campaign")).brandProblems(db, w, def.content.brandId ?? ""))];
  if (out.length) return out;
  const type = (await db.query<{ channel: string; archived_at: string | null }>("SELECT channel,archived_at FROM subscription_types WHERE workspace_id=$1 AND id=$2", [w, def.subscriptionTypeId])).rows[0];
  if (!type || type.archived_at) out.push("Its subscription type isn't available.");
  else if (def.type === "email" && type.channel !== "email") out.push("An email needs an email subscription type.");
  else if (def.type === "sms" && type.channel !== "sms") out.push("A text needs an SMS subscription type.");
  else if (def.type === "whatsapp" && type.channel !== "whatsapp") out.push("A WhatsApp message needs a WhatsApp subscription type.");
  else if (def.type === "survey" && sentBy(def) === "email" && type.channel !== "email") out.push("A survey by email needs an email subscription type.");
  else if (!sentBy(def) && type.channel !== "in_app") out.push("An in-app message needs an in-app subscription type.");
  if ((def.type === "chat" || def.type === "post" || def.type === "news" || def.type === "survey") && !(await db.query("SELECT 1 FROM teammates WHERE workspace_id=$1 AND id=$2", [w, def.content.senderId])).rows.length) out.push("Choose a teammate to send it.");
  // O4b: a post's placeholders name real attributes, as an email's do; posts only while they're on.
  if (def.type === "post") {
    const { placeholderProblems } = await import("./email-campaign");
    if (!(await (await import("./outbound-posts")).postsOn(db, w))) out.push("Posts are not enabled for this workspace.");
    out.push(...(await placeholderProblems(db, w, def.content.doc, "post")));
  }
  // O6a: a news item's, the same; news items only while they're on.
  if (def.type === "news") {
    const { placeholderProblems } = await import("./email-campaign");
    if (!(await (await import("./outbound-news")).newsOn(db, w))) out.push("News items are not enabled for this workspace.");
    out.push(...(await placeholderProblems(db, w, def.content.doc, "news item")));
  }
  // O6b: surveys only while they're on; a question that's been live keeps its type.
  if (def.type === "survey") {
    const { changedChannel, changedKinds, surveyEmailOn, surveysOn } = await import("./outbound-surveys");
    if (!(await surveysOn(db, w))) out.push("Surveys are not enabled for this workspace.");
    if (messageId) out.push(...(await changedKinds(db, w, messageId, def.content.questions ?? [])), ...(await changedChannel(db, w, messageId, def.content.channel ?? "messenger")));
    // O6c: asked by email: its brand can send, and its introduction's placeholders name real attributes.
    if (sentBy(def) === "email") {
      const { brandProblems, placeholderProblems } = await import("./email-campaign");
      if (!(await surveyEmailOn(db, w))) out.push("Surveys by email are not enabled for this workspace.");
      else out.push(...(await brandProblems(db, w, def.content.brandId ?? "")), ...(await placeholderProblems(db, w, def.content.doc, "introduction")));
    }
  }
  // O7a: tooltips only while they're on.
  if (def.type === "tooltip" && !(await (await import("./outbound-tooltips")).tooltipsOn(db, w))) out.push("Tooltips are not enabled for this workspace.");
  // O8a: tours only while they're on; the events their steps wait for are tracked.
  if (def.type === "tour") out.push(...(await (await import("./outbound-tours")).tourProblemsHere(db, w, def)));
  // O7b: checklists only while they're on; their events are tracked and their articles can be read.
  if (def.type === "checklist") out.push(...(await (await import("./outbound-checklists")).checklistProblemsHere(db, w, def)));
  // O4c: a broadcast's brand, number, template and length.
  if (def.type === "sms" || def.type === "whatsapp") out.push(...(await (await import("./outbound-broadcasts")).broadcastProblemsHere(db, w, def)));
  // O4b: the list must be one uploaded for this message.
  const list = def.audience.listId;
  if (list && messageId && !(await db.query("SELECT 1 FROM outbound_lists WHERE workspace_id=$1 AND id=$2 AND message_id=$3", [w, list, messageId])).rows.length) out.push("Its list isn't available: upload it again.");
  // O4a: an email's brand must send from a proven domain with a postal address, and its placeholders name real attributes.
  if (def.type === "email") {
    const { emailProblemsHere } = await import("./email-campaign");
    out.push(...(await emailProblemsHere(db, w, def)));
  }
  const seg = def.audience.segmentId;
  if (seg && !PREDEFINED.some((s) => s.id === seg)) {
    const found = (await db.query<{ target: string }>("SELECT target FROM segments WHERE workspace_id=$1 AND id=$2 AND archived_at IS NULL", [w, seg])).rows[0];
    if (!found) out.push("Its segment isn't available.");
    // P2a: messages go to people, so a segment of companies can't be an audience.
    else if (found.target !== "contacts") out.push("Its segment is of companies: choose a segment of people.");
  }
  return out;
}

async function stats(db: Sql, w: string, messageId: string, goal: OutboundDefinition["goal"], type?: string) {
  const r = (
    await db.query<{ status: string; variant: string; n: number; seen: number; replied: number; clicked: number; dismissed: number; delivered: number; bounced: number; unsubscribed: number }>(
      `SELECT status,variant,count(*)::int AS n,count(seen_at)::int AS seen,count(replied_at)::int AS replied,count(clicked_at)::int AS clicked,count(dismissed_at)::int AS dismissed,
         count(delivered_at)::int AS delivered,count(bounced_at)::int AS bounced,count(unsubscribed_at)::int AS unsubscribed
       FROM outbound_entries WHERE workspace_id=$1 AND message_id=$2 GROUP BY status,variant`,
      [w, messageId],
    )
  ).rows;
  const n = (status: string) => r.filter((x) => x.status === status).reduce((a, x) => a + x.n, 0);
  const out = {
    sent: n("sent"),
    seen: r.filter((x) => x.status === "sent").reduce((a, x) => a + x.seen, 0),
    replied: r.filter((x) => x.status === "sent").reduce((a, x) => a + x.replied, 0),
    clicked: r.filter((x) => x.status === "sent").reduce((a, x) => a + x.clicked, 0),
    dismissed: r.filter((x) => x.status === "sent").reduce((a, x) => a + x.dismissed, 0),
    // O4a: an email's delivery (an email that bounced or was refused after it was sent leaves "sent").
    delivered: r.reduce((a, x) => a + x.delivered, 0),
    bounced: r.reduce((a, x) => a + x.bounced, 0),
    unsubscribed: r.reduce((a, x) => a + x.unsubscribed, 0),
    heldOut: n("held_out"),
    suppressed: n("suppressed"),
    pending: n("pending"),
    goal: null as null | ReturnType<typeof goalReadout> & { event: string; days: number; sent: { n: number; converted: number }; control: { n: number; converted: number } },
  };
  if (goal) {
    const g = (
      await db.query<{ variant: string; n: number; converted: number }>(
        `SELECT e.variant,count(*)::int AS n,count(*) FILTER (WHERE EXISTS (
            SELECT 1 FROM contact_events ev WHERE ev.workspace_id=e.workspace_id AND ev.contact_id=e.contact_id AND ev.name=$3
            AND ev.occurred_at>=e.entered_at AND ev.occurred_at<e.entered_at+make_interval(days=>$4)))::int AS converted
         FROM outbound_entries e WHERE e.workspace_id=$1 AND e.message_id=$2 AND e.status IN ('sent','held_out') GROUP BY e.variant`,
        [w, messageId, goal.event, goal.days],
      )
    ).rows;
    // O5: A and B together are "sent it", against the control group.
    const sent = g.filter((x) => x.variant !== "control").reduce((a, x) => ({ n: a.n + x.n, converted: a.converted + x.converted }), { n: 0, converted: 0 });
    const control = g.find((x) => x.variant === "control") ?? { n: 0, converted: 0 };
    out.goal = { event: goal.event, days: goal.days, sent: { n: sent.n, converted: sent.converted }, control: { n: control.n, converted: control.converted }, ...goalReadout(sent, control) };
  }
  // O6a: a news item's readers and reactions (reading isn't an entry).
  const news = type === "news" ? await (await import("./outbound-news")).newsStats(db, w, messageId) : undefined;
  // O6b: a survey's results.
  const survey = type === "survey" ? await (await import("./outbound-surveys")).surveyStats(db, w, messageId) : undefined;
  // O7a: whether a tooltip's element is on people's pages.
  const anchor = type === "tooltip" ? await (await import("./outbound-tooltips")).tooltipStats(db, w, messageId) : undefined;
  // O8a: how far people get in a tour, and whether its steps' elements are there.
  const tour = type === "tour" ? await (await import("./outbound-tours")).tourStats(db, w, messageId) : undefined;
  // O7b: how far people get in a checklist.
  const checklist = type === "checklist" ? await (await import("./outbound-checklists")).checklistStats(db, w, messageId) : undefined;
  return { ...out, test: await testReadout(db, w, messageId), ...(news ? { news } : {}), ...(survey ? { survey } : {}), ...(anchor ? { anchor } : {}), ...(checklist ? { checklist } : {}), ...(tour ? { tour } : {}) };
}

/** O5: two tests are the same one when their versions and numbers match (the sample size follows). */
function sameTest(a: OutboundDefinition["test"], b: OutboundDefinition["test"]) {
  const key = (t: OutboundDefinition["test"]) => (t ? JSON.stringify([t.content, t.expectedPercent, t.minPoints]) : "");
  return key(a) === key(b);
}

/**
 * O5: the message's latest A/B test, read out: its versions' numbers, each against the control
 * group, and A against B on the first `sampleSize` people of each whose goal window has closed.
 * `running` is whether the live version still has it.
 */
async function testReadout(db: Sql, w: string, messageId: string) {
  const versions = (
    await db.query<{ version: number; definition: OutboundDefinition }>("SELECT version,definition FROM outbound_versions WHERE workspace_id=$1 AND message_id=$2 ORDER BY version DESC", [w, messageId])
  ).rows;
  const latest = versions.find((v) => v.definition.test);
  if (!latest) return null;
  const test = latest.definition.test!;
  const goal = latest.definition.goal;
  const same = versions.filter((v) => v.definition.test && sameTest(v.definition.test, test)).map((v) => v.version);
  const live = (await db.query<{ live_version: number | null }>("SELECT live_version FROM outbound_messages WHERE workspace_id=$1 AND id=$2", [w, messageId])).rows[0]?.live_version;
  const sample = test.sampleSize ?? sampleSize(test.expectedPercent, test.minPoints);
  const groups = { a: { n: 0, converted: 0, measured: 0, measuredConverted: 0 }, b: { n: 0, converted: 0, measured: 0, measuredConverted: 0 }, control: { n: 0, converted: 0 } };
  if (goal) {
    const rows = (
      await db.query<{ variant: "a" | "b" | "control"; n: number; converted: number; measured: number; measured_converted: number }>(
        `WITH e AS (
           SELECT e.id,e.variant,e.entered_at,EXISTS (
             SELECT 1 FROM contact_events ev WHERE ev.workspace_id=e.workspace_id AND ev.contact_id=e.contact_id AND ev.name=$4
             AND ev.occurred_at>=e.entered_at AND ev.occurred_at<e.entered_at+make_interval(days=>$5)) AS converted,
             e.entered_at+make_interval(days=>$5)<=now() AS closed
           FROM outbound_entries e WHERE e.workspace_id=$1 AND e.message_id=$2 AND e.version=ANY($3::int[])
             AND ((e.variant IN ('a','b') AND e.status='sent') OR (e.variant='control' AND e.status='held_out'))),
         ranked AS (SELECT *,CASE WHEN closed THEN row_number() OVER (PARTITION BY variant,closed ORDER BY entered_at,id) END AS k FROM e)
         SELECT variant,count(*)::int AS n,count(*) FILTER (WHERE converted)::int AS converted,
           count(*) FILTER (WHERE k<=$6)::int AS measured,count(*) FILTER (WHERE k<=$6 AND converted)::int AS measured_converted
         FROM ranked GROUP BY variant`,
        [w, messageId, same, goal.event, goal.days, sample],
      )
    ).rows;
    for (const r of rows)
      if (r.variant === "control") groups.control = { n: r.n, converted: r.converted };
      else groups[r.variant] = { n: r.n, converted: r.converted, measured: r.measured, measuredConverted: r.measured_converted };
  }
  const versus = abReadout({ n: groups.a.measured, converted: groups.a.measuredConverted }, { n: groups.b.measured, converted: groups.b.measuredConverted }, sample);
  return {
    running: live !== null && live !== undefined && same.includes(live),
    sampleSize: sample,
    expectedPercent: test.expectedPercent,
    minPoints: test.minPoints,
    goalDays: goal?.days ?? null,
    a: { n: groups.a.n, converted: groups.a.converted, measured: groups.a.measured, measuredConverted: groups.a.measuredConverted, versusControl: groups.control.n ? goalReadout(groups.a, groups.control).verdict : null },
    b: { n: groups.b.n, converted: groups.b.converted, measured: groups.b.measured, measuredConverted: groups.b.measuredConverted, versusControl: groups.control.n ? goalReadout(groups.b, groups.control).verdict : null },
    ...versus,
  };
}

export async function readOutbound(db: Sql, w: string, principal: string) {
  await managed(db, w, principal);
  const s = await settingsOf(db, w);
  const messages = (
    await db.query<{ id: string; title: string; type: string; state: string; live_version: number | null; updated_at: Date; draft: OutboundDefinition }>(
      "SELECT id,title,type,state,live_version,updated_at,draft FROM outbound_messages WHERE workspace_id=$1 AND state<>'archived' AND series_id IS NULL AND workflow_id IS NULL ORDER BY updated_at DESC,id",
      [w],
    )
  ).rows;
  const out = [];
  for (const m of messages) {
    const live = m.live_version ? await versionOf(db, w, m.id, m.live_version) : null;
    out.push({ id: m.id, title: m.title, type: m.type, state: m.state, liveVersion: m.live_version, updatedAt: new Date(m.updated_at).toISOString(), stats: await stats(db, w, m.id, (live ?? m.draft).goal, m.type) });
  }
  const rows = async <T,>(text: string) => (await db.query<T>(text, [w])).rows;
  return {
    settings: { capCount: s.cap_count, capDays: s.cap_days, quietStart: s.quiet_start, quietEnd: s.quiet_end, timezone: s.timezone, maxPerMinute: s.max_per_minute, ceiling: OUTBOUND_CEILING },
    messages: out,
    // O3: what the editor offers: senders, in-app subscription types, segments, events and attributes.
    choices: {
      teammates: await rows<{ id: string; name: string }>("SELECT id,name FROM teammates WHERE workspace_id=$1 ORDER BY name,id"),
      subscriptions: await rows<{ id: string; name: string }>("SELECT id,name FROM subscription_types WHERE workspace_id=$1 AND channel='in_app' AND archived_at IS NULL ORDER BY lower(name),id"),
      // O4a: an email's subscription types and brands, and whether emails can be made at all.
      emailSubscriptions: await rows<{ id: string; name: string }>("SELECT id,name FROM subscription_types WHERE workspace_id=$1 AND channel='email' AND archived_at IS NULL ORDER BY lower(name),id"),
      brands: await rows<{ id: string; name: string }>("SELECT id,name FROM brands WHERE workspace_id=$1 ORDER BY id='default' DESC,lower(name),id"),
      email: await (await import("./email-campaign")).campaignsOn(db, w),
      // O4b: whether posts can be made.
      posts: await (await import("./outbound-posts")).postsOn(db, w),
      // O6a: whether news items can be made.
      news: await (await import("./outbound-news")).newsOn(db, w),
      // O6b: whether surveys can be made.
      surveys: await (await import("./outbound-surveys")).surveysOn(db, w),
      // O6c: whether they can be asked by email.
      surveyEmail: await (await import("./outbound-surveys")).surveyEmailOn(db, w),
      // O7a: whether tooltips can be made.
      tooltips: await (await import("./outbound-tooltips")).tooltipsOn(db, w),
      // O8a: whether tours can be made, and the live ones (a checklist's task can start one).
      ...(await (await import("./outbound-tours")).tourChoices(db, w)),
      // O8b: whether tours and tooltips can be built on the site, and the websites they can be on.
      ...(await (await import("./outbound-builder")).builderChoices(db, w)),
      // O7b: whether checklists can be made, and the help articles their tasks can open.
      ...(await (await import("./outbound-checklists")).checklistChoices(db, w)),
      // O4c: whether texts and WhatsApp broadcasts can be made, and what they offer.
      broadcasts: await (await import("./outbound-broadcasts")).broadcastChoices(db, w),
      // O9a: whether series can be made.
      series: await featureOn(db, w, SERIES_FLAG),
      // O9b: whether workflows can start series.
      workflows: (await featureOn(db, w, "workflows_v1")) && (await featureOn(db, w, "outbound_workflows_v1")),
      // O5: whether A/B tests can be added.
      abTests: await featureOn(db, w, AB_FLAG),
      // P2a: only segments of people can be an audience.
      segments: [...PREDEFINED.map((x) => ({ id: x.id, name: x.name })), ...(await rows<{ id: string; name: string }>("SELECT id,name FROM segments WHERE workspace_id=$1 AND archived_at IS NULL AND target='contacts' ORDER BY lower(name),id"))],
      events: (await rows<{ name: string }>("SELECT name FROM event_definitions WHERE workspace_id=$1 AND archived_at IS NULL ORDER BY lower(name)")).map((r) => r.name),
      // P1a: the defined attributes (no longer the keys found in contacts.profile).
      attributes: (await rows<{ key: string }>("SELECT name AS key FROM attribute_definitions WHERE workspace_id=$1 AND owner_type='contact' AND archived_at IS NULL ORDER BY lower(name) LIMIT 200")).map((r) => r.key),
      // P2a: what tag and company rules can name.
      tags: await rows<{ id: string; name: string }>("SELECT id,name FROM tags WHERE workspace_id=$1 AND archived_at IS NULL ORDER BY lower(name),id"),
      companyAttributes: (await rows<{ key: string }>("SELECT name AS key FROM attribute_definitions WHERE workspace_id=$1 AND owner_type='company' AND archived_at IS NULL ORDER BY lower(name) LIMIT 200")).map((r) => r.key),
    },
  };
}

export async function readOutboundMessage(db: Sql, w: string, principal: string, id: string) {
  await managed(db, w, principal);
  const m = (
    await db.query<{ id: string; title: string; type: string; state: string; live_version: number | null; draft: OutboundDefinition; draft_revision: number }>(
      "SELECT id,title,type,state,live_version,draft,draft_revision FROM outbound_messages WHERE workspace_id=$1 AND id=$2 AND series_id IS NULL AND workflow_id IS NULL",
      [w, id],
    )
  ).rows[0];
  assert(m, "OUTBOUND_NOT_FOUND", "That message isn't available.", 404);
  const live = m.live_version ? await versionOf(db, w, m.id, m.live_version) : null;
  // O7b: each person's progress through a checklist.
  const progress = m.type === "checklist" ? await (await import("./outbound-checklists")).checklistProgress(db, w, m.id) : undefined;
  return {
    message: { id: m.id, title: m.title, type: m.type, state: m.state, liveVersion: m.live_version },
    // Phase 01 P4c: its tags (the choices are `readOutbound`'s `choices.tags`).
    tags: (await outboundTagsOf(db, w, [m.id]))[m.id],
    draft: m.draft,
    // O8b: what a save names, so it can't undo a change made since.
    revision: m.draft_revision,
    problems: await problemsHere(db, w, m.draft, m.id),
    // O4b: the uploaded list its draft names, if any.
    list: await (await import("./outbound-posts")).listOf(db, w, m.id, m.draft.audience?.listId),
    versions: (
      await db.query<{ version: number; effective_at: Date; published_by: string }>("SELECT version,effective_at,published_by FROM outbound_versions WHERE workspace_id=$1 AND message_id=$2 ORDER BY version", [w, m.id])
    ).rows.map((v) => ({ version: v.version, effectiveAt: new Date(v.effective_at).toISOString(), publishedBy: v.published_by })),
    stats: await stats(db, w, m.id, (live ?? m.draft).goal, m.type),
    entries: (
      await db.query<{ id: string; contact_id: string; name: string; email: string | null; version: number; variant: string; status: string; reason: string; entered_at: Date | null; seen_at: Date | null; replied_at: Date | null; clicked_at: Date | null; dismissed_at: Date | null; conversation_id: string | null; delivered_at: Date | null; bounced_at: Date | null; unsubscribed_at: Date | null; finished_at: Date | null; asked: boolean; tour_state: string | null; tour_step: string | null }>(
        `SELECT e.id,e.contact_id,c.name,(SELECT min(email) FROM contact_emails x WHERE x.workspace_id=e.workspace_id AND x.contact_id=e.contact_id) AS email,
                e.version,e.variant,e.status,e.reason,e.entered_at,e.seen_at,e.replied_at,e.clicked_at,e.dismissed_at,e.conversation_id,e.delivered_at,e.bounced_at,e.unsubscribed_at,e.finished_at,e.asked,e.tour_state,e.tour_step
         FROM outbound_entries e JOIN contacts c ON c.workspace_id=e.workspace_id AND c.id=e.contact_id
         WHERE e.workspace_id=$1 AND e.message_id=$2 ORDER BY e.created_at DESC,e.id LIMIT 50`,
        [w, m.id],
      )
    ).rows.map((e) => ({
      id: e.id,
      contactId: e.contact_id,
      name: e.name,
      email: e.email,
      version: e.version,
      variant: e.variant,
      status: e.status,
      reason: e.reason,
      enteredAt: e.entered_at ? new Date(e.entered_at).toISOString() : null,
      seenAt: e.seen_at ? new Date(e.seen_at).toISOString() : null,
      repliedAt: e.replied_at ? new Date(e.replied_at).toISOString() : null,
      clickedAt: e.clicked_at ? new Date(e.clicked_at).toISOString() : null,
      dismissedAt: e.dismissed_at ? new Date(e.dismissed_at).toISOString() : null,
      deliveredAt: e.delivered_at ? new Date(e.delivered_at).toISOString() : null,
      bouncedAt: e.bounced_at ? new Date(e.bounced_at).toISOString() : null,
      unsubscribedAt: e.unsubscribed_at ? new Date(e.unsubscribed_at).toISOString() : null,
      conversationId: e.conversation_id,
      ...(progress ? { finishedAt: e.finished_at ? new Date(e.finished_at).toISOString() : null, tasksDone: progress.get(e.id) ?? 0 } : {}),
      ...(m.type === "tour" ? { finishedAt: e.finished_at ? new Date(e.finished_at).toISOString() : null, asked: e.asked, tourState: e.tour_state, tourStep: e.tour_step } : {}),
    })),
  };
}

/**
 * `outbound-message` actions: `create`, `save` (the draft), `audience` (the live size: nothing is
 * written), `publish` (a new version, now or at a time; contacts already in keep theirs), `pause`,
 * `resume` and `archive`.
 */
export async function changeOutboundMessage(db: Sql, w: string, principal: string, key: string, p: Record<string, unknown>) {
  const t = await managed(db, w, principal);
  if (p.action === "audience") {
    const def = p.definition as OutboundDefinition;
    const problems = outboundProblems(def).filter((x) => x.startsWith("Audience"));
    if (problems.length) throw new DomainError("INVALID_OUTBOUND", problems[0], 400);
    const params: unknown[] = [w];
    const where = await audienceWhere(db, w, def, params, Date.now());
    const count = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM contacts c WHERE ${where}`, params)).rows[0].n;
    // O4c: a text's estimated cost, before it goes live.
    const estimate = def.type === "sms" && def.content ? await (await import("./outbound-broadcasts")).smsEstimate(db, w, def) : undefined;
    return { count, sendTimeRules: def.audience.sendTime.length, ...(estimate ? { estimate } : {}) };
  }
  return once(db, w, "outbound:" + principal, key, p, async () => {
    const invalid = (m: string): never => {
      throw new DomainError("INVALID_OUTBOUND", m, 400);
    };
    const title = typeof p.title === "string" ? p.title.trim() : undefined;
    if (title !== undefined && (!title || title.length > 120)) invalid("Name the message (120 characters at most).");
    if (p.action === "create") {
      if (!(OUTBOUND_TYPES as readonly unknown[]).includes(p.type)) invalid("Choose the message type: chat, banner, email, post, text, WhatsApp, news item, survey, tooltip, checklist or tour.");
      const type = p.type as OutboundType;
      // O4c: texts and WhatsApp broadcasts only once they're on (with the channel).
      if ((type === "sms" || type === "whatsapp") && !(await (await import("./outbound-broadcasts")).broadcastsOn(db, w, type)))
        invalid(type === "sms" ? "Texts are not enabled for this workspace." : "WhatsApp broadcasts are not enabled for this workspace.");
      // O4b: posts only once they're on.
      if (type === "post" && !(await (await import("./outbound-posts")).postsOn(db, w))) invalid("Posts are not enabled for this workspace.");
      // O6a: news items only once they're on.
      if (type === "news" && !(await (await import("./outbound-news")).newsOn(db, w))) invalid("News items are not enabled for this workspace.");
      // O6b: surveys only once they're on.
      if (type === "survey" && !(await (await import("./outbound-surveys")).surveysOn(db, w))) invalid("Surveys are not enabled for this workspace.");
      // O7a: tooltips only once they're on.
      if (type === "tooltip" && !(await (await import("./outbound-tooltips")).tooltipsOn(db, w))) invalid("Tooltips are not enabled for this workspace.");
      // O8a: tours only once they're on.
      if (type === "tour" && !(await (await import("./outbound-tours")).toursOn(db, w))) invalid("Product tours are not enabled for this workspace.");
      // O7b: checklists only once they're on.
      if (type === "checklist" && !(await (await import("./outbound-checklists")).checklistsOn(db, w))) invalid("Checklists are not enabled for this workspace.");
      // O4a: emails only once they're on (with email itself).
      if (type === "email" && !(await (await import("./email-campaign")).campaignsOn(db, w))) invalid("Email campaigns are not enabled for this workspace.");
      const id = crypto.randomUUID();
      await db.query("INSERT INTO outbound_messages(workspace_id,id,type,title,draft,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$6)", [
        w,
        id,
        type,
        title || "Untitled",
        JSON.stringify(blankDefinition(type, t.id)),
        t.id,
      ]);
      return readOutboundMessage(db, w, principal, id);
    }
    const id = String(p.id ?? "");
    const m = (await db.query<{ state: string; type: string; draft: OutboundDefinition; live_version: number | null; draft_revision: number; draft_by: string | null }>("SELECT state,type,draft,live_version,draft_revision,draft_by FROM outbound_messages WHERE workspace_id=$1 AND id=$2 AND series_id IS NULL AND workflow_id IS NULL FOR UPDATE", [w, id])).rows[0];
    assert(m && m.state !== "archived", "OUTBOUND_NOT_FOUND", "That message isn't available.", 404);
    if (p.action === "save") {
      const def = (p.definition ?? m.draft) as OutboundDefinition;
      if (!def || typeof def !== "object" || def.type !== m.type) invalid("A message's type stays as it was made.");
      if (JSON.stringify(def).length > 50_000) invalid("That message is too large.");
      // O4a: an email's (O4b: and a post's) links keep to the workspace's link policy, as teammates' replies do.
      if ((def.type === "email" || def.type === "post" || def.type === "sms" || def.type === "news" || def.type === "survey") && def.content?.doc) await (await import("./link-policy")).assertLinksAllowed(db, w, "", def.content.doc);
      // O5: version B's links too.
      if ((def.type === "email" || def.type === "post" || def.type === "sms") && def.test?.content?.doc) await (await import("./link-policy")).assertLinksAllowed(db, w, "", def.test.content.doc);
      // O8b: not over a change they haven't seen (made on the site, or by someone else).
      const { assertRevision, saveDraft } = await import("./outbound-builder");
      if (p.revision !== undefined) await assertRevision(db, w, m, p.revision, t.id);
      await saveDraft(db, w, { id }, def, t.id, title ?? null);
    } else if (p.action === "publish") {
      const problems = await problemsHere(db, w, m.draft, id);
      if (problems.length) invalid(problems[0]);
      // O5: while a test runs its content (both versions), the test and the goal stay as they are.
      const running = m.live_version ? await versionOf(db, w, id, m.live_version) : undefined;
      if (running?.test && (JSON.stringify(running.content) !== JSON.stringify(m.draft.content) || !sameTest(running.test, m.draft.test) || JSON.stringify(running.goal) !== JSON.stringify(m.draft.goal)))
        invalid("A running A/B test's versions and goal stay as they are: send only A or only B to change them.");
      // O5: the sample size is fixed as the test goes live.
      if (m.draft.test) m.draft = { ...m.draft, test: { ...m.draft.test, sampleSize: sampleSize(m.draft.test.expectedPercent, m.draft.test.minPoints) } };
      const at = p.at ? new Date(String(p.at)) : new Date();
      if (!Number.isFinite(at.getTime()) || at.getTime() < Date.now() - 60_000) invalid("Schedule the change for a time to come.");
      const version = ((await db.query<{ v: number | null }>("SELECT max(version) AS v FROM outbound_versions WHERE workspace_id=$1 AND message_id=$2", [w, id])).rows[0].v ?? 0) + 1;
      await db.query("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,effective_at,published_by) VALUES($1,$2,$3,$4,$5,$6)", [
        w,
        id,
        version,
        JSON.stringify(m.draft),
        at.toISOString(),
        t.id,
      ]);
      await db.query("UPDATE outbound_messages SET state='live',live_version=$3,updated_by=$4,updated_at=now() WHERE workspace_id=$1 AND id=$2", [w, id, version, t.id]);
    } else if (p.action === "choose") {
      // O5: send only A or only B from now: a new version with that content as the message's own,
      // and no test. People already in keep theirs; the test's readout stays.
      const variant = p.variant;
      if (variant !== "a" && variant !== "b") invalid("Choose A or B.");
      const running = m.live_version ? await versionOf(db, w, id, m.live_version) : undefined;
      if (!running?.test) invalid("This message has no A/B test running.");
      const content = variant === "b" ? running!.test!.content : running!.content;
      const next: OutboundDefinition = { ...running!, content, test: null };
      const version = ((await db.query<{ v: number | null }>("SELECT max(version) AS v FROM outbound_versions WHERE workspace_id=$1 AND message_id=$2", [w, id])).rows[0].v ?? 0) + 1;
      await db.query("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) VALUES($1,$2,$3,$4,$5)", [w, id, version, JSON.stringify(next), t.id]);
      await db.query("UPDATE outbound_messages SET live_version=$3,draft=$4,draft_revision=draft_revision+1,draft_by=$5,updated_by=$5,updated_at=now() WHERE workspace_id=$1 AND id=$2", [
        w,
        id,
        version,
        JSON.stringify({ ...m.draft, content, test: null }),
        t.id,
      ]);
    } else if (p.action === "pause") {
      if (m.state !== "live") invalid("Only a live message can be paused.");
      await db.query("UPDATE outbound_messages SET state='paused',updated_by=$3,updated_at=now() WHERE workspace_id=$1 AND id=$2", [w, id, t.id]);
    } else if (p.action === "resume") {
      if (m.state !== "paused") invalid("Only a paused message can be resumed.");
      await db.query("UPDATE outbound_messages SET state='live',updated_by=$3,updated_at=now() WHERE workspace_id=$1 AND id=$2", [w, id, t.id]);
    } else if (p.action === "test") {
      // O4a: the definition as the editor has it (unsaved changes included), else the draft, to the teammate's own address.
      const def = (p.definition ?? m.draft) as OutboundDefinition;
      if (!def || typeof def !== "object" || def.type !== m.type) invalid("A message's type stays as it was made.");
      if (!def.content || sentBy(def) !== "email") invalid("Only an email can be sent as a test.");
      if (def.type === "survey" && !(await (await import("./outbound-surveys")).surveyEmailOn(db, w))) invalid("Surveys by email are not enabled for this workspace.");
      const { campaignsOn, testSend } = await import("./email-campaign");
      if (!(await campaignsOn(db, w))) invalid("Email campaigns are not enabled for this workspace.");
      return testSend(db, w, t.id, id, def);
    } else if (p.action === "archive") {
      await db.query("UPDATE outbound_messages SET state='archived',updated_by=$3,updated_at=now() WHERE workspace_id=$1 AND id=$2", [w, id, t.id]);
      return { archived: true };
    } else invalid("Unknown change.");
    return readOutboundMessage(db, w, principal, id);
  });
}

/** O4a: Settings › Outbound's email part (each brand's footer and template, untracked domains). */
export async function readOutboundEmail(db: Sql, w: string, principal: string) {
  await managed(db, w, principal);
  return (await import("./email-campaign")).readEmailSettings(db, w);
}

/** Settings › Outbound: the cap across all outbound, quiet hours, and the workspace's timezone. */
export async function changeOutboundSettings(db: Sql, w: string, principal: string, key: string, p: Record<string, unknown>) {
  const t = await managed(db, w, principal);
  return once(db, w, "outbound-settings:" + principal, key, p, async () => {
    const invalid = (m: string): never => {
      throw new DomainError("INVALID_OUTBOUND", m, 400);
    };
    const count = Number(p.capCount);
    const days = Number(p.capDays);
    if (!Number.isInteger(count) || count < 1 || count > 50 || !Number.isInteger(days) || days < 1 || days > 30) invalid("The cap is 1 to 50 messages in 1 to 30 days.");
    for (const k of ["quietStart", "quietEnd"]) if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(p[k]))) invalid("Quiet hours are times (HH:MM).");
    // Phase 17 S2: the launch pace, kept when not given (older clients).
    const perMinute = p.maxPerMinute === undefined ? undefined : Number(p.maxPerMinute);
    if (perMinute !== undefined && (!Number.isInteger(perMinute) || perMinute < 100 || perMinute > OUTBOUND_CEILING))
      invalid(`Launches reach 100 to ${OUTBOUND_CEILING.toLocaleString("en")} people a minute.`);
    try {
      new Intl.DateTimeFormat("en", { timeZone: String(p.timezone) });
    } catch {
      invalid("Choose a timezone (Europe/London).");
    }
    await settingsOf(db, w);
    await db.query("UPDATE outbound_settings SET cap_count=$2,cap_days=$3,quiet_start=$4,quiet_end=$5,timezone=$6,updated_by=$7,updated_at=now(),max_per_minute=coalesce($8,max_per_minute) WHERE workspace_id=$1", [
      w,
      count,
      days,
      p.quietStart,
      p.quietEnd,
      p.timezone,
      t.id,
      perMinute ?? null,
    ]);
    return readOutbound(db, w, principal);
  });
}

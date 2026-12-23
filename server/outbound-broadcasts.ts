import { digest, type Sql } from "./db";
import { enqueueJob } from "./jobs";
import { featureOn, flagsOn } from "./plans";
import { resolveContact } from "./people";
import { audienceWhere, outboundOn, versionOf, type Deliver } from "./outbound";
import { placeholderProblems, valuesFor } from "./email-campaign";
import { isEmailVariable, normalizeDoc } from "../lib/rich-doc";
import { smsBody, templateValues, type OutboundDefinition } from "../lib/outbound";
import { callingCode, DEFAULT_PRICES, MAX_SEGMENTS, segmentsOf } from "../lib/sms";

/**
 * Outbound broadcasts over SMS and WhatsApp (phase 13, step O4c; docs/OUTBOUND_STEP6.md), behind
 * `outbound_broadcast_v1` (with outbound, segments, channels and the channel's own flag).
 *
 * - **Sending** is an email campaign's: `admit` decides (lock, re-entry, holdout, subscription,
 *   quiet hours, caps), and its delivery (`broadcastDelivery`) is a `campaign` row of the entry, sent
 *   by `channel.deliver` through `mayDeliver` (the suppression list: STOP). The adapter's `prepare`
 *   renders it for the person at send time (`broadcastFor`).
 * - **A text** goes from the brand's number for the person's calling code (else its default), ends
 *   with "Reply STOP to opt out." and needs an opt-in subscription type: nobody is texted by default.
 * - **A WhatsApp broadcast** is one of the brand's approved templates, only to a number that opted in
 *   (Meta's rule), its values filled per person on one line.
 * - **A reply** within 7 days opens a conversation that starts with the broadcast as its sender's
 *   (`broadcastThread`); a STOP marks the entry unsubscribed (`broadcastStopped`).
 */
const DAY = 86_400_000;
export const BROADCAST_FLAG = "outbound_broadcast_v1";
export const REPLY_DAYS = 7;
type Kind = "sms" | "whatsapp";
const CHANNEL_FLAG: Record<Kind, string> = { sms: "channel_sms_v1", whatsapp: "channel_whatsapp_v1" };

/** Whether broadcasts of a kind can be made: outbound, the broadcast flag, channels and the channel. */
export async function broadcastsOn(db: Sql, w: string, kind: Kind) {
  if (!(await outboundOn(db, w)) || !(await featureOn(db, w, BROADCAST_FLAG))) return false;
  const flags = await flagsOn(db, w);
  return flags.has("channels_v1") && flags.has(CHANNEL_FLAG[kind]);
}

/** What the editor offers: whether each kind is on, its subscription types, the brands that can text, the approved templates. */
export async function broadcastChoices(db: Sql, w: string) {
  const rows = async <T,>(text: string) => (await db.query<T>(text, [w])).rows;
  return {
    sms: await broadcastsOn(db, w, "sms"),
    whatsapp: await broadcastsOn(db, w, "whatsapp"),
    // Texts need people to have agreed: only opt-in types.
    smsSubscriptions: await rows<{ id: string; name: string }>("SELECT id,name FROM subscription_types WHERE workspace_id=$1 AND channel='sms' AND consent='opt_in' AND archived_at IS NULL ORDER BY lower(name),id"),
    whatsappSubscriptions: await rows<{ id: string; name: string }>("SELECT id,name FROM subscription_types WHERE workspace_id=$1 AND channel='whatsapp' AND archived_at IS NULL ORDER BY lower(name),id"),
    smsBrands: (await rows<{ brand_id: string }>("SELECT DISTINCT brand_id FROM sms_numbers WHERE workspace_id=$1 AND status='connected' ORDER BY brand_id")).map((r) => r.brand_id),
    templates: (
      await rows<{ id: string; name: string; language: string; category: string; body: string; params: number; brand_id: string; phone: string }>(
        `SELECT t.id,t.name,t.language,t.category,t.body,t.params,n.brand_id,n.display_number AS phone FROM whatsapp_templates t
         JOIN whatsapp_numbers n ON n.workspace_id=t.workspace_id AND n.id=t.number_id
         WHERE t.workspace_id=$1 AND t.status='approved' AND n.status='connected' ORDER BY t.name,t.language,t.id`,
      )
    ).map((t) => ({ id: t.id, name: t.name, language: t.language, category: t.category, body: t.body, params: t.params, brandId: t.brand_id, phone: t.phone })),
  };
}

/** The template a WhatsApp broadcast names, with its number. */
async function templateOf(db: Sql, w: string, id: string) {
  return (
    await db.query<{ id: string; name: string; language: string; params: number; status: string; number_id: string; number_status: string; brand_id: string }>(
      `SELECT t.id,t.name,t.language,t.params,t.status,t.number_id,n.status AS number_status,n.brand_id FROM whatsapp_templates t
       JOIN whatsapp_numbers n ON n.workspace_id=t.workspace_id AND n.id=t.number_id WHERE t.workspace_id=$1 AND t.id=$2`,
      [w, id],
    )
  ).rows[0];
}
/** The brand's name and the sender's, for a text's length and its placeholders. */
async function names(db: Sql, w: string, brandId: string, senderId: string) {
  const brand = (await db.query<{ name: string }>("SELECT name FROM brands WHERE workspace_id=$1 AND id=$2", [w, brandId])).rows[0]?.name ?? null;
  const sender = (await db.query<{ name: string }>("SELECT name FROM teammates WHERE workspace_id=$1 AND id=$2", [w, senderId])).rows[0]?.name ?? null;
  return { brand, sender };
}

/** What else a broadcast's definition must pass here (its subscription type's channel is `problemsHere`'s). */
export async function broadcastProblemsHere(db: Sql, w: string, def: OutboundDefinition) {
  const kind = def.type as Kind;
  if (!(await broadcastsOn(db, w, kind))) return [kind === "sms" ? "Texts are not enabled for this workspace." : "WhatsApp broadcasts are not enabled for this workspace."];
  const out: string[] = [];
  const c = def.content;
  if (kind === "sms") {
    const consent = (await db.query<{ consent: string }>("SELECT consent FROM subscription_types WHERE workspace_id=$1 AND id=$2", [w, def.subscriptionTypeId])).rows[0]?.consent;
    if (consent && consent !== "opt_in") out.push("A text needs an opt-in subscription type: people must agree to texts first.");
    const { brand, sender } = await names(db, w, c.brandId ?? "", c.senderId ?? "");
    if (!sender) out.push("Choose a teammate for replies to come to.");
    if (!brand) out.push("Choose the brand it's sent for.");
    else if (!(await db.query("SELECT 1 FROM sms_numbers WHERE workspace_id=$1 AND brand_id=$2 AND status='connected'", [w, c.brandId])).rows.length)
      out.push(`${brand} has no number to text from: connect one in Settings › SMS.`);
    out.push(...(await placeholderProblems(db, w, c.doc, "text")));
    try {
      // Its length with each placeholder's fallback (a name may make one longer: it's refused then, with the reason).
      const s = segmentsOf(smsBody(normalizeDoc(c.doc, { variables: "email" }), { "brand.name": brand ?? "", "teammate.name": sender ?? "" }));
      if (s.segments > MAX_SEGMENTS) out.push(`Too long for a text: ${s.segments} segments (${MAX_SEGMENTS} at most).`);
    } catch {
      // The document's own problem is said by `outboundProblems`.
    }
  } else {
    if (!(await db.query("SELECT 1 FROM teammates WHERE workspace_id=$1 AND id=$2", [w, c.senderId])).rows.length) out.push("Choose a teammate for replies to come to.");
    const t = await templateOf(db, w, c.templateId ?? "");
    if (!t || t.status !== "approved") out.push("Choose one of the brand's approved templates.");
    else if (t.number_status !== "connected") out.push("The template's WhatsApp number isn't connected.");
    else if ((c.params ?? []).length !== t.params) out.push(`Fill in the template's ${t.params} value${t.params === 1 ? "" : "s"}.`);
    const attributes = new Set(
      (await db.query<{ name: string }>("SELECT lower(name) AS name FROM attribute_definitions WHERE workspace_id=$1 AND owner_type='contact' AND archived_at IS NULL", [w])).rows.map((r) => r.name),
    );
    for (const p of c.params ?? [])
      if (p.variable && isEmailVariable(p.variable) && p.variable.startsWith("attribute.") && !attributes.has(p.variable.slice("attribute.".length).toLowerCase()))
        out.push(`“${p.variable.slice("attribute.".length)}” isn't an attribute any more: choose another placeholder.`);
  }
  return [...new Set(out)];
}

/* ------------------------------------------------------------------------------------------ */
/* Delivery (`admit`'s, for a broadcast)                                                       */

const PHONE = /^\+?(\d{8,15})$/;
const e164 = (raw: string) => {
  const m = PHONE.exec(raw.replace(/[\s().-]/g, ""));
  return m ? "+" + m[1] : null;
};
/** The number a broadcast goes to: for WhatsApp, one they've written from first; then their phones, a verified one first. */
async function contactPhone(db: Sql, w: string, contactId: string, kind: Kind) {
  const rows = (
    await db.query<{ phone: string; verified: boolean }>(
      `SELECT phone,verified,0 AS rank FROM (
         SELECT x.address AS phone,x.verified FROM identity_addresses x JOIN identity_contact_mappings m ON m.workspace_id=x.workspace_id AND m.identity_id=x.identity_id
         WHERE x.workspace_id=$1 AND m.contact_id=$2 AND x.channel=$3 AND $3='whatsapp') a
       UNION ALL SELECT phone,verified,1 FROM contact_phones WHERE workspace_id=$1 AND contact_id=$2
       ORDER BY rank,verified DESC,phone`,
      [w, contactId, kind],
    )
  ).rows;
  for (const r of rows) {
    const phone = e164(r.phone);
    if (phone) return { phone, verified: r.verified };
  }
  return null;
}
/**
 * The contact's identity for an address on a channel (an identity of kind `channel`), made the first
 * time and joined to this contact; null when the address is already another person's. Shared with
 * an email's (`emailIdentity`).
 */
export async function campaignIdentity(db: Sql, w: string, channel: string, contactId: string, address: string, verified: boolean): Promise<string | null> {
  const hash = await digest(`${channel}:${address}`);
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`${w}:channel:${hash}`]);
  const existing = (
    await db.query<{ id: string; contact_id: string }>(
      `SELECT i.id,m.contact_id FROM identities i JOIN identity_contact_mappings m ON m.workspace_id=i.workspace_id AND m.identity_id=i.id
       WHERE i.workspace_id=$1 AND i.kind='channel' AND i.identifier_hash=$2`,
      [w, hash],
    )
  ).rows[0];
  if (existing) return (await resolveContact(db, w, existing.contact_id)) === contactId ? existing.id : null;
  const id = crypto.randomUUID();
  await db.query("INSERT INTO identities(workspace_id,id,kind,identifier_hash) VALUES($1,$2,'channel',$3)", [w, id, hash]);
  await db.query("INSERT INTO identity_contact_mappings(workspace_id,identity_id,contact_id) VALUES($1,$2,$3)", [w, id, contactId]);
  await db.query("INSERT INTO identity_addresses(workspace_id,identity_id,channel,address,verified) VALUES($1,$2,$3,$4,$5)", [w, id, channel, address, verified]);
  return id;
}

/** A broadcast entry's delivery: their number (opted in, for WhatsApp), then a delivery row and the job. */
export function broadcastDelivery(w: string, contactId: string, def: OutboundDefinition): Deliver {
  return async (db, entryId) => {
    const kind = def.type as Kind;
    const to = await contactPhone(db, w, contactId, kind);
    if (!to) return { refused: "They have no phone number." };
    // Said as the gate says it (a number that texted STOP may be its own unknown person in Relay).
    const blocked = (await db.query<{ reason: string }>("SELECT reason FROM suppressions WHERE workspace_id=$1 AND channel=$2 AND address=$3 AND lifted_at IS NULL", [w, kind, to.phone])).rows[0];
    if (blocked) return { refused: `The address is suppressed (${blocked.reason.replace("_", " ")}).` };
    if (kind === "whatsapp" && !(await db.query("SELECT 1 FROM whatsapp_opt_ins WHERE workspace_id=$1 AND phone=$2 AND revoked_at IS NULL", [w, to.phone])).rows.length)
      return { refused: "Their number hasn't opted in to WhatsApp messages." };
    const identityId = await campaignIdentity(db, w, kind, contactId, to.phone, to.verified);
    if (!identityId) return { refused: "Their number belongs to another person in Relay." };
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO channel_deliveries(workspace_id,id,outbound_entry_id,channel,identity_id,address,purpose,status,subscription_type_id)
       VALUES($1,$2,$3,$4,$5,$6,'campaign','queued',$7)`,
      [w, id, entryId, kind, identityId, to.phone, def.subscriptionTypeId],
    );
    await enqueueJob(db, w, "channel.deliver", { deliveryId: id }, {});
    return { channel: kind, conversationId: null, partId: null };
  };
}

/** What a broadcast entry sends, rendered for the person at send time (the adapters' `prepare`). */
export async function broadcastFor(db: Sql, w: string, entryId: string): Promise<{ refuse: string } | { kind: "sms"; brandId: string; text: string } | { kind: "whatsapp"; templateId: string; numberId: string; name: string; language: string; params: string[] }> {
  const e = (await db.query<{ message_id: string; version: number; variant: string; contact_id: string }>("SELECT message_id,version,variant,contact_id FROM outbound_entries WHERE workspace_id=$1 AND id=$2", [w, entryId])).rows[0];
  const def = e ? await versionOf(db, w, e.message_id, e.version, e.variant) : undefined;
  if (!e || !def || (def.type !== "sms" && def.type !== "whatsapp")) return { refuse: "Its outbound entry isn't available." };
  const contactId = await resolveContact(db, w, e.contact_id);
  if (def.type === "sms") {
    const { brand, sender } = await names(db, w, def.content.brandId ?? "", def.content.senderId ?? "");
    if (!brand) return { refuse: "Its brand isn't available." };
    const values = await valuesFor(db, w, contactId, brand, sender ?? "");
    return { kind: "sms", brandId: def.content.brandId!, text: smsBody(normalizeDoc(def.content.doc, { variables: "email" }), values) };
  }
  const t = await templateOf(db, w, def.content.templateId ?? "");
  if (!t || t.status !== "approved") return { refuse: "Its template isn't approved any more." };
  const { brand, sender } = await names(db, w, t.brand_id, def.content.senderId ?? "");
  const values = await valuesFor(db, w, contactId, brand ?? "", sender ?? "");
  return { kind: "whatsapp", templateId: t.id, numberId: t.number_id, name: t.name, language: t.language, params: templateValues(def.content.params ?? [], values) };
}

/** The text a broadcast's conversation starts with: the text itself, or the template with its values. */
async function sentText(db: Sql, w: string, entryId: string) {
  const b = await broadcastFor(db, w, entryId);
  if ("refuse" in b) return null;
  if (b.kind === "sms") return b.text;
  const body = (await db.query<{ body: string }>("SELECT body FROM whatsapp_templates WHERE workspace_id=$1 AND id=$2", [w, b.templateId])).rows[0]?.body ?? "";
  return body.replace(/\{\{(\d+)\}\}/g, (all, n) => b.params[Number(n) - 1] ?? all);
}

/* ------------------------------------------------------------------------------------------ */
/* Replies and STOP                                                                            */

/** The latest broadcast delivered to this number for this brand, within the reply window. */
async function latestTo(db: Sql, w: string, kind: Kind, phone: string, brandId: string) {
  const rows = (
    await db.query<{ id: string; identity_id: string; entry_id: string; message_id: string; version: number; variant: string; conversation_id: string | null }>(
      `SELECT d.id,d.identity_id,e.id AS entry_id,e.message_id,e.version,e.variant,e.conversation_id FROM channel_deliveries d
       JOIN outbound_entries e ON e.workspace_id=d.workspace_id AND e.id=d.outbound_entry_id
       WHERE d.workspace_id=$1 AND d.channel=$2 AND d.address=$3 AND d.outbound_entry_id IS NOT NULL AND d.status IN ('sent','delivered','read') AND d.created_at>$4
       ORDER BY d.created_at DESC LIMIT 5`,
      [w, kind, phone, new Date(Date.now() - REPLY_DAYS * DAY).toISOString()],
    )
  ).rows;
  for (const r of rows) {
    const def = await versionOf(db, w, r.message_id, r.version, r.variant);
    if (!def) continue;
    const from = def.type === "sms" ? def.content.brandId : (await templateOf(db, w, def.content.templateId ?? ""))?.brand_id;
    if (from === brandId) return { ...r, def };
  }
  return null;
}

/**
 * A message from a number a broadcast went to within the window: the thread key of the broadcast's
 * conversation, made the first time (starting with the broadcast, as its sender's message, and the
 * entry marked replied). Null when no broadcast is waiting for a reply there.
 */
export async function broadcastThread(db: Sql, w: string, kind: Kind, phone: string, brandId: string) {
  const d = await latestTo(db, w, kind, phone, brandId);
  if (!d) return null;
  const key = `broadcast:${d.entry_id}`;
  const known = (await db.query<{ conversation_id: string | null }>("SELECT conversation_id FROM outbound_entries WHERE workspace_id=$1 AND id=$2 FOR UPDATE", [w, d.entry_id])).rows[0];
  if (known?.conversation_id) return key;
  const sender = (await db.query<{ id: string; name: string }>("SELECT id,name FROM teammates WHERE workspace_id=$1 AND id=$2", [w, d.def.content.senderId])).rows[0];
  const text = await sentText(db, w, d.entry_id);
  if (!sender || text === null) return null;
  const id = crypto.randomUUID();
  const title = (await db.query<{ title: string }>("SELECT title FROM outbound_messages WHERE workspace_id=$1 AND id=$2", [w, d.message_id])).rows[0]?.title ?? "";
  const c = (
    await db.query(
      `INSERT INTO conversations(workspace_id,id,brand_id,primary_identity_id,token_hash,name,email,title,channel,current_channel,status,outbound_message_id,created_at,updated_at)
       VALUES($1,$2,$3,$4,'','Customer','',$5,$6,$6,'closed',$7,now(),now()) RETURNING *`,
      [w, id, brandId, d.identity_id, title.slice(0, 70), kind, d.message_id],
    )
  ).rows[0];
  const { append } = await import("./conversations");
  // The broadcast itself: no delivery is made for it (it was sent), as the conversation has no customer message yet.
  await append(db, w, c as never, { type: "teammate", id: sender.id, name: sender.name }, "teammate_reply", text, {
    outbound: { messageId: d.message_id, version: d.version, entryId: d.entry_id },
  });
  await db.query("INSERT INTO channel_threads(workspace_id,channel,thread_key,conversation_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING", [w, kind, key, id]);
  await db.query("UPDATE outbound_entries SET conversation_id=$3,replied_at=COALESCE(replied_at,now()),seen_at=COALESCE(seen_at,now()) WHERE workspace_id=$1 AND id=$2", [w, d.entry_id, id]);
  return key;
}

/** STOP from a number a broadcast went to within the window: that entry is marked unsubscribed. */
export async function broadcastStopped(db: Sql, w: string, kind: Kind, phone: string, brandId: string) {
  const d = await latestTo(db, w, kind, phone, brandId);
  if (d) await db.query("UPDATE outbound_entries SET unsubscribed_at=COALESCE(unsubscribed_at,now()) WHERE workspace_id=$1 AND id=$2", [w, d.entry_id]);
}

/* ------------------------------------------------------------------------------------------ */
/* The cost of a text                                                                          */

/** A segment's price for a calling code: the workspace's own, else Relay's rough one (an estimate). */
export async function segmentPrice(db: Sql, w: string, code: string) {
  const own = (await db.query<{ per_segment: string; currency: string }>("SELECT per_segment,currency FROM sms_prices WHERE workspace_id=$1 AND calling_code=$2", [w, code])).rows[0];
  if (own) return { perSegment: Number(own.per_segment), currency: own.currency, estimated: false };
  return DEFAULT_PRICES[code] !== undefined ? { perSegment: DEFAULT_PRICES[code], currency: "USD", estimated: true } : null;
}

/**
 * What a text would cost, before it goes live: the audience now, who of them has a number, the
 * segments (with each placeholder's fallback) and the total by currency, from each number's calling
 * code. `unpriced` counts numbers with no price known.
 */
export async function smsEstimate(db: Sql, w: string, def: OutboundDefinition) {
  const params: unknown[] = [w];
  const where = await audienceWhere(db, w, def, params, Date.now());
  const phones = (
    await db.query<{ phone: string }>(
      `SELECT DISTINCT ON (p.contact_id) p.phone FROM contacts c JOIN contact_phones p ON p.workspace_id=c.workspace_id AND p.contact_id=c.id
       WHERE ${where} ORDER BY p.contact_id,p.verified DESC,p.phone LIMIT 100000`,
      params,
    )
  ).rows;
  const people = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM contacts c WHERE ${where}`, params)).rows[0].n;
  const { brand, sender } = await names(db, w, def.content.brandId ?? "", def.content.senderId ?? "");
  let segments = 0;
  try {
    segments = segmentsOf(smsBody(normalizeDoc(def.content.doc, { variables: "email" }), { "brand.name": brand ?? "", "teammate.name": sender ?? "" })).segments;
  } catch {
    segments = 0;
  }
  const byCode = new Map<string, number>();
  for (const r of phones) {
    const p = e164(r.phone);
    if (p) byCode.set(callingCode(p), (byCode.get(callingCode(p)) ?? 0) + 1);
  }
  const totals = new Map<string, number>();
  let unpriced = 0;
  let estimated = false;
  for (const [code, n] of byCode) {
    const price = await segmentPrice(db, w, code);
    if (!price) {
      unpriced += n;
      continue;
    }
    estimated ||= price.estimated;
    totals.set(price.currency, (totals.get(price.currency) ?? 0) + n * segments * price.perSegment);
  }
  return {
    people,
    withNumber: [...byCode.values()].reduce((a, b) => a + b, 0),
    segments,
    totals: [...totals].map(([currency, amount]) => ({ currency, amount: Math.round(amount * 100) / 100 })),
    estimated,
    unpriced,
  };
}

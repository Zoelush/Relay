import { assert, DomainError, once, tenant, type Connect, type Sql } from "./db";
import { authorize } from "./policy";
import { resolveContact } from "./people";
import { featureOn, flagsOn } from "./plans";
import { enqueueJob } from "./jobs";
import { preferenceToken, setSubscription } from "./subscriptions";
import { admit, audienceWhere, enter, liveMessages, outboundOn, settingsOf, versionOf, type Deliver, type Live } from "./outbound";
import { composeCampaign, type AskedQuestion, type CampaignLook } from "./email-compose";
import { SCALE } from "../lib/survey";
import { emailLinksOf, emailVariablesOf, sentBy, type EmailTemplate, type OutboundDefinition } from "../lib/outbound";
import { normalizeDoc, safeHref, type RichBlock, type RichDoc, type RichInline, type RichMark } from "../lib/rich-doc";
import { resolveAssets } from "./brand-assets";

/**
 * Outbound email campaigns (phase 13, step O4a; docs/OUTBOUND_STEP4.md), behind `outbound_email_v1`
 * (with outbound, segments and email on).
 *
 * - **Sending** goes through the engine's `admit` (lock, re-entry, holdout, subscription, quiet
 *   hours, caps), whose delivery is a `channel_deliveries` row of the entry (`emailDelivery`), sent
 *   by `channel.deliver` through `mayDeliver` like every email. `prepareCampaign` renders it there,
 *   for the person, at send time. A fixed audience's entries wait as pending until the sweep
 *   (`emailSweep`) admits them, each in its own transaction, at the workspace's pace.
 * - **Each entry has a random token** (`email_token`): its reply address (`<w>+c-<token>@…`), its
 *   links, its open image and its unsubscribe link name it, so a link reveals nothing else.
 * - **A reply** makes the conversation (`campaignThread`), starting with the email as its sender's.
 * - **A survey by email** (O6c, docs/OUTBOUND_STEP10.md) is sent the same way, with its first
 *   question in it: each choice is a link to the page that takes the answers (`server/survey-page.ts`).
 *   One about a closed conversation goes to that conversation's address, and a reply joins it.
 * - **Unsubscribing:** the footer's link opens the preference page; mail apps' one-click
 *   (`List-Unsubscribe-Post`, RFC 8058) opts them out of the message's subscription type.
 */
const DAY = 86_400_000;
export const EMAIL_FLAG = "outbound_email_v1";
const TOKEN = /^[a-z0-9]{24}$/;
const newToken = () => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => "abcdefghijkmnpqrstuvwxyz23456789"[b % 32]).join("");

/** Whether email campaigns are on: outbound (and segments), the email flag and the email channel. */
export async function campaignsOn(db: Sql, w: string) {
  if (!(await outboundOn(db, w)) || !(await featureOn(db, w, EMAIL_FLAG))) return false;
  const flags = await flagsOn(db, w);
  return flags.has("channels_v1") && flags.has("channel_email_v1");
}

/* ------------------------------------------------------------------------------------------ */
/* A brand's email settings                                                                    */

export type BrandEmail = { brandId: string; name: string; postalAddress: string; defaultTemplate: EmailTemplate; supportAddress: string | null; domain: string | null; verified: boolean };
export async function brandEmail(db: Sql, w: string, brandId: string): Promise<BrandEmail | null> {
  const r = (
    await db.query<{ id: string; name: string; postal_address: string | null; default_template: EmailTemplate | null; support_address: string | null }>(
      `SELECT b.id,b.name,o.postal_address,o.default_template,s.support_address FROM brands b
       LEFT JOIN outbound_email_brands o ON o.workspace_id=b.workspace_id AND o.brand_id=b.id
       LEFT JOIN email_settings s ON s.workspace_id=b.workspace_id AND s.brand_id=b.id
       WHERE b.workspace_id=$1 AND b.id=$2`,
      [w, brandId],
    )
  ).rows[0];
  if (!r) return null;
  const domain = r.support_address?.split("@")[1]?.toLowerCase() ?? null;
  const verified = domain ? (await db.query("SELECT 1 FROM email_domains WHERE workspace_id=$1 AND domain=$2 AND status='verified'", [w, domain])).rows.length > 0 : false;
  return { brandId: r.id, name: r.name, postalAddress: r.postal_address ?? "", defaultTemplate: r.default_template ?? "personal", supportAddress: r.support_address, domain, verified };
}

/** What stops an email going live from its brand: a proven sending domain, and a postal address. */
export async function brandProblems(db: Sql, w: string, brandId: string) {
  const b = await brandEmail(db, w, brandId);
  if (!b) return ["Its brand isn't available."];
  const out: string[] = [];
  if (!b.domain) out.push(`${b.name} has no support address to send from: add one in Settings › Email.`);
  else if (!b.verified) out.push(`${b.name}'s sending domain (${b.domain}) isn't verified yet: finish it in Settings › Email.`);
  if (!b.postalAddress.trim()) out.push(`${b.name} has no postal address for the footer: add it in Settings › Outbound.`);
  return out;
}

/** What else an email's definition must pass here: placeholders naming attributes that exist. */
export async function emailProblemsHere(db: Sql, w: string, def: OutboundDefinition) {
  if (!(await campaignsOn(db, w))) return ["Email campaigns are not enabled for this workspace."];
  const out = await brandProblems(db, w, def.content.brandId ?? "");
  if (!(await db.query("SELECT 1 FROM teammates WHERE workspace_id=$1 AND id=$2", [w, def.content.senderId])).rows.length) out.push("Choose a teammate to send it.");
  out.push(...(await placeholderProblems(db, w, def.content.doc, "email")));
  return [...new Set(out)];
}
/** An email's or a post's (O4b) attribute placeholders must name attributes that exist. */
export async function placeholderProblems(db: Sql, w: string, raw: RichDoc | null | undefined, kind: "email" | "post" | "text" | "news item" | "introduction") {
  let doc: RichDoc;
  try {
    doc = normalizeDoc(raw, { variables: "email" });
  } catch {
    return [];
  }
  const attributes = new Set(
    (await db.query<{ name: string }>("SELECT lower(name) AS name FROM attribute_definitions WHERE workspace_id=$1 AND owner_type='contact' AND archived_at IS NULL", [w])).rows.map((r) => r.name),
  );
  const out: string[] = [];
  for (const v of emailVariablesOf(doc))
    if (v.name.startsWith("attribute.") && !attributes.has(v.name.slice("attribute.".length).toLowerCase())) out.push(`“${v.name.slice("attribute.".length)}” isn't an attribute any more: remove it from the ${kind}.`);
  return out;
}

/* ------------------------------------------------------------------------------------------ */
/* Delivery (`admit`'s, for an email)                                                          */

/** The contact's email address: a verified one first. */
async function contactAddress(db: Sql, w: string, contactId: string) {
  return (await db.query<{ email: string; verified: boolean }>("SELECT lower(email) AS email,verified FROM contact_emails WHERE workspace_id=$1 AND contact_id=$2 ORDER BY verified DESC,email LIMIT 1", [w, contactId]))
    .rows[0];
}
/** The contact's email identity (O4c: shared with a broadcast's, `campaignIdentity`). */
const emailIdentity = async (db: Sql, w: string, contactId: string, address: string, verified: boolean) =>
  (await import("./outbound-broadcasts")).campaignIdentity(db, w, "email", contactId, address, verified);

/** O6c: the address a conversation is by email with, and whose it is. */
const conversationAddress = async (db: Sql, w: string, conversationId: string) =>
  (
    await db.query<{ email: string; verified: boolean; identity_id: string }>(
      `SELECT lower(a.address) AS email,a.verified,a.identity_id FROM conversations c JOIN identity_addresses a ON a.workspace_id=c.workspace_id AND a.identity_id=c.primary_identity_id AND a.channel='email'
       WHERE c.workspace_id=$1 AND c.id=$2`,
      [w, conversationId],
    )
  ).rows[0];

/** An email entry's delivery: its token, then a delivery row and the job (through `mayDeliver`). O6c: `about` is the conversation an after-close survey asks about. */
export function emailDelivery(w: string, contactId: string, def: OutboundDefinition, about: string | null = null): Deliver {
  return async (db, entryId) => {
    const own = about ? await conversationAddress(db, w, about) : undefined;
    const to = own ?? (await contactAddress(db, w, contactId));
    if (!to) return { refused: "They have no email address." };
    const identityId = own?.identity_id ?? (await emailIdentity(db, w, contactId, to.email, to.verified));
    if (!identityId) return { refused: "Their email address belongs to another person in Relay." };
    await db.query("UPDATE outbound_entries SET email_token=COALESCE(email_token,$3) WHERE workspace_id=$1 AND id=$2", [w, entryId, newToken()]);
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO channel_deliveries(workspace_id,id,outbound_entry_id,channel,identity_id,address,purpose,status,subscription_type_id)
       VALUES($1,$2,$3,'email',$4,$5,'campaign','queued',$6)`,
      [w, id, entryId, identityId, to.email, def.subscriptionTypeId],
    );
    await enqueueJob(db, w, "channel.deliver", { deliveryId: id }, {});
    return { channel: "email", conversationId: null, partId: null };
  };
}

/** A delivery's status, mirrored on its entry: a refusal or failure (a bounce), or delivered. */
export async function campaignDeliveryChanged(db: Sql, w: string, deliveryId: string, status: string, error: string, bounced = false) {
  if (status === "failed" || status === "suppressed")
    await db.query(
      `UPDATE outbound_entries e SET status='suppressed',reason=$3,bounced_at=CASE WHEN $4 THEN COALESCE(e.bounced_at,now()) ELSE e.bounced_at END
       FROM channel_deliveries d WHERE d.workspace_id=$1 AND d.id=$2 AND e.workspace_id=d.workspace_id AND e.id=d.outbound_entry_id`,
      [w, deliveryId, error.slice(0, 500) || "Not delivered.", bounced],
    );
  else if (status === "delivered" || status === "read")
    // O4c: WhatsApp's read receipt is the entry's "seen".
    await db.query(
      `UPDATE outbound_entries e SET delivered_at=COALESCE(e.delivered_at,now()),seen_at=CASE WHEN $3 THEN COALESCE(e.seen_at,now()) ELSE e.seen_at END
       FROM channel_deliveries d WHERE d.workspace_id=$1 AND d.id=$2 AND e.workspace_id=d.workspace_id AND e.id=d.outbound_entry_id`,
      [w, deliveryId, status === "read"],
    );
}

/* ------------------------------------------------------------------------------------------ */
/* The sweep: pending email entries admitted, ongoing audiences entered                         */

/**
 * Called by `outboundSweep`: up to the workspace's pace a minute, pending email entries that are
 * due are admitted (one transaction each), and ongoing emails enter whoever newly matches. O4c:
 * texts and WhatsApp broadcasts too, each while its kind is on. O6c: and surveys asked by email; one
 * about a closed conversation waits until it's been closed an hour (`closeReady`).
 */
export async function emailSweep(connect: Connect, w: string, now = new Date()) {
  const plan = await tenant(connect, w, async (db) => {
    const { broadcastsOn } = await import("./outbound-broadcasts");
    const on = new Set([...((await campaignsOn(db, w)) ? ["email"] : []), ...((await broadcastsOn(db, w, "sms")) ? ["sms"] : []), ...((await broadcastsOn(db, w, "whatsapp")) ? ["whatsapp"] : [])]);
    if (!on.size) return null;
    const { closeReady, surveyEmailOn } = await import("./outbound-surveys");
    const surveys = await surveyEmailOn(db, w);
    const live = (await liveMessages(db, w, now)).filter((m) => (m.def.type === "survey" ? surveys && sentBy(m.def) === "email" : on.has(m.def.type)));
    if (!live.length) return null;
    const pace = Math.min(500, (await settingsOf(db, w)).max_per_minute);
    // Ongoing: whoever matches now and hasn't entered (for this period), entered as pending.
    for (const m of live.filter((x) => x.def.delivery.mode === "ongoing")) {
      const params: unknown[] = [w];
      const where = await audienceWhere(db, w, m.def, params, now.getTime());
      params.push(m.id);
      const key =
        m.def.reentry.mode === "period" ? `'c:'||c.id||':p:'||${Math.floor(now.getTime() / ((m.def.reentry.days ?? 1) * DAY))}` : `'c:'||c.id`;
      const fresh = (
        await db.query<{ id: string }>(
          `SELECT c.id FROM contacts c WHERE ${where} AND NOT EXISTS (SELECT 1 FROM outbound_entries e WHERE e.workspace_id=c.workspace_id AND e.message_id=$${params.length} AND e.entry_key=${key}) ORDER BY c.id LIMIT ${pace}`,
          params,
        )
      ).rows;
      for (const c of fresh) await enter(db, w, m, m.def, m.version, c.id, "", now, now);
    }
    const due = (
      await db.query<{ id: string; message_id: string; version: number; contact_id: string; entry_key: string; occurrence: string }>(
        `SELECT e.id,e.message_id,e.version,e.contact_id,e.entry_key,e.occurrence FROM outbound_entries e WHERE e.workspace_id=$1 AND e.status='pending' AND e.due_at<=$2 AND e.message_id=ANY($3::text[]) AND ${closeReady("$2")} ORDER BY e.due_at,e.id LIMIT $4`,
        [w, now.toISOString(), live.map((m) => m.id), pace],
      )
    ).rows;
    return { live, due };
  });
  if (!plan) return 0;
  let sent = 0;
  for (const e of plan.due) {
    const r = await tenant(connect, w, async (db) => {
      const m = plan.live.find((x) => x.id === e.message_id)!;
      const def = e.version === m.version ? m.def : await versionOf(db, w, m.id, e.version);
      if (!def) return null;
      const { aboutConversation, closeReady } = await import("./outbound-surveys");
      const about = aboutConversation(e.occurrence);
      // Reopened since it was found: it waits.
      if (about && !(await db.query(`SELECT 1 FROM outbound_entries e WHERE e.workspace_id=$1 AND e.id=$2 AND e.due_at<=$3 AND ${closeReady("$3")}`, [w, e.id, now.toISOString()])).rows.length) return null;
      const deliver = sentBy(def) === "email" ? emailDelivery(w, e.contact_id, def, about) : (await import("./outbound-broadcasts")).broadcastDelivery(w, e.contact_id, def);
      return admit(db, w, m as Live, def, e.version, e.contact_id, e.entry_key, deliver, now, e.occurrence);
    });
    if (r?.status === "sent") sent++;
  }
  return sent;
}

/* ------------------------------------------------------------------------------------------ */
/* Rendering, at send time                                                                     */

/** What the placeholders say for a contact (or, for a test send, the teammate). */
export async function valuesFor(db: Sql, w: string, contactId: string | null, brand: string, sender: string, teammate?: { name: string; email: string }) {
  const values: Record<string, string> = { "brand.name": brand, "teammate.name": sender };
  if (teammate) {
    values["contact.name"] = teammate.name;
    values["contact.first_name"] = teammate.name.split(/\s+/)[0] ?? "";
    values["contact.email"] = teammate.email;
    return values;
  }
  if (!contactId) return values;
  const c = (await db.query<{ name: string }>("SELECT name FROM contacts WHERE workspace_id=$1 AND id=$2", [w, contactId])).rows[0];
  values["contact.name"] = c?.name ?? "";
  values["contact.first_name"] = (c?.name ?? "").trim().split(/\s+/)[0] ?? "";
  values["contact.email"] = (await contactAddress(db, w, contactId))?.email ?? "";
  values["company.name"] =
    (
      await db.query<{ name: string }>(
        "SELECT co.name FROM contact_companies cc JOIN companies co ON co.workspace_id=cc.workspace_id AND co.id=cc.company_id WHERE cc.workspace_id=$1 AND cc.contact_id=$2 ORDER BY cc.created_at,co.id LIMIT 1",
        [w, contactId],
      )
    ).rows[0]?.name ?? "";
  const { readContactAttributes } = await import("./contact-attributes");
  const attrs = (await readContactAttributes(db, w, [contactId]))[contactId] ?? {};
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined && typeof v !== "object") values[`attribute.${k.toLowerCase()}`] = String(v);
  return values;
}

/** The body with each placeholder filled (plain text, never formatting) and each link given by `link`. */
export function personalise(doc: RichDoc, values: Record<string, string>, link: (href: string, index: number) => string): RichDoc {
  let index = 0;
  const inline = (content: RichInline[]): RichInline[] =>
    content.flatMap((n): RichInline[] => {
      if (n.type === "variable") {
        const name = n.attrs.name.startsWith("attribute.") ? n.attrs.name.toLowerCase() : n.attrs.name;
        const text = (values[name]?.trim() || n.attrs.fallback).slice(0, 500);
        return text ? [{ type: "text", text }] : [];
      }
      if (n.type === "text" && n.marks?.some((m) => m.type === "link"))
        return [{ ...n, marks: n.marks.map((m): RichMark => (m.type === "link" ? { type: "link", attrs: { href: link(m.attrs.href, index++) } } : m)) }];
      return [n];
    });
  const block = (b: RichBlock): RichBlock => {
    if (b.type === "paragraph") return b.content ? { ...b, content: inline(b.content) } : b;
    if (b.type === "blockquote") return { ...b, content: b.content.map(block) };
    if (b.type === "bulletList" || b.type === "orderedList") return { ...b, content: b.content.map((i) => ({ ...i, content: i.content.map(block) })) };
    return b;
  };
  return { type: "doc", content: doc.content.map(block) };
}

/** The plain-text part, from the same document: links written out after their words. */
export function campaignText(doc: RichDoc) {
  const line = (content: RichInline[] = []) =>
    content
      .map((n) => {
        if (n.type === "hardBreak") return "\n";
        if (n.type !== "text") return "";
        const href = n.marks?.find((m) => m.type === "link") as { attrs: { href: string } } | undefined;
        return href && href.attrs.href !== n.text ? `${n.text} (${href.attrs.href})` : n.text;
      })
      .join("");
  const blocks = (list: RichBlock[], prefix = ""): string[] =>
    list.flatMap((b): string[] => {
      if (b.type === "paragraph") return [prefix + line(b.content)];
      if (b.type === "codeBlock") return [(b.content ?? []).map((t) => t.text).join("")];
      if (b.type === "blockquote") return blocks(b.content, prefix + "> ");
      if (b.type === "bulletList") return b.content.flatMap((i) => blocks(i.content, prefix + "- "));
      if (b.type === "orderedList") return b.content.flatMap((i, n) => blocks(i.content, `${prefix}${(b.attrs?.start ?? 1) + n}. `));
      return [];
    });
  return blocks(doc.content).join("\n\n");
}

/** Whether a link is left alone: an email address, or a domain (or its subdomain) listed in Settings. */
export function untracked(href: string, domains: string[]) {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return true;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return true;
  const host = url.hostname.toLowerCase();
  return domains.some((d) => host === d || host.endsWith("." + d));
}

export type CampaignEnvironment = { apiOrigin?: string; inboundDomain: string };
export type PreparedCampaign = { subject: string; html: string; text: string; senderName: string; headers: Record<string, string>; replyTo: string | null; brandId: string };

/**
 * Inside the gate's transaction (`prepareEmail`): an entry's email, rendered for its person, or a
 * test send's, for the teammate (placeholders from them, links and footer inert, never tracked).
 */
export async function prepareCampaign(db: Sql, w: string, d: { entryId: string | null; testId: string | null }, e: CampaignEnvironment): Promise<PreparedCampaign | { refuse: string }> {
  const api = e.apiOrigin?.replace(/\/+$/, "");
  if (!api) return { refuse: "Relay's public address isn't set (RELAY_API_ORIGIN), so an email's links can't be made." };
  let def: OutboundDefinition | undefined;
  let token: string | null = null;
  let contactId: string | null = null;
  let teammate: { name: string; email: string } | undefined;
  if (d.entryId) {
    const entry = (
      await db.query<{ message_id: string; version: number; variant: string; contact_id: string; email_token: string | null }>(
        "SELECT message_id,version,variant,contact_id,email_token FROM outbound_entries WHERE workspace_id=$1 AND id=$2",
        [w, d.entryId],
      )
    ).rows[0];
    if (!entry?.email_token) return { refuse: "Its outbound entry isn't available." };
    def = await versionOf(db, w, entry.message_id, entry.version, entry.variant);
    token = entry.email_token;
    contactId = await resolveContact(db, w, entry.contact_id);
  } else if (d.testId) {
    const t = (
      await db.query<{ definition: OutboundDefinition; teammate_id: string; address: string }>("SELECT definition,teammate_id,address FROM outbound_test_sends WHERE workspace_id=$1 AND id=$2", [w, d.testId])
    ).rows[0];
    if (!t) return { refuse: "That test send isn't available." };
    def = t.definition;
    const name = (await db.query<{ name: string }>("SELECT name FROM teammates WHERE workspace_id=$1 AND id=$2", [w, t.teammate_id])).rows[0]?.name ?? "";
    teammate = { name, email: t.address };
  }
  if (!def || sentBy(def) !== "email") return { refuse: "That email isn't available." };
  const brand = await brandEmail(db, w, def.content.brandId ?? "");
  if (!brand) return { refuse: "Its brand isn't available." };
  // A campaign goes only from the brand's own, proven domain (a test may use Relay's address).
  if (d.entryId && !brand.verified) return { refuse: `${brand.name}'s sending domain isn't verified.` };
  const sender = (await db.query<{ name: string }>("SELECT name FROM teammates WHERE workspace_id=$1 AND id=$2", [w, def.content.senderId])).rows[0]?.name;
  if (!sender) return { refuse: "Its sender isn't a teammate any more." };
  const untrackedDomains = (await db.query<{ untracked_domains: string[] }>("SELECT untracked_domains FROM outbound_settings WHERE workspace_id=$1", [w])).rows[0]?.untracked_domains ?? [];
  const values = await valuesFor(db, w, contactId, brand.name, sender, teammate);
  const base = `${api}/v1/email`;
  const body = personalise(bodyOf(def), values, (href, i) =>
    token && !untracked(href, untrackedDomains) ? `${base}/c/${encodeURIComponent(w)}/${token}/${i}` : href,
  );
  const look = (await db.query<{ settings: Record<string, unknown> }>("SELECT settings FROM brands WHERE workspace_id=$1 AND id=$2", [w, brand.brandId])).rows[0]?.settings ?? {};
  const resolved = resolveAssets(look, api, w) as { color?: unknown; logo?: unknown };
  let logo: string | null = null;
  try {
    logo = typeof resolved.logo === "string" && resolved.logo ? safeHref(resolved.logo) : null;
  } catch {
    logo = null;
  }
  const template = def.content.template && def.content.template !== "default" ? def.content.template : brand.defaultTemplate;
  const type = (await db.query<{ name: string }>("SELECT name FROM subscription_types WHERE workspace_id=$1 AND id=$2", [w, def.subscriptionTypeId])).rows[0]?.name ?? "updates";
  const unsubscribe = token ? `${base}/u/${encodeURIComponent(w)}/${token}` : `${base}/u/${encodeURIComponent(w)}/test`;
  const question = def.type === "survey" ? askedInEmail(def, `${base}/s/${encodeURIComponent(w)}/${token ?? "test"}`) : null;
  const words = composeCampaign({
    look: { template, brand: brand.name, sender, color: typeof resolved.color === "string" ? resolved.color : "", logo } satisfies CampaignLook,
    preheader: def.content.preheader ?? "",
    doc: body,
    text: campaignText(body),
    question,
    footer: { postal: brand.postalAddress || "(no postal address yet)", reason: `You get this because you're subscribed to ${type} from ${brand.name}.`, unsubscribe },
    openUrl: token ? `${base}/o/${encodeURIComponent(w)}/${token}` : null,
  });
  return {
    subject: (d.testId ? "[Test] " : "") + (def.content.subject ?? "").trim(),
    html: words.html,
    text: words.text,
    senderName: `${sender.split(/\s+/)[0]} from ${brand.name}`,
    // RFC 8058: mail apps' own unsubscribe button, one request, no page (Gmail and Yahoo require it of bulk mail).
    headers: token ? { "List-Unsubscribe": `<${unsubscribe}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : {},
    replyTo: token ? `${w}+c-${token}@${e.inboundDomain}` : null,
    brandId: brand.brandId,
  };
}

/** O6c: a survey's introduction can be left out. */
const bodyOf = (def: OutboundDefinition): RichDoc => (def.type === "survey" && !def.content.doc ? { type: "doc", content: [] } : normalizeDoc(def.content.doc, { variables: "email" }));

/** The most options an email lists; with more (a long dropdown) it links to the page instead. */
const OPTIONS_IN_EMAIL = 10;
/**
 * O6c: a survey's first question for its email: a rating's or a score's numbers, or the options one
 * can be chosen from, each a link to the page with it chosen (`<base>/<number, or the option's
 * place>`). The rest are answered on the page. Opening a link keeps nothing: mail scanners open links.
 */
export function askedInEmail(def: OutboundDefinition, base: string): AskedQuestion | null {
  const q = def.content.questions?.[0];
  if (!q) return null;
  const ask = { text: q.text, low: q.low ?? "", high: q.high ?? "", answerUrl: base };
  if (q.kind === "rating" || q.kind === "nps") {
    const [lo, hi] = SCALE[q.kind];
    return { ...ask, kind: "scale", choices: Array.from({ length: hi - lo + 1 }, (_, i) => ({ label: String(lo + i), url: `${base}/${lo + i}` })) };
  }
  const one = q.kind === "dropdown" || (q.kind === "choice" && !q.multiple);
  if (one && q.options!.length <= OPTIONS_IN_EMAIL) return { ...ask, kind: "options", choices: q.options!.map((o, i) => ({ label: o.label, url: `${base}/${i}` })) };
  return { ...ask, kind: "page", choices: [] };
}

/* ------------------------------------------------------------------------------------------ */
/* Opens, clicks and unsubscribing (public routes)                                             */

const GIF = Uint8Array.from(atob("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"), (c) => c.charCodeAt(0));
const PAGE_HEADERS = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" };
const page = (status: number, text: string) =>
  new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Relay</title><p>${text}</p>`, { status, headers: PAGE_HEADERS });
const WORKSPACE = /^[A-Za-z0-9_-]{1,100}$/;

type Found = { id: string; contact_id: string; message_id: string; version: number; variant: string };
async function entryByToken(db: Sql, w: string, token: string) {
  if (!TOKEN.test(token)) return null;
  return (await db.query<Found>("SELECT id,contact_id,message_id,version,variant FROM outbound_entries WHERE workspace_id=$1 AND email_token=$2", [w, token])).rows[0] ?? null;
}
/** Runs with the entry's workspace, or answers as if there were none (an unknown workspace looks the same). */
export async function withEntry<T>(connect: Connect, w: string, token: string, run: (db: Sql, e: Found) => Promise<T>, missing: () => T): Promise<T> {
  if (!WORKSPACE.test(w) || !TOKEN.test(token)) return missing();
  try {
    return await tenant(connect, w, async (db) => {
      const e = await entryByToken(db, w, token);
      return e ? run(db, e) : missing();
    });
  } catch (err) {
    if (String((err as Error).message).includes("Invalid workspace")) return missing();
    throw err;
  }
}

/** `GET /v1/email/o/<w>/<token>`: the open image (approximate: mail apps fetch images by themselves). */
export async function trackOpen(connect: Connect, w: string, token: string) {
  const gif = () => new Response(GIF, { headers: { "content-type": "image/gif", "cache-control": "no-store, private", "referrer-policy": "no-referrer" } });
  return withEntry(
    connect,
    w,
    token,
    async (db, e) => {
      await db.query("UPDATE outbound_entries SET seen_at=COALESCE(seen_at,now()) WHERE workspace_id=$1 AND id=$2", [w, e.id]);
      return gif();
    },
    gif,
  );
}

/** `GET /v1/email/c/<w>/<token>/<n>`: the email's nth link, recorded as a click, then followed. */
export async function trackClick(connect: Connect, secret: string, w: string, token: string, index: number) {
  return withEntry(
    connect,
    w,
    token,
    async (db, e) => {
      const def = await versionOf(db, w, e.message_id, e.version, e.variant);
      const links = def?.content.doc ? emailLinksOf(normalizeDoc(def.content.doc, { variables: "email" })) : [];
      const href = Number.isInteger(index) ? links[index] : undefined;
      if (!href) return page(404, "This link isn't valid.");
      await db.query("UPDATE outbound_entries SET clicked_at=COALESCE(clicked_at,now()),seen_at=COALESCE(seen_at,now()) WHERE workspace_id=$1 AND id=$2", [w, e.id]);
      // O4d: on one of the brand's websites, the messenger can say whose email the visitor came from.
      const location = await (await import("./recognition")).recognisable(db, w, secret, e.id, def?.content.brandId ?? "", href);
      return new Response(null, { status: 302, headers: { location, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
    },
    () => page(404, "This link isn't valid."),
  );
}

/**
 * `/v1/email/u/<w>/<token>`: `GET` (the footer's link) opens the person's preference page, and
 * changes nothing (link checkers open links); `POST` is the one-click unsubscribe (RFC 8058), which
 * opts them out of the email's subscription type, recorded as theirs.
 */
export async function unsubscribe(connect: Connect, secret: string, w: string, token: string, req: Request, apiOrigin: string) {
  if (token === "test") return page(200, "This is a test email: its unsubscribe link works in the emails people are sent.");
  return withEntry(
    connect,
    w,
    token,
    async (db, e) => {
      const contactId = await resolveContact(db, w, e.contact_id);
      if (req.method === "GET")
        return new Response(null, { status: 302, headers: { location: `${apiOrigin}/v1/preferences/${await preferenceToken(secret, w, contactId)}`, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
      const def = await versionOf(db, w, e.message_id, e.version, e.variant);
      if (def?.subscriptionTypeId) await setSubscription(db, w, contactId, def.subscriptionTypeId, "opted_out", "one_click", `entry:${e.id}`);
      await db.query("UPDATE outbound_entries SET unsubscribed_at=COALESCE(unsubscribed_at,now()) WHERE workspace_id=$1 AND id=$2", [w, e.id]);
      return page(200, "You're unsubscribed.");
    },
    () => page(404, "This link isn't valid."),
  );
}

/** `acceptEmail`: the brand a campaign's reply address belongs to. */
export async function replyBrand(db: Sql, w: string, token: string) {
  const e = await entryByToken(db, w, token);
  if (!e) return null;
  const def = await versionOf(db, w, e.message_id, e.version, e.variant);
  return def?.content.brandId ? { brand_id: def.content.brandId } : null;
}

/**
 * A reply to a campaign email (`email.receive`, mail to `<w>+c-<token>@…`): the conversation it
 * belongs to, made the first time, starting with the email as its sender's message (re-rendered
 * for the person), so the reply joins it. The entry is marked replied. Returns its thread key.
 */
export async function campaignThread(db: Sql, w: string, token: string) {
  const e = await entryByToken(db, w, token);
  if (!e) return null;
  const key = `campaign:${token}`;
  const known = (await db.query<{ conversation_id: string | null }>("SELECT conversation_id FROM outbound_entries WHERE workspace_id=$1 AND id=$2 FOR UPDATE", [w, e.id])).rows[0];
  if (known?.conversation_id) return key;
  const def = await versionOf(db, w, e.message_id, e.version, e.variant);
  const d = (
    await db.query<{ id: string; identity_id: string; domain: string | null }>(
      "SELECT id,identity_id,domain FROM channel_deliveries WHERE workspace_id=$1 AND outbound_entry_id=$2",
      [w, e.id],
    )
  ).rows[0];
  if (!def || !d) return null;
  const { aboutConversation } = await import("./outbound-surveys");
  const threads = async (conversationId: string) => {
    for (const k of [key, ...(d.domain ? [`mid:${d.id}@${d.domain}`] : [])])
      await db.query("INSERT INTO channel_threads(workspace_id,channel,thread_key,conversation_id) VALUES($1,'email',$2,$3) ON CONFLICT DO NOTHING", [w, k, conversationId]);
  };
  // O6c: a reply to a survey about a conversation goes back to that conversation (or the one it was merged into).
  const occurrence = (await db.query<{ occurrence: string }>("SELECT occurrence FROM outbound_entries WHERE workspace_id=$1 AND id=$2", [w, e.id])).rows[0].occurrence;
  const about = aboutConversation(occurrence);
  const theirs = about
    ? (
        await db.query<{ id: string }>(
          `WITH RECURSIVE k AS (SELECT id,merged_into_id FROM conversations WHERE workspace_id=$1 AND id=$2 UNION SELECT c.id,c.merged_into_id FROM conversations c JOIN k ON c.id=k.merged_into_id WHERE c.workspace_id=$1)
           SELECT id FROM k WHERE merged_into_id IS NULL`,
          [w, about],
        )
      ).rows[0]
    : undefined;
  if (theirs) {
    await threads(theirs.id);
    return key;
  }
  const sender = (await db.query<{ id: string; name: string }>("SELECT id,name FROM teammates WHERE workspace_id=$1 AND id=$2", [w, def.content.senderId])).rows[0];
  const brand = await brandEmail(db, w, def.content.brandId ?? "");
  if (!sender || !brand) return null;
  const contactId = await resolveContact(db, w, e.contact_id);
  const said = personalise(bodyOf(def), await valuesFor(db, w, contactId, brand.name, sender.name), (href) => href);
  // O6c: a survey's email asked its first question.
  const asked = def.type === "survey" ? def.content.questions?.[0]?.text : undefined;
  const doc: RichDoc = asked ? { ...said, content: [...said.content, { type: "paragraph", content: [{ type: "text", text: asked }] }] } : said;
  const text = campaignText(doc);
  const id = crypto.randomUUID();
  const c = (
    await db.query(
      `INSERT INTO conversations(workspace_id,id,brand_id,primary_identity_id,token_hash,name,email,title,channel,current_channel,status,outbound_message_id,created_at,updated_at)
       VALUES($1,$2,$3,$4,'','Customer','',$5,'email','email','closed',$6,now(),now()) RETURNING *`,
      [w, id, brand.brandId, d.identity_id, (def.content.subject ?? "").slice(0, 70), e.message_id],
    )
  ).rows[0];
  const { append } = await import("./conversations");
  // The campaign's own message: no delivery is made for it (it was sent), as the conversation has no customer message yet.
  await append(db, w, c as never, { type: "teammate", id: sender.id, name: sender.name }, "teammate_reply", text, {
    doc,
    outbound: { messageId: e.message_id, version: e.version, entryId: e.id },
    email: { subject: def.content.subject ?? "" },
  });
  await threads(id);
  // O6c: a survey's "replied" is answering it.
  await db.query(`UPDATE outbound_entries SET conversation_id=$3,replied_at=${def.type === "survey" ? "replied_at" : "COALESCE(replied_at,now())"},seen_at=COALESCE(seen_at,now()) WHERE workspace_id=$1 AND id=$2`, [w, e.id, id]);
  return key;
}

/* ------------------------------------------------------------------------------------------ */
/* Test sends and Settings                                                                     */

/** `outbound-message` `test`: the draft, to the teammate's own sign-in address; never counted, never an entry. */
export async function testSend(db: Sql, w: string, teammateId: string, messageId: string, def: OutboundDefinition) {
  assert(sentBy(def) === "email", "INVALID_OUTBOUND", "Only an email can be sent as a test.", 400);
  const { emailProblems, surveyProblems } = await import("../lib/outbound");
  const problems = def.type === "survey" ? surveyProblems(def) : emailProblems(def.content);
  if (problems.length) throw new DomainError("INVALID_OUTBOUND", problems[0], 400);
  const address = (
    await db.query<{ email: string }>(
      "SELECT email FROM teammate_credentials WHERE workspace_id=$1 AND teammate_id=$2",
      [w, teammateId],
    )
  ).rows[0]?.email;
  assert(address, "NO_ADDRESS", "Your sign-in has no email address to send the test to.", 409);
  const recent = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM outbound_test_sends WHERE workspace_id=$1 AND teammate_id=$2 AND created_at>now()-interval '1 hour'", [w, teammateId])).rows[0].n;
  assert(recent < 20, "TOO_MANY_TESTS", "That's 20 test sends this hour: try again later.", 429);
  const id = crypto.randomUUID();
  await db.query("INSERT INTO outbound_test_sends(workspace_id,id,message_id,teammate_id,address,definition) VALUES($1,$2,$3,$4,$5,$6)", [w, id, messageId, teammateId, address, JSON.stringify(def)]);
  // A delivery names an identity; a test send's is the teammate's own, never a contact's.
  const identityId = `teammate:${teammateId}`;
  const deliveryId = crypto.randomUUID();
  await db.query(
    "INSERT INTO channel_deliveries(workspace_id,id,outbound_test_id,channel,identity_id,address,purpose,status) VALUES($1,$2,$3,'email',$4,$5,'campaign_test','queued')",
    [w, deliveryId, id, identityId, address],
  );
  await enqueueJob(db, w, "channel.deliver", { deliveryId }, {});
  return { sentTo: address };
}
/** Settings › Outbound's email part: each brand's postal address and default template, and untracked domains. */
export async function readEmailSettings(db: Sql, w: string) {
  const brands = (
    await db.query<{ id: string; name: string; postal_address: string | null; default_template: EmailTemplate | null }>(
      "SELECT b.id,b.name,o.postal_address,o.default_template FROM brands b LEFT JOIN outbound_email_brands o ON o.workspace_id=b.workspace_id AND o.brand_id=b.id WHERE b.workspace_id=$1 ORDER BY b.id='default' DESC,lower(b.name),b.id",
      [w],
    )
  ).rows;
  const out = [];
  for (const b of brands) {
    const e = await brandEmail(db, w, b.id);
    out.push({ id: b.id, name: b.name, postalAddress: b.postal_address ?? "", defaultTemplate: b.default_template ?? "personal", sendingDomain: e?.domain ?? null, verified: !!e?.verified });
  }
  const untrackedDomains = (await db.query<{ untracked_domains: string[] }>("SELECT untracked_domains FROM outbound_settings WHERE workspace_id=$1", [w])).rows[0]?.untracked_domains ?? [];
  return { on: await campaignsOn(db, w), brands: out, untrackedDomains };
}
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export async function changeOutboundEmail(db: Sql, w: string, principal: string, key: string, p: Record<string, unknown>) {
  const t = await authorize(db, w, principal, "workspace.manage");
  assert(await campaignsOn(db, w), "OUTBOUND_EMAIL_DISABLED", "Email campaigns are not enabled for this workspace.", 404);
  return once(db, w, "outbound-email-settings:" + principal, key, p, async () => {
    const invalid = (m: string): never => {
      throw new DomainError("INVALID_OUTBOUND", m, 400);
    };
    if (p.action === "brand") {
      const brandId = String(p.brandId ?? "");
      if (!(await db.query("SELECT 1 FROM brands WHERE workspace_id=$1 AND id=$2", [w, brandId])).rows.length) invalid("That brand isn't available.");
      const postal = typeof p.postalAddress === "string" ? p.postalAddress.replace(/\s+/g, " ").trim() : "";
      if (postal.length > 300) invalid("Keep the postal address to 300 characters.");
      if (!["plain", "personal", "company"].includes(String(p.defaultTemplate))) invalid("Choose the default template.");
      await db.query(
        `INSERT INTO outbound_email_brands(workspace_id,brand_id,postal_address,default_template,updated_by) VALUES($1,$2,$3,$4,$5)
         ON CONFLICT (workspace_id,brand_id) DO UPDATE SET postal_address=$3,default_template=$4,updated_by=$5,updated_at=now()`,
        [w, brandId, postal, p.defaultTemplate, t.id],
      );
    } else if (p.action === "untracked") {
      const list = Array.isArray(p.domains) ? p.domains : typeof p.domains === "string" ? p.domains.split(/[\s,]+/) : [];
      const domains = [...new Set(list.map((d) => String(d).trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "")).filter(Boolean))];
      if (domains.length > 50) invalid("List 50 domains at most.");
      for (const d of domains) if (!DOMAIN.test(d)) invalid(`“${d}” isn't a domain (example.com).`);
      await settingsOf(db, w);
      await db.query("UPDATE outbound_settings SET untracked_domains=$2,updated_by=$3,updated_at=now() WHERE workspace_id=$1", [w, domains, t.id]);
    } else invalid("Unknown change.");
    return readEmailSettings(db, w);
  });
}

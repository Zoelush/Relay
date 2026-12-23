import { assert, type Sql } from "./db";
import { featureOn } from "./plans";
import { resolveContact } from "./people";
import { admit, inAudience, liveMessages, outboundOn, prepare, tries, type Live } from "./outbound";
import { personalise, valuesFor } from "./email-campaign";
import { NEWS_REACTIONS, type OutboundDefinition, type PageContext } from "../lib/outbound";
import { normalizeDoc, plainText, type RichDoc } from "../lib/rich-doc";

/**
 * Outbound news items (phase 13, step O6a; docs/OUTBOUND_STEP8.md), behind `outbound_news_v1`.
 *
 * - **Browsing** (`newsFor`, `readNews`): while it's live, a news item is in the News space of
 *   everyone its audience matches (`inAudience`, the one meaning), newest first, always on its live
 *   version. Reading is asked for, not sent, so it needs no subscription and counts against no cap;
 *   it's one row per person and item in `outbound_news_views`, with their reaction. A person is
 *   their contact and everyone merged into it: what a visitor read stays read once they sign in.
 * - **Pushing** (`dueNews`): an item with `push` goes through `admit` when the messenger asks
 *   what's due, as posts do (subscription, caps, quiet hours, once each). Admitted and not yet
 *   read, it's unread: counted on the News tab and kept at the top of Home. Reading it marks its
 *   entry seen.
 */
export const NEWS_FLAG = "outbound_news_v1";
export async function newsOn(db: Sql, w: string) {
  return (await outboundOn(db, w)) && (await featureOn(db, w, NEWS_FLAG));
}

type Session = { identityId: string; brandId: string };
export type NewsSummary = {
  id: string;
  title: string;
  sender: string;
  publishedAt: string;
  excerpt: string;
  unread: boolean;
  reactions: Record<string, number>;
  mine: string | null;
};
export type NewsItem = NewsSummary & { doc: RichDoc };

/** Who's asking: their contact, and everyone merged into them, whose reads and reactions are theirs. */
export type Person = { contactId: string; family: string[] };
const FAMILY = `WITH RECURSIVE family AS (SELECT $2::text AS id UNION SELECT k.id FROM contacts k JOIN family f ON k.merged_into_contact_id=f.id WHERE k.workspace_id=$1) SELECT id FROM family`;
export async function personOf(db: Sql, w: string, identityId: string): Promise<Person | null> {
  const mapping = (await db.query<{ contact_id: string }>("SELECT contact_id FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2", [w, identityId])).rows[0];
  return mapping ? withFamily(db, w, await resolveContact(db, w, mapping.contact_id)) : null;
}
export async function withFamily(db: Sql, w: string, contactId: string): Promise<Person> {
  return { contactId, family: (await db.query<{ id: string }>(FAMILY, [w, contactId])).rows.map((r) => r.id) };
}

/** The live news items this person's audience matches, newest first (50 at most); one of them with `id`. */
async function visible(db: Sql, w: string, contactId: string, now: Date, id?: string) {
  const live = (await liveMessages(db, w, now, id)).filter((m) => m.def.type === "news");
  const out: Live[] = [];
  for (const m of live) if (await inAudience(db, w, m.def, contactId, now.getTime())) out.push(m);
  if (!out.length) return [];
  const first = new Map(
    (
      await db.query<{ message_id: string; at: Date }>("SELECT message_id,min(effective_at) AS at FROM outbound_versions WHERE workspace_id=$1 AND message_id=ANY($2::text[]) GROUP BY message_id", [
        w,
        out.map((m) => m.id),
      ])
    ).rows.map((r) => [r.message_id, new Date(r.at).getTime()]),
  );
  // Published when people could first read it: its first version's time, or its start if that's later.
  return out
    .map((m) => ({ m, at: new Date(Math.max(first.get(m.id) ?? m.effective_at.getTime(), m.def.startAt ? Date.parse(m.def.startAt) : 0)) }))
    .sort((a, b) => b.at.getTime() - a.at.getTime() || a.m.id.localeCompare(b.m.id))
    .slice(0, 50);
}

/** A view's person: whoever its contact was merged into, so a merge doesn't count someone twice. */
const PERSON = "COALESCE(k.merged_into_contact_id,v.contact_id)";
const VIEWS = "outbound_news_views v LEFT JOIN contacts k ON k.workspace_id=v.workspace_id AND k.id=v.contact_id";

/** Each item's reaction counts, and what this person has read and reacted with. */
async function viewsOf(db: Sql, w: string, ids: string[], family: string[]) {
  const counts = new Map<string, Record<string, number>>();
  for (const r of (
    await db.query<{ message_id: string; reaction: string; n: number }>(
      `SELECT v.message_id,v.reaction,count(DISTINCT ${PERSON})::int AS n FROM ${VIEWS} WHERE v.workspace_id=$1 AND v.message_id=ANY($2::text[]) AND v.reaction IS NOT NULL GROUP BY v.message_id,v.reaction`,
      [w, ids],
    )
  ).rows)
    counts.set(r.message_id, { ...(counts.get(r.message_id) ?? {}), [r.reaction]: r.n });
  // Reacted on both sides of a merge: the latest is theirs (sorted last, so it's the one kept).
  const mine = new Map(
    (
      await db.query<{ message_id: string; reaction: string | null }>(
        "SELECT message_id,reaction FROM outbound_news_views WHERE workspace_id=$1 AND message_id=ANY($2::text[]) AND contact_id=ANY($3::text[]) ORDER BY reacted_at NULLS FIRST",
        [w, ids, family],
      )
    ).rows.map((r) => [r.message_id, r.reaction]),
  );
  return { counts, mine, pushed: new Set(await unreadOf(db, w, ids, family)) };
}

/** Of these items, the ones they were notified of and haven't read. */
async function unreadOf(db: Sql, w: string, ids: string[], family: string[]) {
  return (
    await db.query<{ message_id: string }>(
      `SELECT DISTINCT e.message_id FROM outbound_entries e
       WHERE e.workspace_id=$1 AND e.message_id=ANY($2::text[]) AND e.contact_id=ANY($3::text[]) AND e.status='sent' AND e.seen_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM outbound_news_views v WHERE v.workspace_id=e.workspace_id AND v.message_id=e.message_id AND v.contact_id=ANY($3::text[]))`,
      [w, ids, family],
    )
  ).rows.map((r) => r.message_id);
}

/** Personalises items for one person; what's about them and the brand is read once for them all. */
function renderer(db: Sql, w: string, contactId: string, brandId: string) {
  const senders = new Map<string, string>();
  let values: Record<string, string> | undefined;
  return async (def: OutboundDefinition) => {
    const id = def.content.senderId ?? "";
    if (!senders.has(id)) senders.set(id, (await db.query<{ name: string }>("SELECT name FROM teammates WHERE workspace_id=$1 AND id=$2", [w, id])).rows[0]?.name ?? "");
    const sender = senders.get(id)!;
    values ??= await valuesFor(db, w, contactId, (await db.query<{ name: string }>("SELECT name FROM brands WHERE workspace_id=$1 AND id=$2", [w, brandId])).rows[0]?.name ?? "", "");
    try {
      return { doc: personalise(normalizeDoc(def.content.doc, { variables: "email" }), { ...values, "teammate.name": sender }, (href) => href), sender };
    } catch {
      return null;
    }
  };
}

const excerptOf = (doc: RichDoc) => {
  const text = plainText(doc).replace(/\s+/g, " ").trim();
  return text.length > 140 ? text.slice(0, 139).trimEnd() + "…" : text;
};

/** The News space: the items this person can read now, and how many of them are unread. */
export async function newsFor(db: Sql, w: string, session: Session, now = new Date()): Promise<{ items: NewsSummary[]; unread: number }> {
  if (!(await newsOn(db, w))) return { items: [], unread: 0 };
  const person = await personOf(db, w, session.identityId);
  const shown = person ? await visible(db, w, person.contactId, now) : [];
  if (!person || !shown.length) return { items: [], unread: 0 };
  const { counts, mine, pushed } = await viewsOf(
    db,
    w,
    shown.map((x) => x.m.id),
    person.family,
  );
  const render = renderer(db, w, person.contactId, session.brandId);
  const items: NewsSummary[] = [];
  for (const { m, at } of shown) {
    const r = await render(m.def);
    if (!r) continue;
    items.push({
      id: m.id,
      title: m.def.content.title ?? "",
      sender: r.sender,
      publishedAt: at.toISOString(),
      excerpt: excerptOf(r.doc),
      unread: pushed.has(m.id),
      reactions: counts.get(m.id) ?? {},
      mine: mine.get(m.id) ?? null,
    });
  }
  return { items, unread: items.filter((x) => x.unread).length };
}

/** The item this person's audience can read, or a 404 (another workspace's, not live, or not theirs). */
async function readable(db: Sql, w: string, session: Session, id: string, now: Date) {
  assert(await newsOn(db, w), "OUTBOUND_NOT_FOUND", "That news item isn't available.", 404);
  const person = await personOf(db, w, session.identityId);
  const found = person ? (await visible(db, w, person.contactId, now, id))[0] : undefined;
  assert(person && found, "OUTBOUND_NOT_FOUND", "That news item isn't available.", 404);
  return { person: person!, ...found! };
}

/** Their one view of an item: their own row, or one from before they were merged; made if there's none. */
async function viewed(db: Sql, w: string, id: string, person: Person, now: Date) {
  const theirs = (
    await db.query<{ contact_id: string }>("SELECT contact_id FROM outbound_news_views WHERE workspace_id=$1 AND message_id=$2 AND contact_id=ANY($3::text[]) ORDER BY contact_id=$4 DESC,read_at LIMIT 1", [
      w,
      id,
      person.family,
      person.contactId,
    ])
  ).rows[0]?.contact_id;
  if (!theirs)
    await db.query("INSERT INTO outbound_news_views(workspace_id,message_id,contact_id,read_at) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING", [w, id, person.contactId, now.toISOString()]);
  await db.query("UPDATE outbound_entries SET seen_at=$4 WHERE workspace_id=$1 AND message_id=$2 AND contact_id=ANY($3::text[]) AND status='sent' AND seen_at IS NULL", [
    w,
    id,
    person.family,
    now.toISOString(),
  ]);
  return theirs ?? person.contactId;
}

async function item(db: Sql, w: string, session: Session, person: Person, m: Live, at: Date): Promise<NewsItem> {
  const r = await renderer(db, w, person.contactId, session.brandId)(m.def);
  assert(r, "OUTBOUND_GONE", "That news item can't be shown.", 409);
  const { counts, mine } = await viewsOf(db, w, [m.id], person.family);
  return {
    id: m.id,
    title: m.def.content.title ?? "",
    sender: r!.sender,
    publishedAt: at.toISOString(),
    excerpt: excerptOf(r!.doc),
    unread: false,
    reactions: counts.get(m.id) ?? {},
    mine: mine.get(m.id) ?? null,
    doc: r!.doc,
  };
}

/** Open an item: recorded as read (once), and a pushed entry marked seen. */
export async function readNews(db: Sql, w: string, session: Session, id: string, now = new Date()): Promise<NewsItem> {
  const { person, m, at } = await readable(db, w, session, id, now);
  await viewed(db, w, m.id, person, now);
  return item(db, w, session, person, m, at);
}

/** React to an item with one of the five emoji, or take a reaction back (`null`). Reacting reads it. */
export async function reactToNews(db: Sql, w: string, session: Session, id: string, reaction: unknown, now = new Date()): Promise<NewsItem> {
  assert(reaction === null || (NEWS_REACTIONS as readonly unknown[]).includes(reaction), "INVALID_REACTION", `React with ${NEWS_REACTIONS.join(" ")}, or take it back.`, 400);
  const { person, m, at } = await readable(db, w, session, id, now);
  const row = await viewed(db, w, m.id, person, now);
  // One reaction a person: any other view of theirs (from before a merge) gives its own up.
  await db.query(
    `UPDATE outbound_news_views SET reaction=CASE WHEN contact_id=$4 THEN $5::text END,reacted_at=CASE WHEN contact_id=$4 AND $5::text IS NOT NULL THEN $6::timestamptz END
     WHERE workspace_id=$1 AND message_id=$2 AND contact_id=ANY($3::text[])`,
    [w, m.id, person.family, row, reaction, now.toISOString()],
  );
  return item(db, w, session, person, m, at);
}

/**
 * Pushed items newly due for this person: each through `admit` (its subscription type, caps,
 * quiet hours, once). Nobody is pushed an item they've already read, or were pushed before they were
 * merged. The messenger doesn't open: it counts them on the News tab and shows them at the top of Home.
 */
export async function dueNews(db: Sql, w: string, session: Session, ctx: Omit<PageContext, "openConversation">, now = new Date()): Promise<{ pushed: number; unread: number }> {
  if (!(await featureOn(db, w, NEWS_FLAG))) return { pushed: 0, unread: 0 };
  const p = await prepare(db, w, session.identityId, "news", ctx, now);
  if (!p) return { pushed: 0, unread: 0 };
  const { family } = await withFamily(db, w, p.contactId);
  const ids = p.live.map((m) => m.id);
  const had = new Set(
    (
      await db.query<{ message_id: string }>(
        `SELECT message_id FROM outbound_news_views WHERE workspace_id=$1 AND message_id=ANY($2::text[]) AND contact_id=ANY($3::text[])
         UNION SELECT message_id FROM outbound_entries WHERE workspace_id=$1 AND message_id=ANY($2::text[]) AND contact_id=ANY($3::text[]) AND status='sent'`,
        [w, ids, family],
      )
    ).rows.map((r) => r.message_id),
  );
  let pushed = 0;
  for (const t of await tries(db, w, p.contactId, p.live, now)) {
    if (!t.def.content.push || had.has(t.m.id)) continue;
    const r = await admit(db, w, t.m, t.def, t.version, p.contactId, t.key, async () => ({ channel: "in_app", conversationId: null, partId: null }), now, t.occurrence);
    if (r.status === "sent") pushed++;
  }
  // Unread, for the launcher's badge: only what News lists for them now, so opening it can clear it.
  let unread = 0;
  for (const id of await unreadOf(db, w, ids, family)) if (await inAudience(db, w, p.live.find((m) => m.id === id)!.def, p.contactId, now.getTime())) unread++;
  return { pushed, unread };
}

/** O6a: the editor's numbers for a news item: who read it, and its reactions by emoji. */
export async function newsStats(db: Sql, w: string, messageId: string) {
  const r = (
    await db.query<{ reaction: string | null; n: number }>(
      `SELECT v.reaction,count(DISTINCT ${PERSON})::int AS n FROM ${VIEWS} WHERE v.workspace_id=$1 AND v.message_id=$2 GROUP BY GROUPING SETS ((v.reaction),()) ORDER BY GROUPING(v.reaction)`,
      [w, messageId],
    )
  ).rows;
  // The last row is the total: everyone who read it, with or without a reaction.
  const read = r.pop()?.n ?? 0;
  const reactions: Record<string, number> = {};
  for (const x of r) if (x.reaction) reactions[x.reaction] = x.n;
  return { read, reactions };
}

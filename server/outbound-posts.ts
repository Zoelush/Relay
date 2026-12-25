import { assert, DomainError, once, type Sql } from "./db";
import { featureOn } from "./plans";
import { resolveContact } from "./people";
import { admit, managed, outboundOn, prepare, readOutboundMessage, tries, versionOf } from "./outbound";
import { personalise, valuesFor } from "./email-campaign";
import { sendTimeMatches, type OutboundDefinition, type PageContext } from "../lib/outbound";
import { normalizeDoc, plainText, type RichDoc } from "../lib/rich-doc";
import { CsvError, headerKey, parseCsv } from "../lib/csv";

/**
 * Outbound posts and lists (phase 13, step O4b; docs/OUTBOUND_STEP5.md).
 *
 * - **Posts** (`outbound_post_v1`) are in-app, like chats and banners: when the messenger asks
 *   what's due (`duePost`), a new one goes through `admit` and the messenger opens on it. Once shown
 *   it stays a card at the top of Home (`postsFor`) until dismissed or no longer live; it's counted
 *   once. A reply (`postReply`) makes the conversation, starting with the post as its sender's
 *   message, then the customer's reply through the one reply command.
 * - **Lists** are a CSV of people for one message's audience (`audience.listId`), matched to people
 *   already in Relay (verified email, then any email, then user id) and never creating anyone. A
 *   list is never edited: uploading again makes a new one, so a version keeps its own. Rows that
 *   matched nobody are given back once (to download) and never stored.
 */
export const POST_FLAG = "outbound_post_v1";
export async function postsOn(db: Sql, w: string) {
  return (await outboundOn(db, w)) && (await featureOn(db, w, POST_FLAG));
}

/* ------------------------------------------------------------------------------------------ */
/* Posts in the messenger                                                                      */

export type ShownPost = { entryId: string; title: string; sender: string; doc: RichDoc; text: string; conversationId: string | null };
async function shownPost(db: Sql, w: string, entryId: string, contactId: string, brandId: string, def: OutboundDefinition, conversationId: string | null): Promise<ShownPost | null> {
  const sender = (await db.query<{ name: string }>("SELECT name FROM teammates WHERE workspace_id=$1 AND id=$2", [w, def.content.senderId])).rows[0];
  const brand = (await db.query<{ name: string }>("SELECT name FROM brands WHERE workspace_id=$1 AND id=$2", [w, brandId])).rows[0];
  let doc: RichDoc;
  try {
    doc = personalise(normalizeDoc(def.content.doc, { variables: "email" }), await valuesFor(db, w, contactId, brand?.name ?? "", sender?.name ?? ""), (href) => href);
  } catch {
    return null;
  }
  return { entryId, title: def.content.title ?? "", sender: sender?.name ?? "", doc, text: plainText(doc), conversationId };
}

/** A post newly due on this page (at most one): admitted now, and the messenger opens on it. */
export async function duePost(db: Sql, w: string, session: { identityId: string; brandId: string }, ctx: Omit<PageContext, "openConversation">, now = new Date()): Promise<{ entryId: string }[]> {
  if (!(await featureOn(db, w, POST_FLAG))) return [];
  const p = await prepare(db, w, session.identityId, "post", ctx, now);
  if (!p) return [];
  for (const t of await tries(db, w, p.contactId, p.live, now)) {
    if (!sendTimeMatches(t.def.audience.sendTime, p.page)) continue;
    const r = await admit(db, w, t.m, t.def, t.version, p.contactId, t.key, async () => ({ channel: "in_app", conversationId: null, partId: null }), now, t.occurrence);
    if (r.status === "sent") {
      // Seen as it opens: the messenger shows it at once.
      await db.query("UPDATE outbound_entries SET seen_at=$3 WHERE workspace_id=$1 AND id=$2", [w, r.entryId, now.toISOString()]);
      return [{ entryId: r.entryId! }];
    }
  }
  return [];
}

/** The posts shown to this person and not dismissed, while they're live: newest first, for Home. */
export async function postsFor(db: Sql, w: string, session: { identityId: string; brandId: string }): Promise<ShownPost[]> {
  if (!(await featureOn(db, w, POST_FLAG)) || !(await outboundOn(db, w))) return [];
  const mapping = (await db.query<{ contact_id: string }>("SELECT contact_id FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2", [w, session.identityId])).rows[0];
  if (!mapping) return [];
  const contactId = await resolveContact(db, w, mapping.contact_id);
  const rows = (
    await db.query<{ id: string; message_id: string; version: number; variant: string; conversation_id: string | null }>(
      `SELECT e.id,e.message_id,e.version,e.variant,e.conversation_id FROM outbound_entries e JOIN outbound_messages m ON m.workspace_id=e.workspace_id AND m.id=e.message_id
       WHERE e.workspace_id=$1 AND e.contact_id=$2 AND e.status='sent' AND e.dismissed_at IS NULL AND m.type='post' AND m.state='live'
       ORDER BY e.entered_at DESC,e.id LIMIT 5`,
      [w, contactId],
    )
  ).rows;
  const out: ShownPost[] = [];
  for (const e of rows) {
    const def = await versionOf(db, w, e.message_id, e.version, e.variant);
    const shown = def && (await shownPost(db, w, e.id, contactId, session.brandId, def, e.conversation_id));
    if (shown) out.push(shown);
  }
  return out;
}

/**
 * A reply to a post: the conversation is made the first time (closed, from the post's sender, with
 * the post as its first message, personalised), then the reply goes through the one reply command,
 * which opens it for the team and marks the entry replied. Only the person's own entries.
 */
export async function postReply(db: Sql, w: string, actor: { type: "contact"; identityId: string; brandId: string; verified: boolean; originTimezone?: string | null }, key: string, entryId: string, text: string) {
  assert(typeof text === "string" && text.trim() && text.length <= 5000, "INVALID_REPLY", "Write your reply (5,000 characters at most).", 400);
  const mapping = (await db.query<{ contact_id: string }>("SELECT contact_id FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2", [w, actor.identityId])).rows[0];
  const contactId = mapping ? await resolveContact(db, w, mapping.contact_id) : "";
  const e = (
    await db.query<{ id: string; message_id: string; version: number; variant: string; conversation_id: string | null }>(
      `SELECT e.id,e.message_id,e.version,e.variant,e.conversation_id FROM outbound_entries e JOIN outbound_messages m ON m.workspace_id=e.workspace_id AND m.id=e.message_id
       WHERE e.workspace_id=$1 AND e.id=$2 AND e.contact_id=$3 AND e.status='sent' AND m.type='post' FOR UPDATE OF e`,
      [w, entryId, contactId],
    )
  ).rows[0];
  assert(e, "OUTBOUND_NOT_FOUND", "That post isn't yours.", 404);
  let conversationId = e.conversation_id;
  if (!conversationId) {
    const def = await versionOf(db, w, e.message_id, e.version, e.variant);
    const sender = def && (await db.query<{ id: string; name: string }>("SELECT id,name FROM teammates WHERE workspace_id=$1 AND id=$2", [w, def.content.senderId])).rows[0];
    const shown = def && (await shownPost(db, w, e.id, contactId, actor.brandId, def, null));
    if (!def || !sender || !shown) throw new DomainError("OUTBOUND_GONE", "That post can't be answered any more.", 409);
    conversationId = crypto.randomUUID();
    const c = (
      await db.query(
        `INSERT INTO conversations(workspace_id,id,brand_id,primary_identity_id,token_hash,name,email,title,channel,current_channel,status,outbound_message_id,created_at,updated_at)
         VALUES($1,$2,$3,$4,'','Customer','',$5,'messenger','messenger','closed',$6,now(),now()) RETURNING *`,
        [w, conversationId, actor.brandId, actor.identityId, shown.title.slice(0, 70) || "Post", e.message_id],
      )
    ).rows[0];
    const { append } = await import("./conversations");
    await append(db, w, c as never, { type: "teammate", id: sender.id, name: sender.name }, "teammate_reply", shown.text, {
      doc: shown.doc,
      outbound: { messageId: e.message_id, version: e.version, entryId: e.id },
      post: { title: shown.title },
    });
    await db.query("UPDATE outbound_entries SET conversation_id=$3 WHERE workspace_id=$1 AND id=$2", [w, e.id, conversationId]);
  }
  const { command } = await import("./conversations");
  await command(db, w, actor as never, key, { action: "reply", conversationId, text } as never);
  return { conversationId };
}

/* ------------------------------------------------------------------------------------------ */
/* Lists (a CSV of people, for any message)                                                    */

export const LIST_BYTES = 2_000_000;
export const LIST_ROWS = 20_000;
const LIST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A message's list, for the editor. */
export async function listOf(db: Sql, w: string, messageId: string, listId: string | null | undefined) {
  if (!listId || !LIST_ID.test(listId)) return null;
  const l = (
    await db.query<{ id: string; file_name: string; row_count: number; matched: number; created_at: Date }>(
      "SELECT id,file_name,row_count,matched,created_at FROM outbound_lists WHERE workspace_id=$1 AND id=$2 AND message_id=$3",
      [w, listId, messageId],
    )
  ).rows[0];
  if (!l) return null;
  const now = (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM outbound_list_members WHERE workspace_id=$1 AND list_id=$2", [w, l.id])).rows[0].n;
  return { id: l.id, fileName: l.file_name, rows: l.row_count, matched: l.matched, people: now, uploadedAt: new Date(l.created_at).toISOString() };
}

/** Match the CSV's rows to people: by verified email, then any email, then user id. Returns each row's contact (or null). */
async function matchRows(db: Sql, w: string, rows: { email: string; userId: string }[]) {
  const emails = [...new Set(rows.map((r) => r.email).filter(Boolean))];
  const userIds = [...new Set(rows.map((r) => r.userId).filter(Boolean))];
  const byEmail = new Map<string, string>();
  if (emails.length)
    for (const r of (
      await db.query<{ email: string; contact_id: string }>(
        "SELECT lower(email) AS email,contact_id FROM contact_emails WHERE workspace_id=$1 AND lower(email)=ANY($2::text[]) ORDER BY verified DESC,contact_id",
        [w, emails],
      )
    ).rows)
      if (!byEmail.has(r.email)) byEmail.set(r.email, r.contact_id);
  const byUser = new Map<string, string>();
  if (userIds.length)
    for (const r of (await db.query<{ external_id: string; id: string }>("SELECT external_id,id FROM contacts WHERE workspace_id=$1 AND external_id=ANY($2::text[])", [w, userIds])).rows)
      byUser.set(r.external_id, r.id);
  const found = rows.map((r) => (r.email && byEmail.get(r.email)) || (r.userId && byUser.get(r.userId)) || null);
  // Each person as who they are now: only those merged into someone need resolving (one query finds them).
  const survivors = new Map<string, string>();
  const ids = [...new Set(found.filter((x): x is string => !!x))];
  if (ids.length)
    for (const r of (await db.query<{ id: string }>("SELECT id FROM contacts WHERE workspace_id=$1 AND id=ANY($2::text[]) AND merged_into_contact_id IS NOT NULL", [w, ids])).rows)
      survivors.set(r.id, await resolveContact(db, w, r.id));
  return found.map((x) => (x ? (survivors.get(x) ?? x) : null));
}

/**
 * `outbound-list` (managers): upload a CSV as a message's list. The message's draft then names it;
 * publishing makes it part of that version. Returns the message, how many rows matched, and the
 * rows that matched nobody (with the header), to download; those are never stored.
 */
export async function uploadList(db: Sql, w: string, principal: string, key: string, p: Record<string, unknown>) {
  const t = await managed(db, w, principal);
  const invalid = (m: string): never => {
    throw new DomainError("INVALID_LIST", m, 400);
  };
  const id = String(p.id ?? "");
  const csv = typeof p.csv === "string" ? p.csv : "";
  const fileName = (typeof p.fileName === "string" ? p.fileName : "").replace(/[\r\n\t]/g, " ").slice(0, 200);
  if (!csv.trim()) invalid("Choose a CSV file with a header row.");
  if (new TextEncoder().encode(csv).length > LIST_BYTES) invalid("Upload 2 MB at most.");
  let table: string[][];
  try {
    table = parseCsv(csv);
  } catch (e) {
    if (e instanceof CsvError) invalid(e.message);
    throw e;
  }
  const header = table[0] ?? [];
  const keys = header.map(headerKey);
  const emailAt = keys.indexOf("email");
  const userAt = keys.indexOf("user_id");
  if (emailAt < 0 && userAt < 0) invalid("The first row names its columns: include one called email or user_id.");
  const data = table.slice(1);
  if (!data.length) invalid("The file has a header row but no people.");
  if (data.length > LIST_ROWS) invalid(`Upload ${LIST_ROWS.toLocaleString("en")} rows at most.`);
  const result = await once(db, w, "outbound-list:" + principal, key, { id, csv, fileName }, async () => {
    const m = (await db.query<{ state: string; draft: OutboundDefinition }>("SELECT state,draft FROM outbound_messages WHERE workspace_id=$1 AND id=$2", [w, id])).rows[0];
    assert(m, "OUTBOUND_NOT_FOUND", "That message doesn't exist.", 404);
    if (m.state === "archived") invalid("An archived message can't be changed.");
    const rows = data.map((r) => ({ email: emailAt >= 0 ? (r[emailAt] ?? "").trim().toLowerCase() : "", userId: userAt >= 0 ? (r[userAt] ?? "").trim() : "" }));
    const matched = await matchRows(db, w, rows);
    const listId = crypto.randomUUID();
    const people = [...new Set(matched.filter((x): x is string => !!x))];
    await db.query("INSERT INTO outbound_lists(workspace_id,id,message_id,file_name,row_count,matched,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)", [
      w,
      listId,
      id,
      fileName,
      rows.length,
      matched.filter(Boolean).length,
      t.id,
    ]);
    for (let i = 0; i < people.length; i += 1000)
      await db.query("INSERT INTO outbound_list_members(workspace_id,list_id,contact_id) SELECT $1,$2,unnest($3::text[]) ON CONFLICT DO NOTHING", [w, listId, people.slice(i, i + 1000)]);
    const draft = { ...m.draft, audience: { ...m.draft.audience, listId } };
    await db.query("UPDATE outbound_messages SET draft=$3,draft_revision=draft_revision+1,draft_by=$4,updated_by=$4,updated_at=now() WHERE workspace_id=$1 AND id=$2", [w, id, JSON.stringify(draft), t.id]);
    // Only positions are kept with the receipt: the unmatched rows themselves are read from the upload.
    return { listId, rows: rows.length, matched: matched.filter(Boolean).length, unmatched: matched.flatMap((x, i) => (x ? [] : [i])) };
  });
  return {
    ...(await readOutboundMessage(db, w, principal, id)),
    upload: { listId: result.listId, rows: result.rows, matched: result.matched, header, unmatched: result.unmatched.slice(0, LIST_ROWS).map((i) => data[i]) },
  };
}

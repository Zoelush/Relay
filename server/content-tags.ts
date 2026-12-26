import { assert, DomainError, once, type Sql } from "./db";
import { authorize } from "./policy";
import { requireKnowledge } from "./knowledge";
import { outboundOn } from "./outbound";

/**
 * Tags on articles and outbound messages (docs/PEOPLE_STEP10.md, phase 01 P4c), from the same tags
 * as conversations and people.
 *
 * - Only articles and internal articles take tags (decision 28); snippets, files and synced pages don't.
 * - A tag belongs to the item, not a version (decision 30): it applies at once and is never drafted or
 *   published, so tagging changes nothing customers see.
 * - Teammates tag in the article editor (`knowledge.manage`) and the outbound editor
 *   (`workspace.manage`, as Outbound is). The API tags articles (decision 29).
 * - As elsewhere, an archived tag stays where it is and can be taken off, but isn't put on again.
 *
 * This module is the only writer of `article_tags` and `outbound_message_tags`; a test fails on
 * another.
 */
export type ContentTag = { id: string; name: string; archived: boolean };
const TAGGABLE = ["article", "internal_article"];

async function tagFor(db: Sql, w: string, tagId: string, adding: boolean) {
  const tag = (await db.query<{ archived: boolean }>("SELECT archived_at IS NOT NULL AS archived FROM tags WHERE workspace_id=$1 AND id=$2", [w, tagId])).rows[0];
  assert(tag, "NOT_FOUND", "No such tag.", 404);
  if (adding && tag.archived) throw new DomainError("TAG_ARCHIVED", "That tag is archived, so it isn't added any more.", 400, { field: "tag_id" });
}

async function taggableArticle(db: Sql, w: string, recordId: string) {
  const r = (await db.query<{ source: string }>("SELECT source FROM knowledge_records WHERE workspace_id=$1 AND id=$2", [w, recordId])).rows[0];
  assert(r, "NOT_FOUND", "No such article.", 404);
  if (!TAGGABLE.includes(r.source)) throw new DomainError("NOT_TAGGABLE", "Only articles and internal articles take tags.", 400);
}

/** An article (or internal article) tagged; again is fine: who added it first stays. */
export async function tagArticle(db: Sql, w: string, recordId: string, tagId: string, source: "api" | "teammate", by: string) {
  await tagFor(db, w, tagId, true);
  await taggableArticle(db, w, recordId);
  await db.query("INSERT INTO article_tags(workspace_id,record_id,tag_id,source,created_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [w, recordId, tagId, source, by]);
}
/** A tag taken off an article. */
export async function untagArticle(db: Sql, w: string, recordId: string, tagId: string) {
  await tagFor(db, w, tagId, false);
  const gone = (await db.query("DELETE FROM article_tags WHERE workspace_id=$1 AND record_id=$2 AND tag_id=$3 RETURNING tag_id", [w, recordId, tagId])).rows.length;
  assert(gone, "NOT_FOUND", "That article doesn't have that tag.", 404);
}

/** An outbound message tagged. */
export async function tagOutbound(db: Sql, w: string, messageId: string, tagId: string, by: string) {
  await tagFor(db, w, tagId, true);
  assert((await db.query("SELECT 1 FROM outbound_messages WHERE workspace_id=$1 AND id=$2 AND series_id IS NULL AND workflow_id IS NULL", [w, messageId])).rows.length, "OUTBOUND_NOT_FOUND", "That message isn't available.", 404);
  await db.query("INSERT INTO outbound_message_tags(workspace_id,message_id,tag_id,created_by) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING", [w, messageId, tagId, by]);
}
/** A tag taken off an outbound message. */
export async function untagOutbound(db: Sql, w: string, messageId: string, tagId: string) {
  await tagFor(db, w, tagId, false);
  const gone = (await db.query("DELETE FROM outbound_message_tags WHERE workspace_id=$1 AND message_id=$2 AND tag_id=$3 RETURNING tag_id", [w, messageId, tagId])).rows.length;
  assert(gone, "NOT_FOUND", "That message doesn't have that tag.", 404);
}

/** Each item's tags, archived ones marked, for several at once. */
async function tagsOf(db: Sql, w: string, table: "article_tags" | "outbound_message_tags", column: string, ids: string[]) {
  const rows = (
    await db.query<{ owner: string } & ContentTag>(
      `SELECT x.${column} AS owner,t.id,t.name,t.archived_at IS NOT NULL AS archived FROM ${table} x JOIN tags t ON t.workspace_id=x.workspace_id AND t.id=x.tag_id
       WHERE x.workspace_id=$1 AND x.${column}=ANY($2::text[]) ORDER BY lower(t.name),t.id`,
      [w, ids],
    )
  ).rows;
  const out: Record<string, ContentTag[]> = Object.fromEntries(ids.map((id) => [id, []]));
  for (const r of rows) out[r.owner].push({ id: r.id, name: r.name, archived: r.archived });
  return out;
}
export const articleTagsOf = (db: Sql, w: string, ids: string[]) => tagsOf(db, w, "article_tags", "record_id", ids);
export const outboundTagsOf = (db: Sql, w: string, ids: string[]) => tagsOf(db, w, "outbound_message_tags", "message_id", ids);

/** The tags a teammate can put on something (archived ones left out). */
export async function tagChoices(db: Sql, w: string) {
  return (await db.query<{ id: string; name: string }>("SELECT id,name FROM tags WHERE workspace_id=$1 AND archived_at IS NULL ORDER BY lower(name),id", [w])).rows;
}

/**
 * A teammate tags an article (`kind: "article"`, needs `knowledge.manage`) or an outbound message
 * (`kind: "outbound"`, needs `workspace.manage`), or takes a tag off; returns that item's tags.
 */
export async function changeContentTags(db: Sql, w: string, principal: string, key: string, p: Record<string, unknown>) {
  const kind = p.kind === "outbound" ? "outbound" : p.kind === "article" ? "article" : null;
  if (!kind) throw new DomainError("INVALID_REQUEST", "Choose an article or an outbound message.", 400);
  const t = await authorize(db, w, principal, kind === "article" ? "knowledge.manage" : "workspace.manage");
  if (kind === "article") await requireKnowledge(db, w);
  else assert(await outboundOn(db, w), "OUTBOUND_DISABLED", "Outbound is not enabled for this workspace.", 404);
  return once(db, w, "content-tags:" + principal, key, p, async () => {
    const id = String(p.id ?? ""),
      tagId = String(p.tagId ?? "");
    if (p.action !== "add" && p.action !== "remove") throw new DomainError("INVALID_REQUEST", "Choose add or remove.", 400);
    if (kind === "article") {
      if (p.action === "add") await tagArticle(db, w, id, tagId, "teammate", t.id);
      else await untagArticle(db, w, id, tagId);
      return { tags: (await articleTagsOf(db, w, [id]))[id] };
    }
    if (p.action === "add") await tagOutbound(db, w, id, tagId, t.id);
    else await untagOutbound(db, w, id, tagId);
    return { tags: (await outboundTagsOf(db, w, [id]))[id] };
  });
}

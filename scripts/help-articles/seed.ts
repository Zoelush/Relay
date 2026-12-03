/**
 * Seeds the help articles about Relay (docs/HELP_ARTICLES.md) into a local workspace's "Relay
 * Help" center, with their illustrations. Loopback-only: the local relay calls it for the demo
 * workspace when `helpArticles` is on (the dev command turns it on; tests leave it off).
 *
 * Rows are added once, with fixed ids, so a restart never duplicates anything or undoes a
 * teammate's edits. Local file storage is in memory, so the illustrations' bytes are put back on
 * every start, and the images keep loading after a restart.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { slugify } from "../../lib/help-paths";
import { normalizeDoc, plainText, type RichDoc } from "../../lib/rich-doc";
import type { AttachmentStorage } from "../../server/attachments";
import type { Sql } from "../../server/db";
import { ARTICLES, COLLECTIONS, type CollectionKey } from "./articles";
import type { Block } from "./doc";

export const MEDIA_DIR = resolve(import.meta.dirname, "media");
/** The demo help center and its "Getting started" collection, both from the dev command's seed. */
export const CENTER_ID = "00000000-0000-4000-8000-00000000c001";
const GETTING_STARTED = "00000000-0000-4000-8000-00000000c101";
const OWNER = "owner";

const hex = (n: number, width: number) => n.toString(16).padStart(width, "0");
/** Article n (from 1): …0000000b00nn. */
export const articleId = (n: number) => `00000000-0000-4000-8000-0000000b${hex(n, 4)}`;
/** Image i (from 1) of article n: …0000000ennii. Each use of a picture is its own file. */
export const imageId = (n: number, i: number) =>
  `00000000-0000-4000-8000-0000000e${hex(n, 2)}${hex(i, 2)}`;
/** The new collections (all but Getting started): …0000000c02nn. */
const collectionId = (key: CollectionKey) =>
  key === "start"
    ? GETTING_STARTED
    : `00000000-0000-4000-8000-0000000c${hex(200 + COLLECTIONS.findIndex((c) => c.key === key), 4)}`;
const mediaKey = (w: string, scene: string) => `${w}/knowledge/help-articles/${scene}/clean`;

type Seeded = {
  id: string;
  key: string;
  title: string;
  collection: CollectionKey;
  body: RichDoc;
  images: { id: string; scene: string; size: number }[];
};

/**
 * Every article as it will be stored: images point at their file ids, article links at record
 * ids, and the document has passed the same check as one a teammate publishes.
 */
export function seededArticles(): Seeded[] {
  const ids = new Map(ARTICLES.map((a, i) => [a.key, articleId(i + 1)]));
  return ARTICLES.map((a, i) => {
    const images: Seeded["images"] = [];
    const resolveBlock = (node: unknown): unknown => {
      if (Array.isArray(node)) return node.map(resolveBlock);
      if (!node || typeof node !== "object") return node;
      const n = node as Record<string, unknown>;
      if (n.type === "image") {
        const { scene, alt } = n.attrs as { scene: string; alt: string };
        const id = imageId(i + 1, images.length + 1);
        images.push({ id, scene, size: mediaBytes(scene).length });
        return { type: "image", attrs: { attachmentId: id, alt } };
      }
      if (n.type === "articleLink") {
        const key = (n.attrs as { key: string }).key;
        const recordId = ids.get(key);
        if (!recordId) throw new Error(`"${a.title}" links to an unknown article: ${key}`);
        return { type: "articleLink", attrs: { recordId } };
      }
      return Object.fromEntries(Object.entries(n).map(([k, v]) => [k, resolveBlock(v)]));
    };
    const doc = { type: "doc", content: resolveBlock(a.body as Block[]) };
    return {
      id: articleId(i + 1),
      key: a.key,
      title: a.title,
      collection: a.collection,
      body: normalizeDoc(doc, { article: true }),
      images,
    };
  });
}

const media = new Map<string, Buffer>();
/** An illustration's bytes, read once from `media/`. */
export function mediaBytes(scene: string) {
  let bytes = media.get(scene);
  if (!bytes) {
    bytes = readFileSync(resolve(MEDIA_DIR, scene + ".webp"));
    media.set(scene, bytes);
  }
  return bytes;
}

export async function seedHelpArticles(sql: Sql, w: string, storage: AttachmentStorage) {
  const articles = seededArticles();

  // The illustrations' bytes, on every start (storage is in memory).
  const scenes = new Set(articles.flatMap((a) => a.images.map((m) => m.scene)));
  for (const scene of scenes)
    await storage.putClean(mediaKey(w, scene), mediaBytes(scene), "image/webp", scene + ".webp");

  // The collections. Getting started already exists; the others are added once, after the
  // dev command's own collections.
  for (const [i, c] of COLLECTIONS.entries()) {
    const position = 10 + i;
    if (c.key === "start") continue;
    const id = collectionId(c.key);
    const added = await sql.query(
      `INSERT INTO help_nodes(workspace_id,id,center_id,kind,parent_id,position,icon)
      VALUES($1,$2,$3,'collection',NULL,$4,$5) ON CONFLICT DO NOTHING RETURNING id`,
      [w, id, CENTER_ID, position, c.icon],
    );
    if (added.rows.length)
      await sql.query(
        `INSERT INTO help_node_locales(workspace_id,node_id,center_id,kind,locale,name,description,slug)
        VALUES($1,$2,$3,'collection','en',$4,$5,$6)`,
        [w, id, CENTER_ID, c.name, c.description, slugify(c.name)],
      );
  }

  // The articles, each published once with its images and its place in a collection.
  const positions = new Map<CollectionKey, number>();
  for (const a of articles) {
    const position = positions.get(a.collection) ?? 0;
    positions.set(a.collection, position + 1);
    const added = await sql.query(
      `INSERT INTO knowledge_records(workspace_id,id,source,owner_id,audience,for_ai,for_help_center,for_inbox)
      VALUES($1,$2,'article',$3,'public',true,true,true) ON CONFLICT DO NOTHING RETURNING id`,
      [w, a.id, OWNER],
    );
    if (!added.rows.length) continue;
    const body = JSON.stringify(a.body);
    for (const m of a.images)
      await sql.query(
        `INSERT INTO knowledge_files(workspace_id,id,purpose,record_id,locale,version,name,size,mime,object_key,clean_key,checksum,status,uploaded_by,ready_at)
        VALUES($1,$2,'article_image',$3,'en',1,$4,$5,'image/webp',$6,$7,'seed','ready',$8,now())`,
        [w, m.id, a.id, m.scene + ".webp", m.size, `${w}/knowledge/${m.id}/quarantine`, mediaKey(w, m.scene), OWNER],
      );
    await sql.query(
      `INSERT INTO knowledge_locales(workspace_id,record_id,locale,status,draft_title,draft_body,draft_updated_by,published_title,published_body,published_text,published_revision,published_at,published_by,slug)
      VALUES($1,$2,'en','published',$3,$4,$5,$3,$4,$6,1,now(),$5,$7)`,
      [w, a.id, a.title, body, OWNER, plainText(a.body), a.key],
    );
    await sql.query(
      "INSERT INTO knowledge_revisions(workspace_id,record_id,locale,revision,title,body,created_by) VALUES($1,$2,'en',1,$3,$4,$5)",
      [w, a.id, a.title, body, OWNER],
    );
    await sql.query(
      "INSERT INTO help_placements(workspace_id,node_id,record_id,position) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
      [w, collectionId(a.collection), a.id, position],
    );
  }
}

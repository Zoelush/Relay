/**
 * The help articles about Relay (docs/HELP_ARTICLES.md): every article is a valid published
 * document, every illustration exists and is one the knowledge store accepts, links resolve, and
 * the seed adds its rows once, only to the demo workspace.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { startLocalRelay } from "../scripts/local-relay";
import { ARTICLES, COLLECTIONS } from "../scripts/help-articles/articles";
import { MEDIA_DIR, mediaBytes, seedHelpArticles, seededArticles } from "../scripts/help-articles/seed";
import { SCENES } from "../scripts/help-articles/scenes";
import { tenant } from "../server/db";
import { MAX_IMAGE_BYTES } from "../server/knowledge-extract";
import { imageIds, normalizeDoc, plainText } from "../lib/rich-doc";

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

test("help articles: at least ten, each a valid article with its pictures described, placed in a collection", () => {
  const articles = seededArticles();
  assert(articles.length >= 10, "at least ten articles");
  assert.equal(new Set(articles.map((a) => a.id)).size, articles.length, "unique ids");
  assert.equal(new Set(articles.map((a) => a.key)).size, articles.length, "unique addresses");
  for (const a of articles) {
    assert.match(a.key, SLUG, a.title);
    assert(a.key.length <= 80, a.title);
    // Already normalised: checking it again changes nothing.
    assert.deepEqual(normalizeDoc(a.body, { article: true }), a.body, a.title);
    assert(plainText(a.body).length > 1500, `"${a.title}" is a full article`);
    assert(a.images.length >= 2, `"${a.title}" is illustrated`);
    assert.deepEqual(imageIds(a.body), a.images.map((m) => m.id), a.title);
    assert(COLLECTIONS.some((c) => c.key === a.collection), a.title);
  }
  for (const c of COLLECTIONS)
    assert(ARTICLES.some((a) => a.collection === c.key), `${c.name} has an article`);
  const files = articles.flatMap((a) => a.images.map((m) => m.id));
  assert.equal(new Set(files).size, files.length, "each use of a picture is its own file");
});

test("help articles: links to other articles point at articles in the set", () => {
  const ids = new Set(seededArticles().map((a) => a.id));
  let links = 0;
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    const n = node as Record<string, unknown>;
    if (n.type === "articleLink") {
      links++;
      assert(ids.has((n.attrs as { recordId: string }).recordId));
    }
    Object.values(n).forEach(walk);
  };
  seededArticles().forEach((a) => walk(a.body));
  assert(links >= 20, "the articles link to each other");
});

test("help articles: every picture is a recorded scene, a real WebP within the image limit, and none is unused", () => {
  const used = new Set(seededArticles().flatMap((a) => a.images.map((m) => m.scene)));
  const scenes = new Set(SCENES.map((s) => s.name));
  for (const name of used) {
    assert(scenes.has(name), `${name} has a scene that records it`);
    const bytes = mediaBytes(name);
    assert.equal(bytes.subarray(0, 4).toString("latin1"), "RIFF", name);
    assert.equal(bytes.subarray(8, 12).toString("latin1"), "WEBP", name);
    assert(bytes.length > 0 && bytes.length <= MAX_IMAGE_BYTES, `${name} is within 5 MB`);
  }
  const files = readdirSync(MEDIA_DIR).filter((f) => f.endsWith(".webp"));
  assert.deepEqual(
    files.map((f) => f.slice(0, -5)).filter((f) => !used.has(f)),
    [],
    "no picture is left unused",
  );
  const total = files.reduce((n, f) => n + mediaBytes(f.slice(0, -5)).length, 0);
  assert(total < 12 * 1024 * 1024, "the pictures stay small enough to ship in the repository");
});

test("help articles: seeded once into the demo workspace's help center, never into another, and seeding again adds nothing", async () => {
  const relay = await startLocalRelay({ apiPort: 8986, hostPort: 8987, helpArticles: true });
  try {
    const count = (w: string) =>
      tenant(relay.db.connect, w, async (q) => {
        const n = async (query: string) =>
          ((await q.query<{ n: number }>(query, [w])).rows[0]).n;
        return {
          records: await n("SELECT count(*)::int AS n FROM knowledge_records WHERE workspace_id=$1"),
          files: await n("SELECT count(*)::int AS n FROM knowledge_files WHERE workspace_id=$1"),
          nodes: await n("SELECT count(*)::int AS n FROM help_nodes WHERE workspace_id=$1"),
          placements: await n("SELECT count(*)::int AS n FROM help_placements WHERE workspace_id=$1"),
          revisions: await n("SELECT count(*)::int AS n FROM knowledge_revisions WHERE workspace_id=$1"),
        };
      });
    const before = await count("demo");
    const articles = seededArticles();
    const published = await tenant(relay.db.connect, "demo", async (q) =>
      (
        await q.query<{ record_id: string; slug: string; status: string }>(
          "SELECT record_id,slug,status FROM knowledge_locales WHERE workspace_id=$1 AND record_id = ANY($2)",
          ["demo", articles.map((a) => a.id)],
        )
      ).rows,
    );
    assert.equal(published.length, articles.length);
    assert(published.every((r) => r.status === "published"));
    // The other workspace has none of them.
    const other = await tenant(relay.db.connect, "other", async (q) =>
      (
        await q.query("SELECT 1 FROM knowledge_records WHERE workspace_id=$1 AND id = ANY($2)", [
          "other",
          articles.map((a) => a.id),
        ])
      ).rows.length,
    );
    assert.equal(other, 0);
    // A second seed (as on a restart) adds nothing.
    await tenant(relay.db.connect, "demo", (q) =>
      seedHelpArticles(q, "demo", relay.env.attachments!),
    );
    assert.deepEqual(await count("demo"), before);
    // Each article is public on the help center, with its first picture.
    const page = await fetch(`${relay.apiOrigin}/help/demo/relay-help/en/articles/${articles[0].key}`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert(html.includes(articles[0].title));
    const src = html.match(/<img[^>]+src="([^"]+)"/)?.[1];
    assert(src, "the article shows its pictures");
    const image = await fetch(new URL(src.replaceAll("&amp;", "&"), page.url));
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("content-type"), "image/webp");
  } finally {
    await relay.close();
  }
});

test("help articles: off unless asked for, so a plain local relay has only its own samples", async () => {
  const relay = await startLocalRelay({ apiPort: 8984, hostPort: 8985 });
  try {
    const n = await tenant(relay.db.connect, "demo", async (q) =>
      (
        await q.query("SELECT 1 FROM knowledge_records WHERE workspace_id=$1 AND id = ANY($2)", [
          "demo",
          seededArticles().map((a) => a.id),
        ])
      ).rows.length,
    );
    assert.equal(n, 0);
  } finally {
    await relay.close();
  }
});

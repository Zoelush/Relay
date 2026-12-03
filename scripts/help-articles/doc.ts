/**
 * A small writing kit for the help articles (docs/HELP_ARTICLES.md): blocks are written as plain
 * calls, and inline text takes a little Markdown (`**bold**`, `*italic*`, `` `code` `` and
 * `[words](#article-key)` for a link to another help article). The result is an ordinary rich doc
 * that `normalizeDoc(…, { article: true })` checks like any article a teammate writes.
 */
import type { RichBlock, RichInline, RichMark } from "../../lib/rich-doc";

/** An image placeholder: the seed swaps the scene name for the uploaded file's id. */
export type ImageRef = { type: "image"; attrs: { scene: string; alt: string } };
export type Block = RichBlock | ImageRef;
/** An article link placeholder: the seed swaps the key for the article's record id. */
type LinkMark = { type: "articleLink"; attrs: { key: string } };

const INLINE = /\*\*(.+?)\*\*|\*(.+?)\*|`(.+?)`|\[(.+?)\]\(#([a-z0-9-]+)\)/g;

/** Inline text with the light Markdown above. */
export function inline(source: string): RichInline[] {
  const out: RichInline[] = [];
  let last = 0;
  const push = (text: string, marks?: (RichMark | LinkMark)[]) => {
    if (text) out.push({ type: "text", text, ...(marks ? { marks: marks as RichMark[] } : {}) });
  };
  for (const m of source.matchAll(INLINE)) {
    push(source.slice(last, m.index));
    if (m[1]) push(m[1], [{ type: "bold" }]);
    else if (m[2]) push(m[2], [{ type: "italic" }]);
    else if (m[3]) push(m[3], [{ type: "code" }]);
    else push(m[4], [{ type: "articleLink", attrs: { key: m[5] } }]);
    last = m.index + m[0].length;
  }
  push(source.slice(last));
  return out;
}

export const p = (text: string): RichBlock => ({ type: "paragraph", content: inline(text) });
export const h2 = (text: string): RichBlock => ({
  type: "heading",
  attrs: { level: 2 },
  content: inline(text),
});
export const h3 = (text: string): RichBlock => ({
  type: "heading",
  attrs: { level: 3 },
  content: inline(text),
});
const item = (text: string) => ({ type: "listItem" as const, content: [p(text)] });
export const bullets = (...items: string[]): RichBlock => ({
  type: "bulletList",
  content: items.map(item),
});
export const steps = (...items: string[]): RichBlock => ({
  type: "orderedList",
  attrs: { start: 1 },
  content: items.map(item),
});
export const callout = (tone: "info" | "warning" | "success", ...paras: string[]): RichBlock => ({
  type: "callout",
  attrs: { tone },
  content: paras.map(p),
});
export const tip = (...paras: string[]) => callout("success", ...paras);
export const note = (...paras: string[]) => callout("info", ...paras);
export const warn = (...paras: string[]) => callout("warning", ...paras);
export const image = (scene: string, alt: string): ImageRef => ({
  type: "image",
  attrs: { scene, alt },
});
const cell = (type: "tableCell" | "tableHeader", text: string) => ({
  type,
  attrs: { colspan: 1, rowspan: 1, colwidth: null },
  content: [p(text)],
});
/** A table with a header row. */
export const table = (head: string[], ...rows: string[][]): RichBlock => ({
  type: "table",
  content: [
    { type: "tableRow", content: head.map((h) => cell("tableHeader", h)) },
    ...rows.map((r) => ({ type: "tableRow" as const, content: r.map((c) => cell("tableCell", c)) })),
  ],
});

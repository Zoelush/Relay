import { Parser } from "htmlparser2";
import { normalizeDoc, plainText, RichDocError, safeHref, type MacroVariable, type RichBlock, type RichDoc, type RichInline, type RichMark } from "../lib/rich-doc";

/**
 * Intercom's HTML as Relay's documents (docs/IMPORT_STEP4.md, phase 17 I3a): an article's body
 * (`article`) or a macro's (`variables`). Built from a small tree of the HTML, then checked and
 * rebuilt by `normalizeDoc`, the one judge of what a document may hold, so nothing the editor
 * couldn't make gets in.
 *
 * - Paragraphs, headings (h1 and h2 as level 2, h3, h4 to h6 as level 4), lists, quotes, code,
 *   tables, line breaks, and bold, italic, code and safe links.
 * - Images become image blocks only when they've been re-hosted (`images`, by address); the rest
 *   are dropped and named. YouTube and Vimeo frames become videos in articles.
 * - In macros, Intercom's placeholders (`<attribute key="…">` and `{{…}}`) become Relay's
 *   variables where Relay has one, and are named otherwise.
 * - Anything else is unwrapped to its text. What couldn't be kept is returned in `dropped`.
 */
type Node = { tag: string; attrs: Record<string, string>; children: Node[] } | { text: string };
const VOID = new Set(["br", "img", "hr", "input", "meta", "link", "source", "wbr", "attribute"]);

function tree(html: string): Node[] {
  const root = { tag: "root", attrs: {}, children: [] as Node[] };
  const stack: { tag: string; attrs: Record<string, string>; children: Node[] }[] = [root];
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        const n = { tag: name.toLowerCase(), attrs, children: [] as Node[] };
        stack.at(-1)!.children.push(n);
        if (!VOID.has(n.tag)) stack.push(n);
      },
      ontext(text) {
        stack.at(-1)!.children.push({ text });
      },
      onclosetag(name) {
        const tag = name.toLowerCase();
        if (VOID.has(tag)) return;
        const at = stack.map((s) => s.tag).lastIndexOf(tag);
        if (at > 0) stack.length = at;
      },
    },
    { decodeEntities: true, lowerCaseTags: true },
  );
  parser.write(html);
  parser.end();
  return root.children;
}

/** Image addresses in an HTML body, to re-host before it's converted. */
export function imagesIn(html: string | null | undefined): string[] {
  const out: string[] = [];
  const walk = (nodes: Node[]) => {
    for (const n of nodes)
      if ("tag" in n) {
        if (n.tag === "img" && n.attrs.src) out.push(n.attrs.src);
        walk(n.children);
      }
  };
  walk(tree(html ?? ""));
  return [...new Set(out)];
}

/** Intercom's placeholder names as Relay's variables. */
const PLACEHOLDERS: Record<string, MacroVariable> = {
  "user.name": "contact.name",
  "user.first_name": "contact.first_name",
  "user.firstname": "contact.first_name",
  first_name: "contact.first_name",
  name: "contact.name",
  "user.email": "contact.email",
  email: "contact.email",
  "conversation.title": "conversation.title",
  "admin.name": "teammate.name",
  "teammate.name": "teammate.name",
  "app.name": "brand.name",
};

type Options = { article?: boolean; variables?: boolean; images?: Map<string, string> };
const HEADINGS: Record<string, 2 | 3 | 4> = { h1: 2, h2: 2, h3: 3, h4: 4, h5: 4, h6: 4 };
const BLOCK = new Set(["p", "div", "section", "article", "header", "footer", "main", "aside", "ul", "ol", "li", "blockquote", "pre", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "hr", "figure", "figcaption", "iframe", "img", ...Object.keys(HEADINGS)]);
const isBlock = (n: Node) => "tag" in n && BLOCK.has(n.tag);

export function htmlToDoc(html: string | null | undefined, options: Options = {}): { doc: RichDoc | null; dropped: string[] } {
  const dropped: string[] = [];
  const drop = (what: string) => {
    if (!dropped.includes(what)) dropped.push(what);
  };
  const variable = (key: string): RichInline | null => {
    const name = PLACEHOLDERS[key.trim().toLowerCase()];
    if (!name || !options.variables) {
      drop(`the placeholder ${key.trim()}`);
      return null;
    }
    return { type: "variable", attrs: { name, fallback: "" } } as unknown as RichInline;
  };
  // Inline content, its marks carried down.
  const inline = (nodes: Node[], marks: RichMark[]): RichInline[] => {
    const out: RichInline[] = [];
    for (const n of nodes) {
      if ("text" in n) {
        const text = n.text.replace(/\s+/g, " ");
        if (!text) continue;
        if (options.variables && /\{\{[^}]+\}\}/.test(text)) {
          for (const piece of text.split(/(\{\{[^}]+\}\})/)) {
            const m = /^\{\{\s*([^}|]+?)\s*(?:\|[^}]*)?\}\}$/.exec(piece);
            if (m) {
              const v = variable(m[1]);
              if (v) out.push(v);
            } else if (piece) out.push({ type: "text", text: piece, ...(marks.length ? { marks } : {}) });
          }
        } else out.push({ type: "text", text, ...(marks.length ? { marks } : {}) });
        continue;
      }
      const t = n.tag;
      if (t === "br") out.push({ type: "hardBreak" });
      else if (t === "attribute") {
        const v = variable(n.attrs.key ?? "");
        if (v) out.push(v);
      } else if (t === "b" || t === "strong") out.push(...inline(n.children, [...marks.filter((m) => m.type !== "bold"), { type: "bold" }]));
      else if (t === "i" || t === "em") out.push(...inline(n.children, [...marks.filter((m) => m.type !== "italic"), { type: "italic" }]));
      else if (t === "code") out.push(...inline(n.children, [...marks.filter((m) => m.type !== "code"), { type: "code" }]));
      else if (t === "a") {
        let href = "";
        try {
          href = n.attrs.href ? safeHref(n.attrs.href) : "";
        } catch {
          drop("a link Relay doesn't allow");
        }
        out.push(...inline(n.children, href ? [...marks.filter((m) => m.type !== "link"), { type: "link", attrs: { href } }] : marks));
      } else out.push(...inline(n.children, marks));
    }
    return out;
  };
  const trimmed = (content: RichInline[]) => {
    const c = [...content];
    while (c.length && c[0].type === "hardBreak") c.shift();
    while (c.length && c.at(-1)!.type === "hardBreak") c.pop();
    const first = c[0],
      last = c.at(-1);
    if (first?.type === "text") c[0] = { ...first, text: first.text.replace(/^\s+/, "") };
    if (last?.type === "text") c[c.length - 1] = { ...last, text: (c[c.length - 1] as { text: string }).text.replace(/\s+$/, "") };
    // Neighbouring text with the same marks is one run (entities and placeholders split it).
    const out: RichInline[] = [];
    for (const x of c.filter((x) => x.type !== "text" || x.text)) {
      const prev = out.at(-1);
      if (prev?.type === "text" && x.type === "text" && JSON.stringify(prev.marks ?? []) === JSON.stringify(x.marks ?? [])) out[out.length - 1] = { ...prev, text: prev.text + x.text };
      else out.push(x);
    }
    return out;
  };
  const paragraph = (content: RichInline[]): RichBlock[] => {
    const c = trimmed(content);
    return c.length ? [{ type: "paragraph", content: c }] : [];
  };
  // Blocks from mixed content: runs of inline content become paragraphs.
  const blocks = (nodes: Node[]): RichBlock[] => {
    const out: RichBlock[] = [];
    let run: Node[] = [];
    const flush = () => {
      out.push(...paragraph(inline(run, [])));
      run = [];
    };
    for (const n of nodes) {
      if (!isBlock(n)) {
        run.push(n);
        continue;
      }
      flush();
      out.push(...block(n as Extract<Node, { tag: string }>));
    }
    flush();
    return out;
  };
  const listItems = (n: Extract<Node, { tag: string }>) =>
    n.children
      .filter((c): c is Extract<Node, { tag: string }> => "tag" in c && c.tag === "li")
      .map((li) => {
        const content = blocks(li.children);
        return { type: "listItem" as const, content: content.length ? content : [{ type: "paragraph" as const }] };
      });
  const block = (n: Extract<Node, { tag: string }>): RichBlock[] => {
    const t = n.tag;
    if (HEADINGS[t]) {
      if (!options.article) return paragraph(inline(n.children, [{ type: "bold" }]));
      const c = trimmed(inline(n.children, []));
      return c.length ? [{ type: "heading", attrs: { level: HEADINGS[t] }, content: c } as RichBlock] : [];
    }
    if (t === "ul" || t === "ol") {
      const items = listItems(n);
      if (!items.length) return [];
      return [t === "ul" ? { type: "bulletList", content: items } : { type: "orderedList", content: items }];
    }
    if (t === "li") return blocks(n.children);
    if (t === "blockquote") {
      const c = blocks(n.children);
      return c.length ? [{ type: "blockquote", content: c }] : [];
    }
    if (t === "pre") {
      const text = textOf(n).replace(/\n+$/, "");
      return text ? [{ type: "codeBlock", content: [{ type: "text", text }] }] : [];
    }
    if (t === "img") {
      const id = options.images?.get(n.attrs.src ?? "");
      if (id && options.article) {
        // Relay's articles describe every image; Intercom's often don't. Its file name stands in, said so.
        let alt = (n.attrs.alt ?? "").trim().slice(0, 200);
        if (!alt) {
          drop("an image's description (its file name stands in)");
          try {
            alt = decodeURIComponent(new URL(n.attrs.src ?? "", "https://x.invalid").pathname.split("/").pop() ?? "").replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ").trim().slice(0, 200);
          } catch {}
          alt ||= "Image";
        }
        return [{ type: "image", attrs: { attachmentId: id, alt } } as RichBlock];
      }
      drop("an image that couldn't be brought across");
      return [];
    }
    if (t === "iframe") {
      const src = n.attrs.src ?? "";
      const yt = /(?:youtube\.com\/embed\/|youtu\.be\/)([A-Za-z0-9_-]{11})/.exec(src);
      const vm = /player\.vimeo\.com\/video\/(\d{1,12})/.exec(src);
      if (options.article && (yt || vm)) return [{ type: "video", attrs: yt ? { provider: "youtube", id: yt[1] } : { provider: "vimeo", id: vm![1] } } as RichBlock];
      drop("an embedded frame");
      return [];
    }
    if (t === "hr") return [];
    if (t === "table") {
      if (!options.article) return blocks(n.children);
      const rows: Extract<Node, { tag: string }>[] = [];
      const collect = (x: Extract<Node, { tag: string }>) => {
        for (const c of x.children) {
          if (!("tag" in c)) continue;
          if (c.tag === "tr") rows.push(c);
          else if (["thead", "tbody", "tfoot"].includes(c.tag)) collect(c);
        }
      };
      collect(n);
      const content = rows
        .map((r) => ({
          type: "tableRow",
          content: r.children
            .filter((c): c is Extract<Node, { tag: string }> => "tag" in c && (c.tag === "td" || c.tag === "th"))
            .map((cell) => {
              const inner = blocks(cell.children);
              return {
                type: cell.tag === "th" ? "tableHeader" : "tableCell",
                attrs: { colspan: Math.max(1, Number(cell.attrs.colspan) || 1), rowspan: Math.max(1, Number(cell.attrs.rowspan) || 1), colwidth: null },
                content: inner.length ? inner : [{ type: "paragraph" }],
              };
            }),
        }))
        .filter((r) => r.content.length);
      return content.length ? [{ type: "table", content } as unknown as RichBlock] : [];
    }
    // Containers (div, section, figure and the rest): their content, as blocks.
    return blocks(n.children);
  };
  const textOf = (n: Node): string => ("text" in n ? n.text : n.tag === "br" ? "\n" : n.children.map(textOf).join(""));
  const raw: RichDoc = { type: "doc", content: blocks(tree(html ?? "")) };
  if (!raw.content.length) return { doc: null, dropped };
  try {
    return { doc: normalizeDoc(raw, { article: options.article, variables: options.variables }), dropped };
  } catch (e) {
    if (!(e instanceof RichDocError)) throw e;
    // What the document rules refuse (too deep, too large): kept as its text, said so.
    drop(`formatting Relay couldn't keep (${e.message})`);
    const text = plainText(raw);
    const paragraphs: RichBlock[] = text
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => ({ type: "paragraph", content: [{ type: "text", text: p.slice(0, 5000) }] }));
    try {
      return { doc: normalizeDoc({ type: "doc", content: paragraphs }, { article: options.article, variables: options.variables }), dropped };
    } catch {
      return { doc: null, dropped: [...dropped, "its text"] };
    }
  }
}

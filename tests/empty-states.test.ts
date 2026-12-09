import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { seedFoundation } from "../server/people";
import { readPeople } from "../server/segments";
import { api, InboxError, TOO_SLOW, UNAVAILABLE, UNREACHABLE } from "../agent/api";
import { helpSite, unavailablePage } from "../server/help-site";
import { helpStrings } from "../server/help-strings";
import type { Connect } from "../server/db";

/**
 * Phase 17 L2a (docs/LAUNCH_STEP3.md): what the sweep (tests/browser/empty-states.spec.ts) can't
 * see. A request that never got Relay's answer is said in plain words; People can tell "nobody yet"
 * from "nobody matches"; every screen of the app's areas is in the sweep; and the one-off empty
 * states it replaced don't come back.
 */
async function failsWith(answer: () => Promise<Response>, code: string, words: string, body?: unknown) {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => answer()) as typeof fetch;
  try {
    await assert.rejects(api("anything", body), (e: unknown) => e instanceof InboxError && e.code === code && e.message === words);
  } finally {
    globalThis.fetch = real;
  }
}

test("a request that never got Relay's answer is said plainly, never in the browser's words", async () => {
  await failsWith(() => Promise.reject(new TypeError("Failed to fetch")), "UNREACHABLE", UNREACHABLE);
  await failsWith(() => Promise.reject(new DOMException("signal timed out", "TimeoutError")), "TIMEOUT", TOO_SLOW);
  await failsWith(async () => new Response("<html>Bad gateway</html>", { status: 502, headers: { "content-type": "text/html" } }), "UNAVAILABLE", UNAVAILABLE);
  // Relay's own refusal keeps its words; one with none gets the plain fallback.
  await failsWith(async () => Response.json({ error: { code: "NOPE", message: "Choose another." } }, { status: 409 }), "NOPE", "Choose another.");
  await failsWith(async () => Response.json({}, { status: 500 }), "UNAVAILABLE", UNAVAILABLE);
  // Reads are given up after a while; writes never are, since one may already have happened.
  const real = globalThis.fetch;
  const seen: (AbortSignal | null | undefined)[] = [];
  globalThis.fetch = (async (_: string, init: RequestInit) => {
    seen.push(init.signal);
    return Response.json({ ok: true });
  }) as typeof fetch;
  try {
    await api("read");
    await api("write", { a: 1 });
  } finally {
    globalThis.fetch = real;
  }
  assert.ok(seen[0] instanceof AbortSignal, "a read has a time limit");
  assert.equal(seen[1], undefined, "a write has none");
});

test("People says whether there's anyone at all, so an empty segment can say why", async () => {
  const db = await testDatabase();
  const sql = (q: string) => tenant(db.connect, "a", (x) => x.query(q));
  await tenant(db.connect, "a", (x) => seedFoundation(x, "a", "owner-a", { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
  await sql("UPDATE workspace_features SET enabled=true WHERE name='segments_v1'");
  const read = () => tenant(db.connect, "a", (x) => readPeople(x, "a", "owner-a"));
  assert.deepEqual((await read()).anyone, { contacts: false, companies: false });
  await sql("INSERT INTO contacts(workspace_id,id,role,name) VALUES('a','c1','lead','Ada')");
  assert.deepEqual((await read()).anyone, { contacts: true, companies: false });
});

const source = (path: string) => readFileSync(path, "utf8");
const sweep = source("tests/browser/empty-states.spec.ts");

test("every screen of the app's areas is in the sweep", () => {
  // Zoe's pages, as her menu lists them.
  const zoe = source("agent/zoe.tsx");
  const pages = [...zoe.slice(zoe.indexOf("const PAGES"), zoe.indexOf("];", zoe.indexOf("const PAGES"))).matchAll(/\bid: "([a-z-]+)"/g)].map((m) => m[1]);
  assert.ok(pages.length >= 16, "Zoe's pages were found");
  for (const p of pages) assert.match(sweep, new RegExp(`zoe\\("${p}"`), `Zoe › ${p} is in the sweep`);
  // Knowledge's tabs, by their address.
  const inbox = source("components/relay/postgres-inbox.tsx");
  const tabs = [...inbox.slice(inbox.indexOf("const KNOWLEDGE_TABS"), inbox.indexOf("} as const", inbox.indexOf("const KNOWLEDGE_TABS"))).matchAll(/"?([a-z-]+)"?: "/g)].map((m) => m[1]);
  assert.deepEqual(tabs, ["content", "help-centers", "websites", "ai-index", "health"]);
  for (const t of tabs) assert.ok(sweep.includes(t === "content" ? 'hash: "#knowledge"' : `hash: "#knowledge/${t}"`), `Knowledge › ${t} is in the sweep`);
  // The other areas.
  for (const hash of ['hash: ""', '"#reports/live"', '"#reports"', '"#outbound"', '"#workflows"', '"#workflows/runs"', '"#people"', '"#people/all-companies"'])
    assert.ok(sweep.includes(hash), `${hash} is in the sweep`);
});

test("every Settings page is in the sweep (L2b)", () => {
  const server = source("server/settings.ts");
  const body = server.slice(server.indexOf("export async function settingsOverview"), server.indexOf("return { pages };"));
  // Page ids are the only plain hyphenated words there: flags and permissions have "_" or ".".
  const listed = new Set([...body.matchAll(/"([a-z][a-z-]*)"/g)].map((m) => m[1]));
  assert.ok(listed.size >= 50, `Settings' pages were found (${listed.size})`);
  for (const p of listed) assert.match(sweep, new RegExp(`(settings|linked)\\("${p}"`), `Settings › ${p} is in the sweep`);
});

test("the L2a screens use the one empty state, not one of their own", () => {
  const screens = [
    "agent/views.tsx",
    "agent/notifications.tsx",
    "agent/outbound.tsx",
    "agent/workflows.tsx",
    "agent/workflow-runs.tsx",
    "agent/people.tsx",
    "agent/knowledge.tsx",
    "agent/knowledge-sources.tsx",
    "agent/help-centers.tsx",
    "agent/zoe-specialists.tsx",
    "agent/zoe-actions.tsx",
    "agent/zoe-procedures.tsx",
    "agent/zoe-review.tsx",
    "agent/zoe-monitors.tsx",
  ];
  for (const f of screens) {
    const s = source(f);
    assert.match(s, /from "\.\/empty"/, `${f} uses the shared empty state`);
    assert.doesNotMatch(s, /className="pg-(empty|wf-empty|zoe-empty-card)"|pg-zoe-incidents-none/, `${f} has no one-off empty state`);
    // A load's failure isn't swallowed into an empty list.
    assert.doesNotMatch(s, /\.catch\(\(\) => set[A-Z]\w*\(\[\]\)\)/, `${f} doesn't hide a failed load as empty`);
  }
  const css = source("agent/inbox.css");
  for (const gone of [".pg-wf-empty", ".pg-zoe-empty-card", ".pg-zoe-incidents-none"]) assert.ok(!css.includes(gone), `${gone} is gone`);
});

/** Phase 17 L2c (docs/LAUNCH_STEP5.md): the customers' side. */
test("a help center that fails says so in the visitor's language, with Try again, and logs only a fingerprint", async () => {
  const page = await unavailablePage(new Request("https://relay.test/help/a/guide/fr?q=1", { headers: { "accept-language": "fr-FR,fr;q=0.9" } }));
  assert.equal(page.status, 503);
  const html = await page.text();
  const fr = helpStrings("fr");
  assert.match(html, /<html lang="fr" dir="ltr">/);
  assert.ok(html.includes(fr.unavailableTitle) && html.includes(fr.unavailableBody), "Relay's own words, in French");
  assert.match(html, /role="alert"[^>]*data-empty="failed"/);
  assert.ok(html.includes(`href="/help/a/guide/fr?q=1">${fr.tryAgain}</a>`), "Try again loads the same page");
  assert.doesNotMatch(html, /<script/);
  const csp = page.headers.get("content-security-policy")!;
  assert.match(csp, /default-src 'none'/);
  assert.equal((csp.match(/'sha256-/g) ?? []).length, 2, "both stylesheets hashed, nothing inline otherwise");
  assert.equal(page.headers.get("cache-control"), "no-store");
  assert.equal(page.headers.get("retry-after"), "30");
  assert.match(page.headers.get("x-robots-tag") ?? "", /noindex/);
  // A language Relay's own words don't come in falls back to English, and so does Arabic's direction.
  assert.match(await (await unavailablePage(new Request("https://relay.test/help/a/guide", { headers: { "accept-language": "ja" } }))).text(), /<html lang="en"/);
  assert.match(await (await unavailablePage(new Request("https://relay.test/help/a/guide", { headers: { "accept-language": "ar" } }))).text(), /<html lang="ar" dir="rtl">/);

  // The database is down: the hosted and custom-domain help centers give that page, never a bare 500.
  const down: Connect = async () => {
    throw new Error("connect ECONNREFUSED 10.0.0.7:5432 password=hunter2");
  };
  const logged: unknown[][] = [];
  const real = console.error;
  console.error = (...args: unknown[]) => void logged.push(args);
  try {
    for (const url of ["https://relay.test/help/a/guide/en", "https://help.shop.test/en"]) {
      const r = await helpSite(new Request(url), down, "https://relay.test", async () => new Response("static"));
      assert.equal(r.status, 503, url);
      assert.match(await r.text(), /data-empty="failed"/);
    }
  } finally {
    console.error = real;
  }
  assert.equal(logged.length, 2);
  for (const line of logged) assert.doesNotMatch(JSON.stringify(line), /hunter2|ECONNREFUSED|10\.0\.0\.7/, "only the fingerprint is logged");
});

test("the messenger and the portal use the one customer-facing empty state, and Help hides until it's live", () => {
  for (const f of ["messenger/frame.tsx", "messenger/help.tsx", "portal/portal.tsx"]) {
    const s = source(f);
    assert.match(s, /from "(\.|\.\.\/messenger)\/empty"/, `${f} uses messenger/empty.tsx`);
    assert.doesNotMatch(s, /<p (className="empty"|role="status")>\{t\.(empty|portalEmpty|noHelpResults)\}/, `${f} has no one-off empty note`);
  }
  // The help space appears only with the capability, which needs a live help center.
  const frame = source("messenger/frame.tsx");
  assert.match(frame, /s !== "help" \|\| boot\.capabilities\.help/);
  assert.match(source("server/help-messenger.ts"), /centerBy\(db, w, "brand_id", brand\)\)\?\.live/);
  // Settings' preview shows what customers see.
  assert.match(source("agent/settings-messenger.tsx"), /capabilities: \{ help: helpLive,/);
});

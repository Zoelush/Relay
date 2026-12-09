import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { seedFoundation } from "../server/people";
import { readPeople } from "../server/segments";
import { api, InboxError, TOO_SLOW, UNAVAILABLE, UNREACHABLE } from "../agent/api";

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

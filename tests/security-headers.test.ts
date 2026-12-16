import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { APP_PATHS, BASELINE, FRAMED_ON_PURPOSE, appHeaders, missingHeaders, secureResponse, secured } from "../lib/security-headers";
import nextConfig from "../next.config";

/**
 * Phase 17 L4a (docs/LAUNCH_STEP8.md; decision 6): every response from Relay carries the security
 * headers, added once where each public host answers. A page's own stricter header wins; an HTML page
 * that says nothing about framing may be framed only by its own origin, but for those framed on
 * purpose. `tests/browser/security.spec.ts` asks every kind of page the local relay serves.
 */
const has = (res: Response, name: string, value: string) => assert.equal(res.headers.get(name), value, name);

test("a response gets the headers it lacks, and keeps its own", () => {
  const json = secureResponse(Response.json({ ok: true }), "/v1/x");
  for (const [name, value] of Object.entries(BASELINE)) has(json, name, value);
  assert.equal(json.headers.get("x-frame-options"), null, "framing rules only on pages");

  const strict = secureResponse(new Response("<p>", { headers: { "content-type": "text/html", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; frame-ancestors https://shop.example" } }), "/messenger/frame.html");
  has(strict, "referrer-policy", "no-referrer");
  assert.equal(strict.headers.get("x-frame-options"), null, "it already says who may frame it");
  has(strict, "strict-transport-security", BASELINE["strict-transport-security"]);

  const page = secureResponse(new Response("<p>", { headers: { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'self'" } }), "/signin");
  has(page, "x-frame-options", "SAMEORIGIN");
  const denied = secureResponse(new Response("<p>", { headers: { "content-type": "text/html", "x-frame-options": "DENY" } }), "/ops");
  has(denied, "x-frame-options", "DENY");

  for (const path of ["/embed", "/embed/", "/embed/x"])
    assert.equal(secureResponse(new Response("<p>", { headers: { "content-type": "text/html" } }), path).headers.get("x-frame-options"), null, path);
  has(secureResponse(new Response("<p>", { headers: { "content-type": "text/html" } }), "/embedded"), "x-frame-options", "SAMEORIGIN");

  // A response whose headers can't be changed is copied, status and body kept.
  const moved = secureResponse(Response.redirect("https://relay.test/signin", 303), "/");
  assert.equal(moved.status, 303);
  has(moved, "location", "https://relay.test/signin");
  has(moved, "x-content-type-options", "nosniff");
  assert.deepEqual(missingHeaders(moved.headers, "/"), []);
});

test("a Worker's fetch, secured, secures every response it gives", async () => {
  const fetch = secured(async (request: Request, status: number) => new Response(new URL(request.url).pathname, { status }));
  const res = await fetch(new Request("https://relay.test/v1/anything"), 418);
  assert.equal(res.status, 418);
  assert.equal(await res.text(), "/v1/anything");
  has(res, "strict-transport-security", BASELINE["strict-transport-security"]);
});

test("every public Worker secures its fetch where it answers", async () => {
  // A private service has no public route: only Relay's own Workers reach it.
  const PRIVATE: Record<string, string> = { "workers/preview.ts": "bound as a private service; only the attachment scanner calls it" };
  const checked: string[] = [];
  for (const name of await readdir("workers")) {
    const file = "workers/" + name;
    const source = await readFile(file, "utf8");
    // A Worker is a module with a default export; the others are Durable Objects and helpers it binds.
    if (!/^export default /m.test(source) || PRIVATE[file]) continue;
    assert.match(source, /^const \w+Worker = \{\n(?:\s*\/\/.*\n)*\s+fetch: secured\(/m, `${file}: wrap its default fetch in secured()`);
    checked.push(file);
  }
  assert.deepEqual(checked.sort(), ["workers/relay.ts", "workers/status.ts"]);
});

test("the app sends the same headers, under vinext's own matching, with every page path named", async () => {
  assert.deepEqual(await nextConfig.headers!(), appHeaders(), "next.config.ts uses appHeaders()");
  const { matchHeaders } = (await import(process.cwd() + "/node_modules/vinext/dist/config/config-matchers.js")) as {
    matchHeaders: (path: string, rules: ReturnType<typeof appHeaders>, ctx: unknown) => { key: string; value: string }[];
  };
  const ctx = { headers: new Headers(), cookies: {}, query: new URLSearchParams(), host: "a.relay.test" };
  const sent = (path: string) => Object.fromEntries(matchHeaders(path, appHeaders(), ctx).map((h) => [h.key, h.value]));
  for (const path of ["/", ...APP_PATHS.flatMap((p) => [`/${p}`, `/${p}/`, `/${p}/a/b`])]) {
    assert.deepEqual(sent(path), { ...BASELINE, "x-frame-options": "SAMEORIGIN" }, path);
  }
  for (const p of FRAMED_ON_PURPOSE) for (const path of [`/${p}`, `/${p}/x`]) assert.deepEqual(sent(path), { ...BASELINE }, path);
  // A new top-level path in app/ is a decision: framed only by its own origin, or on purpose.
  const dirs = (await readdir("app", { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
  for (const dir of dirs) assert.ok(APP_PATHS.includes(dir) || FRAMED_ON_PURPOSE.includes(dir), `app/${dir}: add it to APP_PATHS or FRAMED_ON_PURPOSE`);
  for (const p of [...APP_PATHS, ...FRAMED_ON_PURPOSE]) assert.ok(dirs.includes(p), `app/${p} is gone: remove it`);
});

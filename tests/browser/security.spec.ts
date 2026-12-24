import { test, expect } from "./test";
import { startLocalRelay } from "../../scripts/local-relay";
import { BASELINE } from "../../lib/security-headers";
import { BROWSER_ROOTS, SUITE_SCRIPTS, localSecrets, scanBundles } from "../../scripts/bundle-secrets";

/**
 * Phase 17 L4a (docs/LAUNCH_STEP8.md; decision 6), end to end. Happy path: every kind of response the
 * local relay serves (the agent app's pages and API, sign-in, the messenger's page and loader, the
 * portal, the API and its reference, /ops) carries the security headers, each page says who may frame
 * it, and the browser files this suite has just built hold no secret. Failure path: a page that would
 * be framed by another site is refused by the browser, and a malformed messenger page request is
 * a 404 that's secured too, never a thrown error.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.setTimeout(120_000);
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9320, hostPort: 9321, aiAgent: false });
});
test.afterAll(async () => {
  await relay?.close();
});

// A page may be stricter than the baseline's referrer policy, never looser.
const REFERRERS = [BASELINE["referrer-policy"], "no-referrer", "same-origin", "strict-origin"];

test("every kind of response carries the security headers, every page says who may frame it, and no browser file holds a secret", async () => {
  const frame = `/messenger/frame.html?${new URLSearchParams({ workspace: "demo", brand: "default", parent: relay.hostOrigin, channel: "c" })}`;
  const asked: [string, string][] = [
    [relay.hostOrigin, "/agent"],
    [relay.hostOrigin, "/agent?as=grace"],
    [relay.hostOrigin, "/signin"],
    [relay.hostOrigin, "/invite"],
    [relay.hostOrigin, "/link"],
    [relay.hostOrigin, "/oauth/authorize"],
    [relay.hostOrigin, "/api/agent/snapshot"],
    [relay.hostOrigin, "/auth/signin"],
    [relay.hostOrigin, "/agent/entry.js"],
    [relay.apiOrigin, "/v1/conversations"],
    [relay.apiOrigin, "/messenger/loader.js"],
    [relay.apiOrigin, frame],
    [relay.apiOrigin, "/messenger/theme.css?workspace=demo&brand=default"],
    [relay.apiOrigin, "/portal/demo/default"],
    [relay.apiOrigin, "/developers"],
    [relay.apiOrigin, "/ops"],
    [relay.apiOrigin, "/nothing-here"],
  ];
  for (const [origin, path] of asked) {
    const res = await fetch(origin + path, { redirect: "manual" });
    const where = `${path} (${res.status})`;
    expect(res.status, where).toBeLessThan(500);
    for (const name of ["strict-transport-security", "x-content-type-options", "permissions-policy"]) expect(res.headers.get(name), `${where}: ${name}`).toBe(BASELINE[name]);
    expect(REFERRERS, `${where}: referrer-policy`).toContain(res.headers.get("referrer-policy"));
    if (/^text\/html/.test(res.headers.get("content-type") ?? "")) {
      const framing = res.headers.get("x-frame-options") ?? /frame-ancestors [^;]+/.exec(res.headers.get("content-security-policy") ?? "")?.[0];
      expect(framing, `${where}: says who may frame it`).toBeTruthy();
    }
  }
  // The messenger's page is framed by the brand's websites: its own rule, with no framing default over it.
  const page = await fetch(relay.apiOrigin + frame);
  expect(page.headers.get("content-security-policy")).toContain(`frame-ancestors ${relay.hostOrigin}`);
  expect(page.headers.get("x-frame-options")).toBeNull();

  const { scanned, findings } = await scanBundles(BROWSER_ROOTS, await localSecrets());
  // By name, not by count: how many files there are depends on whether the app was built here (dist/client).
  expect(SUITE_SCRIPTS.filter((file) => !scanned.includes(file)), "scripts this suite builds or serves that weren't scanned").toEqual([]);
  expect(findings).toEqual([]);
});

test("a page another site frames is refused by the browser, and a malformed messenger page request is a secured 404", async ({ page }) => {
  // The API's origin frames the agent app's sign-in: another origin, so the browser refuses it.
  await page.goto(relay.apiOrigin + "/developers");
  const refused = page.waitForEvent("console", { predicate: (m) => /x-frame-options|refused to display|frame-ancestors/i.test(m.text()), timeout: 10_000 }).catch(() => null);
  await page.evaluate((src) => {
    const f = document.createElement("iframe");
    f.src = src;
    document.body.appendChild(f);
  }, relay.hostOrigin + "/signin");
  expect((await refused)?.text(), "the browser refuses to frame it").toMatch(/sameorigin/i);
  expect(page.frames().some((f) => f.url().startsWith(relay.hostOrigin + "/signin")), "nothing of the sign-in page loads").toBe(false);

  for (const query of ["", "?workspace=&brand=default", "?workspace=demo", "?workspace=" + "x".repeat(101) + "&brand=default", "?workspace=demo%27&brand=default"]) {
    const res = await fetch(relay.apiOrigin + "/messenger/frame.html" + query);
    expect(res.status, query).toBe(404);
    expect(res.headers.get("strict-transport-security"), query).toBe(BASELINE["strict-transport-security"]);
  }
});

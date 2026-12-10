import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { SHIPPED, auditVerdict, exceptionProblem, type AuditException, type AuditReport } from "../scripts/security-audit";
import { localSecrets, scanText, secretName } from "../scripts/bundle-secrets";

/**
 * Phase 17 L4a (docs/LAUNCH_STEP8.md; decisions 6 and 35): the dependency audit's rules, the scan
 * that keeps secrets out of browser files, and the rule that deployed code uses only what the audit
 * counts as deployed. `npm run security:audit` and `npm run security:bundles` run them for real;
 * the browser suite scans the bundles it builds.
 */
const advisory = (name: string, severity: string, ghsa: string) => ({ name, severity, via: [{ name, title: `${name} problem`, url: `https://github.com/advisories/${ghsa}`, severity, range: "*" }] });
const report = (...v: ReturnType<typeof advisory>[]): AuditReport => ({ vulnerabilities: Object.fromEntries(v.map((x) => [x.name, x])) as AuditReport["vulnerabilities"] });
const TODAY = "2026-12-10";

test("the audit fails on high or critical in what's deployed, and only reports the rest", () => {
  const prod = report(advisory("next", "critical", "GHSA-aaaa-bbbb-cccc"), advisory("fast-uri", "moderate", "GHSA-dddd-eeee-ffff"));
  const all = report(
    advisory("next", "critical", "GHSA-aaaa-bbbb-cccc"),
    advisory("fast-uri", "moderate", "GHSA-dddd-eeee-ffff"),
    advisory("undici", "high", "GHSA-gggg-hhhh-iiii"),
    // A dev dependency the build bundles into the app Worker counts as deployed (L4a found this one).
    advisory("react-server-dom-webpack", "critical", "GHSA-xqc2-xf4c-x3h3"),
  );
  const v = auditVerdict(prod, all, [], TODAY);
  assert.deepEqual(v.failing.map((a) => a.package).sort(), ["next", "react-server-dom-webpack"]);
  assert.deepEqual(v.otherProduction.map((a) => a.package), ["fast-uri"]);
  assert.deepEqual(v.devOnly.map((a) => a.package), ["undici"], "a build tool's advisory is reported, not failed");
  assert.deepEqual(auditVerdict(report(), report(), [], TODAY).failing, []);
});

test("an exception names the advisory and package, says why, and lasts at most 90 days", () => {
  const prod = report(advisory("next", "critical", "GHSA-aaaa-bbbb-cccc"));
  const good: AuditException = { advisory: "GHSA-aaaa-bbbb-cccc", package: "next", reason: "Only the image optimizer is affected, and Relay doesn't use it.", added: "2026-12-01", expires: "2027-02-01" };
  const v = auditVerdict(prod, prod, [good], TODAY);
  assert.deepEqual(v.failing, []);
  assert.equal(v.excepted[0].reason, good.reason);
  // Excepting one advisory doesn't except another on the same package.
  assert.equal(auditVerdict(report(advisory("next", "high", "GHSA-zzzz-zzzz-zzzz")), prod, [good], TODAY).failing.length, 1);
  for (const [bad, problem] of [
    [{ ...good, reason: "later" }, "gives no reason"],
    [{ ...good, expires: "2027-06-01" }, "lasts more than 90 days"],
    [{ ...good, expires: "2026-12-09" }, "has expired"],
    [{ ...good, advisory: "next" }, "names no advisory and package"],
    [{ ...good, added: "soon" }, "has no dates"],
  ] as [AuditException, string][]) {
    assert.equal(exceptionProblem(bad, TODAY), problem);
    const broken = auditVerdict(prod, prod, [bad], TODAY);
    assert.equal(broken.failing.length, 1, `${problem}: not excepted`);
    assert.equal(broken.brokenExceptions[0].problem, problem);
  }
});

test("the exceptions file holds only usable exceptions", async () => {
  const exceptions = JSON.parse(await readFile("scripts/audit-exceptions.json", "utf8")) as AuditException[];
  for (const e of exceptions) assert.equal(exceptionProblem(e, new Date().toISOString().slice(0, 10)), null, `${e.advisory} ${e.package}`);
});

test("the bundle scan finds secrets by shape and by value, and powers the permissions policy turns off", () => {
  const key = "sk-ant-api03-" + "x".repeat(40);
  assert.deepEqual(scanText("a.js", `const k="${key}"`).map((f) => f.found), ["Anthropic API key"]);
  for (const [text, found] of [
    ["sk_live_" + "a".repeat(24), "Stripe secret or restricted key"],
    ["whsec_" + "b".repeat(24), "Stripe webhook secret"],
    ["AKIA" + "ABCDEFGHIJKLMNOP", "AWS access key id"],
    ["-----BEGIN PRIVATE KEY-----", "private key"],
    ["ghp_" + "c".repeat(36), "GitHub token"],
    ["relay_live_" + "d".repeat(24), "Relay API token"],
  ])
    assert.deepEqual(scanText("a.js", text).map((f) => f.found), [found], found);
  // A value from .dev.vars is found by its name, and its value is never in the finding.
  const findings = scanText("a.js", "x=unguessable-session-secret-value;", { RELAY_SESSION_SECRET: "unguessable-session-secret-value", SHORT_KEY: "a" });
  assert.deepEqual(findings, [{ file: "a.js", found: "the value of RELAY_SESSION_SECRET" }]);
  assert.deepEqual(scanText("a.js", "navigator.mediaDevices.getUserMedia({audio:true})").map((f) => f.found), ["asks for camera or microphone (getUserMedia), which permissions-policy turns off"]);
  assert.deepEqual(scanText("a.js", 'const label="Secret key"; fetch("/api/agent/snapshot")'), []);
  for (const name of ["ANTHROPIC_API_KEY", "RELAY_BRIDGE_SECRET", "STRIPE_SECRET_KEY", "RELAY_IDENTITY_MASTER", "SCAN_SERVICE_TOKEN"]) assert.ok(secretName(name), name);
  for (const name of ["HYPERDRIVE_ID", "RELAY_PUBLIC_ORIGIN", "TURNSTILE_SITE_KEY", "NEXT_PUBLIC_KEY", "RELAY_APP_DOMAIN"]) assert.ok(!secretName(name), name);
});

test("local secrets are read by name and never printed by the scan", async () => {
  const secrets = await localSecrets();
  for (const name of Object.keys(secrets)) assert.ok(secretName(name), name);
  const source = await readFile("scripts/bundle-secrets.ts", "utf8");
  assert.doesNotMatch(source, /console\.\w+\([^)]*value/, "never logs a value");
});

/** Code samples and words that look like imports. */
const NOT_IMPORTS: Record<string, string> = {
  "@angular/core": "agent/messenger-install.tsx's install instructions",
  vue: "agent/messenger-install.tsx's install instructions",
};

test("deployed code imports only production dependencies, so the audit sees all of it", async () => {
  const pkg = JSON.parse(await readFile("package.json", "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
  for (const name of Object.keys(SHIPPED)) assert.ok(pkg.devDependencies[name] || pkg.dependencies[name], `${name} is in SHIPPED but not a dependency`);
  const imported = new Map<string, string>();
  const walk = async (dir: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) await walk(path);
      else if (/\.(ts|tsx|mjs|js)$/.test(e.name) && !/\.test\./.test(e.name))
        for (const m of (await readFile(path, "utf8")).matchAll(/^\s*(?:import|export)[^"';]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|^import\s+["']([^"']+)["']/gm)) {
          const spec = m[1] ?? m[2] ?? m[3];
          if (!spec || /^(\.|node:|cloudflare:|@\/|virtual:)/.test(spec)) continue;
          const name = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
          if (!imported.has(name)) imported.set(name, path);
        }
    }
  };
  for (const dir of ["server", "lib", "workers", "agent", "messenger", "portal", "app", "components", "hooks"]) await walk(dir).catch(() => {});
  assert.ok(imported.size > 30);
  for (const [name, file] of imported) {
    if (NOT_IMPORTS[name] || /\s/.test(name)) continue;
    assert.ok(pkg.dependencies[name] || SHIPPED[name], `${file} imports ${name}, which isn't a production dependency: move it to dependencies, or to SHIPPED in scripts/security-audit.ts if the build bundles it`);
  }
});

/**
 * Phase 17 L4a (docs/LAUNCH_STEP8.md; decision 35): the dependency audit. `npm run security:audit`
 * fails on a high or critical advisory in what's deployed, unless `scripts/audit-exceptions.json`
 * excepts it with its reason, for at most 90 days. What's deployed is the production dependencies and
 * `SHIPPED`, the dev dependencies the app's build bundles into its Worker. Advisories only in the rest
 * of the dev dependencies are reported, never failed (they run on developers' machines and in builds,
 * never in a deployed Worker or a browser).
 *
 * It asks npm twice (production only, then everything), so it needs the registry. The decision is
 * `auditVerdict`, which `tests/security-checks.test.ts` holds to its rules.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

type Severity = "info" | "low" | "moderate" | "high" | "critical";
type Via = string | { name: string; title: string; url: string; severity: Severity; range: string };
export type AuditReport = { vulnerabilities?: Record<string, { name: string; severity: Severity; via: Via[] }> };
export type AuditException = { advisory: string; package: string; reason: string; added: string; expires: string };
export type Advisory = { id: string; package: string; title: string; severity: Severity };

const FAILS: readonly Severity[] = ["high", "critical"];

/**
 * Dev dependencies whose code the app's build bundles into the deployed Worker, so their advisories
 * count as production. npm can't tell: they're build tools that carry a runtime. L4a found React's
 * server runtime here with an unauthenticated remote code execution advisory. Deployed code may import
 * no other dev dependency (`tests/security-checks.test.ts`).
 */
export const SHIPPED: Readonly<Record<string, string>> = {
  vinext: "the app Worker's entry (`vinext/server/fetch-handler`) and its server runtime",
  "@vitejs/plugin-rsc": "its React Server Components runtime, bundled into the app Worker",
  "react-server-dom-webpack": "React's Server Components and Server Functions runtime in the app Worker",
};
const MAX_DAYS = 90;
const DAY = 86_400_000;

/** The advisories a report names: each where it's found, by its GitHub advisory id. */
export function advisories(report: AuditReport): Advisory[] {
  const out = new Map<string, Advisory>();
  for (const v of Object.values(report.vulnerabilities ?? {}))
    for (const via of v.via)
      if (typeof via !== "string") {
        const id = /GHSA-[\w-]+/.exec(via.url)?.[0] ?? via.url;
        out.set(`${id} ${via.name}`, { id, package: via.name, title: via.title, severity: via.severity });
      }
  return [...out.values()].sort((a, b) => a.id.localeCompare(b.id) || a.package.localeCompare(b.package));
}

/** Why an exception can't be used, or null. */
export function exceptionProblem(e: AuditException, today: string): string | null {
  if (!/^GHSA-[\w-]+$/.test(e.advisory) || !e.package) return "names no advisory and package";
  if (e.reason.trim().length < 20) return "gives no reason";
  const added = Date.parse(e.added), expires = Date.parse(e.expires);
  if (Number.isNaN(added) || Number.isNaN(expires)) return "has no dates";
  if (expires - added > MAX_DAYS * DAY) return `lasts more than ${MAX_DAYS} days`;
  if (Date.parse(today) > expires) return "has expired";
  return null;
}

/**
 * What the audit decides: high and critical advisories in production dependencies fail unless excepted;
 * a broken or expired exception fails; anything only in dev dependencies is reported.
 */
export function auditVerdict(production: AuditReport, all: AuditReport, exceptions: readonly AuditException[], today: string) {
  const everything = advisories(all);
  const prod = [...advisories(production), ...everything.filter((a) => a.package in SHIPPED)].filter((a, i, list) => list.findIndex((b) => b.id === a.id && b.package === a.package) === i);
  const key = (a: { id?: string; advisory?: string; package: string }) => `${a.id ?? a.advisory} ${a.package}`;
  const prodKeys = new Set(prod.map(key));
  const usable = new Map(exceptions.filter((e) => !exceptionProblem(e, today)).map((e) => [key(e), e]));
  const serious = prod.filter((a) => FAILS.includes(a.severity));
  return {
    failing: serious.filter((a) => !usable.has(key(a))),
    excepted: serious.filter((a) => usable.has(key(a))).map((a) => ({ ...a, reason: usable.get(key(a))!.reason, expires: usable.get(key(a))!.expires })),
    brokenExceptions: exceptions.flatMap((e) => (exceptionProblem(e, today) ? [{ ...e, problem: exceptionProblem(e, today)! }] : [])),
    otherProduction: prod.filter((a) => !FAILS.includes(a.severity)),
    devOnly: everything.filter((a) => !prodKeys.has(key(a))),
  };
}

const npmAudit = (args: string[]) =>
  new Promise<AuditReport>((done, fail) =>
    // npm exits non-zero when it finds anything; the report is on stdout either way.
    execFile("npm", ["audit", "--json", ...args], { maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
      try {
        done(JSON.parse(stdout) as AuditReport);
      } catch {
        fail(new Error(`npm audit gave no report${error ? ` (exit ${error.code})` : ""}. Is the registry reachable?`));
      }
    }),
  );

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const exceptions = JSON.parse(await readFile("scripts/audit-exceptions.json", "utf8")) as AuditException[];
  const v = auditVerdict(await npmAudit(["--omit=dev"]), await npmAudit([]), exceptions, new Date().toISOString().slice(0, 10));
  const line = (a: Advisory) => `  ${a.severity.padEnd(8)} ${a.package}: ${a.title} (${a.id})`;
  if (v.failing.length) console.error(`High or critical in what's deployed:\n${v.failing.map(line).join("\n")}`);
  if (v.brokenExceptions.length) console.error(`Exceptions that can't be used:\n${v.brokenExceptions.map((x) => `  ${x.advisory} ${x.package}: ${x.problem}`).join("\n")}`);
  if (v.excepted.length) console.log(`Excepted:\n${v.excepted.map((a) => `${line(a)}, until ${a.expires}: ${a.reason}`).join("\n")}`);
  if (v.otherProduction.length) console.log(`Below high in what's deployed (reported):\n${v.otherProduction.map(line).join("\n")}`);
  if (v.devOnly.length) console.log(`Only in dev dependencies (reported, not failed):\n${v.devOnly.map(line).join("\n")}`);
  const failed = v.failing.length + v.brokenExceptions.length;
  console.log(failed ? `The audit fails: ${failed} to fix.` : "The audit passes: nothing high or critical in what's deployed.");
  process.exit(failed ? 1 : 0);
}

/**
 * Phase 17 L4a (docs/LAUNCH_STEP8.md; decision 6): nothing secret reaches a browser. Scans every file
 * Relay serves to browsers (the agent, messenger and portal bundles, the legacy widget, and the app's
 * client build when it's there) for:
 * - the shapes of secrets (provider keys, private keys, signing secrets);
 * - the exact values of this machine's secrets (`.dev.vars` and the environment), by name;
 * - browser powers the permissions policy turns off (`lib/security-headers.ts`), which would fail
 *   quietly if a bundle came to need them.
 *
 * It names the file and what was found, never a value. `npm run security:bundles` after a build; the
 * browser suite runs it on the bundles it builds (`tests/browser/security.spec.ts`).
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Shapes no browser file should contain. */
export const SECRET_SHAPES: readonly { name: string; pattern: RegExp }[] = [
  { name: "Anthropic API key", pattern: /sk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: "Stripe secret or restricted key", pattern: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/ },
  { name: "Stripe webhook secret", pattern: /\bwhsec_[A-Za-z0-9]{16,}/ },
  { name: "AWS access key id", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: "private key", pattern: /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/ },
  { name: "Slack token", pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: "GitHub token", pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}/ },
  { name: "Twilio API key", pattern: /\bSK[0-9a-f]{32}\b/ },
  { name: "Relay API token", pattern: /\brelay_(?:live|test)_[A-Za-z0-9]{20,}/ },
  { name: "Relay /ops key", pattern: /\bops_[A-Za-z0-9]{32}\b/ },
];

/** Browser powers `permissions-policy` turns off, as code that would ask for them. */
export const DENIED_POWERS: readonly { name: string; pattern: RegExp }[] = [
  { name: "camera or microphone (getUserMedia)", pattern: /\bgetUserMedia\b/ },
  { name: "location (navigator.geolocation)", pattern: /navigator\.geolocation\b/ },
  { name: "payments (PaymentRequest)", pattern: /\bnew PaymentRequest\(/ },
  { name: "USB (navigator.usb)", pattern: /navigator\.usb\b/ },
];

/** A variable that holds a secret, by its name. */
export const secretName = (name: string) => /(KEY|SECRET|TOKEN|PASSWORD|MASTER|CREDENTIAL|PRIVATE)/i.test(name) && !/^(PUBLIC|NEXT_PUBLIC)_|_(ID|ORIGIN|URL|HOST|NAME)$|SITE_KEY$/i.test(name);

export type Finding = { file: string; found: string };

/** What one file's text gives away. `secrets` maps a name to its value; values under 12 characters are too common to look for. */
export function scanText(file: string, text: string, secrets: Readonly<Record<string, string>> = {}): Finding[] {
  const found: Finding[] = [];
  for (const s of SECRET_SHAPES) if (s.pattern.test(text)) found.push({ file, found: s.name });
  for (const [name, value] of Object.entries(secrets)) if (value.length >= 12 && text.includes(value)) found.push({ file, found: `the value of ${name}` });
  for (const p of DENIED_POWERS) if (p.pattern.test(text)) found.push({ file, found: `asks for ${p.name}, which permissions-policy turns off` });
  return found;
}

/** Every file Relay serves to browsers, from these roots (files or directories; missing ones skipped). */
export const BROWSER_ROOTS = ["public/agent", "public/messenger", "public/portal", "public/widget.js", "dist/client"];

/**
 * The scripts that are there without the app's production build: what `npm run test:e2e` builds, and the
 * hand-written ones. The browser suite requires each to have been scanned. `dist/client` isn't here,
 * since only `npm run build` makes it; it's scanned whenever it's there.
 */
export const SUITE_SCRIPTS = [
  "public/agent/entry.js",
  "public/messenger/frame.js",
  "public/messenger/loader.js",
  "public/messenger/survey-card.js",
  "public/messenger/builder-panel.js",
  "public/messenger/tooltips.js",
  "public/portal/portal.js",
  "public/widget.js",
];

async function files(root: string): Promise<string[]> {
  const info = await stat(root).catch(() => null);
  if (!info) return [];
  if (info.isFile()) return [root];
  const out: string[] = [];
  for (const e of await readdir(root, { withFileTypes: true })) out.push(...(await files(join(root, e.name))));
  return out;
}

/** Scans the browser files under `roots`, and says which it read. Images and fonts are skipped; source maps are scanned too. */
export async function scanBundles(roots = BROWSER_ROOTS, secrets: Readonly<Record<string, string>> = {}) {
  const findings: Finding[] = [];
  const scanned: string[] = [];
  for (const root of roots)
    for (const file of await files(root)) {
      if (/\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|avif)$/i.test(file)) continue;
      findings.push(...scanText(file, await readFile(file, "utf8"), secrets));
      scanned.push(file);
    }
  return { scanned, findings };
}

/** This machine's secrets: from `.dev.vars` and the environment, by name. */
export async function localSecrets(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const text = await readFile(".dev.vars", "utf8").catch(() => "");
  for (const line of text.split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*"?([^"\n]*)"?\s*$/.exec(line);
    if (m && secretName(m[1])) out[m[1]] = m[2];
  }
  for (const [name, value] of Object.entries(process.env)) if (value && secretName(name) && !(name in out)) out[name] = value;
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { scanned, findings } = await scanBundles(BROWSER_ROOTS, await localSecrets());
  if (!scanned.length) {
    console.error("No browser files found. Build first (npm run agent:build, messenger:build, portal:build, build).");
    process.exit(1);
  }
  for (const f of findings) console.error(`${f.file}: ${f.found}`);
  console.log(findings.length ? `${findings.length} finding(s) in ${scanned.length} files.` : `No secrets in ${scanned.length} browser files.`);
  process.exit(findings.length ? 1 : 0);
}

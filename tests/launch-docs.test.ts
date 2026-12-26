import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { AREA_COVERAGE, OPERATOR_ONLY, SETTINGS_COVERAGE, type Coverage } from "../lib/help-coverage";
import { ARTICLES } from "../scripts/help-articles/articles";

/**
 * Phase 17 L4c1 (docs/LAUNCH_STEP10.md; decisions 37 and 44): documentation completeness. Every
 * area in the strip and every Settings page has a help article, or one planned for L4c2. What only
 * operators use is in the operator docs. And `docs/CONFIGURATION.md` lists exactly the names the
 * Workers and hosts read, with each secret marked as one.
 */
const source = (path: string) => readFileSync(path, "utf8");
const between = (text: string, start: string, end: string) => {
  const a = text.indexOf(start);
  assert.ok(a >= 0, `found ${start}`);
  const b = text.indexOf(end, a + start.length);
  assert.ok(b > a, `found ${end} after ${start}`);
  return text.slice(a, b);
};
const articleKeys = new Set(ARTICLES.map((x) => x.key));
const check = (where: string, c: Coverage) => assert.ok(articleKeys.has(c.article), `${where}: "${c.article}" is a help article`);

test("every Settings page has a help article", () => {
  const server = source("server/settings.ts");
  const body = between(server, "export async function settingsOverview", "return { pages };");
  // Page ids are the only plain hyphenated words there (as tests/empty-states.test.ts reads them).
  const listed = [...new Set([...body.matchAll(/"([a-z][a-z-]*)"/g)].map((m) => m[1]))].sort();
  assert.ok(listed.length >= 50, `Settings' pages were found (${listed.length})`);
  assert.deepEqual(Object.keys(SETTINGS_COVERAGE).sort(), listed, "SETTINGS_COVERAGE names exactly the pages Settings lists");
  for (const [page, c] of Object.entries(SETTINGS_COVERAGE)) check(`Settings › ${page}`, c);
});

test("every area in the strip has a help article", () => {
  const strip = between(source("components/relay/postgres-inbox.tsx"), 'id: "inbox",', 'id: "settings",');
  const areas = [...strip.matchAll(/\bid: "([a-z]+)",\s*\n\s*label:/g)].map((m) => m[1]);
  assert.deepEqual(areas, ["inbox", "zoe", "workflows", "knowledge", "people", "reports", "outbound", "notifications", "shortcuts"]);
  assert.deepEqual(Object.keys(AREA_COVERAGE).sort(), [...areas].sort());
  for (const [area, c] of Object.entries(AREA_COVERAGE)) check(`the ${area} area`, c);
});

test("each article L4c2 wrote for the plan covers the pages or areas it was planned for", () => {
  // L4c2 wrote the articles L4c1 planned (L4c2b, docs/LAUNCH_STEP12.md); each of those still covers
  // what it was written for.
  const covered = new Set([...Object.values(SETTINGS_COVERAGE), ...Object.values(AREA_COVERAGE)].map((c) => c.article));
  for (const key of ["email-as-a-channel", "messaging-apps", "phone-calls", "knowledge-sources", "reports", "api-webhooks-and-apps", "outbound-messages", "people-and-their-data"])
    assert.ok(covered.has(key), `${key} covers at least one page or area`);
});

test("what only operators use is explained in the operator docs", () => {
  for (const [what, { doc, mentions }] of Object.entries(OPERATOR_ONLY)) {
    assert.ok(existsSync(doc), `${what}: ${doc} exists`);
    assert.ok(source(doc).includes(mentions), `${what}: ${doc} mentions ${mentions}`);
  }
});

/** Every name a Worker or host reads: what `env.` reads, their Env types, and the config builder's. */
function namesRead() {
  const read = new Set<string>();
  const add = (text: string, pattern: RegExp) => {
    for (const m of text.matchAll(pattern)) read.add(m[1]);
  };
  for (const file of ["workers/relay.ts", "workers/status.ts", "workers/storage.ts", "workers/preview.ts", "workers/discord-gateway.ts"])
    add(source(file), /\benv\.([A-Z][A-Z0-9_]+)/g);
  const field = /^\s+([A-Z][A-Z0-9_]+)\??:/gm;
  const relay = source("workers/relay.ts");
  add(between(relay, "interface Env extends", "\n}\n"), field);
  add(between(source("workers/storage.ts"), "export interface StorageEnv", "\n}"), field);
  add(between(source("server/agent-bridge.ts"), "export interface AgentBridgeConfig", "\n}"), field);
  add(between(source("workers/status.ts"), "type StatusEnv = {", "};"), /\b([A-Z][A-Z0-9_]+)\??:/g);
  // The settings: what it reads by name, its needed ones, and those passed on as they are.
  const config = source("scripts/worker-config.mjs");
  add(config, /\benv\.([A-Z][A-Z0-9_]+)/g);
  add(config, /\b(?:id|host)\("([A-Z][A-Z0-9_]+)"\)/g);
  for (const list of ["const NEEDED = [", "const CORE_VARIABLES = [", "const UPLOADS = ["]) add(between(config, list, "];"), /"([A-Z][A-Z0-9_]+)"/g);
  add(source("scripts/deploy.ts"), /\b(?:env|secrets|settings)\.([A-Z][A-Z0-9_]+)/g);
  return read;
}

test("docs/CONFIGURATION.md lists exactly what the Workers read, with secrets marked", () => {
  const doc = source("docs/CONFIGURATION.md");
  const rows = new Map([...doc.matchAll(/^\| `([A-Z][A-Z0-9_]+)` \| ([^|]+) \|/gm)].map((m) => [m[1], m[2].trim()]));
  const read = namesRead();
  assert.ok(read.size >= 80, `names were found (${read.size})`);
  for (const name of read) assert.ok(rows.has(name), `${name} is read but not in docs/CONFIGURATION.md`);
  for (const name of rows.keys()) assert.ok(read.has(name), `${name} is in docs/CONFIGURATION.md but nothing reads it`);
  // A secret's name says so; the doc must too (Turnstile's site key is public by design).
  for (const [name, kind] of rows) {
    const secret = /SECRET|_TOKEN$|_KEY$|_KEY_ID$/.test(name) && name !== "RELAY_TURNSTILE_SITE_KEY";
    if (secret) assert.match(kind, /Secret/, `${name} is marked as a secret`);
  }
});

test("docs/LAUNCH.md covers the build plan's checklist and points only at files that exist", () => {
  const launch = source("docs/LAUNCH.md");
  for (const item of ["Security review", "Penetration test", "An uptime page", "The incident process and on-call", "Support for Relay's own support tool", "Documentation completeness", "Onboarding a brand-new workspace", "Empty states for every screen"])
    assert.ok(launch.includes(`| ${item}`), `${item} is in the checklist`);
  const paths = new Set([...launch.matchAll(/`((?:docs|lib|scripts|db|tests)\/[\w./-]+\.(?:md|ts|sql|mjs))`/g)].map((m) => m[1]));
  assert.ok(paths.size >= 10);
  for (const path of paths) assert.ok(existsSync(path), `${path} exists`);
});

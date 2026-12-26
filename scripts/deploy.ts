import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { checkDatabase, prepareDatabase, RUNTIME_ROLE } from "./deploy-database";
import { configFile, deployFolder, deploySettings, SECRETS, workerConfigs, writeConfigs } from "./worker-config.mjs";

/**
 * Preparing and checking a deployment on Relay's own hosting (docs/HOSTING_STEP1.md):
 *
 *   npm run deploy -- staging keys        generate Relay's own keys, into the deployment's own folder
 *   npm run deploy -- staging database    both schemas and the runtime role, on the database in it
 *   npm run deploy -- staging config      write the Workers' configurations
 *   npm run deploy -- staging secrets     hand the keys to the Workers (`wrangler secret bulk`)
 *   npm run deploy -- staging check       everything that must be right first; nothing is changed
 *   npm run deploy -- staging workspace … make a workspace there (`npm run workspace:create`'s own options)
 *
 * Keys live in `secrets.env` there, readable only by its owner, never in a checkout and never printed.
 */
type Env = Record<string, string | undefined>;
export type Run = (args: string[], input?: string) => Promise<{ code: number; out: string }>;
const wrangler: Run = (args, input) =>
  new Promise((done) => {
    const child = spawn("npx", ["wrangler", ...args], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, WRANGLER_SEND_METRICS: "false" } });
    let out = "";
    child.stdout.on("data", (x) => (out += x));
    child.stderr.on("data", () => undefined);
    child.on("error", () => done({ code: 1, out }));
    child.on("close", (code) => done({ code: code ?? 1, out }));
    child.stdin.end(input ?? "");
  });

/** Relay's own keys: made here once and never changed by running this again. */
export const GENERATED = ["SESSION_SECRET", "IDENTITY_MASTER", "BRIDGE_SECRET", "RELAY_CONNECTOR_KEY", "RELAY_STATUS_SECRET"];
const secretsFile = (name: string) => join(deployFolder(name), "secrets.env");
export async function readSecrets(name: string): Promise<Env> {
  const file = secretsFile(name);
  const text = await readFile(file, "utf8").catch(() => null);
  if (text === null) return {};
  if ((await stat(file)).mode & 0o077) throw new Error(`Other people on this computer can read ${file}. Run: chmod 600 "${file}"`);
  return parseEnv(text);
}
/** Adds to the file, keeping what's written there as it is. */
export async function addSecrets(name: string, values: Record<string, string>) {
  await mkdir(deployFolder(name), { recursive: true, mode: 0o700 });
  const file = secretsFile(name);
  const before = await readFile(file, "utf8").catch(() => "");
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v}`);
  await writeFile(file, before + (before && !before.endsWith("\n") ? "\n" : "") + lines.join("\n") + "\n", { mode: 0o600 });
  await chmod(file, 0o600);
}
export async function generateKeys(name: string) {
  const have = await readSecrets(name);
  const made = GENERATED.filter((x) => !have[x]);
  if (made.length) await addSecrets(name, Object.fromEntries(made.map((x) => [x, randomBytes(32).toString("hex")])));
  return made;
}

/** The secrets each Worker is given, from what the deployment has. */
export function secretsFor(worker: "core" | "app" | "status", secrets: Env): Record<string, string> {
  if (worker === "app") return secrets.BRIDGE_SECRET ? { RELAY_BRIDGE_SECRET: secrets.BRIDGE_SECRET } : {};
  const names = [...SECRETS[worker].needed, ...SECRETS[worker].optional];
  return Object.fromEntries(names.filter((x) => secrets[x]).map((x) => [x, secrets[x]!]));
}
/** Secrets a setting makes necessary: each feature needs its other half. */
export function secretsNeeded(settings: Env): string[] {
  return [
    ...SECRETS.core.needed,
    ...(settings.RELAY_STATUS_HOST ? ["RELAY_STATUS_SECRET"] : []),
    ...(settings.RELAY_SES_REGION ? ["RELAY_SES_ACCESS_KEY_ID", "RELAY_SES_SECRET_ACCESS_KEY"] : []),
    ...(settings.RELAY_SIGNUP === "on" ? ["RELAY_TURNSTILE_SECRET"] : []),
    ...(settings.RELAY_SUPPORT_OIDC_ISSUER ? ["RELAY_SUPPORT_OIDC_CLIENT_SECRET"] : []),
    ...(settings.R2_ACCOUNT_ID ? ["R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "SCAN_SERVICE_TOKEN"] : []),
    ...(settings.RELAY_BILLING_LIVE === "true" ? ["RELAY_STRIPE_SECRET_KEY", "RELAY_STRIPE_WEBHOOK_SECRET"] : []),
  ];
}
const json = (out: string, open: "{" | "[", close: "}" | "]") => {
  try {
    return JSON.parse(out.slice(out.indexOf(open), out.lastIndexOf(close) + 1));
  } catch {
    return null;
  }
};
/** What's wrong with Hyperdrive as Cloudflare has it: null when it's right. */
export function hyperdriveProblem(out: string, label: string): string | null {
  const h = json(out, "{", "}") as { caching?: { disabled?: boolean }; origin?: { user?: string } } | null;
  if (!h) return `${label}: Cloudflare didn't return it. Is its id right, and are you signed in (npx wrangler login)?`;
  // Answers are kept by the query's text, and Relay's are told apart by a setting on the transaction.
  if (h.caching?.disabled !== true) return `${label} caches answers, which could show one workspace another's. Turn caching off: npx wrangler hyperdrive update <id> --caching-disabled`;
  if (h.origin?.user !== RUNTIME_ROLE) return `${label} connects as ${h.origin?.user ?? "an unknown role"}, not ${RUNTIME_ROLE}.`;
  return null;
}

export async function checkDeployment(name: string, run: Run = wrangler, database: typeof checkDatabase = checkDatabase): Promise<string[]> {
  const problems: string[] = [];
  const settings: Env = await deploySettings(name);
  const secrets = await readSecrets(name);
  let configs: ReturnType<typeof workerConfigs> | null = null;
  try {
    configs = workerConfigs(name, settings);
  } catch (e) {
    problems.push((e as Error).message);
  }
  if (!(await stat("dist/server/index.js").catch(() => null))) problems.push("The app isn't built. Run npm run build.");
  const missing = secretsNeeded(settings).filter((x) => !secrets[x]);
  if (missing.length) problems.push(`Missing keys: ${missing.join(", ")}.`);
  const short = GENERATED.filter((x) => secrets[x] && secrets[x]!.length < 32);
  if (short.length) problems.push(`Too short, at least 32 characters: ${short.join(", ")}.`);
  if (secrets.ANTHROPIC_API_KEY && !settings.RELAY_VECTORIZE_INDEX) problems.push("There's an Anthropic key but no RELAY_VECTORIZE_INDEX, so Zoe can't answer. Set both, or neither.");
  if (!secrets.DATABASE_URL || !secrets.RELAY_OPERATOR_DATABASE_URL) problems.push("The database isn't prepared. Run the database step.");
  else problems.push(...(await database(secrets.DATABASE_URL, secrets.RELAY_OPERATOR_DATABASE_URL).catch(() => ["The database couldn't be reached or read."])));
  if (configs) {
    const of = (x: "core" | "app" | "status") => (configs as Record<string, unknown>)[x];
    await Promise.all([
      ...configs.core.hyperdrive.map(async (h: { binding: string; id: string }) => {
        const wrong = hyperdriveProblem((await run(["hyperdrive", "get", h.id])).out, h.binding);
        if (wrong) problems.push(wrong);
      }),
      ...(["core", "app", "status"] as const)
        .filter(of)
        .map(async (worker) => {
          const listed = json((await run(["secret", "list", "--config", configFile(name, worker), "--format", "json"])).out, "[", "]") as { name: string }[] | null;
          const has = new Set((listed ?? []).map((x) => x.name));
          const gone = Object.keys(secretsFor(worker, secrets)).filter((x) => !has.has(x));
          if (gone.length) problems.push(`The ${worker} Worker hasn't been given: ${gone.join(", ")}. Run the secrets step.`);
        }),
    ]);
  }
  return problems;
}

async function main([name, step, ...rest]: string[]) {
  deployFolder(name);
  if (step === "keys") {
    const made = await generateKeys(name);
    console.log(made.length ? `Made ${made.length} keys: ${made.join(", ")}.` : "Every key was already there. Nothing changed.");
    console.log(`They're in ${secretsFile(name)}. Keep a copy in your password manager: without them, stored credentials can't be read again.`);
  } else if (step === "database") {
    const secrets = await readSecrets(name);
    if (!secrets.DATABASE_URL) throw new Error(`Add DATABASE_URL (the owner's direct address) to ${secretsFile(name)} first.`);
    const password = secrets.RELAY_OPERATOR_DATABASE_URL ? new URL(secrets.RELAY_OPERATOR_DATABASE_URL).password : undefined;
    const { runtimeUrl } = await prepareDatabase(secrets.DATABASE_URL, { password, log: console.log });
    if (!secrets.RELAY_OPERATOR_DATABASE_URL) await addSecrets(name, { RELAY_OPERATOR_DATABASE_URL: runtimeUrl });
    const problems = await checkDatabase(secrets.DATABASE_URL, runtimeUrl);
    if (problems.length) throw new Error(problems.join("\n"));
    console.log("Checked: the Workers' role can't bypass row-level security, own a table or change the schema.");
  } else if (step === "config") {
    const configs = await writeConfigs(name, await deploySettings(name));
    console.log(`Wrote ${Object.keys(configs).join(", ")}. Nothing was deployed.`);
  } else if (step === "secrets") {
    const secrets = await readSecrets(name);
    const configs = await writeConfigs(name, await deploySettings(name));
    for (const worker of ["core", "app", "status"] as const) {
      if (!(worker in configs)) continue;
      const values = secretsFor(worker, secrets);
      const { code } = await wrangler(["secret", "bulk", "--config", configFile(name, worker)], JSON.stringify(values));
      if (code) throw new Error(`The ${worker} Worker's keys weren't accepted. Are you signed in (npx wrangler login), and is it deployed?`);
      console.log(`The ${worker} Worker has: ${Object.keys(values).join(", ")}.`);
    }
  } else if (step === "check") {
    await writeConfigs(name, await deploySettings(name)).catch(() => undefined);
    const problems = await checkDeployment(name);
    if (problems.length) throw new Error(`Not ready:\n- ${problems.join("\n- ")}`);
    console.log("Ready to deploy.");
  } else if (step === "workspace") {
    const [settings, secrets] = [await deploySettings(name), await readSecrets(name)];
    const env = { ...process.env, RELAY_APP_DOMAIN: settings.RELAY_APP_DOMAIN, RELAY_IDENTITY_MASTER: secrets.IDENTITY_MASTER, RELAY_CONNECTOR_KEY: secrets.RELAY_CONNECTOR_KEY, RELAY_OPERATOR_DATABASE_URL: secrets.RELAY_OPERATOR_DATABASE_URL };
    const child = spawn("node", ["--import", "tsx", "scripts/create-workspace.ts", ...rest], { stdio: "inherit", env });
    process.exitCode = await new Promise<number>((done) => child.on("close", (code) => done(code ?? 1)));
  } else throw new Error("Use: npm run deploy -- staging|production keys|database|config|secrets|check|workspace");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch((e) => {
    // A database driver's own message can hold an address or a name: only the words written here are shown.
    const known = e instanceof Error && e.constructor === Error && !("code" in e);
    console.error(known ? e.message : "That didn't work, and nothing more is shown because it could hold a password. Check the address and that the database is reachable.");
    process.exitCode = 1;
  });

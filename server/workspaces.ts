import { assert, DomainError, tenant, type Connect, type Sql } from "./db";
import { seedFoundation } from "./people";
import { recordAudit } from "./audit";
import { inviteOwner, type AccountsEnvironment } from "./accounts";
import { websiteOrigin } from "./channel-settings";
import { isPlan, setFirstPlan } from "./plans";

/**
 * Phase 17 L1a (docs/LAUNCH_PLAN.md, decisions 1, 8 and 9; docs/LAUNCH_STEP1.md): making a workspace,
 * and finding one by its address.
 *
 * - **Addresses.** A workspace is at `<address>.<Relay's domain>`. The address → workspace map lives
 *   in the reserved tenant `__addresses__` (no workspace row, like `__directory__`), read and written
 *   only here. The host's signed proof names the address; `workspaceFromProof` turns it into the
 *   workspace before any route runs, and an unknown address is simply not found.
 * - **Making a workspace** (`createWorkspace`): the address is claimed first, in its own
 *   transaction, so two operators can't take the same one; then, in the new workspace's own tenant,
 *   the foundation (roles, the brand under its name, office hours, an identity key, every product
 *   flag on, the plan) and an invitation for its owner, emailed with a link to the workspace's
 *   address. If making it fails, the address is released. Nobody is a teammate until the owner
 *   accepts, so no seat is taken by a placeholder.
 *
 * Only the operator command (`npm run workspace:create`, `scripts/create-workspace.ts`) calls
 * `createWorkspace` in L1a; the self-serve sign-up (L1b) will call it too.
 */
export const ADDRESSES = "__addresses__";
export const inAddresses = <T>(connect: Connect, work: (db: Sql) => Promise<T>) => tenant(connect, ADDRESSES, work);

/** Names Relay keeps for itself (its own hosts, and words that would mislead a customer). */
export const RESERVED_ADDRESSES = new Set([
  "www", "app", "api", "admin", "status", "ops", "help", "docs", "support", "mail", "email", "smtp",
  "relay", "auth", "login", "signin", "signup", "account", "accounts", "billing", "static", "assets",
  "cdn", "files", "uploads", "messenger", "portal", "dev", "test", "staging", "demo-relay", "security",
  "abuse", "postmaster", "root", "system", "internal", "oauth", "webhooks", "developers",
]);

/** Why an address can't be used, in words for whoever chose it; null when it can. */
export function addressProblem(value: unknown): string | null {
  const a = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!/^[a-z][a-z0-9-]{1,38}[a-z0-9]$/.test(a) || a.includes("--"))
    return "Use 3 to 40 lowercase letters, numbers and single hyphens, starting with a letter and not ending with a hyphen.";
  // (Punycode, "xn--…", is refused above with every double hyphen.)
  if (RESERVED_ADDRESSES.has(a)) return "That address is kept by Relay. Choose another.";
  return null;
}

// An address names the same workspace for good (addresses aren't changed or released once a workspace
// exists), so a found one is remembered by the process; one not found is asked again next time.
// Per database (tests and the local relay open several).
const remembered = new WeakMap<Connect, Map<string, string>>();
/** The workspace at an address, or null (an address that can't exist is never looked up). */
export async function workspaceAt(connect: Connect, address: string): Promise<string | null> {
  if (!/^[a-z0-9-]{1,63}$/.test(address)) return null;
  let found = remembered.get(connect);
  if (!found) remembered.set(connect, (found = new Map()));
  const known = found.get(address);
  if (known) return known;
  const w = await inAddresses(connect, async (db) => (await db.query<{ target: string }>("SELECT target FROM workspace_addresses WHERE workspace_id=$1 AND address=$2", [ADDRESSES, address])).rows[0]?.target ?? null);
  if (w) {
    if (found.size > 10_000) found.clear();
    found.set(address, w);
  }
  return w;
}

/** A workspace's own address, or null for one that has none (a test pair, or made before L1a). */
export async function addressOf(connect: Connect, workspace: string): Promise<string | null> {
  return inAddresses(connect, async (db) => (await db.query<{ address: string }>("SELECT address FROM workspace_addresses WHERE workspace_id=$1 AND target=$2", [ADDRESSES, workspace])).rows[0]?.address ?? null);
}

/**
 * The workspace a host's signed proof is for: an address (a host on Relay's domain), else the one
 * workspace the host is configured with. Called before any route, sign-in included.
 */
export async function workspaceFromProof(connect: Connect, claims: Record<string, unknown>): Promise<string> {
  if (typeof claims.address === "string") {
    const w = await workspaceAt(connect, claims.address);
    assert(w, "NO_WORKSPACE", "There's no Relay workspace at this address.", 404);
    return w!;
  }
  assert(typeof claims.workspace === "string" && claims.workspace, "FORBIDDEN", "Request signature does not match.", 401);
  return claims.workspace as string;
}

/** Where a workspace is reached: `https://<address>.<domain>` (http on a local domain, with its port). */
export function workspaceOrigin(address: string, appDomain: string) {
  const local = /(^|\.)localhost(:\d+)?$/.test(appDomain);
  return `${local ? "http" : "https"}://${address}.${appDomain}`;
}

export type CreateWorkspaceEnvironment = AccountsEnvironment & {
  /** The master secret identity keys are wrapped with (the API's `identityMaster`). */
  identityMaster: string;
  /** Relay's domain for workspace addresses (`RELAY_APP_DOMAIN`), with a port locally. */
  appDomain: string;
};

export type CreatedWorkspace = { workspace: string; address: string; origin: string; invitation: { id: string; emailed: boolean; link: string } };

export async function createWorkspace(
  connect: Connect,
  env: CreateWorkspaceEnvironment,
  input: { address: unknown; name: unknown; ownerEmail: unknown; ownerName?: unknown; website?: unknown; plan?: unknown; createdBy: string },
): Promise<CreatedWorkspace> {
  const address = typeof input.address === "string" ? input.address.trim().toLowerCase() : "";
  const problem = addressProblem(address);
  if (problem) throw new DomainError("INVALID_FIELD", problem, 400, { field: "address" });
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 80) throw new DomainError("INVALID_FIELD", "Give the workspace a name of up to 80 characters.", 400, { field: "name" });
  const origins = input.website ? [websiteOrigin(input.website)] : [];
  const plan = input.plan ?? "starter";
  if (!isPlan(plan)) throw new DomainError("INVALID_FIELD", "Choose a plan: starter, pro or enterprise.", 400, { field: "plan" });
  assert(input.createdBy.trim(), "INVALID_FIELD", "Say who is making the workspace.");
  assert(env.appDomain, "CONFIGURATION", "Relay's domain for workspace addresses isn't set (RELAY_APP_DOMAIN).", 503);
  const ownerName = typeof input.ownerName === "string" ? input.ownerName : "";

  const workspace = "ws_" + [...crypto.getRandomValues(new Uint8Array(12))].map((b) => "abcdefghijklmnopqrstuvwxyz234567"[b % 32]).join("");
  // The address first, in its own transaction: unique, so a second claim of it fails here.
  const claimed = await inAddresses(connect, async (db) =>
    (
      await db.query("INSERT INTO workspace_addresses(workspace_id,address,target,created_by) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING address", [
        ADDRESSES,
        address,
        workspace,
        input.createdBy.slice(0, 120),
      ])
    ).rows.length,
  );
  if (!claimed) throw new DomainError("ADDRESS_TAKEN", "That address is taken. Choose another.", 409, { field: "address" });
  const origin = workspaceOrigin(address, env.appDomain);
  try {
    const invitation = await tenant(connect, workspace, async (db) => {
      // The operator, as this transaction's actor: the audit log names them.
      await db.query("SELECT set_config('relay.actor_name',$1,true), set_config('relay.actor_via','operator',true)", [`Relay operator: ${input.createdBy.slice(0, 80)}`]);
      await seedFoundation(db, workspace, "invitation", {
        origins,
        master: env.identityMaster,
        identitySecret: crypto.getRandomValues(new Uint8Array(32)),
        name,
        placeholderTeammate: false,
        allFeatures: true,
      });
      await setFirstPlan(db, workspace, plan, `operator:${input.createdBy.slice(0, 80)}`);
      await recordAudit(db, workspace, "workspace.created", { type: "workspace", id: workspace, name }, { address, plan });
      return inviteOwner(db, workspace, env, origin, { email: input.ownerEmail, name: ownerName });
    });
    return { workspace, address, origin, invitation };
  } catch (e) {
    // Nothing of the workspace was committed: its address is free again.
    await inAddresses(connect, (db) => db.query("DELETE FROM workspace_addresses WHERE workspace_id=$1 AND address=$2 AND target=$3", [ADDRESSES, address, workspace])).catch(() => {});
    throw e;
  }
}

/** Give an existing workspace (one made before L1a, such as the local demo) its address. */
export async function assignAddress(connect: Connect, workspace: string, address: string, by: string) {
  await inAddresses(connect, (db) =>
    db.query("INSERT INTO workspace_addresses(workspace_id,address,target,created_by) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING", [ADDRESSES, address, workspace, by]),
  );
}

/**
 * Workspaces given an address since `since`: the hosted sweep registers them (a workspace made by the
 * operator command has had no request yet), and the local relay sweeps them.
 */
export async function addressedSince(connect: Connect, since: Date): Promise<string[]> {
  return inAddresses(connect, async (db) =>
    (await db.query<{ target: string }>("SELECT target FROM workspace_addresses WHERE workspace_id=$1 AND created_at>=$2 ORDER BY created_at", [ADDRESSES, since])).rows.map((r) => r.target),
  );
}

import { SignJWT } from "jose";
import { assert, DomainError, tenant, type Connect, type Sql } from "./db";
import { identityIssuer, unwrapIdentityKey } from "./identity";
import { can, isSupport } from "./policy";

/**
 * Phase 17 L3b (docs/LAUNCH_STEP7.md): Relay supports Relay.
 *
 * - **Relay's own workspace** is a workspace in this deployment, named by `RELAY_HELP_WORKSPACE`
 *   (decision 30). Relay's team answers there, in its own inbox.
 * - **Help** in the agent app opens that workspace's messenger, signed in as the teammate. The API
 *   signs their identity token with Relay's workspace's own identity key, read in its own tenant in
 *   a separate transaction, and boots the messenger itself (`bootMessenger`), so no workspace
 *   address has to be among Relay's brand's websites.
 * - **What Relay's team learns** is the teammate's name, sign-in email, workspace id and role
 *   (`relay_workspace`, `relay_role`), never conversation data (decision 32). The attributes are
 *   kept only where Relay's workspace defines them with the messenger allowed to write them.
 * - **Support access** is offered beside it to teammates who may manage security, through the same
 *   routes and checks as Settings › Support access (decision 33).
 */
export type HelpEnvironment = { workspace: string; brand: string };
export const HELP_ATTRIBUTES = { workspace: "relay_workspace", role: "relay_role" } as const;
/** The identity token lives only as long as the boot that carries it needs. */
const TOKEN_SECONDS = 300;
const NO_EMAIL = "Help needs the email you sign in with. Sign in with your email and password, or single sign-on, to write to Relay's team.";

/** Whether this principal sees Help: it's set up, they're a teammate (never Relay support), and this isn't Relay's own workspace. */
export const helpShown = (help: HelpEnvironment | undefined, w: string, principal: string) => !!help && w !== help.workspace && !isSupport(principal);

/** What the account menu needs: whether to show Help, and whether to offer support access there. */
export async function helpCapabilities(db: Sql, w: string, principal: string, help: HelpEnvironment | undefined) {
  if (!helpShown(help, w, principal)) return { help: false, supportAccess: false };
  const flag = (
    await db.query("SELECT 1 FROM workspace_features WHERE workspace_id=$1 AND name='security_v1' AND enabled", [w])
  ).rows.length;
  return { help: true, supportAccess: !!flag && (await can(db, w, principal, "security.manage")) };
}

type Me = { id: string; name: string; role: string; email: string | null };

/** The teammate asking, with their role's name and sign-in email (a password's, else single sign-on's). Every teammate may ask. */
async function teammate(db: Sql, w: string, principal: string): Promise<Me> {
  assert(!isSupport(principal), "FORBIDDEN", "Relay support can't write to Relay's team from here.", 403);
  const me = (
    await db.query<Me>(
      `SELECT t.id,t.name,r.name AS role,
         COALESCE((SELECT c.email FROM teammate_credentials c WHERE c.workspace_id=t.workspace_id AND c.teammate_id=t.id),
           (SELECT i.email FROM sso_identities i WHERE i.workspace_id=t.workspace_id AND i.teammate_id=t.id ORDER BY i.last_sign_in_at DESC NULLS LAST LIMIT 1)) AS email
       FROM teammates t JOIN roles r ON r.workspace_id=t.workspace_id AND r.id=t.role_id
       WHERE t.workspace_id=$1 AND t.principal_id=$2`,
      [w, principal],
    )
  ).rows[0];
  assert(me, "FORBIDDEN", "You do not have permission for this action.", 403);
  return me!;
}

/** The identity token for Relay's workspace: who the teammate is, and their workspace id and role as attributes. */
export async function helpToken(key: { kid: string; secret: Uint8Array }, help: HelpEnvironment, w: string, me: Me & { email: string }, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  return new SignJWT({
    email: me.email,
    name: me.name,
    workspace_id: help.workspace,
    attributes: { [HELP_ATTRIBUTES.workspace]: w, [HELP_ATTRIBUTES.role]: me.role },
  })
    .setProtectedHeader({ alg: "HS256", kid: key.kid })
    .setIssuer(identityIssuer(help.workspace))
    .setAudience("relay-messenger")
    .setSubject(helpUserId(w, me.id))
    .setIssuedAt(iat)
    .setExpirationTime(iat + TOKEN_SECONDS)
    .sign(key.secret);
}
/** One person per workspace they're a teammate in: the same email in two workspaces is two people to Relay's team. */
export const helpUserId = (w: string, teammateId: string) => `${w}:${teammateId}`;

/** Relay's workspace's current identity key (its first slot), unwrapped. */
async function identityKey(connect: Connect, help: HelpEnvironment, master: string) {
  const row = await tenant(connect, help.workspace, async (db) =>
    (await db.query<{ kid: string; wrapped_key: string }>("SELECT kid,wrapped_key FROM identity_keys WHERE workspace_id=$1 ORDER BY slot LIMIT 1", [help.workspace])).rows[0],
  );
  assert(row, "HELP_UNAVAILABLE", "Relay's help isn't set up for this deployment.", 503);
  return { kid: row!.kid, secret: await unwrapIdentityKey(row!.wrapped_key, master, help.workspace, row!.kid) };
}

/**
 * Opens Help: signs the teammate in to Relay's workspace and boots its messenger for them. `boot` is
 * `bootMessenger`, passed in so this module needn't import the API's (and the API imports this).
 * The teammate's workspace is read in its own transaction, Relay's in another: never one statement.
 */
export async function openHelp<B>(
  connect: Connect,
  w: string,
  principal: string,
  p: Record<string, unknown>,
  env: { help?: HelpEnvironment; identityMaster: string },
  boot: (p: Record<string, unknown>) => Promise<B>,
) {
  const help = env.help;
  assert(help && w !== help.workspace, "HELP_UNAVAILABLE", "Relay's help isn't set up for this deployment.", 503);
  assert(typeof p.deviceToken === "string" && p.deviceToken.length >= 32 && p.deviceToken.length <= 200, "DEVICE_TOKEN_REQUIRED", "A device token is required.");
  const me = await tenant(connect, w, (db) => teammate(db, w, principal));
  assert(me.email, "HELP_NO_EMAIL", NO_EMAIL, 409);
  const key = await identityKey(connect, help!, env.identityMaster);
  const jwt = await helpToken(key, help!, w, { ...me, email: me.email! });
  // Relay's messenger switched off (or its brand gone) is Relay's problem, said as such: never the
  // boot's own words about "this workspace", which the teammate would read as theirs.
  return boot({
    workspaceId: help!.workspace,
    brandId: help!.brand,
    deviceToken: p.deviceToken,
    user: { userId: helpUserId(w, me.id), email: me.email, name: me.name, jwt },
    // The agent app's address, with no path beyond it: Relay's team sees which workspace address, never a conversation.
    pageUrl: p.pageUrl,
    timezone: p.timezone,
    locale: p.locale,
  }).catch((e: unknown) => {
    if (e instanceof DomainError && ["FEATURE_DISABLED", "BRAND_NOT_FOUND"].includes(e.code))
      throw new DomainError("HELP_UNAVAILABLE", "Relay's help isn't available just now. Try again in a while.", 503);
    throw e;
  });
}

/**
 * Which pages may frame Relay's own messenger page: the agent app at one of this deployment's
 * workspace addresses (`<address>.<RELAY_APP_DOMAIN>`, https, or http on a localhost domain), or a
 * host named in `RELAY_HELP_PARENTS`. Only Relay's workspace is framed this way (`messengerAsset`).
 * The page loads nothing until the app hands it a boot, and anonymous boots still need the brand's
 * own websites.
 */
export function helpParent(origin: string | null, parents: { appDomain?: string; origins?: string[] }) {
  if (!origin) return false;
  if (parents.origins?.includes(origin)) return true;
  const domain = parents.appDomain?.toLowerCase();
  if (!domain) return false;
  try {
    const u = new URL(origin);
    if (u.origin !== origin) return false;
    const local = /(^|\.)localhost(:\d+)?$/.test(domain);
    if (u.protocol !== "https:" && !(local && u.protocol === "http:")) return false;
    const host = u.host.toLowerCase();
    return host.endsWith("." + domain) && /^[a-z0-9-]{1,63}$/.test(host.slice(0, -(domain.length + 1)));
  } catch {
    return false;
  }
}

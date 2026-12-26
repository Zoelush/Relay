import { answeredHere } from "./no-redirect";
import { assert, DomainError, tenant, type Connect, type Sql } from "./db";
import { enqueueJob } from "./jobs";
import { seal } from "./connectors";
import { hashPassword, passwordProblem } from "./passwords";
import { actAs, startSession, type ClientInfo } from "./accounts";
import { recordAudit } from "./audit";
import { startFirstTrial } from "./plans";
import { makeWorkspace, workspaceAt, workspaceOrigin, type CreateWorkspaceEnvironment } from "./workspaces";
import { addressProblem } from "../lib/workspace-address";

/**
 * Phase 17 L1b (docs/LAUNCH_PLAN.md, decisions 1 and 10 to 12; docs/LAUNCH_STEP2.md): self-serve
 * sign-up, off unless the deployment turns it on (`RELAY_SIGNUP=on`).
 *
 * 1. **The form** (`/signup` on Relay's own domain) sends an email, a company name and the address
 *    the customer chose. Before anything is kept, the bot check (Cloudflare Turnstile behind
 *    `HumanCheck`) and the rate limits: 5 an hour from one IP address, 3 a day to one email, and
 *    Relay-wide no more than the daily cap of workspaces made. The limits are counted from the
 *    requests themselves, which keep a keyed hash of the IP, never the IP.
 * 2. **The email** carries a single-use link to `<address>.<domain>/welcome`, valid for a day. It
 *    goes through the one alert email path (`email.alert`, kind `signup`), from the sign-up tenant,
 *    sealed until sent. The address is held for that day, so nobody else can sign up for it.
 * 3. **The link** opens at the new workspace's own address, so the session cookie lands where the
 *    workspace will live. The customer chooses their name and password, then `makeWorkspace` (the one
 *    way workspaces are made) creates the workspace with them as its owner, signed in, on the trial.
 *
 * Requests live in the reserved tenant `__signups__` (no customer data of any workspace), read and
 * written only here, and are pruned two days after they're made (`pruneSignups`).
 */
export const SIGNUPS = "__signups__";
const inSignups = <T>(connect: Connect, work: (db: Sql) => Promise<T>) => tenant(connect, SIGNUPS, work);

/** The limits (decision 12). The daily cap can be changed by the deployment (`RELAY_SIGNUP_DAILY_CAP`). */
export const SIGNUP_LIMITS = { perIpHour: 5, perEmailDay: 3, dailyCap: 200, linkHours: 24, keptHours: 48 };

/** The bot check (decision 11): Cloudflare Turnstile deployed, a stand-in in tests and the local relay. */
export type HumanCheck = {
  /** The widget's site key for the form; null for the stand-in. */
  siteKey: string | null;
  /** Whether the token the widget gave proves a person; throws if the check can't be reached. */
  verify(token: unknown, ip: string | null): Promise<boolean>;
};
/** The stand-in's tokens: the form's stand-in widget gives `STAND_IN_PASS`. */
export const STAND_IN_PASS = "stand-in-pass";
export const standInHumanCheck: HumanCheck = { siteKey: null, verify: async (token) => token === STAND_IN_PASS };
/** Cloudflare Turnstile's server-side check (siteverify). Only this function calls it. */
export function turnstile(siteKey: string, secret: string, send: typeof fetch = fetch): HumanCheck {
  return {
    siteKey,
    async verify(token, ip) {
      if (typeof token !== "string" || !token || token.length > 2048) return false;
      const form = new URLSearchParams({ secret, response: token });
      if (ip) form.set("remoteip", ip);
      const r = answeredHere(await send("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form, redirect: "manual", signal: AbortSignal.timeout(10_000) }));
      if (!r.ok) throw new DomainError("UNAVAILABLE", "Sign-up's check isn't answering. Try again in a minute.", 503);
      return ((await r.json()) as { success?: boolean }).success === true;
    },
  };
}

export type SignupEnvironment = CreateWorkspaceEnvironment & {
  enabled: boolean;
  humanCheck: HumanCheck;
  dailyCap?: number;
  /** Runs the sign-up tenant's queued email at once (the local relay; hosted, the sweep). */
  dispatchJobs?: (workspace: string) => Promise<void>;
};

const SIGNUP_OFF = () => new DomainError("NOT_FOUND", "Endpoint unavailable.", 404);
const INVALID_LINK = () => new DomainError("SIGNUP_INVALID", "This link isn't valid any more. Start again at sign-up.", 404);
const random = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"[b % 62]).join("");
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (s: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
/** A keyed hash of the IP address: enough to count, never the address itself. */
async function ipHash(master: string, ip: string | null) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(master), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("signup-ip:" + (ip ?? "unknown"))));
}
function normalEmail(v: unknown) {
  const e = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || e.length > 320) throw new DomainError("INVALID_FIELD", "Enter your work email address.", 400, { field: "email" });
  return e;
}
function companyName(v: unknown) {
  const n = typeof v === "string" ? v.trim() : "";
  if (!n || n.length > 80) throw new DomainError("INVALID_FIELD", "Enter your company's name, up to 80 characters.", 400, { field: "company" });
  return n;
}

let ensured = new WeakSet<Connect>();
/** The sign-up tenant's workspace row, with email on, so its verification emails pass the one alert path's checks. */
async function ensureSignupTenant(connect: Connect) {
  if (ensured.has(connect)) return;
  await inSignups(connect, async (db) => {
    await db.query(
      `INSERT INTO workspace(id,workspace_id,owner_id,brand,greeting,color,availability) VALUES($1,$1,'relay','Relay','','#000000','offline') ON CONFLICT (id) DO NOTHING`,
      [SIGNUPS],
    );
    await db.query("INSERT INTO workspace_features(workspace_id,name,enabled) VALUES($1,'channels_v1',true),($1,'channel_email_v1',true) ON CONFLICT (workspace_id,name) DO UPDATE SET enabled=true", [SIGNUPS]);
  });
  ensured.add(connect);
}
/** For tests that open a fresh database on a reused connection function. */
export const forgetSignupTenant = () => {
  ensured = new WeakSet();
};

/** What the form needs to draw itself: whether sign-up is open, and the bot check's site key. */
export function signupInfo(env: SignupEnvironment | undefined) {
  if (!env?.enabled) throw SIGNUP_OFF();
  return { open: true, siteKey: env.humanCheck.siteKey, domain: env.appDomain };
}

/** Whether an address can be had, as the customer types: its problem, else whether it's free. */
export async function checkAddress(connect: Connect, env: SignupEnvironment | undefined, body: Record<string, unknown>) {
  if (!env?.enabled) throw SIGNUP_OFF();
  const address = typeof body.address === "string" ? body.address.trim().toLowerCase() : "";
  const problem = addressProblem(address);
  if (problem) return { address, available: false, problem };
  const free = !(await workspaceAt(connect, address)) && !(await inSignups(connect, (db) => heldBy(db, address)));
  return { address, available: free, problem: free ? null : "That address is taken. Choose another." };
}
/** Who holds an address with a link not yet used or expired, if anyone. */
async function heldBy(db: Sql, address: string) {
  return (await db.query<{ email: string }>("SELECT email FROM signup_requests WHERE workspace_id=$1 AND address=$2 AND used_at IS NULL AND outcome='sent' AND expires_at>now() LIMIT 1", [SIGNUPS, address])).rows[0]?.email ?? null;
}

/**
 * The form: checks, then a request and its email. Answers the same whether or not the email already
 * has a workspace somewhere (an address is per workspace; one email may own several). The link is
 * returned to the caller for tests and is never sent back to the browser.
 */
export async function requestSignup(connect: Connect, env: SignupEnvironment | undefined, body: Record<string, unknown>, client: ClientInfo): Promise<{ sent: true; email: string; link: string }> {
  if (!env?.enabled) throw SIGNUP_OFF();
  const email = normalEmail(body.email);
  const company = companyName(body.company);
  const address = typeof body.address === "string" ? body.address.trim().toLowerCase() : "";
  const problem = addressProblem(address);
  if (problem) throw new DomainError("INVALID_FIELD", problem, 400, { field: "address" });
  assert(env.appDomain, "CONFIGURATION", "Relay's domain for workspace addresses isn't set (RELAY_APP_DOMAIN).", 503);
  if (!(await env.humanCheck.verify(body.check, client.ip ?? null)))
    throw new DomainError("HUMAN_CHECK_FAILED", "Relay couldn't confirm you're a person. Try the check again.", 400, { field: "check" });
  if (await workspaceAt(connect, address)) throw new DomainError("ADDRESS_TAKEN", "That address is taken. Choose another.", 409, { field: "address" });
  await ensureSignupTenant(connect);
  const ip = await ipHash(env.identityMaster, client.ip ?? null);
  const cap = env.dailyCap ?? SIGNUP_LIMITS.dailyCap;
  const token = `relay_sup_${random(40)}`;
  const link = `${workspaceOrigin(address, env.appDomain)}/welcome#${token}`;
  const outcome = await inSignups(connect, async (db) => {
    // One request at a time for an address, so two people can't both be sent a link for it.
    await db.query("SELECT pg_advisory_xact_lock(hashtext('signup:' || $1))", [address]);
    const count = async (sql: string, values: unknown[]) => Number((await db.query<{ n: number }>(sql, values)).rows[0].n);
    if ((await count("SELECT count(*)::int AS n FROM signup_requests WHERE workspace_id=$1 AND ip_hash=$2 AND outcome='sent' AND created_at>now()-interval '1 hour'", [SIGNUPS, ip])) >= SIGNUP_LIMITS.perIpHour)
      return "ip" as const;
    if ((await count("SELECT count(*)::int AS n FROM signup_requests WHERE workspace_id=$1 AND email=$2 AND outcome='sent' AND created_at>now()-interval '1 day'", [SIGNUPS, email])) >= SIGNUP_LIMITS.perEmailDay)
      return "email" as const;
    if ((await count("SELECT count(*)::int AS n FROM signup_requests WHERE workspace_id=$1 AND used_at>now()-interval '1 day'", [SIGNUPS])) >= cap) {
      // Kept (with no link), so the operations check sees sign-up turning people away.
      await db.query("INSERT INTO signup_requests(workspace_id,id,email,company,address,ip_hash,outcome,expires_at) VALUES($1,$2,$3,$4,$5,$6,'capped',now())", [SIGNUPS, crypto.randomUUID(), email, company, address, ip]);
      return "capped" as const;
    }
    const holder = await heldBy(db, address);
    if (holder && holder !== email) return "held" as const;
    // A newer link for the same address and email replaces the older one.
    if (holder) await db.query("UPDATE signup_requests SET expires_at=now() WHERE workspace_id=$1 AND address=$2 AND email=$3 AND used_at IS NULL AND outcome='sent' AND expires_at>now()", [SIGNUPS, address, email]);
    const id = crypto.randomUUID();
    await db.query(
      "INSERT INTO signup_requests(workspace_id,id,email,company,address,token_hash,ip_hash,outcome,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,'sent',now()+($8::int*interval '1 hour'))",
      [SIGNUPS, id, email, company, address, await sha256(token), ip, SIGNUP_LIMITS.linkHours],
    );
    if (env.key) {
      const alert = crypto.randomUUID();
      await db.query("INSERT INTO email_alerts(workspace_id,id,kind,signup_request_id,address,link_sealed) VALUES($1,$2,'signup',$3,$4,$5)", [
        SIGNUPS,
        alert,
        id,
        email,
        await seal(env.key, SIGNUPS, alert, "signup_link", link),
      ]);
      await enqueueJob(db, SIGNUPS, "email.alert", { alertId: alert }, {});
    }
    return "sent" as const;
  });
  if (outcome === "ip") throw new DomainError("RATE_LIMITED", "Too many sign-ups from here. Try again in an hour.", 429);
  if (outcome === "email") throw new DomainError("RATE_LIMITED", "We've sent this email address several links today. Use the latest one, or try again tomorrow.", 429);
  if (outcome === "capped") throw new DomainError("SIGNUP_FULL", "Relay has taken all the sign-ups it can for today. Try again tomorrow.", 429);
  if (outcome === "held") throw new DomainError("ADDRESS_TAKEN", "That address is taken. Choose another.", 409, { field: "address" });
  await env.dispatchJobs?.(SIGNUPS).catch(() => {});
  return { sent: true, email, link };
}

type OpenRequest = { id: string; email: string; company: string; address: string };
async function openRequest(db: Sql, token: unknown, address: string | null, lock = false): Promise<OpenRequest> {
  if (typeof token !== "string" || !/^relay_sup_[A-Za-z0-9]{40}$/.test(token)) throw INVALID_LINK();
  const r = (
    await db.query<OpenRequest>(
      `SELECT id,email,company,address FROM signup_requests WHERE workspace_id=$1 AND token_hash=$2 AND used_at IS NULL AND expires_at>now()${lock ? " FOR UPDATE" : ""}`,
      [SIGNUPS, await sha256(token)],
    )
  ).rows[0];
  // A link opened at another address than the one it was made for isn't valid there.
  if (!r || r.address !== address) throw INVALID_LINK();
  return r;
}

/** The welcome page: what the link is for, at the address it was made for. */
export async function readSignup(connect: Connect, env: SignupEnvironment | undefined, token: unknown, address: string | null) {
  if (!env?.enabled) throw SIGNUP_OFF();
  const r = await inSignups(connect, (db) => openRequest(db, token, address));
  return { email: r.email, company: r.company, address: r.address, origin: workspaceOrigin(r.address, env.appDomain) };
}

/**
 * The link used: the workspace made, with the customer as its owner, signed in, on the trial. The
 * request is marked used first (so a link can't make two workspaces) and given back if making the
 * workspace fails, so the customer can try again.
 */
export async function completeSignup(connect: Connect, env: SignupEnvironment | undefined, body: Record<string, unknown>, address: string | null, client: ClientInfo) {
  if (!env?.enabled) throw SIGNUP_OFF();
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
  if (!name) throw new DomainError("INVALID_FIELD", "Enter your name.", 400, { field: "name" });
  const r = await inSignups(connect, (db) => openRequest(db, body.token, address));
  const problem = passwordProblem(body.password, r.email);
  if (problem) throw new DomainError("INVALID_FIELD", problem, 400, { field: "password" });
  const claimed = await inSignups(connect, async (db) => {
    const open = await openRequest(db, body.token, address, true);
    await db.query("UPDATE signup_requests SET used_at=now() WHERE workspace_id=$1 AND id=$2", [SIGNUPS, open.id]);
    return open;
  });
  try {
    const made = await makeWorkspace(
      connect,
      env,
      { address: claimed.address, name: claimed.company, createdBy: `sign-up: ${claimed.email}`, via: "signup", actorName: name, by: "signup" },
      async (db, w) => {
        const teammateId = crypto.randomUUID();
        await actAs(db, { id: teammateId, name });
        await db.query("INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES($1,$2,$3,$4,'owner')", [w, teammateId, "relay:" + teammateId, name]);
        await db.query("INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) VALUES($1,$2,$3,$4)", [w, teammateId, claimed.email, hashPassword(String(body.password))]);
        await recordAudit(db, w, "workspace.signed_up", { type: "teammate", id: teammateId, name }, { email: claimed.email });
        await startFirstTrial(db, w, { id: teammateId, name });
        return startSession(db, w, teammateId, "password", client);
      },
    );
    await inSignups(connect, (db) => db.query("UPDATE signup_requests SET target=$3 WHERE workspace_id=$1 AND id=$2", [SIGNUPS, claimed.id, made.workspace]));
    return { ...made.owner, workspace: made.workspace, origin: made.origin };
  } catch (e) {
    await inSignups(connect, (db) => db.query("UPDATE signup_requests SET used_at=NULL WHERE workspace_id=$1 AND id=$2 AND target IS NULL", [SIGNUPS, claimed.id])).catch(() => {});
    if (e instanceof DomainError && e.code === "ADDRESS_TAKEN")
      throw new DomainError("ADDRESS_TAKEN", "Someone took this address before your link was used. Start again at sign-up and choose another.", 409);
    throw e;
  }
}

/** Sign-ups refused at the daily cap since `since`, for the operations check. */
export async function cappedSince(connect: Connect, since: Date) {
  return inSignups(connect, async (db) => Number((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM signup_requests WHERE workspace_id=$1 AND outcome='capped' AND created_at>$2", [SIGNUPS, since])).rows[0].n));
}

/** The sweep: requests (and their emails) older than two days go, used or not. */
export async function pruneSignups(connect: Connect) {
  return inSignups(connect, async (db) => {
    const gone = await db.query<{ id: string }>("DELETE FROM signup_requests WHERE workspace_id=$1 AND created_at<now()-($2::int*interval '1 hour') RETURNING id", [SIGNUPS, SIGNUP_LIMITS.keptHours]);
    await db.query("DELETE FROM email_alerts WHERE workspace_id=$1 AND kind='signup' AND created_at<now()-($2::int*interval '1 hour')", [SIGNUPS, SIGNUP_LIMITS.keptHours]);
    return gone.rows.length;
  });
}

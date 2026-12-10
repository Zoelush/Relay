import { assert, DomainError, tenant, type Connect, type Sql } from "./db";
import { recordAudit } from "./audit";
import { discover, exchangeCode, oidcLogin } from "./sso";
import { ensureOpsTenant, OPS_TENANT, readOperations, type OpsEnvironment } from "./ops";
import { operationsPage, signInPage, notFoundPage, pageCsp, type StatusView } from "./ops-page";
import { lastPushed } from "./status";
import { postIncident, readIncidents, StatusRefused } from "./status-client";
import { INCIDENT_STATES, PART_IDS, postProblem, type Impact, type IncidentPost, type IncidentState } from "../lib/status";
import type { SupportEnvironment } from "./support";

/**
 * Phase 17 O2 (docs/OBSERVABILITY_PLAN.md, decision 9): Relay staff sign in at `/ops` on Relay's own
 * host, with Relay's support identity provider and staff list (`RELAY_SUPPORT_OIDC_*`,
 * `RELAY_SUPPORT_STAFF`). No workspace grants anything here: the page shows counts, timings and
 * workspace ids only.
 *
 * - `GET /ops/signin` starts an OIDC login (PKCE, state, nonce) bound to the browser by the HttpOnly
 *   `relay_ops_login` cookie; `GET /ops/callback` checks it once, exchanges the code (`exchangeCode`,
 *   the same checks as single sign-on) and admits only a verified email on the staff list.
 * - A session (`relay_ops` cookie, HttpOnly, `/ops` only) lasts at most 8 hours and is kept hashed.
 * - Every sign-in, refusal, view and sign-out is in the operations tenant's audit log.
 */
const SESSION_HOURS = 8;
const LOGIN_MINUTES = 10;
export const OPS_SESSION_COOKIE = "relay_ops";
export const OPS_LOGIN_COOKIE = "relay_ops_login";
export const opsCallbackPath = "/ops/callback";
export const OPS_ERRORS: Record<string, string> = {
  OPS_UNAVAILABLE: "Staff sign-in isn't set up for this deployment.",
  OPS_EXPIRED: "That sign-in has expired. Start again.",
  OPS_DENIED: "Relay's identity provider didn't let you sign in.",
  OPS_EMAIL: "Relay's identity provider didn't share a verified email address.",
  OPS_NOT_STAFF: "That account isn't on Relay's staff list.",
  OPS_FAILED: "Relay's identity provider didn't confirm the sign-in.",
  OPS_SIGNED_OUT: "You're signed out.",
};
const random = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"[b % 62]).join("");
const sha256 = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const clip = (v: string | null | undefined, n: number) => (v ? v.slice(0, n) : null);
const TOKEN = /^relay_ops_[A-Za-z0-9]{40}$/;
const LOGIN = /^relay_opl_[A-Za-z0-9]{40}$/;
type Client = { origin: string; ip: string | null; userAgent: string | null };
const inOps = <T>(connect: Connect, work: (db: Sql) => Promise<T>) => tenant(connect, OPS_TENANT, work);
const configured = (env: SupportEnvironment | undefined) => {
  assert(env?.issuer && env.clientId && env.clientSecret && env.staff.length, "OPS_UNAVAILABLE", OPS_ERRORS.OPS_UNAVAILABLE, 503);
  return env!;
};
const asStaff = (db: Sql, email: string) =>
  db.query("SELECT set_config('relay.actor_id','relay-ops',true),set_config('relay.actor_name',$1,true),set_config('relay.actor_via','ops',true)", [`Relay staff (${email})`]);

/** Where to send the browser, and the login token for its cookie. */
export async function startOps(connect: Connect, env: SupportEnvironment | undefined, client: Client) {
  const e = configured(env);
  await ensureOpsTenant(connect);
  const provider = await discover({ policy: e.policy }, e.issuer);
  const o = await oidcLogin();
  const login = `relay_opl_${random(40)}`;
  await inOps(connect, async (db) =>
    db.query("INSERT INTO ops_logins(workspace_id,id,token_hash,state,nonce,verifier,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+($7::int*interval '1 minute'))", [
      OPS_TENANT,
      crypto.randomUUID(),
      await sha256(login),
      o.state,
      o.nonce,
      o.verifier,
      LOGIN_MINUTES,
    ]),
  );
  const url = new URL(provider.authorization_endpoint);
  for (const [k, v] of Object.entries({
    response_type: "code",
    client_id: e.clientId,
    redirect_uri: client.origin + opsCallbackPath,
    scope: "openid email profile",
    state: o.state,
    nonce: o.nonce,
    code_challenge: o.challenge,
    code_challenge_method: "S256",
  }))
    url.searchParams.set(k, v);
  return { url: url.toString(), login };
}

/** The provider's return: the login used once, the code checked, then `admitOps`. Refusals are audited. */
export async function finishOps(connect: Connect, env: SupportEnvironment | undefined, p: { login: string; state: string; code: string; error: string }, client: Client) {
  const e = configured(env);
  assert(LOGIN.test(p.login), "OPS_EXPIRED", OPS_ERRORS.OPS_EXPIRED, 401);
  const hash = await sha256(p.login);
  const login = await inOps(connect, async (db) => {
    const l = (
      await db.query<{ id: string; state: string; nonce: string; verifier: string; expires_at: Date; used_at: Date | null }>(
        "SELECT id,state,nonce,verifier,expires_at,used_at FROM ops_logins WHERE workspace_id=$1 AND token_hash=$2 FOR UPDATE",
        [OPS_TENANT, hash],
      )
    ).rows[0];
    if (!l || l.used_at) return null;
    await db.query("UPDATE ops_logins SET used_at=now() WHERE workspace_id=$1 AND id=$2", [OPS_TENANT, l.id]);
    return new Date(l.expires_at) > new Date() && l.state === p.state ? l : null;
  });
  assert(login, "OPS_EXPIRED", OPS_ERRORS.OPS_EXPIRED, 401);
  const refuse = async (code: string, status: number, details: Record<string, unknown>) => {
    await inOps(connect, (db) => recordAudit(db, OPS_TENANT, "ops.sign_in_refused", { type: "operations" }, { ...details, ip: client.ip }));
    return new DomainError(code, OPS_ERRORS[code], status);
  };
  if (p.error) throw await refuse("OPS_DENIED", 403, { reason: "provider_error" });
  assert(p.code && p.code.length <= 2000, "OPS_EXPIRED", OPS_ERRORS.OPS_EXPIRED, 401);
  let staff: { email: string; subject: string };
  try {
    const provider = await discover({ policy: e.policy }, e.issuer);
    const payload = await exchangeCode(
      { issuer: provider.issuer, tokenEndpoint: provider.token_endpoint, jwksUri: provider.jwks_uri, clientId: e.clientId, secret: e.clientSecret, redirectUri: client.origin + opsCallbackPath },
      { code: p.code, verifier: login!.verifier, nonce: login!.nonce },
      e.policy,
    );
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    const verified = payload.email_verified === true || payload.email_verified === "true";
    if (!payload.sub || !email || !verified) throw await refuse("OPS_EMAIL", 403, { reason: "email_unverified" });
    staff = { email, subject: String(payload.sub).slice(0, 255) };
  } catch (err) {
    if (err instanceof DomainError) throw err;
    throw await refuse("OPS_FAILED", 502, { reason: "token" });
  }
  return admitOps(connect, e, staff, client);
}

/** Staff's only way in: a verified email on the staff list. Never a teammate, in no workspace. */
export async function admitOps(connect: Connect, env: SupportEnvironment, staff: { email: string; subject: string }, client: Pick<Client, "ip" | "userAgent">) {
  await ensureOpsTenant(connect);
  const outcome = await inOps(connect, async (db) => {
    if (!env.staff.map((s) => s.trim().toLowerCase()).includes(staff.email)) {
      await recordAudit(db, OPS_TENANT, "ops.sign_in_refused", { type: "operations" }, { reason: "not_staff", email: staff.email, ip: client.ip });
      return null;
    }
    const token = `relay_ops_${random(40)}`;
    const r = (
      await db.query<{ id: string; expires_at: Date }>(
        `INSERT INTO ops_sessions(workspace_id,id,token_hash,email,subject,ip,user_agent,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,now()+make_interval(hours=>$8)) RETURNING id,expires_at`,
        [OPS_TENANT, crypto.randomUUID(), await sha256(token), staff.email, staff.subject, clip(client.ip, 64), clip(client.userAgent, 300), SESSION_HOURS],
      )
    ).rows[0];
    await asStaff(db, staff.email);
    await recordAudit(db, OPS_TENANT, "ops.signed_in", { type: "operations", id: r.id }, { email: staff.email, ip: client.ip, until: new Date(r.expires_at).toISOString() });
    return { token, sessionId: r.id, expiresAt: new Date(r.expires_at).toISOString() };
  });
  if (!outcome) throw new DomainError("OPS_NOT_STAFF", OPS_ERRORS.OPS_NOT_STAFF, 403);
  return outcome;
}

/** A session that is open, or null. */
export async function resolveOps(connect: Connect, token: string | null) {
  if (!token || !TOKEN.test(token)) return null;
  const hash = await sha256(token);
  await ensureOpsTenant(connect);
  return inOps(connect, async (db) => {
    const s = (
      await db.query<{ id: string; email: string }>(
        "SELECT id,email FROM ops_sessions WHERE workspace_id=$1 AND token_hash=$2 AND revoked_at IS NULL AND expires_at>now()",
        [OPS_TENANT, hash],
      )
    ).rows[0];
    return s ?? null;
  });
}

export async function signOutOps(connect: Connect, token: string | null) {
  const s = await resolveOps(connect, token);
  if (!s) return;
  await inOps(connect, async (db) => {
    await db.query("UPDATE ops_sessions SET revoked_at=now() WHERE workspace_id=$1 AND id=$2", [OPS_TENANT, s.id]);
    await asStaff(db, s.email);
    await recordAudit(db, OPS_TENANT, "ops.signed_out", { type: "operations", id: s.id }, { email: s.email });
  });
}

/* ------------------------------------------------------------------------------------------ */
/* The routes, on Relay's own host                                                              */
/* ------------------------------------------------------------------------------------------ */
const cookieOf = (req: Request, name: string) => {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
};
const sameSite = (req: Request, url: URL) => {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site === "same-origin" || site === "none";
  const origin = req.headers.get("origin");
  return !origin || origin === url.origin;
};

const newKey = () => `ops_${random(32)}`;
/** Phase 17 L3a: the status page as `/ops` shows it, read from the status Worker itself. */
async function statusView(connect: Connect, env: OpsEnvironment | undefined, extra: Partial<StatusView> = {}): Promise<StatusView> {
  const status = env?.status;
  if (!status) return { configured: false, incidents: null, lastPushed: null, origin: null, notice: null, error: null, key: newKey, ...extra };
  const incidents = await readIncidents(status).catch(() => null);
  return { configured: true, incidents, lastPushed: await inOps(connect, lastPushed), origin: status.origin, notice: null, error: null, key: newKey, ...extra };
}
/** A form from /ops as the post the status Worker takes. */
function formPost(form: URLSearchParams, incident: string | undefined): IncidentPost {
  const impact: Impact = {};
  for (const part of PART_IDS) {
    const v = form.get(`impact_${part}`);
    if (v === "degraded" || v === "outage") impact[part] = v;
  }
  return {
    key: form.get("key") ?? "",
    ...(incident ? { incident } : { title: (form.get("title") ?? "").trim() }),
    state: (INCIDENT_STATES.includes(form.get("state") as IncidentState) ? form.get("state") : "") as IncidentState,
    message: (form.get("message") ?? "").trim(),
    impact,
  };
}

/** `/ops`, `/ops/signin`, `/ops/callback`, `/ops/signout`, and posting to the status page. Never JSON, never a principal. */
export async function handleOps(req: Request, env: { connect: Connect; support?: SupportEnvironment; ops?: OpsEnvironment }): Promise<Response> {
  const url = new URL(req.url);
  const secure = url.protocol === "https:" ? "; Secure" : "";
  const client: Client = { origin: url.origin, ip: req.headers.get("cf-connecting-ip"), userAgent: req.headers.get("user-agent") };
  const html = async (body: string, status = 200, extra: [string, string][] = []) => {
    const headers = new Headers({
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": await pageCsp(),
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    });
    for (const [k, v] of extra) headers.append(k, v);
    return new Response(body, { status, headers });
  };
  const redirect = (location: string, cookies: string[] = []) => {
    const headers = new Headers({ location, "cache-control": "no-store" });
    for (const c of cookies) headers.append("set-cookie", c);
    return new Response(null, { status: 302, headers });
  };
  const clearLogin = `${OPS_LOGIN_COOKIE}=; Path=/ops; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
  const back = (code: string) => redirect(`/ops?error=${code in OPS_ERRORS ? code : "OPS_FAILED"}`, [clearLogin]);
  const route = `${req.method} ${url.pathname.replace(/\/+$/, "") || "/"}`;
  try {
    if (route === "GET /ops") {
      const session = await resolveOps(env.connect, cookieOf(req, OPS_SESSION_COOKIE));
      if (!session) {
        const error = url.searchParams.get("error") ?? "";
        return html(signInPage({ configured: !!env.support?.staff.length, message: OPS_ERRORS[error] ?? null }), error && error !== "OPS_SIGNED_OUT" ? 403 : 200);
      }
      await inOps(env.connect, async (db) => {
        await asStaff(db, session.email);
        await recordAudit(db, OPS_TENANT, "ops.viewed", { type: "operations", id: session.id }, { email: session.email });
      });
      const notice = url.searchParams.get("status") === "posted" ? "Posted to the status page." : null;
      return html(operationsPage(await readOperations(env.connect), session.email, await statusView(env.connect, env.ops, { notice })));
    }
    // Phase 17 L3a: an incident, or an update to one, posted to the status page by staff.
    const posting = /^POST \/ops\/status\/incidents(?:\/(inc_[A-Za-z0-9]{12,40}))?$/.exec(route);
    if (posting) {
      if (!sameSite(req, url)) return html(notFoundPage(), 403);
      const session = await resolveOps(env.connect, cookieOf(req, OPS_SESSION_COOKIE));
      if (!session) return redirect("/ops?error=OPS_EXPIRED");
      const post = formPost(new URLSearchParams(await req.text()), posting[1]);
      const again = async (error: string, status: number) =>
        html(
          operationsPage(
            await readOperations(env.connect),
            session.email,
            await statusView(env.connect, env.ops, { error, draft: { incident: post.incident, title: post.title ?? "", message: post.message, state: post.state || "investigating", impact: post.impact ?? {} } }),
          ),
          status,
        );
      if (!env.ops?.status) return again("The status page isn't set up for this deployment.", 503);
      const problem = postProblem(post);
      if (problem) return again(problem, 400);
      try {
        const { incident } = await postIncident(env.ops.status, post);
        // The audit copy (decision 29): what was posted, by whom, in the operations tenant's log.
        await inOps(env.connect, async (db) => {
          await asStaff(db, session.email);
          await recordAudit(db, OPS_TENANT, "ops.status_posted", { type: "status_incident", id: incident.id, name: incident.title }, {
            email: session.email,
            state: post.state,
            message: post.message,
            impact: post.impact,
            ...(post.incident ? {} : { title: post.title }),
          });
        });
      } catch (e) {
        return again(
          e instanceof StatusRefused && e.status < 500
            ? `The status page didn't take it: ${e.message}`
            : "The status page couldn't be reached, so nothing was posted. Try again, or use npm run status:post.",
          502,
        );
      }
      return new Response(null, { status: 303, headers: { location: "/ops?status=posted#status", "cache-control": "no-store" } });
    }
    if (route === "GET /ops/signin") {
      if (!sameSite(req, url)) return back("OPS_EXPIRED");
      const { url: to, login } = await startOps(env.connect, env.support, client);
      return redirect(to, [`${OPS_LOGIN_COOKIE}=${login}; Path=/ops; HttpOnly; SameSite=Lax; Max-Age=${LOGIN_MINUTES * 60}${secure}`]);
    }
    if (route === "GET /ops/callback") {
      const s = await finishOps(
        env.connect,
        env.support,
        {
          login: cookieOf(req, OPS_LOGIN_COOKIE) ?? "",
          state: url.searchParams.get("state") ?? "",
          code: url.searchParams.get("code") ?? "",
          error: url.searchParams.get("error") ?? "",
        },
        client,
      );
      const maxAge = Math.max(60, Math.floor((new Date(s.expiresAt).getTime() - Date.now()) / 1000));
      return redirect("/ops", [clearLogin, `${OPS_SESSION_COOKIE}=${s.token}; Path=/ops; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`]);
    }
    if (route === "POST /ops/signout") {
      if (!sameSite(req, url)) return html(notFoundPage(), 403);
      await signOutOps(env.connect, cookieOf(req, OPS_SESSION_COOKIE));
      return new Response(null, {
        status: 303,
        headers: { location: "/ops?error=OPS_SIGNED_OUT", "cache-control": "no-store", "set-cookie": `${OPS_SESSION_COOKIE}=; Path=/ops; HttpOnly; SameSite=Lax; Max-Age=0${secure}` },
      });
    }
    return html(notFoundPage(), 404);
  } catch (e) {
    if (route === "GET /ops/signin" || route === "GET /ops/callback") return back(e instanceof DomainError ? e.code : "OPS_FAILED");
    return html(signInPage({ configured: !!env.support?.staff.length, message: "The Operations page is unavailable right now. Try again in a minute." }), 503);
  }
}

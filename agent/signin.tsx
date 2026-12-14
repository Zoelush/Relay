import { useEffect, useState, type FormEvent } from "react";
import { KeyRound, ShieldCheck, UserPlus } from "lucide-react";
import "./inbox.css";
import { applyTheme, readChoice } from "./theme";
import { CodeField, RecoveryCodes, SetupSteps } from "./two-factor";

/**
 * Relay's own sign-in (phase 16, step C3a; docs/SECURITY_STEP3.md): `/signin` (email and password)
 * and `/invite` (accepting an invitation: your name and a password). Both post to the host's
 * `/auth/*`, which keeps the session in an HttpOnly cookie, then go to the inbox (or `?next=`).
 * The invitation's token is read from after the `#`, so it never reaches a server's logs.
 * C3b: with two-factor on, or required, a second step asks for the code (or sets two-factor up
 * first); the host keeps the step's challenge in its own HttpOnly cookie.
 */
type Problem = { error?: { code?: string; message?: string } };
async function post<T>(path: string, body: unknown): Promise<T & Problem & { ok: boolean }> {
  const r = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await r.json().catch(() => ({}))) as T & Problem;
  return { ...data, ok: r.ok };
}
/** Only a path on this host: never an address somewhere else. */
const nextPath = () => {
  const next = new URLSearchParams(window.location.search).get("next") ?? "";
  return /^\/(?!\/)[\w\-./#?=&%]*$/.test(next) ? next : "/agent";
};
const useTheme = () =>
  useEffect(() => {
    applyTheme(readChoice(() => localStorage));
  }, []);

type Second = { twoFactor?: "verify" | "setup" };
type Setup = { secret: string; uri: string };

/** The second step: a code from the app (or a recovery code), or setting two-factor up when the workspace requires it. */
function TwoFactorStep({ purpose, onDone, onRestart }: { purpose: "verify" | "setup"; onDone: () => void; onRestart: () => void }) {
  const [setup, setSetup] = useState<Setup | null>(null);
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (purpose === "setup")
      void post<Setup>("/auth/two-factor-setup", {}).then((r) => {
        if (r.ok) setSetup(r);
        else {
          setError(r.error?.message ?? "Two-factor can't be set up now.");
          setOver(true);
        }
      });
  }, [purpose]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    const r = await post<{ recoveryCodes?: string[] }>("/auth/two-factor", { code });
    setBusy(false);
    if (r.ok) return r.recoveryCodes ? setCodes(r.recoveryCodes) : onDone();
    setError(r.error?.message ?? "That didn't work. Try again.");
    setCode("");
    if (r.error?.code === "CHALLENGE_EXPIRED" || r.error?.code === "LOCKED") setOver(true);
  };
  const form = (
    <form className="pg-signin-form" onSubmit={submit}>
      <CodeField value={code} onChange={setCode} recovery={recovery} />
      {error && (
        <p role="alert" className="pg-attr-error">
          {error}
        </p>
      )}
      <button type="submit" className="pg-primary" disabled={busy}>
        {busy ? "Checking…" : purpose === "setup" ? "Turn on and sign in" : "Sign in"}
      </button>
    </form>
  );
  return (
    <section className="pg-consent-card" aria-label="Two-factor sign-in">
      <span className="pg-consent-icon" aria-hidden="true">
        <ShieldCheck size={22} />
      </span>
      {codes ? (
        <>
          <h1>Two-factor is on</h1>
          <RecoveryCodes codes={codes} onDone={onDone} doneLabel="Continue to Relay" />
        </>
      ) : over ? (
        <>
          <h1>Sign in again</h1>
          <p role="alert" className="pg-attr-error">
            {error}
          </p>
          <button type="button" className="pg-primary" onClick={onRestart}>
            Back to sign-in
          </button>
        </>
      ) : purpose === "setup" ? (
        <>
          <h1>Set up two-factor</h1>
          <p className="pg-muted">Your workspace requires a code from an authenticator app each time you sign in. Set it up now to continue.</p>
          {setup ? <SetupSteps setup={setup}>{form}</SetupSteps> : <p className="pg-muted">Preparing your key…</p>}
        </>
      ) : (
        <>
          <h1>Two-factor sign-in</h1>
          <p className="pg-muted">{recovery ? "Enter one of your recovery codes. Each works once." : "Enter the six-digit code from your authenticator app."}</p>
          {form}
          <button
            type="button"
            className="pg-wf-link"
            onClick={() => {
              setRecovery(!recovery);
              setCode("");
              setError("");
            }}
          >
            {recovery ? "Use a code from your app instead" : "Use a recovery code instead"}
          </button>
        </>
      )}
    </section>
  );
}

/** Phase 16 C4a: why single sign-on sent the browser back here, in Relay's own words (never text from the address). */
const SSO_PROBLEMS: Record<string, string> = {
  SSO_OFF: "Single sign-on isn't turned on for this workspace.",
  SSO_EXPIRED: "That sign-in took too long or was started elsewhere. Try again.",
  SSO_DENIED: "Your identity provider didn't let you sign in.",
  SSO_EMAIL: "Your identity provider didn't share a verified email address.",
  SSO_DOMAIN: "Your email's domain isn't verified for this workspace's single sign-on.",
  SSO_NO_ROLE: "Your groups don't give you access to this workspace. Ask someone who manages security.",
  SSO_OWNER: "Owners sign in with their password, not single sign-on.",
  SSO_FAILED: "Your identity provider didn't confirm the sign-in. Try again, or ask someone who manages security.",
  NETWORK_NOT_ALLOWED: "Relay isn't available from this network.",
  RATE_LIMITED: "Too many attempts from here. Wait a minute and try again.",
  UNAVAILABLE: "Sign-in is unavailable. Try again.",
  // Phase 16 C7b: Relay support's sign-in.
  SUPPORT_UNAVAILABLE: "Support sign-in isn't set up for this deployment.",
  SUPPORT_NOT_GRANTED: "This workspace hasn't given Relay support access.",
  SUPPORT_NOT_STAFF: "That account isn't on Relay's support staff list.",
  SUPPORT_EXPIRED: "That support sign-in took too long or was started elsewhere. Try again.",
  SUPPORT_DENIED: "Relay's identity provider didn't let you sign in.",
  SUPPORT_FAILED: "Relay's identity provider didn't confirm the sign-in. Try again.",
};
type SsoInfo = { sso: { name: string; enforced: boolean } | null };

export function SignIn() {
  useTheme();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(() => SSO_PROBLEMS[new URLSearchParams(window.location.search).get("sso") ?? ""] ?? "");
  const [busy, setBusy] = useState(false);
  const [second, setSecond] = useState<"verify" | "setup" | null>(null);
  const [sso, setSso] = useState<SsoInfo["sso"]>(null);
  useEffect(() => {
    void post<SsoInfo>("/auth/sso-info", {}).then((r) => {
      if (r.ok) setSso(r.sso);
    });
  }, []);
  if (second)
    return (
      <main className="pg-consent">
        <TwoFactorStep
          purpose={second}
          onDone={() => window.location.assign(nextPath())}
          onRestart={() => {
            setSecond(null);
            setPassword("");
            setBusy(false);
          }}
        />
      </main>
    );
  return (
    <main className="pg-consent">
      <section className="pg-consent-card" aria-label="Sign in">
        <span className="pg-consent-icon" aria-hidden="true">
          <KeyRound size={22} />
        </span>
        <h1>Sign in to Relay</h1>
        {sso && (
          <a className="pg-primary pg-sso-button" href={"/auth/sso?next=" + encodeURIComponent(nextPath())}>
            Sign in with {sso.name}
          </a>
        )}
        {sso?.enforced && <p className="pg-muted">Your workspace signs in with {sso.name}. Owners can still use a password below.</p>}
        {sso && !sso.enforced && <p className="pg-muted pg-sso-or">or with your email and password</p>}
        <form
          className="pg-signin-form"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError("");
            const r = await post<Second>("/auth/signin", { email, password });
            if (r.ok && r.twoFactor) setSecond(r.twoFactor);
            else if (r.ok) window.location.assign(nextPath());
            else {
              setError(r.error?.message ?? "Sign-in is unavailable. Try again.");
              setBusy(false);
            }
          }}
        >
          <label>
            <span>Email</span>
            <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label>
            <span>Password</span>
            <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          {error && (
            <p role="alert" className="pg-attr-error">
              {error}
            </p>
          )}
          <button type="submit" className="pg-primary" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <p className="pg-muted">Forgot your password? Ask someone who manages your teammates to send you a password reset.</p>
      </section>
    </main>
  );
}

type Invitation = { email: string; name: string; role: string; invitedBy: string | null; workspace: string; expiresAt: string; reset: boolean };
export function AcceptInvitation() {
  useTheme();
  const token = window.location.hash.slice(1);
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [problem, setProblem] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [second, setSecond] = useState<"verify" | "setup" | null>(null);
  useEffect(() => {
    void post<Invitation>("/auth/invitation", { token }).then((r) => {
      if (r.ok) {
        setInvitation(r);
        setName(r.name);
      } else setProblem(r.error?.message ?? "This invitation can't be read.");
    });
  }, [token]);
  if (second)
    return (
      <main className="pg-consent">
        <TwoFactorStep purpose={second} onDone={() => window.location.assign("/agent")} onRestart={() => window.location.assign("/signin")} />
      </main>
    );
  return (
    <main className="pg-consent">
      <section className="pg-consent-card" aria-label="Join a workspace">
        <span className="pg-consent-icon" aria-hidden="true">
          <UserPlus size={22} />
        </span>
        {problem ? (
          <>
            <h1>This invitation can’t be used</h1>
            <p role="alert" className="pg-attr-error">
              {problem}
            </p>
            <p>
              <a href="/signin">Sign in</a>
            </p>
          </>
        ) : !invitation ? (
          <p className="pg-muted">Reading your invitation…</p>
        ) : (
          <>
            <h1>{invitation.reset ? "Choose a new password" : `Join ${invitation.workspace}`}</h1>
            <p className="pg-muted">
              {invitation.reset ? (
                <>
                  {invitation.invitedBy ?? "A teammate"} sent a password reset for <strong>{invitation.email}</strong>. Your other sessions end when you save it.
                </>
              ) : (
                <>
                  {invitation.invitedBy ?? "A teammate"} invited <strong>{invitation.email}</strong> as {invitation.role}. Choose your name and a password to sign in with.
                </>
              )}
            </p>
            <form
              className="pg-signin-form"
              onSubmit={async (e) => {
                e.preventDefault();
                if (password !== again) return setError("The passwords don't match.");
                setBusy(true);
                setError("");
                const r = await post<Second>("/auth/accept", { token, name, password });
                if (r.ok && r.twoFactor) setSecond(r.twoFactor);
                else if (r.ok) window.location.assign("/agent");
                else {
                  setError(r.error?.message ?? "That didn't work. Try again.");
                  setBusy(false);
                }
              }}
            >
              {!invitation.reset && (
                <label>
                  <span>Your name</span>
                  <input autoComplete="name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
                </label>
              )}
              <label>
                <span>Password</span>
                <input type="password" autoComplete="new-password" required minLength={12} aria-describedby="invite-password-hint" value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
              <small id="invite-password-hint" className="pg-muted">
                At least 12 characters, not your email address.
              </small>
              <label>
                <span>Password again</span>
                <input type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} />
              </label>
              {error && (
                <p role="alert" className="pg-attr-error">
                  {error}
                </p>
              )}
              <button type="submit" className="pg-primary" disabled={busy}>
                {busy ? "Saving…" : invitation.reset ? "Save and sign in" : "Join and sign in"}
              </button>
            </form>
          </>
        )}
      </section>
    </main>
  );
}

import { useEffect, useRef, useState } from "react";
import { MailCheck, Rocket } from "lucide-react";
import "./inbox.css";
import { applyTheme, readChoice } from "./theme";
import { addressProblem, suggestAddress } from "../lib/workspace-address";

/**
 * Phase 17 L1b (docs/LAUNCH_STEP2.md): self-serve sign-up. `/signup` on Relay's own domain asks for
 * an email, the company's name and the workspace's address (suggested from the name, checked as it's
 * typed), with the bot check, then says to check email. `/welcome#<token>` opens at the new
 * address: the person chooses their name and password, and lands in their new workspace, signed in.
 * Both post to the host's `/auth/signup-*`, which signs them for the API; the link's token is read
 * from after the `#`, so it never reaches a server's logs.
 */
type Problem = { error?: { code?: string; message?: string; field?: string } };
async function post<T>(path: string, body: unknown): Promise<T & Problem & { ok: boolean }> {
  const r = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await r.json().catch(() => ({}))) as T & Problem;
  return { ...data, ok: r.ok };
}
const useTheme = () =>
  useEffect(() => {
    applyTheme(readChoice(() => localStorage));
  }, []);
/** The stand-in bot check's passing token (`STAND_IN_PASS` in server/signup.ts), used only where no site key is configured. */
const STAND_IN_PASS = "stand-in-pass";

type TurnstileApi = { render: (el: HTMLElement, o: { sitekey: string; callback: (t: string) => void; "expired-callback": () => void; "error-callback": () => void }) => string; reset: (id?: string) => void };
/** Cloudflare Turnstile's widget, or (with no site key) the stand-in, which passes. */
function HumanCheck({ siteKey, onToken, resetKey }: { siteKey: string | null; onToken: (t: string) => void; resetKey: number }) {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  useEffect(() => {
    if (!siteKey) {
      onToken(STAND_IN_PASS);
      return;
    }
    const w = window as unknown as { turnstile?: TurnstileApi };
    const draw = () => {
      if (!box.current || !w.turnstile || widget.current) return;
      widget.current = w.turnstile.render(box.current, { sitekey: siteKey, callback: onToken, "expired-callback": () => onToken(""), "error-callback": () => onToken("") });
    };
    if (w.turnstile) draw();
    else {
      const s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true;
      s.onload = draw;
      document.head.appendChild(s);
    }
  }, [siteKey, onToken]);
  useEffect(() => {
    // After a refusal, a fresh check (a Turnstile token works once).
    if (resetKey && siteKey && widget.current) (window as unknown as { turnstile?: TurnstileApi }).turnstile?.reset(widget.current);
  }, [resetKey, siteKey]);
  return siteKey ? <div ref={box} aria-label="Bot check" /> : <p className="pg-muted">Bot check: the local stand-in, which lets you through.</p>;
}

export function SignUp() {
  useTheme();
  const [info, setInfo] = useState<{ siteKey: string | null; domain: string } | null>(null);
  const [closed, setClosed] = useState(false);
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  // The address follows the company's name until the person types their own.
  const [typed, setTyped] = useState<string | null>(null);
  const address = typed ?? suggestAddress(company);
  const [check, setCheck] = useState<{ address: string; available: boolean; problem: string | null } | null>(null);
  const [token, setToken] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  useEffect(() => {
    void post<{ siteKey: string | null; domain: string }>("/auth/signup-info", {}).then((r) => (r.ok ? setInfo(r) : setClosed(true)));
  }, []);
  // Checked with the server a moment after typing stops (the rules are checked here first). A
  // result is for the address it was asked about, so one for an older address is never shown.
  useEffect(() => {
    if (!address || addressProblem(address)) return;
    const t = setTimeout(() => {
      void post<{ address: string; available: boolean; problem: string | null }>("/auth/signup-check", { address }).then((r) => {
        if (r.ok) setCheck(r);
      });
    }, 350);
    return () => clearTimeout(t);
  }, [address]);
  const local = address ? addressProblem(address) : null;
  const addressNote = !address ? "Your team signs in here." : local ? local : !check || check.address !== address ? "Checking…" : check.available ? `${address}.${info?.domain ?? ""} is yours if you want it.` : check.problem ?? "That address is taken. Choose another.";
  const addressOk = !!address && !local && !!check && check.address === address && check.available;

  if (closed)
    return (
      <main className="pg-consent">
        <section className="pg-consent-card" aria-label="Sign up">
          <h1>Sign-up isn’t open</h1>
          <p className="pg-muted">Relay isn’t taking new sign-ups here. If you were given a link to a workspace, use that.</p>
        </section>
      </main>
    );
  if (sent)
    return (
      <main className="pg-consent">
        <section className="pg-consent-card" aria-label="Check your email">
          <span className="pg-consent-icon" aria-hidden="true">
            <MailCheck size={22} />
          </span>
          <h1>Check your email</h1>
          <p role="status">
            We sent a link to <strong>{sent}</strong>. Open it within a day to choose your password and start your workspace.
          </p>
          <p className="pg-muted">Nothing is made until the link is used. If it doesn’t arrive, look in spam, then try again.</p>
        </section>
      </main>
    );
  return (
    <main className="pg-consent">
      <section className="pg-consent-card" aria-label="Sign up">
        <span className="pg-consent-icon" aria-hidden="true">
          <Rocket size={22} />
        </span>
        <h1>Start your Relay workspace</h1>
        <p className="pg-muted">A fortnight of Relay Pro, free. No card needed.</p>
        {!info ? (
          <p className="pg-muted">Loading…</p>
        ) : (
          <form
            className="pg-signin-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!addressOk) return setError({ message: local ?? "Choose an address that's free.", field: "address" });
              if (!token) return setError({ message: "Finish the bot check first.", field: "check" });
              setBusy(true);
              setError(null);
              const r = await post<{ email: string }>("/auth/signup-request", { email, company, address, check: token });
              setBusy(false);
              if (r.ok) return setSent(r.email);
              setError({ message: r.error?.message ?? "That didn't work. Try again.", field: r.error?.field });
              if (info.siteKey) {
                setToken("");
                setResetKey((k) => k + 1);
              }
            }}
          >
            <label>
              <span>Work email</span>
              <input type="email" autoComplete="email" required maxLength={320} value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={error?.field === "email" || undefined} />
            </label>
            <label>
              <span>Company name</span>
              <input autoComplete="organization" required maxLength={80} value={company} onChange={(e) => setCompany(e.target.value)} aria-invalid={error?.field === "company" || undefined} />
            </label>
            <label>
              <span>Workspace address</span>
              <span className="pg-signup-address">
                <input
                  aria-describedby="signup-address-note"
                  required
                  maxLength={40}
                  spellCheck={false}
                  autoCapitalize="none"
                  value={address}
                  onChange={(e) => setTyped(e.target.value.toLowerCase().replace(/\s+/g, "-"))}
                  aria-invalid={(!!address && !!check && !check.available) || !!local || error?.field === "address" || undefined}
                />
                <span aria-hidden="true">.{info.domain}</span>
              </span>
            </label>
            <small id="signup-address-note" className="pg-muted" aria-live="polite">
              {addressNote}
            </small>
            <HumanCheck siteKey={info.siteKey} onToken={setToken} resetKey={resetKey} />
            {error && (
              <p role="alert" className="pg-attr-error">
                {error.message}
              </p>
            )}
            <button type="submit" className="pg-primary" disabled={busy}>
              {busy ? "Sending…" : "Email me a link"}
            </button>
          </form>
        )}
        <p className="pg-muted">
          Already have a workspace? Sign in at its address, such as <span translate="no">your-company.{info?.domain ?? "relay"}</span>.
        </p>
      </section>
    </main>
  );
}

type Request = { email: string; company: string; address: string; origin: string };
export function Welcome() {
  useTheme();
  const token = window.location.hash.slice(1);
  const [request, setRequest] = useState<Request | null>(null);
  const [problem, setProblem] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void post<Request>("/auth/signup-read", { token }).then((r) => (r.ok ? setRequest(r) : setProblem(r.error?.message ?? "This link can't be read.")));
  }, [token]);
  return (
    <main className="pg-consent">
      <section className="pg-consent-card" aria-label="Start your workspace">
        <span className="pg-consent-icon" aria-hidden="true">
          <Rocket size={22} />
        </span>
        {problem ? (
          <>
            <h1>This link can’t be used</h1>
            <p role="alert" className="pg-attr-error">
              {problem}
            </p>
          </>
        ) : !request ? (
          <p className="pg-muted">Reading your link…</p>
        ) : (
          <>
            <h1>Start {request.company}</h1>
            <p className="pg-muted">
              Your email, <strong>{request.email}</strong>, is confirmed. Choose your name and a password, and your workspace is ready here.
            </p>
            <form
              className="pg-signin-form"
              onSubmit={async (e) => {
                e.preventDefault();
                if (password !== again) return setError("The passwords don't match.");
                setBusy(true);
                setError("");
                const r = await post<{ workspace: string }>("/auth/signup-complete", { token, name, password });
                if (r.ok) return window.location.assign("/agent");
                setError(r.error?.message ?? "That didn't work. Try again.");
                setBusy(false);
              }}
            >
              <label>
                <span>Your name</span>
                <input autoComplete="name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label>
                <span>Password</span>
                <input type="password" autoComplete="new-password" required minLength={12} aria-describedby="welcome-password-hint" value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
              <small id="welcome-password-hint" className="pg-muted">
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
                {busy ? "Making your workspace…" : "Start my workspace"}
              </button>
            </form>
          </>
        )}
      </section>
    </main>
  );
}

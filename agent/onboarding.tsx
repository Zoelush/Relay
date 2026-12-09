import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Circle, ListChecks, Sparkles, X } from "lucide-react";
import { api } from "./api";

/**
 * Phase 17 L1b (docs/LAUNCH_STEP2.md; decisions 2 and 13): a new workspace's first run, then its
 * "Get set up" checklist. What's due and what's done come from the server (`server/onboarding.ts`),
 * which ticks each step from real records; nothing here decides that a step is done.
 *
 * - `FirstRun`: two questions, the workspace's name and its website, over the app until answered.
 * - `SetupBanner`: above the inbox while steps are left, until this teammate hides it.
 * - `GetSetUp`: the checklist itself, opened from the banner or the account menu.
 */
export type Onboarding = {
  firstRun: { name: string; website: string } | null;
  steps: { id: string; title: string; detail: string; href: string; done: boolean }[];
  banner: boolean;
  dismissed: boolean;
};

/** This teammate's onboarding, read once the inbox has loaded, and again when the checklist opens. */
export function useOnboarding(ready: boolean) {
  const [data, setData] = useState<Onboarding | null>(null);
  const reload = useCallback(
    () =>
      api<Onboarding>("onboarding")
        .then(setData)
        // Unavailable (or a session that can't read it): no first run, no checklist.
        .catch(() => setData(null)),
    [],
  );
  useEffect(() => {
    if (ready) void reload();
  }, [ready, reload]);
  return { data, setData, reload };
}

export function FirstRun({ value, onDone }: { value: { name: string; website: string }; onDone: (o: Onboarding, name: string) => void }) {
  const [name, setName] = useState(value.name);
  const [website, setWebsite] = useState(value.website);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  return (
    <div className="pg-modal-backdrop">
      <section role="dialog" aria-modal="true" aria-labelledby="first-run-title" className="pg-dialog pg-first-run">
        <span className="pg-consent-icon" aria-hidden="true">
          <Sparkles size={22} />
        </span>
        <h2 id="first-run-title">Welcome to Relay</h2>
        <p className="pg-muted">Two quick questions, and your workspace is ready. You can change both later in Settings.</p>
        <form
          className="pg-signin-form"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            try {
              onDone(await api<Onboarding>("first-run", { name, website }), name.trim().replace(/\s+/g, " "));
            } catch (err) {
              const f = err as { message?: string; field?: string };
              setError({ message: f.message ?? "That didn't work. Try again.", field: f.field });
              setBusy(false);
            }
          }}
        >
          <label>
            <span>What should we call your workspace?</span>
            <input ref={first} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} aria-describedby="first-run-name-hint" />
          </label>
          <small id="first-run-name-hint" className="pg-muted">
            Customers see it in the messenger and in emails.
          </small>
          <label>
            <span>Your website (optional)</span>
            <input type="url" inputMode="url" placeholder="https://www.example.com" value={website} onChange={(e) => setWebsite(e.target.value)} aria-describedby="first-run-website-hint" />
          </label>
          <small id="first-run-website-hint" className="pg-muted">
            The messenger will be allowed to run there.
          </small>
          {error && (
            <p role="alert" className="pg-attr-error">
              {error.message}
            </p>
          )}
          <button type="submit" className="pg-primary" disabled={busy}>
            {busy ? "Saving…" : "Continue"}
          </button>
        </form>
      </section>
    </div>
  );
}

const doneOf = (o: Onboarding) => o.steps.filter((s) => s.done).length;

export function SetupBanner({ data, onOpen, onHide }: { data: Onboarding; onOpen: () => void; onHide: () => void }) {
  return (
    <div role="region" aria-label="Get set up" className="pg-setup-banner">
      <ListChecks size={16} aria-hidden="true" />
      <button type="button" className="pg-setup-open" onClick={onOpen}>
        Get set up: {doneOf(data)} of {data.steps.length} done
      </button>
      <button type="button" className="pg-setup-hide" aria-label="Hide the checklist from my inbox" title="Hide (it stays in your account menu)" onClick={onHide}>
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

export function GetSetUp({ data, onClose, onChange }: { data: Onboarding; onClose: () => void; onChange: (o: Onboarding) => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus(), []);
  const all = data.steps.length > 0 && doneOf(data) === data.steps.length;
  return (
    <div
      className="pg-modal-backdrop"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <section role="dialog" aria-modal="true" aria-labelledby="setup-title" className="pg-dialog pg-setup">
        <h2 id="setup-title">Get set up</h2>
        <p className="pg-muted" role="status">
          {all ? "All done: your workspace is ready for customers." : `${doneOf(data)} of ${data.steps.length} done. Each step ticks itself once it's really done.`}
        </p>
        <ol className="pg-setup-steps">
          {data.steps.map((s) => (
            <li key={s.id} data-done={s.done ? "true" : "false"}>
              {s.done ? <CheckCircle2 size={18} aria-label="Done" /> : <Circle size={18} aria-label="Not done yet" />}
              <div>
                <strong>{s.title}</strong>
                <p className="pg-muted">{s.detail}</p>
              </div>
              {!s.done && (
                <a
                  href={s.href}
                  className="pg-setup-start"
                  onClick={() => {
                    onClose();
                  }}
                >
                  Start
                </a>
              )}
            </li>
          ))}
        </ol>
        <footer>
          <button
            type="button"
            onClick={() => {
              void api<Onboarding>("checklist", { dismissed: !data.dismissed }).then(onChange);
            }}
          >
            {data.dismissed ? "Show in my inbox" : "Hide from my inbox"}
          </button>
          <button ref={close} type="button" className="pg-primary" onClick={onClose}>
            Close
          </button>
        </footer>
      </section>
    </div>
  );
}

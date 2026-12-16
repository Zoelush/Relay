import { useCallback, useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { api } from "./api";

/**
 * Phase 17 L3b (docs/LAUNCH_STEP7.md): Help, from the account menu. Relay's own messenger, signed in
 * as this teammate, in a panel beside the app (decision 31): no launcher bubble over the inbox.
 *
 * The API signs the teammate in and boots the messenger (`help`); the panel frames the messenger's
 * own page from the API's origin and hands it the boot, as the loader does on a customer's site.
 * Teammates who may manage security also see support access here (decision 33), through the same
 * route as Settings › Support access.
 */
type Opened = { api: string; workspace: string; brand: string; boot: unknown };
type Grant = { expiresAt: string; grantedBy: string };
type Support = { configured: boolean; days: number[]; active: Grant | null };
const DEVICE_KEY = "relay-help-device";
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const reason = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

/** This browser's own device for Relay's messenger, kept like the loader keeps a customer's. */
function device() {
  const fresh = () => crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
  try {
    let v = localStorage.getItem(DEVICE_KEY);
    if (!v) localStorage.setItem(DEVICE_KEY, (v = fresh()));
    return v;
  } catch {
    return fresh();
  }
}

export function HelpPanel({ supportAccess, onClose }: { supportAccess: boolean; onClose: () => void }) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const panel = useRef<HTMLElement>(null);
  const titleId = useId();
  const [channel] = useState(() => crypto.randomUUID());

  useEffect(() => {
    let live = true;
    api<Opened>("help", {
      deviceToken: device(),
      // The app's address only: the hash (which conversation is open) never leaves.
      pageUrl: location.origin + location.pathname,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      locale: navigator.language,
    })
      .then((o) => live && setOpened(o))
      .catch((e) => live && setError(reason(e, "Relay's help couldn't be opened.")));
    return () => {
      live = false;
    };
  }, [attempt]);

  // The messenger's page says it's ready; it's handed its boot, opened. Its close closes the panel.
  useEffect(() => {
    if (!opened) return;
    const listener = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== opened.api || event.data?.relay !== channel) return;
      if (event.data.type === "ready") frame.current?.contentWindow?.postMessage({ relay: channel, type: "initialize", boot: opened.boot, api: opened.api, open: true }, opened.api);
      if (event.data.type === "close") onClose();
    };
    addEventListener("message", listener);
    return () => removeEventListener("message", listener);
  }, [opened, channel, onClose]);

  useEffect(() => {
    panel.current?.focus();
    const escape = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    addEventListener("keydown", escape);
    return () => removeEventListener("keydown", escape);
  }, [onClose]);

  const showing = !!opened && !error;
  const src = opened
    ? `${opened.api}/messenger/frame.html?${new URLSearchParams({ parent: location.origin, channel, workspace: opened.workspace, brand: opened.brand })}`
    : "";
  return (
    <aside ref={panel} tabIndex={-1} role="dialog" aria-modal="false" aria-labelledby={titleId} className="pg-help-panel">
      {/* While the messenger shows, its own header (and its close) is the panel's: one close, not two. */}
      <header className={showing ? "pg-visually-hidden" : "pg-help-head"}>
        <h2 id={titleId}>Help from Relay</h2>
        {!showing && (
          <button type="button" className="pg-help-close" aria-label="Close help" onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </button>
        )}
      </header>
      <div className="pg-help-body">
        {error ? (
          <div className="pg-help-failed">
            <p role="alert">{error}</p>
            <button
              type="button"
              className="pg-primary"
              onClick={() => {
                setError("");
                setOpened(null);
                setAttempt((n) => n + 1);
              }}
            >
              Try again
            </button>
          </div>
        ) : opened ? (
          <iframe ref={frame} title="Relay's messenger" src={src} className="pg-help-frame" allow="clipboard-write" />
        ) : (
          <p className="pg-muted pg-help-wait">Opening Relay&apos;s messenger…</p>
        )}
      </div>
      {supportAccess && <SupportAccess />}
    </aside>
  );
}

/** Whether Relay support can see this workspace, and a grant or revoke: Settings › Support access's route and checks. */
function SupportAccess() {
  const [data, setData] = useState<Support | null>(null);
  const [days, setDays] = useState(7);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const load = useCallback(
    () =>
      api<Support>("support-access")
        .then(setData)
        .catch((e) => setError(reason(e, "Support access couldn't be loaded."))),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const act = async (p: Record<string, unknown>, done: string, fallback: string) => {
    setError("");
    setNotice("");
    try {
      setData(await api<Support>("support-access", p));
      setNotice(done);
    } catch (e) {
      setError(reason(e, fallback));
    }
  };
  return (
    <section className="pg-help-access" aria-label="Support access">
      <h3>Support access</h3>
      {notice && <p role="status">{notice}</p>}
      {error && (
        <p role="alert" className="pg-attr-error">
          {error}
        </p>
      )}
      {!data ? (
        !error && <p className="pg-muted">Checking whether Relay support can see this workspace…</p>
      ) : data.active ? (
        <div className="pg-help-access-row">
          <p>
            Relay support can see this workspace, read-only, until {when(data.active.expiresAt)}. {data.active.grantedBy} gave access.
          </p>
          <button type="button" className="pg-primary pg-danger" onClick={() => void act({ action: "revoke" }, "Relay support's access was revoked, and anyone signed in was signed out.", "It couldn't be revoked.")}>
            Revoke access
          </button>
        </div>
      ) : (
        <form
          className="pg-help-access-row"
          aria-label="Give Relay support access"
          onSubmit={(e) => {
            e.preventDefault();
            void act({ action: "grant", days }, `Relay support can see this workspace, read-only, for ${days === 1 ? "1 day" : `${days} days`}.`, "Access couldn't be given.");
          }}
        >
          <p className="pg-muted">
            Relay support can&apos;t see this workspace. If they ask to look, you can let them, read-only.
            {!data.configured && " Support sign-in isn't set up for this deployment yet."}
          </p>
          <label>
            <span>For</span>
            <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {data.days.map((d) => (
                <option key={d} value={d}>
                  {d === 1 ? "1 day" : `${d} days`}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="pg-primary">
            Give access
          </button>
        </form>
      )}
    </section>
  );
}

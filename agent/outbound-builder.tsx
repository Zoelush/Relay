import { useState } from "react";
import { MousePointerClick } from "lucide-react";
import { api } from "./api";
import { message } from "./settings-ui";

/**
 * "Build on your site" in a tour's or a tooltip's editor (phase 13 O8b; docs/OUTBOUND_STEP14.md): a
 * page of one of the brand's websites, opened in a new tab with Relay's panel at its side. The link
 * works once, for this teammate and this message.
 */
export function BuildOnSite({ id, sites, tour, before }: { id: string; sites: string[]; tour: boolean; /** Saves what's unsaved here first: false when it couldn't be. */ before: () => Promise<boolean> }) {
  const [site, setSite] = useState(sites[0] ?? "");
  const [page, setPage] = useState("/");
  const [error, setError] = useState("");
  const [opened, setOpened] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setError("");
    setOpened(null);
    setBusy(true);
    // Before anything is waited for, or the browser takes it for a pop-up nobody asked for.
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    try {
      const path = page.trim();
      const url = /^https?:\/\//i.test(path) ? path : site + (path.startsWith("/") ? "" : "/") + path;
      if (!(await before())) {
        tab?.close();
        return;
      }
      const r = await api<{ url: string }>("outbound-builder", { id, url });
      if (tab) tab.location.replace(r.url);
      setOpened(tab ? "" : r.url);
    } catch (e) {
      tab?.close();
      setError(message(e, "Your site couldn't be opened."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="pg-build" aria-label="Build on your site">
      <h4>
        <MousePointerClick size={15} aria-hidden="true" /> Build on your site
      </h4>
      <p className="pg-muted">
        {tour ? "Choose elements by pressing them, write the steps beside them, and try the tour" : "Choose the element by pressing it, and try the tooltip"} on the real page. Nothing there is counted, or seen by customers.
      </p>
      {sites.length ? (
        <form
          className="pg-settings-row"
          onSubmit={(e) => {
            e.preventDefault();
            void open();
          }}
        >
          {sites.length > 1 && (
            <label className="pg-settings-field">
              <span className="pg-settings-label">Website</span>
              <select value={site} onChange={(e) => setSite(e.target.value)}>
                {sites.map((x) => (
                  <option key={x} value={x}>
                    {x.replace(/^https?:\/\//, "")}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="pg-settings-field">
            <span className="pg-settings-label">{sites.length > 1 ? "Page" : `Page of ${site.replace(/^https?:\/\//, "")}`}</span>
            <input value={page} placeholder="/reports" spellCheck={false} autoCapitalize="none" onChange={(e) => setPage(e.target.value)} />
          </label>
          <button type="submit" className="pg-zoe-secondary" disabled={busy}>
            {busy ? "Opening…" : "Open the page"}
          </button>
        </form>
      ) : (
        <p className="pg-attr-error">Add your website in Settings › Messenger first.</p>
      )}
      {error && (
        <p role="alert" className="pg-attr-error">
          {error}
        </p>
      )}
      {opened !== null && (
        <p role="status" className="pg-muted">
          {opened ? (
            <>
              Your browser stopped the new tab.{" "}
              <a href={opened} target="_blank" rel="noopener noreferrer" onClick={() => setOpened("")}>
                Open the page
              </a>
            </>
          ) : (
            "Opened in a new tab. If there's no panel, that page doesn't have Relay installed, or it asked you to sign in: sign in there, then open it again from here."
          )}
        </p>
      )}
    </section>
  );
}

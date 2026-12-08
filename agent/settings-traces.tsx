import { useState } from "react";
import { api } from "./api";
import { Card, Frame, message, type MenuState, type Page } from "./settings-ui";

/**
 * Settings › Traces (phase 17 O1; docs/OBSERVABILITY_PLAN.md, decision 3), for who manages the
 * workspace (and Relay support, read-only): the reference a customer quotes from a messenger error
 * finds its conversation, which opens with its Trace panel.
 */
type Match = { conversationId: string; title: string; traceId: string; code: string; at: string };

export function TracesPage({ menu, page, onOpenConversation }: { menu: MenuState; page: Page; onOpenConversation?: (id: string) => void }) {
  const [code, setCode] = useState("");
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const find = async () => {
    setBusy(true);
    setError("");
    setMatches(null);
    try {
      setMatches((await api<{ matches: Match[] }>("trace-lookup?" + new URLSearchParams({ code: code.trim() }))).matches);
    } catch (e) {
      setError(message(e, "That reference couldn't be looked up."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Frame menu={menu} page={page}>
      <Card
        title="Find a conversation by its reference"
        description="When something goes wrong in the messenger, the customer sees a short reference. Paste it here to open their conversation; its Trace panel shows what happened."
      >
        <form
          className="pg-trace-find"
          onSubmit={(e) => {
            e.preventDefault();
            void find();
          }}
        >
          <label>
            Reference
            <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="e.g. 4bf92f35" spellCheck={false} autoComplete="off" maxLength={32} />
          </label>
          <button type="submit" disabled={busy || !code.trim()}>
            Find
          </button>
        </form>
        {error && (
          <p role="alert" className="pg-attr-error">
            {error}
          </p>
        )}
        {matches && !matches.length && <p role="status">No conversation has that reference.</p>}
        {matches && matches.length > 0 && (
          <ul className="pg-trace-matches" aria-label="Conversations with that reference">
            {matches.map((m) => (
              <li key={m.traceId + m.conversationId}>
                <button type="button" className="pg-link-button" onClick={() => onOpenConversation?.(m.conversationId)}>
                  {m.title || "Untitled conversation"}
                </button>{" "}
                <span className="pg-muted">
                  · <code>{m.code}</code> · {new Date(m.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </Frame>
  );
}

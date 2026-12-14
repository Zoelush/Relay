import { useEffect, useRef, useState } from "react";
import { BookOpen, History, ListCollapse, Lock, MessageCircleQuestion, Sparkles, Square, X } from "lucide-react";
import { api, chosenWorkspace, InboxError, UNAVAILABLE, UNREACHABLE } from "./api";
import type { CopilotAccess, CopilotCapability, CopilotEvent, CopilotSource } from "../lib/copilot";
import { CATCH_UP_FROM, MAX_QUESTION, NOTE_PREFIX } from "../lib/copilot";

/**
 * The agent copilot in the inbox (phase 10 K1; docs/COPILOT_STEP1.md): a suggested reply and
 * Ask copilot, beside the conversation; and (K2, docs/COPILOT_STEP2.md) a summary and a catch-up
 * on what's new. Copilot writes only to the teammate: its text reaches a customer only if the
 * teammate inserts it into their reply and sends it, a summary reaches the conversation only as an
 * internal note the teammate adds, and the composer is never blocked while it writes.
 */

/** What the signed-in teammate may use; null while unknown or when copilot isn't switched on. */
export function useCopilotAccess(conversationId: string | null) {
  const [access, setAccess] = useState<CopilotAccess | null>(null);
  useEffect(() => {
    if (!conversationId) return;
    let live = true;
    api<CopilotAccess>("copilot-access")
      .then((a) => live && setAccess(a))
      .catch(() => live && setAccess(null));
    return () => {
      live = false;
    };
  }, [conversationId]);
  return access;
}

/**
 * Asks copilot and reads its answer as it streams (newline-delimited JSON). A refusal before it
 * starts is thrown as an `InboxError`, in Relay's words.
 */
export async function streamCopilot(body: Record<string, unknown>, onEvent: (e: CopilotEvent) => void, signal: AbortSignal) {
  let r: Response;
  try {
    r = await fetch("/api/agent/copilot", {
      method: "POST",
      credentials: "same-origin",
      signal,
      headers: {
        ...(chosenWorkspace() ? { "x-relay-workspace": chosenWorkspace() } : {}),
        "content-type": "application/json",
        "idempotency-key": crypto.randomUUID(),
      },
      body: JSON.stringify(body),
    });
  } catch (e) {
    if (signal.aborted) return;
    void e;
    throw new InboxError(UNREACHABLE, 0, "UNREACHABLE");
  }
  if (!r.headers.get("content-type")?.includes("ndjson")) {
    const data = (await r.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null;
    throw new InboxError(data?.error?.message ?? UNAVAILABLE, r.status, data?.error?.code ?? "UNAVAILABLE");
  }
  const reader = r.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) onEvent(JSON.parse(line) as CopilotEvent);
      }
    }
  } catch (e) {
    if (signal.aborted) return;
    void e;
    throw new InboxError(UNREACHABLE, 0, "UNREACHABLE");
  }
}

/** The buttons beside Reply and Internal note: each shown only when the teammate may use it. */
export function CopilotButtons({
  access,
  onOpen,
  canReply,
  newSince,
}: {
  access: CopilotAccess | null;
  onOpen: (c: CopilotCapability) => void;
  canReply: boolean;
  /** How many messages and notes are new since the teammate last looked (catch-up's offer). */
  newSince: number;
}) {
  if (!access) return null;
  const show = (c: CopilotCapability) => !access.capabilities[c].why && (c !== "suggest" || canReply);
  const title = (c: CopilotCapability, label: string) => (access.paused ? access.paused : label);
  return (
    <>
      {show("suggest") && (
        <button type="button" className="pg-copilot-button" disabled={!!access.paused} title={title("suggest", "Copilot drafts a reply from your knowledge")} onClick={() => onOpen("suggest")}>
          <Sparkles size={14} aria-hidden="true" /> Suggest reply
        </button>
      )}
      {show("ask") && (
        <button type="button" className="pg-copilot-button" disabled={!!access.paused} title={title("ask", "Ask copilot about this conversation")} onClick={() => onOpen("ask")}>
          <MessageCircleQuestion size={14} aria-hidden="true" /> Ask copilot
        </button>
      )}
      {show("summarize") && (
        <button type="button" className="pg-copilot-button" disabled={!!access.paused} title={title("summarize", "Copilot summarizes this conversation")} onClick={() => onOpen("summarize")}>
          <ListCollapse size={14} aria-hidden="true" /> Summarize
        </button>
      )}
      {show("catchup") && newSince >= CATCH_UP_FROM && (
        <button type="button" className="pg-copilot-button pg-copilot-catchup" disabled={!!access.paused} title={title("catchup", "What changed since you last looked")} onClick={() => onOpen("catchup")}>
          <History size={14} aria-hidden="true" /> Catch up ({newSince} new)
        </button>
      )}
    </>
  );
}

type Run = {
  status: "idle" | "writing" | "done" | "withdrawn" | "failed" | "stopped";
  text: string;
  sources: CopilotSource[];
  general: boolean;
  note: string | null;
  /** A summary kept from before: nothing new since, and it cost nothing. */
  cached: boolean;
};
const IDLE: Run = { status: "idle", text: "", sources: [], general: false, note: null, cached: false };
const HEADING: Record<CopilotCapability, string> = { suggest: "Suggested reply", ask: "Ask copilot", summarize: "Summary", catchup: "Catch-up" };
/** Everything but a question starts writing as soon as the panel opens. */
const startsAtOnce = (c: CopilotCapability) => c !== "ask";

/**
 * The panel above the composer: what copilot writes, as it writes, with its sources. A suggested
 * reply can be inserted into the reply once it's finished and has passed its checks.
 */
export function CopilotPanel({
  conversationId,
  capability,
  since,
  canNote,
  onClose,
  onInsert,
}: {
  conversationId: string;
  capability: CopilotCapability;
  /** Catch-up: the teammate's read position when they opened the conversation. */
  since?: number;
  /** Whether the teammate may add internal notes (a summary can be added as one). */
  canNote?: boolean;
  onClose: () => void;
  onInsert: (text: string) => void;
}) {
  // It starts writing as soon as the panel opens (it's opened afresh for each one), but for a question.
  const [run, setRun] = useState<Run>(() => (startsAtOnce(capability) ? { ...IDLE, status: "writing" } : IDLE));
  const [question, setQuestion] = useState("");
  const [noted, setNoted] = useState<"" | "adding" | "added" | string>("");
  const controller = useRef<AbortController | null>(null);

  /** Streams an answer into the panel; its state changes only as events arrive. */
  const stream = (q?: string) => {
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    const onEvent = (e: CopilotEvent) => {
      if (c.signal.aborted) return;
      setRun((r) =>
        e.type === "sources"
          ? { ...r, sources: e.sources, general: e.general }
          : e.type === "text"
            ? { ...r, text: r.text + e.text }
            : e.type === "done"
              ? { ...r, status: "done", note: e.caution, cached: !!e.cached }
              : e.type === "withdrawn"
                ? { ...r, status: "withdrawn", text: "", note: e.reason }
                : { ...r, status: "failed", note: e.message },
      );
    };
    return streamCopilot(
      { capability, conversationId, ...(q === undefined ? {} : { question: q }), ...(capability === "catchup" ? { since } : {}) },
      onEvent,
      c.signal,
    )
      .then(() => {
        if (c.signal.aborted) return;
        // A stream that ended without saying so was cut off.
        setRun((r) => (r.status === "writing" ? { ...r, status: "failed", note: "Copilot stopped before it finished. Try again." } : r));
      })
      .catch((e: unknown) => {
        if (c.signal.aborted) return;
        setRun({ ...IDLE, status: "failed", note: e instanceof Error ? e.message : UNAVAILABLE });
      });
  };
  const start = (q?: string) => {
    setRun({ ...IDLE, status: "writing" });
    setNoted("");
    void stream(q);
  };
  // It starts at once (but for a question). The inbox keys the panel by conversation and
  // capability, so this runs once for each.
  useEffect(() => {
    if (startsAtOnce(capability)) void stream();
    return () => controller.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stop = () => {
    controller.current?.abort();
    setRun((r) => ({ ...r, status: "stopped", note: "Stopped." }));
  };
  const writing = run.status === "writing";
  const heading = HEADING[capability];
  /** A summary or catch-up, kept in the conversation as the teammate's own internal note. */
  const addNote = () => {
    setNoted("adding");
    api("command", { action: "note", conversationId, text: `${NOTE_PREFIX[capability as keyof typeof NOTE_PREFIX]}\n${run.text}` })
      .then(() => setNoted("added"))
      .catch((e: unknown) => setNoted(e instanceof Error ? e.message : UNAVAILABLE));
  };
  const summary = capability === "summarize" || capability === "catchup";
  return (
    <section className="pg-copilot" aria-label={heading} data-status={run.status}>
      <div className="pg-copilot-head">
        <Sparkles size={14} aria-hidden="true" />
        <h3>{heading}</h3>
        <small>Only you can see this</small>
        <button type="button" className="pg-copilot-close" aria-label="Close copilot" onClick={onClose}>
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      {capability === "ask" && (
        // Not a form: the panel sits inside the composer's, and Enter here mustn't send the reply.
        <div className="pg-copilot-ask" role="group" aria-label="Ask copilot">
          <input
            aria-label="Question for copilot"
            placeholder="Ask about this conversation or your knowledge…"
            value={question}
            maxLength={MAX_QUESTION}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              if (question.trim() && !writing) start(question.trim());
            }}
          />
          <button type="button" disabled={!question.trim() || writing} onClick={() => start(question.trim())}>
            Ask
          </button>
        </div>
      )}
      {run.status !== "idle" && (
        <div className="pg-copilot-body" aria-live="polite" aria-busy={writing}>
          {run.general && run.status !== "failed" && <p className="pg-copilot-general">Nothing in your knowledge matched, so this is general help.</p>}
          {run.text ? <p className="pg-copilot-text">{run.text}</p> : writing ? <p className="pg-copilot-text pg-copilot-waiting">Copilot is writing…</p> : null}
          {run.cached && <p className="pg-copilot-general">Nothing has changed since this summary was written.</p>}
          {run.note && (
            <p className={run.status === "done" ? "pg-copilot-caution" : "pg-copilot-note"} role={run.status === "done" ? undefined : "alert"}>
              {run.note}
            </p>
          )}
          {run.sources.length > 0 && run.status !== "withdrawn" && (
            <ol className="pg-copilot-sources" aria-label="Sources">
              {run.sources.map((s) => (
                <li key={s.n}>
                  <span aria-hidden="true">[{s.n}]</span> {s.internal ? <Lock size={12} aria-label="Internal" /> : <BookOpen size={12} aria-hidden="true" />} {s.title}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
      {/* Not a <footer>: the panel sits inside the composer, whose footer styles would apply. */}
      <div className="pg-copilot-actions">
        {writing && (
          <button type="button" onClick={stop}>
            <Square size={12} aria-hidden="true" /> Stop
          </button>
        )}
        {capability === "suggest" && run.status === "done" && run.text && (
          <button type="button" className="pg-copilot-insert" onClick={() => onInsert(withoutCitations(run.text))}>
            Insert into reply
          </button>
        )}
        {summary && run.status === "done" && run.text && canNote && noted !== "added" && (
          <button type="button" className="pg-copilot-insert" disabled={noted === "adding"} onClick={addNote}>
            Add as internal note
          </button>
        )}
        {noted === "added" && <small aria-live="polite">Added as an internal note.</small>}
        {noted && noted !== "adding" && noted !== "added" && <small role="alert">{noted}</small>}
        {capability !== "ask" && !writing && run.status !== "idle" && !run.cached && (
          <button type="button" onClick={() => start()}>
            Try again
          </button>
        )}
      </div>
    </section>
  );
}

/** Citations are for the teammate; the customer's copy goes without them. */
export const withoutCitations = (text: string) => text.replace(/\s*\[\d+\]/g, "").trim();

/** Marks the reply's text as copilot's until the teammate edits what was inserted. */
export function CopilotProvenance({ inserted, draftText }: { inserted: string | null; draftText: string }) {
  if (!inserted || !draftText.replace(/\s+/g, " ").includes(inserted.replace(/\s+/g, " "))) return null;
  return (
    <small className="pg-copilot-chip" data-copilot-provenance>
      <Sparkles size={12} aria-hidden="true" /> Written by copilot · review before sending
    </small>
  );
}

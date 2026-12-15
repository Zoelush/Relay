import { createContext, useContext, useEffect, useRef, useState } from "react";
import { BookOpen, Check, History, Languages, ListCollapse, Lock, MessageCircleQuestion, Pencil, SearchCheck, Sparkles, Square, ThumbsDown, ThumbsUp, X } from "lucide-react";
import { api, chosenWorkspace, InboxError, UNAVAILABLE, UNREACHABLE } from "./api";
import type { CopilotAccess, CopilotCapability, CopilotEvent, CopilotSource } from "../lib/copilot";
import { CATCH_UP_FROM, COMPOSE_ACTIONS, MAX_COMPOSE, MAX_QUESTION, MAX_TRANSLATE_PARTS, NOTE_PREFIX, sameLanguage, type ComposeAction, type SimilarConversation } from "../lib/copilot";
import { languageName } from "../lib/zoe-voice";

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
  onCompose,
  translateTo,
  onTranslate,
}: {
  access: CopilotAccess | null;
  onOpen: (c: CopilotCapability) => void;
  canReply: boolean;
  /** How many messages and notes are new since the teammate last looked (catch-up's offer). */
  newSince: number;
  /** K3: writing help on the selected text (or the whole draft). */
  onCompose: (action: ComposeAction) => void;
  /** K3: the customer's language, when it isn't the teammate's (the reply can be translated into it). */
  translateTo: string | null;
  onTranslate: () => void;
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
      {show("similar") && (
        <button type="button" className="pg-copilot-button" disabled={!!access.paused} title={title("similar", "Resolved conversations like this one")} onClick={() => onOpen("similar")}>
          <SearchCheck size={14} aria-hidden="true" /> Similar conversations
        </button>
      )}
      {show("compose") && (
        // A native list: keyboard and screen readers know it, and choosing runs it at once.
        <select
          className="pg-copilot-button pg-copilot-compose"
          aria-label="Writing help"
          title={title("compose", "Copilot rewrites the selected text, or the whole draft")}
          disabled={!!access.paused}
          value=""
          onMouseDown={(e) => e.stopPropagation()}
          onChange={(e) => {
            if (e.target.value) onCompose(e.target.value as ComposeAction);
          }}
        >
          <option value="">Writing help…</option>
          {(Object.keys(COMPOSE_ACTIONS) as ComposeAction[]).map((a) => (
            <option key={a} value={a}>
              {COMPOSE_ACTIONS[a]}
            </option>
          ))}
        </select>
      )}
      {show("translate") && canReply && translateTo && (
        <button type="button" className="pg-copilot-button" disabled={!!access.paused} title={title("translate", "Copilot translates your reply into the customer's language")} onClick={onTranslate}>
          <Languages size={14} aria-hidden="true" /> Translate to {languageName(translateTo) || translateTo}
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
const HEADING: Record<CopilotCapability, string> = {
  suggest: "Suggested reply",
  ask: "Ask copilot",
  summarize: "Summary",
  catchup: "Catch-up",
  compose: "Writing help",
  translate: "Translation",
  triage: "Title and topic",
  similar: "Similar conversations",
};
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
  extra,
  replaceLabel,
  onReplace,
  onClose,
  onInsert,
}: {
  conversationId: string;
  capability: CopilotCapability;
  /** Catch-up: the teammate's read position when they opened the conversation. */
  since?: number;
  /** Whether the teammate may add internal notes (a summary can be added as one). */
  canNote?: boolean;
  /** K3: what writing help or a translation works on (sent with the request). */
  extra?: Record<string, unknown>;
  /** K3: puts the finished text in the composer (writing help replaces the selection; a translation, the draft). */
  replaceLabel?: string;
  onReplace?: (text: string) => void;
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
                : e.type === "error"
                  ? { ...r, status: "failed", note: e.message }
                  : r,
      );
    };
    return streamCopilot(
      { capability, conversationId, ...(q === undefined ? {} : { question: q }), ...(capability === "catchup" ? { since } : {}), ...extra },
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
  const heading = capability === "compose" && typeof extra?.action === "string" ? `Writing help · ${COMPOSE_ACTIONS[extra.action as ComposeAction]}` : HEADING[capability];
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
        {onReplace && run.status === "done" && run.text && (
          <button type="button" className="pg-copilot-insert" onClick={() => onReplace(run.text)}>
            {replaceLabel ?? "Replace"}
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
export function CopilotProvenance({ inserted, draftText, label }: { inserted: string | null; draftText: string; label?: string }) {
  if (!inserted || !draftText.replace(/\s+/g, " ").includes(inserted.replace(/\s+/g, " "))) return null;
  return (
    <small className="pg-copilot-chip" data-copilot-provenance>
      <Sparkles size={12} aria-hidden="true" /> {label ?? "Written by copilot · review before sending"}
    </small>
  );
}

/** K3: translation in the open conversation (decision 15), as the server keeps it. */
export type Translations = {
  available: boolean;
  why: string | null;
  on: boolean;
  language: string;
  customerLanguage: string | null;
  translations: { partId: string; text: string; from: string | null; same: boolean; rating: string | null }[];
  originals: { partId: string; original: string; language: string }[];
};
type TranslationView = {
  /** Each customer message's translation into the teammate's language, once it's there. */
  messages: Map<string, { text: string; from: string | null; same: boolean; rating: string | null }>;
  /** A reply sent as copilot's translation: the teammate's original. */
  originals: Map<string, { original: string; language: string }>;
  rate: (partId: string, rating: "good" | "bad") => void;
};
const NO_TRANSLATIONS: TranslationView = { messages: new Map(), originals: new Map(), rate: () => {} };
export const CopilotTranslations = createContext<TranslationView>(NO_TRANSLATIONS);

/**
 * Translation for one conversation: what the server keeps, switched on and off, and (while it's
 * on) the customer's messages not yet translated sent to copilot, a batch at a time, as they arrive.
 */
export function useCopilotTranslations(conversationId: string | null, customerParts: string[], enabled: boolean) {
  const [info, setInfo] = useState<(Translations & { conversationId: string }) | null>(null);
  const [error, setError] = useState("");
  const asked = useRef(new Set<string>());
  const busy = useRef(false);
  const running = useRef<AbortController | null>(null);
  const [round, setRound] = useState(0);
  // A batch in flight stops only when the conversation changes or the inbox closes, never because a
  // translation arrived (which changes what's missing).
  useEffect(
    () => () => {
      running.current?.abort();
      running.current = null;
      busy.current = false;
    },
    [conversationId],
  );
  const [loads, setLoads] = useState(0);
  useEffect(() => {
    if (!conversationId || !enabled) return;
    let live = true;
    asked.current = new Set();
    api<Translations>("copilot-translations?conversation=" + encodeURIComponent(conversationId))
      .then((t) => {
        if (!live) return;
        setInfo({ ...t, conversationId });
        setError("");
      })
      .catch(() => live && setInfo(null));
    return () => {
      live = false;
    };
  }, [conversationId, enabled, loads]);
  const current = info && info.conversationId === conversationId ? info : null;
  const missing = current?.on ? customerParts.filter((id) => !current.translations.some((t) => t.partId === id)) : [];
  const key = missing.join(",");
  useEffect(() => {
    if (!current?.on || !key || busy.current || !conversationId) return;
    // Each message is asked for once: one copilot withdrew or failed isn't asked again and again.
    const batch = key
      .split(",")
      .filter((id) => !asked.current.has(id))
      .slice(0, MAX_TRANSLATE_PARTS);
    if (!batch.length) return;
    batch.forEach((id) => asked.current.add(id));
    busy.current = true;
    const controller = new AbortController();
    running.current = controller;
    streamCopilot(
      { capability: "translate", conversationId, partIds: batch },
      (e) => {
        if (e.type === "translation")
          setInfo((i) =>
            i && i.conversationId === conversationId
              ? { ...i, translations: [...i.translations.filter((t) => t.partId !== e.partId), { partId: e.partId, text: e.text, from: e.from, same: e.same, rating: null }] }
              : i,
          );
        else if (e.type === "error" || e.type === "withdrawn") setError(e.type === "error" ? e.message : e.reason);
      },
      controller.signal,
    )
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : UNAVAILABLE);
      })
      .finally(() => {
        if (running.current !== controller) return;
        running.current = null;
        busy.current = false;
        // Anything that arrived meanwhile is asked for next.
        setRound((n) => n + 1);
      });
  }, [key, current?.on, conversationId, round]);
  const toggle = (on: boolean) => {
    if (!conversationId) return;
    setError("");
    api<Translations>("copilot-translating", { conversationId, on })
      .then((t) => setInfo({ ...t, conversationId }))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : UNAVAILABLE));
  };
  const view: TranslationView = current
    ? {
        messages: new Map(current.on ? current.translations.map((t) => [t.partId, t]) : []),
        originals: new Map(current.originals.map((o) => [o.partId, o])),
        rate: (partId, rating) => {
          setInfo((i) => (i ? { ...i, translations: i.translations.map((t) => (t.partId === partId ? { ...t, rating } : t)) } : i));
          api("copilot-translation-rating", { partId, rating }).catch((e: unknown) => setError(e instanceof Error ? e.message : UNAVAILABLE));
        },
      }
    : NO_TRANSLATIONS;
  return { info: current, view, toggle, error, refresh: () => setLoads((n) => n + 1) };
}

/** Offers, or says, translation of the conversation: shown when the customer writes in another language. */
export function CopilotTranslateBar({ info, error, onToggle }: { info: Translations | null; error: string; onToggle: (on: boolean) => void }) {
  if (!info || !info.customerLanguage || sameLanguage(info.customerLanguage, info.language) || (!info.available && !info.on)) return null;
  const from = languageName(info.customerLanguage) || info.customerLanguage;
  const to = languageName(info.language) || info.language;
  return (
    <div className="pg-copilot-translate-bar" role="group" aria-label="Translation">
      <Languages size={14} aria-hidden="true" />
      {info.on ? (
        <>
          <span>
            Showing {from} messages in {to}.
          </span>
          <button type="button" onClick={() => onToggle(false)}>
            Stop translating
          </button>
        </>
      ) : (
        <>
          <span>This customer writes in {from}.</span>
          <button type="button" onClick={() => onToggle(true)}>
            Translate this conversation
          </button>
        </>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}

/** Under a customer's message: copilot's translation, and the teammate's rating of it. */
export function MessageTranslation({ partId }: { partId: string }) {
  const view = useContext(CopilotTranslations);
  const t = view.messages.get(partId);
  if (!t || t.same) return null;
  return (
    <div className="pg-copilot-translation" data-translation>
      <small>
        <Languages size={12} aria-hidden="true" /> Translated by copilot{t.from ? ` from ${languageName(t.from) || t.from}` : ""}
      </small>
      <p>{t.text}</p>
      <span className="pg-copilot-rate" role="group" aria-label="Rate this translation">
        <button type="button" aria-label="Good translation" aria-pressed={t.rating === "good"} onClick={() => view.rate(partId, "good")}>
          <ThumbsUp size={12} aria-hidden="true" />
        </button>
        <button type="button" aria-label="Poor translation" aria-pressed={t.rating === "bad"} onClick={() => view.rate(partId, "bad")}>
          <ThumbsDown size={12} aria-hidden="true" />
        </button>
      </span>
    </div>
  );
}

/** Under a reply sent as copilot's translation: the teammate's own words (internal only). */
export function ReplyOriginal({ partId }: { partId: string }) {
  const o = useContext(CopilotTranslations).originals.get(partId);
  const [open, setOpen] = useState(false);
  if (!o) return null;
  return (
    <div className="pg-copilot-translation" data-original>
      <button type="button" className="pg-copilot-original-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Languages size={12} aria-hidden="true" /> Translated into {languageName(o.language) || o.language} by copilot · {open ? "Hide" : "Show"} your original
      </button>
      {open && <p>{o.original}</p>}
    </div>
  );
}

/** Writing help's limit, for the inbox to check before asking. */
export const COMPOSE_LIMIT = MAX_COMPOSE;

/**
 * K4 (decision 19): resolved conversations like the open one, asked for when the teammate presses
 * the button. Opening one leaves this conversation's draft where it is.
 */
export function CopilotSimilar({ conversationId, onClose, onOpen }: { conversationId: string; onClose: () => void; onOpen: (id: string) => void }) {
  const [got, setGot] = useState<{ status: "loading" } | { status: "done"; items: SimilarConversation[]; degraded: boolean } | { status: "failed"; message: string }>({ status: "loading" });
  useEffect(() => {
    let live = true;
    api<{ conversations: SimilarConversation[]; degraded: boolean }>("copilot-similar?conversation=" + encodeURIComponent(conversationId))
      .then((r) => live && setGot({ status: "done", items: r.conversations, degraded: r.degraded }))
      .catch((e: unknown) => live && setGot({ status: "failed", message: e instanceof Error ? e.message : UNAVAILABLE }));
    return () => {
      live = false;
    };
  }, [conversationId]);
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : null);
  return (
    <section className="pg-copilot" aria-label="Similar conversations" data-status={got.status}>
      <div className="pg-copilot-head">
        <Sparkles size={14} aria-hidden="true" />
        <h3>Similar conversations</h3>
        <small>Only you can see this</small>
        <button type="button" className="pg-copilot-close" aria-label="Close copilot" onClick={onClose}>
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="pg-copilot-body" aria-live="polite">
        {got.status === "loading" && <p className="pg-copilot-waiting">Looking for resolved conversations like this one…</p>}
        {got.status === "failed" && <p className="pg-copilot-note">{got.message}</p>}
        {got.status === "done" && !got.items.length && <p className="pg-copilot-general">No resolved conversation is like this one yet.</p>}
        {got.status === "done" && got.items.length > 0 && (
          <ol className="pg-copilot-similar" aria-label="Similar resolved conversations">
            {got.items.map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => onOpen(c.id)}>
                  {c.title || "Untitled conversation"}
                </button>
                {when(c.resolvedAt) && <small>Resolved {when(c.resolvedAt)}</small>}
                {c.asked && <p>{c.asked}</p>}
                {c.answered && (
                  <p className="pg-copilot-similar-answer">
                    <strong>Last reply:</strong> {c.answered}
                  </p>
                )}
              </li>
            ))}
          </ol>
        )}
        {got.status === "done" && got.degraded && got.items.length > 0 && (
          <p className="pg-copilot-caution">Ordered by matching words only: copilot couldn&apos;t compare their meaning just now.</p>
        )}
      </div>
    </section>
  );
}

/**
 * K4 (decision 17): the conversation's title and topic in its header, each correctable. What copilot
 * set is marked until a teammate changes it; the change is recorded as a correction on the server.
 */
export function CopilotTitle({
  conversationId,
  title,
  titleSource,
  topics,
  onRename,
  onTopic,
}: {
  conversationId: string;
  title: string;
  titleSource: string;
  topics: string[];
  onRename: (title: string) => void;
  onTopic: (topics: string[]) => void;
}) {
  const [info, setInfo] = useState<{ conversationId: string; topic: string | null; topics: string[] } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const shown = topics.join("|");
  useEffect(() => {
    let live = true;
    api<{ topic: string | null; topics: string[] }>("copilot-triage?conversation=" + encodeURIComponent(conversationId))
      .then((r) => live && setInfo({ conversationId, topic: r.topic, topics: r.topics }))
      .catch(() => live && setInfo(null));
    return () => {
      live = false;
    };
    // Copilot's job sets them a little after the conversation arrives: read again when they change.
  }, [conversationId, title, shown]);
  const mine = info?.conversationId === conversationId ? info : null;
  const choices = [...new Set([...(mine?.topics ?? []), ...topics])];
  const topicByCopilot = !!mine?.topic && topics.includes(mine.topic);
  const save = () => {
    const next = (editing ?? "").replace(/\s+/g, " ").trim();
    setEditing(null);
    if (next && next !== title) onRename(next.slice(0, 200));
  };
  return (
    <div className="pg-copilot-title">
      {editing === null ? (
        <span className="pg-copilot-title-row">
          <h2 title={title}>{title}</h2>
          {titleSource === "copilot" && (
            <small className="pg-copilot-mark" data-copilot-title>
              <Sparkles size={11} aria-hidden="true" /> by copilot
            </small>
          )}
          <button type="button" className="pg-copilot-rename" aria-label="Rename conversation" onClick={() => setEditing(title)}>
            <Pencil size={12} aria-hidden="true" />
          </button>
        </span>
      ) : (
        <span className="pg-copilot-title-row">
          <input
            aria-label="Conversation title"
            autoFocus
            value={editing}
            maxLength={200}
            onChange={(e) => setEditing(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                save();
              } else if (e.key === "Escape") setEditing(null);
            }}
          />
          <button type="button" className="pg-copilot-rename" aria-label="Save title" onClick={save}>
            <Check size={12} aria-hidden="true" />
          </button>
          <button type="button" className="pg-copilot-rename" aria-label="Cancel renaming" onClick={() => setEditing(null)}>
            <X size={12} aria-hidden="true" />
          </button>
        </span>
      )}
      {choices.length > 0 && (
        <span className="pg-copilot-topic">
          <select aria-label="Topic" value={topics[0] ?? ""} onChange={(e) => onTopic(e.target.value ? [e.target.value] : [])}>
            <option value="">No topic</option>
            {choices.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          {topicByCopilot && (
            <small className="pg-copilot-mark" data-copilot-topic>
              <Sparkles size={11} aria-hidden="true" /> by copilot
            </small>
          )}
        </span>
      )}
    </div>
  );
}

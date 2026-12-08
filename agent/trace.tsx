import { useEffect, useState } from "react";
import { api } from "./api";

/**
 * Phase 17 O1 (docs/OBSERVABILITY_PLAN.md, decisions 1 to 4): a conversation's traces, for who
 * manages the workspace and Relay support. Each trace is one customer action and what followed:
 * messages saved, jobs and their wait, Zoe's model and connector calls, the live update, deliveries
 * and webhooks, each with its time and outcome. Internals only, never message text.
 */
export type TraceStep = {
  at: string;
  kind: "message" | "job" | "model" | "connector" | "live" | "delivery" | "webhook";
  label: string;
  ms: number | null;
  ok: boolean | null;
  detail: string;
};
export type ConversationTrace = { traceId: string; code: string; startedAt: string; steps: TraceStep[] };

const clock = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
export const duration = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60_000)} min`);
const OUTCOME = (ok: boolean | null) => (ok === true ? "worked" : ok === false ? "failed" : "pending");

/** One trace as text, to paste into a support ticket. */
export function traceText(t: ConversationTrace) {
  return [`Trace ${t.traceId} (reference ${t.code})`, ...t.steps.map((s) => `${s.at}  ${s.label}${s.ms !== null ? ` in ${duration(s.ms)}` : ""}${s.detail ? ` (${s.detail})` : ""}`)].join("\n");
}

export function TraceSteps({ trace }: { trace: ConversationTrace }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <ol className="pg-trace-steps" aria-label={`Trace ${trace.code}`}>
        {trace.steps.map((s, i) => (
          <li key={i} data-kind={s.kind} data-ok={s.ok === null ? "pending" : String(s.ok)}>
            <span className="pg-trace-mark" aria-hidden="true" />
            <span>
              <strong>{s.label}</strong>
              <span className="pg-visually-hidden">: {OUTCOME(s.ok)}</span>
              {s.ms !== null && <> · {duration(s.ms)}</>}
              <br />
              <span className="pg-muted">
                <time dateTime={s.at}>{clock(s.at)}</time>
                {s.detail ? ` · ${s.detail}` : ""}
              </span>
            </span>
          </li>
        ))}
      </ol>
      <button
        type="button"
        className="pg-link-button"
        onClick={() => {
          void navigator.clipboard
            ?.writeText(traceText(trace))
            .then(() => setCopied(true))
            .catch(() => setCopied(false));
        }}
      >
        {copied ? "Copied" : `Copy trace ${trace.code}`}
      </button>
    </>
  );
}

/**
 * The conversation sidebar's Trace panel. Only for who may see it: the server says so, and nothing
 * shows otherwise. The newest trace is open; older ones are a click away.
 */
export function TracePanel({ conversationId, refresh }: { conversationId: string; refresh: number }) {
  const [data, setData] = useState<{ id: string; traces: ConversationTrace[] } | null>(null);
  useEffect(() => {
    let live = true;
    api<{ allowed: boolean; traces?: ConversationTrace[] }>("trace?" + new URLSearchParams({ conversation: conversationId }))
      .then((r) => live && setData(r.allowed ? { id: conversationId, traces: r.traces ?? [] } : null))
      .catch(() => live && setData(null));
    return () => {
      live = false;
    };
  }, [conversationId, refresh]);
  if (!data || data.id !== conversationId || !data.traces.length) return null;
  return (
    <section aria-labelledby="ctx-trace" className="pg-trace">
      <h3 id="ctx-trace">Trace</h3>
      <p className="pg-muted">How each message travelled: what ran, how long it took, and what failed. A customer&apos;s reference is a trace&apos;s first 8 characters.</p>
      {data.traces.map((t, i) => (
        <details key={t.traceId} open={i === 0}>
          <summary>
            <code>{t.code}</code> · {clock(t.startedAt)}
            {t.steps.some((s) => s.ok === false) ? " · something failed" : ""}
          </summary>
          <TraceSteps trace={t} />
        </details>
      ))}
    </section>
  );
}

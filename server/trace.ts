/**
 * Distributed tracing (phase 17 O1; docs/OBSERVABILITY_PLAN.md, decisions 1 to 4).
 *
 * - **One trace id per customer action**, W3C trace context (`traceparent`): the messenger starts
 *   it, the API continues it (or starts one), and it rides through the work that follows.
 * - **Carried by `AsyncLocalStorage`** (Workers' `nodejs_compat`, Node locally), so nothing in
 *   between passes it by hand. `tenant()` puts the current trace id in `relay.trace_id`, and
 *   each traced table's `trace_id` column defaults to it (migration 0122): a message, a job, an
 *   outbox row, a model call, a connector call, a delivery or a webhook written while a trace is
 *   current carries it.
 * - **A job continues the trace it was queued in** (`runJob`), and so does a webhook's attempt.
 * - **Each hop's timing is a span log line** (`span`): names, ids, durations and outcomes, never
 *   content. Hosted, Workers' logs carry them out as OpenTelemetry; locally they're off unless
 *   `RELAY_TRACE_LOG` is set.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { setTraceSource } from "./db";

export type TraceContext = { traceId: string; spanId: string };
export type SpanAttributes = Record<string, string | number | boolean | null | undefined>;
export type SpanRecord = {
  type: "span";
  trace: string;
  span: string;
  parent: string | null;
  name: string;
  start: string;
  ms: number;
  ok: boolean;
} & SpanAttributes;

const store = new AsyncLocalStorage<TraceContext>();
const TRACEPARENT = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
export const TRACE_ID = /^[0-9a-f]{32}$/;
/** What a customer quotes (decision 3): the trace id's first 8 characters. */
export const TRACE_CODE = /^[0-9a-f]{8}$/;

let sink: ((span: SpanRecord) => void) | null = null;
/** Where span lines go: the Worker writes them to its log; tests capture them; null turns them off. */
export function setSpanSink(next: ((span: SpanRecord) => void) | null) {
  sink = next;
}
/** The usual sink: one JSON line per span on the process's log. */
export const logSpan = (span: SpanRecord) => console.log(JSON.stringify(span));

function hex(bytes: number) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
export const newTraceId = () => hex(16);
export const newSpanId = () => hex(8);

/** A valid `traceparent` header's trace and parent span, or null (all-zero ids are invalid). */
export function parseTraceparent(header: string | null | undefined): TraceContext | null {
  const m = TRACEPARENT.exec((header ?? "").trim().toLowerCase());
  if (!m || m[1] === "ff" || /^0+$/.test(m[2]) || /^0+$/.test(m[3])) return null;
  return { traceId: m[2], spanId: m[3] };
}
export const traceparentOf = (t: TraceContext) => `00-${t.traceId}-${t.spanId}-01`;
export const currentTrace = () => store.getStore();
export const currentTraceId = () => store.getStore()?.traceId ?? null;
// `tenant()` puts it in `relay.trace_id` (see `setTraceSource`).
setTraceSource(currentTraceId);
/** The short code a customer quotes for a trace. */
export const traceCode = (traceId: string) => traceId.slice(0, 8);

/**
 * Runs `work` as a span: a child of the current span, or of `within` (a trace id read from a
 * record, or a parsed `traceparent`), or the root of a new trace. Its line is written when it ends,
 * with `ok` false if it threw (the error itself goes on, unrecorded here). `work` may add attributes
 * as it learns them (a response's status, a job's outcome).
 */
export async function span<T>(
  name: string,
  attributes: SpanAttributes,
  work: (context: TraceContext, attributes: SpanAttributes) => Promise<T>,
  within?: string | TraceContext | null,
): Promise<T> {
  const recorded = { ...attributes };
  const outer = typeof within === "string" ? (TRACE_ID.test(within) ? { traceId: within, spanId: null } : null) : within ?? currentTrace() ?? null;
  const context = { traceId: outer?.traceId ?? newTraceId(), spanId: newSpanId() };
  const started = Date.now(),
    clock = performance.now();
  let ok = false;
  try {
    const result = await store.run(context, () => work(context, recorded));
    ok = true;
    return result;
  } finally {
    if (sink)
      sink({
        ...recorded,
        type: "span",
        trace: context.traceId,
        span: context.spanId,
        parent: outer?.spanId ?? null,
        name,
        start: new Date(started).toISOString(),
        ms: Math.round((performance.now() - clock) * 10) / 10,
        ok,
      });
  }
}

/** A span that already happened (its timing measured elsewhere), within a recorded trace id. */
export function recordSpan(name: string, traceId: string | null | undefined, ms: number, ok: boolean, attributes: SpanAttributes = {}) {
  if (!sink || !traceId || !TRACE_ID.test(traceId)) return;
  sink({
    ...attributes,
    type: "span",
    trace: traceId,
    span: newSpanId(),
    parent: currentTrace()?.traceId === traceId ? currentTrace()!.spanId : null,
    name,
    start: new Date(Date.now() - ms).toISOString(),
    ms: Math.round(ms * 10) / 10,
    ok,
  });
}

/** A request path as a span name: ids and long tokens become `:id`, so names stay few. */
export function routeName(method: string, pathname: string) {
  const parts = pathname.split("/").map((s) => (/^[0-9]+$/.test(s) || /^[0-9a-f-]{16,}$/i.test(s) || s.length > 40 ? ":id" : s));
  return `${method} ${parts.join("/")}`;
}

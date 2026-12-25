import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowLeftRight, Crosshair, Play, Plus, X } from "lucide-react";
import { MAX_STEPS, tourGoes, type AnchorTarget, type OutboundContent, type OutboundDefinition, type TourStep } from "../lib/outbound";
import type { BuilderState } from "../server/outbound-builder";
import { TooltipContent, type OnSite } from "../agent/outbound-tooltip";
import { blankStep, moveStep, nameOf, removeStep, StepEditor } from "../agent/outbound-tour";
import "../agent/inbox.css";
import "./builder-panel.css";

/**
 * The panel a teammate builds a tour or a tooltip with, on their own site (phase 13 O8b;
 * docs/OUTBOUND_STEP14.md): Relay's own page in a frame that builder.js holds. It gives the link's
 * code for a token, kept in this frame's own storage, which the site can't read, so the panel is
 * there on the next page too. What's written is saved to the draft as they go; one that someone else
 * changed meanwhile is never saved over without asking. The page is told only what it needs to
 * outline an element or play a preview.
 */
const query = new URLSearchParams(location.search),
  site = query.get("parent") ?? "",
  channel = query.get("channel"),
  workspace = query.get("workspace") ?? "";
const tell = (type: string, data: Record<string, unknown> = {}) => parent.postMessage({ relay: channel, type, ...data }, site);
type Content = Partial<OutboundContent>;
/** `sent`: the save on its way when the page went, which may have arrived. */
type Kept = { token: string; step?: string; side?: "left" | "right"; work?: { content: Content; revision: number; sent?: Content } };
const KEY = `relay-builder:${workspace}:${site}`;
let kept: Kept | null = null;
const keep = (x: Partial<Kept> | null) => {
  kept = x && ({ ...kept, ...x } as Kept);
  try {
    if (kept) sessionStorage.setItem(KEY, JSON.stringify(kept));
    else sessionStorage.removeItem(KEY);
  } catch {
    // No storage in this browser: the panel is for this page only.
  }
};
class CallError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number,
  ) {
    super(message);
  }
}
async function call<T = BuilderState>(action: string, body: Record<string, unknown> = {}, keepalive = false): Promise<T> {
  let r: Response, data: T & { error?: { message?: string; code?: string } };
  try {
    r = await fetch("/v1/messenger/builder", {
      method: "POST",
      credentials: "omit",
      keepalive,
      headers: { "Content-Type": "application/json", ...(kept ? { Authorization: "Bearer " + kept.token } : {}) },
      body: JSON.stringify({ workspaceId: workspace, action, ...body }),
    });
    data = await r.json();
  } catch {
    throw new CallError("Relay can't be reached.", "NETWORK", 0);
  }
  if (!r.ok) throw new CallError(data.error?.message ?? "That didn't work.", data.error?.code ?? "", r.status);
  return data;
}
/** The same, whatever order a store gave its keys back in. */
const same = (a: unknown, b: unknown) => {
  const plain = (x: unknown): unknown => (Array.isArray(x) ? x.map(plain) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).sort(([p], [q]) => (p < q ? -1 : 1)).map(([k, v]) => [k, plain(v)])) : x);
  return JSON.stringify(plain(a)) === JSON.stringify(plain(b));
};

type Way = AnchorTarget & { count: number; fragile: boolean };
type Picked = { ways: Way[]; label: string; embedded: boolean; path: string };
type Mode = "edit" | "pick" | "try";
type Start = { state: BuilderState; content: Content; revision: number; unsaved: boolean };

function Panel({ start, path: first, trying }: { start: Start; path: string; trying: boolean }) {
  const { message, events, expiresAt } = start.state;
  const tour = message.type === "tour";
  const [content, setContent] = useState<Content>(start.content);
  const [problems, setProblems] = useState(start.state.problems);
  const [saved, setSaved] = useState<"saved" | "saving" | "failed">(start.unsaved ? "saving" : "saved");
  const [conflict, setConflict] = useState("");
  const [ended, setEnded] = useState("");
  const [mode, setMode] = useState<Mode>(trying ? "try" : "edit");
  const [side, setSide] = useState<"left" | "right">(kept?.side ?? "right");
  const [path, setPath] = useState(first);
  const [picked, setPicked] = useState<(Picked & { step: string }) | null>(null);
  const [found, setFound] = useState<{ targets: AnchorTarget[]; counts: number[] } | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [result, setResult] = useState("");
  const steps = content.steps ?? [];
  const [chosen, setChosen] = useState(kept?.step ?? "");
  const at = Math.max(0, steps.findIndex((s) => s.id === chosen));
  const step: TourStep | undefined = tour ? steps[at] : undefined;
  const targets = (tour ? step?.targets : content.targets) ?? [];
  const chooseButton = useRef<HTMLButtonElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  // Done choosing: the keyboard is where it was.
  const back = useRef(false);
  useEffect(() => {
    if (mode === "edit" && back.current) chooseButton.current?.focus();
    back.current = false;
  }, [mode]);

  /* Saving: as they go, one at a time, and with what's unsaved kept for the next page. */
  const work = useRef({ content: start.content, revision: start.revision, dirty: start.unsaved, saving: false, stopped: false, timer: 0 });
  const save = useCallback(async function save(leaving = false): Promise<void> {
    const w = work.current;
    clearTimeout(w.timer);
    if (w.saving || !w.dirty || w.stopped) return;
    w.saving = true;
    w.dirty = false;
    const sent = w.content;
    keep({ work: { content: sent, revision: w.revision, sent } });
    setSaved("saving");
    try {
      const r = await call("save", { content: sent, revision: w.revision }, leaving);
      w.revision = r.revision;
      setProblems(r.problems);
      keep({ work: w.dirty ? { content: w.content, revision: w.revision } : undefined });
      if (!w.dirty) setSaved("saved");
    } catch (e) {
      w.dirty = true;
      const { code, status, message } = e as CallError;
      if (code === "OUTBOUND_CHANGED") {
        w.stopped = true;
        setConflict(message);
      } else if ([401, 403, 404].includes(status)) {
        w.stopped = true;
        setEnded(message);
      } else {
        setSaved("failed");
        w.timer = window.setTimeout(() => void save(), 5000);
        return;
      }
    } finally {
      w.saving = false;
    }
    if (w.dirty) void save();
  }, []);
  const change = (next: Content) => {
    const w = work.current;
    w.content = next;
    w.dirty = true;
    keep({ work: { content: next, revision: w.revision, ...(w.saving ? { sent: kept?.work?.sent } : {}) } });
    setContent(next);
    setResult("");
    if (w.stopped) return;
    setSaved("saving");
    clearTimeout(w.timer);
    w.timer = window.setTimeout(() => void save(), 600);
  };
  useEffect(() => {
    if (work.current.dirty) void save();
    const leave = () => void save(true);
    addEventListener("pagehide", leave);
    return () => removeEventListener("pagehide", leave);
  }, [save]);
  const settle = async (mine: boolean) => {
    const w = work.current;
    try {
      const r = await call("read");
      w.revision = r.revision;
      w.stopped = false;
      setConflict("");
      if (mine) return void save();
      w.dirty = false;
      w.content = r.content;
      keep({ work: undefined });
      setContent(r.content);
      setProblems(r.problems);
      setSaved("saved");
    } catch (e) {
      const { status, message } = e as CallError;
      if ([401, 403, 404].includes(status)) setEnded(message);
      else setConflict(message);
    }
  };

  const put = (s: TourStep, x: Partial<TourStep>) => change({ ...work.current.content, steps: (work.current.content.steps ?? []).map((y) => (y.id === s.id ? { ...y, ...x } : y)) });
  const go = (id: string) => {
    setChosen(id);
    keep({ step: id });
    setPicked(null);
    setResult("");
  };
  const add = () => {
    const s = blankStep();
    change({ ...content, steps: [...steps, s] });
    go(s.id);
  };

  /* What the page says. */
  const heard = useRef<(type: string, data: Record<string, unknown>) => void>(() => {});
  useLayoutEffect(() => {
    heard.current = (type, data) => {
      if (type === "page") setPath(String(data.path));
      if (type === "found") setFound(data as unknown as { targets: AnchorTarget[]; counts: number[] });
      if (type === "pickCancelled") {
        back.current = true;
        setMode("edit");
      }
      if (type === "picked") {
        const p = data as unknown as Picked;
        back.current = true;
        setMode("edit");
        setPicked({ ...p, step: step?.id ?? "" });
        const ways = p.ways.map(({ by, value }) => ({ by, value }));
        if (!ways.length) return;
        if (step) put(step, { targets: ways });
        else change({ ...work.current.content, targets: ways });
      }
      if (type === "tried") {
        const id = String(data.stepId ?? "");
        const i = steps.findIndex((s) => s.id === id);
        if (data.state === "step") return setRunning(id);
        setRunning(null);
        setMode("edit");
        if (i >= 0) go(id);
        setResult(
          data.state === "finished"
            ? "It ran to the end."
            : data.state === "missing"
              ? `It ended at step ${i + 1}: its element isn't on ${steps[i]?.page ?? "this page"}.`
              : data.state === "failed"
                ? "It couldn't be shown here."
                : "You closed it.",
        );
      }
    };
  });
  useEffect(() => {
    const hear = (event: MessageEvent) => {
      if (event.source === parent && event.origin === site && event.data?.relay === channel) heard.current(event.data.type, event.data);
    };
    addEventListener("message", hear);
    tell("listening");
    return () => removeEventListener("message", hear);
  }, []);
  const looksFor = JSON.stringify(targets.filter((t) => t.value.trim()));
  useEffect(() => tell("watch", { targets: JSON.parse(looksFor) }), [looksFor, mode]);
  const small = mode !== "edit" && !ended && !conflict;
  useLayoutEffect(() => {
    const place = () => tell("place", { side, small, height: Math.ceil(bar.current?.getBoundingClientRect().height ?? 0) });
    place();
    if (!small || !bar.current) return;
    const sizes = new ResizeObserver(place);
    sizes.observe(bar.current);
    return () => sizes.disconnect();
  }, [side, small, mode]);

  const end = async () => {
    await save(true);
    await call("end").catch(() => {});
    keep(null);
    tell("close");
  };
  if (ended) return <Ended message={ended} />;

  const pick = () => {
    setPicked(null);
    setResult("");
    setMode("pick");
    tell("pick");
  };
  const tryIt = (from?: string) => {
    setResult("");
    setRunning(null);
    setMode("try");
    if (!tour) return tell("try", { kind: "tooltip", tooltip: { title: content.title ?? "", text: content.text ?? "", action: content.action ?? null, targets, show: content.show ?? "hover", side: content.side ?? "auto" } });
    const plain = steps.every((s, i) => (s.advance !== "button" || !s.buttons.length) && tourGoes(steps, i, s.then) === tourGoes(steps, i, "next"));
    tell("try", { kind: "tour", steps, plain, from: from ?? steps[0]?.id });
  };
  const edit = (type: "unpick" | "untry") => {
    tell(type);
    setMode("edit");
    setRunning(null);
  };

  if (small) {
    const s = steps.find((x) => x.id === running);
    return (
      <div ref={bar} className="pgb-bar" role="group" aria-label={mode === "pick" ? "Choosing an element" : "Trying it"}>
        <p role="status">
          {mode === "pick" ? (
            <>
              <strong>Press the element{tour ? " this step is about" : ""}.</strong> Nothing on the page is pressed. ↑ widens it, Esc stops.
            </>
          ) : tour ? (
            <>
              <strong>Trying it{s ? `: step ${steps.indexOf(s) + 1} of ${steps.length}` : "…"}</strong> {s?.advance === "event" ? `It waits for “${s.event}”.` : "This isn't counted."}
            </>
          ) : (
            <>
              <strong>Trying it.</strong> {content.show === "marker" ? "Press the “?” beside the element." : "Point at the element."} This isn&apos;t counted.
            </>
          )}
        </p>
        {mode === "try" && s?.advance === "event" && (
          <button type="button" className="pg-zoe-secondary" onClick={() => tell("happened")}>
            As if it happened
          </button>
        )}
        <button type="button" className="pg-zoe-secondary" onClick={() => edit(mode === "pick" ? "unpick" : "untry")}>
          {mode === "pick" ? "Cancel" : "Stop"}
        </button>
      </div>
    );
  }

  const none = looksFor === "[]";
  const here = !!found && same(found.targets, JSON.parse(looksFor));
  const count = (i: number) => (here && targets[i]?.value.trim() ? found.counts[targets.slice(0, i).filter((t) => t.value.trim()).length] : undefined);
  const isThere = here && found.counts.some((n) => n > 0);
  const elsewhere = !!step?.page && step.page !== path && step.page !== path.split("?")[0];
  const ways = picked && picked.step === (step?.id ?? "") ? picked.ways : null;
  const onSite: OnSite = {
    choose: (
      <div className="pgb-choose">
        <div className="pgb-row">
          <button ref={chooseButton} type="button" className="pg-primary" onClick={pick}>
            <Crosshair size={15} aria-hidden="true" /> {none ? "Choose element" : "Choose another element"}
          </button>
          {!none && here && !elsewhere && <span className={isThere ? "pg-muted" : "pg-attr-error"}>{isThere ? "It's on this page." : "It isn't on this page."}</span>}
        </div>
        {picked && ways && (
          <div role="status" className="pgb-picked">
            <p>
              {ways.length ? "Chosen: " : ""}
              <strong>{picked.label}</strong>
            </p>
            {!ways.length && <p className="pg-attr-error">Relay found no way to find that again. Choose what&apos;s around it, or ask your developer to tag it.</p>}
            {ways.length > 0 && ways[0].count > 1 && <p className="pgb-warn">The page has {ways[0].count} like it, and people get the first. Choose something with a name of its own, or ask your developer to tag it.</p>}
            {ways.length > 0 && ways.every((w) => w.fragile) && <p className="pgb-warn">It&apos;s found only by its place on the page, so a change to the page can break it. A tag from your developer won&apos;t.</p>}
            {ways.length > 0 && ways.every((w) => w.by === "text") && <p className="pgb-warn">It&apos;s found only by its words: not in another language, nor once they change.</p>}
            {picked.embedded && <p className="pgb-warn">That&apos;s an embedded page: Relay can point at all of it, not at something in it.</p>}
          </div>
        )}
        {elsewhere && (
          <p>
            This step is on {step!.page}.{" "}
            <button type="button" className="pg-wf-link" onClick={() => tell("go", { path: step!.page })}>
              Go there
            </button>
          </p>
        )}
        {step && at > 0 && !step.page && isThere && (
          <button type="button" className="pg-wf-link" onClick={() => put(step, { page: path })}>
            Take people to {path} for this step
          </button>
        )}
      </div>
    ),
    note: (i) => {
      const n = count(i);
      return n === undefined || elsewhere ? null : <p className={n === 1 ? "pg-muted" : "pgb-warn"}>{n === 0 ? "Finds nothing on this page." : n === 1 ? "Finds one element on this page." : `Finds ${n} on this page: people get the first.`}</p>;
    },
  };
  return (
    <main className="pgb" aria-label="Build on your site">
      <header className="pgb-head">
        <div>
          <h1>{message.title}</h1>
          <p role="status" className="pg-muted">
            {conflict ? "Not saved" : saved === "saved" ? (message.live ? "Changes saved, not live yet" : "Draft saved") : saved === "saving" ? "Saving…" : "Not saved: trying again…"}
          </p>
        </div>
        <button type="button" className="pgb-icon" aria-label={side === "right" ? "Move to the left" : "Move to the right"} title={side === "right" ? "Move to the left" : "Move to the right"} onClick={() => {
          const to = side === "right" ? "left" : "right";
          setSide(to);
          keep({ side: to });
        }}>
          <ArrowLeftRight size={16} aria-hidden="true" />
        </button>
        <button type="button" className="pgb-icon" aria-label="Finish and close" title="Finish and close" onClick={() => void end()}>
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      <div className="pgb-body">
        {conflict && (
          <div role="alert" className="pgb-conflict">
            <p>{conflict}</p>
            <div className="pgb-row">
              <button type="button" className="pg-zoe-secondary" onClick={() => void settle(false)}>
                Use that version
              </button>
              <button type="button" className="pg-zoe-secondary" onClick={() => void settle(true)}>
                Keep mine instead
              </button>
            </div>
          </div>
        )}
        {result && (
          <p role="status" className="pgb-result">
            {result}
          </p>
        )}
        {tour ? (
          <>
            <nav className="pgb-steps" aria-label="Steps">
              {steps.map((s, i) => (
                <button key={s.id} type="button" aria-current={i === at ? "step" : undefined} aria-label={nameOf(s, i)} title={nameOf(s, i)} onClick={() => go(s.id)}>
                  {i + 1}
                </button>
              ))}
              {steps.length < MAX_STEPS && (
                <button type="button" onClick={add}>
                  <Plus size={14} aria-hidden="true" /> Add a step
                </button>
              )}
            </nav>
            {step ? (
              <StepEditor
                key={step.id}
                step={step}
                i={at}
                steps={steps}
                events={events}
                onSite={onSite}
                onChange={(x) => put(step, x)}
                onMove={(by) => change({ ...content, steps: moveStep(steps, at, by) })}
                onRemove={() => {
                  change({ ...content, steps: removeStep(steps, step.id) });
                  go((steps[at + 1] ?? steps[at - 1])?.id ?? "");
                }}
              />
            ) : (
              <p className="pg-muted">Add the first step, then choose the element it&apos;s about. Between steps, use the page as you always do: the panel stays.</p>
            )}
          </>
        ) : (
          <div className="pgb-tooltip">
            <TooltipContent def={{ type: "tooltip", content: { text: "", ...content } } as OutboundDefinition} set={(x) => x.content && change(x.content)} onSite={onSite} />
          </div>
        )}
        {problems.length > 0 && (
          <section aria-label="Still to do">
            <h2>Still to do</h2>
            <ul>
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <footer className="pgb-foot">
        <div className="pgb-row">
          <button type="button" className="pg-primary" disabled={tour ? !steps.length : none} onClick={() => tryIt()}>
            <Play size={14} aria-hidden="true" /> Try it
          </button>
          {tour && at > 0 && (
            <button type="button" className="pg-zoe-secondary" onClick={() => tryIt(step!.id)}>
              From step {at + 1}
            </button>
          )}
        </div>
        <p className="pg-muted">
          {message.live ? "Publish the changes" : "Set it live"} in Relay. This link works until {new Date(expiresAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}.
        </p>
      </footer>
    </main>
  );
}

function Ended({ message }: { message: string }) {
  useLayoutEffect(() => tell("place", { side: kept?.side ?? "right", small: true, height: 130 }), []);
  return (
    <main className="pgb pgb-ended" aria-label="Build on your site">
      <p role="alert">{message}</p>
      <button
        type="button"
        className="pg-zoe-secondary"
        onClick={() => {
          keep(null);
          tell("close");
        }}
      >
        Close
      </button>
    </main>
  );
}

/** What's to edit: the server's, or what hadn't been saved when the last page went. */
function begin(state: BuilderState): Start {
  const work = kept?.work;
  if (!work || same(work.content, state.content)) return { state, content: state.content, revision: state.revision, unsaved: false };
  // The save on its way then did arrive: what came after it goes on from there.
  const arrived = !!work.sent && same(work.sent, state.content);
  return { state, content: work.content, revision: arrived ? state.revision : work.revision, unsaved: true };
}
const dark = matchMedia("(prefers-color-scheme: dark)");
const paint = () => (document.documentElement.dataset.agentTheme = dark.matches ? "dark" : "light");
paint();
dark.addEventListener("change", paint);
const root = createRoot(document.getElementById("root")!);
let started = false;
addEventListener("message", async (event) => {
  if (event.source !== parent || event.origin !== site || event.data?.relay !== channel || event.data.type !== "initialize" || started) return;
  started = true;
  const { code, path, trying } = event.data as { code: string | null; path: string; trying: boolean };
  try {
    let state: BuilderState;
    if (code) {
      keep(null);
      const opened = await call<BuilderState & { token: string }>("open", { code, origin: site });
      keep({ token: opened.token });
      state = opened;
    } else {
      try {
        kept = JSON.parse(sessionStorage.getItem(KEY) || "null") as Kept | null;
      } catch {
        kept = null;
      }
      if (!kept) throw new Error("This works on one page at a time in this browser. Open it again from the message in Relay.");
      state = await call("read");
    }
    root.render(<Panel start={begin(state)} path={path} trying={trying} />);
  } catch (e) {
    root.render(<Ended message={(e as Error).message} />);
  }
});
tell("ready");

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  useViewport,
  type Connection,
  type Edge,
  type EdgeChange,
  type FinalConnectionState,
  type Node,
  type NodeChange,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ChartNoAxesColumn,
  ClipboardList,
  Clock,
  Flag,
  GitBranch,
  History,
  Hourglass,
  Mail,
  Maximize,
  Megaphone,
  MessageCircle,
  MessageSquare,
  Minus,
  Newspaper,
  Pause,
  Play,
  Plus,
  Redo2,
  Rocket,
  Route,
  Save,
  Smartphone,
  Split,
  Trash2,
  Undo2,
  Users,
  Wand2,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import { api, InboxError } from "./api";
import { same, useHistory } from "./canvas-history";
import { EmptyState, LoadFailed, NoMatches, useLoad } from "./empty";
import { ContentEditor, directoryOf, SendTimeRules, TYPES, type Choices } from "./outbound";
import { opLabel, RulesEditor, type Directory } from "./people";
import { message } from "./settings-ui";
import { Duration } from "./workflow-parts";
import { blankDefinition, sentBy } from "../lib/outbound";
import { isGroup, SEGMENT_FIELDS, type SegmentDefinition, type SegmentItem } from "../lib/segments";
import {
  blocksBefore,
  duration,
  MAX_BLOCKS,
  MAX_WAYS,
  MESSAGE_DID,
  messageDefinition,
  SERIES_TYPES,
  seriesLayout,
  seriesProblems,
  setWay,
  waysOn,
  type MessageBlock,
  type MessageDid,
  type SeriesBlock,
  type SeriesCheck,
  type SeriesDefinition,
  type SeriesLayout,
  type SeriesMessageType,
} from "../lib/series";
import type { SeriesDetail, SeriesNumbers, SeriesPerson, SeriesRow, SeriesStep } from "../server/outbound-series";

/**
 * Series (phase 13, step O9a; docs/OUTBOUND_STEP15.md), behind `outbound_series_v1`, at
 * `#outbound/series` (the list) and `#outbound/s/<id>` (one): a canvas of who enters and the blocks
 * they go through, drawn as the workflow builder's is, with a panel for what's selected. Every way on
 * can be chosen in the panel too, so nothing needs a drag. What stops it going live is checked here
 * with the engine's own `seriesProblems`, and the server adds what isn't available. The numbers are
 * the server's: how many are at each block and went each way, each person's way through and why, and
 * the goal against the control group.
 */
const STATE: Record<string, string> = { draft: "Draft", live: "Live", paused: "Paused", archived: "Archived" };
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const people = (n: number) => `${n.toLocaleString("en")} ${n === 1 ? "person" : "people"}`;
const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "—");

type AddKind = SeriesMessageType | "wait" | "until" | "condition" | "split" | "exit";
const ICONS: Record<AddKind, LucideIcon> = {
  chat: MessageSquare, banner: Megaphone, post: Newspaper, email: Mail, sms: Smartphone, whatsapp: MessageCircle, survey: ClipboardList, tour: Route,
  wait: Clock, until: Hourglass, condition: GitBranch, split: Split, exit: Flag,
};
const HUES: Record<SeriesBlock["kind"], string> = { message: "violet", wait: "amber", until: "amber", condition: "sky", split: "sky", exit: "slate" };
const RULE_BLOCKS: { kind: AddKind; label: string; name: string }[] = [
  { kind: "wait", label: "Wait a set time", name: "Wait" },
  { kind: "until", label: "Wait until something happens", name: "Wait until" },
  { kind: "condition", label: "Condition", name: "Condition" },
  { kind: "split", label: "Split by chance", name: "Split" },
  { kind: "exit", label: "Exit", name: "Exit" },
];
function BlockIcon({ kind }: { kind: AddKind }) {
  const Icon = ICONS[kind];
  return <Icon size={14} aria-hidden="true" />;
}

/** The message types this workspace has on. */
function typesOn(c: Choices): SeriesMessageType[] {
  const on: Record<SeriesMessageType, boolean> = { chat: true, banner: true, post: !!c.posts, email: !!c.email, sms: !!c.broadcasts?.sms, whatsapp: !!c.broadcasts?.whatsapp, survey: !!c.surveys, tour: !!c.tours };
  return SERIES_TYPES.filter((t) => on[t]);
}
function subscriptionsFor(b: Pick<MessageBlock, "type" | "content">, c: Choices) {
  const by = sentBy(b);
  return (by === "email" ? c.emailSubscriptions : b.type === "sms" ? c.broadcasts?.smsSubscriptions : b.type === "whatsapp" ? c.broadcasts?.whatsappSubscriptions : c.subscriptions) ?? [];
}

/* Rules and checks in words. */
function ruleWords(r: SegmentItem, dir: Directory): string {
  if (isGroup(r)) return `(${rulesWords(r, dir)})`;
  const named = r.field === "subscription" ? (dir.subscriptions.find((s) => s.id === r.key)?.name ?? "a subscription") : r.field === "tag" ? "Tag" : r.field === "attribute" ? r.key : r.field === "event" ? `“${r.key ?? ""}”` : (SEGMENT_FIELDS[r.field]?.label ?? r.field);
  if (r.op === "more_than_days_ago" || r.op === "less_than_days_ago") return `${named} ${r.op === "more_than_days_ago" ? "more" : "less"} than ${r.value ?? "…"} days ago`;
  const value = r.field === "tag" ? ` “${dir.tags?.find((t) => t.id === r.value)?.name ?? "…"}”` : r.value === undefined || r.value === "" ? "" : ` “${String(r.value)}”`;
  return `${named} ${opLabel(r.field, r.op)}${value}${r.count && r.count > 1 ? ` ${r.count} times` : ""}${r.days ? ` in the last ${r.days} days` : ""}`;
}
const rulesWords = (g: SegmentDefinition, dir: Directory): string => g.rules.map((r) => ruleWords(r, dir)).join(g.match === "all" ? " and " : " or ");
function checkWords(c: SeriesCheck, blocks: { id: string; name: string }[], dir: Directory): string {
  if (c.by === "rules") return c.rules.rules.length ? rulesWords(c.rules, dir) : "no rules yet";
  if (c.by === "event") return c.event ? `“${c.event}” was done` : "no event yet";
  const m = blocks.find((b) => b.id === c.block) as MessageBlock | undefined;
  const did = m?.type ? MESSAGE_DID[m.type][c.did] : { seen: "was seen", clicked: "was clicked", replied: "was replied to", finished: "was finished" }[c.did];
  return m ? `“${m.name}” ${did}` : "no message yet";
}
function whoWords(d: SeriesDefinition, c: Choices, dir: Directory) {
  const segment = d.entry.segmentId ? (c.segments.find((s) => s.id === d.entry.segmentId)?.name ?? "A segment") : "Everyone";
  return `${segment}${d.entry.rules.rules.length ? `, where ${rulesWords(d.entry.rules, dir)}` : ""}`;
}
function blockWords(b: SeriesBlock, blocks: SeriesBlock[], dir: Directory): string {
  switch (b.kind) {
    case "message": {
      const c = b.content;
      const written = c.subject || c.title || c.text || c.steps?.[0]?.title || c.questions?.[0]?.text || "";
      return written ? `“${written.slice(0, 90)}${written.length > 90 ? "…" : ""}”` : c.doc ? "" : "Nothing written yet";
    }
    case "wait":
      return duration(b.minutes);
    case "until":
      return `Until ${checkWords(b.check, blocks, dir)}`;
    case "condition":
      return b.ways.map((w) => `${w.name}: ${checkWords(w.check, blocks, dir)}`).join("\n");
    case "split":
      return "By chance; the same person always goes the same way";
    default:
      return "The series ends here";
  }
}
/** Why someone went the way they did, as the engine recorded it. */
function whyWords(s: SeriesStep, blocks: { id: string; name: string }[], dir: Directory): string {
  const w = s.why;
  if (w.skipped) return `Skipped: ${String(w.skipped)}`;
  if (w.sent) return "It was sent.";
  if (w.seen) return "They saw it.";
  if (w.notSeen) return `They didn't see it in ${duration(Number(w.notSeen) * 1440)}.`;
  if (w.waited) return `They waited ${duration(Number(w.waited))}.`;
  if (w.chance) return `By chance (${String(w.chance)}% go this way).`;
  if (w.matched === true || w.met === true) return s.check ? `Because ${checkWords(s.check, blocks, dir)}.` : "It was true of them.";
  if (w.matched === false) return "None of the other ways was true of them.";
  if (w.met === false) return s.check ? `Not in time: ${checkWords(s.check, blocks, dir)}.` : "It didn't happen in time.";
  return "";
}

/** The list at `#outbound/series`, or one series' canvas. */
export function SeriesArea({ id, choices, menu, onOpen }: { id: string | null; choices: Choices; menu: React.ReactNode; onOpen: (page: string | null) => void }) {
  return id ? <SeriesBuilder key={id} id={id} choices={choices} onBack={() => onOpen("series")} /> : <SeriesList menu={menu} onOpen={(x) => onOpen("s/" + x)} />;
}

/* ------------------------------------------------------------------------------------------ */
/* The list                                                                                    */

function SeriesList({ menu, onOpen }: { menu: React.ReactNode; onOpen: (id: string) => void }) {
  const { data, error: failed, retry } = useLoad(() => api<{ series: SeriesRow[] }>("outbound-series"), []);
  const rows = data?.series ?? null;
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [state, setState] = useState("");
  const [error, setError] = useState("");
  const shown = (rows ?? []).filter((r) => !state || r.state === state);
  return (
    <>
      <header className="pg-top pg-settings-head">
        {menu}
        <div>
          <h2>Series</h2>
          <p className="pg-muted">A planned path of messages, with waits and choices between them. Each person goes through at their own pace, within the limits in Settings › Outbound.</p>
        </div>
        <div className="pg-settings-save">
          <select aria-label="State" value={state} onChange={(e) => setState(e.target.value)}>
            <option value="">All states</option>
            <option value="live">Live</option>
            <option value="draft">Drafts</option>
            <option value="paused">Paused</option>
          </select>
          <button type="button" className="pg-primary" onClick={() => setCreating(true)}>
            <Plus size={14} aria-hidden="true" /> New series
          </button>
        </div>
      </header>
      <div className="pg-settings-body wide">
        {creating && (
          <form
            className="pg-settings-row pg-people-rules"
            aria-label="New series"
            onSubmit={async (e) => {
              e.preventDefault();
              setError("");
              try {
                onOpen((await api<SeriesDetail>("outbound-series", { action: "create", name: name.trim() || "Untitled series" })).series.id);
              } catch (x) {
                setError(message(x, "The series couldn't be made."));
              }
            }}
          >
            <label className="pg-settings-field">
              <span className="pg-settings-label">Name</span>
              <input autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <button type="submit" className="pg-primary">
              Create
            </button>
            <button type="button" className="pg-wf-link" onClick={() => setCreating(false)}>
              Cancel
            </button>
            {error && (
              <p role="alert" className="pg-attr-error">
                {error}
              </p>
            )}
          </form>
        )}
        {failed !== null && !rows ? (
          <LoadFailed what="series" error={failed} onRetry={retry} />
        ) : !rows ? null : shown.length ? (
          <table className="pg-email-records pg-people-table" aria-label="Series">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">State</th>
                <th scope="col">Messages</th>
                <th scope="col">In it now</th>
                <th scope="col">Finished</th>
                <th scope="col">Left early</th>
                <th scope="col">Updated</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((s) => (
                <tr key={s.id}>
                  <th scope="row">
                    <button type="button" className="pg-wf-link" onClick={() => onOpen(s.id)}>
                      {s.name}
                    </button>
                  </th>
                  <td>
                    <span className="pg-email-status" data-status={s.state === "live" ? "verified" : s.state === "paused" ? "failed" : "pending"}>
                      {STATE[s.state]}
                    </span>
                  </td>
                  <td>{s.messages}</td>
                  <td>{s.totals.active}</td>
                  <td>{s.totals.finished}</td>
                  <td>
                    {s.totals.left}
                    {s.totals.goal ? <span className="pg-muted"> ({s.totals.goal} reached the goal)</span> : null}
                  </td>
                  <td>{when(s.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : creating ? null : !rows.length ? (
          <EmptyState icon={Waypoints} title="No series yet">
            Plan a path once, such as a welcome with a follow-up for those who haven&apos;t started, and each person goes through it by themselves.
          </EmptyState>
        ) : (
          <NoMatches what="series" title="No series in this state" onClear={() => setState("")} clearLabel="Show all states">
            Series move here when they&apos;re in this state.
          </NoMatches>
        )}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------------------------------ */
/* The canvas's cards                                                                          */

type EntryData = { starts: string; who: string; estimate: string; flagged: boolean };
type BlockData = { block: SeriesBlock; summary: string; ways: { id: string; label: string; to: string; optional: boolean; went: number }[]; here: number; flagged: boolean; live: boolean; lit: boolean };

function EntryCard({ data, selected }: NodeProps<Node<EntryData>>) {
  return (
    <div className="pg-wf-card pg-wf-trigger" data-selected={selected ? "true" : undefined} data-flagged={data.flagged ? "true" : undefined}>
      <div className="pg-wf-card-head">
        <span className="pg-wf-badge" aria-hidden="true">
          <Users size={14} />
        </span>
        <strong>{data.starts}</strong>
        {data.flagged && <AlertTriangle size={14} className="pg-wf-flag" aria-label="Has a problem" />}
      </div>
      <p className="pg-wf-card-line">{data.who}</p>
      {data.estimate && <p className="pg-wf-card-line pg-muted">{data.estimate}</p>}
      <Handle type="source" position={Position.Right} id="start" className="pg-wf-handle" />
    </div>
  );
}
function BlockCard({ data, selected }: NodeProps<Node<BlockData>>) {
  const { block } = data;
  return (
    <div className="pg-wf-card pg-series-card" data-hue={HUES[block.kind]} data-selected={selected ? "true" : undefined} data-flagged={data.flagged ? "true" : undefined} data-visited={data.lit ? "true" : undefined}>
      <Handle type="target" position={Position.Left} className="pg-wf-handle" />
      <div className="pg-wf-card-head">
        <span className="pg-wf-badge" aria-hidden="true">
          <BlockIcon kind={block.kind === "message" ? block.type : block.kind} />
        </span>
        <strong>{block.name}</strong>
        {data.flagged && <AlertTriangle size={14} className="pg-wf-flag" aria-label="Has a problem" />}
        {data.live && block.kind !== "exit" && <span className="pg-series-here">{data.here} here</span>}
      </div>
      {data.summary && <p className="pg-wf-card-line pg-series-summary">{data.summary}</p>}
      {data.ways.length > 0 && (
        <div className="pg-wf-outlets">
          {data.ways.map((w) => (
            <div key={w.id} className="pg-wf-outlet" data-open={w.to || w.optional ? undefined : "true"}>
              <span>
                {w.label}
                {w.to || w.optional ? "" : ": not connected"}
              </span>
              {data.live && <span className="pg-series-went">{w.went}</span>}
              <Handle type="source" position={Position.Right} id={w.id} className="pg-wf-handle" />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
const NODE_TYPES = { entry: EntryCard, block: BlockCard };

/* ------------------------------------------------------------------------------------------ */
/* The builder                                                                                 */

type Draft = { name: string; definition: SeriesDefinition; layout: SeriesLayout };
type Panel = "edit" | "people" | "results" | "versions";
const fromDetail = (d: SeriesDetail): Draft => ({ name: d.series.name, definition: d.draft, layout: { ...seriesLayout(d.draft), ...d.layout } });

function SeriesBuilder({ id, choices, onBack }: { id: string; choices: Choices; onBack: () => void }) {
  const { data: detail, error: failed, retry } = useLoad(() => api<SeriesDetail>(`outbound-series?id=${encodeURIComponent(id)}`), [id]);
  if (!detail)
    return (
      <section className="pg-wf-builder" aria-label="Series" aria-busy={failed === null}>
        <header className="pg-wf-bar">
          <button type="button" className="pg-zoe-secondary" onClick={onBack}>
            <ArrowLeft size={14} aria-hidden="true" /> Series
          </button>
        </header>
        {failed !== null && <LoadFailed what="this series" error={failed} onRetry={retry} />}
      </section>
    );
  return (
    <ReactFlowProvider>
      <Editor initial={detail} choices={choices} onBack={onBack} />
    </ReactFlowProvider>
  );
}

const newId = () => crypto.randomUUID().slice(0, 8);
/** "Chat", then "Chat 2": a name nothing else has. */
function freeName(base: string, blocks: SeriesBlock[]) {
  const taken = new Set(blocks.map((b) => b.name));
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base} ${n}`;
    if (!taken.has(name)) return name;
  }
}
function newBlock(kind: AddKind, d: SeriesDefinition, choices: Choices, next: string): SeriesBlock {
  const id = newId();
  const rule = RULE_BLOCKS.find((r) => r.kind === kind);
  const name = freeName(rule?.name ?? TYPES[kind as SeriesMessageType], d.blocks);
  const rules: SeriesCheck = { by: "rules", rules: { match: "all", rules: [] } };
  if (kind === "wait") return { id, name, kind, minutes: 1440, next };
  if (kind === "until") return { id, name, kind, check: { by: "event", event: "" }, minutes: 3 * 1440, met: next, timedOut: "" };
  if (kind === "condition") return { id, name, kind, ways: [{ id: newId(), name: "Yes", check: rules, to: next }], else: "" };
  if (kind === "split") return { id, name, kind, ways: [{ id: newId(), name: "A", percent: 50, to: next }, { id: newId(), name: "B", percent: 50, to: "" }] };
  if (kind === "exit") return { id, name, kind };
  const content = blankDefinition(kind, choices.teammates[0]?.id ?? "").content;
  return { id, name, kind: "message", messageId: crypto.randomUUID(), type: kind, content, subscriptionTypeId: subscriptionsFor({ type: kind, content }, choices)[0]?.id ?? "", sendTime: [], quietHours: true, giveUpDays: 7, next, notSeen: "" };
}

function Editor({ initial, choices, onBack }: { initial: SeriesDetail; choices: Choices; onBack: () => void }) {
  const [detail, setDetail] = useState(initial);
  const s = detail.series;
  const history = useHistory(fromDetail(initial));
  const { draft, change, undo, redo } = history;
  const def = draft.definition;
  const [saved, setSaved] = useState<Draft>(() => fromDetail(initial));
  const dirty = !same(draft, saved);
  const latest = useRef(draft);
  useEffect(() => {
    latest.current = draft;
  }, [draft]);
  const [selected, setSelected] = useState("entry");
  const [panel, setPanel] = useState<Panel>("edit");
  const [atBlock, setAtBlock] = useState("");
  const [lit, setLit] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState("");
  /** Choosing a block to add: where, and which way leads to it. */
  const [adding, setAdding] = useState<{ at?: { x: number; y: number }; from?: { node: string; way: string } } | null>(null);
  const flow = useReactFlow();
  const dir = useMemo(() => directoryOf(choices), [choices]);

  /* What stops it going live: the draft's own problems now, and what the server found missing in the saved one. */
  const problems = useMemo(() => {
    const now = seriesProblems(def);
    const known = new Set(seriesProblems(saved.definition).map((p) => p.text));
    // Said by the server about a block that hasn't changed since.
    const still = (p: { block: string | null }) => (p.block ? same(def.blocks.find((b) => b.id === p.block), saved.definition.blocks.find((b) => b.id === p.block)) : same([def.entry, def.goal], [saved.definition.entry, saved.definition.goal]));
    return [...now, ...detail.problems.filter((p) => !known.has(p.text) && still(p) && !now.some((x) => x.text === p.text))];
  }, [def, saved.definition, detail.problems]);
  const flagged = useMemo(() => new Set(problems.map((p) => p.block)), [problems]);

  /* How many match now, a moment after who it's for changes. */
  const [estimate, setEstimate] = useState("");
  const whoKey = JSON.stringify([def.entry.segmentId, def.entry.rules]);
  useEffect(() => {
    let on = true;
    const t = setTimeout(() => {
      api<{ count: number }>("outbound-series", { action: "audience", definition: latest.current.definition })
        .then((r) => on && setEstimate(`${people(r.count)} ${r.count === 1 ? "matches" : "match"} now`))
        .catch((e) => on && setEstimate(e instanceof InboxError && e.status === 400 ? "Finish the rules to see how many match." : ""));
    }, 400);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [whoKey]);

  /* The numbers move while it's live. */
  const { numbers } = detail;
  const running = s.liveVersion !== null;
  useEffect(() => {
    if (s.state !== "live") return;
    const t = setInterval(() => {
      if (document.hidden) return;
      api<SeriesDetail>(`outbound-series?id=${encodeURIComponent(s.id)}`)
        .then((d) => setDetail((now) => ({ ...now, numbers: d.numbers })))
        .catch(() => {});
    }, 30_000);
    return () => clearInterval(t);
  }, [s.id, s.state]);

  /* Edits */
  const setDef = (fn: (d: SeriesDefinition) => SeriesDefinition, group: string | null = null) => change((d) => ({ ...d, definition: fn(d.definition) }), group);
  const setBlock = (block: string, fn: (b: SeriesBlock) => SeriesBlock, group: string | null = null) => setDef((d) => ({ ...d, blocks: d.blocks.map((b) => (b.id === block ? fn(b) : b)) }), group && `${block}:${group}`);
  /** Points a way at a block: "start" is where people enter. */
  const lead = (d: SeriesDefinition, node: string, way: string, to: string): SeriesDefinition => (node === "entry" ? { ...d, start: to } : { ...d, blocks: d.blocks.map((b) => (b.id === node ? setWay(b, way, to) : b)) });
  const toOf = (d: SeriesDefinition, node: string, way: string) => (node === "entry" ? d.start : (waysOn(d.blocks.find((b) => b.id === node)!).find((w) => w.id === way)?.to ?? ""));
  const add = (kind: AddKind) => {
    const { at, from } = adding ?? {};
    setAdding(null);
    if (def.blocks.length >= MAX_BLOCKS) {
      setError(`A series has ${MAX_BLOCKS} blocks at most.`);
      return;
    }
    // Put in on a way that led somewhere, it leads there itself.
    const next = from ? toOf(def, from.node, from.way) : "";
    const b = newBlock(kind, def, choices, next);
    change((d) => {
      const definition = { ...d.definition, blocks: [...d.definition.blocks, b] };
      const near = from && d.layout[from.node];
      let layout = d.layout;
      let spot = at ?? { x: Math.max(...Object.values(layout).map((p) => p.x)) + 340, y: 0 };
      if (!at && near) {
        spot = { x: near.x + 340, y: next && layout[next] ? layout[next].y : near.y };
        // In line: what it now leads to, and everything after, moves along to make room.
        const taken = () => Object.values(layout).some((p) => Math.abs(p.x - spot.x) < 300 && Math.abs(p.y - spot.y) < 180);
        if (next && taken()) layout = Object.fromEntries(Object.entries(layout).map(([k, p]) => [k, p.x > near.x + 40 ? { x: p.x + 340, y: p.y } : p]));
        while (taken()) spot = { x: spot.x, y: spot.y + 230 };
      }
      return { ...d, definition: from ? lead(definition, from.node, from.way, b.id) : definition, layout: { ...layout, [b.id]: spot } };
    });
    setTimeout(() => void flow.fitView({ duration: 300, padding: 0.2, maxZoom: 1 }), 50);
    setSelected(b.id);
    setPanel("edit");
  };
  const removeBlocks = (ids: string[]) => {
    const gone = new Set(ids.filter((x) => x !== "entry"));
    if (!gone.size) return;
    change((d) => {
      // What led to a block with one way on now leads to where that went.
      const after = (to: string, seen: string[] = []): string => {
        if (!gone.has(to) || seen.includes(to)) return gone.has(to) ? "" : to;
        const b = d.definition.blocks.find((x) => x.id === to);
        return b && (b.kind === "message" || b.kind === "wait") ? after(b.next, [...seen, to]) : "";
      };
      const blocks = d.definition.blocks.filter((b) => !gone.has(b.id)).map((b) => waysOn(b).reduce((x, w) => (gone.has(w.to) ? setWay(x, w.id, after(w.to)) : x), b));
      const layout = Object.fromEntries(Object.entries(d.layout).filter(([k]) => !gone.has(k)));
      return { ...d, definition: { ...d.definition, start: after(d.definition.start), blocks }, layout };
    });
    setSelected("entry");
  };

  /* The canvas: cards and lines come from the draft, as in the workflow builder. */
  const [measured, setMeasured] = useState<Record<string, { width: number; height: number }>>({});
  const [moving, setMoving] = useState<Record<string, { x: number; y: number }>>({});
  const [lines, setLines] = useState<ReadonlySet<string>>(new Set());
  const nodes = useMemo((): Node[] => {
    const place = (x: string) => moving[x] ?? draft.layout[x] ?? { x: 0, y: 0 };
    return [
      {
        id: "entry",
        type: "entry",
        position: place("entry"),
        measured: measured.entry,
        deletable: false,
        selected: selected === "entry",
        data: { starts: def.entry.on === "event" ? (def.entry.event ? `When “${def.entry.event}” happens` : "When an event happens") : def.entry.on === "workflow" ? "When a workflow starts it" : "People who match", who: whoWords(def, choices, dir), estimate, flagged: flagged.has(null) } satisfies EntryData,
        ariaLabel: "Who enters",
      },
      ...def.blocks.map((b) => ({
        id: b.id,
        type: "block",
        position: place(b.id),
        measured: measured[b.id],
        selected: selected === b.id,
        data: {
          block: b,
          summary: blockWords(b, def.blocks, dir),
          ways: waysOn(b).map((w) => ({ id: w.id, label: w.label, to: w.to, optional: w.fallback !== undefined, went: numbers.blocks[b.id]?.ways[w.id] ?? 0 })),
          here: numbers.blocks[b.id]?.here ?? 0,
          flagged: flagged.has(b.id),
          live: running,
          lit: panel === "people" && lit.has(b.id),
        } satisfies BlockData,
        ariaLabel: `Block ${b.name}`,
      })),
    ];
  }, [draft.layout, def, moving, measured, selected, estimate, flagged, choices, dir, numbers, running, panel, lit]);
  const edges = useMemo((): Edge[] => {
    const there = new Map(def.blocks.map((b) => [b.id, b]));
    const line = (source: string, way: string, label: string, to: string): Edge[] => (there.has(to) ? [{ id: `${source}:${way}`, source, sourceHandle: way, target: to, ariaLabel: `${label} to ${there.get(to)!.name}`, className: "pg-wf-edge", type: "smoothstep", selected: lines.has(`${source}:${way}`) }] : []);
    return [...line("entry", "start", "People who enter go", def.start), ...def.blocks.flatMap((b) => waysOn(b).flatMap((w) => line(b.id, w.id, `${b.name}, ${w.label},`, w.to)))];
  }, [def, lines]);
  const onNodesChange = (changes: NodeChange[]) => {
    for (const c of changes) {
      if (c.type === "dimensions" && c.dimensions) {
        const size = c.dimensions;
        setMeasured((m) => (m[c.id]?.width === size.width && m[c.id]?.height === size.height ? m : { ...m, [c.id]: size }));
      }
      if (c.type === "position" && c.position && c.dragging) {
        const at = c.position;
        setMoving((m) => ({ ...m, [c.id]: at }));
      }
      if (c.type === "select" && c.selected) select(c.id);
    }
  };
  const select = (x: string) => {
    setSelected(x);
    // Looking at who's in it: the block pressed is the one to list.
    if (panel === "people" && x !== "entry") setAtBlock(x);
    else setPanel("edit");
  };
  const onEdgesChange = (changes: EdgeChange[]) =>
    setLines((now) => {
      const next = new Set(now);
      for (const c of changes) if (c.type === "select") void (c.selected ? next.add(c.id) : next.delete(c.id));
      return next;
    });
  const onConnect = (c: Connection) => {
    if (!c.target || c.target === "entry") return;
    if (c.source === c.target) return setError("A block can't lead back to itself.");
    setDef((d) => lead(d, c.source, c.sourceHandle ?? "next", c.target));
  };
  const onConnectEnd = (event: MouseEvent | TouchEvent, c: FinalConnectionState) => {
    // Dropped on empty canvas: choose the block to put there.
    if (c.isValid || !c.fromNode || c.toNode) return;
    const point = "changedTouches" in event ? event.changedTouches[0] : event;
    setAdding({ at: flow.screenToFlowPosition({ x: point.clientX, y: point.clientY }), from: { node: c.fromNode.id, way: c.fromHandle?.id ?? "next" } });
  };

  /* Keys: undo and redo outside fields (fields keep their own). */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key === "Escape") setAdding(null);
      if (t?.closest("input,textarea,select,[contenteditable=true]")) return;
      if (t && t !== document.body && !t.closest(".pg-wf-builder")) return;
      if (!(e.metaKey || e.ctrlKey)) return;
      const k = e.key.toLowerCase();
      if (k !== "z" && k !== "y") return;
      e.preventDefault();
      if (k === "z" && !e.shiftKey) undo();
      else redo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  /* Saving and going live */
  const apply = (d: SeriesDetail, sent?: Draft) => {
    setDetail(d);
    const next = fromDetail(d);
    setSaved(next);
    // What was typed while it was being saved stays, and is unsaved.
    if (!sent || same(sent, latest.current)) history.replace(next);
  };
  const run = async (label: string, fn: () => Promise<string | void>) => {
    setBusy(label);
    setError("");
    setNotice("");
    setConflict("");
    try {
      setNotice((await fn()) ?? "");
    } catch (e) {
      if (e instanceof InboxError && e.code === "SERIES_CHANGED") setConflict(e.message);
      else setError(message(e, "That didn't work."));
    } finally {
      setBusy("");
    }
  };
  const save = async (revision = s.revision) => {
    const sent = latest.current;
    const d = await api<SeriesDetail>("outbound-series", { action: "save", id: s.id, revision, name: sent.name, definition: sent.definition, layout: sent.layout });
    apply(d, sent);
  };
  const act = (action: "pause" | "resume", done: string) =>
    run(action === "pause" ? "Pausing…" : "Resuming…", async () => {
      const d = await api<SeriesDetail>("outbound-series", { action, id: s.id });
      // Only its state: what's being changed here stays as it is.
      setDetail((now) => ({ ...now, series: { ...now.series, state: d.series.state }, numbers: d.numbers }));
      return done;
    });
  const publish = () =>
    run("Setting live…", async () => {
      if (dirty) await save();
      const d = await api<SeriesDetail>("outbound-series", { action: "publish", id: s.id });
      // Publishing changes nothing in the draft: what's been typed since stays, and is unsaved.
      setDetail(d);
      setSaved(fromDetail(d));
      return s.liveVersion === null ? "It's live." : d.series.state === "paused" ? "Published. It's still paused." : "Published. People already in it finish the version they started.";
    });

  const viewport = useViewport();
  const focus = (x: string) => {
    setSelected(x);
    setPanel("edit");
    const p = draft.layout[x];
    if (p) void flow.setCenter(p.x + 140, p.y + 80, { zoom: Math.max(viewport.zoom, 0.8), duration: 300 });
  };
  const tidy = () => {
    change((d) => ({ ...d, layout: seriesLayout(d.definition) }));
    setTimeout(() => void flow.fitView({ duration: 300, padding: 0.2 }), 50);
  };
  const toggle = (p: Panel) => setPanel(panel === p ? "edit" : p);
  const current = def.blocks.find((b) => b.id === selected);
  const status = busy || (dirty ? "Unsaved changes" : notice || (s.changed ? "Saved, not yet published" : s.liveVersion ? `Version ${s.liveVersion}` : "Saved as a draft"));
  const leave = () => (dirty && !window.confirm("Leave without saving your changes?") ? undefined : onBack());
  return (
    <section className="pg-wf-builder" aria-label={`Series ${draft.name}`}>
      <header className="pg-wf-bar">
        <button type="button" className="pg-zoe-secondary" onClick={leave}>
          <ArrowLeft size={14} aria-hidden="true" /> Series
        </button>
        <input className="pg-wf-name" aria-label="Series name" maxLength={80} value={draft.name} onChange={(e) => change((d) => ({ ...d, name: e.target.value }), "name")} />
        <span className="pg-wf-state" data-state={s.state} aria-label="Series state">
          {STATE[s.state]}
        </span>
        <span role="status" className="pg-muted pg-wf-status">
          {status}
        </span>
        <span className="pg-wf-bar-tools">
          <button type="button" className="pg-wf-icon" aria-label="Undo" title="Undo (⌘Z)" disabled={!history.canUndo} onClick={undo}>
            <Undo2 size={16} aria-hidden="true" />
          </button>
          <button type="button" className="pg-wf-icon" aria-label="Redo" title="Redo (⇧⌘Z)" disabled={!history.canRedo} onClick={redo}>
            <Redo2 size={16} aria-hidden="true" />
          </button>
          {running && (
            <>
              <button type="button" className="pg-zoe-secondary" aria-pressed={panel === "people"} onClick={() => (setAtBlock(""), toggle("people"))}>
                <Users size={14} aria-hidden="true" /> People
              </button>
              <button type="button" className="pg-zoe-secondary" aria-pressed={panel === "results"} onClick={() => toggle("results")}>
                <ChartNoAxesColumn size={14} aria-hidden="true" /> Results
              </button>
              <button type="button" className="pg-zoe-secondary" aria-pressed={panel === "versions"} onClick={() => toggle("versions")}>
                <History size={14} aria-hidden="true" /> Versions
              </button>
            </>
          )}
          {s.state === "live" && (
            <button type="button" className="pg-zoe-secondary" disabled={!!busy} onClick={() => void act("pause", "Paused: everyone stays where they are.")}>
              <Pause size={14} aria-hidden="true" /> Pause
            </button>
          )}
          {s.state === "paused" && (
            <button type="button" className="pg-zoe-secondary" disabled={!!busy} onClick={() => void act("resume", "Live again: waits go on from where they were.")}>
              <Play size={14} aria-hidden="true" /> Resume
            </button>
          )}
          <button
            type="button"
            className="pg-zoe-secondary"
            disabled={!!busy}
            onClick={() =>
              window.confirm(`Archive ${s.name}?${numbers.totals.active ? ` ${people(numbers.totals.active)} in it now ${numbers.totals.active === 1 ? "leaves" : "leave"} it.` : ""} It can't be set live again.`) &&
              void run("Archiving…", async () => {
                await api("outbound-series", { action: "archive", id: s.id });
                onBack();
              })
            }
          >
            <Archive size={14} aria-hidden="true" /> Archive
          </button>
          <button type="button" className="pg-zoe-secondary" disabled={!dirty || !!busy} onClick={() => void run("Saving…", () => save())}>
            <Save size={14} aria-hidden="true" /> Save draft
          </button>
          <button type="button" className="pg-primary" disabled={!!busy || problems.length > 0 || (!dirty && !s.changed && running)} aria-describedby={problems.length ? "pg-series-problems" : undefined} onClick={() => void publish()}>
            <Rocket size={14} aria-hidden="true" /> {running ? "Publish changes" : "Set live"}
          </button>
        </span>
      </header>
      {error && (
        <p role="alert" className="pg-attr-error pg-wf-error">
          {error}
        </p>
      )}
      {conflict && (
        <div role="alert" className="pg-outbound-conflict pg-series-conflict">
          <p>{conflict}</p>
          <button type="button" className="pg-zoe-secondary" onClick={() => void run("Loading…", async () => apply(await api<SeriesDetail>(`outbound-series?id=${encodeURIComponent(s.id)}`)))}>
            Use that version
          </button>
          <button type="button" className="pg-zoe-secondary" onClick={() => void run("Saving…", async () => save((await api<SeriesDetail>(`outbound-series?id=${encodeURIComponent(s.id)}`)).series.revision))}>
            Keep mine instead
          </button>
        </div>
      )}
      <div className="pg-wf-body">
        <div className="pg-wf-canvas">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onConnectEnd={onConnectEnd}
            onNodeDragStop={(_, __, moved) => {
              change((d) => ({ ...d, layout: { ...d.layout, ...Object.fromEntries(moved.map((n) => [n.id, { x: Math.round(n.position.x), y: Math.round(n.position.y) }])) } }));
              setMoving({});
            }}
            onNodesDelete={(gone) => removeBlocks(gone.map((n) => n.id))}
            onEdgesDelete={(gone) => setDef((d) => gone.filter((e) => e.source === "entry" || d.blocks.some((b) => b.id === e.source)).reduce((x, e) => (toOf(x, e.source, e.sourceHandle ?? "next") === e.target ? lead(x, e.source, e.sourceHandle ?? "next", "") : x), d))}
            onPaneClick={() => {
              setAdding(null);
              setSelected("entry");
            }}
            deleteKeyCode={["Backspace", "Delete"]}
            fitView
            fitViewOptions={{ padding: 0.2, maxZoom: 1 }}
            minZoom={0.2}
            maxZoom={2}
            proOptions={{ hideAttribution: true }}
            aria-label="Series canvas"
          >
            <Background gap={20} size={1} className="pg-wf-dots" />
          </ReactFlow>
          {problems.length > 0 && (
            <div className="pg-wf-blockers" id="pg-series-problems">
              <strong>
                <AlertTriangle size={14} aria-hidden="true" /> {problems.length === 1 ? "1 thing stops" : `${problems.length} things stop`} it going live
              </strong>
              <ul>
                {problems.map((p, i) => (
                  <li key={i}>
                    <button type="button" className="pg-wf-link" onClick={() => focus(p.block ?? "entry")}>
                      {p.text}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="pg-wf-zoombar" role="toolbar" aria-label="Canvas">
            <button type="button" className="pg-wf-icon" aria-label="Zoom out" onClick={() => void flow.zoomOut({ duration: 150 })}>
              <Minus size={14} aria-hidden="true" />
            </button>
            <span className="pg-wf-zoom" aria-label="Zoom">
              {Math.round(viewport.zoom * 100)}%
            </span>
            <button type="button" className="pg-wf-icon" aria-label="Zoom in" onClick={() => void flow.zoomIn({ duration: 150 })}>
              <Plus size={14} aria-hidden="true" />
            </button>
            <button type="button" className="pg-wf-icon" aria-label="Fit to screen" title="Fit to screen" onClick={() => void flow.fitView({ duration: 300, padding: 0.2, maxZoom: 1 })}>
              <Maximize size={14} aria-hidden="true" />
            </button>
            <button type="button" className="pg-wf-tool" onClick={tidy}>
              <Wand2 size={14} aria-hidden="true" /> Tidy up
            </button>
            <button type="button" className="pg-wf-tool" aria-expanded={!!adding} onClick={() => setAdding(adding ? null : {})}>
              <Plus size={14} aria-hidden="true" /> Add a block
            </button>
            {adding && (
              <div className="pg-wf-pathlist pg-series-add" role="group" aria-label="Add a block">
                <span className="pg-settings-label">Messages</span>
                {typesOn(choices).map((t) => (
                  <AddButton key={t} kind={t} label={TYPES[t]} onAdd={add} />
                ))}
                <span className="pg-settings-label">Path</span>
                {RULE_BLOCKS.map((r) => (
                  <AddButton key={r.kind} kind={r.kind} label={r.label} onAdd={add} />
                ))}
              </div>
            )}
          </div>
        </div>
        <aside className="pg-wf-panel pg-series-panel" aria-label={panel === "people" ? "People" : panel === "results" ? "Results" : panel === "versions" ? "Versions" : (current?.name ?? "Who enters")}>
          {panel === "people" ? (
            <PeoplePanel key={atBlock} id={s.id} block={def.blocks.find((b) => b.id === atBlock) ?? null} onAnyBlock={() => setAtBlock("")} dir={dir} onPath={setLit} />
          ) : panel === "results" ? (
            <ResultsPanel numbers={numbers} blocks={def.blocks} />
          ) : panel === "versions" ? (
            <Section title="Versions" hint="People finish the version they started. New people get the latest.">
              <ul className="pg-wf-versions">
                {detail.versions.map((v) => (
                  <li key={v.version}>
                    <div>
                      <strong>Version {v.version}</strong>
                      <span className="pg-muted">
                        {when(v.publishedAt)} by {v.publishedBy}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </Section>
          ) : current ? (
            <BlockPanel
              key={current.id}
              block={current}
              def={def}
              choices={choices}
              dir={dir}
              turn={history.turn}
              running={running}
              here={numbers.blocks[current.id]?.here ?? 0}
              onChange={(fn, group) => setBlock(current.id, fn, group)}
              onWay={(way, to) => setDef((d) => lead(d, current.id, way, to))}
              onAdd={(way) => setAdding({ from: { node: current.id, way } })}
              onRemove={() => removeBlocks([current.id])}
              onPeople={() => {
                setAtBlock(current.id);
                setPanel("people");
              }}
              onTest={() => run("Sending…", async () => `Test sent to ${(await api<{ sentTo: string }>("outbound-series", { action: "test", id: s.id, block: current })).sentTo}.`)}
            />
          ) : (
            <EntryPanel def={def} choices={choices} dir={dir} estimate={estimate} onChange={setDef} onAdd={() => setAdding({ from: { node: "entry", way: "start" } })} />
          )}
        </aside>
      </div>
    </section>
  );
}
function AddButton({ kind, label, onAdd }: { kind: AddKind; label: string; onAdd: (k: AddKind) => void }) {
  return (
    <button type="button" onClick={() => onAdd(kind)}>
      <BlockIcon kind={kind} /> {label}
    </button>
  );
}

/* ------------------------------------------------------------------------------------------ */
/* Panels                                                                                      */

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="pg-wf-section" aria-label={title}>
      <h3>{title}</h3>
      {hint && <p className="pg-muted pg-wf-hint">{hint}</p>}
      {children}
    </section>
  );
}
/** Where a way leads, chosen without a drag. */
function WaySelect({ label, value, self, blocks, none, onChange, onAdd }: { label: string; value: string; self: string; blocks: SeriesBlock[]; none: string; onChange: (to: string) => void; onAdd: () => void }) {
  return (
    <div className="pg-series-way">
      <label className="pg-settings-field">
        <span className="pg-settings-label">{label}</span>
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{none}</option>
          {blocks
            .filter((b) => b.id !== self)
            .map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
        </select>
      </label>
      <button type="button" className="pg-wf-icon" aria-label={`Add a block at “${label}”`} title="Add a block here" onClick={onAdd}>
        <Plus size={16} aria-hidden="true" />
      </button>
    </div>
  );
}
function EventSelect({ label, value, events, onChange }: { label: string; value: string; events: string[]; onChange: (e: string) => void }) {
  return (
    <label className="pg-settings-field">
      <span className="pg-settings-label">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose…</option>
        {/* One that's no longer tracked still shows, so it can be seen and changed. */}
        {(value && !events.includes(value) ? [value, ...events] : events).map((x) => (
          <option key={x} value={x}>
            {x}
          </option>
        ))}
      </select>
    </label>
  );
}

function EntryPanel({ def, choices, dir, estimate, onChange, onAdd }: { def: SeriesDefinition; choices: Choices; dir: Directory; estimate: string; onChange: (fn: (d: SeriesDefinition) => SeriesDefinition, group?: string | null) => void; onAdd: () => void }) {
  const entry = (x: Partial<SeriesDefinition["entry"]>, group: string | null = null) => onChange((d) => ({ ...d, entry: { ...d.entry, ...x } }), group);
  return (
    <>
      <Section title="Who enters">
        <label className="pg-settings-field">
          <span className="pg-settings-label">People enter</span>
          <select value={def.entry.on} onChange={(e) => entry(e.target.value === "event" ? { on: "event", event: choices.events[0] ?? null } : { on: e.target.value === "workflow" ? "workflow" : "audience", event: null })}>
            <option value="audience">As soon as they match</option>
            <option value="event">When an event happens, if they match</option>
            {(choices.workflows || def.entry.on === "workflow") && <option value="workflow">Only when a workflow starts it, if they match</option>}
          </select>
        </label>
        {def.entry.on === "workflow" && <p className="pg-muted pg-wf-hint">Add the step “Start a series” to a workflow, and choose this one.</p>}
        {def.entry.on === "event" && <EventSelect label="Event" value={def.entry.event ?? ""} events={choices.events} onChange={(event) => entry({ event: event || null })} />}
        <label className="pg-settings-field">
          <span className="pg-settings-label">Segment</span>
          <select value={def.entry.segmentId ?? ""} onChange={(e) => entry({ segmentId: e.target.value || null })}>
            <option value="">Everyone</option>
            {choices.segments.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <RulesEditor def={def.entry.rules} dir={dir} target="contacts" lead="and who match" onChange={(rules) => entry({ rules }, "rules")} />
        {estimate && (
          <p className="pg-wf-estimate" aria-label="How many match">
            {estimate}
          </p>
        )}
        <WaySelect label="They start at" value={def.start} self="" blocks={def.blocks} none="Choose the first block…" onChange={(start) => onChange((d) => ({ ...d, start }))} onAdd={onAdd} />
      </Section>
      <Section title="When they leave" hint="People also leave as soon as they reach the goal.">
        <label className="pg-settings-toggle">
          <input type="checkbox" checked={def.leaveWhenNoMatch} onChange={(e) => onChange((d) => ({ ...d, leaveWhenNoMatch: e.target.checked }))} /> Leave as soon as they stop matching
        </label>
        <label className="pg-settings-toggle">
          <input type="checkbox" checked={def.repeatDays !== null} onChange={(e) => onChange((d) => ({ ...d, repeatDays: e.target.checked ? 30 : null }))} /> Let people go through again
        </label>
        {def.repeatDays !== null && (
          <label className="pg-settings-field">
            <span className="pg-settings-label">Days after they last left</span>
            <input type="number" min={1} max={365} value={def.repeatDays || ""} onChange={(e) => onChange((d) => ({ ...d, repeatDays: Math.round(Number(e.target.value)) }), "repeat")} />
          </label>
        )}
      </Section>
      <Section title="Goal and control group" hint="The control group gets nothing from this series, so you can see what it changes.">
        <label className="pg-settings-field">
          <span className="pg-settings-label">Goal event</span>
          <select value={def.goal?.event ?? ""} onChange={(e) => onChange((d) => ({ ...d, goal: e.target.value ? { event: e.target.value, days: d.goal?.days ?? 14 } : null, holdoutPercent: e.target.value ? d.holdoutPercent : 0 }))}>
            <option value="">No goal</option>
            {(def.goal && !choices.events.includes(def.goal.event) ? [def.goal.event, ...choices.events] : choices.events).map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </label>
        {def.goal && (
          <div className="pg-settings-row">
            <label className="pg-settings-field">
              <span className="pg-settings-label">Within (days)</span>
              <input type="number" min={1} max={90} value={def.goal.days || ""} onChange={(e) => onChange((d) => ({ ...d, goal: { ...d.goal!, days: Math.round(Number(e.target.value)) } }), "goal")} />
            </label>
            <label className="pg-settings-field">
              <span className="pg-settings-label">Control group (%)</span>
              <input type="number" min={0} max={50} value={def.holdoutPercent} onChange={(e) => onChange((d) => ({ ...d, holdoutPercent: Math.round(Number(e.target.value)) }), "holdout")} />
            </label>
          </div>
        )}
      </Section>
    </>
  );
}

type Edit = (fn: (b: SeriesBlock) => SeriesBlock, group?: string | null) => void;
function BlockPanel({ block: b, def, choices, dir, turn, running, here, onChange, onWay, onAdd, onRemove, onPeople, onTest }: { block: SeriesBlock; def: SeriesDefinition; choices: Choices; dir: Directory; turn: number; running: boolean; here: number; onChange: Edit; onWay: (way: string, to: string) => void; onAdd: (way: string) => void; onRemove: () => void; onPeople: () => void; onTest: () => Promise<void> }) {
  const before = useMemo(() => {
    const ids = blocksBefore(def).get(b.id);
    return def.blocks.filter((x): x is MessageBlock => x.kind === "message" && x.id !== b.id && !!ids?.has(x.id));
  }, [def, b.id]);
  const ways = waysOn(b);
  return (
    <>
      <Section title={b.kind === "message" ? TYPES[b.type] : (RULE_BLOCKS.find((r) => r.kind === b.kind)?.label ?? "Block")}>
        <label className="pg-settings-field">
          <span className="pg-settings-label">Name</span>
          <input maxLength={60} value={b.name} onChange={(e) => onChange((x) => ({ ...x, name: e.target.value }), "name")} />
        </label>
        {running && here > 0 && (
          <button type="button" className="pg-wf-link" onClick={onPeople}>
            {people(here)} here now
          </button>
        )}
      </Section>
      {b.kind === "message" && <MessageFields key={turn} block={b} choices={choices} onChange={onChange} onTest={onTest} />}
      {(b.kind === "wait" || b.kind === "until") && (
        <Section title={b.kind === "wait" ? "How long" : "Until"} hint={b.kind === "until" ? "An event counts from when they get here." : undefined}>
          {b.kind === "until" && <CheckFields check={b.check} before={before} choices={choices} dir={dir} name="Until" onChange={(check) => onChange((x) => ({ ...x, check }) as SeriesBlock, "check")} />}
          {b.kind === "until" && <span className="pg-settings-label">For at most</span>}
          <Duration label={b.kind === "wait" ? "Wait" : "For at most"} value={b.minutes * 60} onChange={(seconds) => onChange((x) => ({ ...x, minutes: Math.round(seconds / 60) }) as SeriesBlock, "minutes")} />
        </Section>
      )}
      {b.kind === "condition" && (
        <Section title="Ways" hint="People go the first way that's true of them. An event counts from when they entered the series.">
          {b.ways.map((w, i) => (
            <fieldset key={w.id} className="pg-wf-branch pg-series-branch" aria-label={`Way ${i + 1}`}>
              <div className="pg-wf-step-head">
                <input aria-label={`Way ${i + 1}: name`} maxLength={60} value={w.name} onChange={(e) => onChange((x) => (x.kind === "condition" ? { ...x, ways: x.ways.map((y) => (y.id === w.id ? { ...y, name: e.target.value } : y)) } : x), `name:${w.id}`)} />
                {b.ways.length > 1 && (
                  <button type="button" className="pg-wf-icon" aria-label={`Remove way ${i + 1}`} onClick={() => onChange((x) => (x.kind === "condition" ? { ...x, ways: x.ways.filter((y) => y.id !== w.id) } : x))}>
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                )}
              </div>
              <CheckFields check={w.check} before={before} choices={choices} dir={dir} name={`Way ${i + 1}`} onChange={(check) => onChange((x) => (x.kind === "condition" ? { ...x, ways: x.ways.map((y) => (y.id === w.id ? { ...y, check } : y)) } : x), `check:${w.id}`)} />
            </fieldset>
          ))}
          {b.ways.length < MAX_WAYS && (
            <button type="button" className="pg-zoe-secondary pg-wf-add-step" onClick={() => onChange((x) => (x.kind === "condition" ? { ...x, ways: [...x.ways, { id: newId(), name: `Way ${x.ways.length + 1}`, check: { by: "rules", rules: { match: "all", rules: [] } }, to: "" }] } : x))}>
              <Plus size={14} aria-hidden="true" /> Add a way
            </button>
          )}
        </Section>
      )}
      {b.kind === "split" && (
        <Section title="Ways" hint="The percentages add up to 100. Changing them moves only people who haven't got here yet.">
          {b.ways.map((w, i) => (
            <div key={w.id} className="pg-wf-step-head" role="group" aria-label={`Way ${i + 1}`}>
              <input aria-label={`Way ${i + 1}: name`} maxLength={60} value={w.name} onChange={(e) => onChange((x) => (x.kind === "split" ? { ...x, ways: x.ways.map((y) => (y.id === w.id ? { ...y, name: e.target.value } : y)) } : x), `name:${w.id}`)} />
              <input type="number" min={1} max={99} className="pg-series-percent" aria-label={`Way ${i + 1}: percent`} value={w.percent || ""} onChange={(e) => onChange((x) => (x.kind === "split" ? { ...x, ways: x.ways.map((y) => (y.id === w.id ? { ...y, percent: Math.round(Number(e.target.value)) } : y)) } : x), `percent:${w.id}`)} />
              <span aria-hidden="true">%</span>
              {b.ways.length > 2 && (
                <button type="button" className="pg-wf-icon" aria-label={`Remove way ${i + 1}`} onClick={() => onChange((x) => (x.kind === "split" ? { ...x, ways: evenly(x.ways.filter((y) => y.id !== w.id)) } : x))}>
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              )}
            </div>
          ))}
          {b.ways.length < MAX_WAYS && (
            <button type="button" className="pg-zoe-secondary pg-wf-add-step" onClick={() => onChange((x) => (x.kind === "split" ? { ...x, ways: evenly([...x.ways, { id: newId(), name: "ABCDE"[x.ways.length], percent: 0, to: "" }]) } : x))}>
              <Plus size={14} aria-hidden="true" /> Add a way
            </button>
          )}
        </Section>
      )}
      {ways.length > 0 && (
        <Section title="Where it leads">
          {ways.map((w) => (
            <WaySelect key={w.id} label={w.label} value={w.to} self={b.id} blocks={def.blocks} none={w.fallback !== undefined ? "The same way as when it's seen" : "Not connected"} onChange={(to) => onWay(w.id, to)} onAdd={() => onAdd(w.id)} />
          ))}
        </Section>
      )}
      <button type="button" className="pg-zoe-secondary pg-wf-danger" onClick={onRemove}>
        <Trash2 size={14} aria-hidden="true" /> Remove this block
      </button>
    </>
  );
}
/** Shared out as evenly as whole percentages go. */
function evenly<T extends { percent: number }>(ways: T[]): T[] {
  const each = Math.floor(100 / ways.length);
  return ways.map((w, i) => ({ ...w, percent: each + (i < 100 - each * ways.length ? 1 : 0) }));
}

function CheckFields({ check: c, before, choices, dir, name, onChange }: { check: SeriesCheck; before: MessageBlock[]; choices: Choices; dir: Directory; name: string; onChange: (c: SeriesCheck) => void }) {
  const m = c.by === "message" ? before.find((b) => b.id === c.block) : undefined;
  const firstDid = (b: MessageBlock | undefined) => (b ? (Object.keys(MESSAGE_DID[b.type])[0] as MessageDid) : "seen");
  return (
    <>
      <select
        aria-label={`${name}: what to check`}
        value={c.by}
        onChange={(e) => onChange(e.target.value === "rules" ? { by: "rules", rules: { match: "all", rules: [] } } : e.target.value === "event" ? { by: "event", event: choices.events[0] ?? "" } : { by: "message", block: before[0]?.id ?? "", did: firstDid(before[0]) })}
      >
        <option value="rules">What&apos;s known about them</option>
        <option value="event">An event happened</option>
        <option value="message">What they did with an earlier message</option>
      </select>
      {c.by === "rules" && <RulesEditor def={c.rules} dir={dir} target="contacts" lead="They match" onChange={(rules) => onChange({ by: "rules", rules })} />}
      {c.by === "event" && <EventSelect label="Event" value={c.event} events={choices.events} onChange={(event) => onChange({ by: "event", event })} />}
      {c.by === "message" &&
        (before.length ? (
          <div className="pg-settings-row">
            <label className="pg-settings-field">
              <span className="pg-settings-label">Message</span>
              <select value={c.block} onChange={(e) => onChange({ by: "message", block: e.target.value, did: firstDid(before.find((b) => b.id === e.target.value)) })}>
                {!m && <option value={c.block}>Choose…</option>}
                {before.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="pg-settings-field">
              <span className="pg-settings-label">What happened</span>
              <select value={c.did} onChange={(e) => onChange({ ...c, did: e.target.value as MessageDid })}>
                {Object.entries(m ? MESSAGE_DID[m.type] : {}).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        ) : (
          <p className="pg-muted pg-wf-hint">No message comes before this block yet.</p>
        ))}
    </>
  );
}

function MessageFields({ block: b, choices, onChange, onTest }: { block: MessageBlock; choices: Choices; onChange: Edit; onTest: () => Promise<void> }) {
  const set = (x: Partial<MessageBlock>, group: string | null = null) => onChange((now) => (now.kind === "message" ? { ...now, ...x } : now), group);
  const by = sentBy(b);
  return (
    <>
      <Section title="Content">
        <ContentEditor
          def={messageDefinition(b)}
          choices={choices}
          messageId={b.messageId}
          inSeries
          set={(x) => set({ ...(x.content ? { content: x.content } : {}), ...(x.subscriptionTypeId !== undefined ? { subscriptionTypeId: x.subscriptionTypeId } : {}), ...(x.audience ? { sendTime: x.audience.sendTime } : {}) }, "content")}
        />
        {by === "email" && (
          <button type="button" className="pg-zoe-secondary pg-wf-add-step" onClick={() => void onTest()}>
            <Mail size={14} aria-hidden="true" /> Send a test
          </button>
        )}
      </Section>
      <Section title="Delivery" hint={by ? "They go on once it's sent. If a limit in Settings › Outbound holds it, it waits." : "They go on once they've seen it. If a limit in Settings › Outbound holds it, it waits."}>
        <label className="pg-settings-field">
          <span className="pg-settings-label">Subscription type</span>
          <select value={b.subscriptionTypeId} onChange={(e) => set({ subscriptionTypeId: e.target.value })}>
            <option value="">Choose…</option>
            {subscriptionsFor(b, choices).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <p className="pg-muted pg-wf-hint">Someone unsubscribed from it skips this message and carries on.</p>
        <label className="pg-settings-toggle">
          <input type="checkbox" checked={b.quietHours} onChange={(e) => set({ quietHours: e.target.checked })} /> Wait for quiet hours to end
        </label>
        {!by && (
          <>
            <label className="pg-settings-field">
              <span className="pg-settings-label">If they haven&apos;t seen it, go on after (days)</span>
              <input type="number" min={1} max={90} value={b.giveUpDays || ""} onChange={(e) => set({ giveUpDays: Math.round(Number(e.target.value)) }, "giveUp")} />
            </label>
            <SendTimeRules rules={b.sendTime} onChange={(sendTime) => set({ sendTime }, "sendTime")} />
          </>
        )}
      </Section>
    </>
  );
}

/** Who's in it, and one person's way through with why. */
const STATUSES = { active: "In it now", finished: "Finished", left: "Left early", control: "Control group" } as const;
type PeoplePage = { people: SeriesPerson[]; more: string | null };
function PeoplePanel({ id, block, onAnyBlock, dir, onPath }: { id: string; block: SeriesBlock | null; onAnyBlock: () => void; dir: Directory; onPath: (ids: ReadonlySet<string>) => void }) {
  const [status, setStatus] = useState("");
  const [member, setMember] = useState<string | null>(null);
  const page = (before: string | null) => api<PeoplePage>(`outbound-series-people?${new URLSearchParams({ id, ...(status ? { status } : {}), ...(block ? { block: block.id } : {}), ...(before ? { before } : {}) })}`);
  const { data, setData, error, retry } = useLoad(async () => ({ status, ...(await page(null)) }), [id, status, block?.id]);
  const [failed, setFailed] = useState("");
  // Another choice's people aren't shown under this one.
  const rows = data?.status === status ? data : null;
  const showMore = async () => {
    if (!rows?.more) return;
    setFailed("");
    try {
      const next = await page(rows.more);
      setData((now) => (now?.status === status && now.more === rows.more ? { ...now, people: [...now.people, ...next.people], more: next.more } : now));
    } catch (e) {
      setFailed(message(e, "They couldn't be loaded."));
    }
  };
  if (member) return <PersonPath key={member} id={id} member={member} dir={dir} onPath={onPath} onBack={() => setMember(null)} />;
  if (error !== null) return <LoadFailed what="the people in this series" error={error} compact onRetry={retry} />;
  return (
    <Section title={block ? `At ${block.name}` : "People"} hint="Press a block to see who's there, or a person to see their way through.">
      <div className="pg-wf-inline">
        {block ? (
          <button type="button" className="pg-wf-link" onClick={onAnyBlock}>
            Show everyone
          </button>
        ) : (
          <select aria-label="Which people" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Everyone</option>
            {Object.entries(STATUSES).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        )}
      </div>
      {rows?.people.length === 0 && <p className="pg-muted">{block ? "Nobody is here now." : status ? "Nobody." : "Nobody has entered yet."}</p>}
      {!!rows?.people.length && (
        <ul className="pg-wf-versions" aria-label="People in this series">
          {rows.people.map((p) => (
            <li key={p.id}>
              <div>
                <button type="button" className="pg-wf-link" onClick={() => setMember(p.id)}>
                  {p.name || p.email || "Unnamed"}
                </button>
                <span className="pg-muted">
                  {p.block ? `At ${p.block.name}${p.waiting ? `: ${p.waiting}` : ""}` : `${STATUSES[p.status as keyof typeof STATUSES]}${p.reason && p.status === "left" ? `: ${p.reason}` : ""}`}
                </span>
              </div>
              <span className="pg-muted">{when(p.enteredAt)}</span>
            </li>
          ))}
        </ul>
      )}
      {failed && (
        <p role="alert" className="pg-attr-error">
          {failed}
        </p>
      )}
      {rows?.more && (
        <button type="button" className="pg-zoe-secondary pg-wf-add-step" onClick={() => void showMore()}>
          Show more
        </button>
      )}
    </Section>
  );
}
/** One person's way through, lit on the canvas while it's open. */
function PersonPath({ id, member, dir, onPath, onBack }: { id: string; member: string; dir: Directory; onPath: (ids: ReadonlySet<string>) => void; onBack: () => void }) {
  const { data, error, retry } = useLoad(() => api<{ people: SeriesPerson[]; steps: SeriesStep[]; blocks: { id: string; name: string }[] }>(`outbound-series-people?${new URLSearchParams({ id, member })}`), [id, member]);
  useEffect(() => {
    if (data) onPath(new Set([...data.steps.map((x) => x.block), ...(data.people[0].block ? [data.people[0].block.id] : [])]));
    return () => onPath(new Set());
  }, [data, onPath]);
  if (error !== null) return <LoadFailed what="this person's way through" error={error} compact onRetry={retry} />;
  if (!data) return null;
  const p = data.people[0];
  return (
    <Section title={p.name || p.email || "Unnamed"} hint={`Version ${p.version}. Entered ${when(p.enteredAt)}.`}>
      <button type="button" className="pg-wf-link" onClick={onBack}>
        Back to the list
      </button>
      <ol className="pg-wf-trace" aria-label="Their way through">
        {data.steps.map((x, i) => (
          <li key={i}>
            <div className="pg-wf-trace-line">
              <span>
                <strong>{x.name}</strong> → {x.label}
              </span>
            </div>
            <span>{whyWords(x, data.blocks, dir)}</span>
            <span className="pg-muted">{when(x.leftAt)}</span>
          </li>
        ))}
        <li data-kind={p.status === "active" ? "wait" : "end"}>
          {p.block ? (
            <>
              <strong>Now at {p.block.name}</strong>
              {p.waiting && <span>{p.waiting}</span>}
              <span className="pg-muted">
                since {when(p.since)}
                {p.until ? `, until ${when(p.until)} at the latest` : ""}
              </span>
            </>
          ) : (
            <>
              <strong>{STATUSES[p.status as keyof typeof STATUSES]}</strong>
              {p.reason && <span>{p.reason}</span>}
              {p.endedAt && <span className="pg-muted">{when(p.endedAt)}</span>}
            </>
          )}
        </li>
      </ol>
    </Section>
  );
}

function ResultsPanel({ numbers: n, blocks }: { numbers: SeriesNumbers; blocks: SeriesBlock[] }) {
  const t = n.totals;
  const elsewhere = t.active - blocks.reduce((sum, b) => sum + (n.blocks[b.id]?.here ?? 0), 0);
  const messages = blocks.filter((b): b is MessageBlock => b.kind === "message");
  return (
    <>
      <Section title="People" hint={elsewhere > 0 ? `${people(elsewhere)} ${elsewhere === 1 ? "is" : "are"} at a block that's no longer in this version, and ${elsewhere === 1 ? "finishes" : "finish"} the one they started.` : undefined}>
        <dl className="pg-series-totals">
          {(
            [
              ["In it now", t.active],
              ["Finished", t.finished],
              ["Reached the goal", t.goal],
              ["Left for another reason", t.left - t.goal],
              ["Control group", t.control],
            ] as const
          ).map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value.toLocaleString("en")}</dd>
            </div>
          ))}
        </dl>
      </Section>
      <Section title="Goal">
        {n.goal ? (
          <>
            <p className="pg-wf-hint">
              “{n.goal.event}” within {duration(n.goal.days * 1440)} of entering, each person counted once.
            </p>
            <table className="pg-email-records" aria-label="Goal">
              <thead>
                <tr>
                  <th scope="col">Group</th>
                  <th scope="col">People</th>
                  <th scope="col">Reached it</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">In the series</th>
                  <td>{n.goal.sent.n}</td>
                  <td>
                    {n.goal.sent.converted} ({pct(n.goal.sent.converted, n.goal.sent.n)})
                  </td>
                </tr>
                <tr>
                  <th scope="row">Control group</th>
                  <td>{n.goal.control.n}</td>
                  <td>
                    {n.goal.control.converted} ({pct(n.goal.control.converted, n.goal.control.n)})
                  </td>
                </tr>
              </tbody>
            </table>
            <p className="pg-wf-estimate">{n.goal.verdict}</p>
          </>
        ) : (
          <p className="pg-muted">No goal is set, so there&apos;s nothing to compare.</p>
        )}
      </Section>
      <Section title="Messages">
        <table className="pg-email-records" aria-label="Messages in this series">
          <thead>
            <tr>
              <th scope="col">Message</th>
              <th scope="col">Sent</th>
              <th scope="col">Seen</th>
              <th scope="col">Clicked</th>
              <th scope="col">Replied</th>
              <th scope="col">Waiting</th>
            </tr>
          </thead>
          <tbody>
            {messages.map((b) => {
              const m = n.messages[b.messageId] ?? { sent: 0, seen: 0, clicked: 0, replied: 0, waiting: 0, notSent: 0 };
              const did = MESSAGE_DID[b.type];
              return (
                <tr key={b.id}>
                  <th scope="row">{b.name}</th>
                  <td>{m.sent}</td>
                  <td>{did.seen ? m.seen : "—"}</td>
                  <td>{did.clicked ? m.clicked : "—"}</td>
                  <td>{did.replied ? m.replied : "—"}</td>
                  <td>{m.waiting}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Section>
    </>
  );
}

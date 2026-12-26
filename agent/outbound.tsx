import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { PersonTags, type PersonTag } from "./sidebar-tags";
import { ArrowLeft, ClipboardList, Download, Mail, Info, ListChecks, Megaphone, MessageCircle, MessageSquare, Newspaper, Pause, Play, Plus, Route, Rss, Send, Smartphone, Trash2, Upload, Waypoints } from "lucide-react";
import { api, InboxError } from "./api";
import { EmptyState, LoadFailed, NoMatches } from "./empty";
import { ShowMenuButton, SideMenu, useSideMenu } from "./shell";
import { message } from "./settings-ui";
import { RulesEditor, type Directory } from "./people";
import { EMAIL_TEMPLATES, isOpened, MAX_SAMPLE, sampleSize, sentBy, smsBody, STOP_LINE, surveyEmailContent, variableLabel, type OutboundDefinition, type OutboundType, type SendTimeRule, type TemplateParam } from "../lib/outbound";
import { MAX_SEGMENTS, segmentsOf } from "../lib/sms";
import { EMAIL_VARIABLES, normalizeDoc } from "../lib/rich-doc";
import { csvCell } from "../lib/csv";
import type { ComposerHandle } from "./composer";
import { SurveyContent, SurveyResultsView } from "./outbound-survey";
import { ChecklistContent, ChecklistProgress } from "./outbound-checklist";
import type { ChecklistStats } from "../server/outbound-checklists";
import { AnchorView, anchorBroken, TooltipContent } from "./outbound-tooltip";
import { tourBroken, TourContent, TourProgress, tourStateName } from "./outbound-tour";
import type { TourStats } from "../server/outbound-tours";
import { BuildOnSite } from "./outbound-builder";
import { blankQuestion } from "../lib/survey";
import type { SurveyResults } from "../server/outbound-surveys";
import type { AnchorHealth } from "../server/outbound-tooltips";

/** O9a: series, whose canvas (React Flow) is loaded when it's opened. */
const SeriesArea = lazy(() => import("./outbound-series").then((m) => ({ default: m.SeriesArea })));
const Composer = lazy(() => import("./composer").then((m) => ({ default: m.Composer })));

/**
 * Outbound (phase 13, step O3; docs/OUTBOUND_STEP3.md), behind `outbound_v1`, for managers, at
 * `#outbound` (a view) and `#outbound/m/<id>` (one message): after Intercom's Outbound. The list
 * shows each message's state, type and numbers; the editor holds its content, audience (with the
 * live size), delivery, subscription, goal and holdout, and publishes it now or at a time. A
 * message's page also shows its versions, its numbers against the control group, and who it
 * reached. Everything is checked by the engine (`server/outbound.ts`); the editor only shows why.
 */
type Stats = {
  sent: number;
  seen: number;
  replied: number;
  clicked: number;
  dismissed: number;
  heldOut: number;
  suppressed: number;
  pending: number;
  /** O4a: emails only. */
  delivered?: number;
  bounced?: number;
  unsubscribed?: number;
  goal: null | { event: string; days: number; sent: { n: number; converted: number }; control: { n: number; converted: number }; verdict: string };
  /** O5: the latest A/B test, read out. */
  test?: AbStats | null;
  /** O6a: a news item's readers and reactions by emoji. */
  news?: { read: number; reactions: Record<string, number> };
  /** O6b: a survey's results. */
  survey?: SurveyResults;
  /** O7a: whether a tooltip's element is on people's pages. */
  anchor?: AnchorHealth;
  /** O7b: how far people get in a checklist. */
  checklist?: ChecklistStats;
  /** O8a: how far people get in a tour. */
  tour?: TourStats;
};
/** O5: one version's numbers: everyone in it, then the first `sampleSize` whose goal window has closed. */
type AbGroup = { n: number; converted: number; measured: number; measuredConverted: number; versusControl: string | null };
type AbStats = { running: boolean; sampleSize: number; goalDays: number | null; ready: boolean; winner: "a" | "b" | null; verdict: string; a: AbGroup; b: AbGroup };
type Row = { id: string; title: string; type: OutboundType; state: string; liveVersion: number | null; updatedAt: string; stats: Stats };
export type Choices = {
  teammates: { id: string; name: string }[];
  subscriptions: { id: string; name: string }[];
  segments: { id: string; name: string }[];
  events: string[];
  attributes: string[];
  /** P2a: for tag and company rules. */
  tags?: { id: string; name: string }[];
  companyAttributes?: string[];
  /** O4a: email subscription types, the brands, and whether email campaigns are on. */
  emailSubscriptions?: { id: string; name: string }[];
  brands?: { id: string; name: string }[];
  email?: boolean;
  /** O4b: whether posts can be made. */
  posts?: boolean;
  /** O6a: whether news items can be made. */
  news?: boolean;
  /** O6b: whether surveys can be made. */
  surveys?: boolean;
  /** O6c: whether a survey can be asked by email. */
  surveyEmail?: boolean;
  /** O7a: whether tooltips can be made. */
  tooltips?: boolean;
  /** O9b: whether workflows can start series. */
  workflows?: boolean;
  /** O7b: whether checklists can be made, and the help articles their tasks can open. */
  checklists?: boolean;
  articles?: { id: string; title: string }[];
  /** O8a: whether tours can be made, and the live ones a checklist's task can start. */
  tours?: boolean;
  liveTours?: { id: string; title: string }[];
  /** O8b: the websites tours and tooltips can be built on, while that's on. */
  builder?: { sites: string[] } | null;
  /** O5: whether A/B tests can be added. */
  abTests?: boolean;
  /** O9a: whether series can be made. */
  series?: boolean;
  /** O4c: whether texts and WhatsApp broadcasts can be made, their subscription types, the brands that can text, the approved templates. */
  broadcasts?: {
    sms: boolean;
    whatsapp: boolean;
    smsSubscriptions: { id: string; name: string }[];
    whatsappSubscriptions: { id: string; name: string }[];
    smsBrands: string[];
    templates: Template[];
  };
};
type Template = { id: string; name: string; language: string; category: string; body: string; params: number; brandId: string; phone: string };
/** O4c: a text's estimated cost, with the live size. */
type Estimate = { people: number; withNumber: number; segments: number; totals: { currency: string; amount: number }[]; estimated: boolean; unpriced: number };
/** O4b: the list a message's draft names (an uploaded CSV). */
type ListInfo = { id: string; fileName: string; rows: number; matched: number; people: number; uploadedAt: string };
type ListUpload = { listId: string; rows: number; matched: number; header: string[]; unmatched: string[][] };
type List = { messages: Row[]; choices: Choices };
type Detail = {
  message: { id: string; title: string; type: OutboundType; state: string; liveVersion: number | null };
  /** Phase 01 P4c: its tags, which apply at once (they aren't part of a version). */
  tags: PersonTag[];
  draft: OutboundDefinition;
  /** O8b: goes up each time the draft changes. */
  revision: number;
  /** O4b: the list its draft names. */
  list?: ListInfo | null;
  problems: string[];
  versions: { version: number; effectiveAt: string; publishedBy: string }[];
  stats: Stats;
  entries: { id: string; name: string; email: string | null; version: number; variant: string; status: string; reason: string; enteredAt: string | null; seenAt: string | null; repliedAt: string | null; clickedAt: string | null; dismissedAt: string | null; deliveredAt?: string | null; bouncedAt?: string | null; unsubscribedAt?: string | null; finishedAt?: string | null; tasksDone?: number; asked?: boolean; tourState?: string | null }[];
};
const VIEWS = [
  { id: "all", label: "All messages" },
  { id: "live", label: "Live" },
  { id: "draft", label: "Drafts" },
  { id: "paused", label: "Paused" },
] as const;
const STATE: Record<string, string> = { live: "Live", draft: "Draft", paused: "Paused", archived: "Archived" };
export const TYPES = { chat: "Chat", banner: "Banner", email: "Email", post: "Post", sms: "Text", whatsapp: "WhatsApp", news: "News item", survey: "Survey", tooltip: "Tooltip", checklist: "Checklist", tour: "Product tour" } as const;
const TEMPLATE_NAMES = { plain: "Plain", personal: "Personal", company: "Company" } as const;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
const pct = (n: number, of: number) => (of ? `${Math.round((n / of) * 100)}%` : "—");

/** What audience rules can name. */
export const directoryOf = (choices: Choices): Directory => ({
  segments: [],
  attributes: choices.attributes,
  events: choices.events,
  subscriptions: [
    ...choices.subscriptions.map((s) => ({ ...s, channel: "in_app" })),
    ...(choices.emailSubscriptions ?? []).map((s) => ({ ...s, channel: "email" })),
    ...(choices.broadcasts?.smsSubscriptions ?? []).map((s) => ({ ...s, channel: "sms" })),
    ...(choices.broadcasts?.whatsappSubscriptions ?? []).map((s) => ({ ...s, channel: "whatsapp" })),
  ],
  tags: choices.tags ?? [],
  companyAttributes: choices.companyAttributes ?? [],
});

export function Outbound({ open, onOpen }: { open: string | null; onOpen: (page: string | null) => void }) {
  const menu = useSideMenu("outbound");
  const [list, setList] = useState<List | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(
    () =>
      api<List>("outbound")
        .then((l) => {
          setList(l);
          setError("");
        })
        .catch((e) => setError(message(e, "Outbound couldn't be loaded."))),
    [],
  );
  useEffect(() => {
    void load();
  }, [load, open]);
  const seriesId = list?.choices.series && open?.startsWith("s/") ? open.slice(2) : null;
  const series = !!list?.choices.series && (open === "series" || !!seriesId);
  const view = series ? "" : open && VIEWS.some((v) => v.id === open) ? open : "all";
  const messageId = open?.startsWith("m/") ? open.slice(2) : null;
  // One series fills the area, as a workflow does.
  if (list && seriesId)
    return (
      <section className="pg-workspace pg-wf" aria-label="Outbound">
        <Suspense fallback={<div className="pg-wf-builder" aria-busy="true" />}>
          <SeriesArea id={seriesId} choices={list.choices} menu={null} onOpen={onOpen} />
        </Suspense>
      </section>
    );
  return (
    <section className="pg-workspace pg-wf" aria-label="Outbound">
      <div className="pg-area">
        <SideMenu state={menu} title="Outbound" label="Outbound menu">
          <ul className="pg-menu-entries">
            {VIEWS.map((v) => (
              <li key={v.id} data-hue="green">
                <button aria-current={!messageId && view === v.id ? "page" : undefined} onClick={() => onOpen(v.id === "all" ? null : v.id)}>
                  <span className="pg-menu-entry-icon" aria-hidden="true">
                    <Send size={16} />
                  </span>
                  <span className="pg-menu-entry-name">{v.label}</span>
                  <span className="pg-menu-entry-count">{list ? list.messages.filter((m) => v.id === "all" || m.state === v.id).length : ""}</span>
                </button>
              </li>
            ))}
            {list?.choices.series && (
              <li data-hue="violet">
                <button aria-current={series ? "page" : undefined} onClick={() => onOpen("series")}>
                  <span className="pg-menu-entry-icon" aria-hidden="true">
                    <Waypoints size={16} />
                  </span>
                  <span className="pg-menu-entry-name">Series</span>
                </button>
              </li>
            )}
          </ul>
        </SideMenu>
        <div className="pg-area-main">
          {error && !list && <LoadFailed what="outbound messages" error={error} onRetry={() => void load()} />}
          {error && list && (
            <p role="alert" className="pg-attr-error">
              {error}
            </p>
          )}
          {series && list ? (
            <Suspense fallback={null}>
              <SeriesArea id={null} choices={list.choices} menu={<ShowMenuButton state={menu} />} onOpen={onOpen} />
            </Suspense>
          ) : messageId && list ? (
            <Editor key={messageId} id={messageId} choices={list.choices} menu={<ShowMenuButton state={menu} />} onBack={() => onOpen(null)} onChanged={() => void load()} />
          ) : (
            list && <MessageList list={list} view={view} menu={<ShowMenuButton state={menu} />} onOpen={(id) => onOpen("m/" + id)} />
          )}
        </div>
      </div>
    </section>
  );
}

function MessageList({ list, view, menu, onOpen }: { list: List; view: string; menu: React.ReactNode; onOpen: (id: string) => void }) {
  const [type, setType] = useState("");
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [newType, setNewType] = useState<OutboundType>("chat");
  const [error, setError] = useState("");
  const rows = list.messages.filter((m) => (view === "all" || m.state === view) && (!type || m.type === type));
  return (
    <>
      <header className="pg-top pg-settings-head">
        {menu}
        <div>
          <h2>{VIEWS.find((v) => v.id === view)?.label ?? "Messages"}</h2>
          <p className="pg-muted">Reach people before they contact you: chats and banners in your product{list.choices.email ? " and emails" : ""}, to the people you choose, within the limits in Settings › Outbound.</p>
        </div>
        <div className="pg-settings-save">
          <select aria-label="Content type" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">All content types</option>
            <option value="chat">Chats</option>
            <option value="banner">Banners</option>
            {list.choices.email && <option value="email">Emails</option>}
            {list.choices.posts && <option value="post">Posts</option>}
            {list.choices.news && <option value="news">News items</option>}
            {list.choices.surveys && <option value="survey">Surveys</option>}
            {list.choices.tooltips && <option value="tooltip">Tooltips</option>}
            {list.choices.checklists && <option value="checklist">Checklists</option>}
            {list.choices.tours && <option value="tour">Product tours</option>}
            {list.choices.broadcasts?.sms && <option value="sms">Texts</option>}
            {list.choices.broadcasts?.whatsapp && <option value="whatsapp">WhatsApp</option>}
          </select>
          <button type="button" className="pg-primary" onClick={() => setCreating(true)}>
            <Plus size={14} aria-hidden="true" /> New message
          </button>
        </div>
      </header>
      <div className="pg-settings-body wide">
        {creating && (
          <form
            className="pg-settings-row pg-people-rules"
            aria-label="New message"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const d = await api<Detail>("outbound-message", { action: "create", type: newType, title: title || "Untitled" });
                onOpen(d.message.id);
              } catch (x) {
                setError(message(x, "The message couldn't be made."));
              }
            }}
          >
            <label className="pg-settings-field">
              <span className="pg-settings-label">Title</span>
              <input autoFocus maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label className="pg-settings-field">
              <span className="pg-settings-label">Type</span>
              <select value={newType} onChange={(e) => setNewType(e.target.value as OutboundType)}>
                <option value="chat">Chat</option>
                <option value="banner">Banner</option>
                {list.choices.email && <option value="email">Email</option>}
                {list.choices.posts && <option value="post">Post</option>}
                {list.choices.news && <option value="news">News item</option>}
                {list.choices.surveys && <option value="survey">Survey</option>}
                {list.choices.tooltips && <option value="tooltip">Tooltip</option>}
                {list.choices.checklists && <option value="checklist">Checklist</option>}
                {list.choices.tours && <option value="tour">Product tour</option>}
                {list.choices.broadcasts?.sms && <option value="sms">Text (SMS)</option>}
                {list.choices.broadcasts?.whatsapp && <option value="whatsapp">WhatsApp</option>}
              </select>
            </label>
            <button type="submit" className="pg-primary">
              Create
            </button>
            <button type="button" className="pg-wf-link" onClick={() => setCreating(false)}>
              Cancel
            </button>
            {error && <p className="pg-attr-error">{error}</p>}
          </form>
        )}
        {rows.length ? (
          <table className="pg-email-records pg-people-table" aria-label="Messages">
            <thead>
              <tr>
                <th scope="col">Title</th>
                <th scope="col">Type</th>
                <th scope="col">State</th>
                <th scope="col">Sent</th>
                <th scope="col">Engaged</th>
                <th scope="col">Goal</th>
                <th scope="col">Updated</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.id}>
                  <th scope="row">
                    <button type="button" className="pg-wf-link" onClick={() => onOpen(m.id)}>
                      {m.title}
                    </button>
                  </th>
                  <td>
                    {m.type === "chat" ? <MessageSquare size={13} aria-hidden="true" /> : m.type === "email" ? <Mail size={13} aria-hidden="true" /> : m.type === "post" ? <Newspaper size={13} aria-hidden="true" /> : m.type === "sms" ? <Smartphone size={13} aria-hidden="true" /> : m.type === "whatsapp" ? <MessageCircle size={13} aria-hidden="true" /> : m.type === "news" ? <Rss size={13} aria-hidden="true" /> : m.type === "survey" ? <ClipboardList size={13} aria-hidden="true" /> : m.type === "tooltip" ? <Info size={13} aria-hidden="true" /> : m.type === "checklist" ? <ListChecks size={13} aria-hidden="true" /> : m.type === "tour" ? <Route size={13} aria-hidden="true" /> : <Megaphone size={13} aria-hidden="true" />} {TYPES[m.type]}
                  </td>
                  <td>
                    <span className="pg-email-status" data-status={m.state === "live" ? "verified" : m.state === "paused" ? "failed" : "pending"}>
                      {STATE[m.state]}
                    </span>
                    {m.state === "live" && (anchorBroken(m.stats.anchor) || tourBroken(m.stats.tour)) && <span className="pg-attr-error pg-outbound-broken">Element not found</span>}
                  </td>
                  <td>{m.stats.sent}</td>
                  <td>{m.type === "banner" ? `${pct(m.stats.clicked, m.stats.sent)} clicked` : m.type === "tooltip" ? `${pct(m.stats.seen, m.stats.sent)} opened` : m.type === "checklist" ? `${pct(m.stats.checklist?.finished ?? 0, m.stats.checklist?.people ?? 0)} finished` : m.type === "tour" ? `${pct(m.stats.tour?.finished ?? 0, m.stats.tour?.people ?? 0)} finished` : `${pct(m.stats.replied, m.stats.sent)} ${m.type === "survey" ? "answered" : "replied"}`}</td>
                  <td>{m.stats.goal ? pct(m.stats.goal.sent.converted, m.stats.goal.sent.n) : "—"}</td>
                  <td>{when(m.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : creating ? null : !list.messages.length ? (
          <EmptyState
            icon={Send}
            title="No outbound messages yet"
          >
            Chats and banners in your product reach the people you choose before they contact you.
          </EmptyState>
        ) : (
          <NoMatches
            what="messages"
            title={type ? `No ${TYPES[type as keyof typeof TYPES].toLowerCase()}s here` : `No ${(VIEWS.find((v) => v.id === view)?.label ?? "").toLowerCase()} messages`}
            onClear={type ? () => setType("") : null}
            clearLabel="Show all content types"
          >
            {view === "all" ? "Messages of other types are under All content types." : "Messages move here when they're in this state."}
          </NoMatches>
        )}
      </div>
    </>
  );
}

function Editor({ id, choices, menu, onBack, onChanged }: { id: string; choices: Choices; menu: React.ReactNode; onBack: () => void; onChanged: () => void }) {
  const [d, setD] = useState<Detail | null>(null);
  const [def, setDef] = useState<OutboundDefinition | null>(null);
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // O8b: someone changed the draft since it was opened here (or they did, on the site).
  const [conflict, setConflict] = useState("");
  const [size, setSize] = useState<string>("");
  const [at, setAt] = useState("");
  // O5: the version whose content is being edited (B only while there's a test).
  const [editing, setEditing] = useState<"a" | "b">("a");
  const load = useCallback(
    () =>
      api<Detail>(`outbound-message?id=${encodeURIComponent(id)}`)
        .then((x) => {
          setD(x);
          setDef(x.draft);
          setTitle(x.message.title);
        })
        .catch((e) => setError(message(e, "This message couldn't be loaded."))),
    [id],
  );
  useEffect(() => {
    void load();
  }, [load]);
  // O8b: back from building it on the site, what was made there is here, unless there's something unsaved.
  const unsaved = !!d && !!def && (title !== d.message.title || JSON.stringify(def) !== JSON.stringify(d.draft));
  const built = !!choices.builder && (d?.message.type === "tour" || d?.message.type === "tooltip");
  const typed = useRef(false);
  useEffect(() => {
    typed.current = unsaved;
  }, [unsaved]);
  useEffect(() => {
    if (!built) return;
    const back = () => {
      if (typed.current) return;
      api<Detail>(`outbound-message?id=${encodeURIComponent(id)}`)
        .then((x) => {
          // Nor over what they began to change meanwhile.
          if (typed.current) return;
          setD(x);
          setDef(x.draft);
          setTitle(x.message.title);
        })
        .catch(() => {});
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [built, id]);
  // The live size: the audience as it stands, a moment after the last change.
  const asked = useRef(0);
  // O4c: a text's estimate changes with its words and brand too.
  const audience = def ? JSON.stringify([def.audience, def.type === "sms" ? def.content : null]) : "";
  useEffect(() => {
    if (!def) return;
    const n = ++asked.current;
    const t = setTimeout(() => {
      api<{ count: number; sendTimeRules: number; estimate?: Estimate }>("outbound-message", { action: "audience", definition: def })
        .then(
          (r) =>
            n === asked.current &&
            setSize(`${r.count} ${r.count === 1 ? "person matches" : "people match"} now${r.sendTimeRules ? ", then the page rules when they visit" : ""}.${r.estimate ? ` ${estimateText(r.estimate)}` : ""}`),
        )
        .catch((e) => n === asked.current && setSize(message(e, "The audience can't be counted.")));
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audience]);
  /** Whether it was done. */
  const act = async (body: Record<string, unknown>, done: string) => {
    setError("");
    setNotice("");
    setConflict("");
    try {
      const r = await api<Detail | { archived: true }>("outbound-message", { id, ...body });
      if ("archived" in r) {
        onChanged();
        onBack();
        return true;
      }
      setD(r);
      setDef(r.draft);
      setTitle(r.message.title);
      setNotice(done);
      onChanged();
      return true;
    } catch (e) {
      if (e instanceof InboxError && e.code === "OUTBOUND_CHANGED") setConflict(e.message);
      else setError(message(e, "That didn't work."));
      return false;
    }
  };
  if (!d || !def) return error ? <p className="pg-attr-error">{error}</p> : null;
  const set = (x: Partial<OutboundDefinition>) => setDef({ ...def, ...x });
  // O5: the content editors see the version being edited; B's content is kept in the test.
  const version: "a" | "b" = editing === "b" && def.test ? "b" : "a";
  const shown: OutboundDefinition = version === "b" ? { ...def, content: def.test!.content } : def;
  const setShown = (x: Partial<OutboundDefinition>) => {
    if (version === "a" || !x.content) return set(x);
    const { content, ...rest } = x;
    setDef({ ...def, ...rest, test: { ...def.test!, content } });
  };
  const running = !!d.stats.test?.running;
  const dir = directoryOf(choices);
  const save = (done = "Saved.", over = false) => act({ action: "save", title, definition: def, ...(choices.builder && !over ? { revision: d.revision } : {}) }, done);
  const m = d.message;
  return (
    <>
      <header className="pg-top pg-settings-head">
        {menu}
        <button type="button" className="pg-wf-link" aria-label="Back to messages" onClick={onBack}>
          <ArrowLeft size={16} aria-hidden="true" />
        </button>
        <div>
          <input className="pg-outbound-title" aria-label="Message title" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
          <p className="pg-muted">
            {TYPES[m.type]} · <span aria-label="Message state">{STATE[m.state]}</span>
            {m.liveVersion ? ` · version ${m.liveVersion} live` : ""}
          </p>
        </div>
        <div className="pg-settings-save">
          <button type="button" className="pg-zoe-secondary" onClick={() => void save()}>
            Save draft
          </button>
          {sentBy(def) === "email" && (
            <button
              type="button"
              className="pg-zoe-secondary"
              onClick={async () => {
                setError("");
                setNotice("");
                try {
                  const r = await api<{ sentTo: string }>("outbound-message", { id, action: "test", definition: { ...shown, test: null } });
                  setNotice(def.test ? `Test of version ${version.toUpperCase()} sent to ${r.sentTo}.` : `Test sent to ${r.sentTo}.`);
                } catch (e) {
                  setError(message(e, "The test couldn't be sent."));
                }
              }}
            >
              <Mail size={14} aria-hidden="true" /> Send a test
            </button>
          )}
          {m.state === "live" && (
            <button type="button" className="pg-zoe-secondary" onClick={() => void act({ action: "pause" }, "Paused: nothing more is sent.")}>
              <Pause size={14} aria-hidden="true" /> Pause
            </button>
          )}
          {m.state === "paused" && (
            <button type="button" className="pg-zoe-secondary" onClick={() => void act({ action: "resume" }, "Live again.")}>
              <Play size={14} aria-hidden="true" /> Resume
            </button>
          )}
          <button
            type="button"
            className="pg-primary"
            onClick={async () => {
              // What couldn't be saved here isn't what they'd be setting live.
              if (await save("")) await act({ action: "publish", ...(at ? { at: new Date(at).toISOString() } : {}) }, at ? `Version scheduled for ${when(new Date(at).toISOString())}.` : "Published: it's live.");
            }}
          >
            {m.state === "draft" ? "Set live" : "Publish changes"}
          </button>
        </div>
      </header>
      <div className="pg-settings-body wide pg-outbound-body">
        {error && (
          <p role="alert" className="pg-attr-error">
            {error}
          </p>
        )}
        {conflict && (
          <div role="alert" className="pg-outbound-conflict">
            <p>{conflict}</p>
            <button
              type="button"
              className="pg-zoe-secondary"
              onClick={() => {
                setConflict("");
                void load();
              }}
            >
              Use that version
            </button>
            <button type="button" className="pg-zoe-secondary" onClick={() => void save("Saved.", true)}>
              Keep mine instead
            </button>
          </div>
        )}
        {notice && (
          <p role="status" className="pg-muted">
            {notice}
          </p>
        )}
        {d.problems.length > 0 && (
          <ul className="pg-outbound-problems" aria-label="What stops it going live">
            {d.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        <section className="pg-outbound-tags" aria-label="Tags">
          <h3>Tags</h3>
          <PersonTags key={m.id} target={{ kind: "outbound", id: m.id }} name="this message" tags={d.tags} route="content-tags" choices={choices.tags ?? []} />
        </section>
        <div className="pg-outbound-columns">
          <div className="pg-settings-stack">
            <Section title="Content">
              {choices.builder && built && <BuildOnSite id={m.id} sites={choices.builder.sites} tour={def.type === "tour"} before={async () => !unsaved || save("")} />}
              {def.test && (
                <div className="pg-hc-choice pg-outbound-versions" role="radiogroup" aria-label="Version">
                  {(["a", "b"] as const).map((v) => (
                    <button key={v} type="button" role="radio" aria-checked={version === v} onClick={() => setEditing(v)}>
                      Version {v.toUpperCase()}
                    </button>
                  ))}
                </div>
              )}
              <fieldset className="pg-outbound-fieldset" disabled={running} aria-label={def.test ? `Version ${version.toUpperCase()}` : "Content"}>
                <ContentEditor key={version} def={shown} choices={choices} set={setShown} messageId={m.id} />
              </fieldset>
            </Section>
            {(choices.abTests || def.test) && def.type !== "news" && def.type !== "survey" && def.type !== "tour" && !isOpened(def.type) && (
              <Section title="A/B test" description="Two versions of the content, each to half of the people outside the control group. The goal decides.">
                <AbTestFields def={def} running={running} set={set} onRemove={() => setEditing("a")} />
              </Section>
            )}
            <Section title="Audience" description={size}>
              <label className="pg-settings-field">
                <span className="pg-settings-label">Segment</span>
                <select value={def.audience.segmentId ?? ""} onChange={(e) => set({ audience: { ...def.audience, segmentId: e.target.value || null } })}>
                  <option value="">Everyone</option>
                  {choices.segments.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              {/* P2a: the audience's own rules, grouped as a segment's are. */}
              <RulesEditor def={def.audience.rules} dir={dir} target="contacts" lead="and who match" onChange={(rules) => set({ audience: { ...def.audience, rules } })} />
              {/* O4b: and, if one's uploaded, who are in its list. */}
              <AudienceList
                messageId={m.id}
                list={def.audience.listId ? (d.list ?? null) : null}
                onUploaded={(r) => {
                  setD(r);
                  setDef({ ...def, audience: { ...def.audience, listId: r.draft.audience.listId ?? null } });
                }}
                onRemove={() => set({ audience: { ...def.audience, listId: null } })}
              />
              {!sentBy(def) && def.type !== "news" && def.type !== "checklist" && !(def.type === "tour" && def.content.autoStart === false) && def.delivery.mode !== "close" && <SendTimeRules rules={def.audience.sendTime} onChange={(sendTime) => set({ audience: { ...def.audience, sendTime } })} />}
            </Section>
            <Section title="Delivery">
              {def.type === "news" ? (
                <p className="pg-muted">In the News space while it&apos;s live, for everyone in the audience. Pausing or archiving it takes it out.</p>
              ) : def.type === "tooltip" ? (
                <p className="pg-muted">On your pages while it&apos;s live, for everyone in the audience. People open it as often as they like, so it doesn&apos;t count towards the limits in Settings › Outbound. Pausing or archiving it takes it away.</p>
              ) : def.type === "checklist" ? (
                <p className="pg-muted">On the messenger&apos;s Home while it&apos;s live. Someone who matches when they open the messenger gets it, and keeps it until they hide it or finish, even if they no longer match. It never opens by itself, so it doesn&apos;t count towards the limits in Settings › Outbound. Pausing or archiving it takes it away.</p>
              ) : def.type === "tour" ? (
                <p className="pg-muted">
                  {def.content.autoStart !== false
                    ? "On your pages while it's live. It starts by itself once a person, for everyone in the audience, and waits for quiet hours and the limits in Settings › Outbound to allow it. Tours people start themselves don't count towards those limits. "
                    : "Only when someone starts it, whoever they are: it doesn't count towards the limits in Settings › Outbound. "}
                  Pausing or archiving it ends it for people who are in it, on their next page.
                </p>
              ) : (
                <Delivery def={def} events={choices.events} set={set} />
              )}
            </Section>
            <Section title={def.type === "news" ? "Subscription and goal" : "Subscription, goal and control group"}>
              <label className="pg-settings-field">
                <span className="pg-settings-label">Subscription type</span>
                <select value={def.subscriptionTypeId} onChange={(e) => set({ subscriptionTypeId: e.target.value })}>
                  <option value="">Choose…</option>
                  {(sentBy(def) === "email"
                    ? (choices.emailSubscriptions ?? [])
                    : def.type === "sms"
                      ? (choices.broadcasts?.smsSubscriptions ?? [])
                      : def.type === "whatsapp"
                        ? (choices.broadcasts?.whatsappSubscriptions ?? [])
                        : choices.subscriptions
                  ).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <div className="pg-settings-row">
                <label className="pg-settings-field">
                  <span className="pg-settings-label">Goal event</span>
                  <select value={def.goal?.event ?? ""} onChange={(e) => set({ goal: e.target.value ? { event: e.target.value, days: def.goal?.days ?? 14 } : null })}>
                    <option value="">No goal</option>
                    {choices.events.map((x) => (
                      <option key={x} value={x}>
                        {x}
                      </option>
                    ))}
                  </select>
                </label>
                {def.goal && (
                  <label className="pg-settings-field">
                    <span className="pg-settings-label">Within (days)</span>
                    <input type="number" min={1} max={90} value={def.goal.days} onChange={(e) => set({ goal: { ...def.goal!, days: Number(e.target.value) } })} />
                  </label>
                )}
                {def.type !== "news" && !(def.type === "tour" && def.content.autoStart === false) && (
                  <label className="pg-settings-field">
                    <span className="pg-settings-label">Control group (%)</span>
                    <input type="number" min={0} max={50} value={def.holdoutPercent} onChange={(e) => set({ holdoutPercent: Number(e.target.value) })} />
                  </label>
                )}
              </div>
            </Section>
          </div>
          <div className="pg-settings-stack">
            <Section title="Numbers">
              <StatsView type={def.type} byEmail={sentBy(def) === "email"} stats={d.stats} onChoose={(v) => act({ action: "choose", variant: v }, `Only version ${v.toUpperCase()} is sent from now. People already in keep theirs.`)} />
              {d.stats.checklist && <ChecklistProgress stats={d.stats.checklist} />}
              {d.stats.tour && <TourProgress stats={d.stats.tour} live={m.state === "live"} />}
              {d.stats.anchor && <AnchorView anchor={d.stats.anchor} live={m.state === "live"} />}
            </Section>
            {d.stats.survey && (
              <Section title="Results" description="Every version's answers, in the latest one's words.">
                <SurveyResultsView id={m.id} results={d.stats.survey} />
              </Section>
            )}
            <Section title="Publish" description={`A new version takes over now, or at a time you choose. ${def.type === "news" || isOpened(def.type) ? `Everyone gets it.${def.type === "checklist" ? " Tasks they've done stay done." : ""}` : def.type === "tour" ? "People in a tour go on in the new version, and nobody is shown it again by itself." : "People already in it keep theirs."}`}>
              <label className="pg-settings-field">
                <span className="pg-settings-label">Schedule the change (optional)</span>
                <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
              </label>
              <ul className="pg-suppressions" aria-label="Versions">
                {d.versions.map((v) => (
                  <li key={v.version}>
                    <div>
                      <strong>Version {v.version}</strong>
                      <span className="pg-muted">from {when(v.effectiveAt)}</span>
                    </div>
                  </li>
                ))}
                {!d.versions.length && <li className="pg-muted">Not live yet.</li>}
              </ul>
              <button type="button" className="pg-wf-link" onClick={() => void act({ action: "archive" }, "")}>
                Archive this message
              </button>
            </Section>
          </div>
        </div>
        <Section title="Who it reached" description="The latest 50: each person's group, what happened, and why.">
          <table className="pg-email-records pg-people-table" aria-label="Who it reached">
            <thead>
              <tr>
                <th scope="col">Person</th>
                <th scope="col">Group</th>
                <th scope="col">Status</th>
                <th scope="col">Entered</th>
                <th scope="col">{def.type === "banner" ? "Clicked" : def.type === "news" ? "Read" : isOpened(def.type) ? "Opened" : def.type === "tour" ? "First shown" : def.type === "survey" ? "Answered" : "Replied"}</th>
                {(def.type === "email" || def.type === "post" || def.type === "tooltip") && <th scope="col">Clicked</th>}
                {def.type === "checklist" && <th scope="col">Tasks done</th>}
                {def.type === "tour" && <th scope="col">Started</th>}
                {def.type === "tour" && <th scope="col">Last run</th>}
                {(def.type === "checklist" || def.type === "tour") && <th scope="col">Finished</th>}
              </tr>
            </thead>
            <tbody>
              {d.entries.map((e) => (
                <tr key={e.id}>
                  <th scope="row">{e.name || e.email || "Unnamed"}</th>
                  <td>{e.variant === "control" ? "Control" : e.variant === "a" || e.variant === "b" ? `Version ${e.version} · ${e.variant.toUpperCase()}` : `Version ${e.version}`}</td>
                  <td>
                    {e.status}
                    {e.reason ? ` · ${e.reason}` : ""}
                  </td>
                  <td>{when(e.enteredAt)}</td>
                  <td>{when(def.type === "banner" ? e.clickedAt : def.type === "news" || def.type === "tour" || isOpened(def.type) ? e.seenAt : e.repliedAt)}</td>
                  {(def.type === "email" || def.type === "post" || def.type === "tooltip") && <td>{when(e.clickedAt)}</td>}
                  {def.type === "checklist" && <td>{e.status === "sent" ? (e.tasksDone ?? 0) : "—"}</td>}
                  {def.type === "tour" && <td>{e.asked ? "Themselves" : e.status === "sent" ? "By itself" : "—"}</td>}
                  {def.type === "tour" && <td>{tourStateName(e.tourState)}</td>}
                  {(def.type === "checklist" || def.type === "tour") && <td>{when(e.finishedAt ?? null)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
          {!d.entries.length && <p className="pg-muted">Nobody yet.</p>}
        </Section>
      </div>
    </>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return (
    <section className="pg-settings-card" aria-label={title}>
      <h3 className="pg-settings-subhead">{title}</h3>
      {description && <p className="pg-muted">{description}</p>}
      {children}
    </section>
  );
}

export function SendTimeRules({ rules, onChange }: { rules: SendTimeRule[]; onChange: (r: SendTimeRule[]) => void }) {
  const upd = (i: number, r: SendTimeRule) => onChange(rules.map((x, j) => (j === i ? r : x)));
  return (
    <div className="pg-settings-stack">
      <span className="pg-settings-label">On the page</span>
      {rules.map((r, i) => (
        <div key={i} className="pg-people-rule" role="group" aria-label={`Page rule ${i + 1}`}>
          <select
            aria-label={`Page rule ${i + 1}: on`}
            value={r.field}
            onChange={(e) => {
              const f = e.target.value;
              upd(
                i,
                f === "page_url"
                  ? { field: "page_url", op: "contains", value: "" }
                  : f === "device"
                    ? { field: "device", op: "is", value: "desktop" }
                    : f === "locale"
                      ? { field: "locale", op: "starts_with", value: "en" }
                      : { field: "open_conversation", op: "is", value: false },
              );
            }}
          >
            <option value="page_url">Page address</option>
            <option value="device">Device</option>
            <option value="locale">Language</option>
            <option value="open_conversation">Has an open conversation</option>
          </select>
          {r.field === "page_url" && (
            <>
              <select aria-label={`Page rule ${i + 1}: how`} value={r.op} onChange={(e) => upd(i, { ...r, op: e.target.value as typeof r.op })}>
                <option value="contains">contains</option>
                <option value="not_contains">doesn&apos;t contain</option>
                <option value="starts_with">starts with</option>
                <option value="is">is</option>
              </select>
              <input aria-label={`Page rule ${i + 1}: address`} value={r.value} onChange={(e) => upd(i, { ...r, value: e.target.value })} />
            </>
          )}
          {r.field === "device" && (
            <select aria-label={`Page rule ${i + 1}: device`} value={r.value} onChange={(e) => upd(i, { ...r, value: e.target.value as "desktop" | "mobile" })}>
              <option value="desktop">Desktop</option>
              <option value="mobile">Mobile</option>
            </select>
          )}
          {r.field === "locale" && <input aria-label={`Page rule ${i + 1}: language`} value={r.value} onChange={(e) => upd(i, { ...r, value: e.target.value })} />}
          {r.field === "open_conversation" && (
            <select aria-label={`Page rule ${i + 1}: open`} value={String(r.value)} onChange={(e) => upd(i, { ...r, value: e.target.value === "true" })}>
              <option value="false">no</option>
              <option value="true">yes</option>
            </select>
          )}
          <button type="button" className="pg-wf-link" aria-label={`Remove page rule ${i + 1}`} onClick={() => onChange(rules.filter((_, j) => j !== i))}>
            <Trash2 size={14} aria-hidden="true" />
          </button>
        </div>
      ))}
      <button type="button" className="pg-zoe-secondary" onClick={() => onChange([...rules, { field: "page_url", op: "contains", value: "" }])}>
        <Plus size={14} aria-hidden="true" /> Add page rule
      </button>
    </div>
  );
}

function Delivery({ def, events, set }: { def: OutboundDefinition; events: string[]; set: (x: Partial<OutboundDefinition>) => void }) {
  const local = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date(iso).getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : "");
  return (
    <>
      <div className="pg-settings-row">
        <label className="pg-settings-field">
          <span className="pg-settings-label">Send</span>
          <select
            value={def.delivery.mode}
            onChange={(e) => {
              const mode = e.target.value as OutboundDefinition["delivery"]["mode"];
              if (mode === "close") {
                // O6b: about each conversation, in it, straight away; the rating comes first.
                const questions = def.content.questions ?? [];
                set({
                  delivery: { mode },
                  reentry: { mode: "every" },
                  quietHours: false,
                  audience: { ...def.audience, sendTime: [] },
                  ...(questions.length ? {} : { content: { ...def.content, questions: [{ ...blankQuestion("rating", "rating"), text: "How was the help you got?", low: "Very poor", high: "Excellent" }] } }),
                });
                return;
              }
              set({
                ...(def.delivery.mode === "close" ? { reentry: { mode: "once" as const } } : {}),
                delivery:
                  mode === "event"
                    ? { mode, event: { name: events[0] ?? "", delayMinutes: 0 } }
                    : mode === "recurring"
                      ? { mode, every: { unit: "day", at: "09:00" } }
                      : { mode },
              });
            }}
          >
            <option value="once">Once, to who matches when it goes live</option>
            <option value="ongoing">To whoever matches, when they do</option>
            <option value="event">After an event</option>
            <option value="recurring">Daily or weekly</option>
            {def.type === "survey" && <option value="close">After a conversation closes</option>}
          </select>
        </label>
        {def.delivery.mode === "event" && def.delivery.event && (
          <>
            <label className="pg-settings-field">
              <span className="pg-settings-label">Event</span>
              <select value={def.delivery.event.name} onChange={(e) => set({ delivery: { ...def.delivery, event: { ...def.delivery.event!, name: e.target.value } } })}>
                {events.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </select>
            </label>
            <label className="pg-settings-field">
              <span className="pg-settings-label">After (minutes)</span>
              <input type="number" min={0} value={def.delivery.event.delayMinutes} onChange={(e) => set({ delivery: { ...def.delivery, event: { ...def.delivery.event!, delayMinutes: Number(e.target.value) } } })} />
            </label>
          </>
        )}
        {def.delivery.mode === "recurring" && def.delivery.every && (
          <>
            <label className="pg-settings-field">
              <span className="pg-settings-label">Every</span>
              <select
                value={def.delivery.every.unit}
                onChange={(e) => set({ delivery: { ...def.delivery, every: { ...def.delivery.every!, unit: e.target.value as "day" | "week", weekday: e.target.value === "week" ? 1 : undefined } } })}
              >
                <option value="day">Day</option>
                <option value="week">Week</option>
              </select>
            </label>
            {def.delivery.every.unit === "week" && (
              <label className="pg-settings-field">
                <span className="pg-settings-label">On</span>
                <select value={def.delivery.every.weekday ?? 1} onChange={(e) => set({ delivery: { ...def.delivery, every: { ...def.delivery.every!, weekday: Number(e.target.value) } } })}>
                  {["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((n, i) => (
                    <option key={n} value={i}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="pg-settings-field">
              <span className="pg-settings-label">At</span>
              <input type="time" value={def.delivery.every.at} onChange={(e) => set({ delivery: { ...def.delivery, every: { ...def.delivery.every!, at: e.target.value } } })} />
            </label>
          </>
        )}
      </div>
      <div className="pg-settings-row">
        <label className="pg-settings-field">
          <span className="pg-settings-label">Each person gets it</span>
          <select value={def.reentry.mode} onChange={(e) => set({ reentry: e.target.value === "period" ? { mode: "period", days: 30 } : { mode: e.target.value as "once" | "every" } })}>
            <option value="once">Once</option>
            <option value="period">Once a period</option>
            <option value="every" disabled={sentBy(def) === "email" && def.delivery.mode === "ongoing"}>{def.delivery.mode === "close" ? "After each conversation" : "Every time they match"}</option>
          </select>
        </label>
        {def.reentry.mode === "period" && (
          <label className="pg-settings-field">
            <span className="pg-settings-label">Every (days)</span>
            <input type="number" min={1} max={365} value={def.reentry.days ?? 30} onChange={(e) => set({ reentry: { mode: "period", days: Number(e.target.value) } })} />
          </label>
        )}
        <label className="pg-settings-toggle">
          <input type="checkbox" checked={!!def.cap} onChange={(e) => set({ cap: e.target.checked ? { count: 1, days: 7 } : null })} /> Its own cap
        </label>
        {def.cap && (
          <>
            <label className="pg-settings-field">
              <span className="pg-settings-label">At most</span>
              <input type="number" min={1} max={100} value={def.cap.count} onChange={(e) => set({ cap: { ...def.cap!, count: Number(e.target.value) } })} />
            </label>
            <label className="pg-settings-field">
              <span className="pg-settings-label">In (days)</span>
              <input type="number" min={1} max={365} value={def.cap.days} onChange={(e) => set({ cap: { ...def.cap!, days: Number(e.target.value) } })} />
            </label>
          </>
        )}
      </div>
      <div className="pg-settings-row">
        <label className="pg-settings-toggle">
          <input type="checkbox" checked={def.quietHours} onChange={(e) => set({ quietHours: e.target.checked })} /> Wait during quiet hours
        </label>
        <label className="pg-settings-field">
          <span className="pg-settings-label">Start (optional)</span>
          <input type="datetime-local" value={local(def.startAt)} onChange={(e) => set({ startAt: e.target.value ? new Date(e.target.value).toISOString() : null })} />
        </label>
        <label className="pg-settings-field">
          <span className="pg-settings-label">Stop (optional)</span>
          <input type="datetime-local" value={local(def.stopAt)} onChange={(e) => set({ stopAt: e.target.value ? new Date(e.target.value).toISOString() : null })} />
        </label>
      </div>
    </>
  );
}

function StatsView({ type, byEmail, stats, onChoose }: { type: OutboundType; byEmail: boolean; stats: Stats; onChoose: (v: "a" | "b") => void }) {
  const of = (n: number | undefined) => `${n ?? 0} (${pct(n ?? 0, stats.sent)})`;
  const reactions = Object.entries(stats.news?.reactions ?? {}).map(([e, n]) => `${e} ${n}`).join(" · ");
  const rows: [string, number | string][] = type === "news" ? [
    ["Read", stats.news?.read ?? 0],
    ["Reactions", reactions || "None yet"],
    ["Notified", stats.sent],
    ["Notified and read", of(stats.seen)],
    ["Not notified (not subscribed)", stats.suppressed],
  ] : type === "tooltip" ? [
    ["People who could open it", stats.sent],
    ["Opened it", of(stats.seen)],
    ...(stats.clicked ? ([["Clicked its link", of(stats.clicked)]] as [string, string][]) : []),
    ["Control group", stats.heldOut],
  ] : type === "checklist" ? [
    ["People who got it", stats.checklist?.people ?? 0],
    ...(
      [
        ["Opened it", stats.checklist?.opened],
        ["Did a task or more", stats.checklist?.started],
        ["Finished", stats.checklist?.finished],
        ["Hid it unfinished", stats.checklist?.hidden],
      ] as const
    ).map(([k, n]): [string, string] => [k, `${n ?? 0} (${pct(n ?? 0, stats.checklist?.people ?? 0)})`]),
    ["Control group", stats.heldOut],
  ] : type === "tour" ? [
    ["People who took it", stats.tour?.people ?? 0],
    ...(
      [
        ["Started it themselves", stats.tour?.asked],
        ["Finished", stats.tour?.finished],
        ["Closed it", stats.tour?.closed],
        ["Left it", stats.tour?.left],
        ["Stopped by a missing element", stats.tour?.missing],
        ["In it now", stats.tour?.now],
      ] as const
    ).map(([k, n]): [string, string] => [k, `${n ?? 0} (${pct(n ?? 0, stats.tour?.people ?? 0)})`]),
    ["Control group", stats.heldOut],
  ] : type === "survey" && byEmail ? [
    ["Sent", stats.sent],
    ["Delivered", of(stats.delivered)],
    ["Opened (approximate)", of(stats.seen)],
    ["Started", of(stats.survey?.started)],
    ["Completed", of(stats.survey?.completed)],
    ["Unsubscribed", of(stats.unsubscribed)],
    ["Bounced", of(stats.bounced)],
    ["Control group", stats.heldOut],
    ["Not sent (not subscribed, no address, bounced)", stats.suppressed],
    ["Waiting", stats.survey?.waiting ?? 0],
  ] : type === "survey" ? [
    ["Shown", stats.survey?.shown ?? 0],
    ["Started", `${stats.survey?.started ?? 0} (${pct(stats.survey?.started ?? 0, stats.survey?.shown ?? 0)})`],
    ["Completed", `${stats.survey?.completed ?? 0} (${pct(stats.survey?.completed ?? 0, stats.survey?.shown ?? 0)})`],
    ["Closed early", `${stats.survey?.dismissed ?? 0} (${pct(stats.survey?.dismissed ?? 0, stats.survey?.shown ?? 0)})`],
    ["Control group", stats.heldOut],
    ["Not shown", stats.suppressed],
    ["Waiting", stats.survey?.waiting ?? 0],
  ] : type === "email" ? [
    ["Sent", stats.sent],
    ["Delivered", of(stats.delivered)],
    ["Opened (approximate)", of(stats.seen)],
    ["Clicked", of(stats.clicked)],
    ["Replied", of(stats.replied)],
    ["Unsubscribed", of(stats.unsubscribed)],
    ["Bounced", of(stats.bounced)],
    ["Control group", stats.heldOut],
    ["Not sent (not subscribed, no address, bounced)", stats.suppressed],
    ["Waiting", stats.pending],
  ] : type === "sms" || type === "whatsapp" ? [
    ["Sent", stats.sent],
    ["Delivered", of(stats.delivered)],
    ...(type === "whatsapp" ? ([["Read", of(stats.seen)]] as [string, string][]) : []),
    ["Replied", of(stats.replied)],
    ["Unsubscribed (STOP)", of(stats.unsubscribed)],
    ["Control group", stats.heldOut],
    [type === "whatsapp" ? "Not sent (not subscribed, not opted in, no number, failed)" : "Not sent (not subscribed, opted out, no number, failed)", stats.suppressed],
    ["Waiting", stats.pending],
  ] : [
    ["Sent", stats.sent],
    ["Seen", `${stats.seen} (${pct(stats.seen, stats.sent)})`],
    ...(type === "chat" || type === "post" ? ([["Replied", `${stats.replied} (${pct(stats.replied, stats.sent)})`]] as [string, string][]) : []),
    ...(type === "post"
      ? ([
          ["Clicked", `${stats.clicked} (${pct(stats.clicked, stats.sent)})`],
          ["Dismissed", `${stats.dismissed} (${pct(stats.dismissed, stats.sent)})`],
        ] as [string, string][])
      : []),
    ...(type === "banner"
      ? ([
          ["Clicked", `${stats.clicked} (${pct(stats.clicked, stats.sent)})`],
          ["Closed", `${stats.dismissed} (${pct(stats.dismissed, stats.sent)})`],
        ] as [string, string][])
      : []),
    ["Control group", stats.heldOut],
    ["Not subscribed", stats.suppressed],
    ["Waiting", stats.pending],
  ];
  return (
    <>
      <table className="pg-email-records" aria-label="Message numbers">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <th scope="row">{k}</th>
              <td>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {stats.goal && type === "news" && (
        <p aria-label="Goal" className="pg-muted">
          Goal “{stats.goal.event}” within {stats.goal.days} days: {pct(stats.goal.sent.converted, stats.goal.sent.n)} of those notified.
        </p>
      )}
      {stats.goal && type !== "news" && (
        <p aria-label="Goal" className="pg-muted">
          Goal “{stats.goal.event}” within {stats.goal.days} days: {pct(stats.goal.sent.converted, stats.goal.sent.n)} of those {type === "tooltip" ? "who could open it" : type === "checklist" ? "who got it" : type === "tour" ? "who took it" : "sent it"}, {pct(stats.goal.control.converted, stats.goal.control.n)} of the control group.{" "}
          {stats.goal.verdict}
        </p>
      )}
      {stats.test && <AbReadout test={stats.test} onChoose={onChoose} />}
    </>
  );
}

/**
 * O5: the A/B test's readout: each version's people, the ones measured (the first of each whose
 * goal window has closed, up to the size fixed as it went live), their goal rate, each against the
 * control group, and the verdict, which says nothing until both reach the size. While it runs, a
 * manager can send only one version from now on.
 */
function AbReadout({ test, onChoose }: { test: AbStats; onChoose: (v: "a" | "b") => void }) {
  return (
    <div className="pg-outbound-ab">
      <h4>{test.running ? "A/B test (running)" : "A/B test (ended)"}</h4>
      <table className="pg-email-records" aria-label="A/B test numbers">
        <thead>
          <tr>
            <th scope="col">Version</th>
            <th scope="col">People</th>
            <th scope="col">Measured</th>
            <th scope="col">Reached the goal</th>
          </tr>
        </thead>
        <tbody>
          {(["a", "b"] as const).map((v) => (
            <tr key={v}>
              <th scope="row">{v.toUpperCase()}</th>
              <td>{test[v].n}</td>
              <td>
                {test[v].measured} of {test.sampleSize}
              </td>
              <td>{test.ready ? `${test[v].measuredConverted} (${pct(test[v].measuredConverted, test[v].measured)})` : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="pg-muted" aria-label="A/B verdict">
        {test.verdict}
      </p>
      {(test.a.versusControl || test.b.versusControl) && (
        <ul className="pg-muted pg-outbound-versus" aria-label="Against the control group">
          {test.a.versusControl && <li>A against the control group: {test.a.versusControl}</li>}
          {test.b.versusControl && <li>B against the control group: {test.b.versusControl}</li>}
        </ul>
      )}
      {test.running && (
        <div className="pg-settings-row">
          {(["a", "b"] as const).map((v) => (
            <button key={v} type="button" className={test.winner === v ? "pg-primary" : "pg-zoe-secondary"} onClick={() => onChoose(v)}>
              Send only {v.toUpperCase()}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * O5: adding an A/B test (B starts as a copy of A), the rate the goal is expected at and the
 * difference worth finding, with the size each version needs; locked while the test runs.
 */
function AbTestFields({ def, running, set, onRemove }: { def: OutboundDefinition; running: boolean; set: (x: Partial<OutboundDefinition>) => void; onRemove: () => void }) {
  const t = def.test;
  if (!t)
    return (
      <>
        <button type="button" className="pg-zoe-secondary" onClick={() => set({ test: { content: structuredClone(def.content), expectedPercent: 10, minPoints: 5 } })}>
          <Plus size={14} aria-hidden="true" /> Add an A/B test
        </button>
        {!def.goal && <p className="pg-muted">It needs a goal to decide it: choose one under Subscription, goal and control group.</p>}
      </>
    );
  const valid = t.expectedPercent >= 0.1 && t.expectedPercent <= 95 && t.minPoints >= 0.1 && t.minPoints <= 50 && t.expectedPercent + t.minPoints < 99;
  const n = valid ? sampleSize(t.expectedPercent, t.minPoints) : null;
  return (
    <fieldset className="pg-outbound-fieldset" disabled={running}>
      <div className="pg-settings-row">
        <label className="pg-settings-field">
          <span className="pg-settings-label">Expected goal rate (%)</span>
          <input type="number" min={0.1} max={95} step={0.1} value={t.expectedPercent} onChange={(e) => set({ test: { ...t, expectedPercent: Number(e.target.value) } })} />
        </label>
        <label className="pg-settings-field">
          <span className="pg-settings-label">Smallest difference to find (points)</span>
          <input type="number" min={0.1} max={50} step={0.1} value={t.minPoints} onChange={(e) => set({ test: { ...t, minPoints: Number(e.target.value) } })} />
        </label>
      </div>
      <p className="pg-muted" aria-label="Sample size">
        {running
          ? `Running: its versions and goal stay as they are until you send only A or only B. Each version needs ${(t.sampleSize ?? n ?? 0).toLocaleString("en")} people whose goal window has closed.`
          : n === null
            ? "Expect a rate of 0.1% to 95%, and look for a difference of 0.1 to 50 points."
            : n > MAX_SAMPLE
              ? `That needs ${n.toLocaleString("en")} people in each version: look for a larger difference.`
              : `Each version needs ${n.toLocaleString("en")} people whose goal window has closed (fixed when it goes live). Until then the readout says nothing.`}
      </p>
      {!running && (
        <button
          type="button"
          className="pg-wf-link"
          onClick={() => {
            set({ test: null });
            onRemove();
          }}
        >
          Remove the test
        </button>
      )}
    </fieldset>
  );
}

/** The content editors for a message's type (O5: for version A, or for B with B's content). */
export function ContentEditor({ def, choices, set, messageId, inSeries }: { def: OutboundDefinition; choices: Choices; set: (x: Partial<OutboundDefinition>) => void; messageId: string; /** O9a: it's a series' own, so it's only started by the series. */ inSeries?: boolean }) {
  return (
    <>
      {def.type === "email" || def.type === "post" || def.type === "sms" || def.type === "news" ? (
        <EmailContent kind={def.type === "sms" ? "text" : def.type} def={def} choices={choices} set={set} messageId={messageId} />
      ) : def.type === "survey" ? (
        <SurveyContent
          def={def}
          teammates={choices.teammates}
          byEmail={!!choices.surveyEmail}
          set={set}
          // A subscription type is for one channel: the first of the other's is chosen.
          onChannel={(channel) =>
            set({
              content: channel === "email" ? surveyEmailContent(def.content) : { ...def.content, channel },
              subscriptionTypeId: ((channel === "email" ? choices.emailSubscriptions : choices.subscriptions) ?? [])[0]?.id ?? "",
              audience: { ...def.audience, sendTime: channel === "email" ? [] : def.audience.sendTime },
              ...(channel === "email" && def.delivery.mode === "ongoing" && def.reentry.mode === "every" ? { reentry: { mode: "once" as const } } : {}),
            })
          }
          email={<EmailContent kind="survey" def={def} choices={choices} set={set} messageId={messageId} />}
        />
      ) : def.type === "whatsapp" ? (
        <WhatsAppContent def={def} choices={choices} set={set} />
      ) : def.type === "tooltip" ? (
        <TooltipContent def={def} set={set} />
      ) : def.type === "checklist" ? (
        <ChecklistContent def={def} events={choices.events} articles={choices.articles ?? []} tours={choices.liveTours ?? []} set={set} />
      ) : def.type === "tour" ? (
        <TourContent def={def} id={messageId} events={choices.events} set={set} inSeries={inSeries} />
      ) : def.type === "chat" ? (
        <>
          <label className="pg-settings-field">
            <span className="pg-settings-label">From</span>
            <select value={def.content.senderId ?? ""} onChange={(e) => set({ content: { ...def.content, senderId: e.target.value } })}>
              {choices.teammates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          <label className="pg-settings-field">
            <span className="pg-settings-label">Message</span>
            <textarea rows={4} maxLength={5000} value={def.content.text} onChange={(e) => set({ content: { ...def.content, text: e.target.value } })} />
          </label>
        </>
      ) : (
        <>
          <label className="pg-settings-field">
            <span className="pg-settings-label">Banner text</span>
            <textarea rows={2} maxLength={300} value={def.content.text} onChange={(e) => set({ content: { ...def.content, text: e.target.value } })} />
          </label>
          <div className="pg-settings-row">
            <label className="pg-settings-field">
              <span className="pg-settings-label">Position</span>
              <select value={def.content.position ?? "top"} onChange={(e) => set({ content: { ...def.content, position: e.target.value as "top" | "bottom" } })}>
                <option value="top">Top of the page</option>
                <option value="bottom">Bottom of the page</option>
              </select>
            </label>
            <label className="pg-settings-toggle">
              <input type="checkbox" checked={def.content.dismissible !== false} onChange={(e) => set({ content: { ...def.content, dismissible: e.target.checked } })} /> People can close it
            </label>
          </div>
          <div className="pg-settings-row">
            <label className="pg-settings-field">
              <span className="pg-settings-label">Button label (optional)</span>
              <input
                maxLength={40}
                value={def.content.action?.label ?? ""}
                onChange={(e) => set({ content: { ...def.content, action: e.target.value || def.content.action?.url ? { label: e.target.value, url: def.content.action?.url ?? "" } : null } })}
              />
            </label>
            <label className="pg-settings-field">
              <span className="pg-settings-label">Button link (https)</span>
              <input
                value={def.content.action?.url ?? ""}
                onChange={(e) => set({ content: { ...def.content, action: e.target.value || def.content.action?.label ? { label: def.content.action?.label ?? "", url: e.target.value } : null } })}
              />
            </label>
          </div>
        </>
      )}
    </>
  );
}

/**
 * O4a: an email's content: its subject and preview text, sender, brand and template, and the body
 * in the composer, where placeholders (each with a fallback for people it isn't known for) go in
 * from the picker. The engine checks it all (`emailProblems`); this only edits it. O4b: a post's is
 * its title, its sender and the same body.
 */
function EmailContent({ kind, def, choices, set, messageId }: { kind: "email" | "post" | "text" | "news" | "survey"; def: OutboundDefinition; choices: Choices; set: (x: Partial<OutboundDefinition>) => void; messageId: string }) {
  const editor = useRef<ComposerHandle | null>(null);
  const [variable, setVariable] = useState<string>("contact.first_name");
  const [attribute, setAttribute] = useState(choices.attributes[0] ?? "");
  const [fallback, setFallback] = useState("there");
  const [error, setError] = useState("");
  const c = def.content;
  const content = (x: Partial<OutboundDefinition["content"]>) => set({ content: { ...c, ...x } });
  const name = variable === "attribute" ? (attribute ? `attribute.${attribute}` : "") : variable;
  const news = kind === "news";
  const post = kind === "post" || news;
  const text = kind === "text";
  // O6c: the email a survey is asked by: who it's from and its questions are the survey's own fields.
  const survey = kind === "survey";
  return (
    <>
      {text ? null : post ? (
        <label className="pg-settings-field">
          <span className="pg-settings-label">{news ? "News item title" : "Post title"}</span>
          <input maxLength={120} value={c.title ?? ""} onChange={(e) => content({ title: e.target.value })} />
        </label>
      ) : (
        <>
          <label className="pg-settings-field">
            <span className="pg-settings-label">Subject</span>
            <input maxLength={200} value={c.subject ?? ""} onChange={(e) => content({ subject: e.target.value })} />
          </label>
          <label className="pg-settings-field">
            <span className="pg-settings-label">Preview text (optional)</span>
            <input maxLength={200} placeholder="Shown after the subject in most inboxes" value={c.preheader ?? ""} onChange={(e) => content({ preheader: e.target.value })} />
          </label>
        </>
      )}
      <div className="pg-settings-row">
        {!survey && (
          <label className="pg-settings-field">
            <span className="pg-settings-label">{text ? "Replies come to" : "From"}</span>
            <select value={c.senderId ?? ""} onChange={(e) => content({ senderId: e.target.value })}>
              {choices.teammates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {text && (
          <label className="pg-settings-field">
            <span className="pg-settings-label">Brand</span>
            <select value={c.brandId ?? "default"} onChange={(e) => content({ brandId: e.target.value })}>
              {(choices.brands ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                  {choices.broadcasts?.smsBrands.includes(b.id) ? "" : " (no number to text from)"}
                </option>
              ))}
            </select>
          </label>
        )}
        {(kind === "email" || survey) && (
          <>
            <label className="pg-settings-field">
              <span className="pg-settings-label">Brand</span>
              <select value={c.brandId ?? "default"} onChange={(e) => content({ brandId: e.target.value })}>
                {(choices.brands ?? []).map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="pg-settings-field">
              <span className="pg-settings-label">Template</span>
              <select value={c.template ?? "default"} onChange={(e) => content({ template: e.target.value as NonNullable<OutboundDefinition["content"]["template"]> })}>
                <option value="default">The brand&apos;s default</option>
                {EMAIL_TEMPLATES.map((t) => (
                  <option key={t} value={t}>
                    {TEMPLATE_NAMES[t]}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
      </div>
      {survey && (
        <span className="pg-settings-label" aria-hidden="true">
          Introduction (optional)
        </span>
      )}
      <div className="pg-variable-bar" role="group" aria-label="Placeholders">
        <select aria-label="Placeholder" value={variable} onChange={(e) => setVariable(e.target.value)}>
          {EMAIL_VARIABLES.map((v) => (
            <option key={v} value={v}>
              {variableLabel(v)}
            </option>
          ))}
          {choices.attributes.length > 0 && <option value="attribute">An attribute…</option>}
        </select>
        {variable === "attribute" && (
          <select aria-label="Attribute" value={attribute} onChange={(e) => setAttribute(e.target.value)}>
            {choices.attributes.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
        )}
        {variable !== "brand.name" && variable !== "teammate.name" && (
          <input aria-label="Fallback" maxLength={100} placeholder="Fallback" value={fallback} onChange={(e) => setFallback(e.target.value)} />
        )}
        <button
          type="button"
          className="pg-zoe-secondary"
          disabled={!name}
          // Keep focus in the editor: a focused button would be pressed again by the next space.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.current?.insertVariable?.(name, variable === "brand.name" || variable === "teammate.name" ? "" : fallback)}
        >
          Insert placeholder
        </button>
      </div>
      <Suspense
        fallback={
          <div className="pg-editor-shell" aria-busy="true">
            Loading editor…
          </div>
        }
      >
        <Composer
          handleRef={editor}
          label={survey ? "Introduction (optional)" : text ? "Text" : news ? "News item body" : post ? "Post body" : "Email body"}
          placeholder={survey ? "Write an introduction, or leave it out…" : text ? "Write the text…" : news ? "Write the news item…" : post ? "Write the post…" : "Write the email…"}
          value={{ key: messageId, doc: c.doc ?? null }}
          disabled={false}
          onChange={(doc) => content({ doc })}
          onSubmit={() => undefined}
          onFiles={() => setError(text ? "Texts can't hold images: link to them instead." : `${news ? "News items" : post ? "Posts" : "Emails"} can't hold images yet: link to them instead.`)}
          imageStatus={() => undefined}
          mentionables={null}
          variables="email"
        />
      </Suspense>
      {error && <p className="pg-attr-error">{error}</p>}
      {text && <TextLength def={def} choices={choices} />}
      {news && (
        <label className="pg-settings-toggle">
          <input type="checkbox" checked={c.push === true} onChange={(e) => content({ push: e.target.checked })} />
          Notify the audience: unread on News and the launcher, and at the top of Home until it&apos;s read
        </label>
      )}
      <p className="pg-muted">
        {survey
          ? "The first question is in the email. Pressing an answer opens a page with it chosen, and the rest of the questions follow there. The links work for 30 days. Every email ends with why they get it, a link to unsubscribe or choose what they get, and the brand's postal address."
          : text
          ? `Sent from the brand's number in each person's country (else its default), to people who agreed to texts, outside quiet hours. "${STOP_LINE}" is added unless it already says how to opt out. Replies come to the inbox as a conversation.`
          : news
          ? "It's in the messenger's News space for everyone in the audience while it's live, with reactions. Notifying uses its subscription type and the caps; reading it never needs either."
          : post
          ? "The messenger opens on the post when they next visit; once closed, it stays at the top of Home until they dismiss it. Replies come to the inbox as a conversation."
          : "Every email ends with why they get it, a link to unsubscribe or choose what they get, and the brand's postal address. Replies come to the inbox as a conversation."}
      </p>
    </>
  );
}

/** O4c: a text's estimated cost, in words. */
function estimateText(e: Estimate) {
  if (!e.withNumber) return "Nobody in it has a phone number yet.";
  const money = e.totals.map((t) => new Intl.NumberFormat(undefined, { style: "currency", currency: t.currency }).format(t.amount)).join(" + ");
  const parts = [`${e.withNumber} with a number × ${e.segments} segment${e.segments === 1 ? "" : "s"}`];
  if (money) parts.push(`about ${money}${e.estimated ? " at Relay's rough prices (set yours in Settings › SMS)" : ""}`);
  if (e.unpriced) parts.push(`${e.unpriced} in countries with no price set`);
  return `Estimated cost: ${parts.join(", ")}. Only those subscribed are sent it.`;
}

/** O4c: a text's length as it'll be sent (each placeholder's fallback, the brand's and sender's names, the opt-out line). */
function TextLength({ def, choices }: { def: OutboundDefinition; choices: Choices }) {
  let s = { units: 0, segments: 0, encoding: "GSM-7" };
  try {
    const doc = normalizeDoc(def.content.doc ?? null, { variables: "email" });
    if (doc) {
      const brand = choices.brands?.find((b) => b.id === def.content.brandId)?.name ?? "";
      const sender = choices.teammates.find((t) => t.id === def.content.senderId)?.name ?? "";
      s = segmentsOf(smsBody(doc, { "brand.name": brand, "teammate.name": sender }));
    }
  } catch {
    // The document's own problem is said with the others.
  }
  const over = s.segments > MAX_SEGMENTS;
  return (
    <p className={over ? "pg-attr-error" : "pg-muted"} aria-label="Text length">
      {s.units} characters · {s.segments} segment{s.segments === 1 ? "" : "s"} ({MAX_SEGMENTS} at most){s.encoding === "UCS-2" ? " · an emoji or non-Latin letter makes each segment shorter" : ""}
    </p>
  );
}

/**
 * O4c: a WhatsApp broadcast's content: one of the brand's approved templates (Meta allows nothing
 * else outside the 24-hour window) and its values, each fixed text or a placeholder with a fallback.
 * Templates are written and reviewed in Settings › WhatsApp.
 */
function WhatsAppContent({ def, choices, set }: { def: OutboundDefinition; choices: Choices; set: (x: Partial<OutboundDefinition>) => void }) {
  const c = def.content;
  const templates = choices.broadcasts?.templates ?? [];
  const t = templates.find((x) => x.id === c.templateId);
  const params = c.params ?? [];
  const content = (x: Partial<OutboundDefinition["content"]>) => set({ content: { ...c, ...x } });
  const setParam = (i: number, p: TemplateParam) => content({ params: params.map((q, j) => (j === i ? p : q)) });
  const preview = t ? t.body.replace(/\{\{(\d+)\}\}/g, (all, n) => {
    const p = params[Number(n) - 1];
    return p ? (p.variable ? `[${variableLabel(p.variable)}]` : p.text || all) : all;
  }) : "";
  return (
    <>
      <div className="pg-settings-row">
        <label className="pg-settings-field">
          <span className="pg-settings-label">Template</span>
          <select
            value={c.templateId ?? ""}
            onChange={(e) => {
              const next = templates.find((x) => x.id === e.target.value);
              content({ templateId: e.target.value, params: Array.from({ length: next?.params ?? 0 }, (_, i) => params[i] ?? { variable: null, text: "" }) });
            }}
          >
            <option value="">Choose…</option>
            {templates.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name} ({x.language}) · {x.category}
              </option>
            ))}
          </select>
        </label>
        <label className="pg-settings-field">
          <span className="pg-settings-label">Replies come to</span>
          <select value={c.senderId ?? ""} onChange={(e) => content({ senderId: e.target.value })}>
            {choices.teammates.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {!templates.length && <p className="pg-muted">No approved templates yet: submit one for review in Settings › WhatsApp.</p>}
      {t && (
        <>
          <p className="pg-muted">
            From {t.phone || "the brand's number"}. Meta prices and reviews {t.category} templates as {t.category === "marketing" ? "marketing: use it for offers and news" : t.category === "utility" ? "utility: about something they asked for" : "authentication"}.
          </p>
          {params.map((p, i) => (
            <div className="pg-settings-row" key={i} role="group" aria-label={`Value ${i + 1}`}>
              <label className="pg-settings-field">
                <span className="pg-settings-label">{`{{${i + 1}}}`}</span>
                <select value={p.variable ?? ""} onChange={(e) => setParam(i, { variable: e.target.value || null, text: p.text })}>
                  <option value="">Fixed text</option>
                  {EMAIL_VARIABLES.map((v) => (
                    <option key={v} value={v}>
                      {variableLabel(v)}
                    </option>
                  ))}
                  {choices.attributes.map((a) => (
                    <option key={a} value={`attribute.${a}`}>
                      {a}
                    </option>
                  ))}
                </select>
              </label>
              <label className="pg-settings-field">
                <span className="pg-settings-label">{p.variable ? "Fallback" : "Text"}</span>
                <input maxLength={200} value={p.text} onChange={(e) => setParam(i, { variable: p.variable, text: e.target.value })} />
              </label>
            </div>
          ))}
          <blockquote className="pg-muted pg-template-preview" aria-label="Template preview">
            {preview}
          </blockquote>
        </>
      )}
      <p className="pg-muted">Sent only to numbers that opted in to WhatsApp messages and are subscribed. Replies come to the inbox as a conversation, and open the 24-hour window.</p>
    </>
  );
}

/**
 * O4b: the audience's list, a CSV of people already in Relay (an email or user_id column), for any
 * type. Uploading again replaces it; rows that matched nobody can be downloaded straight after the
 * upload, and aren't kept.
 */
function AudienceList({ messageId, list, onUploaded, onRemove }: { messageId: string; list: ListInfo | null; onUploaded: (r: Detail) => void; onRemove: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [upload, setUpload] = useState<ListUpload | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const choose = async (file: File | undefined) => {
    if (!file) return;
    setError("");
    setUpload(null);
    if (file.size > 2_000_000) return setError("Upload 2 MB at most.");
    setBusy(true);
    try {
      const r = await api<Detail & { upload: ListUpload }>("outbound-list", { id: messageId, fileName: file.name, csv: await file.text() });
      setUpload(r.upload);
      onUploaded(r);
    } catch (e) {
      setError(message(e, "The list couldn't be uploaded."));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };
  const download = () => {
    if (!upload) return;
    const text = [upload.header, ...upload.unmatched].map((r) => r.map(csvCell).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
    a.download = "not-matched.csv";
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="pg-outbound-list" role="group" aria-label="List">
      <span className="pg-settings-label">and who are in a list (optional)</span>
      {list ? (
        <p aria-label="Uploaded list">
          <strong>{list.fileName || "Uploaded list"}</strong>: {list.people} {list.people === 1 ? "person" : "people"}, from {list.rows} {list.rows === 1 ? "row" : "rows"}.
        </p>
      ) : (
        <p className="pg-muted">A CSV with a header row and an email or user_id column. Only people already in Relay are matched; nobody is added.</p>
      )}
      {upload && upload.unmatched.length > 0 && (
        <p role="status">
          {upload.unmatched.length} {upload.unmatched.length === 1 ? "row" : "rows"} matched nobody.{" "}
          <button type="button" className="pg-wf-link" onClick={download}>
            <Download size={13} aria-hidden="true" /> Download them
          </button>
        </p>
      )}
      <div className="pg-settings-row">
        <label className="pg-zoe-secondary pg-file-button">
          <Upload size={14} aria-hidden="true" /> {busy ? "Uploading…" : list ? "Replace the list" : "Upload a list"}
          <input ref={input} type="file" accept=".csv,text/csv" aria-label="List file" className="pg-visually-hidden" disabled={busy} onChange={(e) => void choose(e.target.files?.[0])} />
        </label>
        {list && (
          <button type="button" className="pg-wf-link" onClick={onRemove}>
            Remove the list
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="pg-attr-error">
          {error}
        </p>
      )}
    </div>
  );
}

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { isSitePath, MAX_TASKS, type ChecklistTask, type OutboundContent, type OutboundDefinition } from "../lib/outbound";
import type { ChecklistStats } from "../server/outbound-checklists";

/**
 * Checklists in the outbound editor (phase 13 O7b; docs/OUTBOUND_STEP12.md): the title, an
 * introduction, and up to 10 tasks in order, each with what completes it and where to do it, with a
 * picture of it on the messenger's Home; and, on its page, how far people get.
 */
const newId = () => crypto.randomUUID().slice(0, 8);
const blankTask = (): ChecklistTask => ({ id: newId(), title: "", text: "", event: null, action: null });

export function ChecklistContent({ def, events, articles, tours, set }: { def: OutboundDefinition; events: string[]; articles: { id: string; title: string }[]; tours: { id: string; title: string }[]; set: (x: Partial<OutboundDefinition>) => void }) {
  const c = def.content;
  const tasks = c.tasks ?? [];
  const put = (x: Partial<OutboundContent>) => set({ content: { ...c, ...x } });
  const move = (i: number, by: number) => {
    const next = [...tasks];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    put({ tasks: next });
  };
  return (
    <>
      <label className="pg-settings-field">
        <span className="pg-settings-label">Checklist title</span>
        <input maxLength={80} placeholder="Get started" value={c.title ?? ""} onChange={(e) => put({ title: e.target.value })} />
      </label>
      <label className="pg-settings-field">
        <span className="pg-settings-label">Introduction (optional)</span>
        <textarea rows={2} maxLength={300} value={c.text} onChange={(e) => put({ text: e.target.value })} />
      </label>
      {tasks.map((t, i) => (
        <TaskEditor
          key={t.id}
          task={t}
          i={i}
          last={i === tasks.length - 1}
          events={events}
          articles={articles}
          tours={tours}
          onChange={(x) => put({ tasks: tasks.map((y) => (y.id === t.id ? { ...y, ...x } : y)) })}
          onMove={(by) => move(i, by)}
          onRemove={() => put({ tasks: tasks.filter((y) => y.id !== t.id) })}
        />
      ))}
      {tasks.length < MAX_TASKS ? (
        <button type="button" className="pg-zoe-secondary pg-tooltip-add" onClick={() => put({ tasks: [...tasks, blankTask()] })}>
          <Plus size={14} aria-hidden="true" /> Add a task
        </button>
      ) : (
        <p className="pg-muted">{MAX_TASKS} tasks is the most a checklist can have.</p>
      )}
      <label className="pg-settings-field">
        <span className="pg-settings-label">Once it&apos;s all done</span>
        <input maxLength={300} value={c.thanks ?? ""} onChange={(e) => put({ thanks: e.target.value })} />
      </label>
      <label className="pg-settings-toggle">
        <input type="checkbox" checked={c.dismissible !== false} onChange={(e) => put({ dismissible: e.target.checked })} /> People can hide it before it&apos;s done
      </label>
      <ChecklistPicture content={c} />
    </>
  );
}

function TaskEditor({
  task: t,
  i,
  last,
  events,
  articles,
  tours,
  onChange,
  onMove,
  onRemove,
}: {
  task: ChecklistTask;
  i: number;
  last: boolean;
  events: string[];
  articles: { id: string; title: string }[];
  tours: { id: string; title: string }[];
  onChange: (x: Partial<ChecklistTask>) => void;
  onMove: (by: number) => void;
  onRemove: () => void;
}) {
  const name = `Task ${i + 1}`;
  const a = t.action;
  const odd = a?.kind === "link" && a.url.trim() && !isSitePath(a.url) && !/^https:\/\/./i.test(a.url);
  return (
    <fieldset className="pg-survey-question" aria-label={name}>
      <div className="pg-survey-question-head">
        <strong>{name}</strong>
        <span />
        <button type="button" className="pg-wf-link" aria-label={`Move ${name.toLowerCase()} up`} disabled={!i} onClick={() => onMove(-1)}>
          <ArrowUp size={14} aria-hidden="true" />
        </button>
        <button type="button" className="pg-wf-link" aria-label={`Move ${name.toLowerCase()} down`} disabled={last} onClick={() => onMove(1)}>
          <ArrowDown size={14} aria-hidden="true" />
        </button>
        <button type="button" className="pg-wf-link" aria-label={`Remove ${name.toLowerCase()}`} onClick={onRemove}>
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </div>
      <input aria-label={`${name}: what to do`} placeholder="What should they do?" maxLength={100} value={t.title} onChange={(e) => onChange({ title: e.target.value })} />
      <input aria-label={`${name}: explanation (optional)`} placeholder="Explain it (optional)" maxLength={300} value={t.text} onChange={(e) => onChange({ text: e.target.value })} />
      <div className="pg-settings-row">
        <label className="pg-settings-field">
          <span className="pg-settings-label">It&apos;s done when</span>
          <select aria-label={`${name}: it's done when`} value={t.event ?? ""} onChange={(e) => onChange({ event: e.target.value || null })}>
            <option value="">they mark it as done</option>
            {[...new Set([...events, ...(t.event ? [t.event] : [])])].map((x) => (
              <option key={x} value={x}>
                “{x}” happens
              </option>
            ))}
          </select>
        </label>
        <label className="pg-settings-field">
          <span className="pg-settings-label">Button</span>
          <select
            aria-label={`${name}: button`}
            value={a?.kind ?? ""}
            onChange={(e) =>
              onChange({
                action: e.target.value === "link" ? { kind: "link", label: a?.label ?? "", url: "" } : e.target.value === "article" ? { kind: "article", label: a?.label || "Read how", articleId: "" } : e.target.value === "tour" ? { kind: "tour", label: a?.label || "Show me", tourId: "" } : null,
              })
            }
          >
            <option value="">None</option>
            <option value="link">Opens a page</option>
            {(articles.length > 0 || a?.kind === "article") && <option value="article">Opens a help article</option>}
            {(tours.length > 0 || a?.kind === "tour") && <option value="tour">Starts a product tour</option>}
          </select>
        </label>
      </div>
      {a && (
        <div className="pg-settings-row">
          <label className="pg-settings-field">
            <span className="pg-settings-label">Button label</span>
            <input aria-label={`${name}: button label`} maxLength={40} value={a.label} onChange={(e) => onChange({ action: { ...a, label: e.target.value } })} />
          </label>
          {a.kind === "link" ? (
            <label className="pg-settings-field">
              <span className="pg-settings-label">Page</span>
              <input aria-label={`${name}: page`} placeholder="/settings, or https://…" maxLength={500} spellCheck={false} autoCapitalize="none" value={a.url} onChange={(e) => onChange({ action: { ...a, url: e.target.value.trim() } })} />
            </label>
          ) : a.kind === "tour" ? (
            <label className="pg-settings-field">
              <span className="pg-settings-label">Tour</span>
              <select aria-label={`${name}: tour`} value={a.tourId} onChange={(e) => onChange({ action: { ...a, tourId: e.target.value } })}>
                <option value="">Choose…</option>
                {a.tourId && !tours.some((x) => x.id === a.tourId) && <option value={a.tourId}>No longer live</option>}
                {tours.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.title}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="pg-settings-field">
              <span className="pg-settings-label">Article</span>
              <select aria-label={`${name}: article`} value={a.articleId} onChange={(e) => onChange({ action: { ...a, articleId: e.target.value } })}>
                <option value="">Choose…</option>
                {a.articleId && !articles.some((x) => x.id === a.articleId) && <option value={a.articleId}>No longer published</option>}
                {articles.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.title}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {odd && <p className="pg-attr-error">Start it with / for a page of your site, or with https:// for another.</p>}
      {t.event && <p className="pg-muted">Ticked off for people it has already happened to, too.</p>}
    </fieldset>
  );
}

/** What it looks like on Home, with its first task done. */
function ChecklistPicture({ content: c }: { content: OutboundContent }) {
  const tasks = c.tasks ?? [];
  const done = tasks.length > 1 ? 1 : 0;
  return (
    <figure className="pg-checklist-picture" aria-label="Preview">
      <div>
        <strong dir="auto">{c.title || "Your checklist's title"}</strong>
        <span className="pg-checklist-progress">
          <span aria-hidden="true">
            <span style={{ inlineSize: tasks.length ? `${(done / tasks.length) * 100}%` : 0 }} />
          </span>
          <small>
            {done} of {tasks.length} done
          </small>
        </span>
        <ol>
          {tasks.map((t, i) => (
            <li key={t.id} data-done={i < done || undefined}>
              <span aria-hidden="true">{i < done ? "✓" : ""}</span>
              <span dir="auto">{t.title || `Task ${i + 1}`}</span>
            </li>
          ))}
        </ol>
      </div>
      <figcaption className="pg-muted">On the messenger&apos;s Home. It never opens by itself.</figcaption>
    </figure>
  );
}

/** How far people get: each task's share done, and where those who haven't finished have stopped. */
export function ChecklistProgress({ stats: s }: { stats: ChecklistStats }) {
  if (!s.tasks.length) return null;
  const share = (n: number) => (s.people ? Math.round((n / s.people) * 100) : 0);
  const most = Math.max(...s.tasks.map((t) => t.stopped));
  return (
    <>
      <table className="pg-email-records pg-checklist-tasks" aria-label="Its tasks">
        <thead>
          <tr>
            <th scope="col">Task</th>
            <th scope="col">Done</th>
            <th scope="col">Stopped here</th>
          </tr>
        </thead>
        <tbody>
          {s.tasks.map((t) => (
            <tr key={t.id}>
              <th scope="row">
                {t.title}
                <span className="pg-survey-bar" aria-hidden="true">
                  <span style={{ ["--share" as string]: `${share(t.done)}%` }} />
                </span>
              </th>
              <td>
                {t.done} ({share(t.done)}%)
              </td>
              <td>{most > 0 && t.stopped === most ? <strong>{t.stopped}</strong> : t.stopped}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="pg-muted">“Stopped here” counts people who haven&apos;t finished, by the first task they still have to do.</p>
    </>
  );
}

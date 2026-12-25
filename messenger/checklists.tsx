import { useCallback, useEffect, useRef, useState } from "react";
import { isSitePath } from "../lib/outbound";
import type { ShownChecklist, ShownTask } from "../server/outbound-checklists";
import { ArticleView } from "./help";
import type { language } from "./strings";

/**
 * Checklists in the messenger (phase 13 O7b; docs/OUTBOUND_STEP12.md): a card on Home with its
 * progress, and the whole list once it's opened. It never opens by itself. A task done on the site
 * is ticked off by its event: the list is asked for again when the site tracks one, and when the
 * person comes back to the page.
 */
type Strings = ReturnType<typeof language>["strings"];
type Request = <T = Record<string, unknown>>(path: string, body?: unknown, key?: string) => Promise<T>;

export function useChecklists(request: Request, visible: boolean, preview: boolean) {
  const [lists, setLists] = useState<ShownChecklist[]>([]);
  // One request at a time, in order: each answer is the latest there is.
  const last = useRef<Promise<unknown>>(Promise.resolve());
  const ask = useCallback(
    (body: Record<string, unknown> = {}): Promise<void> => {
      if (preview) return Promise.resolve();
      const answered = last.current.then(async () => setLists((await request<{ checklists: ShownChecklist[] }>("checklists", body)).checklists));
      last.current = answered.catch(() => {});
      return answered;
    },
    [request, preview],
  );
  const reload = useCallback(() => void ask().catch(() => {}), [ask]);
  useEffect(() => {
    if (!visible) return;
    void ask().catch(() => {});
    const back = () => {
      if (document.visibilityState === "visible") reload();
    };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [visible, ask, reload]);
  return { lists, ask, reload };
}

const progressText = (c: ShownChecklist, t: Strings) => t.checklistProgress.replace("{n}", String(c.done)).replace("{max}", String(c.tasks.length));
function Progress({ list: c, t }: { list: ShownChecklist; t: Strings }) {
  return (
    <span className="checklist-progress">
      <span className="checklist-bar" aria-hidden="true">
        <span style={{ inlineSize: `${(c.done / c.tasks.length) * 100}%` }} />
      </span>
      <small>{progressText(c, t)}</small>
    </span>
  );
}

/** Home's cards, one a checklist. */
export function ChecklistCards({ lists, t, onOpen }: { lists: ShownChecklist[]; t: Strings; onOpen: (entryId: string) => void }) {
  if (!lists.length) return null;
  return (
    <section className="checklist-cards" aria-label={t.checklists}>
      {lists.map((c) => {
        const next = c.finished ? undefined : c.tasks.find((x) => !x.done);
        return (
          <button className="card checklist-card" key={c.entryId} data-checklist={c.entryId} onClick={() => onOpen(c.entryId)}>
            <strong dir="auto">{c.title}</strong>
            <Progress list={c} t={t} />
            <span className="checklist-next">{next ? t.checklistNext.replace("{task}", next.title) : t.checklistAllDone}</span>
          </button>
        );
      })}
    </section>
  );
}

/** A checklist opened: its tasks in order, the first one to do unfolded. */
export function ChecklistPage({
  list: c,
  t,
  request,
  api,
  site,
  ask,
  onBack,
  onNavigate,
  onTour,
}: {
  list: ShownChecklist;
  t: Strings;
  request: Request;
  api: string;
  /** The origin of the page the messenger is on: a task's "/settings" is on it. */
  site: string;
  ask: (body: Record<string, unknown>) => Promise<void>;
  onBack: () => void;
  /** Takes the page itself to an address on the same site. */
  onNavigate: (url: string) => void;
  /** O8a: starts a tour on the page. */
  onTour: (id: string) => void;
}) {
  const first = c.tasks.find((x) => !x.done)?.id ?? null;
  const [open, setOpen] = useState<string | null>(first),
    [article, setArticle] = useState<{ id: string; task: string } | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  // A task just done folds away and the next one opens.
  const [was, setWas] = useState(first);
  if (was !== first) {
    setWas(first);
    if (open === was) setOpen(first);
  }
  const heading = useRef<HTMLHeadingElement>(null);
  const top = useRef<HTMLElement>(null);
  const id = c.entryId;
  useEffect(() => {
    heading.current?.focus();
    void ask({ entryId: id, action: "opened" }).catch(() => {});
  }, [id, ask]);
  const act = async (body: Record<string, unknown>) => {
    if (busy) return false;
    setBusy(true);
    setError("");
    try {
      await ask({ entryId: id, ...body });
      return true;
    } catch (e) {
      setError((e as Error).message || t.error);
      // Perhaps it was changed or taken down since: the list catches up.
      void ask({}).catch(() => {});
      return false;
    } finally {
      setBusy(false);
    }
  };
  const openArticle = (a: { id: string; task: string } | null) => {
    setArticle(a);
    const task = article?.task;
    // Into the article, and back on the button that opened it.
    setTimeout(() => (a ? top.current?.querySelector<HTMLElement>(".post-bar button") : top.current?.querySelector<HTMLElement>(`[data-task="${task}"] .checklist-act button`))?.focus(), 0);
  };
  if (article)
    return (
      <section className="checklist" ref={top} aria-label={c.title}>
        <div className="post-bar">
          <button className="text-button" onClick={() => openArticle(null)}>
            ← {t.helpBack}
          </button>
        </div>
        <ArticleView id={article.id} request={request} api={api} t={t} />
      </section>
    );
  return (
    <section className="checklist" ref={top} aria-labelledby="checklist-title">
      <div className="post-bar">
        <button className="text-button" onClick={onBack}>
          ← {t.helpBack}
        </button>
        {c.canHide && (
          <button className="text-button" disabled={busy} onClick={() => void act({ action: "hide" }).then((ok) => ok && onBack())}>
            {t.checklistHide}
          </button>
        )}
      </div>
      <h1 id="checklist-title" ref={heading} tabIndex={-1} dir="auto">
        {c.title}
      </h1>
      {c.text && (
        <p className="checklist-intro" dir="auto">
          {c.text}
        </p>
      )}
      <div role="status">
        <Progress list={c} t={t} />
        {c.finished && (
          <p className="checklist-thanks" dir="auto">
            {c.thanks || t.checklistAllDone}
          </p>
        )}
      </div>
      <ol className="checklist-tasks">
        {c.tasks.map((x) => (
          <li key={x.id} data-task={x.id} data-done={x.done || undefined}>
            <button className="checklist-task" aria-expanded={open === x.id} onClick={() => setOpen(open === x.id ? null : x.id)}>
              <span className="checklist-tick" aria-hidden="true">
                {x.done ? "✓" : ""}
              </span>
              <span dir="auto">{x.title}</span>
              <span className="sr-only">, {x.done ? t.checklistDone : t.checklistToDo}</span>
            </button>
            {open === x.id && (
              <div className="checklist-body">
                {x.text && <p dir="auto">{x.text}</p>}
                <div className="checklist-act">
                  <TaskAction task={x} site={site} onNavigate={onNavigate} onTour={onTour} onArticle={(articleId) => openArticle({ id: articleId, task: x.id })} />
                  {!x.done && !x.byEvent && (
                    <button
                      className="checklist-mark"
                      disabled={busy}
                      onClick={() =>
                        void act({ action: "done", taskId: x.id }).then((ok) => {
                          // The button has gone: on to the next task, or back to the top once they're all done.
                          if (ok) setTimeout(() => (top.current?.querySelector<HTMLElement>('.checklist-task[aria-expanded="true"]') ?? heading.current)?.focus(), 0);
                        })
                      }
                    >
                      {t.checklistMark}
                    </button>
                  )}
                </div>
                {!x.done && x.byEvent && <small>{t.checklistAuto}</small>}
              </div>
            )}
          </li>
        ))}
      </ol>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}

function TaskAction({ task, site, onNavigate, onTour, onArticle }: { task: ShownTask; site: string; onNavigate: (url: string) => void; onTour: (id: string) => void; onArticle: (id: string) => void }) {
  const a = task.action;
  if (!a) return null;
  if (a.kind === "article")
    return (
      <button className="primary" onClick={() => onArticle(a.articleId)}>
        {a.label}
      </button>
    );
  if (a.kind === "tour")
    return (
      <button className="primary" onClick={() => onTour(a.tourId)}>
        {a.label}
      </button>
    );
  const url = isSitePath(a.url) ? site + a.url : a.url;
  return (
    <a
      className="primary"
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => {
        // A page of the same site opens where they are; another site, in a new tab.
        if (!url.startsWith(site + "/") || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        onNavigate(url);
      }}
    >
      {a.label}
    </a>
  );
}

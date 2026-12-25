import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { isSitePath, MAX_STEPS, MAX_TOUR_BUTTONS, tourGoes, type OutboundContent, type OutboundDefinition, type TourStep } from "../lib/outbound";
import type { TourStats } from "../server/outbound-tours";
import { AnchorView, anchorBroken, SIDES, Ways, type OnSite } from "./outbound-tooltip";

/**
 * Product tours in the outbound editor (phase 13 O8a; docs/OUTBOUND_STEP13.md): whether it starts by
 * itself, and up to 20 steps, each with its words, its element, what moves it on and where to, with
 * a picture of it; and, on its page, how far people get and whether its elements are there.
 */
const newId = () => crypto.randomUUID().slice(0, 8);
export const blankStep = (): TourStep => ({ id: newId(), title: "", text: "", targets: [], side: "auto", page: null, advance: "button", event: null, buttons: [], then: "next" });
export const nameOf = (s: TourStep, i: number) => `Step ${i + 1}${s.title || s.text ? `: ${(s.title || s.text).slice(0, 40)}` : ""}`;

export function moveStep(steps: TourStep[], i: number, by: number) {
  const next = [...steps];
  [next[i], next[i + by]] = [next[i + by], next[i]];
  return next;
}
/** What led to a step that's gone goes on to the next one instead. */
export function removeStep(steps: TourStep[], gone: string) {
  const to = (x: string) => (x === gone ? "next" : x);
  return steps.filter((s) => s.id !== gone).map((s) => ({ ...s, then: to(s.then), buttons: s.buttons.map((b) => ({ ...b, to: to(b.to) })) }));
}

export function TourContent({ def, id, events, set, inSeries }: { def: OutboundDefinition; id: string; events: string[]; set: (x: Partial<OutboundDefinition>) => void; inSeries?: boolean }) {
  const c = def.content;
  const steps = c.steps ?? [];
  const put = (x: Partial<OutboundContent>) => set({ content: { ...c, ...x } });
  return (
    <>
      {/* O9a: in a series it starts when they get to it. */}
      {inSeries ? (
        <p className="pg-muted">It starts by itself once they get to it, on the pages chosen below.</p>
      ) : (
        <>
          <label className="pg-settings-toggle">
            <input
              type="checkbox"
              checked={c.autoStart !== false}
              onChange={(e) => set({ content: { ...c, autoStart: e.target.checked }, quietHours: e.target.checked, ...(e.target.checked ? {} : { holdoutPercent: 0 }) })}
            />{" "}
            Start it by itself, once a person
          </label>
          <p className="pg-muted">
            {c.autoStart !== false ? "On the pages chosen below. People can also start it themselves" : "People start it themselves"}, as often as they like: from a checklist&apos;s task, or a button on your site that runs{" "}
            <code>{`Relay("startTour", "${id}")`}</code>.
          </p>
        </>
      )}
      {steps.map((s, i) => (
        <StepEditor
          key={s.id}
          step={s}
          i={i}
          steps={steps}
          events={events}
          onChange={(x) => put({ steps: steps.map((y) => (y.id === s.id ? { ...y, ...x } : y)) })}
          onMove={(by) => put({ steps: moveStep(steps, i, by) })}
          onRemove={() => put({ steps: removeStep(steps, s.id) })}
        />
      ))}
      {steps.length < MAX_STEPS ? (
        <button type="button" className="pg-zoe-secondary pg-tooltip-add" onClick={() => put({ steps: [...steps, blankStep()] })}>
          <Plus size={14} aria-hidden="true" /> Add a step
        </button>
      ) : (
        <p className="pg-muted">{MAX_STEPS} steps is the most a tour can have.</p>
      )}
    </>
  );
}

function Goes({ label, value, steps, i, onChange }: { label: string; value: string; steps: TourStep[]; i: number; onChange: (to: string) => void }) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="next">{i === steps.length - 1 ? "The end (it's the last step)" : "The next step"}</option>
      <option value="end">The end of the tour</option>
      {steps.map((s, j) => j !== i && <option key={s.id} value={s.id}>{nameOf(s, j)}</option>)}
    </select>
  );
}

export function StepEditor({
  step: s,
  i,
  steps,
  events,
  onSite,
  onChange,
  onMove,
  onRemove,
}: {
  step: TourStep;
  i: number;
  steps: TourStep[];
  events: string[];
  /** O8b: in the builder, on the customer's own site. */
  onSite?: OnSite;
  onChange: (x: Partial<TourStep>) => void;
  onMove: (by: number) => void;
  onRemove: () => void;
}) {
  const name = `Step ${i + 1}`;
  const button = (j: number, x: Partial<TourStep["buttons"][number]>) => onChange({ buttons: s.buttons.map((b, k) => (k === j ? { ...b, ...x } : b)) });
  return (
    <fieldset className="pg-survey-question" aria-label={name}>
      <div className="pg-survey-question-head">
        <strong>{name}</strong>
        <span />
        <button type="button" className="pg-wf-link" aria-label={`Move ${name.toLowerCase()} up`} disabled={!i} onClick={() => onMove(-1)}>
          <ArrowUp size={14} aria-hidden="true" />
        </button>
        <button type="button" className="pg-wf-link" aria-label={`Move ${name.toLowerCase()} down`} disabled={i === steps.length - 1} onClick={() => onMove(1)}>
          <ArrowDown size={14} aria-hidden="true" />
        </button>
        <button type="button" className="pg-wf-link" aria-label={`Remove ${name.toLowerCase()}`} onClick={onRemove}>
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </div>
      <input aria-label={`${name}: title (optional)`} placeholder="Title (optional)" maxLength={80} value={s.title} onChange={(e) => onChange({ title: e.target.value })} />
      <textarea aria-label={`${name}: text`} placeholder="What does it say?" rows={2} maxLength={400} value={s.text} onChange={(e) => onChange({ text: e.target.value })} />
      {onSite?.choose}
      <div className="pg-settings-row">
        <label className="pg-settings-field">
          <span className="pg-settings-label">Where</span>
          <select aria-label={`${name}: where`} value={s.targets.length ? "element" : "middle"} onChange={(e) => onChange({ targets: e.target.value === "element" ? [{ by: "tag", value: "" }] : [], ...(e.target.value === "middle" && s.advance === "press" ? { advance: "button" } : {}) })}>
            <option value="middle">In the middle of the window</option>
            <option value="element">Beside an element</option>
          </select>
        </label>
        {s.targets.length > 0 && (
          <label className="pg-settings-field">
            <span className="pg-settings-label">Side</span>
            <select aria-label={`${name}: side`} value={s.side} onChange={(e) => onChange({ side: e.target.value as TourStep["side"] })}>
              {Object.entries(SIDES).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {s.targets.length > 0 && <Ways targets={s.targets} note={onSite?.note} onChange={(targets) => onChange({ targets })} />}
      <label className="pg-settings-field">
        <span className="pg-settings-label">On another page? (optional)</span>
        <input aria-label={`${name}: its page (optional)`} placeholder="/reports" maxLength={500} spellCheck={false} autoCapitalize="none" value={s.page ?? ""} onChange={(e) => onChange({ page: e.target.value.trim() || null })} />
      </label>
      {s.page && (isSitePath(s.page) ? <p className="pg-muted">The tour takes people there if they&apos;re somewhere else.</p> : <p className="pg-attr-error">Start it with /, for a page of your site.</p>)}
      <div className="pg-settings-row">
        <label className="pg-settings-field">
          <span className="pg-settings-label">It moves on when</span>
          <select aria-label={`${name}: it moves on when`} value={s.advance} onChange={(e) => onChange({ advance: e.target.value as TourStep["advance"], event: null })}>
            <option value="button">they press a button on it</option>
            {(s.targets.length > 0 || s.advance === "press") && <option value="press">they press the element</option>}
            <option value="event">an event happens</option>
          </select>
        </label>
        {s.advance === "event" && (
          <label className="pg-settings-field">
            <span className="pg-settings-label">Event</span>
            <select aria-label={`${name}: event`} value={s.event ?? ""} onChange={(e) => onChange({ event: e.target.value || null })}>
              <option value="">Choose…</option>
              {[...new Set([...events, ...(s.event ? [s.event] : [])])].map((x) => (
                <option key={x} value={x}>
                  {x}
                </option>
              ))}
            </select>
          </label>
        )}
        {(s.advance !== "button" || !s.buttons.length) && (
          <label className="pg-settings-field">
            <span className="pg-settings-label">Then</span>
            <Goes label={`${name}: then`} value={s.then} steps={steps} i={i} onChange={(then) => onChange({ then })} />
          </label>
        )}
      </div>
      {s.advance === "button" &&
        s.buttons.map((b, j) => (
          <div className="pg-settings-row" key={j} role="group" aria-label={`${name}: button ${j + 1}`}>
            <label className="pg-settings-field">
              <span className="pg-settings-label">Button {j + 1}</span>
              <input aria-label={`${name}: button ${j + 1} label`} maxLength={40} value={b.label} onChange={(e) => button(j, { label: e.target.value })} />
            </label>
            <label className="pg-settings-field">
              <span className="pg-settings-label">Goes to</span>
              <Goes label={`${name}: button ${j + 1} goes to`} value={b.to} steps={steps} i={i} onChange={(to) => button(j, { to })} />
            </label>
            <button type="button" className="pg-wf-link pg-tooltip-remove" aria-label={`${name}: remove button ${j + 1}`} onClick={() => onChange({ buttons: s.buttons.filter((_, k) => k !== j) })}>
              <Trash2 size={14} aria-hidden="true" />
            </button>
          </div>
        ))}
      {s.advance === "button" && s.buttons.length < MAX_TOUR_BUTTONS && (
        <button type="button" className="pg-zoe-secondary pg-tooltip-add" aria-label={`${name}: add a button`} onClick={() => onChange({ buttons: [...s.buttons, { label: "", to: "next" }] })}>
          <Plus size={14} aria-hidden="true" /> {s.buttons.length ? "Add another button" : "Offer choices instead"}
        </button>
      )}
      <StepPicture step={s} steps={steps} i={i} />
    </fieldset>
  );
}

/** What the step looks like, beside a stand-in element. */
function StepPicture({ step: s, steps, i }: { step: TourStep; steps: TourStep[]; i: number }) {
  const buttons = s.advance !== "button" ? [] : s.buttons.length ? s.buttons.map((b) => b.label || "Button") : [tourGoes(steps, i, s.then) < 0 ? "Done" : "Next"];
  return (
    <figure className="pg-tour-picture" aria-label={`Preview of step ${i + 1}`}>
      <div className="pg-tour-bubble">
        {s.title && <strong dir="auto">{s.title}</strong>}
        <span dir="auto">{s.text || "What the step says"}</span>
        {buttons.length > 0 && (
          <span className="pg-tour-buttons">
            {buttons.map((b, j) => (
              <b key={j} dir="auto" data-main={!j || undefined}>
                {b}
              </b>
            ))}
          </span>
        )}
      </div>
      {s.targets.length > 0 && <span className="pg-tour-element">Your element</span>}
    </figure>
  );
}

const STATES: Record<string, string> = { running: "In it", finished: "Finished", closed: "Closed it", missing: "A step was missing" };
export const tourStateName = (state: string | null | undefined) => (state ? (STATES[state] ?? "—") : "—");
/** Whether a live tour has a step whose element isn't there. */
export const tourBroken = (t: TourStats | undefined) => !!t?.steps.some((s) => s.anchor && anchorBroken(s.anchor));

/** How far people get: each step's share shown, who stopped there, its buttons, and what's missing. */
export function TourProgress({ stats: t, live }: { stats: TourStats; live: boolean }) {
  if (!t.steps.length) return null;
  const share = (n: number) => (t.people ? Math.min(100, Math.round((n / t.people) * 100)) : 0);
  const most = Math.max(...t.steps.map((s) => s.stopped));
  const broken = t.steps.map((s, i) => ({ s, i })).filter(({ s }) => s.anchor && anchorBroken(s.anchor));
  return (
    <>
      {live &&
        broken.map(({ s, i }) => (
          <div key={s.id} role="group" aria-label={`Step ${i + 1} is missing`}>
            <strong>Step {i + 1}</strong>
            <AnchorView anchor={s.anchor!} live={live} />
          </div>
        ))}
      <table className="pg-email-records pg-checklist-tasks" aria-label="Its steps">
        <thead>
          <tr>
            <th scope="col">Step</th>
            <th scope="col">Shown</th>
            <th scope="col">Stopped here</th>
          </tr>
        </thead>
        <tbody>
          {t.steps.map((s, i) => (
            <tr key={s.id}>
              <th scope="row">
                {i + 1}. {s.title}
                <span className="pg-survey-bar" aria-hidden="true">
                  <span style={{ ["--share" as string]: `${share(s.shown)}%` }} />
                </span>
                {s.buttons.length > 0 && <span className="pg-muted">{s.buttons.map((b) => `${b.label}: ${b.people}`).join(" · ")}</span>}
              </th>
              <td>{s.shown}</td>
              <td>{most > 0 && s.stopped === most ? <strong>{s.stopped}</strong> : s.stopped}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="pg-muted">“Stopped here” counts people who haven&apos;t finished, by the last step they reached.</p>
    </>
  );
}

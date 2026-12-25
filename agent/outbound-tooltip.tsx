import { Plus, Trash2 } from "lucide-react";
import type { AnchorTarget, OutboundContent, OutboundDefinition } from "../lib/outbound";
import type { AnchorHealth } from "../server/outbound-tooltips";

/**
 * Tooltips in the outbound editor (phase 13 O7a; docs/OUTBOUND_STEP11.md): what it says, the element
 * it's on (up to three ways to find it, tried in order), how it opens and on which side, with a
 * picture of it; and, on its page, whether people's pages have the element.
 */
const WAYS: Record<AnchorTarget["by"], { name: string; label: string; example: string }> = {
  tag: { name: "A tag your developer adds", label: "Tag", example: "export-button" },
  selector: { name: "A CSS selector", label: "CSS selector", example: "#export, .toolbar .export" },
  text: { name: "The text on a button or link", label: "Its text", example: "Export report" },
};
export const SIDES = { auto: "Where there's room", top: "Above", bottom: "Below", left: "Left", right: "Right" } as const;
/** Whether this browser reads it as a CSS selector. */
const isSelector = (value: string) => {
  try {
    document.createDocumentFragment().querySelector(value);
    return true;
  } catch {
    return false;
  }
};

/** How its element is found: up to three ways, tried in order (a tooltip's, and each step of a tour's). */
export function Ways({ targets, least = 1, note, onChange }: { targets: AnchorTarget[]; least?: number; /** O8b: what it finds on the page the builder is on. */ note?: (i: number) => React.ReactNode; onChange: (targets: AnchorTarget[]) => void }) {
  const target = (i: number, t: AnchorTarget) => onChange(targets.map((x, j) => (j === i ? t : x)));
  return (
    <>
      {targets.map((t, i) => (
        <div key={i} className="pg-tooltip-way" role="group" aria-label={targets.length > 1 ? `Way ${i + 1} to find it` : "How to find it"}>
          <div className="pg-settings-row">
            <label className="pg-settings-field">
              <span className="pg-settings-label">{i ? "If that's not there, by" : "Find it by"}</span>
              <select value={t.by} onChange={(e) => target(i, { by: e.target.value as AnchorTarget["by"], value: "" })}>
                {Object.entries(WAYS).map(([by, w]) => (
                  <option key={by} value={by}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="pg-settings-field">
              <span className="pg-settings-label">{WAYS[t.by].label}</span>
              <input value={t.value} placeholder={`For example: ${WAYS[t.by].example}`} spellCheck={false} autoCapitalize="none" onChange={(e) => target(i, { ...t, value: e.target.value })} />
            </label>
            {targets.length > least && (
              <button type="button" className="pg-wf-link pg-tooltip-remove" aria-label={`Remove way ${i + 1}`} onClick={() => onChange(targets.filter((_, j) => j !== i))}>
                <Trash2 size={14} aria-hidden="true" />
              </button>
            )}
          </div>
          {t.by === "tag" && (
            <p className="pg-muted">
              Your developer adds <code>data-relay-target=&quot;{t.value.trim() || "export-button"}&quot;</code> to the element. It keeps working when the page is redesigned.
            </p>
          )}
          {t.by === "selector" &&
            (t.value.trim() && !isSelector(t.value) ? (
              <p className="pg-attr-error">That isn&apos;t a CSS selector.</p>
            ) : (
              <p className="pg-muted">The first element it finds that&apos;s showing. A change to the page can break it.</p>
            ))}
          {t.by === "text" && <p className="pg-muted">The whole text, in any capitals. It isn&apos;t found where the page is in another language.</p>}
          {note?.(i)}
        </div>
      ))}
      {targets.length < 3 && (
        <button type="button" className="pg-zoe-secondary pg-tooltip-add" onClick={() => onChange([...targets, { by: targets.some((t) => t.by === "selector") ? "text" : "selector", value: "" }])}>
          <Plus size={14} aria-hidden="true" /> Add another way to find it
        </button>
      )}
    </>
  );
}

/** O8b: what the builder on the customer's site adds beside an element's ways: choosing it there, and what's found. */
export type OnSite = { choose: React.ReactNode; note: (i: number) => React.ReactNode };

export function TooltipContent({ def, set, onSite }: { def: OutboundDefinition; set: (x: Partial<OutboundDefinition>) => void; onSite?: OnSite }) {
  const c = def.content;
  const targets = c.targets ?? [];
  const put = (x: Partial<OutboundContent>) => set({ content: { ...c, ...x } });
  const link = (x: Partial<{ label: string; url: string }>) => {
    const next = { label: c.action?.label ?? "", url: c.action?.url ?? "", ...x };
    put({ action: next.label || next.url ? next : null });
  };
  return (
    <>
      <label className="pg-settings-field">
        <span className="pg-settings-label">Title (optional)</span>
        <input maxLength={80} value={c.title ?? ""} onChange={(e) => put({ title: e.target.value })} />
      </label>
      <label className="pg-settings-field">
        <span className="pg-settings-label">Tooltip text</span>
        <textarea rows={2} maxLength={300} value={c.text} onChange={(e) => put({ text: e.target.value })} />
      </label>
      <div className="pg-settings-row">
        <label className="pg-settings-field">
          <span className="pg-settings-label">Link label (optional)</span>
          <input maxLength={40} value={c.action?.label ?? ""} onChange={(e) => link({ label: e.target.value })} />
        </label>
        <label className="pg-settings-field">
          <span className="pg-settings-label">Link address (https)</span>
          <input value={c.action?.url ?? ""} onChange={(e) => link({ url: e.target.value })} />
        </label>
      </div>

      <h4 className="pg-tooltip-head">Which element it&apos;s on</h4>
      {onSite?.choose}
      <Ways targets={targets} note={onSite?.note} onChange={(targets) => put({ targets })} />

      <div className="pg-settings-row">
        <label className="pg-settings-field">
          <span className="pg-settings-label">Opens</span>
          <select value={c.show ?? "hover"} onChange={(e) => put({ show: e.target.value as "hover" | "marker" })}>
            <option value="hover">When people point at the element</option>
            <option value="marker">From a small “?” beside it</option>
          </select>
        </label>
        <label className="pg-settings-field">
          <span className="pg-settings-label">Side</span>
          <select value={c.side ?? "auto"} onChange={(e) => put({ side: e.target.value as keyof typeof SIDES })}>
            {Object.entries(SIDES).map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {c.show !== "marker" && <p className="pg-muted pg-tooltip-note">On phones, and on an element that can&apos;t be reached by keyboard, people get the “?” instead.</p>}
      <TooltipPicture content={c} />
    </>
  );
}

/** What it looks like, on a stand-in element. */
function TooltipPicture({ content: c }: { content: OutboundContent }) {
  const side = !c.side || c.side === "auto" ? "top" : c.side;
  return (
    <figure className="pg-tooltip-picture" aria-label="Preview">
      <div data-side={side}>
        <div className="pg-tooltip-bubble">
          {c.title && <strong dir="auto">{c.title}</strong>}
          <span dir="auto">{c.text || "Your tooltip's text"}</span>
          {c.action?.label && <u dir="auto">{c.action.label}</u>}
        </div>
        <div className="pg-tooltip-element">
          <span>Your element</span>
          {c.show === "marker" && <b aria-hidden="true">?</b>}
        </div>
      </div>
      <figcaption className="pg-muted">On your site it&apos;s in the brand&apos;s colour.</figcaption>
    </figure>
  );
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;
/** Whether something is wrong with where it is. */
export const anchorBroken = (a: AnchorHealth | undefined) => a?.state === "never" || a?.state === "lost";
/** Whether people's pages have its element, in words. */
export function AnchorView({ anchor: a, live }: { anchor: AnchorHealth; live: boolean }) {
  const where = a.missingPage ? `, most recently on ${a.missingPage}` : "";
  const text =
    a.state === "waiting"
      ? live
        ? "Nobody has been on one of its pages yet, so Relay can't say whether its element is there."
        : "Once it's live, Relay says here whether its element is on your pages."
      : a.state === "never"
        ? `Its element hasn't been found: ${people(a.missing)} had a page without it${where}. Check how it's found, and its page rules.`
        : a.state === "lost"
          ? `Its element has gone missing. It was last found on ${day(a.lastFoundAt!)}; since then ${people(a.missing)} had a page without it${where}. The page may have changed.`
          : `Its element was found for ${people(a.found)}, last on ${day(a.lastFoundAt!)}.${a.missing ? ` Since then ${people(a.missing)} had a page without it${where}.` : ""}`;
  return (
    <p aria-label="Its element" className={anchorBroken(a) ? "pg-attr-error pg-tooltip-anchor" : "pg-muted pg-tooltip-anchor"}>
      {text}
    </p>
  );
}

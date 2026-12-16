import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

/**
 * The inbox's conversation list can be made wider or narrower, or folded away, like Intercom's
 * panels: drag the edge between the list and the conversation (past the narrowest width it folds
 * the list away; dragging back out brings it back at the width it had), or focus the edge and use the arrow keys (Shift
 * for bigger steps, Home and End for the limits) and Enter to fold or unfold it. A double-click puts
 * it back as it was at first. The choice is kept in this browser only, like the shell's other
 * choices; where storage is blocked it lasts for the visit. The conversation always keeps room to
 * be read beside it.
 */
export const LIST_WIDTH_KEY = "relay.agent.listWidth";
export const LIST_FOLDED_KEY = "relay.agent.listFolded";
export const LIST_WIDTH = { initial: 340, min: 260, max: 640 } as const;
/** The conversation never gets narrower than this because of the list. */
export const THREAD_MIN = 440;
/** Dragged this far below the narrowest width, the list folds away. */
export const FOLD_BELOW = LIST_WIDTH.min - 100;
const STEP = 16;
const BIG_STEP = 64;

/** A width within the limits; `room` is the list's and the conversation's widths together. */
export function clampListWidth(width: number, room = Number.POSITIVE_INFINITY) {
  const max = Math.max(LIST_WIDTH.min, Math.min(LIST_WIDTH.max, room - THREAD_MIN));
  return Math.round(Math.min(max, Math.max(LIST_WIDTH.min, width)));
}

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the choice lasts for this visit.
  }
}

type Shape = { width: number; folded: boolean };

export type ListWidth = {
  /** The width shown: 0 when folded, else the one chosen, narrowed while the conversation needs the room. */
  width: number;
  folded: boolean;
  /** The width chosen, which a folded list unfolds to. */
  chosen: number;
  /** The widest the list can be shown now. */
  max: number;
  /** Shows a shape while it's being dragged, without keeping it. */
  preview(shape: Shape): void;
  /** Shows and keeps a shape. */
  commit(shape: Shape): void;
  reset(): void;
  /** Tells the list how much room it shares with the conversation (theirs together). */
  fit(room: number): void;
  /** For the row that holds the list: the list reads `--pg-list-width`. */
  style: CSSProperties;
};

export function useListWidth(): ListWidth {
  const [chosen, setChosen] = useState<number>(LIST_WIDTH.initial);
  const [folded, setFolded] = useState(false);
  const [room, setRoom] = useState(Number.POSITIVE_INFINITY);
  // Read after mounting, so the server's page and the first render agree.
  useEffect(() => {
    const saved = Number(read(LIST_WIDTH_KEY));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read from localStorage after mounting, so the server's page and the first render agree
    if (Number.isFinite(saved) && saved > 0) setChosen(clampListWidth(saved));
    if (read(LIST_FOLDED_KEY) === "1") setFolded(true);
  }, []);
  const preview = useCallback((shape: Shape) => {
    setFolded(shape.folded);
    if (!shape.folded) setChosen(shape.width);
  }, []);
  const commit = useCallback((shape: Shape) => {
    preview(shape);
    write(LIST_FOLDED_KEY, shape.folded ? "1" : null);
    if (!shape.folded) write(LIST_WIDTH_KEY, String(shape.width));
  }, [preview]);
  const reset = useCallback(() => {
    setChosen(LIST_WIDTH.initial);
    setFolded(false);
    write(LIST_WIDTH_KEY, null);
    write(LIST_FOLDED_KEY, null);
  }, []);
  const width = folded ? 0 : clampListWidth(chosen, room);
  return {
    width,
    folded,
    chosen,
    max: clampListWidth(LIST_WIDTH.max, room),
    preview,
    commit,
    reset,
    fit: setRoom,
    style: { "--pg-list-width": `${width}px` } as CSSProperties,
  };
}

/** The list's width plus the conversation's, as drawn now: what the two share. */
function roomOf(edge: HTMLElement) {
  const list = edge.parentElement?.querySelector(":scope > .pg-list");
  const thread = edge.nextElementSibling;
  if (!list || !thread) return Number.POSITIVE_INFINITY;
  return list.getBoundingClientRect().width + thread.getBoundingClientRect().width;
}

/** A side menu's width (`.pg-sidemenu-slot` in agent/inbox.css), until it has been measured. */
export const SIDE_MENU_WIDTH = 244;
/** The details panel's width (`.pg-context` in agent/inbox.css), until it has been measured. */
export const DETAILS_WIDTH = 320;

/**
 * Which panels can stand beside the conversation and still leave it THREAD_MIN. `thread` and `list`
 * are their widths now; `menuNow` and `detailsNow` the room the menu and the details panel take now
 * (0 when put away); `menu` and `details` the room each takes when shown, its gap included. The list
 * counts only above its narrowest, because it gives way first (clampListWidth); a folded list counts
 * nothing. Then the menu gives way, then the details panel; the details panel is judged whether or
 * not it's open (so opening it never finds no room), and counts against the menu only when it's open
 * and has room. The answer depends on the window, never on what's shown, so it can't flicker.
 */
export function roomForPanels({
  thread,
  list,
  menuNow,
  menu,
  detailsNow,
  details,
  detailsOpen,
}: {
  thread: number;
  list: number;
  menuNow: number;
  menu: number;
  detailsNow: number;
  details: number;
  detailsOpen: boolean;
}) {
  const free = thread + Math.max(0, list - LIST_WIDTH.min) + menuNow + detailsNow;
  const detailsRoom = free - details >= THREAD_MIN;
  const beside = detailsOpen && detailsRoom ? details : 0;
  // A menu lying over the page (menu 0) takes no room, so it never has to give way.
  return { menu: menu === 0 || free - beside - menu >= THREAD_MIN, details: detailsRoom };
}

/**
 * Watches the inbox's row of panels (give `ref` to `.pg-inbox-panels`) and says whether its side
 * menu and the details panel have room beside the conversation (`detailsOpen`: the teammate has the
 * details panel open on a conversation). What gives way so the conversation keeps THREAD_MIN, in
 * order: a wide list narrows to its narrowest; then the menu is put away for the time being; then
 * the details panel, which is shown over the conversation when asked for. No choice is changed: each
 * comes back when there's room. A menu or details panel lying over the page takes no room.
 */
export function usePanelRoom(detailsOpen: boolean) {
  const [row, ref] = useState<HTMLElement | null>(null);
  const [room, setRoom] = useState({ menu: true, details: true });
  const menuWidth = useRef(SIDE_MENU_WIDTH);
  const detailsWidth = useRef(DETAILS_WIDTH);
  const open = useRef(detailsOpen);
  const measure = useRef(() => {});
  useEffect(() => {
    const thread = row?.querySelector(":scope > .pg-thread");
    if (!row || !thread || typeof ResizeObserver === "undefined") return;
    measure.current = () => {
      const width = (selector: string) =>
        row.querySelector(`:scope > ${selector}`)?.getBoundingClientRect().width ?? 0;
      const gap = parseFloat(getComputedStyle(row).columnGap) || 0;
      const slot = row.querySelector(":scope > .pg-sidemenu-slot");
      const menuOver = !slot || getComputedStyle(slot).position === "absolute";
      const shown = menuOver ? 0 : slot.getBoundingClientRect().width;
      if (shown > 0) menuWidth.current = shown;
      const beside = width(".pg-context:not([data-over])");
      if (beside > 0) detailsWidth.current = beside;
      const next = roomForPanels({
        thread: thread.getBoundingClientRect().width,
        list: width(".pg-list"),
        menuNow: shown > 0 ? shown + gap : 0,
        menu: menuOver ? 0 : menuWidth.current + gap,
        detailsNow: beside > 0 ? beside + gap : 0,
        details: detailsWidth.current + gap,
        detailsOpen: open.current,
      });
      setRoom((was) => (was.menu === next.menu && was.details === next.details ? was : next));
    };
    const observer = new ResizeObserver(() => measure.current());
    observer.observe(thread);
    return () => {
      observer.disconnect();
      measure.current = () => {};
    };
  }, [row]);
  // Opening or closing the details panel changes what the menu must leave room for.
  useEffect(() => {
    open.current = detailsOpen;
    measure.current();
  }, [detailsOpen]);
  return { ref, ...room };
}

export function ListResizer({ state }: { state: ListWidth }) {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; start: number; room: number; was: Shape; latest: Shape } | null>(null);
  const [dragging, setDragging] = useState(false);
  const { fit } = state;

  // A narrower window, or the details panel opening, narrows the list for the time being (the
  // chosen width is kept and comes back when there's room again).
  useEffect(() => {
    const edge = handle.current;
    const thread = edge?.nextElementSibling;
    if (!edge || !thread || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => fit(roomOf(edge)));
    observer.observe(thread);
    return () => observer.disconnect();
  }, [fit]);

  // While dragging, the whole page shows the resize cursor and nothing gets selected.
  useEffect(() => {
    if (!dragging) return;
    document.documentElement.setAttribute("data-pg-resizing", "");
    return () => {
      document.documentElement.removeAttribute("data-pg-resizing");
    };
  }, [dragging]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // No capture (a pointer the browser no longer tracks): the drag still follows this element.
    }
    const was = { width: state.width, folded: state.folded };
    drag.current = { x: e.clientX, start: state.width, room: roomOf(e.currentTarget), was, latest: was };
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const raw = d.start + e.clientX - d.x;
    d.latest =
      raw < FOLD_BELOW
        ? { width: state.chosen, folded: true }
        : { width: clampListWidth(raw, d.room), folded: false };
    state.preview(d.latest);
  };
  const end = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setDragging(false);
    if (d.latest.folded !== d.was.folded || d.latest.width !== d.was.width) state.commit(d.latest);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const room = roomOf(e.currentTarget);
    const step = e.shiftKey ? BIG_STEP : STEP;
    let next: Shape | null = null;
    if (e.key === "Enter" || e.key === " ")
      next = state.folded
        ? { width: clampListWidth(state.chosen, room), folded: false }
        : { width: state.chosen, folded: true };
    else if (state.folded && e.key === "ArrowRight") next = { width: clampListWidth(state.chosen, room), folded: false };
    else if (!state.folded && e.key === "ArrowLeft" && state.width <= LIST_WIDTH.min)
      next = { width: state.width, folded: true };
    else if (!state.folded) {
      const width =
        e.key === "ArrowLeft" ? state.width - step
        : e.key === "ArrowRight" ? state.width + step
        : e.key === "Home" ? LIST_WIDTH.min
        : e.key === "End" ? LIST_WIDTH.max
        : null;
      if (width !== null) next = { width: clampListWidth(width, room), folded: false };
    }
    if (!next) return;
    e.preventDefault();
    state.commit(next);
  };

  return (
    <div
      ref={handle}
      className="pg-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={state.folded ? "Show the conversation list" : "Resize the conversation list"}
      aria-valuemin={0}
      aria-valuemax={state.max}
      aria-valuenow={state.width}
      aria-valuetext={state.folded ? "Folded away" : `${state.width} pixels wide`}
      tabIndex={0}
      title={
        state.folded
          ? "Drag out, or press Enter, to show the conversation list"
          : "Drag to resize, or further left to fold away · double-click to reset"
      }
      data-dragging={dragging ? "" : undefined}
      data-folded={state.folded ? "" : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={state.reset}
      onKeyDown={onKeyDown}
    >
      <span className="pg-resizer-grip" aria-hidden="true" />
    </div>
  );
}

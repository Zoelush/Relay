import { useCallback, useState } from "react";

/**
 * Undo and redo for a canvas (the workflow builder's and the series builder's): the draft, and what it
 * was. `turn` goes up with each undo and redo, for a field that keeps its own copy and must read again.
 */
export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
type HistoryState<T> = { past: T[]; present: T; future: T[]; group: string | null; at: number; turn: number };
const LIMIT = 100;

export function useHistory<T>(initial: T) {
  const [h, setH] = useState<HistoryState<T>>({ past: [], present: initial, future: [], group: null, at: 0, turn: 0 });
  /** A change. Typing into one field within a second is one step back (`group`). */
  const change = useCallback((next: T | ((d: T) => T), group: string | null = null) => {
    setH((s) => {
      const value = typeof next === "function" ? (next as (d: T) => T)(s.present) : next;
      if (same(value, s.present)) return s;
      const now = Date.now();
      if (group && group === s.group && now - s.at < 1000) return { ...s, present: value, at: now };
      return { past: [...s.past, s.present].slice(-LIMIT), present: value, future: [], group, at: now, turn: s.turn };
    });
  }, []);
  const undo = useCallback(
    () => setH((s) => (s.past.length ? { past: s.past.slice(0, -1), present: s.past[s.past.length - 1], future: [s.present, ...s.future], group: null, at: 0, turn: s.turn + 1 } : s)),
    [],
  );
  const redo = useCallback(
    () => setH((s) => (s.future.length ? { past: [...s.past, s.present], present: s.future[0], future: s.future.slice(1), group: null, at: 0, turn: s.turn + 1 } : s)),
    [],
  );
  /** What the server saved (tidied: trimmed names, step ids). Undo still reaches earlier changes. */
  const replace = useCallback((d: T) => setH((s) => ({ past: same(d, s.present) ? s.past : [...s.past, s.present].slice(-LIMIT), present: d, future: [], group: null, at: 0, turn: s.turn })), []);
  return { draft: h.present, change, undo, redo, replace, canUndo: h.past.length > 0, canRedo: h.future.length > 0, turn: h.turn };
}

"use client";
import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { CloudOff, RotateCw, SearchX } from "lucide-react";
import { message } from "./settings-ui";

/**
 * Phase 17 L2a (docs/LAUNCH_STEP3.md, decisions 14 to 18): the one way a screen says it has nothing
 * to show. Three kinds, each marked `data-empty` for the browser sweep (tests/browser/empty-states.spec.ts):
 *
 * - "new": nothing yet. What goes here, in a sentence, and the action that fills it.
 * - "none": a search or filter matched nothing (`NoMatches`), with a way to clear it.
 * - "failed": the load failed (`LoadFailed`), said plainly, with "Try again".
 *
 * The action is shown only to a teammate who may take it: pass `null` otherwise, never a disabled
 * button. `compact` is for a card, a side panel or a list inside a page; the full size is for a
 * screen whose whole body is empty.
 */
export type EmptyAction = { label: string; icon?: ComponentType<{ size?: number; "aria-hidden"?: boolean }> } & (
  | { onClick: () => void; href?: never }
  | { href: string; onClick?: never }
);

export function EmptyState({
  kind = "new",
  icon: Icon,
  title,
  children,
  action,
  compact,
  label,
}: {
  kind?: "new" | "none" | "failed";
  icon: ComponentType<{ size?: number; "aria-hidden"?: boolean }>;
  title: string;
  /** One sentence: what goes here, or what happened. */
  children?: ReactNode;
  /** What fills it, or `null` for a teammate who may not. */
  action?: EmptyAction | null;
  compact?: boolean;
  /** The region's name, when it isn't the title (a screen reader hears it first). */
  label?: string;
}) {
  const A = action?.icon;
  return (
    <div
      className={"pg-empty-state" + (compact ? " compact" : "")}
      data-empty={kind}
      // A failure is announced; "nothing yet" is a named group a screen reader finds, not news.
      role={kind === "failed" ? "alert" : "group"}
      aria-label={label ?? title}
    >
      <span className="pg-empty-state-icon" aria-hidden="true">
        <Icon size={compact ? 18 : 22} aria-hidden />
      </span>
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {action &&
        (action.href ? (
          <a className="pg-empty-state-action" href={action.href}>
            {A && <A size={14} aria-hidden />} {action.label}
          </a>
        ) : (
          <button type="button" className="pg-empty-state-action" onClick={action.onClick}>
            {A && <A size={14} aria-hidden />} {action.label}
          </button>
        ))}
    </div>
  );
}

/** A search or filter that matched nothing: say so, and offer to clear it. */
export function NoMatches({
  what,
  title,
  children = "Try other words, or fewer filters.",
  onClear,
  clearLabel = "Clear search",
  compact,
}: {
  /** The plural of what was searched ("conversations"). */
  what: string;
  /** Instead of "No {what} match", for a view rather than a search ("No live messages"). */
  title?: string;
  children?: ReactNode;
  onClear?: (() => void) | null;
  clearLabel?: string;
  compact?: boolean;
}) {
  return (
    <EmptyState kind="none" icon={SearchX} title={title ?? `No ${what} match`} action={onClear ? { label: clearLabel, onClick: onClear } : null} compact={compact}>
      {children}
    </EmptyState>
  );
}

/** A load that failed: the reason in plain words (never a raw error), and "Try again". */
export function LoadFailed({ what, error, onRetry, compact }: { what: string; error: unknown; onRetry: () => void; compact?: boolean }) {
  return (
    <EmptyState kind="failed" icon={CloudOff} title={`Couldn't load ${what}`} action={{ label: "Try again", icon: RotateCw, onClick: onRetry }} compact={compact}>
      {typeof error === "string" ? error : message(error, "Something went wrong. Try again in a moment.")}
    </EmptyState>
  );
}

/**
 * Loads once and again on `retry` (or when `deps` change), keeping the last good data while it
 * reloads. A load that fails sets `error`; `api()` gives up on a read after 20 seconds, so nothing
 * waits for ever. A load overtaken by a newer one is ignored.
 */
export function useLoad<T>(load: () => Promise<T>, deps: readonly unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [round, setRound] = useState(0);
  const asked = useRef(0);
  const run = useRef(load);
  useEffect(() => {
    run.current = load;
  });
  useEffect(() => {
    const n = ++asked.current;
    run
      .current()
      .then((d) => {
        if (n !== asked.current) return;
        setData(d);
        setError(null);
      })
      .catch((e) => n === asked.current && setError(e ?? new Error()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [round, ...deps]);
  const retry = useCallback(() => {
    setError(null);
    setRound((r) => r + 1);
  }, []);
  return { data, setData, error, retry, loading: data === null && error === null };
}

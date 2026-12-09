import type { ReactNode } from "react";

/**
 * Phase 17 L2c (docs/LAUNCH_STEP5.md): what a customer sees where a list is empty, matches nothing or
 * couldn't load, in the messenger and the portal. The same three kinds as the teammates'
 * `agent/empty.tsx` (`data-empty` new, none and failed): new and none are `group`s named by their
 * title, failed is an `alert` with a way to load again. Its own small component because these are
 * separate bundles, in the brand's colours and the customer's language.
 */
export function Empty({
  kind,
  title,
  children,
  action,
}: {
  kind: "new" | "none";
  title: string;
  children?: ReactNode;
  /** Only where nothing else on the screen does the same (decision 21). */
  action?: { label: string; href: string };
}) {
  return (
    <div role="group" aria-label={title} data-empty={kind} className="empty-state">
      <strong className="empty-state-title">{title}</strong>
      {children && <p>{children}</p>}
      {action && (
        <a className="empty-state-action" href={action.href}>
          {action.label}
        </a>
      )}
    </div>
  );
}

/** A load that failed: what couldn't load, the reason, and "Try again", which loads it again. */
export function Failed({
  title,
  error,
  retry,
  onRetry,
}: {
  title: string;
  error: string;
  /** The button's words, in the customer's language. */
  retry: string;
  onRetry: () => void;
}) {
  return (
    <div role="alert" aria-label={title} data-empty="failed" className="empty-state failed">
      <strong className="empty-state-title">{title}</strong>
      {error && <p>{error}</p>}
      <button type="button" className="empty-state-action" onClick={onRetry}>
        {retry}
      </button>
    </div>
  );
}

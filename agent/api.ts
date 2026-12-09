export class InboxError extends Error {
  constructor(
    message: string,
    public status: number,
    public code: string,
    /** The full response body, for errors that carry data (a draft conflict's other version). */
    public data?: unknown,
  ) {
    super(message);
  }
}
/**
 * The paired test workspace (docs/TEST_WORKSPACE_PLAN.md): which of the pair this browser works
 * in. Kept per browser, sent with every request, and checked by the server, which refuses a
 * workspace that isn't this one's test pair or where this teammate has no role.
 */
const WORKSPACE_KEY = "relay.workspace";
export function chosenWorkspace() {
  try {
    return localStorage.getItem(WORKSPACE_KEY) ?? "";
  } catch {
    return "";
  }
}
export function chooseWorkspace(id: string) {
  try {
    if (id) localStorage.setItem(WORKSPACE_KEY, id);
    else localStorage.removeItem(WORKSPACE_KEY);
  } catch {
    /* a browser that forbids storage simply stays in production */
  }
}

/**
 * Phase 17 L2a: how long a read may take before it's given up and said to have failed, so no page
 * waits on a spinner for ever. Writes aren't timed out: one may already have happened.
 */
export const READ_TIMEOUT_MS = 20_000;
/** Phase 17 L2a: the plain words for a request that never got Relay's answer. */
export const UNREACHABLE = "Relay can't be reached. Check your connection, then try again.";
export const TOO_SLOW = "Relay took too long to answer. Try again in a moment.";
export const UNAVAILABLE = "Relay is unavailable just now. Try again in a moment.";

export async function api<T>(
  path: string,
  body?: unknown,
  key = crypto.randomUUID(),
  /** keepalive: the browser completes the request even if the page unloads. */
  options: { keepalive?: boolean } = {},
): Promise<T> {
  const read = body === undefined;
  let r: Response;
  try {
    r = await fetch("/api/agent/" + path, {
      keepalive: options.keepalive,
      method: read ? "GET" : "POST",
      credentials: "same-origin",
      headers: {
        ...(chosenWorkspace() ? { "x-relay-workspace": chosenWorkspace() } : {}),
        ...(read ? {} : { "content-type": "application/json", "idempotency-key": key }),
      },
      ...(read ? { signal: AbortSignal.timeout(READ_TIMEOUT_MS) } : { body: JSON.stringify(body) }),
    });
  } catch (e) {
    // Never the browser's own words ("Failed to fetch", "signal timed out").
    const slow = e instanceof DOMException && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new InboxError(slow ? TOO_SLOW : UNREACHABLE, 0, slow ? "TIMEOUT" : "UNREACHABLE");
  }
  let data: T & { error?: { message?: string; code?: string } };
  try {
    data = (await r.json()) as typeof data;
  } catch {
    // Something between the browser and Relay answered (a proxy's error page), not Relay.
    throw new InboxError(UNAVAILABLE, r.status, "UNAVAILABLE");
  }
  // Phase 16 C3a: a Relay session that ended (signed out elsewhere, revoked, or over its limits).
  if (r.status === 401 && data.error?.code === "SIGNED_OUT" && typeof window !== "undefined" && window.location.pathname !== "/signin")
    window.location.assign("/signin?next=" + encodeURIComponent(window.location.pathname + window.location.hash));
  if (!r.ok)
    throw new InboxError(
      data.error?.message ?? UNAVAILABLE,
      r.status,
      data.error?.code ?? "UNAVAILABLE",
      data,
    );
  return data;
}

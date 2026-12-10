import { signStatus, SIGNATURE_HEADER, type Incident, type IncidentPost } from "../lib/status";

/**
 * Phase 17 L3a (docs/LAUNCH_STEP6.md): talking to the status Worker, signed. Used by the sweep's push
 * (`server/status.ts`), `/ops` and `npm run status:post`, which runs when Relay is down, so this
 * imports nothing of Relay's.
 */
export type StatusEnvironment = {
  /** The status Worker's origin (`RELAY_STATUS_ORIGIN`). */
  origin: string;
  /** Shared with the status Worker (`RELAY_STATUS_SECRET`), at least 32 characters. */
  secret: string;
  /** Tests give their own. */
  fetch?: typeof fetch;
};
const TIMEOUT_MS = 5000;

/** A signed write to the status Worker. Throws with the Worker's own words when it refuses. */
export async function sendToStatus<T>(env: StatusEnvironment, path: string, payload: unknown, now = Date.now()): Promise<T> {
  const body = JSON.stringify(payload);
  const r = await (env.fetch ?? fetch)(env.origin.replace(/\/+$/, "") + path, {
    method: "POST",
    headers: { "content-type": "application/json", [SIGNATURE_HEADER]: await signStatus(env.secret, body, now) },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const data = (await r.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!r.ok) throw new StatusRefused(data.error?.message ?? `The status page answered ${r.status}.`, r.status);
  return data;
}
export class StatusRefused extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Posts an incident or an update; the status Worker answers with the incident as kept. */
export const postIncident = (env: StatusEnvironment, post: IncidentPost, now = Date.now()) =>
  sendToStatus<{ incident: Incident }>(env, post.incident ? `/v1/incidents/${post.incident}` : "/v1/incidents", post, now);

/** The incidents the page shows (public), for `/ops` to list the open ones. */
export async function readIncidents(env: StatusEnvironment) {
  const r = await (env.fetch ?? fetch)(env.origin.replace(/\/+$/, "") + "/v1/incidents.json", { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) throw new StatusRefused(`The status page answered ${r.status}.`, r.status);
  return ((await r.json()) as { incidents: Incident[] }).incidents;
}

/**
 * Phase 17 L3a (docs/LAUNCH_STEP6.md; docs/LAUNCH_PLAN.md, decisions 25 to 29): what the public status
 * page shows and how Relay and the status Worker talk. Shared by both, so it imports nothing.
 *
 * - Relay's sweep pushes a **snapshot** once a minute: each part's state and 90 days of verdicts,
 *   never a figure or a workspace id.
 * - Staff post **incidents** from `/ops` (or `npm run status:post` when Relay is down). The status
 *   Worker keeps them itself.
 * - Every write to the status Worker is signed with the shared secret (`RELAY_STATUS_SECRET`) over its
 *   time and body, and is refused after five minutes.
 */

/** The parts of Relay the page shows, and the objectives (`server/ops-rules.ts`) each depends on. */
export const PARTS = [
  { id: "messenger", name: "Messenger", objectives: ["available", "message"] },
  { id: "inbox", name: "Inbox", objectives: ["available", "inbox"] },
  { id: "live", name: "Live updates", objectives: ["live"] },
  { id: "zoe", name: "Zoe, the AI agent", objectives: ["zoe"] },
] as const;
export type PartId = (typeof PARTS)[number]["id"];
export const PART_IDS = PARTS.map((p) => p.id) as PartId[];

export type PartState = "operational" | "degraded" | "outage";
/** A day's verdict for a part: its objectives met, missed, or no traffic to judge. */
export type DayVerdict = "met" | "missed" | "none";
export const DAYS = 90;

export type Snapshot = {
  v: 1;
  /** When Relay worked it out (ISO). */
  at: string;
  parts: Record<PartId, PartState>;
  /** Oldest first, today last: `date` is the UTC day (YYYY-MM-DD). */
  days: { date: string; parts: Record<PartId, DayVerdict> }[];
};

export const INCIDENT_STATES = ["investigating", "identified", "monitoring", "resolved"] as const;
export type IncidentState = (typeof INCIDENT_STATES)[number];
export const INCIDENT_STATE_WORDS: Record<IncidentState, string> = {
  investigating: "Investigating",
  identified: "Identified",
  monitoring: "Monitoring",
  resolved: "Resolved",
};
/** What an incident says about a part, which wins over its measured state until it's resolved. */
export type Impact = Partial<Record<PartId, Exclude<PartState, "operational">>>;
export type IncidentUpdate = { id: string; at: string; state: IncidentState; message: string };
export type Incident = {
  id: string;
  title: string;
  impact: Impact;
  createdAt: string;
  resolvedAt: string | null;
  /** Oldest first. */
  updates: IncidentUpdate[];
};

/** A new incident, or an update to one (`incident`), as `/ops` and `status:post` send it. */
export type IncidentPost = {
  /** The idempotency key: the same post sent twice is kept once. */
  key: string;
  incident?: string;
  title?: string;
  state: IncidentState;
  message: string;
  impact?: Impact;
};

export const TITLE_MAX = 120;
export const MESSAGE_MAX = 2000;
const KEY = /^[A-Za-z0-9_-]{8,80}$/;
const ID = /^inc_[A-Za-z0-9]{12,40}$/;

/** Why a post can't be kept, in words, or null. */
export function postProblem(p: unknown): string | null {
  if (!p || typeof p !== "object") return "Send an incident.";
  const o = p as Record<string, unknown>;
  if (typeof o.key !== "string" || !KEY.test(o.key)) return "The post needs an idempotency key.";
  if (o.incident !== undefined && (typeof o.incident !== "string" || !ID.test(o.incident))) return "That isn't an incident's id.";
  if (o.incident === undefined) {
    if (typeof o.title !== "string" || !o.title.trim()) return "Give the incident a title.";
  }
  if (o.title !== undefined && (typeof o.title !== "string" || o.title.trim().length > TITLE_MAX)) return `Keep the title to ${TITLE_MAX} characters.`;
  if (!INCIDENT_STATES.includes(o.state as IncidentState)) return "Choose investigating, identified, monitoring or resolved.";
  if (typeof o.message !== "string" || !o.message.trim()) return "Say what's happening.";
  if (o.message.trim().length > MESSAGE_MAX) return `Keep the message to ${MESSAGE_MAX} characters.`;
  if (o.impact !== undefined) {
    if (!o.impact || typeof o.impact !== "object" || Array.isArray(o.impact)) return "Say which parts are affected.";
    for (const [part, state] of Object.entries(o.impact)) {
      if (!PART_IDS.includes(part as PartId)) return `There's no part called “${part}”.`;
      if (state !== "degraded" && state !== "outage") return "A part is degraded or has an outage.";
    }
  }
  return null;
}

/** Why a snapshot can't be kept, or null. */
export function snapshotProblem(s: unknown): string | null {
  if (!s || typeof s !== "object") return "Send a snapshot.";
  const o = s as Record<string, unknown>;
  if (o.v !== 1 || typeof o.at !== "string" || Number.isNaN(Date.parse(o.at))) return "That isn't a snapshot.";
  const parts = o.parts as Record<string, unknown> | undefined;
  if (!parts || PART_IDS.some((p) => !["operational", "degraded", "outage"].includes(parts[p] as string)) || Object.keys(parts).length !== PART_IDS.length)
    return "A snapshot gives every part's state.";
  if (!Array.isArray(o.days) || o.days.length > DAYS) return `A snapshot gives at most ${DAYS} days.`;
  for (const d of o.days as { date?: unknown; parts?: Record<string, unknown> }[]) {
    if (typeof d?.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d.date) || !d.parts) return "A day has a date and every part's verdict.";
    if (PART_IDS.some((p) => !["met", "missed", "none"].includes(d.parts![p] as string)) || Object.keys(d.parts).length !== PART_IDS.length)
      return "A day has a date and every part's verdict.";
  }
  return null;
}

/* Signing --------------------------------------------------------------------------------------- */

export const SIGNATURE_HEADER = "x-relay-status-signature";
/** A signed write older or newer than this is refused. */
export const SIGNATURE_WINDOW_MS = 5 * 60_000;
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function mac(secret: string, text: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text)));
}
/** The header value for `body`, sent at `now`. */
export async function signStatus(secret: string, body: string, now = Date.now()) {
  const t = Math.floor(now / 1000);
  return `t=${t},v1=${await mac(secret, `${t}.${body}`)}`;
}
/** Whether `header` signs `body` with `secret`, within the window. Compared in constant time. */
export async function verifyStatus(secret: string, body: string, header: string | null, now = Date.now()) {
  if (!secret || secret.length < 32 || !header) return false;
  const m = /^t=(\d{1,12}),v1=([a-f0-9]{64})$/.exec(header);
  if (!m) return false;
  if (Math.abs(now - Number(m[1]) * 1000) > SIGNATURE_WINDOW_MS) return false;
  const want = await mac(secret, `${m[1]}.${body}`);
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ m[2].charCodeAt(i);
  return diff === 0;
}

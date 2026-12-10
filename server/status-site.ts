import {
  DAYS,
  INCIDENT_STATE_WORDS,
  PARTS,
  postProblem,
  SIGNATURE_HEADER,
  snapshotProblem,
  verifyStatus,
  type DayVerdict,
  type Incident,
  type IncidentPost,
  type PartId,
  type PartState,
  type Snapshot,
} from "../lib/status";

/**
 * Phase 17 L3a (docs/LAUNCH_STEP6.md; docs/LAUNCH_PLAN.md, decisions 25 to 29): the status Worker,
 * on its own host so it doesn't go down with Relay (`workers/status.ts`; locally a loopback server).
 *
 * - `GET /` is the page: each part's state and 90 days of bars, open incidents and past ones. No
 *   script, one stylesheet hashed into the CSP, and it reloads every minute.
 * - `GET /feed.atom` is the feed of incidents' updates (decision 28); `GET /v1/incidents.json` the
 *   same incidents for `/ops`. Nothing else is read, and nobody is kept: no subscriber, no address.
 * - `POST /v1/snapshot` (Relay's sweep, each minute) and `POST /v1/incidents[/<id>]` (`/ops` and
 *   `npm run status:post`) are signed with the shared secret (`lib/status.ts`). A snapshot is kept
 *   only if newer than the one held; an incident's post is kept once per idempotency key.
 * - When snapshots stop arriving for `staleAfterMs`, the page says it can't see Relay's state
 *   (decision 3), rather than showing the last one as if it were current.
 */
export type StatusState = {
  snapshot: Snapshot | null;
  incidents: Incident[];
  /** Idempotency keys already kept, each with the incident it touched. */
  posts: Record<string, string>;
};
export interface StatusStore {
  read(): Promise<StatusState>;
  write(state: StatusState): Promise<void>;
}
export type StatusSiteEnvironment = {
  /** `RELAY_STATUS_SECRET`, shared with Relay. Without it nothing can be written. */
  secret: string;
  /** How long without a snapshot before the page says so (3 minutes unless a test asks). */
  staleAfterMs?: number;
  now?: () => number;
};
export const STALE_AFTER_MS = 3 * 60_000;
const BODY_LIMIT = 64 * 1024;
/** Incidents resolved longer ago than this are dropped (open ones are always kept). */
const KEEP_MS = DAYS * 86_400_000;

export const emptyState = (): StatusState => ({ snapshot: null, incidents: [], posts: {} });
/** In memory, for the local relay and tests. */
export function memoryStore(initial = emptyState()): StatusStore {
  let state = structuredClone(initial);
  return {
    read: async () => structuredClone(state),
    write: async (s) => {
      state = structuredClone(s);
    },
  };
}

// One change at a time per store: a read and its write never interleave with another's.
const queues = new WeakMap<StatusStore, Promise<unknown>>();
function serially<T>(store: StatusStore, work: () => Promise<T>) {
  const next = (queues.get(store) ?? Promise.resolve()).then(work, work);
  queues.set(
    store,
    next.catch(() => {}),
  );
  return next;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } });
const refuse = (status: number, code: string, message: string) => json({ error: { code, message } }, status);
const random = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"[b % 62]).join("");

/** Applies a post to the incidents; returns the incident as kept, or a refusal in words. */
export function applyPost(state: StatusState, post: IncidentPost, now: number): { incident: Incident } | { problem: string; status: number } {
  const known = state.posts[post.key];
  if (known) {
    const incident = state.incidents.find((i) => i.id === known);
    if (incident) return { incident };
  }
  const at = new Date(now).toISOString();
  const update = { id: random(12), at, state: post.state, message: post.message.trim() };
  let incident: Incident;
  if (post.incident) {
    const found = state.incidents.find((i) => i.id === post.incident);
    if (!found) return { problem: "There's no such incident.", status: 404 };
    incident = found;
    if (post.title?.trim()) incident.title = post.title.trim();
    if (post.impact) incident.impact = { ...post.impact };
    incident.updates.push(update);
  } else {
    incident = { id: `inc_${random(20)}`, title: post.title!.trim(), impact: { ...(post.impact ?? {}) }, createdAt: at, resolvedAt: null, updates: [update] };
    state.incidents.push(incident);
  }
  // Resolved, it affects nothing any more; a later update reopens it.
  if (post.state === "resolved") {
    incident.resolvedAt = at;
    incident.impact = {};
  } else incident.resolvedAt = null;
  state.posts[post.key] = incident.id;
  // Keep what's open and what was resolved in the last 90 days, and only their keys.
  state.incidents = state.incidents.filter((i) => !i.resolvedAt || now - Date.parse(i.resolvedAt) <= KEEP_MS);
  const ids = new Set(state.incidents.map((i) => i.id));
  state.posts = Object.fromEntries(Object.entries(state.posts).filter(([, id]) => ids.has(id)));
  return { incident };
}

/** What each part shows: an open incident's stated effect wins; otherwise what Relay measured, if current. */
export function shownStates(state: StatusState, now: number, staleAfterMs = STALE_AFTER_MS) {
  const stale = !state.snapshot || now - Date.parse(state.snapshot.at) > staleAfterMs;
  const parts = {} as Record<PartId, PartState | "unknown">;
  for (const p of PARTS) {
    const stated = state.incidents
      .filter((i) => !i.resolvedAt)
      .map((i) => i.impact[p.id])
      .filter(Boolean) as Exclude<PartState, "operational">[];
    parts[p.id] = stated.includes("outage") ? "outage" : stated.includes("degraded") ? "degraded" : stale ? "unknown" : state.snapshot!.parts[p.id];
  }
  return { stale, parts };
}

/** The status Worker's routes. */
export async function handleStatus(req: Request, store: StatusStore, env: StatusSiteEnvironment): Promise<Response> {
  const url = new URL(req.url);
  const now = env.now?.() ?? Date.now();
  const route = `${req.method} ${url.pathname.replace(/\/+$/, "") || "/"}`;
  try {
    if (route === "GET /" || route === "HEAD /") return page(statusPage(await store.read(), now, env.staleAfterMs ?? STALE_AFTER_MS));
    if (route === "GET /feed.atom")
      return new Response(feed(await store.read(), url.origin), {
        headers: { "content-type": "application/atom+xml; charset=utf-8", "cache-control": "public, max-age=30", "x-content-type-options": "nosniff" },
      });
    if (route === "GET /v1/incidents.json") return json({ incidents: (await store.read()).incidents });
    if (req.method === "POST" && (url.pathname === "/v1/snapshot" || url.pathname === "/v1/incidents" || url.pathname.startsWith("/v1/incidents/"))) {
      const body = await req.text();
      if (body.length > BODY_LIMIT) return refuse(413, "TOO_LARGE", "That's too large.");
      if (!(await verifyStatus(env.secret, body, req.headers.get(SIGNATURE_HEADER), now))) return refuse(401, "SIGNATURE", "That isn't signed by Relay.");
      let payload: unknown;
      try {
        payload = JSON.parse(body);
      } catch {
        return refuse(400, "INVALID", "That isn't JSON.");
      }
      if (url.pathname === "/v1/snapshot") {
        const problem = snapshotProblem(payload);
        if (problem) return refuse(400, "INVALID", problem);
        const snapshot = payload as Snapshot;
        return serially(store, async () => {
          const state = await store.read();
          // An older snapshot (a retry arriving late) never replaces a newer one.
          if (state.snapshot && Date.parse(state.snapshot.at) >= Date.parse(snapshot.at)) return json({ kept: false });
          state.snapshot = snapshot;
          await store.write(state);
          return json({ kept: true });
        });
      }
      const id = url.pathname.slice("/v1/incidents/".length);
      const post = { ...(payload as IncidentPost), ...(url.pathname === "/v1/incidents" ? { incident: undefined } : { incident: id }) };
      const problem = postProblem(post);
      if (problem) return refuse(400, "INVALID", problem);
      return serially(store, async () => {
        const state = await store.read();
        const out = applyPost(state, post, now);
        if ("problem" in out) return refuse(out.status, "NOT_FOUND", out.problem);
        await store.write(state);
        return json({ incident: out.incident });
      });
    }
    return new Response("Not found.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  } catch {
    // Nothing about the failure reaches the visitor; the Worker's own logs have the request.
    return new Response("The status page is unavailable right now. Try again in a minute.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8", "retry-after": "30" } });
  }
}

/* The page ----------------------------------------------------------------------------------------- */

export const STATUS_STYLE = `
:root{color-scheme:light dark;--bg:#fff;--fg:#1d1d1f;--muted:#5b616b;--line:#d9dce1;--card:#f6f7f9;--ok:#1e6b3a;--warn:#8a5a00;--bad:#b3261e;--none:#c9ccd2;--bar-ok:#2f9e5b;--bar-bad:#d9534f}
@media (prefers-color-scheme:dark){:root{--bg:#121316;--fg:#e8e9ec;--muted:#a3a7ae;--line:#33363c;--card:#1b1d21;--ok:#7fd49b;--warn:#f2c46d;--bad:#ff8a80;--none:#454952;--bar-ok:#4cc27f;--bar-bad:#ff7b72}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:860px;margin:0 auto;padding:32px 20px 56px}h1{font-size:24px;margin:0 0 20px}h2{font-size:18px;margin:32px 0 10px}h3{font-size:16px;margin:0}
p{margin:6px 0}.muted{color:var(--muted)}a{color:inherit}
.summary{border:1px solid var(--line);border-radius:12px;padding:16px 20px;background:var(--card)}.summary strong{font-size:18px}
.operational{color:var(--ok)}.degraded{color:var(--warn)}.outage{color:var(--bad)}.unknown{color:var(--muted)}
.parts{list-style:none;margin:0;padding:0;border:1px solid var(--line);border-radius:12px}.parts>li{padding:14px 20px;border-top:1px solid var(--line)}.parts>li:first-child{border-top:0}
.part{display:flex;justify-content:space-between;gap:12px;align-items:baseline}
.bars{display:flex;gap:2px;list-style:none;margin:10px 0 4px;padding:0;height:28px}.bars li{flex:1;border-radius:2px;background:var(--none)}.bars .met{background:var(--bar-ok)}.bars .missed{background:var(--bar-bad)}
.scale{display:flex;justify-content:space-between;font-size:13px;margin:0}.narrow{display:none}.verdicts{font-size:13px;margin:2px 0 0}
@media (max-width:600px){.bars li:nth-last-child(n+31){display:none}.wide{display:none}.narrow{display:inline}}
.incident{border:1px solid var(--line);border-radius:12px;padding:14px 20px;margin-top:12px}.incident ol{list-style:none;margin:8px 0 0;padding:0}.incident ol li{margin-top:8px}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
footer{margin-top:40px;font-size:14px}
`;
let styleHash: string | null = null;
export async function statusCsp() {
  styleHash ??= btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(STATUS_STYLE)))));
  return `default-src 'none'; style-src 'sha256-${styleHash}'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;
}
async function page(html: string) {
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=15",
      "content-security-policy": await statusCsp(),
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    },
  });
}
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dateWords = (d: string) => `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`;
const when = (iso: string) => `<time datetime="${iso}">${dateWords(iso.slice(0, 10))}, ${iso.slice(11, 16)} UTC</time>`;
export const STATE_WORDS: Record<PartState | "unknown", string> = { operational: "Operational", degraded: "Degraded", outage: "Outage", unknown: "Unknown" };
const VERDICT_WORDS: Record<DayVerdict, string> = { met: "no problems", missed: "below its objectives", none: "no data" };

function incidentHtml(i: Incident, open: boolean) {
  const affected = PARTS.filter((p) => i.impact[p.id]).map((p) => `${esc(p.name)}: ${STATE_WORDS[i.impact[p.id]!].toLowerCase()}`);
  return `<article class="incident" id="${esc(i.id)}" aria-labelledby="${esc(i.id)}-title"><h3 id="${esc(i.id)}-title">${esc(i.title)}</h3>${
    open && affected.length ? `<p class="muted">Affects ${affected.join(", ")}.</p>` : ""
  }<ol>${[...i.updates]
    .reverse()
    .map((u) => `<li><strong>${INCIDENT_STATE_WORDS[u.state]}</strong> · ${when(u.at)}<p>${esc(u.message)}</p></li>`)
    .join("")}</ol></article>`;
}

export function statusPage(state: StatusState, now: number, staleAfterMs = STALE_AFTER_MS) {
  const { stale, parts } = shownStates(state, now, staleAfterMs);
  const states = Object.values(parts);
  const open = state.incidents.filter((i) => !i.resolvedAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const past = state.incidents
    .filter((i) => i.resolvedAt)
    .sort((a, b) => b.resolvedAt!.localeCompare(a.resolvedAt!))
    .slice(0, 20);
  const summary = stale
    ? `<strong class="unknown">We can't see Relay's state right now.</strong><p>${
        state.snapshot ? `Relay last reported at ${when(state.snapshot.at)}.` : "Relay hasn't reported yet."
      } This page may be out of date; any incident our team posts still shows below and in the feed.</p>`
    : states.includes("outage")
      ? '<strong class="outage">Part of Relay is down.</strong>'
      : states.includes("degraded")
        ? '<strong class="degraded">Part of Relay is degraded.</strong>'
        : '<strong class="operational">Relay is working normally.</strong>';
  const days = state.snapshot?.days ?? [];
  const partRows = PARTS.map((p) => {
    const verdicts = days.map((d) => d.parts[p.id]);
    const judged = verdicts.filter((v) => v !== "none").length;
    const met = verdicts.filter((v) => v === "met").length;
    return `<li><div class="part"><h3>${esc(p.name)}</h3><span class="${parts[p.id]}">${STATE_WORDS[parts[p.id]]}</span></div>${
      days.length
        ? `<ol class="bars" aria-label="${esc(p.name)}, the last ${days.length} days">${days
            .map((d) => `<li class="${d.parts[p.id]}" title="${dateWords(d.date)}: ${VERDICT_WORDS[d.parts[p.id]]}"><span class="sr">${dateWords(d.date)}: ${VERDICT_WORDS[d.parts[p.id]]}</span></li>`)
            .join("")}</ol><p class="scale muted"><span><span class="wide">${days.length} days ago</span><span class="narrow">${Math.min(30, days.length)} days ago</span></span><span>Today</span></p><p class="verdicts muted">${
              judged ? `Over ${days.length} days, it met its objectives on ${met} of the ${judged} days with traffic.` : `No traffic in the last ${days.length} days.`
            }</p>`
        : ""
    }</li>`;
  }).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="60"><title>Relay status</title><link rel="alternate" type="application/atom+xml" title="Relay status: incidents" href="/feed.atom"><style>${STATUS_STYLE}</style></head><body><main>
<h1>Relay status</h1>
<section class="summary" aria-label="Summary">${summary}</section>
${open.length ? `<section aria-labelledby="open-title"><h2 id="open-title">Open incidents</h2>${open.map((i) => incidentHtml(i, true)).join("")}</section>` : ""}
<section aria-labelledby="parts-title"><h2 id="parts-title">Parts of Relay</h2><ul class="parts">${partRows}</ul></section>
<section aria-labelledby="past-title"><h2 id="past-title">Past incidents</h2>${past.length ? past.map((i) => incidentHtml(i, false)).join("") : '<p class="muted">No incidents in the last 90 days.</p>'}</section>
<footer class="muted"><p>Times are in UTC. This page reloads every minute. <a href="/feed.atom">Follow incidents (Atom feed)</a></p></footer>
</main></body></html>`;
}

/** Each update of each incident, newest first: a reader sees every change of state. */
export function feed(state: StatusState, origin: string) {
  const x = esc;
  const entries = state.incidents
    .flatMap((i) => i.updates.map((u) => ({ i, u })))
    .sort((a, b) => b.u.at.localeCompare(a.u.at))
    .slice(0, 50);
  const updated = entries[0]?.u.at ?? state.snapshot?.at ?? new Date(0).toISOString();
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>Relay status: incidents</title><id>${x(origin)}/</id><link rel="alternate" href="${x(origin)}/"/><link rel="self" href="${x(origin)}/feed.atom"/><updated>${updated}</updated><author><name>Relay</name></author>${entries
    .map(
      ({ i, u }) =>
        `<entry><id>${x(origin)}/#${x(i.id)}-${x(u.id)}</id><title>${x(INCIDENT_STATE_WORDS[u.state])}: ${x(i.title)}</title><updated>${u.at}</updated><link rel="alternate" href="${x(origin)}/#${x(i.id)}"/><content type="text">${x(u.message)}</content></entry>`,
    )
    .join("")}</feed>
`;
}

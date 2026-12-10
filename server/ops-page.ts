import { alertWords, p95Bound, rate, type Counts } from "./ops-rules";
import type { OperationsView, OpsAlert } from "./ops";
import { INCIDENT_STATE_WORDS, INCIDENT_STATES, MESSAGE_MAX, PARTS, TITLE_MAX, type Impact, type Incident, type IncidentState } from "../lib/status";

/**
 * Phase 17 O2: the Operations page, rendered on the server. No script; one fixed stylesheet whose hash
 * is in the page's CSP. Counts, rates, timings and workspace ids only, never anyone's words or names.
 */
const STYLE = `
:root{color-scheme:light dark;--bg:#fff;--fg:#1d1d1f;--muted:#5f6368;--line:#d9dce1;--bad:#b3261e;--warn:#8a5a00;--ok:#1e6b3a;--card:#f6f7f9}
@media (prefers-color-scheme:dark){:root{--bg:#121316;--fg:#e8e9ec;--muted:#a3a7ae;--line:#33363c;--bad:#ff8a80;--warn:#f2c46d;--ok:#7fd49b;--card:#1b1d21}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:1080px;margin:0 auto;padding:24px 20px 48px}header{display:flex;flex-wrap:wrap;gap:12px;align-items:baseline;justify-content:space-between;border-bottom:1px solid var(--line);padding-bottom:12px}
h1{font-size:22px;margin:0}h2{font-size:17px;margin:28px 0 8px}p{margin:6px 0}.muted{color:var(--muted)}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}th{font-weight:600;color:var(--muted);font-size:13px}
.urgent{color:var(--bad);font-weight:600}.warning{color:var(--warn);font-weight:600}.good{color:var(--ok)}.spent{color:var(--bad);font-weight:600}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px 18px;margin-top:16px}
dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 18px;margin:0}dt{color:var(--muted)}dd{margin:0}
button,a.button{font:inherit;padding:7px 14px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--fg);cursor:pointer;text-decoration:none;display:inline-block}
a.primary{background:var(--fg);color:var(--bg);border-color:var(--fg)}[role=alert]{color:var(--bad)}code{font-size:13px}
form.post{display:grid;gap:10px;margin-top:12px}label{display:grid;gap:4px;font-size:14px}input,textarea,select{font:inherit;padding:7px 10px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--fg)}
textarea{min-height:80px}fieldset{border:1px solid var(--line);border-radius:8px;padding:8px 12px;display:flex;flex-wrap:wrap;gap:12px}legend{font-size:14px;color:var(--muted)}
`;
let cspHash: string | null = null;
export async function pageCsp() {
  cspHash ??= btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(STYLE)))));
  return `default-src 'none'; style-src 'sha256-${cspHash}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;
}
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const shell = (title: string, body: string, refresh = false) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">${
    refresh ? '<meta http-equiv="refresh" content="60">' : ""
  }<title>${esc(title)}</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
const pct = (n: number) => `${(n * 100).toFixed(n > 0 && n < 0.1 ? 2 : 1)}%`;
const count = (n: number) => Math.round(n).toLocaleString("en-GB");
const when = (iso: string) => `<time datetime="${iso}">${esc(new Date(iso).toISOString().replace("T", " ").slice(0, 16))} UTC</time>`;
/** "3 of 40 failed (7.5%)", or "No deliveries yet" when there were none. */
const ratio = (c: Counts, none: string) => (c.total ? `${count(c.bad)} of ${count(c.total)} failed (${pct(rate(c))})` : `No ${none} yet`);
const plural = (n: number, one: string, many: string) => `${count(n)} ${Math.round(n) === 1 ? one : many}`;

export function signInPage(p: { configured: boolean; message: string | null }) {
  return shell(
    "Relay operations — sign in",
    `<header><h1>Relay operations</h1></header>
     <div class="card"><p>For Relay's staff: the service objectives, their error budgets, business signals and alerts.</p>
     ${p.message ? `<p role="alert">${esc(p.message)}</p>` : ""}
     ${p.configured ? `<p><a class="button primary" href="/ops/signin">Sign in with your Relay staff account</a></p>` : `<p role="status">Staff sign-in isn't set up for this deployment.</p>`}</div>`,
  );
}
export function notFoundPage() {
  return shell("Not found", `<header><h1>Relay operations</h1></header><p>There's nothing here. <a href="/ops">Back to Operations</a></p>`);
}

function alertRows(alerts: OpsAlert[], resolved: boolean) {
  return `<table><thead><tr><th>Severity</th><th>Alert</th><th>Opened</th>${resolved ? "<th>Resolved</th>" : ""}</tr></thead><tbody>${alerts
    .map((a) => {
      const w = alertWords(a);
      return `<tr><td class="${a.severity}">${a.severity === "urgent" ? "Urgent" : "Warning"}</td><td><strong>${esc(w.title)}</strong><br><span class="muted">${esc(w.detail)}</span></td><td>${when(a.openedAt)}</td>${
        resolved ? `<td>${when(a.resolvedAt!)}</td>` : ""
      }</tr>`;
    })
    .join("")}</tbody></table>`;
}

/** Phase 17 L3a: the status page as `/ops` sees it, and what was just posted. */
export type StatusView = {
  configured: boolean;
  /** Null when the status page couldn't be read. */
  incidents: Incident[] | null;
  lastPushed: string | null;
  /** Origin of the public page, to link to. */
  origin: string | null;
  notice: string | null;
  error: string | null;
  /** What staff had typed, kept when a post was refused. */
  draft?: { incident?: string; title: string; message: string; state: IncidentState; impact: Impact };
  /** A fresh idempotency key for each form. */
  key: () => string;
};
function postForm(action: string, s: StatusView, incident: Incident | null) {
  const draft = s.draft && (s.draft.incident ?? null) === (incident?.id ?? null) ? s.draft : null;
  const impact = draft?.impact ?? incident?.impact ?? {};
  const state = draft?.state ?? (incident ? incident.updates[incident.updates.length - 1].state : "investigating");
  const prefix = incident ? `${incident.id}-` : "new-";
  return `<form class="post" method="post" action="${action}"><input type="hidden" name="key" value="${s.key()}">${
    incident ? "" : `<label for="${prefix}title">Title<input id="${prefix}title" name="title" maxlength="${TITLE_MAX}" required value="${esc(draft?.title ?? "")}"></label>`
  }<label for="${prefix}state">State<select id="${prefix}state" name="state">${INCIDENT_STATES.map((st) => `<option value="${st}"${st === state ? " selected" : ""}>${INCIDENT_STATE_WORDS[st]}</option>`).join("")}</select></label>
  <fieldset><legend>Affects</legend>${PARTS.map(
    (p) =>
      `<label for="${prefix}impact-${p.id}">${esc(p.name)}<select id="${prefix}impact-${p.id}" name="impact_${p.id}">${[
        ["", "Not affected"],
        ["degraded", "Degraded"],
        ["outage", "Outage"],
      ]
        .map(([v, w]) => `<option value="${v}"${(impact[p.id] ?? "") === v ? " selected" : ""}>${w}</option>`)
        .join("")}</select></label>`,
  ).join("")}</fieldset>
  <label for="${prefix}message">Message, shown publicly<textarea id="${prefix}message" name="message" maxlength="${MESSAGE_MAX}" required>${esc(draft?.message ?? "")}</textarea></label>
  <p><button type="submit">${incident ? "Post update" : "Post incident"}</button></p></form>`;
}
function statusSection(s: StatusView) {
  if (!s.configured) return `<section aria-labelledby="status"><h2 id="status">Status page</h2><p class="muted" role="status">The status page isn't set up for this deployment.</p></section>`;
  const open = (s.incidents ?? []).filter((i) => !i.resolvedAt);
  return `<section aria-labelledby="status"><h2 id="status">Status page</h2>
    ${s.notice ? `<p class="good" role="status">${esc(s.notice)}</p>` : ""}${s.error ? `<p role="alert">${esc(s.error)}</p>` : ""}
    <p class="muted">${s.origin ? `<a href="${esc(s.origin)}">The public page</a>. ` : ""}${
      s.lastPushed ? `It last took Relay's state at ${when(s.lastPushed)}.` : "It hasn't taken Relay's state yet."
    } What you post here is public, and kept by the status page itself.</p>
    ${s.incidents === null ? `<p role="alert">The status page couldn't be read just now, so its open incidents aren't listed. Posting may still work; if not, use <code>npm run status:post</code>.</p>` : ""}
    ${open
      .map(
        (i) =>
          `<div class="card" aria-label="${esc(i.title)}"><h3>${esc(i.title)}</h3><p class="muted">${INCIDENT_STATE_WORDS[i.updates[i.updates.length - 1].state]} since ${when(i.updates[i.updates.length - 1].at)}.</p>${postForm(`/ops/status/incidents/${esc(i.id)}`, s, i)}</div>`,
      )
      .join("")}
    <div class="card"><h3>Post a new incident</h3>${postForm("/ops/status/incidents", s, null)}</div></section>`;
}

export function operationsPage(v: OperationsView, email: string, status?: StatusView) {
  const objectives = v.objectives
    .map((o) => {
      const p95 = p95Bound(o.hour.total, o.hour.under);
      const allowed = o.month.total * o.budget;
      const left = allowed > 0 ? 1 - o.month.bad / allowed : null;
      const burn = (n: number) => `<span class="${n >= 14 ? "urgent" : n >= 6 ? "warning" : ""}">${n.toFixed(1)}×</span>`;
      return `<tr><th scope="row">${esc(o.name)}</th><td>${esc(o.target)}</td><td>${o.hour.total ? `${plural(o.hour.total, "event", "events")}, ${pct(rate(o.hour))} bad${
        p95 === null ? "" : p95 === Infinity ? ", p95 over 5 s" : `, p95 under ${p95 >= 1000 ? `${p95 / 1000} s` : `${p95} ms`}`
      }` : '<span class="muted">No traffic</span>'}</td><td>${o.hour.total ? `${burn(o.burn5)} / ${burn(o.burn60)}` : "—"}</td><td>${
        left === null ? '<span class="muted">—</span>' : left < 0 ? '<span class="spent">Spent</span>' : `<span class="${left < 0.25 ? "warning" : "good"}">${pct(left)} left</span>`
      }</td></tr>`;
    })
    .join("");
  const s = v.signals;
  const quarter = (sig: keyof typeof s) => s[sig]?.[15] ?? { total: 0, bad: 0 };
  const handover = quarter("handover");
  const usualHandover = v.usualHandover && v.usualHandover.total ? `; usually ${pct(rate(v.usualHandover))} at this hour` : "";
  const sends = quarter("outbound").total;
  return shell(
    "Relay operations",
    `<header><h1>Relay operations</h1><form method="post" action="/ops/signout"><span class="muted">Signed in as ${esc(email)}</span> <button type="submit">Sign out</button></form></header>
     <section aria-labelledby="open-alerts"><h2 id="open-alerts">Open alerts</h2>${v.open.length ? alertRows(v.open, false) : '<p class="good" role="status">No open alerts.</p>'}</section>
     ${status ? statusSection(status) : ""}
     <section aria-labelledby="objectives"><h2 id="objectives">Service objectives</h2>
       <table aria-labelledby="objectives"><thead><tr><th>Objective</th><th>Target</th><th>Last hour</th><th>Burn rate (5 min / 1 hour)</th><th>Error budget (30 days)</th></tr></thead><tbody>${objectives}</tbody></table>
       <p class="muted">A burn rate of 1× uses the month's error budget exactly; 14× over both an hour and 5 minutes is urgent, 6× over both 6 hours and 30 minutes a warning.</p></section>
     <section aria-labelledby="signals"><h2 id="signals">Signals, last 15 minutes</h2><div class="card"><dl>
       <dt>Channel deliveries</dt><dd>${ratio(quarter("delivery"), "deliveries")}</dd>
       <dt>Webhook attempts</dt><dd>${ratio(quarter("webhook"), "webhook attempts")}</dd>
       <dt>Zoe's handovers</dt><dd>${handover.total ? `${count(handover.bad)} of ${count(handover.total)} decisions handed to the team (${pct(rate(handover))})${usualHandover}` : "No decisions yet"}</dd>
       <dt>Outbound sends</dt><dd>${plural(sends, "message", "messages")} sent${v.usualOutbound ? `; usually about ${count(v.usualOutbound)} a quarter hour at this time` : ""}</dd>
     </dl></div>
     ${v.webhooks.length ? `<h3>Workspaces with failing webhooks</h3><table><thead><tr><th>Workspace</th><th>Failed</th></tr></thead><tbody>${v.webhooks.map((w) => `<tr><td><code>${esc(w.subject)}</code></td><td>${ratio(w, "attempts")}</td></tr>`).join("")}</tbody></table>` : ""}
     </section>
     <section aria-labelledby="resolved"><h2 id="resolved">Resolved in the last 7 days</h2>${v.recent.length ? alertRows(v.recent, true) : '<p class="muted">None.</p>'}</section>
     <p class="muted">Counts and timings only. As of ${when(v.generatedAt)}; ${
       status?.configured ? "reload the page to update it (it doesn't reload itself, so nothing you're typing is lost)." : "this page reloads every minute."
     }</p>`,
    !status?.configured,
  );
}

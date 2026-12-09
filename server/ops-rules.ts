/**
 * Phase 17 O2 (docs/OBSERVABILITY_PLAN.md, decision 12): what the Operations page measures and when
 * it alerts. Pure: given counts per window, which rules fire. `server/ops.ts` reads the counts and
 * keeps the alerts; the page and the emails use the words here.
 */

/** Every signal a minute row can hold. Requests are counted in memory; the rest come from records. */
export const SIGNALS = {
  request: "API requests (bad: answered 5xx)",
  message: "A customer's message sent (bad: 5xx or over 300 ms)",
  inbox: "The inbox's first screen (bad: 5xx or over 1 s)",
  live: "Live updates published (bad: over 1 s after the change)",
  zoe: "Zoe's replies started (bad: waited over 2 s)",
  delivery: "Channel deliveries finished (bad: failed)",
  webhook: "Webhook attempts (bad: failed)",
  handover: "Zoe's decisions (bad: handed to the team)",
  outbound: "Outbound messages sent",
  outbound_waiting: "Outbound entries overdue by 15 minutes (a gauge)",
} as const;
export type Signal = keyof typeof SIGNALS;

/** The service objectives (docs/SCALE.md, decision 14), each as the share of events allowed to be bad. */
export const OBJECTIVES = [
  { id: "available", signal: "request", name: "The messenger and the inbox available", target: "99.9% of requests", budget: 0.001 },
  { id: "message", signal: "message", name: "A customer's message accepted", target: "p95 within 300 ms", budget: 0.05 },
  { id: "inbox", signal: "inbox", name: "The inbox's first screen", target: "p95 within 1 s", budget: 0.05 },
  { id: "live", signal: "live", name: "A live update delivered", target: "p95 within 1 s", budget: 0.05 },
  { id: "zoe", signal: "zoe", name: "Zoe's reply started", target: "p95 within 2 s", budget: 0.05 },
] as const satisfies readonly { id: string; signal: Signal; name: string; target: string; budget: number }[];
export type Objective = (typeof OBJECTIVES)[number];

/** Windows in minutes. */
export const WINDOWS = [5, 15, 30, 60, 360] as const;
export type Window = (typeof WINDOWS)[number];
export type Counts = { total: number; bad: number };
/** One signal for one subject ('' is the whole service): counts per window. */
export type Windowed = Record<Window, Counts>;

export const FAST = { burn: 14, long: 60, short: 5 } as const;
export const SLOW = { burn: 6, long: 360, short: 30 } as const;
export const THRESHOLDS = { delivery: 0.05, webhook: 0.25, handover: 2, outbound: 3 } as const;
export const MINIMUM_VOLUME = 20;
/** A handover rate counts as up only when it also rose by at least this much (2% to 4.1% isn't news). */
export const HANDOVER_FLOOR = 0.05;

export const burnRate = (c: Counts, budget: number) => (c.total > 0 ? c.bad / c.total / budget : 0);
export const rate = (c: Counts) => (c.total > 0 ? c.bad / c.total : 0);
const none: Counts = { total: 0, bad: 0 };
export const emptyWindows = (): Windowed => ({ 5: { ...none }, 15: { ...none }, 30: { ...none }, 60: { ...none }, 360: { ...none } });

export type Firing = { rule: string; subject: string; severity: "urgent" | "warning"; value: number; threshold: number; volume: number };
/** What the hour usually looks like, from the same hour of the 7 days before. */
export type Usual = { handover: Record<string, Counts>; outbound: Record<string, number> };
export type Inputs = {
  /** Service-wide, summed over subjects. */
  service: Partial<Record<Signal, Windowed>>;
  /** Per workspace, for the business signals. */
  workspaces: Partial<Record<"webhook" | "handover" | "outbound" | "outbound_waiting", Record<string, Windowed>>>;
  usual: Usual;
  minimumVolume?: number;
  /** Phase 17 L1b: sign-ups refused in the last hour because Relay's daily cap was reached. */
  signupsCapped?: { refused: number; cap: number };
};

/** Every rule that fires now. A rule not here is normal. */
export function evaluate(input: Inputs): Firing[] {
  const min = input.minimumVolume ?? MINIMUM_VOLUME;
  const out: Firing[] = [];
  // Objectives: multi-window burn rates, both windows over the line and enough events in the short one.
  for (const o of OBJECTIVES) {
    const w = input.service[o.signal];
    if (!w) continue;
    for (const [rule, r, severity] of [
      ["burn_fast", FAST, "urgent"],
      ["burn_slow", SLOW, "warning"],
    ] as const) {
      const long = burnRate(w[r.long], o.budget);
      const short = burnRate(w[r.short], o.budget);
      if (w[r.short].total >= min && long >= r.burn && short >= r.burn)
        out.push({ rule: `${rule}:${o.id}`, subject: "", severity, value: Math.min(long, short), threshold: r.burn, volume: w[r.long].total });
    }
  }
  // Channel delivery failures, service-wide.
  const d = input.service.delivery?.[15];
  if (d && d.total >= min && rate(d) > THRESHOLDS.delivery)
    out.push({ rule: "delivery_failures", subject: "", severity: "urgent", value: rate(d), threshold: THRESHOLDS.delivery, volume: d.total });
  // One workspace's webhook failures.
  for (const [w, c] of Object.entries(input.workspaces.webhook ?? {}))
    if (c[15].total >= min && rate(c[15]) > THRESHOLDS.webhook)
      out.push({ rule: "webhook_failures", subject: w, severity: "warning", value: rate(c[15]), threshold: THRESHOLDS.webhook, volume: c[15].total });
  // Zoe's handover rate against its usual for this hour.
  for (const [w, c] of Object.entries(input.workspaces.handover ?? {})) {
    const usual = input.usual.handover[w];
    if (!usual || usual.total < min || c[15].total < min) continue;
    const now = rate(c[15]);
    const before = rate(usual);
    if (now > THRESHOLDS.handover * before && now - before >= HANDOVER_FLOOR)
      out.push({ rule: "handover_spike", subject: w, severity: "warning", value: now, threshold: THRESHOLDS.handover * before, volume: c[15].total });
  }
  // Outbound sends: 3× the usual quarter hour, or none while entries are overdue.
  const sends = input.workspaces.outbound ?? {};
  for (const [w, c] of Object.entries(sends)) {
    const usual = input.usual.outbound[w] ?? 0;
    if (usual > 0 && c[15].total >= Math.max(min, THRESHOLDS.outbound * usual))
      out.push({ rule: "outbound_surge", subject: w, severity: "warning", value: c[15].total, threshold: THRESHOLDS.outbound * usual, volume: c[15].total });
  }
  for (const [w, c] of Object.entries(input.workspaces.outbound_waiting ?? {})) {
    // A gauge: the latest minute's value is the one that counts (`total` holds it over 5 minutes' rows).
    const waiting = c[5].total;
    if (waiting > 0 && (sends[w]?.[15].total ?? 0) === 0)
      out.push({ rule: "outbound_stalled", subject: w, severity: "warning", value: 0, threshold: 0, volume: waiting });
  }
  // Phase 17 L1b: sign-up has reached its daily cap and is turning people away.
  const capped = input.signupsCapped;
  if (capped && capped.refused > 0) out.push({ rule: "signup_cap", subject: "", severity: "warning", value: capped.refused, threshold: capped.cap, volume: capped.refused });
  return out;
}

/** An alert in words, for the page and the email. Counts, rates and workspace ids only. */
export function alertWords(a: { rule: string; subject: string; value: number; threshold: number; volume: number }) {
  const pct = (n: number) => `${(n * 100).toFixed(n < 0.1 ? 1 : 0)}%`;
  const where = a.subject ? ` in workspace ${a.subject}` : "";
  const [kind, id] = a.rule.split(":");
  const objective = OBJECTIVES.find((o) => o.id === id);
  if ((kind === "burn_fast" || kind === "burn_slow") && objective) {
    const r = kind === "burn_fast" ? FAST : SLOW;
    const hours = (m: number) => (m >= 60 ? `${m / 60} hour${m === 60 ? "" : "s"}` : `${m} minutes`);
    return {
      title: `${objective.name}: error budget burning ${a.value.toFixed(1)}× too fast`,
      detail: `Over both the last ${hours(r.long)} and ${hours(r.short)}, bad events used the budget at least ${a.threshold}× faster than ${objective.target} allows (${a.volume} events in the longer window).`,
    };
  }
  if (kind === "delivery_failures")
    return { title: `Channel deliveries failing: ${pct(a.value)}`, detail: `${pct(a.value)} of ${a.volume} deliveries in the last 15 minutes failed (the line is ${pct(a.threshold)}).` };
  if (kind === "webhook_failures")
    return { title: `Webhooks failing${where}: ${pct(a.value)}`, detail: `${pct(a.value)} of ${a.volume} webhook attempts${where} failed in the last 15 minutes (the line is ${pct(a.threshold)}).` };
  if (kind === "handover_spike")
    return {
      title: `Zoe handing over more${where}: ${pct(a.value)}`,
      detail: `Zoe handed ${pct(a.value)} of ${a.volume} conversations to the team in the last 15 minutes, more than twice her usual for this hour (the line is ${pct(a.threshold)}).`,
    };
  if (kind === "outbound_surge")
    return {
      title: `Outbound sending far above usual${where}`,
      detail: `${a.value} outbound messages were sent${where} in the last 15 minutes, against a line of ${Math.round(a.threshold)} (3× the usual quarter hour at this time).`,
    };
  if (kind === "outbound_stalled")
    return { title: `Outbound sending stalled${where}`, detail: `${a.volume} outbound entries${where} are overdue by more than 15 minutes, and nothing was sent in the last 15 minutes.` };
  if (kind === "signup_cap")
    return {
      title: "Sign-up has reached its daily cap",
      detail: `${a.threshold} workspaces were made by sign-up in the last 24 hours, so ${a.volume} sign-up${a.volume === 1 ? " was" : "s were"} turned away in the last hour and told to try tomorrow. If this is real demand, raise RELAY_SIGNUP_DAILY_CAP. If it isn't, look at where the sign-ups come from.`,
    };
  return { title: a.rule + where, detail: "" };
}

/** The latency buckets' bounds (cumulative columns `under_<ms>`); p95 is told as the first bound that holds it. */
export const BUCKETS = [100, 300, 1000, 2000, 5000] as const;
export type Buckets = Record<(typeof BUCKETS)[number], number>;
export function p95Bound(total: number, under: Buckets) {
  if (!total) return null;
  for (const b of BUCKETS) if (under[b] >= 0.95 * total) return b;
  return Infinity;
}

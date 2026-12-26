import { segmentProblems, type SegmentDefinition } from "./segments";
import { questionProblems, SCALE, type SurveyQuestion } from "./survey";
import { isEmailVariable, normalizeDoc, plainText, type RichBlock, type RichDoc, type RichInline } from "./rich-doc";

/**
 * Outbound messages (phase 13, step O2; docs/OUTBOUND_STEP2.md): what a message is, checked here
 * once for the server and (from O3) the editor. A message is versioned; a contact who entered one
 * stays on its version.
 *
 * - **Audience:** a segment (predefined or saved) and rules (`lib/segments.ts`), evaluated when
 *   the contact is chosen; send-time rules (page, device, locale, an open conversation) when the
 *   messenger asks for what's due.
 * - **Delivery:** `once` (the audience when it goes live, fixed), `ongoing` (whoever matches, when
 *   they first match), `event` (an event, after a delay), `recurring` (daily or weekly, at a time).
 * - **Re-entry:** `once` ever, once a `period` of N days, or `every` time (which needs a cap).
 * - **Caps, quiet hours, subscription:** the workspace's cap across all outbound, the message's
 *   own, quiet hours in the contact's timezone, and the subscription type every message declares.
 * - **After a close** (O6b, surveys only): `close`, when a conversation of theirs closes; re-entry
 *   `every` is then each conversation once.
 * - **Goal:** an event within N days of entering, against a holdout that's never sent it.
 */
export type SendTimeRule =
  | { field: "page_url"; op: "is" | "contains" | "starts_with" | "not_contains"; value: string }
  | { field: "device"; op: "is"; value: "desktop" | "mobile" }
  | { field: "locale"; op: "is" | "starts_with"; value: string }
  | { field: "open_conversation"; op: "is"; value: boolean };
export type OutboundType = "chat" | "banner" | "email" | "post" | "sms" | "whatsapp" | "news" | "survey" | "tooltip" | "checklist" | "tour";
/** O4a: an email's look, built by one fixed renderer (no HTML from teammates); "default" is the brand's. */
export const EMAIL_TEMPLATES = ["plain", "personal", "company"] as const;
export type EmailTemplate = (typeof EMAIL_TEMPLATES)[number];
/**
 * What's said. A chat: its text, from a teammate. A banner (O3): its text (300 characters), at the
 * top or bottom of the page, whether it can be closed, and an optional action (a label and an https
 * link). An email (O4a): its subject, preheader and body (the composer's document, with
 * placeholders), from a teammate, for a brand, in a template; `text` is the body as plain text. A
 * post (O4b): its title and body (the same document, no images), from a teammate, in the messenger.
 * A text (O4c): its body (the same document, sent as plain text) from a brand's number, with
 * `senderId` the teammate a reply's conversation starts from. A WhatsApp broadcast (O4c): one of the
 * brand's approved templates (`templateId`) and its values (`params`), each fixed text or a
 * placeholder with its fallback. A news item (O6a): its title and body (the posts' document), from a
 * teammate, browsed in the messenger's News space; `push` also notifies its audience. A survey (O6b):
 * its title, its questions (`lib/survey.ts`) and what it says at the end (`thanks`), from a teammate;
 * asked in the messenger, or (O6c, `channel` "email") by an email with the first question in it,
 * which has an email's subject, preheader, brand and template, and `doc` as an optional introduction.
 * A tooltip (O7a): its text (300 characters), an optional title and link, the element it's on
 * (`targets`, tried in order), whether it opens as people point at the element or from a marker
 * beside it (`show`), and on which `side`. A checklist (O7b): its title, an optional introduction
 * (`text`), up to 10 tasks in order, what it says once they're all done (`thanks`), and whether it can
 * be hidden before that (`dismissible`). A tour (O8a): up to 20 `steps`, and whether it starts by
 * itself (`autoStart`), or only when someone asks for it.
 */
/**
 * O7a: a way to find an element on the customer's page: the `data-relay-target` its developer gave
 * it (`tag`), a CSS selector, or the text on a button or link.
 */
export type AnchorTarget = { by: "tag" | "selector" | "text"; value: string };
/**
 * O7b: a checklist's task. It's done once its `event` has happened, at any time; without one, the
 * person marks it themselves. `action` is where to do it: a page of the site ("/settings") or an
 * https address, or an article of the brand's help center, opened in the messenger.
 */
export type ChecklistTask = {
  id: string;
  title: string;
  text: string;
  event: string | null;
  action: { kind: "link"; label: string; url: string } | { kind: "article"; label: string; articleId: string } | { kind: "tour"; label: string; tourId: string } | null;
};
/**
 * O8a: one step of a tour, beside an element of the page (`targets`, as a tooltip's) or, with none, in
 * the middle of the window. What moves it on (`advance`): a button of its own, the person pressing
 * the element, or an `event`. Up to 3 `buttons`, each to a step, the next one ("next") or the "end";
 * without any there's one "Next", which goes to `then`, as pressing and events do. `page` is the page
 * of the site it's on: the tour takes them there.
 */
export type TourStep = {
  id: string;
  title: string;
  text: string;
  targets: AnchorTarget[];
  side: (typeof ANCHOR_SIDES)[number];
  page: string | null;
  advance: "button" | "press" | "event";
  event: string | null;
  buttons: { label: string; to: string }[];
  then: string;
};
export const MAX_STEPS = 20;
export const MAX_TOUR_BUTTONS = 3;
/** Where "next", "end" or a step's id goes from step `i`: a step's index, or -1 for the end. */
export function tourGoes(steps: Pick<TourStep, "id">[], i: number, to: string) {
  if (to === "end") return -1;
  const at = to === "next" ? i + 1 : steps.findIndex((s) => s.id === to);
  return at < steps.length ? at : -1;
}
export const MAX_TASKS = 10;
export const ANCHOR_SIDES = ["auto", "top", "bottom", "left", "right"] as const;
export type TemplateParam = { variable: string | null; text: string };
export type OutboundContent = {
  text: string;
  senderId?: string;
  position?: "top" | "bottom";
  dismissible?: boolean;
  action?: { label: string; url: string } | null;
  subject?: string;
  preheader?: string;
  doc?: RichDoc | null;
  brandId?: string;
  template?: EmailTemplate | "default";
  title?: string;
  templateId?: string;
  params?: TemplateParam[];
  push?: boolean;
  questions?: SurveyQuestion[];
  thanks?: string;
  channel?: "messenger" | "email";
  targets?: AnchorTarget[];
  show?: "hover" | "marker";
  side?: (typeof ANCHOR_SIDES)[number];
  tasks?: ChecklistTask[];
  steps?: TourStep[];
  autoStart?: boolean;
};
/**
 * O5: an A/B test. A is the message's own content; B is `content`, of the same type. Its sample
 * size (`sampleSize`, people in each version) is fixed when it goes live, from the goal rate it
 * expects (`expectedPercent`) and the smallest difference worth finding (`minPoints`, in
 * percentage points), for 80% power at 5% significance.
 */
export type AbTest = { content: OutboundContent; expectedPercent: number; minPoints: number; sampleSize?: number };
export type OutboundDefinition = {
  type: OutboundType;
  content: OutboundContent;
  test?: AbTest | null;
  subscriptionTypeId: string;
  /** O4b: `listId`, an uploaded list of people (a CSV): the audience is in it AND the segment AND the rules. */
  audience: { segmentId: string | null; rules: SegmentDefinition; sendTime: SendTimeRule[]; listId?: string | null };
  delivery: {
    /** O9a: "series": only for whoever its series puts in it; O9b: "workflow": whoever its workflow starts a conversation with (neither is set by hand: `outboundProblems` refuses them). */
    mode: "once" | "ongoing" | "event" | "recurring" | "close" | "series" | "workflow";
    event?: { name: string; delayMinutes: number };
    every?: { unit: "day" | "week"; at: string; weekday?: number };
  };
  reentry: { mode: "once" | "period" | "every"; days?: number };
  cap: { count: number; days: number } | null;
  quietHours: boolean;
  goal: { event: string; days: number } | null;
  holdoutPercent: number;
  startAt: string | null;
  stopAt: string | null;
};
export const OUTBOUND_TYPES = ["chat", "banner", "email", "post", "sms", "whatsapp", "news", "survey", "tooltip", "checklist", "tour"] as const;
/** O7: what's there for people to open themselves: no cap, quiet hours or limit applies, and none is used up. */
export const OPENED_TYPES = ["tooltip", "checklist"] as const;
export const isOpened = (t: string) => (OPENED_TYPES as readonly string[]).includes(t);
/** O6a: news reactions, one per person and item. */
export const NEWS_REACTIONS = ["👍", "❤️", "🎉", "😄", "😮"] as const;
/** O4c: the types sent to a person's address (an entry is a delivery), not shown in the messenger. */
export const SENT_TYPES = ["email", "sms", "whatsapp"] as const;
export const isSent = (t: string) => (SENT_TYPES as readonly string[]).includes(t);
/** O6c: the channel a message is sent by (a survey by email is an email), or null: shown in the messenger. */
export const sentBy = (d: Pick<OutboundDefinition, "type" | "content">): (typeof SENT_TYPES)[number] | null =>
  d.type === "survey" ? (d.content?.channel === "email" ? "email" : null) : isSent(d.type) ? (d.type as (typeof SENT_TYPES)[number]) : null;
/** O6c: what a survey needs to be asked by email, beside what it has. */
export const surveyEmailContent = (c: OutboundContent): OutboundContent => ({ ...c, channel: "email", subject: c.subject ?? "", preheader: c.preheader ?? "", doc: c.doc ?? null, brandId: c.brandId ?? "default", template: c.template ?? "default" });
const LIST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const EVENT = /^[A-Za-z0-9][A-Za-z0-9 _.:-]{0,99}$/;

/** A new message's definition: nobody yet, sent once, no goal. */
export function blankDefinition(type: OutboundType, senderId: string): OutboundDefinition {
  return {
    type,
    content:
      type === "chat"
        ? { text: "", senderId }
        : type === "email"
          ? { text: "", senderId, subject: "", preheader: "", doc: null, brandId: "default", template: "default" }
          : type === "post"
            ? { text: "", senderId, title: "", doc: null }
            : type === "news"
              ? { text: "", senderId, title: "", doc: null, push: false }
              : type === "survey"
                ? { text: "", senderId, title: "", questions: [], thanks: "Thanks for telling us." }
                : type === "sms"
                  ? { text: "", senderId, doc: null, brandId: "default" }
                  : type === "whatsapp"
                    ? { text: "", senderId, templateId: "", params: [] }
                    : type === "tooltip"
                      ? { text: "", title: "", action: null, targets: [{ by: "tag", value: "" }], show: "hover", side: "auto" }
                      : type === "checklist"
                        ? { text: "", title: "", tasks: [], thanks: "All done. Nice work!", dismissible: true }
                        : type === "tour"
                          ? { text: "", steps: [], autoStart: true }
                          : { text: "", position: "top", dismissible: true, action: null },
    subscriptionTypeId: "",
    audience: { segmentId: "all-users", rules: { match: "all", rules: [] }, sendTime: [] },
    delivery: { mode: type === "news" || type === "tour" || isOpened(type) ? "ongoing" : "once" },
    reentry: { mode: "once" },
    cap: null,
    // O7: people open a tooltip or a checklist themselves, at any hour.
    quietHours: !isOpened(type),
    goal: null,
    holdoutPercent: 0,
    startAt: null,
    stopAt: null,
  };
}

const labelled = (a: { label: string }) => typeof a.label === "string" && !!a.label.trim() && a.label.length <= 40;
const isHttps = (url: unknown) => {
  try {
    return new URL(String(url)).protocol === "https:";
  } catch {
    return false;
  }
};

/** What stops a definition going live, in words (empty: nothing). */
export function outboundProblems(d: OutboundDefinition): string[] {
  const out: string[] = [];
  if (!d || typeof d !== "object") return ["A message needs content, an audience and a delivery."];
  if (!(OUTBOUND_TYPES as readonly string[]).includes(d.type)) out.push("Choose the message type.");
  if (d.type === "banner") {
    const c = d.content ?? ({} as OutboundContent);
    if (typeof c.text !== "string" || !c.text.trim() || c.text.length > 300) out.push("Write the banner (300 characters at most).");
    if (c.position !== "top" && c.position !== "bottom") out.push("Put the banner at the top or the bottom.");
    if (typeof c.dismissible !== "boolean") out.push("Say whether the banner can be closed.");
    if (c.action !== null && c.action !== undefined) {
      if (!labelled(c.action)) out.push("Label the banner's button (40 characters at most).");
      if (!isHttps(c.action.url)) out.push("The banner's button opens an https address.");
    }
  } else if (d.type === "email") {
    out.push(...emailProblems(d.content ?? ({} as OutboundContent)));
    if (Array.isArray(d.audience?.sendTime) && d.audience.sendTime.length) out.push("Page rules are for in-app messages: an email has none.");
    if (d.delivery?.mode === "ongoing" && d.reentry?.mode === "every") out.push("An ongoing email goes once, or once a period.");
  } else if (d.type === "post") {
    out.push(...postProblems(d.content ?? ({} as OutboundContent)));
  } else if (d.type === "news") {
    out.push(...newsProblems(d));
  } else if (d.type === "survey") {
    out.push(...surveyProblems(d));
  } else if (d.type === "tooltip") {
    out.push(...tooltipProblems(d));
  } else if (d.type === "checklist") {
    out.push(...checklistProblems(d));
  } else if (d.type === "tour") {
    out.push(...tourProblems(d));
  } else if (d.type === "sms" || d.type === "whatsapp") {
    out.push(...(d.type === "sms" ? smsProblems(d.content ?? ({} as OutboundContent)) : whatsappProblems(d.content ?? ({} as OutboundContent))));
    const name = d.type === "sms" ? "A text" : "A WhatsApp message";
    if (Array.isArray(d.audience?.sendTime) && d.audience.sendTime.length) out.push(`Page rules are for in-app messages: ${name.toLowerCase()} has none.`);
    if (d.delivery?.mode === "ongoing" && d.reentry?.mode === "every") out.push(`An ongoing ${d.type === "sms" ? "text" : "WhatsApp message"} goes once, or once a period.`);
  } else {
    if (typeof d.content?.text !== "string" || !d.content.text.trim() || d.content.text.length > 5000) out.push("Write the message (5,000 characters at most).");
    if (typeof d.content?.senderId !== "string" || !d.content.senderId) out.push("Choose who it's from.");
  }
  if (typeof d.subscriptionTypeId !== "string" || !d.subscriptionTypeId) out.push("Choose its subscription type: every message has one.");
  if (!d.audience || typeof d.audience !== "object") out.push("Choose the audience.");
  else {
    out.push(...segmentProblems(d.audience.rules).map((p) => `Audience: ${p}`));
    if (d.audience.listId !== undefined && d.audience.listId !== null && !LIST_ID.test(String(d.audience.listId))) out.push("Upload the list again.");
    if (!Array.isArray(d.audience.sendTime) || d.audience.sendTime.length > 10) out.push("Use 10 send-time rules at most.");
    else
      d.audience.sendTime.forEach((r, i) => {
        const where = `Send-time rule ${i + 1}`;
        if (r.field === "page_url") {
          if (!["is", "contains", "starts_with", "not_contains"].includes(r.op) || typeof r.value !== "string" || !r.value || r.value.length > 500) out.push(`${where}: a page address (500 characters at most).`);
        } else if (r.field === "device") {
          if (r.op !== "is" || !["desktop", "mobile"].includes(r.value)) out.push(`${where}: desktop or mobile.`);
        } else if (r.field === "locale") {
          if (!["is", "starts_with"].includes(r.op) || typeof r.value !== "string" || !/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$/.test(r.value)) out.push(`${where}: a language (en, fr-CA).`);
        } else if (r.field === "open_conversation") {
          if (r.op !== "is" || typeof r.value !== "boolean") out.push(`${where}: yes or no.`);
        } else out.push(`${where}: choose page, device, language or open conversation.`);
      });
  }
  const m = d.delivery?.mode;
  if (!["once", "ongoing", "event", "recurring", ...(d.type === "survey" ? ["close"] : [])].includes(m)) out.push("Choose how it's delivered.");
  if (m === "event") {
    const e = d.delivery.event;
    if (!e || !EVENT.test(String(e.name ?? ""))) out.push("Choose the event that sends it.");
    else if (!Number.isInteger(e.delayMinutes) || e.delayMinutes < 0 || e.delayMinutes > 60 * 24 * 30) out.push("Send it 0 minutes to 30 days after the event.");
  }
  if (m === "recurring") {
    const e = d.delivery.every;
    if (!e || !["day", "week"].includes(e.unit) || !TIME.test(String(e.at ?? ""))) out.push("Choose when it recurs: daily or weekly, at a time (HH:MM).");
    else if (e.unit === "week" && (!Number.isInteger(e.weekday) || e.weekday! < 0 || e.weekday! > 6)) out.push("Choose the day of the week.");
  }
  const r = d.reentry?.mode;
  if (!["once", "period", "every"].includes(r)) out.push("Choose how often someone can get it.");
  if (r === "period" && (!Number.isInteger(d.reentry.days) || d.reentry.days! < 1 || d.reentry.days! > 365)) out.push("Once every 1 to 365 days.");
  if (r === "every" && !d.cap && m !== "close") out.push("Sent every time they match: give it a cap (how many times, in how many days).");
  if (d.cap !== null && (typeof d.cap !== "object" || !Number.isInteger(d.cap.count) || d.cap.count < 1 || d.cap.count > 100 || !Number.isInteger(d.cap.days) || d.cap.days < 1 || d.cap.days > 365))
    out.push("A cap is 1 to 100 times in 1 to 365 days.");
  if (typeof d.quietHours !== "boolean") out.push("Say whether quiet hours apply.");
  if (d.goal !== null && (typeof d.goal !== "object" || !EVENT.test(String(d.goal.event ?? "")) || !Number.isInteger(d.goal.days) || d.goal.days < 1 || d.goal.days > 90))
    out.push("A goal is an event within 1 to 90 days.");
  if (!Number.isInteger(d.holdoutPercent) || d.holdoutPercent < 0 || d.holdoutPercent > 50) out.push("Hold out 0 to 50% as a control group.");
  if (d.holdoutPercent > 0 && !d.goal) out.push("A control group needs a goal to compare.");
  if (d.holdoutPercent > 0 && d.reentry?.mode === "every") out.push("A control group needs someone to enter once, or once a period.");
  for (const k of ["startAt", "stopAt"] as const)
    if (d[k] !== null && (typeof d[k] !== "string" || !Number.isFinite(Date.parse(d[k]!)))) out.push(`${k === "startAt" ? "Start" : "Stop"} at a date and time.`);
  if (d.startAt && d.stopAt && Date.parse(d.stopAt) <= Date.parse(d.startAt)) out.push("Stop after it starts.");
  if (d.test !== undefined && d.test !== null) out.push(...testProblems(d, out));
  return out;
}

/** O5: an A/B test's own checks. B's content is checked as A's is; only what differs is said, as B's. */
function testProblems(d: OutboundDefinition, own: string[]): string[] {
  const t = d.test!;
  if (typeof t !== "object" || !t.content || typeof t.content !== "object") return ["Write version B, or remove the test."];
  const out: string[] = [];
  const b = outboundProblems({ ...d, content: t.content, test: null });
  for (const x of b) if (!own.includes(x)) out.push(`Version B: ${x}`);
  if (JSON.stringify(t.content) === JSON.stringify(d.content)) out.push("Version B is the same as A: change it, or remove the test.");
  if (!d.goal) out.push("An A/B test needs a goal to decide it.");
  if (d.reentry?.mode === "every") out.push("An A/B test needs someone to enter once, or once a period.");
  const rate = Number(t.expectedPercent);
  const diff = Number(t.minPoints);
  if (!Number.isFinite(rate) || rate < 0.1 || rate > 95) out.push("Expect a goal rate of 0.1% to 95%.");
  else if (!Number.isFinite(diff) || diff < 0.1 || diff > 50 || rate + diff > 99) out.push("Look for a difference of 0.1 to 50 points (the two rates under 99%).");
  else if (sampleSize(rate, diff) > MAX_SAMPLE)
    out.push(`A difference that small needs ${sampleSize(rate, diff).toLocaleString("en-GB")} people in each version: look for a larger one.`);
  return out;
}

/** O5: the definition a person's entry gets: version B's content for `b`, else the message's own. */
export function entryDefinition<D extends OutboundDefinition | undefined>(def: D, variant: string | null | undefined): D {
  if (!def || variant !== "b" || !def.test?.content) return def;
  return { ...def, content: def.test.content };
}

/**
 * O5: people in each version for a two-sided two-proportion test at 5% significance with 80%
 * power, to find `minPoints` (percentage points) above an expected `expectedPercent`.
 */
export const MAX_SAMPLE = 500_000;
export function sampleSize(expectedPercent: number, minPoints: number) {
  const p1 = expectedPercent / 100;
  const p2 = (expectedPercent + minPoints) / 100;
  const z = 1.959964 + 0.841621;
  return Math.ceil((z * z * (p1 * (1 - p1) + p2 * (1 - p2))) / ((p2 - p1) * (p2 - p1)));
}

/**
 * O5: A against B, said honestly. `a` and `b` are the first `sample` people of each whose goal
 * window has closed (later ones aren't looked at: the size was fixed up front). Until both have
 * the sample there's no winner and no rates; then a two-proportion test (5%, two-sided) says which
 * reached the goal more often, with the difference's 95% interval, or that there's no clear one.
 */
export function abReadout(a: { n: number; converted: number }, b: { n: number; converted: number }, sample: number) {
  if (a.n < sample || b.n < sample)
    return { ready: false, winner: null, aRate: null, bRate: null, difference: null, low: null, high: null, verdict: `Not enough data yet: ${Math.min(a.n, sample)} of ${sample} in A, ${Math.min(b.n, sample)} of ${sample} in B.` } as const;
  const ra = a.converted / a.n;
  const rb = b.converted / b.n;
  const pooled = (a.converted + b.converted) / (a.n + b.n);
  const se0 = Math.sqrt(pooled * (1 - pooled) * (1 / a.n + 1 / b.n));
  const z = se0 > 0 ? (rb - ra) / se0 : 0;
  const se = Math.sqrt((ra * (1 - ra)) / a.n + (rb * (1 - rb)) / b.n);
  const difference = rb - ra;
  const low = difference - 1.96 * se;
  const high = difference + 1.96 * se;
  const pts = (x: number) => `${(x * 100).toFixed(1)} points`;
  const winner = Math.abs(z) >= 1.959964 ? (z > 0 ? "b" : "a") : null;
  const verdict =
    winner === "b"
      ? `B reached the goal more often: ${pts(difference)} more (between ${pts(low)} and ${pts(high)}).`
      : winner === "a"
        ? `A reached the goal more often: ${pts(-difference)} more (between ${pts(-high)} and ${pts(-low)}).`
        : `No clear difference between A and B (B minus A: between ${pts(low)} and ${pts(high)}).`;
  return { ready: true, winner, aRate: ra, bRate: rb, difference, low, high, verdict } as const;
}

/** O4a: an email's own checks (its subject, body, sender, brand and template; each placeholder's fallback). */
export function emailProblems(c: OutboundContent): string[] {
  return [...new Set([...envelopeProblems(c), ...bodyProblems(c.doc, "email")])];
}
/** What an email has around its body (O6c: a survey's email too). */
function envelopeProblems(c: OutboundContent): string[] {
  const out: string[] = [];
  if (typeof c.subject !== "string" || !c.subject.trim() || c.subject.length > 200) out.push("Write the subject (200 characters at most).");
  if (c.preheader !== undefined && (typeof c.preheader !== "string" || c.preheader.length > 200)) out.push("Keep the preview text to 200 characters.");
  if (typeof c.senderId !== "string" || !c.senderId) out.push("Choose who it's from.");
  if (typeof c.brandId !== "string" || !c.brandId) out.push("Choose the brand it's sent for.");
  if (c.template !== "default" && !(EMAIL_TEMPLATES as readonly string[]).includes(String(c.template))) out.push("Choose its template.");
  return out;
}
/** O4b: a post's own checks (its title, sender and body, as an email's body). */
export function postProblems(c: OutboundContent): string[] {
  const out: string[] = [];
  if (typeof c.title !== "string" || !c.title.trim() || c.title.length > 120) out.push("Write the post's title (120 characters at most).");
  if (typeof c.senderId !== "string" || !c.senderId) out.push("Choose who it's from.");
  out.push(...bodyProblems(c.doc, "post"));
  return [...new Set(out)];
}
/**
 * O6a: a news item's own checks. It's shown while it's live to everyone its audience matches, so
 * it has no delivery mode but "ongoing", no page rules, and no control group or A/B test (both keep
 * people from it, and browsing can't).
 */
export function newsProblems(d: OutboundDefinition): string[] {
  const c = d.content ?? ({} as OutboundContent);
  const out: string[] = [];
  if (typeof c.title !== "string" || !c.title.trim() || c.title.length > 120) out.push("Write the news item's title (120 characters at most).");
  if (typeof c.senderId !== "string" || !c.senderId) out.push("Choose who it's from.");
  out.push(...bodyProblems(c.doc, "news item"));
  if (c.push !== undefined && typeof c.push !== "boolean") out.push("Say whether to notify the audience.");
  if (d.delivery?.mode !== "ongoing") out.push("A news item is shown while it's live: it has no other delivery.");
  if (Array.isArray(d.audience?.sendTime) && d.audience.sendTime.length) out.push("A news item shows on every page: page rules don't apply.");
  if (d.reentry?.mode !== "once") out.push("A news item is pushed to each person once.");
  if (d.holdoutPercent) out.push("A news item can't have a control group: anyone in its audience can open News.");
  if (d.test) out.push("A news item can't be A/B tested: anyone in its audience can open News.");
  return [...new Set(out)];
}
/**
 * O6b: a survey's own checks. One that follows a close starts with the 1 to 5 rating, which becomes
 * the conversation's. O6c: one asked by email has an email's envelope and, if they write one, an
 * introduction above the first question.
 */
export function surveyProblems(d: OutboundDefinition): string[] {
  const c = d.content ?? ({} as OutboundContent);
  const out: string[] = [];
  if (typeof c.title !== "string" || !c.title.trim() || c.title.length > 120) out.push("Write the survey's title (120 characters at most).");
  if (typeof c.senderId !== "string" || !c.senderId) out.push("Choose who it's from.");
  if (c.thanks !== undefined && (typeof c.thanks !== "string" || c.thanks.length > 300)) out.push("Keep the thank-you to 300 characters.");
  const questions = questionProblems(c.questions);
  out.push(...questions);
  const email = c.channel === "email";
  if (c.channel !== undefined && !email && c.channel !== "messenger") out.push("Choose where it's asked: the messenger or email.");
  if (email) {
    out.push(...envelopeProblems(c));
    // The introduction can be left out.
    out.push(...bodyProblems(c.doc, "introduction").filter((x) => x !== "Write the introduction."));
    if (Array.isArray(d.audience?.sendTime) && d.audience.sendTime.length) out.push("Page rules are for in-app messages: an email has none.");
    if (d.delivery?.mode === "ongoing" && d.reentry?.mode === "every") out.push("An ongoing survey by email goes once, or once a period.");
  }
  if (d.delivery?.mode === "close") {
    const first = c.questions?.[0];
    if (!questions.length && (first?.kind !== "rating" || !first.required)) out.push(`A survey after a conversation closes starts with a rating (${SCALE.rating.join(" to ")}) that can't be skipped: it becomes the conversation's rating.`);
    if (!email && Array.isArray(d.audience?.sendTime) && d.audience.sendTime.length) out.push("A survey after a conversation closes is shown in that conversation: page rules don't apply.");
  }
  if (d.test) out.push("Surveys can't be A/B tested yet.");
  return [...new Set(out)];
}
/** O7a: a `data-relay-target` as a developer writes it on an element. */
const TAG = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,59}$/;
/** O7a, O8a: whether each way to find an element is one a page can be asked about. */
function targetProblems(targets: AnchorTarget[]) {
  const out: string[] = [];
  targets.forEach((t, i) => {
    const where = targets.length > 1 ? `Way ${i + 1} to find its element` : "Its element";
    const value = typeof t?.value === "string" ? t.value.trim() : "";
    if (t?.by === "tag") {
      if (!TAG.test(value)) out.push(`${where}: the tag your developer gave it (60 letters, digits and _ . : - at most).`);
    } else if (t?.by === "selector") {
      if (!value || value.length > 300 || /[{}<;]/.test(value)) out.push(`${where}: one CSS selector (300 characters at most).`);
    } else if (t?.by === "text") {
      if (!value || value.length > 80) out.push(`${where}: the text on its button or link (80 characters at most).`);
    } else out.push(`${where}: choose a tag, a CSS selector or a button's text.`);
  });
  return out;
}
/**
 * O7a: a tooltip's own checks. It's there while it's live for whoever its audience matches, and
 * people open it themselves, so it has no other delivery, no cap and no quiet hours.
 */
export function tooltipProblems(d: OutboundDefinition): string[] {
  const c = d.content ?? ({} as OutboundContent);
  const out: string[] = [];
  if (typeof c.text !== "string" || !c.text.trim() || c.text.length > 300) out.push("Write the tooltip (300 characters at most).");
  if (c.title !== undefined && (typeof c.title !== "string" || c.title.length > 80)) out.push("Keep the tooltip's title to 80 characters.");
  if (c.action !== null && c.action !== undefined) {
    if (!labelled(c.action)) out.push("Label the tooltip's link (40 characters at most).");
    if (!isHttps(c.action.url)) out.push("The tooltip's link opens an https address.");
  }
  if (!Array.isArray(c.targets) || !c.targets.length || c.targets.length > 3) out.push("Say which element it's on, in one to three ways.");
  else out.push(...targetProblems(c.targets));
  if (c.show !== "hover" && c.show !== "marker") out.push("Choose how the tooltip opens.");
  if (!(ANCHOR_SIDES as readonly unknown[]).includes(c.side)) out.push("Choose the side it opens on.");
  if (d.delivery?.mode !== "ongoing") out.push("A tooltip is there while it's live: it has no other delivery.");
  if (d.reentry?.mode !== "once" || d.cap) out.push("People open a tooltip as often as they like: it has no limit.");
  if (d.test) out.push("Tooltips can't be A/B tested yet.");
  return [...new Set(out)];
}
const TASK_ID = /^[A-Za-z0-9_-]{1,40}$/;
/** O7b: a page of the site the messenger is on ("/settings"): never another site ("//other.example"). */
export const isSitePath = (url: unknown): url is string => typeof url === "string" && url.length <= 500 && /^\/(?![\/\\])[^\s\\]*$/.test(url);
/**
 * O7b: a checklist's own checks. It's on the messenger's Home while it's live, for whoever its
 * audience matches; it never opens by itself, so it has no other delivery, no cap and no page rules.
 */
export function checklistProblems(d: OutboundDefinition): string[] {
  const c = d.content ?? ({} as OutboundContent);
  const out: string[] = [];
  if (typeof c.title !== "string" || !c.title.trim() || c.title.length > 80) out.push("Write the checklist's title (80 characters at most).");
  if (typeof c.text !== "string" || c.text.length > 300) out.push("Keep the introduction to 300 characters.");
  if (c.thanks !== undefined && (typeof c.thanks !== "string" || c.thanks.length > 300)) out.push("Keep what it says at the end to 300 characters.");
  if (typeof c.dismissible !== "boolean") out.push("Say whether the checklist can be hidden.");
  if (!Array.isArray(c.tasks) || !c.tasks.length || c.tasks.length > MAX_TASKS) out.push(`Add its tasks: 1 to ${MAX_TASKS}.`);
  else {
    if (new Set(c.tasks.map((t) => t?.id)).size !== c.tasks.length || c.tasks.some((t) => !TASK_ID.test(String(t?.id ?? "")))) out.push("Each task needs its own id.");
    c.tasks.forEach((t, i) => {
      const where = `Task ${i + 1}`;
      if (typeof t?.title !== "string" || !t.title.trim() || t.title.length > 100) out.push(`${where}: say what to do (100 characters at most).`);
      if (typeof t?.text !== "string" || t.text.length > 300) out.push(`${where}: keep its explanation to 300 characters.`);
      if (t?.event !== null && !EVENT.test(String(t?.event ?? ""))) out.push(`${where}: choose the event that completes it, or let people mark it.`);
      const a = t?.action;
      if (a === null) return;
      if (!a || !labelled(a)) out.push(`${where}: label its button (40 characters at most).`);
      if (a?.kind === "link") {
        if (!isSitePath(a.url) && !isHttps(a.url)) out.push(`${where}: its button opens a page of your site (/settings) or an https address.`);
      } else if (a?.kind === "article") {
        if (typeof a.articleId !== "string" || !a.articleId) out.push(`${where}: choose the article its button opens.`);
      } else if (a?.kind === "tour") {
        if (typeof a.tourId !== "string" || !a.tourId) out.push(`${where}: choose the tour its button starts.`);
      } else out.push(`${where}: its button opens a link or a help article, or starts a tour.`);
    });
  }
  if (d.delivery?.mode !== "ongoing") out.push("A checklist is there while it's live: it has no other delivery.");
  if (Array.isArray(d.audience?.sendTime) && d.audience.sendTime.length) out.push("A checklist is in the messenger on every page: page rules don't apply.");
  if (d.reentry?.mode !== "once" || d.cap) out.push("Someone gets a checklist once and keeps it: it has no limit.");
  if (d.test) out.push("Checklists can't be A/B tested yet.");
  return [...new Set(out)];
}
/**
 * O8a: a tour's own checks. One that starts by itself does so once a person, on the pages its rules
 * allow, within the limits; anyone can ask for it again.
 */
export function tourProblems(d: OutboundDefinition): string[] {
  const c = d.content ?? ({} as OutboundContent);
  const out: string[] = [];
  const steps = c.steps;
  if (!Array.isArray(steps) || !steps.length || steps.length > MAX_STEPS) out.push(`Add its steps: 1 to ${MAX_STEPS}.`);
  else {
    if (new Set(steps.map((s) => s?.id)).size !== steps.length || steps.some((s) => !TASK_ID.test(String(s?.id ?? "")) || s.id === "next" || s.id === "end")) out.push("Each step needs its own id.");
    const goes = (to: unknown) => to === "next" || to === "end" || steps.some((s) => s?.id === to);
    steps.forEach((s, i) => {
      const where = `Step ${i + 1}`;
      if (typeof s?.title !== "string" || s.title.length > 80) out.push(`${where}: keep its title to 80 characters.`);
      if (typeof s?.text !== "string" || !s.text.trim() || s.text.length > 400) out.push(`${where}: write what it says (400 characters at most).`);
      if (!Array.isArray(s?.targets) || s.targets.length > 3) out.push(`${where}: say which element it's on, in three ways at most.`);
      else out.push(...targetProblems(s.targets).map((p) => `${where}: ${p[0].toLowerCase()}${p.slice(1)}`));
      if (!(ANCHOR_SIDES as readonly unknown[]).includes(s?.side)) out.push(`${where}: choose the side it opens on.`);
      if (s?.page !== null && !isSitePath(s?.page)) out.push(`${where}: its page is one of your site's (/settings).`);
      if (s?.advance === "press") {
        if (!s.targets?.length) out.push(`${where}: choose the element people press to go on.`);
      } else if (s?.advance === "event") {
        if (!EVENT.test(String(s.event ?? ""))) out.push(`${where}: choose the event that moves it on.`);
      } else if (s?.advance !== "button") out.push(`${where}: choose what moves it on.`);
      if (!Array.isArray(s?.buttons) || s.buttons.length > MAX_TOUR_BUTTONS) out.push(`${where}: ${MAX_TOUR_BUTTONS} buttons at most.`);
      else if (s.advance === "button")
        s.buttons.forEach((b, j) => {
          if (!labelled(b)) out.push(`${where}: label button ${j + 1} (40 characters at most).`);
          if (!goes(b?.to)) out.push(`${where}: choose where button ${j + 1} goes.`);
        });
      if (!goes(s?.then)) out.push(`${where}: choose what comes after it.`);
    });
    if (!out.length) {
      const reached = new Set([0]);
      for (const i of reached) if (i >= 0) for (const to of steps[i].advance === "button" && steps[i].buttons.length ? steps[i].buttons.map((b) => b.to) : [steps[i].then]) reached.add(tourGoes(steps, i, to));
      steps.forEach((_, i) => reached.has(i) || out.push(`Step ${i + 1}: nothing leads to it.`));
    }
  }
  if (typeof c.autoStart !== "boolean") out.push("Say whether the tour starts by itself.");
  if (c.autoStart === false && d.holdoutPercent) out.push("A control group is for a tour that starts by itself.");
  if (d.delivery?.mode !== "ongoing") out.push("A tour is there while it's live: it has no other delivery.");
  if (d.reentry?.mode !== "once" || d.cap) out.push("A tour starts by itself once a person: it has no other limit of its own.");
  if (d.test) out.push("Tours can't be A/B tested yet.");
  return [...new Set(out)];
}
/** O4c: a text's own checks (its sender, brand and body; the length is the server's, with the brand's name). */
export function smsProblems(c: OutboundContent): string[] {
  const out: string[] = [];
  if (typeof c.senderId !== "string" || !c.senderId) out.push("Choose who replies come to.");
  if (typeof c.brandId !== "string" || !c.brandId) out.push("Choose the brand it's sent for.");
  out.push(...bodyProblems(c.doc, "text"));
  return [...new Set(out)];
}
/** O4c: a WhatsApp broadcast's own checks (its template and each value: fixed text, or a placeholder with a fallback). */
export function whatsappProblems(c: OutboundContent): string[] {
  const out: string[] = [];
  if (typeof c.senderId !== "string" || !c.senderId) out.push("Choose who replies come to.");
  if (typeof c.templateId !== "string" || !c.templateId) out.push("Choose one of the brand's approved templates.");
  if (!Array.isArray(c.params) || c.params.length > 20) out.push("Fill in the template's values.");
  else
    c.params.forEach((p, i) => {
      const where = `Value ${i + 1}`;
      if (!p || typeof p !== "object" || typeof p.text !== "string" || p.text.length > 200) out.push(`${where}: 200 characters at most.`);
      // Meta refuses values with line breaks, tabs or four spaces in a row.
      else if (/[\n\t]| {4}/.test(p.text)) out.push(`${where}: one line, without tabs or runs of spaces.`);
      else if (p.variable === null || p.variable === undefined) {
        if (!p.text.trim()) out.push(`${where}: write it, or choose a placeholder.`);
      } else if (!isEmailVariable(p.variable)) out.push(`${where}: choose a placeholder.`);
      else if (!PERSONAL.has(p.variable) && !p.text.trim()) out.push(`${where}: give “${variableLabel(p.variable)}” a fallback, for people it isn't known for.`);
    });
  return [...new Set(out)];
}
/** O4c: what every broadcast text ends with, unless it already says how to opt out (carriers expect it). */
export const STOP_LINE = "Reply STOP to opt out.";
/** A document with its placeholders filled (a value, else the fallback): the server's `personalise` without links. */
export function fillVariables(doc: RichDoc, values: Record<string, string>): RichDoc {
  const inline = (content: RichInline[]): RichInline[] =>
    content.flatMap((n): RichInline[] => {
      if (n.type !== "variable") return [n];
      const name = n.attrs.name.startsWith("attribute.") ? n.attrs.name.toLowerCase() : n.attrs.name;
      const text = (values[name]?.trim() || n.attrs.fallback).slice(0, 500);
      return text ? [{ type: "text", text }] : [];
    });
  const block = (b: RichBlock): RichBlock => {
    if (b.type === "paragraph") return b.content ? { ...b, content: inline(b.content) } : b;
    if (b.type === "blockquote") return { ...b, content: b.content.map(block) };
    if (b.type === "bulletList" || b.type === "orderedList") return { ...b, content: b.content.map((i) => ({ ...i, content: i.content.map(block) })) };
    return b;
  };
  return { type: "doc", content: doc.content.map(block) };
}
/** O4c: a text as it's sent: the document filled for the person, as plain text, then the opt-out line. */
export function smsBody(doc: RichDoc, values: Record<string, string>) {
  const text = plainText(fillVariables(doc, values)).trim();
  return /\bSTOP\b/.test(text) ? text : `${text}\n\n${STOP_LINE}`;
}
/** O4c: a template's values for a person: fixed text, or the placeholder's value (else its fallback), on one line. */
export function templateValues(params: TemplateParam[], values: Record<string, string>) {
  return params.map((p) => {
    if (!p.variable) return p.text;
    const name = p.variable.startsWith("attribute.") ? p.variable.toLowerCase() : p.variable;
    return (values[name]?.trim() || p.text).replace(/\s+/g, " ").slice(0, 200);
  });
}
/** An email's, a post's or a text's body: the composer's document with placeholders, no images, each placeholder with its fallback. */
function bodyProblems(raw: RichDoc | null | undefined, kind: "email" | "post" | "text" | "news item" | "introduction"): string[] {
  const out: string[] = [];
  const name = kind;
  let doc: RichDoc | null = null;
  try {
    doc = raw ? normalizeDoc(raw, { variables: "email" }) : null;
  } catch (e) {
    return [`The ${name}'s text: ${(e as Error).message}`];
  }
  if (!doc || !plainText(doc).trim()) out.push(`Write the ${name}.`);
  else {
    if (blocksOf(doc).some((b) => b.type === "image")) out.push(`${kind === "text" ? "Texts can't hold images" : `${kind === "email" ? "Emails" : kind === "news item" ? "News items" : kind === "introduction" ? "Introductions" : "Posts"} can't hold images yet`}: link to them instead.`);
    for (const v of emailVariablesOf(doc))
      if (!PERSONAL.has(v.name) && !v.fallback.trim()) out.push(`Give “${variableLabel(v.name)}” a fallback, for people it isn't known for.`);
  }
  return out;
}
/** Placeholders that are always known (the brand and the sender) need no fallback. */
const PERSONAL = new Set(["brand.name", "teammate.name"]);
const EMAIL_LABELS: Record<string, string> = {
  "contact.first_name": "First name",
  "contact.name": "Name",
  "contact.email": "Email",
  "company.name": "Company name",
  "brand.name": "Brand name",
  "teammate.name": "Sender's name",
};
export const variableLabel = (name: string) => EMAIL_LABELS[name] ?? (name.startsWith("attribute.") ? name.slice("attribute.".length) : name);
function blocksOf(doc: RichDoc): RichBlock[] {
  const out: RichBlock[] = [];
  const walk = (b: RichBlock) => {
    out.push(b);
    if (b.type === "blockquote") b.content.forEach(walk);
    if (b.type === "bulletList" || b.type === "orderedList") b.content.forEach((i) => i.content.forEach(walk));
  };
  doc.content.forEach(walk);
  return out;
}
/** Every placeholder in an email's body, in order. */
export function emailVariablesOf(doc: RichDoc) {
  const out: { name: string; fallback: string }[] = [];
  for (const b of blocksOf(doc))
    if (b.type === "paragraph") for (const n of (b.content ?? []) as RichInline[]) if (n.type === "variable") out.push({ name: n.attrs.name, fallback: n.attrs.fallback });
  return out;
}
/** Every link in an email's body, in order (each becomes its click-tracked link). */
export function emailLinksOf(doc: RichDoc) {
  const out: string[] = [];
  for (const b of blocksOf(doc))
    if (b.type === "paragraph")
      for (const n of (b.content ?? []) as RichInline[]) if (n.type === "text") for (const m of n.marks ?? []) if (m.type === "link") out.push(m.attrs.href);
  return out;
}

/** What the messenger knows when it asks for what's due. */
export type PageContext = { pageUrl: string; device: "desktop" | "mobile"; locale: string; openConversation: boolean };
export function sendTimeMatches(rules: SendTimeRule[], ctx: PageContext) {
  return rules.every((r) => {
    if (r.field === "page_url") {
      const u = ctx.pageUrl;
      return r.op === "is" ? u === r.value : r.op === "contains" ? u.includes(r.value) : r.op === "starts_with" ? u.startsWith(r.value) : !u.includes(r.value);
    }
    if (r.field === "device") return ctx.device === r.value;
    if (r.field === "locale") return r.op === "is" ? ctx.locale.toLowerCase() === r.value.toLowerCase() : ctx.locale.toLowerCase().startsWith(r.value.toLowerCase());
    if (r.field === "open_conversation") return ctx.openConversation === r.value;
    return false;
  });
}
export const deviceOf = (userAgent: string): "desktop" | "mobile" => (/Mobi|Android|iPhone|iPad/i.test(userAgent) ? "mobile" : "desktop");

/** The control group: a stable 0–99 from the contact and message, so nobody switches group. */
export async function bucket(contactId: string, messageId: string) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${messageId}:${contactId}`)));
  return ((h[0] << 8) | h[1]) % 100;
}

/** O5: the version a person gets outside the control group: a second stable hash, split 50/50 (no test: the message). */
export async function variantOf(def: OutboundDefinition, contactId: string, messageId: string): Promise<"a" | "b" | "message"> {
  if (!def.test) return "message";
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`ab:${messageId}:${contactId}`)));
  return h[0] % 2 === 0 ? "a" : "b";
}

/** Whether `now` is within quiet hours (start to end, crossing midnight if need be) in `timezone`. */
export function inQuietHours(now: Date, timezone: string, start: string, end: string) {
  let local: string;
  try {
    local = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  } catch {
    local = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  }
  if (start === end) return false;
  return start < end ? local >= start && local < end : local >= start || local < end;
}

/**
 * The goal against the control group, said honestly: a lift is reported only once each group has
 * at least 100 people, with its 95% interval; until then, "too few to say".
 */
export const MIN_GROUP = 100;
export function goalReadout(sent: { n: number; converted: number }, control: { n: number; converted: number }) {
  const rate = (g: { n: number; converted: number }) => (g.n ? g.converted / g.n : 0);
  const a = rate(sent);
  const b = rate(control);
  if (sent.n < MIN_GROUP || control.n < MIN_GROUP)
    return { sentRate: a, controlRate: b, lift: null, low: null, high: null, verdict: `Too few to say: each group needs ${MIN_GROUP} people.` };
  const lift = a - b;
  const se = Math.sqrt((a * (1 - a)) / sent.n + (b * (1 - b)) / control.n);
  const low = lift - 1.96 * se;
  const high = lift + 1.96 * se;
  const pct = (x: number) => `${(x * 100).toFixed(1)} points`;
  return {
    sentRate: a,
    controlRate: b,
    lift,
    low,
    high,
    verdict:
      low > 0
        ? `It helps: ${pct(lift)} more reached the goal (between ${pct(low)} and ${pct(high)}).`
        : high < 0
          ? `It hurts: ${pct(-lift)} fewer reached the goal (between ${pct(-high)} and ${pct(-low)}).`
          : `No clear difference yet (between ${pct(low)} and ${pct(high)}).`,
  };
}

import { blankDefinition, outboundProblems, sentBy, type OutboundContent, type OutboundDefinition, type OutboundType, type SendTimeRule } from "./outbound";
import { isGroup, segmentProblems, type SegmentDefinition } from "./segments";

/**
 * A series (phase 13, step O9a; docs/OUTBOUND_STEP15.md): a planned path of messages each person goes
 * through, drawn as blocks joined by ways on. Checked here once, for the server and the editor.
 *
 * - **Message:** one of the outbound types, written inside the series. An email, a text or a WhatsApp
 *   message moves on once it's sent; one in the messenger or on the site once it's seen, or after
 *   `giveUpDays` by its "not seen" way (or the usual one, when that leads nowhere).
 * - **Wait:** a set time (`wait`), or until something is true (`until`) with a time limit.
 * - **Condition:** the first way whose check holds, else `else`.
 * - **Split:** by chance, in percentages that add up to 100. The same person always goes the same way.
 * - **Exit:** the end.
 *
 * Who enters: whoever matches (`on: "audience"`), whoever matches when an event happens, or (O9b)
 * whoever matches when a workflow starts it, which a workflow may do with any series. A path only goes forward, so nobody can go round for ever.
 */
export const SERIES_TYPES = ["chat", "banner", "post", "email", "sms", "whatsapp", "survey", "tour"] as const satisfies readonly OutboundType[];
export type SeriesMessageType = (typeof SERIES_TYPES)[number];
/** What can be asked of a message they were sent earlier, by its type. */
export const MESSAGE_DID: Record<SeriesMessageType, Partial<Record<MessageDid, string>>> = {
  chat: { seen: "was read", replied: "was replied to" },
  banner: { seen: "was seen", clicked: "was clicked" },
  post: { seen: "was seen", clicked: "was clicked", replied: "was replied to" },
  email: { seen: "was opened (approximate)", clicked: "was clicked", replied: "was replied to" },
  sms: { replied: "was replied to" },
  whatsapp: { seen: "was read", replied: "was replied to" },
  survey: { seen: "was seen", replied: "was answered" },
  tour: { seen: "was seen", finished: "was finished" },
};
export type MessageDid = "seen" | "clicked" | "replied" | "finished";
/** An event counts from when they entered the series, or in an `until`, from when they got there. */
export type SeriesCheck = { by: "rules"; rules: SegmentDefinition } | { by: "event"; event: string } | { by: "message"; block: string; did: MessageDid };
type Named = { id: string; name: string };
export type MessageBlock = Named & {
  kind: "message";
  messageId: string;
  type: SeriesMessageType;
  content: OutboundContent;
  subscriptionTypeId: string;
  sendTime: SendTimeRule[];
  quietHours: boolean;
  giveUpDays: number;
  next: string;
  notSeen: string;
};
export type SeriesBlock =
  | MessageBlock
  | (Named & { kind: "wait"; minutes: number; next: string })
  | (Named & { kind: "until"; check: SeriesCheck; minutes: number; met: string; timedOut: string })
  | (Named & { kind: "condition"; ways: (Named & { check: SeriesCheck; to: string })[]; else: string })
  | (Named & { kind: "split"; ways: (Named & { percent: number; to: string })[] })
  | (Named & { kind: "exit" });
export type BlockKind = SeriesBlock["kind"];
export type SeriesDefinition = {
  entry: { on: "audience" | "event" | "workflow"; event: string | null; segmentId: string | null; rules: SegmentDefinition };
  /** They leave as soon as they stop matching who it's for. */
  leaveWhenNoMatch: boolean;
  /** Null: once. Else again, this many days after they last left. */
  repeatDays: number | null;
  goal: { event: string; days: number } | null;
  holdoutPercent: number;
  start: string;
  blocks: SeriesBlock[];
};
export const MAX_BLOCKS = 50;
export const MAX_WAYS = 5;
export const MAX_WAIT_MINUTES = 180 * 1440;
const EVENT = /^[A-Za-z0-9][A-Za-z0-9 _.:-]{0,99}$/;
const ID = /^[a-z0-9]{1,16}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const blankSeries = (): SeriesDefinition => ({
  entry: { on: "audience", event: null, segmentId: "all-users", rules: { match: "all", rules: [] } },
  leaveWhenNoMatch: true,
  repeatDays: null,
  goal: null,
  holdoutPercent: 0,
  start: "exit",
  blocks: [{ id: "exit", kind: "exit", name: "Exit" }],
});

/** The ways on from a block. `fallback`: where someone goes when it leads nowhere, which is fine. */
export function waysOn(b: SeriesBlock): { id: string; label: string; to: string; fallback?: string }[] {
  if (b.kind === "message")
    return [
      { id: "next", label: sentBy(b) ? "Then" : "Once seen", to: b.next },
      ...(sentBy(b) ? [] : [{ id: "notSeen", label: `Not seen in ${days(b.giveUpDays)}`, to: b.notSeen, fallback: b.next }]),
    ];
  if (b.kind === "wait") return [{ id: "next", label: "Then", to: b.next }];
  if (b.kind === "until")
    return [
      { id: "met", label: "When it happens", to: b.met },
      { id: "timedOut", label: `Not in ${duration(b.minutes)}`, to: b.timedOut },
    ];
  if (b.kind === "condition") return [...b.ways.map((w) => ({ id: w.id, label: w.name, to: w.to })), { id: "else", label: "Everyone else", to: b.else }];
  if (b.kind === "split") return b.ways.map((w) => ({ id: w.id, label: `${w.name} (${w.percent}%)`, to: w.to }));
  return [];
}
/** The block with one way on pointed at `to` ("": nowhere). */
export function setWay(b: SeriesBlock, way: string, to: string): SeriesBlock {
  if ((b.kind === "message" && (way === "next" || way === "notSeen")) || (b.kind === "wait" && way === "next") || (b.kind === "until" && (way === "met" || way === "timedOut"))) return { ...b, [way]: to } as SeriesBlock;
  if (b.kind === "condition" && way === "else") return { ...b, else: to };
  if (b.kind === "condition") return { ...b, ways: b.ways.map((w) => (w.id === way ? { ...w, to } : w)) };
  if (b.kind === "split") return { ...b, ways: b.ways.map((w) => (w.id === way ? { ...w, to } : w)) };
  return b;
}
const days = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
/** Minutes, in words. */
export function duration(minutes: number) {
  const [n, unit] = minutes % 1440 === 0 ? [minutes / 1440, "day"] : minutes % 60 === 0 ? [minutes / 60, "hour"] : [minutes, "minute"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/**
 * The outbound message a message block is: its own content and subscription, for whoever the series
 * puts in it ("series": nobody enters it any other way), held to the workspace's limits.
 */
export function messageDefinition(b: MessageBlock): OutboundDefinition {
  return {
    ...blankDefinition(b.type, ""),
    content: b.content,
    subscriptionTypeId: b.subscriptionTypeId,
    audience: { segmentId: null, rules: { match: "all", rules: [] }, sendTime: b.sendTime },
    delivery: { mode: "series" },
    // Once each time they go through: the entry's key names that time.
    reentry: { mode: "every" },
    cap: null,
    quietHours: b.quietHours,
  };
}
/** The same message, as the engine's own checks read it. */
export const checkable = (b: MessageBlock): OutboundDefinition => ({ ...messageDefinition(b), delivery: { mode: b.type === "tour" ? "ongoing" : "once" }, reentry: { mode: "once" } });

/** What stops a series going live: each about a block, or (null) about the series. */
export type SeriesProblem = { block: string | null; text: string };
export function seriesProblems(d: SeriesDefinition): SeriesProblem[] {
  const out: SeriesProblem[] = [];
  const say = (block: string | null, text: string) => out.push({ block, text });
  if (d.entry.on === "event" && !EVENT.test(d.entry.event ?? "")) say(null, "Choose the event that starts it.");
  for (const p of segmentProblems(d.entry.rules)) say(null, `Who it's for: ${p}`);
  if (d.repeatDays !== null && (!Number.isInteger(d.repeatDays) || d.repeatDays < 1 || d.repeatDays > 365)) say(null, "Let people go through again after 1 to 365 days.");
  if (d.goal && (!EVENT.test(d.goal.event) || !Number.isInteger(d.goal.days) || d.goal.days < 1 || d.goal.days > 90)) say(null, "A goal is an event within 1 to 90 days.");
  if (d.goal && d.entry.on === "event" && d.goal.event === d.entry.event) say(null, "The goal can't be the event that starts it: everyone would reach it at once.");
  if (!Number.isInteger(d.holdoutPercent) || d.holdoutPercent < 0 || d.holdoutPercent > 50) say(null, "Hold out 0 to 50% as a control group.");
  if (d.holdoutPercent > 0 && !d.goal) say(null, "A control group needs a goal to compare.");
  if (d.blocks.length > MAX_BLOCKS) say(null, `A series has ${MAX_BLOCKS} blocks at most.`);
  if (!d.blocks.some((b) => b.kind === "message")) say(null, "Add at least one message.");
  const at = new Map(d.blocks.map((b) => [b.id, b]));
  if (!at.has(d.start)) say(null, "Choose the first block: connect it to where people enter.");
  const before = blocksBefore(d);
  for (const b of d.blocks) {
    const own = (text: string) => say(b.id, `${b.name}: ${text}`);
    for (const w of waysOn(b)) {
      if (!at.has(w.to) && w.fallback === undefined) own(`“${w.label}” doesn't lead anywhere. Connect it to a block, or to an Exit.`);
    }
    if (at.has(d.start) && b.id !== d.start && !before.get(b.id)!.has(d.start)) own("nothing leads to it. Connect it, or remove it.");
    if (before.get(b.id)!.has(b.id)) own("its path leads back to it. A series only goes forward.");
    const check = (c: SeriesCheck, where = "") => {
      if (c.by === "rules") {
        if (!c.rules.rules.length) own(`${where}add a rule.`);
        else for (const p of segmentProblems(c.rules)) own(`${where}${p}`);
      } else if (c.by === "event") {
        if (!EVENT.test(c.event)) own(`${where}choose the event.`);
      } else {
        const m = at.get(c.block);
        if (m?.kind !== "message") own(`${where}choose the message.`);
        else if (!before.get(b.id)!.has(m.id)) own(`${where}“${m.name}” doesn't come before it.`);
        else if (!MESSAGE_DID[m.type][c.did]) own(`${where}choose what they did with “${m.name}”.`);
      }
    };
    if (b.kind === "message") {
      for (const p of outboundProblems(checkable(b))) own(lower(p));
      if (b.type === "tour" && b.content.autoStart === false) own("a tour in a series starts by itself.");
      if (b.type === "banner" && b.content.dismissible === false) own("let people close it: a banner in a series would otherwise stay for good.");
      if (!sentBy(b) && (!Number.isInteger(b.giveUpDays) || b.giveUpDays < 1 || b.giveUpDays > 90)) own("wait 1 to 90 days for it to be seen.");
    } else if (b.kind === "wait" || b.kind === "until") {
      if (!Number.isInteger(b.minutes) || b.minutes < 1 || b.minutes > MAX_WAIT_MINUTES) own("wait 1 minute to 180 days.");
      if (b.kind === "until") check(b.check);
    } else if (b.kind === "condition") {
      if (b.ways.length < 1 || b.ways.length > MAX_WAYS) own(`1 to ${MAX_WAYS} ways, besides everyone else.`);
      for (const w of b.ways) check(w.check, `“${w.name}”: `);
    } else if (b.kind === "split") {
      if (b.ways.length < 2 || b.ways.length > MAX_WAYS) own(`split people 2 to ${MAX_WAYS} ways.`);
      if (b.ways.some((w) => !Number.isInteger(w.percent) || w.percent < 1) || b.ways.reduce((n, w) => n + w.percent, 0) !== 100) own("the percentages add up to 100, each at least 1.");
    }
  }
  return out;
}
const lower = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

/** For each block, every block on some path to it (itself, only when a path goes round). */
export function blocksBefore(d: Pick<SeriesDefinition, "blocks">) {
  const out = new Map(d.blocks.map((b) => [b.id, new Set<string>()]));
  const next = new Map(d.blocks.map((b) => [b.id, waysOn(b).map((w) => w.to).filter((t) => out.has(t))]));
  for (const from of out.keys()) {
    const queue = [...next.get(from)!];
    const seen = new Set<string>();
    for (let to = queue.pop(); to !== undefined; to = queue.pop()) {
      if (seen.has(to)) continue;
      seen.add(to);
      out.get(to)!.add(from);
      queue.push(...next.get(to)!);
    }
  }
  return out;
}

/** What someone sent isn't a series: said in words. */
export class SeriesShapeError extends Error {}
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
/**
 * A series as sent, read into its shape: unknown fields dropped, names tidied, and anything that
 * couldn't be drawn or read back refused. What's merely unfinished stays, for `seriesProblems` to say.
 */
export function readDefinition(raw: unknown): SeriesDefinition {
  const no = (m: string): never => {
    throw new SeriesShapeError(m);
  };
  const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : no("That isn't a series."));
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : no("That isn't a series."));
  const number = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const group = (v: unknown): SegmentDefinition => (isGroup(v) ? v : no("Rules match all or any of a list."));
  const to = (v: unknown) => (typeof v === "string" && ID.test(v) ? v : "");
  const goes = (v: unknown): SeriesCheck => {
    const c = obj(v);
    if (c.by === "rules") return { by: "rules", rules: group(c.rules) };
    if (c.by === "event") return { by: "event", event: text(c.event, 100) };
    if (c.by === "message") return { by: "message", block: to(c.block), did: (["seen", "clicked", "replied", "finished"] as const).find((x) => x === c.did) ?? "seen" };
    return no("A check is on rules, an event or a message.");
  };
  const d = obj(raw);
  const entry = obj(d.entry);
  const blocks = list(d.blocks).map((x): SeriesBlock => {
    const b = obj(x);
    if (typeof b.id !== "string" || !ID.test(b.id)) no("Each block needs its own id.");
    const named = (v: Record<string, unknown>, name: string) => ({ id: ID.test(String(v.id)) ? String(v.id) : no("Each way on needs its own id."), name: text(v.name, 60) || name });
    const ways = (v: unknown) => {
      const w = list(v).map(obj);
      if (new Set(w.map((y) => y.id)).size !== w.length || w.some((y) => y.id === "else") || w.length > 20) no("Each way on needs its own id.");
      return w;
    };
    const base = named(b, "Block");
    if (b.kind === "message") {
      const type = SERIES_TYPES.find((t) => t === b.type) ?? no("A series sends chats, banners, posts, emails, texts, WhatsApp messages, surveys and tours.");
      if (!UUID.test(String(b.messageId))) no("Each message needs its own id.");
      return {
        ...base,
        kind: "message",
        messageId: String(b.messageId),
        type,
        content: obj(b.content) as OutboundContent,
        subscriptionTypeId: text(b.subscriptionTypeId, 100),
        sendTime: sentBy({ type, content: obj(b.content) as OutboundContent }) ? [] : (list(b.sendTime ?? []).map(obj) as SendTimeRule[]),
        quietHours: b.quietHours !== false,
        giveUpDays: number(b.giveUpDays),
        next: to(b.next),
        notSeen: to(b.notSeen),
      };
    }
    if (b.kind === "wait") return { ...base, kind: "wait", minutes: number(b.minutes), next: to(b.next) };
    if (b.kind === "until") return { ...base, kind: "until", check: goes(b.check), minutes: number(b.minutes), met: to(b.met), timedOut: to(b.timedOut) };
    if (b.kind === "condition") return { ...base, kind: "condition", ways: ways(b.ways).map((w, i) => ({ ...named(w, `Way ${i + 1}`), check: goes(w.check), to: to(w.to) })), else: to(b.else) };
    if (b.kind === "split") return { ...base, kind: "split", ways: ways(b.ways).map((w, i) => ({ ...named(w, `Way ${i + 1}`), percent: number(w.percent), to: to(w.to) })) };
    if (b.kind === "exit") return { ...base, kind: "exit" };
    return no("A block is a message, a wait, a condition, a split or an exit.");
  });
  if (blocks.length > MAX_BLOCKS * 2) no(`A series has ${MAX_BLOCKS} blocks at most.`);
  if (new Set(blocks.map((b) => b.id)).size !== blocks.length) no("Each block needs its own id.");
  const messages = blocks.flatMap((b) => (b.kind === "message" ? [b.messageId] : []));
  if (new Set(messages).size !== messages.length) no("Each message needs its own id.");
  const goal = d.goal ? obj(d.goal) : null;
  return {
    entry: { on: entry.on === "event" || entry.on === "workflow" ? entry.on : "audience", event: text(entry.event, 100) || null, segmentId: text(entry.segmentId, 100) || null, rules: group(entry.rules) },
    leaveWhenNoMatch: d.leaveWhenNoMatch !== false,
    repeatDays: d.repeatDays === null || d.repeatDays === undefined ? null : number(d.repeatDays),
    goal: goal ? { event: text(goal.event, 100), days: number(goal.days) } : null,
    holdoutPercent: number(d.holdoutPercent),
    start: to(d.start),
    blocks,
  };
}

export type SeriesLayout = Record<string, { x: number; y: number }>;
/** Blocks in columns by how far they are from the start, the ones nothing leads to last. */
export function seriesLayout(d: Pick<SeriesDefinition, "blocks" | "start">): SeriesLayout {
  const at = new Map(d.blocks.map((b) => [b.id, b]));
  // The longest way to each, so a block is always right of everything before it (a path that goes round stops).
  const depth = new Map<string, number>();
  const walk = (id: string, n: number, path: ReadonlySet<string>) => {
    if (!at.has(id) || path.has(id) || (depth.get(id) ?? 0) >= n) return;
    depth.set(id, n);
    for (const w of waysOn(at.get(id)!)) walk(w.to, n + 1, new Set([...path, id]));
  };
  walk(d.start, 1, new Set());
  const last = Math.max(0, ...depth.values()) + 1;
  const rows = new Map<number, number>();
  const out: SeriesLayout = { entry: { x: 0, y: 0 } };
  for (const b of d.blocks) {
    const col = depth.get(b.id) ?? last;
    out[b.id] = { x: col * 340, y: (rows.get(col) ?? 0) * 230 };
    rows.set(col, (rows.get(col) ?? 0) + 1);
  }
  return out;
}

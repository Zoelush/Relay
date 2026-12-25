import test from "node:test";
import assert from "node:assert/strict";
import { blankDefinition } from "../lib/outbound";
import { blankSeries, blocksBefore, duration, messageDefinition, readDefinition, seriesLayout, seriesProblems, SeriesShapeError, setWay, waysOn, type MessageBlock, type SeriesBlock, type SeriesDefinition } from "../lib/series";

/** A series' shape, its checks and its layout (phase 13, O9a; docs/OUTBOUND_STEP15.md). */
const banner = (id: string, next: string, x: Partial<MessageBlock> = {}): MessageBlock => ({
  id,
  name: id,
  kind: "message",
  messageId: crypto.randomUUID(),
  type: "banner",
  content: { ...blankDefinition("banner", "owner").content, text: "Hello" },
  subscriptionTypeId: "tips",
  sendTime: [],
  quietHours: false,
  giveUpDays: 7,
  next,
  notSeen: "",
  ...x,
});
const exit: SeriesBlock = { id: "exit", kind: "exit", name: "Exit" };
const series = (blocks: SeriesBlock[], x: Partial<SeriesDefinition> = {}): SeriesDefinition => ({ ...blankSeries(), start: blocks[0].id, blocks: [...blocks, exit], ...x });
const texts = (d: SeriesDefinition) => seriesProblems(d).map((p) => p.text);

test("a series: what stops it going live, said about the block it's about", () => {
  assert.deepEqual(texts(series([banner("hello", "exit")])), []);
  assert.deepEqual(texts(blankSeries()), ["Add at least one message."]);
  assert.deepEqual(texts(series([banner("hello", "")])), ["hello: “Once seen” doesn't lead anywhere. Connect it to a block, or to an Exit.", "Exit: nothing leads to it. Connect it, or remove it."]);
  // Not seen leads nowhere of its own: they go the usual way, so nothing's wrong.
  assert.deepEqual(waysOn(banner("hello", "exit")).map((w) => [w.id, w.label, w.fallback]), [["next", "Once seen", undefined], ["notSeen", "Not seen in 7 days", "exit"]]);
  assert.deepEqual(texts(series([banner("hello", "exit", { content: { text: "" }, giveUpDays: 0 })])).length, 4);
  assert.deepEqual(texts(series([banner("hello", "exit", { content: { text: "Hi", position: "top", dismissible: false } })])), ["hello: let people close it: a banner in a series would otherwise stay for good."]);

  // Round and round: refused, on every block of the circle.
  const round = series([banner("a", "wait"), { id: "wait", kind: "wait", name: "wait", minutes: 60, next: "a" }]);
  assert.deepEqual(texts(round).filter((x) => /forward/.test(x)), ["a: its path leads back to it. A series only goes forward.", "wait: its path leads back to it. A series only goes forward."]);
  // Two ways that meet again aren't a circle.
  const met: SeriesBlock = { id: "until", kind: "until", name: "until", check: { by: "event", event: "bought" }, minutes: 1440, met: "exit", timedOut: "b" };
  assert.deepEqual(texts(series([banner("a", "until"), met, banner("b", "exit")])), []);
  assert.deepEqual([...blocksBefore(series([banner("a", "until"), met, banner("b", "exit")])).get("exit")!].sort(), ["a", "b", "until"]);

  // A check on a message: one that comes before it, and something that type can be asked.
  const asks = (block: string, did: "seen" | "replied") => series([banner("a", "c"), { id: "c", kind: "condition", name: "c", ways: [{ id: "w1", name: "Yes", check: { by: "message", block, did }, to: "b" }], else: "exit" }, banner("b", "exit")]);
  assert.deepEqual(texts(asks("a", "seen")), []);
  assert.deepEqual(texts(asks("a", "replied")), ["c: “Yes”: choose what they did with “a”."]);
  assert.deepEqual(texts(asks("b", "seen")), ["c: “Yes”: “b” doesn't come before it."]);
  assert.deepEqual(texts(asks("exit", "seen")), ["c: “Yes”: choose the message."]);

  const split = (...percent: number[]) => series([{ id: "s", kind: "split", name: "s", ways: percent.map((p, i) => ({ id: "w" + i, name: "W" + i, percent: p, to: i ? "exit" : "m" })) }, banner("m", "exit")]);
  assert.deepEqual(texts(split(50, 50)), []);
  assert.deepEqual(texts(split(50, 40)), ["s: the percentages add up to 100, each at least 1."]);
  assert.deepEqual(texts(split(100)), ["s: split people 2 to 5 ways."]);
  assert.deepEqual(texts(series([banner("m", "exit")], { holdoutPercent: 10 })), ["A control group needs a goal to compare."]);
  assert.deepEqual(texts(series([banner("m", "exit")], { entry: { ...blankSeries().entry, on: "event", event: "bought" }, goal: { event: "bought", days: 7 } })), ["The goal can't be the event that starts it: everyone would reach it at once."]);
  assert.deepEqual(texts(series([banner("m", "exit")], { repeatDays: 0 })), ["Let people go through again after 1 to 365 days."]);
});

test("a series read from what's sent: its shape, or refused; its messages' definitions; its layout", () => {
  const d = series([banner("a", "exit")]);
  assert.deepEqual(readDefinition(JSON.parse(JSON.stringify(d))), d);
  assert.deepEqual(Object.keys(readDefinition({ ...d, more: 1, entry: { ...d.entry, listId: "x" } }).entry).sort(), ["event", "on", "rules", "segmentId"]);
  const bad = (x: unknown) => assert.throws(() => readDefinition(x), SeriesShapeError);
  bad(null);
  bad({ ...d, blocks: "no" });
  bad({ ...d, blocks: [exit, exit] });
  bad({ ...d, blocks: [{ ...exit, id: "a b" }] });
  bad({ ...d, blocks: [{ ...exit, kind: "loop" }] });
  bad({ ...d, blocks: [{ ...banner("a", ""), type: "news" }] });
  bad({ ...d, blocks: [{ ...banner("a", ""), messageId: "outbound-1" }] });
  bad({ ...d, blocks: [banner("a", "", { messageId: "11111111-1111-4111-8111-111111111111" }), banner("b", "", { messageId: "11111111-1111-4111-8111-111111111111" })] });
  bad({ ...d, blocks: [{ id: "c", kind: "condition", name: "c", ways: [{ id: "else", name: "x", check: { by: "event", event: "x" }, to: "" }], else: "" }] });
  // Nobody enters its messages but through the series, whatever's in the block.
  const def = messageDefinition(banner("a", "exit"));
  assert.deepEqual([def.delivery.mode, def.holdoutPercent, def.goal, def.reentry.mode], ["series", 0, null, "every"]);

  const placed = seriesLayout(series([{ id: "s", kind: "split", name: "s", ways: [{ id: "w0", name: "A", percent: 50, to: "m" }, { id: "w1", name: "B", percent: 50, to: "exit" }] }, banner("m", "exit"), banner("loose", "")]));
  assert.ok(placed.entry.x < placed.s.x && placed.s.x < placed.m.x && placed.m.x < placed.exit.x && placed.exit.x < placed.loose.x, JSON.stringify(placed));
  assert.ok(seriesLayout(series([banner("a", "b"), banner("b", "a")])).a, "one that goes round is still drawn");
  const s = series([{ id: "s", kind: "split", name: "s", ways: [{ id: "w0", name: "A", percent: 100, to: "" }] }]).blocks[0];
  assert.equal(waysOn(setWay(s, "w0", "exit"))[0].to, "exit");
  assert.deepEqual([duration(30), duration(60), duration(2880)], ["30 minutes", "1 hour", "2 days"]);
});

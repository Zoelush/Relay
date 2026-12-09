/**
 * The conversation list's width (agent/resize.tsx): kept within its limits, and never at the cost
 * of the conversation's room to be read.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { FOLD_BELOW, LIST_WIDTH, THREAD_MIN, clampListWidth } from "../agent/resize";

test("list width: kept between its narrowest and widest when there's room", () => {
  assert.equal(clampListWidth(100), LIST_WIDTH.min);
  assert.equal(clampListWidth(400.4), 400);
  assert.equal(clampListWidth(5000), LIST_WIDTH.max);
});

test("list width: the conversation keeps its room, but the list never goes below its narrowest", () => {
  // 900 shared: the list may take 900 - THREAD_MIN.
  assert.equal(clampListWidth(640, 900), 900 - THREAD_MIN);
  assert.equal(clampListWidth(300, 900), 300);
  // Too little room for both: the list stays at its narrowest (it can be folded away instead).
  assert.equal(clampListWidth(500, 500), LIST_WIDTH.min);
});

test("list width: folding starts well below the narrowest width, so a resize doesn't fold by accident", () => {
  assert(FOLD_BELOW > 0 && FOLD_BELOW <= LIST_WIDTH.min - 80);
});

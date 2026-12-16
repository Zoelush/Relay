/**
 * The conversation list's width (agent/resize.tsx): kept within its limits, and never at the cost
 * of the conversation's room to be read.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { FOLD_BELOW, LIST_WIDTH, THREAD_MIN, clampListWidth, roomForMenu } from "../agent/resize";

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

test("side menu: gives way once the list is at its narrowest and the conversation would go below its room", () => {
  const menu = 252; // 244 and its gap
  // 1280 × 800 with the details panel open (measured): menu shown, list at its narrowest, conversation 356.
  assert.equal(roomForMenu({ thread: 356, list: LIST_WIDTH.min, menuNow: menu, menu }), false);
  // The same window with the menu put away and the list back at 340: still no room, so it stays away.
  assert.equal(roomForMenu({ thread: 528, list: 340, menuNow: 0, menu }), false);
  // The details panel closed: room for both, and the menu comes back.
  assert.equal(roomForMenu({ thread: 528 + 328, list: 340, menuNow: 0, menu }), true);
  // Exactly THREAD_MIN left is enough; a pixel less is not.
  assert.equal(roomForMenu({ thread: THREAD_MIN + menu, list: LIST_WIDTH.min, menuNow: 0, menu }), true);
  assert.equal(roomForMenu({ thread: THREAD_MIN + menu - 1, list: LIST_WIDTH.min, menuNow: 0, menu }), false);
  // A folded list gives nothing more: its room is already the conversation's.
  assert.equal(roomForMenu({ thread: THREAD_MIN + menu - 1, list: 0, menuNow: 0, menu }), false);
});

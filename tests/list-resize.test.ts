/**
 * The conversation list's width (agent/resize.tsx): kept within its limits, and never at the cost
 * of the conversation's room to be read.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { FOLD_BELOW, LIST_WIDTH, THREAD_MIN, clampListWidth, roomForPanels } from "../agent/resize";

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

test("panels: the menu gives way once the list is at its narrowest, then the details panel", () => {
  const menu = 252; // 244 and its gap
  const details = 328; // 320 and its gap
  const room = (thread: number, list: number, menuNow: number, detailsNow: number, detailsOpen = true) =>
    roomForPanels({ thread, list, menuNow, menu, detailsNow, details, detailsOpen });
  // 1280 × 800 with the details panel open (measured): menu shown, list at its narrowest, conversation 356.
  assert.deepEqual(room(356, LIST_WIDTH.min, menu, details), { menu: false, details: true });
  // The same window with the menu put away and the list back at 340: still no room, so it stays away.
  assert.deepEqual(room(528, 340, 0, details), { menu: false, details: true });
  // The details panel closed: room for both, and the menu comes back.
  assert.deepEqual(room(528 + details, 340, 0, 0, false), { menu: true, details: true });
  // 1050 (measured): the menu away and the list at its narrowest still leave 378, so the details
  // panel gives way too; without it there's room for the menu again.
  assert.deepEqual(room(378, LIST_WIDTH.min, 0, details), { menu: true, details: false });
  // Given way, the answer is the same: what's shown never changes it.
  assert.deepEqual(room(378 + details - menu, LIST_WIDTH.min, menu, 0), { menu: true, details: false });
  // Closed, the details panel is still judged, so opening it never finds no room.
  assert.deepEqual(room(378 + details, LIST_WIDTH.min, 0, 0, false), { menu: true, details: false });
  // Exactly THREAD_MIN left is enough; a pixel less is not.
  assert.equal(room(THREAD_MIN + menu, LIST_WIDTH.min, 0, 0, false).menu, true);
  assert.equal(room(THREAD_MIN + menu - 1, LIST_WIDTH.min, 0, 0, false).menu, false);
  assert.equal(room(THREAD_MIN, LIST_WIDTH.min, 0, details).details, true);
  assert.equal(room(THREAD_MIN - 1, LIST_WIDTH.min, 0, details).details, false);
  // A folded list gives nothing more: its room is already the conversation's.
  assert.equal(room(THREAD_MIN + menu - 1, 0, 0, 0, false).menu, false);
  // A menu lying over the page takes no room (menu 0): only the details panel is judged.
  assert.deepEqual(roomForPanels({ thread: 300, list: 145, menuNow: 0, menu: 0, detailsNow: 0, details, detailsOpen: true }), { menu: true, details: false });
});

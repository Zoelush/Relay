import { test, expect, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";

/**
 * The conversation list's edge (agent/resize.tsx): dragged wider or narrower, past its narrowest to
 * fold the list away and back out again, worked from the keyboard, remembered in this browser, and
 * never squeezing the conversation.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 900 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9290, hostPort: 9291, inboxViews: true, longTimeline: true, exampleEmail: true });
});
test.afterAll(async () => {
  await relay?.close();
});

// By its place, not its role: folded away, the list leaves the accessibility tree.
const list = (page: Page) => page.locator(".pg-columns > .pg-list");
const thread = (page: Page) => page.getByRole("region", { name: "Conversation timeline" });
const edge = (page: Page) => page.getByRole("separator", { name: /conversation list/ });
const widthOf = async (_page: Page, region: ReturnType<typeof list>) =>
  region.evaluate((e) => Math.round(e.getBoundingClientRect().width));
async function open(page: Page) {
  await page.goto(relay.hostOrigin + "/agent");
  await expect(page.getByRole("status").filter({ hasText: "●" })).toHaveText("● Live");
  await expect(list(page).locator(".pg-card").first()).toBeVisible({ timeout: 15000 });
}
/** Drags the edge by dx pixels, in steps, as a hand would. */
async function drag(page: Page, dx: number) {
  const box = (await edge(page).boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 8 });
  await page.mouse.up();
}

test("the list's edge drags wider and narrower, folds the list away and back, works from the keyboard, and is remembered", async ({
  page,
}) => {
  await open(page);
  expect(await widthOf(page, list(page))).toBe(340);
  await expect(edge(page)).toHaveAttribute("aria-valuenow", "340");

  // Wider: the conversation gives the room, and a reload keeps it.
  const threadBefore = await widthOf(page, thread(page));
  await drag(page, 120);
  await expect.poll(() => widthOf(page, list(page))).toBe(460);
  expect(await widthOf(page, thread(page))).toBe(threadBefore - 120);
  await page.reload();
  await expect(list(page).locator(".pg-card").first()).toBeVisible({ timeout: 15000 });
  await expect.poll(() => widthOf(page, list(page))).toBe(460);

  // Narrower stops at the narrowest width...
  await drag(page, -230);
  await expect.poll(() => widthOf(page, list(page))).toBe(260);
  // ...and further folds the list away, giving the conversation all of it.
  await drag(page, -200);
  await expect(edge(page)).toHaveAccessibleName("Show the conversation list");
  await expect.poll(() => widthOf(page, list(page))).toBe(0);
  await expect(list(page).locator(".pg-card").first()).toBeHidden();
  await page.reload();
  await expect(edge(page)).toHaveAccessibleName("Show the conversation list");

  // Dragged back out, it comes back.
  await drag(page, 300);
  await expect(edge(page)).toHaveAccessibleName("Resize the conversation list");
  await expect.poll(() => widthOf(page, list(page))).toBe(300);
  await expect(list(page).locator(".pg-card").first()).toBeVisible();

  // The keyboard: arrows resize, Enter folds and unfolds.
  await edge(page).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(edge(page)).toHaveAttribute("aria-valuenow", "380");
  await page.keyboard.press("Enter");
  await expect(edge(page)).toHaveAttribute("aria-valuetext", "Folded away");
  await page.keyboard.press("Enter");
  await expect(edge(page)).toHaveAttribute("aria-valuenow", "380");

  // A double-click puts it back as it was at first, for good.
  const at = (await edge(page).boundingBox())!;
  await page.mouse.dblclick(at.x, at.y + at.height / 2);
  await expect.poll(() => widthOf(page, list(page))).toBe(340);
  await page.reload();
  await expect(list(page).locator(".pg-card").first()).toBeVisible({ timeout: 15000 });
  expect(await widthOf(page, list(page))).toBe(340);
});

test("the conversation is never squeezed: a wide list gives way to the details panel and a narrow window, and comes back; with storage blocked it still works for the visit", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await open(page);
  // As wide as it goes with nothing open beside it.
  await drag(page, 600);
  await expect.poll(() => widthOf(page, list(page))).toBe(640);

  // Opening a conversation brings its details panel: the list gives way, the conversation keeps 440.
  await list(page).locator(".pg-card").first().click();
  await expect(page.getByRole("complementary", { name: "Conversation details" })).toBeVisible();
  await expect.poll(() => widthOf(page, thread(page))).toBeGreaterThanOrEqual(440);
  expect(await widthOf(page, list(page))).toBeLessThan(640);
  // A wider window, and the chosen width is back; narrower again, it gives way again.
  await page.setViewportSize({ width: 2000, height: 900 });
  await expect.poll(() => widthOf(page, list(page))).toBe(640);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(() => widthOf(page, thread(page))).toBeGreaterThanOrEqual(440);
  // Dragging further can't take the conversation's room either.
  await drag(page, 300);
  await expect.poll(() => widthOf(page, thread(page))).toBeGreaterThanOrEqual(440);

  // With storage blocked, the edge still works for the visit and starts fresh after.
  const blocked = await page.context().newPage();
  blocked.on("pageerror", (e) => errors.push(e.message));
  await blocked.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get: () => {
        throw new DOMException("Blocked for this test", "SecurityError");
      },
    });
  });
  await open(blocked);
  expect(await widthOf(blocked, list(blocked))).toBe(340);
  await drag(blocked, 100);
  await expect.poll(() => widthOf(blocked, list(blocked))).toBe(440);
  await blocked.reload();
  await expect(list(blocked).locator(".pg-card").first()).toBeVisible({ timeout: 15000 });
  expect(await widthOf(blocked, list(blocked))).toBe(340);
  expect(errors).toEqual([]);
});

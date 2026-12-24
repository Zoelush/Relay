import { test, expect, type Page } from "./test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";
import { getIdentity } from "../../server/people";
import { setSubscription } from "../../server/subscriptions";

/**
 * Tooltips (phase 13, O7a; docs/OUTBOUND_STEP11.md), end to end with the demo's seed: "Tooltip:
 * reply alerts" (live, on the demo page's "Enable reply notifications", on pages with "tooltips" in
 * the address) and the draft "Tooltip: asking for help". Happy path: Grace points at the button and
 * reads it, moves into it, reaches it and its link by keyboard, and closes it with Escape; a manager
 * writes a new one, with what's missing said first, and sets it live; it opens from its marker; the
 * numbers and the element's health show. On a phone the marker is there without being asked for.
 * Failure path: the element gone, covered, scrolled away, or behind a dialog, nothing floats; brought
 * back, so is the tooltip; one that's never there is reported, on the message and in the list; a
 * selector no browser reads harms nothing; someone who opted out has none; and the page itself is
 * never changed.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9370, hostPort: 9371, inboxViews: true, aiAgent: false, examplePeople: true, exampleOutbound: true, exampleTooltips: true });
});
test.afterAll(async () => {
  await relay?.close();
});
const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (db) => (await db.query<T>(text, values)).rows);
const site = async (page: Page, path: string) => {
  const ready = page.waitForResponse((r) => r.url().endsWith("/v1/messenger/due"), { timeout: 15000 });
  await page.goto(relay.hostOrigin + path);
  await ready;
};
const bubble = (page: Page) => page.locator("relay-tooltips .bubble");
const alerts = (page: Page) => page.getByRole("button", { name: "Enable reply notifications", exact: true });
/** The bubble is beside its element, on the screen, and not over it. */
const beside = async (page: Page, target = alerts(page)) => {
  const [b, t] = [(await bubble(page).boundingBox())!, (await target.boundingBox())!];
  const view = page.viewportSize()!;
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.y).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(view.width);
  expect(b.y + b.height).toBeLessThanOrEqual(view.height);
  expect(b.x + b.width <= t.x || b.x >= t.x + t.width || b.y + b.height <= t.y || b.y >= t.y + t.height).toBe(true);
  // Its nearest edge is a few pixels from the element.
  const gap = Math.max(b.x - (t.x + t.width), t.x - (b.x + b.width), b.y - (t.y + t.height), t.y - (b.y + b.height));
  expect(gap).toBeLessThanOrEqual(12);
};

test("Grace points at the button, reaches it by keyboard and follows its link; a new one is written, set live and opened from its marker", async ({ browser, page }) => {
  const grace = await (await browser.newContext({ viewport: { width: 1100, height: 800 } })).newPage();
  await site(grace, "/?user=grace-demo");
  await expect(alerts(grace)).toBeVisible();
  // Not on this page: its rule says which.
  await expect(grace.locator("relay-tooltips")).toHaveCount(0);
  await site(grace, "/tooltips?user=grace-demo");
  await expect(grace.locator("relay-tooltips")).toHaveCount(1);
  const own = await grace.locator("article").innerHTML();
  await expect(async () => {
    await grace.mouse.move(5, 5);
    await alerts(grace).hover();
    await expect(bubble(grace)).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 15000 });
  await expect(bubble(grace)).toContainText("Never miss a reply");
  await expect(bubble(grace)).toContainText("Your browser tells you when we answer, even on another tab.");
  await beside(grace);
  // The page's own aggressive styles don't reach it.
  expect(await bubble(grace).evaluate((el) => getComputedStyle(el).fontFamily)).toContain("system-ui");
  // Into it, it stays; away from both, it goes.
  await bubble(grace).hover();
  await grace.waitForTimeout(400);
  await expect(bubble(grace)).toBeVisible();
  await grace.mouse.move(5, 5);
  await expect(bubble(grace)).toBeHidden();

  // By keyboard: focus opens it and says it; Tab goes to its link, and on to the page's next one.
  await grace.getByRole("button", { name: "Open support", exact: true }).focus();
  await grace.keyboard.press("Tab");
  await expect(alerts(grace)).toBeFocused();
  await expect(bubble(grace)).toBeVisible();
  await expect(grace.locator("relay-tooltips").getByRole("status")).toHaveText("Never miss a reply. Your browser tells you when we answer, even on another tab.");
  const link = bubble(grace).getByRole("link", { name: "How alerts work" });
  await expect(link).toHaveAttribute("href", "https://acme.example/alerts");
  await grace.keyboard.press("Tab");
  await expect(link).toBeFocused();
  await grace.waitForTimeout(400);
  await expect(bubble(grace)).toBeVisible();
  await grace.keyboard.press("Shift+Tab");
  await expect(alerts(grace)).toBeFocused();
  await grace.keyboard.press("Tab");
  await grace.keyboard.press("Tab");
  await expect(grace.getByRole("link", { name: "Open the local agent inbox" })).toBeFocused();
  await expect(bubble(grace)).toBeHidden();
  await grace.keyboard.press("Shift+Tab");
  await expect(bubble(grace)).toBeVisible();
  await grace.keyboard.press("Escape");
  await expect(bubble(grace)).toBeHidden();
  await expect(alerts(grace)).toBeFocused();
  // Its link, pressed: recorded even as the page is left.
  await grace.route("https://acme.example/**", (r) => r.fulfill({ body: "<h1>Alerts</h1>", contentType: "text/html" }));
  await grace.mouse.move(5, 5);
  await alerts(grace).hover();
  await link.click();
  await expect(grace.getByRole("heading", { name: "Alerts" })).toBeVisible();
  await expect.poll(async () => (await sql("SELECT seen_at IS NOT NULL AS opened,clicked_at IS NOT NULL AS clicked,anchor_found_at IS NOT NULL AS found FROM outbound_entries WHERE message_id='tooltip-alerts'"))[0]).toEqual({ opened: true, clicked: true, found: true });
  // Nothing on the page was changed.
  await site(grace, "/tooltips?user=grace-demo");
  await expect(grace.locator("relay-tooltips")).toHaveCount(1);
  expect(await grace.locator("article").innerHTML()).toBe(own);

  // A manager writes another: what's missing first, then live.
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByLabel("Content type").selectOption("tooltip");
  await expect(page.getByRole("table", { name: "Messages" }).getByRole("row", { name: /Tooltip: reply alerts/ })).toContainText("100% opened");
  await page.getByRole("button", { name: "New message" }).click();
  const form = page.getByRole("form", { name: "New message" });
  await form.getByLabel("Title").fill("Prices");
  await form.getByLabel("Type").selectOption("tooltip");
  await form.getByRole("button", { name: "Create" }).click();
  const problems = page.getByRole("list", { name: "What stops it going live" });
  await expect(problems).toContainText("Write the tooltip (300 characters at most).");
  await expect(problems).toContainText("Its element: the tag your developer gave it");
  await expect(page.getByRole("region", { name: "A/B test" })).toHaveCount(0);
  await page.getByLabel("Tooltip text").fill("Every plan, side by side.");
  await expect(page.getByRole("figure", { name: "Preview" })).toContainText("Every plan, side by side.");
  const way = page.getByRole("group", { name: "How to find it" });
  await way.getByLabel("Find it by").selectOption("selector");
  await way.getByLabel("CSS selector", { exact: true }).fill("h1 >");
  await expect(way).toContainText("That isn't a CSS selector.");
  await way.getByLabel("CSS selector", { exact: true }).fill("article h1");
  await expect(way).not.toContainText("That isn't a CSS selector.");
  await page.getByLabel("Subscription type").selectOption({ label: "Product tips" });
  await page.getByRole("button", { name: "Add page rule" }).click();
  await page.getByLabel("Page rule 1: address").fill("tooltips");
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByLabel("Message state")).toHaveText("Live");
  await expect(page.getByLabel("Its element")).toContainText("Nobody has been on one of its pages yet");

  // A heading can't be reached by keyboard, so it gets a marker beside it.
  await site(grace, "/tooltips?user=grace-demo");
  const marker = grace.getByRole("button", { name: "Hint: Every plan, side by side." });
  await expect(marker).toBeVisible();
  // Beside its words, not at the far edge of a heading as wide as the page.
  const heading = grace.getByRole("heading", { level: 1 });
  const wordsEnd = await heading.evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().right; });
  expect(Math.abs((await marker.boundingBox())!.x - wordsEnd)).toBeLessThanOrEqual(4);
  await marker.click();
  await expect(marker).toHaveAttribute("aria-expanded", "true");
  await expect(bubble(grace)).toHaveText("Every plan, side by side.");
  await grace.mouse.click(5, 400);
  await expect(bubble(grace)).toBeHidden();
  await marker.focus();
  await grace.keyboard.press("Enter");
  await expect(bubble(grace)).toBeVisible();
  await grace.keyboard.press("Escape");
  await expect(bubble(grace)).toBeHidden();
  await expect(marker).toBeFocused();
  await expect.poll(async () => (await sql("SELECT count(*)::int AS n FROM outbound_entries e JOIN outbound_messages m ON m.id=e.message_id WHERE m.title='Prices' AND seen_at IS NOT NULL AND anchor_found_at IS NOT NULL"))[0].n).toBe(1);
  await page.reload();
  const numbers = page.getByRole("table", { name: "Message numbers" });
  await expect(numbers.getByRole("row", { name: /^People who could open it/ })).toHaveText(/1$/);
  await expect(numbers.getByRole("row", { name: /^Opened it/ })).toHaveText(/1 \(100%\)/);
  await expect(page.getByLabel("Its element")).toContainText("Its element was found for 1 person");

  // On a phone there's nothing to point with: the marker's there, and opens it, on the screen.
  const phone = await (await browser.newContext({ viewport: { width: 375, height: 700 }, hasTouch: true, isMobile: true })).newPage();
  await site(phone, "/tooltips?user=grace-demo");
  const touch = phone.getByRole("button", { name: "Hint: Never miss a reply" });
  await expect(touch).toBeVisible();
  await touch.tap();
  await expect(bubble(phone)).toContainText("Never miss a reply");
  const box = (await bubble(phone).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(375);
});

test("its element gone, covered or out of sight, nothing floats; never there, it's reported; a bad selector harms nothing; opted out, none", async ({ browser, page }) => {
  const errors: string[] = [];
  const sam = await (await browser.newContext({ viewport: { width: 1100, height: 800 } })).newPage();
  sam.on("pageerror", (e) => errors.push(e.message));
  // The draft goes live with a marker, on "Open support"; a second can't be found, by any way.
  const draft = (await sql("SELECT draft FROM outbound_messages WHERE id='tooltip-support'"))[0].draft;
  await sql("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) VALUES('demo','tooltip-support',1,$1,'owner')", [JSON.stringify(draft)]);
  await sql("UPDATE outbound_messages SET state='live',live_version=1 WHERE id='tooltip-support'");
  const lost = { ...draft, content: { ...draft.content, targets: [{ by: "selector", value: "::nonsense((" }, { by: "tag", value: "gone" }, { by: "text", value: "Not here" }] } };
  await sql("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,live_version,created_by,updated_by) VALUES('demo','tooltip-lost','tooltip','Tooltip: lost','live',$1,1,'owner','owner')", [JSON.stringify(lost)]);
  await sql("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) VALUES('demo','tooltip-lost',1,$1,'owner')", [JSON.stringify(lost)]);
  await site(sam, "/tooltips?user=sam-tips");
  const marker = sam.locator("relay-tooltips").getByRole("button", { name: /^Hint: Ask us anything/, includeHidden: true });
  await expect(marker).toHaveCount(1);
  await expect(marker).toBeVisible();
  await marker.click();
  await expect(bubble(sam)).toBeVisible();
  const support = sam.getByRole("button", { name: "Open support", exact: true });
  // Clear of its element, not only of its marker.
  await beside(sam, support);

  // It follows its element as the page moves.
  await sam.evaluate(() => ((document.querySelector("article") as HTMLElement).style.marginTop = "120px"));
  await expect.poll(async () => { const [m, t] = [(await marker.boundingBox())!, (await support.boundingBox())!]; return Math.abs(m.y + m.height / 2 - (t.y + t.height / 2)) < 2; }).toBe(true);
  await expect(bubble(sam)).toBeVisible();
  // Covered by something of the page's: gone with it, and back after.
  await sam.evaluate(() => { const d = document.createElement("div"); d.id = "cover"; d.style.cssText = "position:fixed;inset:0;background:#fff;z-index:10"; document.body.appendChild(d); });
  await expect(marker).toBeHidden();
  await expect(bubble(sam)).toBeHidden();
  await sam.evaluate(() => document.getElementById("cover")!.remove());
  await expect(marker).toBeVisible();
  // Behind a dialog of the browser's own.
  await sam.evaluate(() => { const d = document.createElement("dialog"); d.id = "ask"; d.textContent = "Sure?"; document.body.appendChild(d); d.showModal(); });
  await expect(marker).toBeHidden();
  await sam.evaluate(() => document.getElementById("ask")!.remove());
  await expect(marker).toBeVisible();
  // Scrolled off the screen, and back.
  await sam.evaluate(() => { document.body.style.height = "4000px"; scrollTo(0, 2000); });
  await expect(marker).toBeHidden();
  await sam.evaluate(() => scrollTo(0, 0));
  await expect(marker).toBeVisible();
  // Taken out while it's open, then put back, as a page's framework does.
  await marker.click();
  await expect(bubble(sam)).toBeVisible();
  await sam.evaluate(() => { const b = document.getElementById("open-support")!; b.id = "renamed"; });
  await expect(marker).toHaveCount(0);
  await expect(bubble(sam)).toBeHidden();
  await sam.evaluate(() => (document.getElementById("renamed")!.id = "open-support"));
  await expect(marker).toBeVisible();

  // The lost one is reported after ten seconds, on its page and in the list; the page is unharmed.
  await expect.poll(async () => (await sql("SELECT anchor_missing_at IS NOT NULL AS missing FROM outbound_entries WHERE message_id='tooltip-lost'"))[0], { timeout: 20000 }).toEqual({ missing: true });
  expect(errors).toEqual([]);
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await expect(page.getByRole("row", { name: /Tooltip: lost/ })).toContainText("Element not found");
  await expect(page.getByRole("row", { name: /Tooltip: asking for help/ })).not.toContainText("Element not found");
  await page.getByRole("button", { name: "Tooltip: lost" }).click();
  await expect(page.getByLabel("Its element")).toContainText("Its element hasn't been found: 1 person had a page without it");
  await expect(page.getByLabel("Its element")).toContainText("/tooltips.");

  // Paused, it's gone from the next page; opted out, all of them are.
  await tenant(relay.db.connect, "demo", async (q) => {
    const { contactId } = await getIdentity(q, "demo", "user", "sam-tips", {});
    await setSubscription(q, "demo", contactId, "product-tips", "opted_out", "preference_page", null);
  });
  await sam.evaluate(() => history.pushState({}, "", location.pathname + "/2" + location.search));
  await expect(sam.locator("relay-tooltips")).toHaveCount(0);
  expect(errors).toEqual([]);
});

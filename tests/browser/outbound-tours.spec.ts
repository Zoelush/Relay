import { test, expect, type Page } from "./test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * Product tours (phase 13, O8a; docs/OUTBOUND_STEP13.md), end to end with the demo's seed: "Tour:
 * welcome" (live, on pages with "tours" in the address: a step beside "Open support", one that waits
 * for "Enable reply notifications" to be pressed, and one on /reports) and the draft "Tour: look
 * around", with choices. Happy path: it starts by itself once for Grace, goes on when she presses the
 * button it points at, takes her to the next page and finishes there; asked for, it starts again; a
 * manager writes one with choices, with what's missing said first, and sets it live; it's started
 * from the site and from a checklist's task, by keyboard; an event moves a step on; the numbers show
 * it all. Failure path: an element that isn't there starts nothing and uses nobody's one time; one
 * that goes missing ends the tour quietly and is reported, on the message and in the list; closed, it
 * stays closed; paused, it ends on the next page; covered, it hides; and the page is never changed.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9390, hostPort: 9391, inboxViews: true, aiAgent: false, examplePeople: true, exampleOutbound: true, exampleTours: true, exampleChecklists: true, helpArticles: true });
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
const bubble = (page: Page) => page.locator("relay-tour .bubble");
const ring = (page: Page) => page.locator("relay-tour .ring");
const support = (page: Page) => page.getByRole("button", { name: "Open support", exact: true });
const alerts = (page: Page) => page.getByRole("button", { name: "Enable reply notifications", exact: true });
/** The ring is round its element, and the bubble beside it, on the screen and not over it. */
const beside = async (page: Page, target: ReturnType<Page["locator"]>) => {
  await expect(async () => {
    const [b, r, t] = [(await bubble(page).boundingBox())!, (await ring(page).boundingBox())!, (await target.boundingBox())!];
    const view = page.viewportSize()!;
    expect(b.x >= 0 && b.y >= 0 && b.x + b.width <= view.width && b.y + b.height <= view.height).toBe(true);
    expect(b.x + b.width <= t.x || b.x >= t.x + t.width || b.y + b.height <= t.y || b.y >= t.y + t.height).toBe(true);
    expect(Math.abs(r.x + r.width / 2 - (t.x + t.width / 2))).toBeLessThanOrEqual(2);
    expect(r.width).toBeGreaterThanOrEqual(t.width);
  }).toPass({ timeout: 5000 });
};
const entry = async (message: string) => (await sql("SELECT e.asked,e.tour_state AS state,e.tour_step AS step,e.finished_at IS NOT NULL AS finished FROM outbound_entries e WHERE e.message_id=$1 ORDER BY e.entered_at DESC LIMIT 1", [message]))[0];

test("it starts by itself once, goes on as she presses what it points at, and finishes on the next page; asked for, it starts again", async ({ browser, page }) => {
  const grace = await (await browser.newContext({ viewport: { width: 1100, height: 800 } })).newPage();
  await site(grace, "/?user=grace-demo");
  await expect(support(grace)).toBeVisible();
  await expect(grace.locator("relay-tour")).toHaveCount(0);
  await site(grace, "/tours?user=grace-demo");
  const own = await grace.locator("article").innerHTML();
  await expect(bubble(grace)).toContainText("Welcome to Acme");
  await expect(bubble(grace)).toContainText("Step 1 of 3");
  await expect(grace.getByRole("dialog", { name: "Welcome to Acme" })).toBeVisible();
  await beside(grace, support(grace));
  // The page's own aggressive styles don't reach it, and nothing on the page was changed.
  expect(await bubble(grace).evaluate((el) => getComputedStyle(el).fontFamily)).toContain("system-ui");
  expect(await grace.locator("article").innerHTML()).toBe(own);

  // By keyboard to the next step, which waits for her to press the page's own button.
  await expect(bubble(grace)).toBeFocused();
  await grace.keyboard.press("Tab");
  await expect(bubble(grace).getByRole("button", { name: "Next" })).toBeFocused();
  await grace.keyboard.press("Enter");
  await expect(bubble(grace)).toContainText("Turn on alerts");
  await expect(bubble(grace)).toContainText("Step 2 of 3");
  await expect(bubble(grace)).toBeFocused();
  await expect(bubble(grace).getByRole("button", { name: "Next" })).toHaveCount(0);
  await beside(grace, alerts(grace));
  await grace.keyboard.press("Tab");
  await expect(bubble(grace).getByRole("button", { name: "Go to this part of the page" })).toBeFocused();
  await grace.keyboard.press("Enter");
  await expect(alerts(grace)).toBeFocused();
  // It's the page's button that's pressed: the ring takes no clicks. Then on to the next page.
  await alerts(grace).click();
  await expect(grace).toHaveURL(relay.hostOrigin + "/reports", { timeout: 15000 });
  await expect(bubble(grace)).toContainText("Your reports", { timeout: 15000 });
  await beside(grace, grace.getByRole("link", { name: "Open the local agent inbox" }));
  // Somewhere else by her own choice, she isn't taken back; there again, it's where she left it.
  await site(grace, "/?user=grace-demo");
  await grace.waitForTimeout(2500);
  await expect(bubble(grace)).toBeHidden();
  await expect(grace).toHaveURL(/user=grace-demo$/);
  await site(grace, "/reports");
  await expect(bubble(grace)).toContainText("Your reports");
  await bubble(grace).getByRole("button", { name: "Done" }).click();
  await expect(grace.locator("relay-tour")).toHaveCount(0);
  await expect.poll(() => entry("tour-welcome")).toEqual({ asked: false, state: "finished", step: "reports", finished: true });

  // Once: not again by itself. Asked for, from the site, it is.
  await site(grace, "/tours?user=grace-demo");
  await grace.waitForTimeout(700);
  await expect(bubble(grace)).toHaveCount(0);
  await grace.evaluate(() => (window as any).Relay("startTour", "tour-welcome"));
  await expect(bubble(grace)).toContainText("Welcome to Acme");
  // Closed with Escape, it stays closed on the next page.
  await grace.keyboard.press("Escape");
  await expect(grace.locator("relay-tour")).toHaveCount(0);
  await expect.poll(() => entry("tour-welcome")).toEqual({ asked: false, state: "closed", step: "help", finished: true });
  await site(grace, "/tours?user=grace-demo");
  await grace.waitForTimeout(700);
  await expect(bubble(grace)).toHaveCount(0);
  expect(await grace.evaluate(() => (window as any).relayViolations)).toEqual([]);

  // The numbers, each step's, and hers.
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByLabel("Content type").selectOption("tour");
  await expect(page.getByRole("table", { name: "Messages" }).getByRole("row", { name: /Tour: welcome/ })).toContainText("100% finished");
  await page.goto(relay.hostOrigin + "/agent#outbound/m/tour-welcome");
  const numbers = page.getByRole("table", { name: "Message numbers" });
  await expect(numbers.getByRole("row", { name: /^Finished/ })).toHaveText(/Finished\s*1 \(100%\)/);
  await expect(page.getByRole("table", { name: "Its steps" }).getByRole("row", { name: /^3\. Your reports/ })).toHaveText(/1\s*0$/);
  await expect(page.getByRole("table", { name: "Who it reached" }).getByRole("row").nth(1)).toContainText("By itself");
});

test("one with choices is written, with what's missing said first, set live, and started from the site and a checklist's task; an event moves it on", async ({ browser, page }) => {
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByRole("button", { name: "New message" }).click();
  const form = page.getByRole("form", { name: "New message" });
  await form.getByLabel("Title").fill("Show me around");
  await form.getByLabel("Type").selectOption("tour");
  await form.getByRole("button", { name: "Create" }).click();
  const problems = page.getByRole("list", { name: "What stops it going live" });
  await expect(problems).toContainText("Add its steps: 1 to 20.");
  await expect(page.getByRole("heading", { name: "A/B test" })).toHaveCount(0);

  await page.getByLabel("Start it by itself, once a person").uncheck();
  await expect(page.getByLabel("Control group (%)")).toHaveCount(0);
  const add = page.getByRole("button", { name: "Add a step" });
  await add.click();
  await page.getByLabel("Step 1: title (optional)").fill("What are you here for?");
  await page.getByLabel("Step 1: text").fill("Choose one.");
  await add.click();
  await page.getByLabel("Step 2: text").fill("Export a report to go on.");
  await page.getByLabel("Step 2: it moves on when").selectOption("event");
  await page.getByLabel("Step 2: event").selectOption("exported report");
  await page.getByLabel("Step 2: then").selectOption("end");
  await add.click();
  await page.getByLabel("Step 3: text").fill("Help is here.");
  await page.getByLabel("Step 3: where").selectOption("element");
  await page.getByRole("group", { name: "Step 3" }).getByLabel(/tag/i).last().fill("reply-alerts");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(problems).toContainText("Step 3: nothing leads to it.");
  await page.getByRole("button", { name: "Step 1: add a button" }).click();
  await page.getByLabel("Step 1: button 1 label").fill("Reports");
  await page.getByRole("button", { name: "Step 1: add a button" }).click();
  await page.getByLabel("Step 1: button 2 label").fill("Help");
  await page.getByLabel("Step 1: button 2 goes to").selectOption({ label: "Step 3: Help is here." });
  await page.getByLabel("Subscription type").selectOption({ label: "Product tips" });
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(problems).toHaveCount(0);
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByLabel("Message state")).toHaveText("Live");
  const id = (await sql("SELECT id FROM outbound_messages WHERE title='Show me around'"))[0].id as string;
  await expect(page.getByText(`Relay("startTour", "${id}")`)).toBeVisible();

  // From the site's own button, on a phone: the choice, the other step, and the end.
  const phone = await (await browser.newContext({ viewport: { width: 390, height: 780 } })).newPage();
  await site(phone, "/?user=phone-demo");
  await phone.evaluate((x) => (window as any).Relay("startTour", x), id);
  await expect(bubble(phone)).toContainText("What are you here for?");
  await expect(bubble(phone)).not.toContainText("Step 1 of");
  await expect(ring(phone)).toBeHidden();
  await bubble(phone).getByRole("button", { name: "Help" }).click();
  await expect(bubble(phone)).toContainText("Help is here.");
  await beside(phone, alerts(phone));
  await bubble(phone).getByRole("button", { name: "Done" }).click();
  await expect.poll(() => entry(id)).toMatchObject({ asked: true, state: "finished", finished: true });

  // From a checklist's task, inside the messenger, which gives way to it; the event ends it.
  const def = (await sql("SELECT definition FROM outbound_versions WHERE message_id='checklist-start'"))[0].definition;
  def.content.tasks = [{ id: "look", title: "Look around", text: "", event: null, action: { kind: "tour", label: "Show me", tourId: id } }];
  await sql("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) VALUES('demo','checklist-start',2,$1,'owner')", [JSON.stringify(def)]);
  await sql("UPDATE outbound_messages SET live_version=2 WHERE id='checklist-start'");
  const lin = await (await browser.newContext()).newPage();
  await site(lin, "/?user=lin-demo");
  await support(lin).click();
  const frame = () => lin.frames().find((f) => f.url().includes("/messenger/frame.html"))!;
  await expect.poll(() => !!frame(), { timeout: 15000 }).toBe(true);
  await frame().getByRole("button", { name: /^Get started with Acme/ }).click({ timeout: 15000 });
  await frame().getByRole("button", { name: "Show me" }).click();
  await expect(bubble(lin)).toContainText("What are you here for?");
  await expect(bubble(lin)).toBeFocused();
  await bubble(lin).getByRole("button", { name: "Reports" }).click();
  await expect(bubble(lin)).toContainText("Export a report to go on.");
  await lin.evaluate(() => (window as any).Relay("track", { name: "exported report" }));
  await expect(lin.locator("relay-tour")).toHaveCount(0);
  await expect.poll(() => entry(id)).toMatchObject({ asked: true, state: "finished" });
  await page.reload();
  await expect(page.getByRole("table", { name: "Its steps" }).getByRole("row", { name: /^1\. What are you here for/ })).toContainText("Reports: 1 · Help: 1");
  await expect(page.getByRole("table", { name: "Message numbers" }).getByRole("row", { name: /^Started it themselves/ })).toHaveText(/2 \(100%\)/);
});

test("an element that isn't there starts nothing, or ends it quietly, and is reported; covered, it hides; paused, it ends on the next page", async ({ browser, page }) => {
  // Without its first element: nothing starts, it's said once, and it's still theirs to have.
  const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const ada = await context.newPage();
  // Its element is hidden on this page only.
  await ada.addInitScript(() => {
    if (location.search.includes("without")) addEventListener("DOMContentLoaded", () => document.getElementById("open-support")!.style.setProperty("display", "none"));
  });
  // The demo's chat for new people comes first: a tour waits for the page after.
  await site(ada, "/tours?user=ada-demo&without");
  await expect(ada.locator("relay-tour")).toHaveCount(0);
  const absent = ada.waitForRequest((r) => r.url().endsWith("/v1/messenger/tour") && r.postDataJSON().action === "absent", { timeout: 25000 });
  await site(ada, "/tours?user=ada-demo&without");
  await expect(ada.locator("relay-tour")).toHaveCount(1);
  await absent;
  await expect.poll(async () => (await sql("SELECT step_id,missing_page FROM outbound_tour_steps WHERE missing_at IS NOT NULL")).length).toBe(1);
  expect((await sql("SELECT 1 FROM outbound_entries e JOIN contacts c ON c.id=e.contact_id WHERE e.message_id='tour-welcome' AND c.external_id='ada-demo'")).length).toBe(0);
  await site(ada, "/tours?user=ada-demo");
  await expect(bubble(ada)).toContainText("Welcome to Acme");

  // Under something of the page's, it hides; back, it's back. Scrolled away, it waits at the foot.
  await ada.evaluate(() => {
    const cover = document.createElement("div");
    cover.id = "cover";
    cover.style.cssText = "position:fixed;inset:0;z-index:99";
    document.body.appendChild(cover);
  });
  await expect(bubble(ada)).toBeHidden();
  await ada.evaluate(() => document.getElementById("cover")!.remove());
  await expect(bubble(ada)).toBeVisible();
  await ada.evaluate(() => {
    document.body.style.paddingBottom = "3000px";
    scrollTo(0, 1500);
  });
  await expect(ring(ada)).toBeHidden();
  await expect(bubble(ada)).toBeVisible();
  const foot = (await bubble(ada).boundingBox())!;
  expect(foot.y + foot.height).toBeGreaterThan(700);

  // Its next element taken off the page: it ends without a word, and says which step.
  await ada.evaluate(() => document.getElementById("notifications")!.remove());
  await bubble(ada).getByRole("button", { name: "Next" }).click();
  await expect(bubble(ada)).toBeHidden();
  await expect(ada.locator("relay-tour")).toHaveCount(0, { timeout: 20000 });
  await expect.poll(() => entry("tour-welcome")).toMatchObject({ state: "missing", step: "alerts" });

  // Paused while someone's in it: gone on their next page.
  const pat = await (await browser.newContext()).newPage();
  await site(pat, "/?user=pat-demo");
  await site(pat, "/tours?user=pat-demo");
  await expect(bubble(pat)).toContainText("Welcome to Acme");
  await site(pat, "/?user=pat-demo");
  await expect(bubble(pat)).toContainText("Welcome to Acme");
  // Reported, once enough people have met it without.
  await sql("UPDATE outbound_tour_steps SET shown_at=NULL WHERE step_id='alerts'");
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByLabel("Content type").selectOption("tour");
  await expect(page.getByRole("table", { name: "Messages" }).getByRole("row", { name: /Tour: welcome/ })).toContainText("Element not found");
  await page.goto(relay.hostOrigin + "/agent#outbound/m/tour-welcome");
  await expect(page.getByRole("group", { name: "Step 2 is missing" })).toBeVisible();
  await sql("UPDATE outbound_messages SET state='paused' WHERE id='tour-welcome'");
  await site(pat, "/?user=pat-demo");
  await pat.waitForTimeout(700);
  await expect(bubble(pat)).toHaveCount(0);
  expect(await pat.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith("relay:tour")))).toEqual([]);
  // One that isn't there to start: refused, and nothing on the page.
  expect(await pat.evaluate(() => new Promise((said) => {
    addEventListener("relay:error", (e) => said((e as CustomEvent).detail.message), { once: true });
    void (window as any).Relay("startTour", "nope");
  }))).toBe("That tour isn't available.");
  await expect(pat.locator("relay-tour")).toHaveCount(0);
});

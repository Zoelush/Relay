import { test, expect, type FrameLocator, type Page } from "./test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * Building on the customer's site (phase 13, O8b; docs/OUTBOUND_STEP14.md), end to end on the demo's
 * page, whose own styles and content policy are hostile. Happy path: from a tour in Outbound, the
 * page opens in a new tab with Relay's panel; an element is chosen by pressing it, which the page
 * never hears of; steps are written, on two pages; the tour is tried across them, counted nowhere;
 * the draft is in Relay when they come back, and set live there; a tooltip too. Failure path: a link
 * used twice, a site that isn't theirs, an element with no name of its own, a change made in Relay
 * meanwhile (kept by neither side unasked), a missing element in a preview, and the visit leaves no
 * visitor behind.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9400, hostPort: 9401, inboxViews: true, aiAgent: false, examplePeople: true, exampleOutbound: true });
});
test.afterAll(async () => {
  await relay?.close();
});
const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (db) => (await db.query<T>(text, values)).rows);
const panelOf = (page: Page) => page.frameLocator("relay-builder iframe");
const bubble = (page: Page) => page.locator("relay-tour .bubble");
const visitors = async () => (await sql("SELECT (SELECT count(*) FROM contacts)::int AS people,(SELECT count(*) FROM identities)::int AS identities,(SELECT count(*) FROM messenger_sessions)::int AS sessions,(SELECT count(*) FROM outbound_entries)::int AS entries"))[0];
const steps = async (id: string) => (await sql("SELECT draft FROM outbound_messages WHERE id=$1", [id]))[0].draft.content.steps;
const make = async (page: Page, type: string, title: string) => {
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByRole("button", { name: "New message" }).click();
  const form = page.getByRole("form", { name: "New message" });
  await form.getByLabel("Title").fill(title);
  await form.getByLabel("Type").selectOption(type);
  await form.getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("region", { name: "Build on your site" })).toBeVisible();
  return page.url().split("/m/")[1];
};
const build = async (page: Page, path: string) => {
  const box = page.getByRole("region", { name: "Build on your site" });
  await box.getByRole("textbox").fill(path);
  const [tab] = await Promise.all([page.context().waitForEvent("page"), box.getByRole("button", { name: "Open the page" }).click()]);
  await expect(panelOf(tab).getByRole("main", { name: "Build on your site" })).toBeVisible({ timeout: 15000 });
  return tab;
};
/** Choosing has begun: the page has the sheet over it that takes the presses. */
const choose = async (site: Page, name = "Choose element") => {
  await panelOf(site).getByRole("button", { name }).click();
  await expect(site.locator("relay-builder .sheet")).toBeVisible();
};
const saved = (panel: FrameLocator) => expect(panel.getByText("Draft saved")).toBeVisible();

test("a tour is built and tried on the site, across two pages, without a visitor or a count; then set live in Relay", async ({ page }) => {
  const id = await make(page, "tour", "Meet the page");
  const before = await visitors();
  const site = await build(page, "/tours");
  const panel = panelOf(site);
  // The code is gone from the address, and there's no messenger: only the panel.
  expect(site.url()).toBe(relay.hostOrigin + "/tours");
  await expect(site.locator("relay-launcher")).toHaveCount(0);

  // An element is chosen by pressing it; the page doesn't hear of it, though it's a button that acts.
  await site.evaluate(() => {
    const w = window as unknown as { heard: string[] };
    w.heard = [];
    for (const name of ["pointerdown", "mousedown", "click", "keydown"]) document.addEventListener(name, (e) => w.heard.push(name + ":" + (e.target as Element).id), true);
  });
  await panel.getByRole("button", { name: "Add a step" }).click();
  await panel.getByLabel("Step 1: title (optional)").fill("Here to help");
  await panel.getByLabel("Step 1: text").fill("Press this to talk to us.");
  await choose(site);
  await expect(panel.getByText("Press the element this step is about.")).toBeVisible();
  const support = site.getByRole("button", { name: "Open support", exact: true });
  const at = (await support.boundingBox())!;
  await site.mouse.move(at.x + 12, at.y + 12);
  await expect(site.locator("relay-builder .label")).toHaveText("Button: Open support");
  await site.mouse.click(at.x + 12, at.y + 12);
  await expect(panel.getByText("Chosen: Button: Open support")).toBeVisible();
  expect(await site.evaluate(() => (window as unknown as { heard: string[] }).heard)).toEqual([]);
  // Two ways to find it, the steadier first, each checked on this page.
  await expect(panel.getByRole("group", { name: "Way 1 to find it" }).getByRole("textbox")).toHaveValue("#open-support");
  await expect(panel.getByRole("group", { name: "Way 2 to find it" }).getByRole("textbox")).toHaveValue("Open support");
  await expect(panel.getByText("Finds one element on this page.")).toHaveCount(2);
  await saved(panel);

  // On another page of the site, used as anyone would, the panel is there with the draft.
  await site.goto(relay.hostOrigin + "/reports");
  await expect(panel.getByRole("button", { name: "Step 1: Here to help" })).toBeVisible({ timeout: 15000 });
  await panel.getByRole("button", { name: "Add a step" }).click();
  await panel.getByLabel("Step 2: text").fill("Turn these on.");
  await choose(site);
  const alerts = (await site.getByRole("button", { name: "Enable reply notifications", exact: true }).boundingBox())!;
  await site.mouse.move(alerts.x + 9, alerts.y + 9);
  await site.mouse.click(alerts.x + 9, alerts.y + 9);
  // Its developer's tag comes first.
  await expect(panel.getByRole("group", { name: "Way 1 to find it" }).getByRole("textbox")).toHaveValue("reply-alerts");
  await panel.getByRole("button", { name: "Take people to /reports for this step" }).click();
  await saved(panel);

  // Tried from the start: the first step's element is here too; the second takes them to its page.
  await site.goto(relay.hostOrigin + "/tours");
  await expect(panel.getByRole("button", { name: "Try it" })).toBeEnabled({ timeout: 15000 });
  await panel.getByRole("button", { name: "Try it" }).click();
  await expect(bubble(site)).toContainText("Press this to talk to us.");
  await expect(panel.getByText("Trying it: step 1 of 2")).toBeVisible();
  await site.getByRole("dialog", { name: "Here to help" }).getByRole("button", { name: "Next" }).click();
  await site.waitForURL(relay.hostOrigin + "/reports");
  await expect(bubble(site)).toContainText("Turn these on.", { timeout: 15000 });
  await expect(panel.getByText("Trying it: step 2 of 2")).toBeVisible();
  await bubble(site).getByRole("button", { name: "Done" }).click();
  await expect(panel.getByText("It ran to the end.")).toBeVisible();

  // Nobody visited, and nothing was counted.
  await panel.getByRole("button", { name: "Finish and close" }).click();
  await expect(site.locator("relay-builder")).toHaveCount(0);
  expect(await visitors()).toEqual(before);
  await site.close();

  // Back in Relay, it's there; it's set live from there.
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByLabel("Step 2: text")).toHaveValue("Turn these on.");
  expect((await steps(id)).map((s: any) => [s.text, s.page, s.targets.length])).toEqual([["Press this to talk to us.", null, 2], ["Turn these on.", "/reports", 3]]);
  await page.getByLabel("Subscription type").selectOption({ label: "Product tips" });
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByLabel("Message state")).toHaveText("Live");
});

test("what stands in the way is said: a used link, someone else's site, an element without a name, a change made meanwhile, a missing element", async ({ page }) => {
  const id = await make(page, "tour", "Trouble");
  const region = page.getByRole("region", { name: "Build on your site" });
  await region.getByRole("textbox").fill("https://elsewhere.example/");
  await region.getByRole("button", { name: "Open the page" }).click();
  await expect(region.getByRole("alert")).toContainText("elsewhere.example isn't one of your websites in Relay.");
  // The link, kept to be used again.
  const link = page.waitForResponse((r) => r.url().endsWith("/outbound-builder"));
  await region.getByRole("textbox").fill("/tours");
  const [site] = await Promise.all([page.context().waitForEvent("page"), region.getByRole("button", { name: "Open the page" }).click()]);
  const { url } = await (await link).json();
  const panel = panelOf(site);
  await expect(panel.getByRole("button", { name: "Add a step" })).toBeVisible({ timeout: 15000 });
  const again = await page.context().newPage();
  await again.goto(url);
  await expect(panelOf(again).getByRole("alert")).toContainText("This link has been used, or has ended.", { timeout: 15000 });
  await panelOf(again).getByRole("button", { name: "Close" }).click();
  await expect(again.locator("relay-builder")).toHaveCount(0);
  await again.reload();
  await expect(again.locator("relay-launcher")).toHaveCount(1, { timeout: 15000 });
  await again.close();

  // Words with nothing to know them by: found by their place, with a warning. Widened with the arrow key; Esc stops.
  await panel.getByRole("button", { name: "Add a step" }).click();
  await panel.getByLabel("Step 1: text").fill("About this page");
  await choose(site);
  const heading = (await site.getByRole("heading", { level: 1 }).boundingBox())!;
  await site.mouse.move(heading.x + 9, heading.y + 9);
  await expect(site.locator("relay-builder .label")).toContainText("Heading: ");
  await site.keyboard.press("ArrowUp");
  await expect(site.locator("relay-builder .label")).toContainText("Part of the page");
  await site.keyboard.press("ArrowDown");
  await site.keyboard.press("Escape");
  await expect(panel.getByRole("button", { name: "Choose element" })).toBeFocused();
  await choose(site);
  await site.mouse.move(heading.x + 9, heading.y + 9);
  await expect(site.locator("relay-builder .label")).toContainText("Heading: ");
  await site.keyboard.press("Enter");
  await expect(panel.getByText("It's found only by its place on the page")).toBeVisible();
  await saved(panel);

  // Changed in Relay meanwhile: said, and saved over only when asked.
  const theirs = await steps(id);
  await sql("UPDATE outbound_messages SET draft=jsonb_set(draft,'{content,steps}',$2::jsonb),draft_revision=draft_revision+1,draft_by='grace' WHERE id=$1", [id, JSON.stringify([{ ...theirs[0], text: "Grace's words" }])]);
  await panel.getByLabel("Step 1: text").fill("My words");
  await expect(panel.getByRole("alert")).toContainText("changed this draft after you opened it, so yours isn't saved.");
  expect((await steps(id))[0].text).toBe("Grace's words");
  await panel.getByRole("button", { name: "Keep mine instead" }).click();
  await saved(panel);
  expect((await steps(id))[0].text).toBe("My words");
  // And from Relay's editor, open all along with something unsaved: neither is lost unasked.
  await page.getByLabel("Message title").fill("Trouble again");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("alert")).toContainText("You changed this draft somewhere else");
  await page.getByRole("button", { name: "Use that version" }).click();
  await expect(page.getByLabel("Step 1: text")).toHaveValue("My words");

  // An element that isn't there ends the preview, and the panel says where.
  await panel.getByRole("group", { name: "How to find it" }).getByRole("textbox").fill("#nowhere");
  await expect(panel.getByText("It isn't on this page.")).toBeVisible();
  await panel.getByRole("button", { name: "Try it" }).click();
  await expect(panel.getByText("It ended at step 1: its element isn't on this page.")).toBeVisible({ timeout: 15000 });

  // Turned off, or over: the panel says so, and nothing more is saved.
  await sql("UPDATE outbound_builder_sessions SET expires_at=now()");
  await panel.getByLabel("Step 1: text").fill("Too late");
  await expect(panel.getByRole("alert")).toContainText("This has ended. Open it again from the message in Relay.");
  expect((await steps(id))[0].text).toBe("My words");
  await site.close();
});

test("a tooltip is put on an element and tried; its step can wait for an event of the site", async ({ page }) => {
  const id = await make(page, "tooltip", "What this does");
  const site = await build(page, "/tours");
  const panel = panelOf(site);
  await panel.getByRole("button", { name: "Move to the left" }).click();
  await expect(site.locator("relay-builder iframe")).toHaveAttribute("data-side", "left");
  await panel.getByRole("button", { name: "Move to the right" }).click();
  await panel.getByLabel("Tooltip text").fill("Opens a chat with us");
  await choose(site);
  const support = site.getByRole("button", { name: "Open support", exact: true });
  const at = (await support.boundingBox())!;
  await site.mouse.move(at.x + 12, at.y + 12);
  await site.mouse.click(at.x + 12, at.y + 12);
  await expect(panel.getByText("Chosen: Button: Open support")).toBeVisible();
  await saved(panel);
  await panel.getByRole("button", { name: "Try it" }).click();
  await expect(site.locator("relay-tooltips")).toHaveCount(1);
  // Pointing before it's attached to the button does nothing: as a person would, point again.
  await expect(async () => {
    await site.mouse.move(5, 5);
    await site.mouse.move(at.x + 14, at.y + 14);
    await expect(site.locator("relay-tooltips .bubble")).toContainText("Opens a chat with us", { timeout: 1500 });
  }).toPass({ timeout: 15000 });
  await panel.getByRole("button", { name: "Stop" }).click();
  await expect(site.locator("relay-tooltips")).toHaveCount(0);
  expect((await sql("SELECT draft FROM outbound_messages WHERE id=$1", [id]))[0].draft.content.targets[0]).toEqual({ by: "selector", value: "#open-support" });
  await site.close();

  // A step that waits for an event: the site's own, or "as if it happened".
  await sql("INSERT INTO event_definitions(workspace_id,name) VALUES('demo','made a report') ON CONFLICT DO NOTHING");
  await make(page, "tour", "Waits");
  const other = await build(page, "/tours");
  const p = panelOf(other);
  for (const [n, words] of [[1, "Make a report"], [2, "Another"], [3, "That's it"]] as const) {
    await p.getByRole("button", { name: "Add a step" }).click();
    await p.getByLabel(`Step ${n}: text`).fill(words);
    if (n < 3) {
      await p.getByLabel(`Step ${n}: it moves on when`).selectOption("event");
      await p.getByLabel(`Step ${n}: event`).selectOption("made a report");
    }
  }
  await p.getByRole("button", { name: "Try it" }).click();
  await expect(bubble(other)).toContainText("Make a report");
  await other.evaluate(() => (window as unknown as { Relay: (...a: unknown[]) => void }).Relay("track", { name: "made a report" }));
  await expect(bubble(other)).toContainText("Another");
  await p.getByRole("button", { name: "As if it happened" }).click();
  await expect(bubble(other)).toContainText("That's it");
  await other.close();
});

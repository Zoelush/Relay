import { test, expect, type Page } from "./test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * Checklists (phase 13, O7b; docs/OUTBOUND_STEP12.md), end to end with the demo's seed: "Checklist:
 * get started" (live, for signed-in users: a task done by the event "exported report", one with an
 * article, one with a page) and the draft "Checklist: Pro features". Happy path: Grace's Home shows
 * it with what she'd already done ticked; she reads the article inside the messenger, marks tasks by
 * keyboard, finishes, and finds it finished on her next visit; the numbers show it. An event the site
 * tracks ticks a task while the list is open, even as another is being marked, and a page of the same site opens in the same tab. A
 * manager writes one, with what's missing said first, and sets it live. Failure path: a visitor
 * outside the audience has no card; a task taken off the list while it's open is refused in words and
 * the list catches up; hidden, it doesn't come back; paused, an open one gives way to Home; and it
 * never opens the messenger, or badges the launcher, by itself.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9380, hostPort: 9381, inboxViews: true, aiAgent: false, helpArticles: true, examplePeople: true, exampleOutbound: true, exampleChecklists: true });
});
test.afterAll(async () => {
  await relay?.close();
});
const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (db) => (await db.query<T>(text, values)).rows);
const messengerFrame = async (page: Page) => {
  await expect.poll(() => page.frames().some((f) => f.url().includes("/messenger/frame.html")), { timeout: 15000 }).toBe(true);
  return page.frames().find((f) => f.url().includes("/messenger/frame.html"))!;
};
const visit = async (page: Page, path: string) => {
  await page.goto(relay.hostOrigin + path);
  await page.getByRole("button", { name: "Open support" }).click();
  const frame = await messengerFrame(page);
  await expect(frame.getByRole("navigation", { name: "Messenger spaces" })).toBeVisible({ timeout: 15000 });
  return frame;
};
const START = /^Get started with Acme/;

test("Grace finds what she'd done ticked, reads the article, finishes by keyboard, and it's still finished next time; the numbers show it", async ({ browser, page }) => {
  const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const site = await context.newPage();
  // It never opens by itself.
  const ready = site.waitForResponse((r) => r.url().endsWith("/v1/messenger/due"), { timeout: 15000 });
  await site.goto(relay.hostOrigin + "/?user=grace-demo");
  await ready;
  expect(await sql("SELECT 1 FROM outbound_entries WHERE message_id='checklist-start'")).toEqual([]);
  await site.getByRole("button", { name: "Open support" }).click();
  const frame = await messengerFrame(site);
  const card = frame.getByRole("region", { name: "Checklists" }).getByRole("button", { name: START });
  await expect(card).toContainText("1 of 3 done", { timeout: 15000 });
  await expect(card).toContainText("Next: Learn how to reach us");

  // Opened: the heading has the focus, and the first task to do is unfolded.
  await card.click();
  const list = frame.getByRole("region", { name: "Get started with Acme" });
  await expect(list.getByRole("heading", { level: 1 })).toBeFocused();
  await expect(list.getByRole("button", { name: "Export your first report , Done" })).toHaveAttribute("aria-expanded", "false");
  await expect(list.getByRole("button", { name: "Learn how to reach us , To do" })).toHaveAttribute("aria-expanded", "true");
  await expect.poll(async () => (await sql("SELECT seen_at IS NOT NULL AS seen FROM outbound_entries WHERE message_id='checklist-start'"))[0]).toEqual({ seen: true });

  // The article, inside the messenger, and back to its button.
  await list.getByRole("button", { name: "Read the guide" }).click();
  await expect(frame.getByRole("heading", { name: "Getting started with Relay" })).toBeVisible({ timeout: 15000 });
  await frame.getByRole("button", { name: "← Back" }).click();
  await expect(list.getByRole("button", { name: "Read the guide" })).toBeFocused();

  // By keyboard: marked, and on to the next; the last, and it's finished.
  await site.keyboard.press("Tab");
  await expect(list.getByRole("button", { name: "Mark as done" })).toBeFocused();
  await site.keyboard.press("Enter");
  await expect(list.getByRole("button", { name: "Turn on reply notifications , To do" })).toBeFocused();
  await expect(list.getByRole("status")).toContainText("2 of 3 done");
  await expect(list.getByRole("link", { name: "How alerts work" })).toHaveAttribute("href", "https://acme.example/alerts");
  await list.getByRole("button", { name: "Mark as done" }).press("Enter");
  await expect(list.getByRole("status")).toContainText("3 of 3 done");
  await expect(list.getByRole("status")).toContainText("All done. Nice work!");
  await expect(list.getByRole("heading", { level: 1 })).toBeFocused();
  await frame.getByRole("button", { name: "← Back" }).click();
  await expect(card).toBeFocused();
  await expect(card).toContainText("All done");

  // Her next visit.
  const again = await visit(await context.newPage(), "/?user=grace-demo");
  await expect(again.getByRole("button", { name: START })).toContainText("3 of 3 done", { timeout: 15000 });

  // The numbers, each task's, and hers.
  await page.goto(relay.hostOrigin + "/agent#outbound/m/checklist-start");
  const numbers = page.getByRole("table", { name: "Message numbers" });
  await expect(numbers.getByRole("row", { name: /^People who got it/ })).toHaveText(/got it\s*1$/);
  await expect(numbers.getByRole("row", { name: /^Finished/ })).toHaveText(/Finished\s*1 \(100%\)/);
  const tasks = page.getByRole("table", { name: "Its tasks" });
  await expect(tasks.getByRole("row")).toHaveCount(4);
  await expect(tasks.getByRole("row", { name: /^Learn how to reach us/ })).toHaveText(/1 \(100%\)\s*0$/);
  await expect(page.getByRole("columnheader", { name: "Tasks done" })).toBeVisible();
});

test("an event ticks a task while the list is open, and a page of the same site opens in the same tab", async ({ browser }) => {
  const site = await (await browser.newContext()).newPage();
  const frame = await visit(site, "/?user=events-demo");
  await frame.getByRole("button", { name: START }).click();
  const list = frame.getByRole("region", { name: "Get started with Acme" });
  await expect(list.getByRole("status")).toContainText("0 of 3 done");
  await expect(list).toContainText("This is ticked off once you've done it.");
  await expect(list.getByRole("button", { name: "Mark as done" })).toHaveCount(0);
  await site.evaluate(() => (window as any).Relay("track", { name: "exported report" }));
  await expect(list.getByRole("status")).toContainText("1 of 3 done");
  await expect(list.getByRole("button", { name: "Learn how to reach us , To do" })).toHaveAttribute("aria-expanded", "true");
  // Marking a task takes a while, and the site tracks another event meanwhile: both answers count.
  await site.route("**/v1/messenger/checklists", async (route) => {
    if (route.request().postDataJSON()?.action === "done") await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await list.getByRole("button", { name: "Mark as done" }).click();
  await site.evaluate(() => (window as any).Relay("track", { name: "exported report" }));
  await expect(list.getByRole("status")).toContainText("2 of 3 done");
  await site.unroute("**/v1/messenger/checklists");
  // The done task still says where: a page of this site, in this tab.
  await list.getByRole("button", { name: "Export your first report , Done" }).click();
  await list.getByRole("link", { name: "Open Reports" }).click();
  await expect(site).toHaveURL(relay.hostOrigin + "/reports");
  expect(site.context().pages()).toHaveLength(1);
});

test("a new one is written, with what's missing said first, and set live", async ({ page }) => {
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByRole("button", { name: "New message" }).click();
  const form = page.getByRole("form", { name: "New message" });
  await form.getByLabel("Title").fill("Set up your team");
  await form.getByLabel("Type").selectOption("checklist");
  await form.getByRole("button", { name: "Create" }).click();
  const problems = page.getByRole("list", { name: "What stops it going live" });
  await expect(problems).toContainText("Write the checklist's title (80 characters at most).");
  await expect(problems).toContainText("Add its tasks: 1 to 10.");
  await expect(page.getByRole("heading", { name: "A/B test" })).toHaveCount(0);

  await page.getByLabel("Checklist title").fill("Set up your team");
  await page.getByRole("button", { name: "Add a task" }).click();
  await page.getByLabel("Task 1: what to do").fill("Invite a teammate");
  await page.getByRole("button", { name: "Add a task" }).click();
  await page.getByLabel("Task 2: what to do").fill("Export a report");
  await page.getByLabel("Task 2: it's done when").selectOption("exported report");
  // The second first; its button opens a page of the site.
  await page.getByRole("button", { name: "Move task 2 up" }).click();
  await expect(page.getByLabel("Task 1: what to do")).toHaveValue("Export a report");
  await page.getByLabel("Task 1: button", { exact: true }).selectOption("link");
  await page.getByLabel("Task 1: button label").fill("Open Reports");
  await page.getByLabel("Task 1: page").fill("reports");
  await expect(page.getByText("Start it with / for a page of your site, or with https:// for another.")).toBeVisible();
  await page.getByLabel("Task 1: page").fill("/reports");
  await page.getByLabel("Task 2: button", { exact: true }).selectOption("article");
  await page.getByLabel("Task 2: article").selectOption("Getting started with Relay");
  await expect(page.getByRole("figure", { name: "Preview" }).getByRole("listitem")).toHaveText([/Export a report/, /Invite a teammate/]);
  await page.getByLabel("Subscription type").selectOption({ label: "Product tips" });
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(problems).toHaveCount(0);
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByLabel("Message state")).toHaveText("Live");
  const row = (await sql("SELECT v.definition->'content' AS c FROM outbound_versions v JOIN outbound_messages m ON m.id=v.message_id WHERE m.title='Set up your team'"))[0].c;
  expect(row.tasks.map((t: any) => [t.title, t.event, t.action])).toEqual([
    ["Export a report", "exported report", { kind: "link", label: "Open Reports", url: "/reports" }],
    ["Invite a teammate", null, { kind: "article", label: "Read how", articleId: "00000000-0000-4000-8000-00000000a001" }],
  ]);
  await sql("UPDATE outbound_messages SET state='paused' WHERE title='Set up your team'");
});

test("outside the audience, no card; a task taken off is refused in words; hidden, it stays away; paused, Home shows", async ({ browser }) => {
  // A visitor isn't in "All users".
  const outside = await visit(await (await browser.newContext()).newPage(), "/");
  await expect(outside.getByRole("button", { name: /^New conversation|^Send us a message|^Start a conversation/ }).first()).toBeVisible();
  await expect(outside.getByRole("region", { name: "Checklists" })).toHaveCount(0);

  const context = await browser.newContext({ viewport: { width: 390, height: 780 } });
  const frame = await visit(await context.newPage(), "/?user=phone-demo");
  await frame.getByRole("button", { name: START }).click();
  const list = frame.getByRole("region", { name: "Get started with Acme" });
  await list.getByRole("button", { name: "Learn how to reach us , To do" }).click();
  await expect(list.getByRole("button", { name: "Mark as done" })).toBeVisible();
  expect(await frame.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  // That task goes while the list is open: refused in words, and the list catches up.
  const def = (await sql("SELECT definition FROM outbound_versions WHERE message_id='checklist-start' AND version=1"))[0].definition;
  await sql("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) VALUES('demo','checklist-start',2,$1,'owner')", [
    JSON.stringify({ ...def, content: { ...def.content, tasks: def.content.tasks.filter((t: any) => t.id !== "read") } }),
  ]);
  await sql("UPDATE outbound_messages SET live_version=2 WHERE id='checklist-start'");
  await list.getByRole("button", { name: "Mark as done" }).click();
  await expect(list.getByRole("alert")).toHaveText("That task isn't on the checklist any more.");
  await expect(list.getByRole("status")).toContainText("0 of 2 done");

  // Hidden: back on Home, and not there on the next visit.
  await list.getByRole("button", { name: "Hide this checklist" }).click();
  await expect(frame.getByRole("button", { name: "Home", exact: true })).toBeVisible();
  await expect(frame.getByRole("region", { name: "Checklists" })).toHaveCount(0);
  const next = await context.newPage();
  const loaded = next.waitForResponse((r) => r.url().endsWith("/v1/messenger/checklists"), { timeout: 15000 });
  await visit(next, "/?user=phone-demo");
  expect((await (await loaded).json()).checklists).toEqual([]);

  // Paused while someone has it open: what they do is refused, and Home shows.
  const other = await visit(await (await browser.newContext()).newPage(), "/?user=paused-demo");
  await other.getByRole("button", { name: START }).click();
  await other.getByRole("button", { name: "Turn on reply notifications , To do" }).click();
  await sql("UPDATE outbound_messages SET state='paused' WHERE id='checklist-start'");
  await other.getByRole("button", { name: "Mark as done" }).click();
  await expect(other.getByRole("region", { name: "Get started with Acme" })).toHaveCount(0);
  await expect(other.locator(".home")).toBeVisible();
});

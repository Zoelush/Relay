import { test, expect, type Page } from "./test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * Series (phase 13, O9a; docs/OUTBOUND_STEP15.md), end to end with the demo's seed: "Welcome to Pro"
 * (live, started by an event, with Ada in its wait, Grace gone at the goal and Linus in its control
 * group) and the draft "Win back quiet accounts". Happy path: a manager builds one on the canvas (from
 * the panel, by a drag onto empty canvas, with undo), sets it live, and Ada goes through it: a banner,
 * then, once she presses its button, a chat; the canvas, her path and the results say so. Failure
 * path: what stops it going live is said on the block it's about; a change made elsewhere isn't saved
 * over; paused, nothing is shown; a list that can't load says so and tries again.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1500, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9410, hostPort: 9411, inboxViews: true, aiAgent: false, examplePeople: true, exampleOutbound: true, exampleSeries: true });
  // The demo's own live messages would be shown first.
  await sql("UPDATE outbound_messages SET state='paused' WHERE state='live' AND series_id IS NULL");
});
test.afterAll(async () => {
  await relay?.close();
});
const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (db) => (await db.query<T>(text, values)).rows);
const block = (page: Page, name: string) => page.locator(".react-flow__node", { has: page.locator("strong", { hasText: new RegExp(`^${name}$`) }) });
const panel = (page: Page, name: string) => page.getByRole("complementary", { name, exact: true });
const bar = (page: Page) => page.locator(".pg-wf-bar");
const add = async (page: Page, kind: string) => page.getByRole("group", { name: "Add a block" }).getByRole("button", { name: kind, exact: true }).click();
const site = async (page: Page) => {
  const ready = page.waitForResponse((r) => r.url().endsWith("/v1/messenger/due"), { timeout: 15000 });
  await page.goto(relay.hostOrigin + "/?user=ada-demo");
  await ready;
};
const open = async (page: Page, name: string) => {
  await page.goto(relay.hostOrigin + "/agent#outbound/series");
  await page.getByRole("table", { name: "Series" }).getByRole("button", { name, exact: true }).click();
  await expect(page.getByLabel("Series name")).toHaveValue(name);
};

test("a series built on the canvas goes live, and Ada goes through it: a banner, then a chat once she presses it; her path and the results say so", async ({ page, browser }) => {
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByRole("button", { name: "Series", exact: true }).click();
  await expect(page).toHaveURL(/#outbound\/series$/);
  await page.getByRole("button", { name: "New series" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Try the reports");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page).toHaveURL(/#outbound\/s\//);
  await expect(page.getByText("1 thing stops it going live")).toBeVisible();
  await expect(page.getByRole("button", { name: "Set live" })).toBeDisabled();

  // Who it's for, with how many match now, and the goal.
  const entry = panel(page, "Who enters");
  await entry.getByLabel("Segment").selectOption({ label: "Pro users" });
  await expect(entry.getByLabel("How many match")).toHaveText("1 person matches now");
  await entry.getByLabel("Goal event").selectOption("exported report");

  // A banner first: put in on the way in, it leads where that went.
  await entry.getByRole("button", { name: "Add a block at “They start at”" }).click();
  await add(page, "Banner");
  const banner = panel(page, "Banner");
  await expect(banner.getByRole("combobox", { name: "Once seen", exact: true })).toHaveValue("exit");
  await banner.getByLabel("Banner text").fill("Your reports are ready");
  await banner.getByLabel("Button label (optional)").fill("Show me");
  await banner.getByLabel("Button link (https)").fill("https://acme.example/reports");
  // Not held by quiet hours, whatever the time of the run.
  await banner.getByLabel("Wait for quiet hours to end").uncheck();
  await expect(block(page, "Banner")).toContainText("“Your reports are ready”");

  // Then until she presses it, for three days at most.
  await banner.getByRole("button", { name: "Add a block at “Once seen”" }).click();
  await add(page, "Wait until something happens");
  const until = panel(page, "Wait until");
  await until.getByLabel("Until: what to check").selectOption("message");
  await until.getByLabel("What happened").selectOption("clicked");
  await expect(block(page, "Wait until")).toContainText("Until “Banner” was clicked");
  await expect(block(page, "Wait until")).toContainText("Not in 3 days: not connected");
  await until.getByRole("combobox", { name: "Not in 3 days", exact: true }).selectOption({ label: "Exit" });

  // Its other way, dropped on empty canvas, makes a chat there; undone and redone.
  await page.getByRole("button", { name: "Tidy up" }).click();
  await page.waitForTimeout(500);
  const id = (await block(page, "Wait until").getAttribute("data-id"))!;
  const from = (await page.locator(`.react-flow__handle[data-nodeid="${id}"][data-handleid="met"]`).boundingBox())!;
  const canvas = (await page.locator(".pg-wf-canvas").boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, canvas.y + canvas.height - 300, { steps: 5 });
  await page.mouse.move(from.x + 80, canvas.y + canvas.height - 260, { steps: 5 });
  await page.mouse.up();
  await add(page, "Chat");
  await expect(block(page, "Chat")).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(block(page, "Chat")).toHaveCount(0);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await block(page, "Chat").click();
  await panel(page, "Chat").getByLabel("Message", { exact: true }).fill("Want a hand with your first report?");
  await panel(page, "Chat").getByLabel("Wait for quiet hours to end").uncheck();
  await expect(page.locator(".pg-wf-blockers")).toHaveCount(0);

  await page.getByRole("button", { name: "Set live" }).click();
  await expect(bar(page).getByRole("status")).toHaveText("It's live.");
  await expect(bar(page).getByLabel("Series state")).toHaveText("Live");

  // Ada sees the banner, and presses its button.
  const ada = await (await browser.newContext()).newPage();
  await expect.poll(async () => (await sql("SELECT count(*)::int AS n FROM outbound_entries e JOIN outbound_messages m ON m.id=e.message_id JOIN outbound_series s ON s.id=m.series_id WHERE s.name='Try the reports'"))[0].n, { timeout: 20000 }).toBe(1);
  await ada.context().route("https://acme.example/**", (r) => r.fulfill({ body: "Reports" }));
  await site(ada);
  await expect(ada.getByText("Your reports are ready")).toBeVisible();
  await ada.getByText("Show me").click();
  const place = async () => (await sql("SELECT m.status,m.block_id,m.steps FROM outbound_series_members m JOIN outbound_series s ON s.id=m.series_id WHERE s.name='Try the reports'"))[0];
  await expect.poll(async () => (await place()).steps, { timeout: 20000 }).toBe(2);

  // Where she is, how she got there and why.
  await page.reload();
  await expect(block(page, "Chat")).toContainText("1 here");
  await expect(block(page, "Wait until")).toContainText(/When it happens\s*1/);
  await page.getByRole("button", { name: "People", exact: true }).last().click();
  const list = panel(page, "People");
  await expect(list.getByRole("list", { name: "People in this series" })).toContainText("At Chat");
  await list.getByRole("button", { name: "Ada Lovelace" }).click();
  await expect(list.getByRole("list", { name: "Their way through" }).getByRole("listitem")).toContainText([/Banner → Once seen\s*They saw it\./, /Wait until → When it happens\s*Because “Banner” was clicked\./, /Now at Chat/]);
  await expect(block(page, "Banner").locator(".pg-wf-card")).toHaveAttribute("data-visited", "true");

  // She gets the chat on her next page.
  await site(ada);
  await expect.poll(async () => (await sql("SELECT count(*)::int AS n FROM conversation_parts WHERE body='Want a hand with your first report?'"))[0].n, { timeout: 20000 }).toBe(1);
  await page.getByRole("button", { name: "Results", exact: true }).click();
  await expect(panel(page, "Results").getByRole("table", { name: "Messages in this series" }).getByRole("row", { name: /^Banner/ })).toHaveText(/Banner1110|Banner\s*1\s*1\s*1/);
  await expect(panel(page, "Results").getByText("Too few to say")).toBeVisible();
});

test("the seeded series shows who's where and why; a draft says what stops it; a change made elsewhere isn't saved over; paused, nothing is shown; a list that can't load tries again", async ({ page, browser }) => {
  await open(page, "Welcome to Pro");
  await expect(block(page, "First days")).toContainText("1 here");
  await page.getByRole("button", { name: "People", exact: true }).last().click();
  const list = panel(page, "People");
  await expect(list.getByRole("list", { name: "People in this series" }).getByRole("listitem")).toHaveCount(3);
  await block(page, "First days").click();
  await expect(list.getByRole("heading", { name: "At First days" })).toBeVisible();
  await expect(list.getByRole("list", { name: "People in this series" }).getByRole("listitem")).toHaveCount(1);
  await list.getByRole("button", { name: "Show everyone" }).click();
  await list.getByLabel("Which people").selectOption("left");
  await expect(list.getByRole("list", { name: "People in this series" })).toContainText("Left early: Reached the goal.");
  await list.getByRole("button", { name: "Grace Hopper" }).click();
  await expect(list.getByRole("list", { name: "Their way through" })).toContainText("Reached the goal.");

  // Paused: everyone stays, and what's waiting to be shown isn't.
  const [series] = await sql("SELECT id,draft FROM outbound_series WHERE name='Welcome to Pro'");
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await expect(bar(page).getByRole("status")).toHaveText("Paused: everyone stays where they are.");
  await expect(bar(page).getByLabel("Series state")).toHaveText("Paused");
  await sql("UPDATE outbound_series_members SET deadline=now(),due_at=now() WHERE id='series-ada'");
  const ada = await (await browser.newContext()).newPage();
  await site(ada);
  await ada.waitForTimeout(1500);
  expect((await sql("SELECT block_id FROM outbound_series_members WHERE id='series-ada'"))[0].block_id).toBe("days");
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(bar(page).getByLabel("Series state")).toHaveText("Live");
  await expect.poll(async () => (await sql("SELECT block_id FROM outbound_series_members WHERE id='series-ada'"))[0].block_id, { timeout: 20000 }).toBe("help");
  expect(series.draft.blocks).toHaveLength(5);

  // The draft: what stops it is said about its block, which it opens.
  await open(page, "Win back quiet accounts");
  await expect(page.getByRole("button", { name: "Set live" })).toBeEnabled();
  await block(page, "Two ways to say it").click();
  const split = panel(page, "Two ways to say it");
  await split.getByLabel("Way 1: percent").fill("70");
  await block(page, "Who enters").or(page.locator(".react-flow__node[data-id=entry]")).click();
  await page.getByRole("button", { name: "Two ways to say it: the percentages add up to 100, each at least 1." }).click();
  await expect(page.getByRole("button", { name: "Set live" })).toBeDisabled();
  await split.getByLabel("Way 2: percent").fill("30");
  await expect(page.locator(".pg-wf-blockers")).toHaveCount(0);

  // Saved elsewhere meanwhile: this isn't saved over it, until it's chosen.
  await sql("UPDATE outbound_series SET draft_revision=draft_revision+1,name='Renamed elsewhere' WHERE name='Win back quiet accounts'");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("alert")).toContainText("this isn't saved");
  await page.getByRole("button", { name: "Keep mine instead" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(bar(page).getByRole("status")).toHaveText("Saved as a draft");
  const [draft] = await sql("SELECT name,draft FROM outbound_series WHERE name='Win back quiet accounts'");
  expect(draft.draft.blocks[0].ways.map((w: { percent: number }) => w.percent)).toEqual([70, 30]);
  await page.getByLabel("Series name").fill("Mine");
  await sql("UPDATE outbound_series SET draft_revision=draft_revision+1 WHERE name='Win back quiet accounts'");
  await page.getByRole("button", { name: "Save draft" }).click();
  await page.getByRole("button", { name: "Use that version" }).click();
  await expect(page.getByLabel("Series name")).toHaveValue("Win back quiet accounts");

  // The list can't load: it says so, and tries again.
  await page.route("**/api/agent/outbound-series", (r) => r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { code: "INTERNAL", message: "No." } }) }));
  await bar(page).getByRole("button", { name: "Series" }).click();
  await expect(page.getByText("Couldn't load series")).toBeVisible();
  await page.unroute("**/api/agent/outbound-series");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("table", { name: "Series" })).toContainText("Win back quiet accounts");
});

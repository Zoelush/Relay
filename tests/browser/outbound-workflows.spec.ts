import { test, expect, type Page } from "./test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";
import { setContactAttributes } from "../../server/contact-attributes";
import { watchSegments } from "../../server/workflow-openings";

/**
 * Outbound's links to workflows (phase 13, O9b; docs/OUTBOUND_STEP16.md), end to end. Happy path: a
 * workflow built on the canvas starts a conversation with Ada on the Reports page: the messenger opens
 * on it, it stays closed until she replies, and it's in the run log; then someone joins "Pro users" and a
 * workflow starts a series only it can start. Failure path: what stops one being published is said; an
 * unsubscribed person gets nothing, and the log says who and why; turned off, none of it is offered.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1500, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9420, hostPort: 9421, inboxViews: true, aiAgent: false, examplePeople: true, exampleOutbound: true, exampleSeries: true, exampleWorkflow: true });
  // The demo's own live messages would be shown first; no quiet hours, whatever the time of the run.
  await sql("UPDATE outbound_messages SET state='paused' WHERE state='live' AND series_id IS NULL");
  await sql("INSERT INTO outbound_settings(workspace_id,cap_count,cap_days,quiet_start,quiet_end) VALUES('demo',50,7,'00:00','00:00') ON CONFLICT (workspace_id) DO UPDATE SET cap_count=50,quiet_start='00:00',quiet_end='00:00'");
});
test.afterAll(async () => {
  await relay?.close();
});
const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (db) => (await db.query<T>(text, values)).rows);
const card = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
const panel = (page: Page, name: string) => page.getByRole("complementary", { name, exact: true });
const create = async (page: Page, name: string, trigger: string) => {
  await page.goto(relay.hostOrigin + "/agent#workflows");
  await page.getByRole("button", { name: "New workflow" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("When").selectOption(trigger);
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(page).toHaveURL(/#workflows\/[0-9a-f-]+$/);
};
const publish = async (page: Page) => {
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.locator(".pg-wf-bar")).toContainText("Live");
};
/** The demo's site, on its Reports page. */
const visit = async (page: Page, user: string) => {
  const ready = page.waitForResponse((r) => r.url().endsWith("/v1/messenger/due"), { timeout: 15000 });
  await page.goto(relay.hostOrigin + `/reports?user=${user}`);
  await ready;
};

test("a workflow starts a conversation on a page, closed until she replies; one that watches a segment starts a series", async ({ page, browser }) => {
  await create(page, "Help with reports", "page_visit");
  const trigger = panel(page, "Trigger");
  await trigger.getByLabel("Page address contains").fill("/reports");
  await trigger.getByLabel("If they have no open conversation").selectOption("start");
  await expect(trigger.getByText("This counts as an outbound message.")).toBeVisible();
  await expect(trigger.getByLabel("Subscription")).toHaveValue("product-tips");
  await expect(trigger.getByText("Each person gets it once.")).toBeVisible();
  await trigger.getByLabel("Let it run again for the same person").check();
  await trigger.getByLabel("Days before it can run again").fill("14");
  await card(page, "A").click();
  await panel(page, "Path A").getByLabel("Add a step").selectOption("message");
  await panel(page, "Path A").getByRole("textbox", { name: /^Step 1/ }).fill("Looking for a report? Ask me anything.");
  await publish(page);
  const [made] = await sql("SELECT v.definition FROM workflows w JOIN workflow_versions v ON v.workflow_id=w.id WHERE w.name='Help with reports'");
  expect(made.definition.trigger.options).toEqual({ url: "/reports", open: { subscriptionTypeId: "product-tips", quietHours: true, repeatDays: 14 } });

  // Ada opens the page: the messenger opens on it.
  const site = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  await visit(site, "ada-demo");
  await expect.poll(() => site.frames().some((f) => f.url().includes("/messenger/frame.html")), { timeout: 20000 }).toBe(true);
  const frame = site.frames().find((f) => f.url().includes("/messenger/frame.html"))!;
  await expect(frame.locator(".message", { hasText: "Looking for a report? Ask me anything." })).toBeVisible();
  const [c] = await sql("SELECT c.id,c.status FROM conversations c JOIN outbound_messages m ON m.id=c.outbound_message_id WHERE m.workflow_id IS NOT NULL");
  expect(c.status).toBe("closed");
  // Her reply opens it for the team.
  await frame.getByRole("textbox", { name: "Write your message" }).fill("Which one has reports?");
  await frame.getByRole("button", { name: "Send message" }).click();
  await expect.poll(async () => (await sql("SELECT status FROM conversations WHERE id=$1", [c.id]))[0].status).toBe("open");
  await site.close();
  await page.goto(relay.hostOrigin + "/agent#workflows");
  await page.getByRole("button", { name: "Run log" }).click();
  await page.getByRole("button", { name: /^Open the run of Help with reports/ }).click();
  await expect(panel(page, "Run").getByRole("list", { name: "What it did" })).toContainText("Started a conversation");

  // A series only a workflow starts.
  await page.goto(relay.hostOrigin + "/agent#outbound/series");
  await page.getByRole("table", { name: "Series" }).getByRole("button", { name: "Welcome to Pro", exact: true }).click();
  await panel(page, "Who enters").getByLabel("People enter").selectOption("workflow");
  await expect(panel(page, "Who enters").getByText("Add the step “Start a series” to a workflow")).toBeVisible();
  await expect(page.locator(".react-flow__node[data-id=entry]")).toContainText("When a workflow starts it");

  // The demo's draft: whoever joins "Pro users" is greeted, and starts the series.
  await page.goto(relay.hostOrigin + "/agent#workflows");
  await page.getByRole("button", { name: "Example: welcome new Pro users", exact: true }).click();
  await expect(card(page, "trigger")).toContainText("Someone joins “Pro users”");
  await expect(card(page, "A")).toContainText("Start the series “Welcome to Pro”");
  await publish(page);
  const start = Date.now();
  const nina = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const home = async () => {
    const ready = nina.waitForResponse((r) => r.url().endsWith("/v1/messenger/due"), { timeout: 15000 });
    await nina.goto(relay.hostOrigin + "/?user=nina-new");
    await ready;
  };
  await home();
  await watchSegments(relay.db.connect, "demo", new Date(start));
  const [{ id }] = await sql("SELECT id FROM contacts WHERE external_id='nina-new'");
  await tenant(relay.db.connect, "demo", (q) => setContactAttributes(q, "demo", id, { plan: "pro" }, { define: false }));
  await watchSegments(relay.db.connect, "demo", new Date(start + 6 * 60_000));
  await expect.poll(async () => (await sql("SELECT r.status FROM workflow_runs r JOIN workflows w ON w.id=r.workflow_id WHERE w.name='Example: welcome new Pro users'"))[0]?.status, { timeout: 20000 }).toBe("completed");
  expect(await sql("SELECT s.name FROM outbound_series_members m JOIN outbound_series s ON s.id=m.series_id WHERE m.contact_id=$1", [id])).toEqual([{ name: "Welcome to Pro" }]);
  await home();
  await expect.poll(() => nina.frames().some((f) => f.url().includes("/messenger/frame.html")), { timeout: 20000 }).toBe(true);
  await expect(nina.frames().find((f) => f.url().includes("/messenger/frame.html"))!.locator(".message", { hasText: "Welcome to Pro! Reply here whenever you need us." })).toBeVisible();
});

test("what stops it is said: a first step that isn't a message, someone unsubscribed; and turned off, none of it is offered", async ({ page, browser }) => {
  await sql("UPDATE workflows SET state='paused' WHERE trigger='page_visit' AND state='live'");
  await create(page, "Quietly", "page_visit");
  await panel(page, "Trigger").getByLabel("If they have no open conversation").selectOption("start");
  await panel(page, "Trigger").getByLabel("Respect quiet hours").uncheck();
  await expect(page.locator(".pg-wf-blockers")).toContainText("must be a message or a question to them");
  await expect(page.getByRole("button", { name: "Publish", exact: true })).toBeDisabled();
  await card(page, "A").click();
  await panel(page, "Path A").getByLabel("Add a step").selectOption("message");
  await panel(page, "Path A").getByRole("textbox", { name: /^Step 1/ }).fill("Hello there");
  await publish(page);

  const [grace] = await sql("SELECT id,name FROM contacts WHERE external_id='grace-demo'");
  await sql("INSERT INTO contact_subscriptions(workspace_id,contact_id,subscription_type_id,state) VALUES('demo',$1,'product-tips','opted_out') ON CONFLICT (workspace_id,contact_id,subscription_type_id) DO UPDATE SET state='opted_out'", [grace.id]);
  const site = await browser.newPage();
  await visit(site, "grace-demo");
  await expect.poll(async () => (await sql("SELECT r.reason FROM workflow_runs r JOIN workflows w ON w.id=r.workflow_id WHERE w.name='Quietly'"))[0]?.reason, { timeout: 20000 }).toBe("Not subscribed to Product tips.");
  expect((await sql("SELECT 1 FROM conversations c JOIN outbound_messages m ON m.id=c.outbound_message_id JOIN workflows w ON w.id=m.workflow_id WHERE w.name='Quietly'")).length).toBe(0);
  await site.close();
  await page.goto(relay.hostOrigin + "/agent#workflows");
  await page.getByRole("button", { name: "Run log" }).click();
  await page.getByRole("button", { name: /^Open the run of Quietly/ }).click();
  await expect(panel(page, "Run")).toContainText(`For ${grace.name}, who has no open conversation.`);
  await expect(panel(page, "Run")).toContainText("Not subscribed to Product tips.");

  await sql("UPDATE workspace_features SET enabled=false WHERE name='outbound_workflows_v1'");
  await page.goto(relay.hostOrigin + "/agent#workflows");
  await page.reload();
  await page.getByRole("button", { name: "New workflow" }).click();
  await expect(page.getByLabel("When").locator("option", { hasText: "joins a segment" })).toHaveCount(0);
  await page.getByLabel("Name", { exact: true }).fill("Plain");
  await page.getByLabel("When").selectOption("page_visit");
  await page.getByRole("button", { name: "Create and open" }).click();
  await expect(panel(page, "Trigger").getByLabel("Page address contains")).toBeVisible();
  await expect(panel(page, "Trigger").getByLabel("If they have no open conversation")).toHaveCount(0);
  await card(page, "A").click();
  await expect(panel(page, "Path A").getByLabel("Add a step").locator("option", { hasText: "Start a series" })).toHaveCount(0);
});

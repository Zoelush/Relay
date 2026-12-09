import { test, expect, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { startLocalStatus } from "../../scripts/local-status";

/**
 * Phase 17 L3a (docs/LAUNCH_STEP6.md; docs/LAUNCH_PLAN.md, decisions 25 to 29), end to end. Happy
 * path: Relay's sweep pushes its state to the status page, which shows each part working; Rae (on the
 * staff list) posts an incident from /ops, which the page and its feed show, its effect winning over
 * the measured state, then resolves it. Failure path: Relay stops, so snapshots stop, and the page says
 * it can't see Relay's state while still showing what staff post.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>> | null = null;
let status: Awaited<ReturnType<typeof startLocalStatus>>;
test.use({ viewport: { width: 1280, height: 1000 } });
test.setTimeout(180_000);
test.beforeAll(async () => {
  // The status page outlives Relay here, as it does deployed; it calls Relay stale after 5 seconds.
  status = await startLocalStatus({ port: 9302, secret: "status-".repeat(8), staleAfterMs: 5000 });
  relay = await startLocalRelay({
    apiPort: 9300,
    hostPort: 9301,
    idpPort: 9303,
    aiAgent: false,
    ops: { minimumVolume: 1, everyMs: 1000 },
    status: { origin: status.origin, secret: status.secret },
  });
});
test.afterAll(async () => {
  await relay?.close();
  await status?.close();
});
const part = (page: Page, name: string) => page.getByRole("region", { name: "Parts of Relay" }).getByRole("listitem").filter({ has: page.getByRole("heading", { name }) });

test("Relay's state reaches the status page, and an incident staff post at /ops shows there and in the feed until it's resolved", async ({ page, browser }) => {
  // The sweep's snapshot arrives within a few seconds; the page shows every part working.
  await expect.poll(async () => (await (await fetch(status.origin)).text()).includes("Relay is working normally."), { timeout: 30_000 }).toBe(true);
  await page.goto(status.origin);
  await expect(page.getByRole("heading", { name: "Relay status", level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "Summary" })).toHaveText("Relay is working normally.");
  for (const name of ["Messenger", "Inbox", "Live updates", "Zoe, the AI agent"]) {
    await expect(part(page, name)).toContainText("Operational");
    await expect(part(page, name).getByRole("list", { name: new RegExp(`^${name}, the last 90 days$`) }).getByRole("listitem")).toHaveCount(90);
  }

  // Rae posts an incident from /ops.
  const staff = await (await browser.newContext()).newPage();
  await staff.goto(relay!.apiOrigin + "/ops");
  await staff.getByRole("link", { name: "Sign in with your Relay staff account" }).click();
  await staff.getByRole("navigation", { name: "People" }).getByRole("link", { name: /Rae Support/ }).click();
  const section = staff.getByRole("region", { name: "Status page" });
  await expect(section).toContainText(/It last took Relay's state at/);
  const form = section.locator(".card", { has: staff.getByRole("heading", { name: "Post a new incident" }) });
  await form.getByLabel("Title").fill("Messages are slow to arrive");
  await form.getByLabel("Messenger").selectOption("degraded");
  await form.getByLabel("Message, shown publicly").fill("Some messages take a minute to arrive. We're looking into it.");
  await form.getByRole("button", { name: "Post incident" }).click();
  await expect(staff.getByRole("status").filter({ hasText: "Posted to the status page." })).toBeVisible();

  // The page shows it, and its stated effect wins over what Relay measured.
  await page.reload();
  const open = page.getByRole("region", { name: "Open incidents" });
  await expect(open.getByRole("article", { name: "Messages are slow to arrive" })).toContainText("Investigating");
  await expect(open).toContainText("Affects Messenger: degraded.");
  await expect(part(page, "Messenger")).toContainText("Degraded");
  await expect(part(page, "Inbox")).toContainText("Operational");
  await expect(page.getByRole("region", { name: "Summary" })).toHaveText("Part of Relay is degraded.");
  const feed = await (await fetch(status.origin + "/feed.atom")).text();
  expect(feed).toContain("<title>Investigating: Messages are slow to arrive</title>");

  // Resolved from its own form on /ops: it moves to past incidents, and the part is working again.
  const card = section.locator(".card", { has: staff.getByRole("heading", { name: "Messages are slow to arrive" }) });
  await card.getByLabel("State").selectOption("resolved");
  await card.getByLabel("Message, shown publicly").fill("Messages arrive as usual again.");
  await card.getByRole("button", { name: "Post update" }).click();
  await expect(staff.getByRole("status").filter({ hasText: "Posted to the status page." })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("region", { name: "Open incidents" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Past incidents" }).getByRole("article", { name: "Messages are slow to arrive" })).toContainText("Resolved");
  await expect(part(page, "Messenger")).toContainText("Operational");
  expect(await (await fetch(status.origin + "/feed.atom")).text()).toContain("<title>Resolved: Messages are slow to arrive</title>");
});

test("when Relay stops, the status page says it can't see Relay's state, and still shows what staff post", async ({ page }) => {
  await expect.poll(async () => (await (await fetch(status.origin)).text()).includes("Relay is working normally."), { timeout: 30_000 }).toBe(true);
  await relay!.close();
  relay = null;
  // The page reloads itself each minute; here it's reloaded until five seconds without a snapshot have passed.
  await page.goto(status.origin);
  await expect
    .poll(async () => (await page.reload(), await page.getByRole("region", { name: "Summary" }).textContent()), { timeout: 20_000, intervals: [1000] })
    .toContain("We can't see Relay's state right now.");
  await expect(page.getByRole("region", { name: "Summary" })).toContainText(/Relay last reported at \d+ \w+ \d{4}, \d{2}:\d{2} UTC\./);
  await expect(part(page, "Messenger")).toContainText("Unknown");
  // With Relay down, the operator posts from the command line's code path; the page shows it.
  const { postIncident } = await import("../../server/status-client");
  await postIncident({ origin: status.origin, secret: status.secret }, { key: "cli_" + "e".repeat(32), title: "Relay is unreachable", state: "investigating", message: "We're working on it.", impact: { messenger: "outage", inbox: "outage" } });
  await page.reload();
  await expect(page.getByRole("region", { name: "Open incidents" }).getByRole("article", { name: "Relay is unreachable" })).toBeVisible();
  await expect(part(page, "Messenger")).toContainText("Outage");
  await expect(part(page, "Zoe, the AI agent")).toContainText("Unknown");
});

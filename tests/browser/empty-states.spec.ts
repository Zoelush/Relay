import { test, expect, type Browser, type Page, type Route } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";

/**
 * Phase 17 L2a (docs/LAUNCH_STEP3.md, decisions 14 to 18): the sweep. A workspace made by sign-up
 * has nothing in it. Every screen of the app's eight areas is opened as its owner sees it, and each
 * must say what goes there (the shared empty state, `data-empty="new"`), or be a form or a
 * dashboard that's whole without data. Nothing is left "Loading…". Searches that match nothing say
 * so and clear. Then each screen's load is made to fail: it must say so plainly with "Try again"
 * (`data-empty="failed"`), and trying again must bring the screen back. An agent, who can't set the
 * workspace up, sees the empty states without their actions.
 *
 * L2b adds Settings' pages to SCREENS, and L2c the messenger, the portal and the help center.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1280, height: 860 } });
test.setTimeout(240_000);
const PASSWORD = "a long, varied passphrase";
let origin = "";
let ownerState: Awaited<ReturnType<Awaited<ReturnType<Browser["newContext"]>>["storageState"]>>;

test.beforeAll(async ({ browser }) => {
  relay = await startLocalRelay({ apiPort: 9278, hostPort: 9279, aiAgent: false });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("http://relay.localhost:9279/signup");
  const form = page.getByRole("region", { name: "Sign up" });
  await form.getByLabel("Work email").fill("ada@fresh.example");
  await form.getByLabel("Company name").fill("Fresh Co");
  await expect(form.getByText(/is yours if you want it/)).toBeVisible();
  await form.getByRole("button", { name: "Email me a link" }).click();
  await expect.poll(() => relay.email.outbox.length, { timeout: 20_000 }).toBe(1);
  const link = /http:\S+\/welcome#relay_sup_\w+/.exec((await relay.email.read(relay.email.outbox[0])).text)![0];
  await page.goto(link);
  await page.getByLabel("Your name").fill("Ada Fresh");
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Password again").fill(PASSWORD);
  await page.getByRole("button", { name: "Start my workspace" }).click();
  await page.getByRole("dialog", { name: "Welcome to Relay" }).getByRole("button", { name: "Continue" }).click({ timeout: 15_000 });
  await page.getByRole("dialog", { name: "Get set up" }).getByRole("button", { name: "Close" }).click();
  origin = new URL(page.url()).origin;
  ownerState = await context.storageState();
  await context.close();
});
test.afterAll(async () => {
  await relay?.close();
});

/** A GET of one of the agent API's paths (and, for Zoe's, one view). */
const at = (path: string, view?: string) => (u: URL) => u.pathname === "/api/agent/" + path && (!view || u.searchParams.get("view") === view);
/** Only the first such request: a dashboard retries each chart on its own. */
const once = (match: (u: URL) => boolean) => {
  let seen: string | null = null;
  return (u: URL) => match(u) && (seen === null || seen === u.href) && (seen = u.href) !== null;
};
type Screen = {
  name: string;
  hash: string;
  /** The load that fills it, made to fail in the third test (null: it has none of its own). */
  load: ((u: URL) => boolean) | null;
  /** The empty state a new workspace shows, by name; "any" for a dashboard's charts; null for a form. */
  fresh: string | null;
  /** Its load is a POST that only reads (a report's chart). */
  post?: boolean;
};
const zoe = (page: string, load: ((u: URL) => boolean) | null, fresh: string | null = null): Screen => ({ name: `Zoe › ${page}`, hash: `#zoe/${page}`, load, fresh });
const SCREENS: Screen[] = [
  { name: "Inbox", hash: "", load: at("view-page"), fresh: "No conversations yet" },
  { name: "Live dashboard", hash: "#reports/live", load: at("live-dashboard"), fresh: "any" },
  { name: "Reports", hash: "#reports", load: once(at("report-metric")), fresh: "any", post: true },
  { name: "Outbound", hash: "#outbound", load: at("outbound"), fresh: "No outbound messages yet" },
  { name: "Workflows", hash: "#workflows", load: at("workflows"), fresh: "No workflows yet" },
  { name: "Run log", hash: "#workflows/runs", load: at("workflow-runs"), fresh: "No runs yet" },
  { name: "People", hash: "#people", load: at("people"), fresh: "No people yet" },
  { name: "Companies", hash: "#people/all-companies", load: at("people"), fresh: "No companies yet" },
  { name: "Knowledge", hash: "#knowledge", load: at("knowledge"), fresh: "Nothing in Knowledge yet" },
  { name: "Websites", hash: "#knowledge/websites", load: at("knowledge-sources"), fresh: "No websites yet" },
  { name: "Help centers", hash: "#knowledge/help-centers", load: at("help-centers"), fresh: "No help center yet" },
  { name: "AI index", hash: "#knowledge/ai-index", load: at("knowledge-index"), fresh: null },
  { name: "Content health", hash: "#knowledge/health", load: at("knowledge-health"), fresh: null },
  zoe("overview", at("zoe", "overview")),
  zoe("guidance", at("zoe", "guidance")),
  zoe("specialists", at("zoe", "specialists"), "No specialists yet"),
  zoe("escalation", at("ai-settings")),
  zoe("content", at("zoe", "content"), "Nothing she can use yet"),
  zoe("actions", at("zoe", "connectors"), "No connectors yet"),
  zoe("procedures", at("zoe", "procedures"), "No procedures yet"),
  zoe("playground", null),
  zoe("messenger", at("zoe", "deploy")),
  zoe("performance", at("zoe", "performance")),
  zoe("review", at("zoe", "review"), "Nothing to review"),
  zoe("gaps", at("zoe", "gaps"), "No questions she couldn't answer"),
  zoe("resolutions", at("ai-settings")),
  zoe("monitors", at("zoe", "monitors")),
  zoe("incidents", at("zoe", "incidents"), "No open incidents"),
  zoe("settings", at("ai-settings")),
];

async function owner(browser: Browser) {
  return (await browser.newContext({ storageState: ownerState })).newPage();
}
/** Opens a screen with a fresh load (a change of hash alone would keep what's loaded). */
async function open(page: Page, hash: string) {
  await page.goto("about:blank");
  await page.goto(origin + "/agent" + hash);
  await expect(page.getByRole("button", { name: /^Account: Ada Fresh/ })).toBeVisible({ timeout: 15_000 });
}
const FAILED = "The test made this fail.";
const failing = (post = false) => (route: Route) =>
  post || route.request().method() === "GET"
    ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "UNAVAILABLE", message: FAILED } }) })
    : route.continue();

test("every screen of a new workspace says what goes there, and nothing is left loading", async ({ browser }) => {
  const page = await owner(browser);
  for (const s of SCREENS) {
    await test.step(s.name, async () => {
      await open(page, s.hash);
      if (s.fresh === "any") await expect(page.locator('[data-empty="new"]').first()).toBeVisible();
      else if (s.fresh) await expect(page.getByRole("group", { name: s.fresh })).toBeVisible();
      else await expect(page.locator(".pg-area-main h2, .pg-settings-page h2").first()).toBeVisible();
      await expect(page.locator('[data-empty="failed"]')).toHaveCount(0);
      await expect(page.getByText("Loading…", { exact: true })).toHaveCount(0, { timeout: 10_000 });
    });
  }
  // A new workspace's owner gets the action that fills it: the inbox offers the messenger.
  await open(page, "");
  const inbox = page.getByRole("group", { name: "No conversations yet" });
  await inbox.getByRole("link", { name: "Install the messenger" }).click();
  await expect(page.getByRole("heading", { name: "Messenger", level: 2 })).toBeVisible();
  await open(page, "#workflows");
  await page.getByRole("group", { name: "No workflows yet" }).getByRole("button", { name: "New workflow" }).click();
  await expect(page.getByRole("group", { name: "No workflows yet" })).toHaveCount(0);
});

test("an agent sees the empty states without the actions only a manager may take", async ({ browser }) => {
  const manager = await owner(browser);
  await open(manager, "#settings/teammates");
  const form = manager.getByRole("form", { name: "Invite a teammate" });
  await form.getByLabel("Email").fill("bo@fresh.example");
  await form.getByLabel("Role").selectOption({ label: "Agent" });
  await form.getByRole("button", { name: "Invite" }).click();
  await expect(manager.getByLabel("Invitation link")).toContainText("/invite#relay_inv_", { timeout: 15_000 });
  const link = (await manager.getByLabel("Invitation link").textContent())!.trim();

  const bo = await (await browser.newContext()).newPage();
  await bo.goto(link);
  const join = bo.getByRole("region", { name: "Join a workspace" });
  await join.getByLabel("Your name").fill("Bo Agent");
  await join.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await join.getByLabel("Password again").fill(PASSWORD);
  await join.getByRole("button", { name: "Join and sign in" }).click();
  const inbox = bo.getByRole("group", { name: "No conversations yet" });
  await expect(inbox).toBeVisible({ timeout: 15_000 });
  await expect(inbox.getByRole("link")).toHaveCount(0);
  await expect(inbox.getByRole("button")).toHaveCount(0);
  // An agent has no first run and no checklist: nothing for them to do there.
  await expect(bo.getByRole("dialog", { name: "Welcome to Relay" })).toHaveCount(0);
  await bo.goto(origin + "/agent#knowledge");
  const knowledge = bo.getByRole("group", { name: "Nothing in Knowledge yet" });
  await expect(knowledge).toContainText("Articles, snippets and files your team adds appear here");
  await expect(knowledge.getByRole("button")).toHaveCount(0);
});

test("a search or filter that matches nothing says so, and clearing it brings the screen back", async ({ browser }) => {
  const page = await owner(browser);
  // Something to find first, so "no matches" is a search's, not an empty workspace's.
  await open(page, "#knowledge");
  await page.getByRole("group", { name: "Nothing in Knowledge yet" }).getByRole("button", { name: "New article" }).click();
  await expect(page.getByRole("region", { name: "Knowledge records" }).getByRole("listitem")).toHaveCount(1);
  await page.getByLabel("Search knowledge").fill("zzz-nothing-like-this");
  const none = page.getByRole("group", { name: "No items match" });
  await expect(none).toBeVisible();
  await none.getByRole("button", { name: "Clear search" }).click();
  await expect(page.getByLabel("Search knowledge")).toHaveValue("");
  await expect(page.getByRole("region", { name: "Knowledge records" }).getByRole("listitem")).toHaveCount(1);

  await open(page, "#outbound");
  await page.getByRole("button", { name: "New message" }).first().click();
  await page.getByRole("form", { name: "New message" }).getByLabel("Title").fill("Welcome tour");
  await page.getByRole("form", { name: "New message" }).getByRole("button", { name: "Create" }).click();
  await page.getByRole("button", { name: /^All messages/ }).click();
  await page.getByLabel("Content type").selectOption("banner");
  const banners = page.getByRole("group", { name: "No banners here" });
  await expect(banners).toBeVisible();
  await banners.getByRole("button", { name: "Show all content types" }).click();
  await expect(page.getByRole("table", { name: "Messages" })).toContainText("Welcome tour");

  await open(page, "#workflows/runs");
  await page.getByLabel("Outcome").selectOption({ index: 1 });
  const runs = page.getByRole("group", { name: "No runs match" });
  await expect(runs).toBeVisible();
  await runs.getByRole("button", { name: "Clear filters" }).click();
  await expect(page.getByRole("group", { name: "No runs yet" })).toBeVisible();
});

test("a load that fails says so plainly with Try again, and trying again brings the screen back", async ({ browser }) => {
  const page = await owner(browser);
  for (const s of SCREENS.filter((x) => x.load)) {
    await test.step(s.name, async () => {
      const fail = failing(s.post);
      await page.route(s.load!, fail);
      await open(page, s.hash);
      const failed = page.locator('[data-empty="failed"]').first();
      await expect(failed).toContainText(FAILED);
      const again = failed.getByRole("button", { name: "Try again" });
      await expect(again).toBeVisible();
      await page.unroute(s.load!, fail);
      await again.click();
      await expect(page.locator('[data-empty="failed"]')).toHaveCount(0);
    });
  }
  // Not Relay's answer: a proxy's error page, and no answer at all, each in plain words.
  await test.step("a proxy's error page", async () => {
    const proxy = (r: Route) => r.fulfill({ status: 502, contentType: "text/html", body: "<html>Bad gateway</html>" });
    const outbound = at("outbound");
    await page.route(outbound, proxy);
    await open(page, "#outbound");
    await expect(page.locator('[data-empty="failed"]')).toContainText("Relay is unavailable just now. Try again in a moment.");
    await page.unroute(outbound, proxy);
  });
  await test.step("no answer at all", async () => {
    const drop = (r: Route) => r.abort("connectionfailed");
    const notifications = at("notifications");
    await open(page, "");
    await page.route(notifications, drop);
    await page.getByRole("button", { name: /^Notifications/ }).first().click();
    const dialog = page.getByRole("dialog", { name: "Notifications" });
    await expect(dialog.locator('[data-empty="failed"]')).toContainText("Relay can't be reached. Check your connection, then try again.");
    await page.unroute(notifications, drop);
    await dialog.getByRole("button", { name: "Try again" }).click();
    await expect(dialog.getByRole("group", { name: "No notifications" })).toBeVisible();
  });
});

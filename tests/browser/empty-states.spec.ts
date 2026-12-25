import { test, expect as baseExpect, type Browser, type Page, type Route } from "./test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";
import { section as messengerSection } from "./messenger-sections";

/**
 * Phase 17 L2a (docs/LAUNCH_STEP3.md, decisions 14 to 18): the sweep. A workspace made by sign-up
 * has nothing in it. Every screen of the app's eight areas is opened as its owner sees it, and each
 * must say what goes there (the shared empty state, `data-empty="new"`), or be a form or a
 * dashboard that's whole without data. Nothing is left "Loading…". Searches that match nothing say
 * so and clear. Then each screen's load is made to fail: it must say so plainly with "Try again"
 * (`data-empty="failed"`), and trying again must bring the screen back. An agent, who can't set the
 * workspace up, sees the empty states without their actions.
 *
 * L2b (docs/LAUNCH_STEP4.md, decisions 19 to 21) adds every Settings page: a page whose load fails
 * fails whole, with "Try again", and its lists say what goes there. L2c adds the messenger, the portal
 * and the help center.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1280, height: 860 }, screenshot: "only-on-failure" });
// Each part is up to 60 screens, each opened fresh: give it, and each check, room on a busy machine.
test.setTimeout(600_000);
const expect = baseExpect.configure({ timeout: 15_000 });
const PASSWORD = "a long, varied passphrase";
let origin = "";
/** L2c: the new workspace, its brand, and the website its messenger may run on. */
let workspaceId = "";
let brandId = "";
/**
 * The customer's site is the local host's test page, booting the new workspace's messenger: a page a
 * route makes up counts as public, and the browser won't let it load the local relay.
 */
const shopUrl = () => `${relay.hostOrigin}/?${new URLSearchParams({ workspace: workspaceId, brand: brandId })}`;
let ownerState: Awaited<ReturnType<Awaited<ReturnType<Browser["newContext"]>>["storageState"]>>;

test.beforeAll(async ({ browser }) => {
  test.setTimeout(180_000);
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
  // The new workspace's app loads at its own address; on a busy machine that takes a while.
  await page.waitForURL(/\/agent/, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.getByRole("dialog", { name: "Welcome to Relay" }).getByRole("button", { name: "Continue" }).click({ timeout: 30_000 });
  await page.getByRole("dialog", { name: "Get set up" }).getByRole("button", { name: "Close" }).click();
  origin = new URL(page.url()).origin;
  ownerState = await context.storageState();
  workspaceId = await page.evaluate(async () => ((await (await fetch("/api/agent/inbox")).json()) as { storage: { workspaceId: string } }).storage.workspaceId);
  // The messenger runs only on a brand's websites: the customers' part of the sweep uses one.
  brandId = await tenant(relay.db.connect, workspaceId, async (db) => {
    const id: string = (await db.query<{ id: string }>("SELECT id FROM brands WHERE workspace_id=$1 ORDER BY id LIMIT 1", [workspaceId])).rows[0].id;
    await db.query("UPDATE brands SET settings=jsonb_set(settings,'{allowedOrigins}',$3::jsonb) WHERE workspace_id=$1 AND id=$2", [workspaceId, id, JSON.stringify([relay.hostOrigin])]);
    return id;
  });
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
  /** A Settings link entry: the heading of the page it sends you to (that page's own empty state is `fresh`). */
  to?: string;
};
/** One Settings page; its section of `settings` when that's its load. */
const settings = (page: string, load: ((u: URL) => boolean) | null, fresh: string | null = null): Screen => ({ name: `Settings › ${page}`, hash: `#settings/${page}`, load, fresh });
/** A Settings entry managed elsewhere: opening it goes there, as clicking it does. */
const linked = (page: string, to: string, fresh: string | null = null): Screen => ({ ...settings(page, null, fresh), to });
const section = (name: string) => (u: URL) => u.pathname === "/api/agent/settings" && u.searchParams.get("section") === name;
const zoe = (page: string, load: ((u: URL) => boolean) | null, fresh: string | null = null): Screen => ({ name: `Zoe › ${page}`, hash: `#zoe/${page}`, load, fresh });
const SCREENS: Screen[] = [
  { name: "Inbox", hash: "", load: at("view-page"), fresh: "No conversations yet" },
  { name: "Live dashboard", hash: "#reports/live", load: at("live-dashboard"), fresh: "any" },
  { name: "Reports", hash: "#reports", load: once(at("report-metric")), fresh: "any", post: true },
  { name: "Outbound", hash: "#outbound", load: at("outbound"), fresh: "No outbound messages yet" },
  { name: "Series", hash: "#outbound/series", load: at("outbound-series"), fresh: "No series yet" },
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
  // Settings, every page settingsOverview lists (a unit test holds it to that list).
  settings("profile", section("profile")),
  settings("notifications", section("profile")),
  settings("appearance", null),
  settings("general", section("general")),
  settings("teammates", at("teammates")),
  settings("roles", at("roles")),
  settings("teams", at("teams"), "No teams yet"),
  settings("assignments", at("teams"), "No team inboxes yet"),
  settings("office-hours", at("calendars")),
  settings("slas", at("sla-policies"), "No SLAs yet"),
  settings("tags", at("tags"), "No tags yet"),
  settings("attributes", at("attributes"), "No attributes yet"),
  settings("custom-objects", at("object-types"), "No object types yet"),
  settings("ticket-types", at("ticket-types"), "No ticket types yet"),
  settings("brands", at("brands")),
  settings("messenger", at("messenger")),
  settings("portal", at("portal-settings"), "No custom domains yet"),
  settings("email", at("email-settings"), "No mail received yet"),
  settings("whatsapp", at("whatsapp-settings"), "No one has opted in yet"),
  settings("sms", at("sms-settings"), "No consent recorded yet"),
  settings("meta", at("meta-settings")),
  settings("community", at("community-settings")),
  settings("voice", at("voice-settings"), "No numbers yet"),
  settings("suppressions", at("suppressions"), "Nothing is suppressed"),
  settings("macros", null, "No personal macros yet"),
  settings("customizations", null),
  linked("views", "All", "No conversations yet"),
  linked("workflows", "Workflows", "No workflows yet"),
  settings("events", at("events-settings"), "No events yet"),
  settings("subscriptions", at("subscription-settings"), "No subscription types yet"),
  settings("reporting", at("reporting-status")),
  settings("outbound", at("outbound")),
  { ...settings("ai-agent", at("zoe", "overview")), to: "Zoe AI agent" },
  settings("ai-providers", at("ai-providers")),
  settings("copilot", at("copilot-settings")),
  settings("import", at("import")),
  linked("help-centers", "Help centers", "No help center yet"),
  linked("websites", "Websites", "No websites yet"),
  linked("ai-index", "AI index"),
  linked("content-health", "Content health"),
  settings("developers", at("developer-settings"), "No tokens yet"),
  settings("traces", null),
  settings("webhooks", at("developer-webhooks"), "No webhooks yet"),
  settings("apps", at("developer-apps"), "No apps installed"),
  settings("app-directory", at("app-directory"), "No apps in the directory yet"),
  settings("sign-in", at("account")),
  settings("sessions", at("security-sessions")),
  settings("access", at("security-access")),
  settings("sso", at("sso-settings"), "No domains yet"),
  settings("data-requests", at("data-requests"), "No data requests yet"),
  settings("retention", at("retention")),
  settings("data-protection", at("data-protection"), "No custom patterns yet"),
  settings("links", at("links"), "No trusted domains yet"),
  settings("support-access", at("support-access")),
  settings("health-check", at("health-check")),
  settings("trust", null),
  settings("plan", at("plan")),
  settings("seats", at("seats")),
  settings("usage", at("usage")),
  settings("invoices", at("invoices")),
  settings("audit", at("audit")),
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

/** The sweep runs in two parts, each with its own time: the app's areas, then Settings. */
const PARTS: [string, Screen[]][] = [
  ["the app's areas", SCREENS.filter((s) => !s.hash.startsWith("#settings"))],
  ["Settings", SCREENS.filter((s) => s.hash.startsWith("#settings"))],
];
async function fresh(page: Page, screens: Screen[]) {
  for (const s of screens) {
    await test.step(s.name, async () => {
      await open(page, s.hash);
      if (s.to) await expect(page.getByRole("heading", { name: s.to, exact: true }).first()).toBeVisible();
      if (s.fresh === "any") await expect(page.locator('[data-empty="new"]').first()).toBeVisible();
      else if (s.fresh) await expect(page.getByRole("group", { name: s.fresh })).toBeVisible();
      else await expect(page.locator(".pg-area-main h2, .pg-settings-page h2").first()).toBeVisible();
      await expect(page.locator('[data-empty="failed"]')).toHaveCount(0);
      await expect(page.getByText("Loading…", { exact: true })).toHaveCount(0, { timeout: 10_000 });
    });
  }
}
async function failingLoads(page: Page, screens: Screen[]) {
  for (const s of screens.filter((x) => x.load)) {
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
}

test("every Settings page in a new workspace says what goes there, and nothing is left loading", async ({ browser }) => {
  await fresh(await owner(browser), PARTS[1][1]);
});

test("every screen of the app's areas in a new workspace says what goes there, and nothing is left loading", async ({ browser }) => {
  const page = await owner(browser);
  await fresh(page, PARTS[0][1]);
  // A new workspace's owner gets the action that fills it: the inbox offers the messenger.
  await open(page, "");
  const inbox = page.getByRole("group", { name: "No conversations yet" });
  await inbox.getByRole("link", { name: "Install the messenger" }).click();
  await expect(page.getByRole("heading", { name: "Messenger", level: 2 })).toBeVisible();
  // Where the page's own create button is in view, the empty state adds no second one (decision 21).
  for (const [hash, empty, create] of [
    ["#workflows", "No workflows yet", "New workflow"],
    ["#outbound", "No outbound messages yet", "New message"],
    ["#knowledge/websites", "No websites yet", "Add a website"],
  ]) {
    await open(page, hash);
    await expect(page.getByRole("group", { name: empty })).toBeVisible();
    await expect(page.getByRole("button", { name: create })).toHaveCount(1);
  }
  await open(page, "#workflows");
  await page.getByRole("button", { name: "New workflow" }).click();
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

test("a Settings page whose load fails says so plainly with Try again, and trying again brings it back", async ({ browser }) => {
  const page = await owner(browser);
  await failingLoads(page, PARTS[1][1]);
  // Settings' own list of pages: without it no page can be shown, so Settings says so (L2b).
  await test.step("Settings itself", async () => {
    const overview = section("overview");
    const fail = failing();
    await page.route(overview, fail);
    await open(page, "#settings/teams");
    const failed = page.locator('[data-empty="failed"]');
    await expect(failed).toContainText("Couldn't load Settings");
    await page.unroute(overview, fail);
    await failed.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("group", { name: "No teams yet" })).toBeVisible();
  });
});

test("a load in the app's areas that fails says so plainly with Try again, and trying again brings the screen back", async ({ browser }) => {
  const page = await owner(browser);
  await failingLoads(page, PARTS[0][1]);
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

/** L2c: a customer on the brand's website, in a browser of their own. */
const customer = async (browser: Browser) => (await browser.newContext()).newPage();
/** Opens the shop and its messenger; the launcher's shadow root is closed, so the frame is found by its address. */
async function messenger(page: Page) {
  await page.goto(shopUrl());
  await expect(page.locator("relay-launcher")).toHaveAttribute("data-ready", "true");
  await page.getByRole("button", { name: "Open support", exact: true }).click();
  await expect.poll(() => page.frames().some((f) => f.url().includes("/messenger/frame.html"))).toBe(true);
  return page.frames().find((f) => f.url().includes("/messenger/frame.html"))!;
}
const messengerPath = (path: string) => (u: URL) => u.pathname === "/v1/messenger/" + path;

test("a new workspace's customers see what goes there, and Help only once a help center is live (L2c)", async ({ browser }) => {
  const shop = await customer(browser);
  let frame = await messenger(shop);
  const nav = () => frame.getByRole("navigation");
  // Decision 22: no help center yet, so no Help, and no empty "Recent" on the home.
  await expect(nav().getByRole("button", { name: "Messages" })).toBeVisible();
  await expect(nav().getByRole("button", { name: "Help" })).toHaveCount(0);
  await expect(frame.getByRole("heading", { name: "Recent" })).toHaveCount(0);
  await nav().getByRole("button", { name: "Messages" }).click();
  await expect(frame.getByRole("group", { name: "No conversations yet" })).toContainText("Messages you send us appear here");

  // A list that couldn't load says so, never "No conversations yet", and comes back when tried again.
  const conversations = messengerPath("conversations");
  const failConversations = failing();
  await shop.route(conversations, failConversations);
  frame = await messenger(shop);
  await nav().getByRole("button", { name: "Messages" }).click();
  const failed = frame.locator('[data-empty="failed"]');
  await expect(failed).toContainText("Couldn't load your conversations");
  await expect(failed).toContainText(FAILED);
  await expect(frame.getByRole("group", { name: "No conversations yet" })).toHaveCount(0);
  await shop.unroute(conversations, failConversations);
  await failed.getByRole("button", { name: "Try again" }).click();
  await expect(frame.getByRole("group", { name: "No conversations yet" })).toBeVisible();

  // Settings › Messenger says why Help isn't showing.
  const owner_ = await owner(browser);
  await open(owner_, "#settings/messenger");
  await messengerSection(owner_, "Widget", "Spaces", "Content");
  await expect(owner_.getByRole("list", { name: "Spaces" })).toContainText("Hidden until this brand's help center is live.");

  // The owner makes a help center (live, with nothing in it): Help appears by itself.
  await open(owner_, "#knowledge/help-centers");
  await owner_.getByLabel("Help center name").fill("Fresh Help", { timeout: 15_000 });
  await owner_.getByRole("button", { name: "Create help center" }).click();
  await expect
    .poll(() => tenant(relay.db.connect, workspaceId, async (db) => (await db.query("SELECT 1 FROM help_centers WHERE workspace_id=$1", [workspaceId])).rows.length))
    .toBe(1);
  const slug = await tenant(relay.db.connect, workspaceId, async (db) => (await db.query<{ slug: string }>("SELECT slug FROM help_centers WHERE workspace_id=$1", [workspaceId])).rows[0].slug);
  frame = await messenger(shop);
  await nav().getByRole("button", { name: "Help" }).click();
  await expect(frame.getByRole("group", { name: "No articles yet" })).toContainText("You can still send us a message.");
  const help = messengerPath("help");
  const failHelp = failing();
  await shop.route(help, failHelp);
  frame = await messenger(shop);
  await nav().getByRole("button", { name: "Help" }).click();
  await expect(frame.locator('[data-empty="failed"]')).toContainText("Couldn't load help articles");
  await shop.unroute(help, failHelp);
  await frame.locator('[data-empty="failed"]').getByRole("button", { name: "Try again" }).click();
  await expect(frame.getByRole("group", { name: "No articles yet" })).toBeVisible();

  // The public help center says the same, in its own look.
  await shop.goto(`${relay.apiOrigin}/help/${workspaceId}/${slug}/en`);
  await expect(shop.getByRole("group", { name: "No articles yet" })).toContainText("Articles will appear here once they're published.");
});

test("the portal says what will appear there, and a load that fails says so with Try again (L2c)", async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  const requests = (u: URL) => u.pathname === "/v1/portal/requests";
  const fail = failing();
  await page.route(requests, fail);
  await page.goto(relay.hostOrigin + "/demo/portal-link?user=sam");
  const failed = page.locator('[data-empty="failed"]');
  await expect(failed).toContainText("Couldn't load your requests");
  await expect(failed).toContainText(FAILED);
  await page.unroute(requests, fail);
  await failed.getByRole("button", { name: "Try again" }).click();
  const none = page.getByRole("group", { name: "No requests yet" });
  await expect(none).toContainText("Conversations and tickets shared with you will appear here.");
  // Decision 24: the demo brand's help center is live, so the empty list links to it.
  await expect(none.getByRole("link", { name: "Visit the help center" })).toBeVisible();

  // The page itself (the brand and the session) couldn't load: Try again loads it again.
  const context = (u: URL) => u.pathname === "/v1/portal/context";
  const failContext = failing();
  await page.route(context, failContext);
  await page.reload();
  await expect(page.locator('[data-empty="failed"]')).toContainText("Couldn't load this page");
  await page.unroute(context, failContext);
  await page.locator('[data-empty="failed"]').getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { name: "Your requests" })).toBeVisible();
});

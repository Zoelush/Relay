import { test, expect, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";
import { getIdentity } from "../../server/people";
import { setSubscription } from "../../server/subscriptions";

/**
 * News items (phase 13, O6a; docs/OUTBOUND_STEP8.md), end to end with the demo's seed: "News:
 * shared reports" (live, pushed to signed-in users) and the draft "News: a faster inbox". Happy
 * path: a manager sets the draft live; Grace's visit counts the pushed item as unread on the
 * launcher and the News tab, with a card at the top of Home; she opens News, reads it (personalised,
 * no longer unread) and reacts; the editor shows who read it and the reaction. Failure path: a
 * visitor outside the audience has no News tab; Sam, opted out of its subscription type, can read
 * the pushed item but is never notified (the entry says why); a news item without a title can't go
 * live, and offers no control group or A/B test. Then the messenger as things change: an item
 * notified while it's open shows at once, Back returns to the card it was opened from, a slow
 * answer for one item never shows over the next, a failed load can be tried again, News closes when
 * its last item is taken down, and the launcher's badge doesn't outlive a logout.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9350, hostPort: 9351, inboxViews: true, aiAgent: false, examplePeople: true, exampleOutbound: true, exampleNews: true });
});
test.afterAll(async () => {
  await relay?.close();
});
const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (db) => (await db.query<T>(text, values)).rows);
const messengerFrame = async (page: Page) => {
  await expect.poll(() => page.frames().some((f) => f.url().includes("/messenger/frame.html")), { timeout: 15000 }).toBe(true);
  return page.frames().find((f) => f.url().includes("/messenger/frame.html"))!;
};

test("a draft set live; Grace sees the pushed item unread, opens News, reads it and reacts; the editor counts both", async ({ browser, page }) => {
  // The draft goes live (browsed, not notified).
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByLabel("Content type").selectOption("news");
  const list = page.getByRole("table", { name: "Messages" });
  await expect(list.getByRole("button", { name: "News: shared reports" })).toBeVisible();
  await list.getByRole("button", { name: "News: a faster inbox" }).click();
  await expect(page).toHaveURL(/#outbound\/m\/news-faster-inbox$/);
  await expect(page.getByLabel("News item title")).toHaveValue("A faster inbox");
  await expect(page.getByRole("checkbox", { name: /^Notify the audience/ })).not.toBeChecked();
  await expect(page.getByRole("list", { name: "What stops it going live" })).toHaveCount(0);
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByLabel("Message state")).toHaveText("Live");

  // Grace visits: one unread item, for the launcher's badge (its button is in a closed shadow root).
  const site = await (await browser.newContext()).newPage();
  const due = site.waitForResponse((r) => r.url().endsWith("/v1/messenger/due"), { timeout: 15000 });
  await site.goto(relay.hostOrigin + "/?user=grace-demo");
  expect((await (await due).json()).news).toEqual({ pushed: 1, unread: 1 });
  await site.getByRole("button", { name: "Open support" }).click();
  const frame = await messengerFrame(site);
  // Home: the pushed item at the top; News says it has one unread.
  const cards = frame.getByRole("region", { name: "News" });
  await expect(cards.getByRole("button", { name: /^New · From .*Shared reports are here$/ })).toBeVisible({ timeout: 15000 });
  await expect(frame.getByRole("button", { name: "News, 1 unread" })).toBeVisible();

  // News: both items, newest first, the pushed one marked new.
  await frame.getByRole("button", { name: "News, 1 unread" }).click();
  const items = frame.getByRole("region", { name: "News" }).getByRole("button");
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText("A faster inbox");
  await expect(items.nth(1)).toContainText("New");
  await expect(items.nth(1)).toContainText("Shared reports are here");

  // Reading it: personalised; no longer unread anywhere.
  await items.nth(1).click();
  const article = frame.getByRole("article", { name: "Shared reports are here" });
  await expect(article).toContainText("Hi Grace, reports can now be shared with anyone on your team.");
  await expect(article.getByRole("link", { name: "See how it works" })).toHaveAttribute("href", "https://acme.example/shared-reports");
  await expect(frame.getByRole("button", { name: "News", exact: true })).toBeVisible();
  await expect.poll(async () => (await sql("SELECT seen_at IS NOT NULL AS seen FROM outbound_entries WHERE message_id='news-shared-reports'"))[0]).toEqual({ seen: true });

  // A reaction, then a change of mind.
  const reactions = article.getByRole("group", { name: "Reactions" });
  await reactions.getByRole("button", { name: "React with 👍" }).click();
  await expect(reactions.getByRole("button", { name: "React with 👍, 1" })).toHaveAttribute("aria-pressed", "true");
  await reactions.getByRole("button", { name: "React with 🎉" }).click();
  await expect(reactions.getByRole("button", { name: "React with 🎉, 1" })).toHaveAttribute("aria-pressed", "true");
  await expect(reactions.getByRole("button", { name: "React with 👍", exact: true })).toHaveAttribute("aria-pressed", "false");
  expect(await sql("SELECT reaction FROM outbound_news_views WHERE message_id='news-shared-reports'")).toEqual([{ reaction: "🎉" }]);

  // The editor: read by one, one reaction, notified once and read.
  await page.goto(relay.hostOrigin + "/agent#outbound/m/news-shared-reports");
  const numbers = page.getByRole("table", { name: "Message numbers" });
  await expect(numbers.getByRole("row", { name: /^Read/ })).toHaveText(/Read\s*1/);
  await expect(numbers.getByRole("row", { name: /^Reactions/ })).toHaveText(/Reactions\s*🎉 1/);
  await expect(numbers.getByRole("row", { name: /^Notified and read/ })).toHaveText(/1 \(100%\)/);
  await expect(page.getByLabel("Goal", { exact: true })).toHaveText(/^Goal “exported report” within 14 days: .* of those notified\.$/);
});

test("outside the audience, no News; opted out, readable but never notified; no title, not live", async ({ browser, page }) => {
  // A visitor (not a signed-in user) is outside "All users": no News tab.
  const visitor = await (await browser.newContext()).newPage();
  await visitor.goto(relay.hostOrigin + "/");
  await visitor.getByRole("button", { name: "Open support" }).click();
  const outside = await messengerFrame(visitor);
  await expect(outside.getByRole("navigation", { name: "Messenger spaces" })).toBeVisible({ timeout: 15000 });
  await expect(outside.getByRole("button", { name: /^News/ })).toHaveCount(0);

  // Sam opted out of Product tips: the pushed item is his to read, never unread, and the entry says why.
  await tenant(relay.db.connect, "demo", async (q) => {
    const { contactId } = await getIdentity(q, "demo", "user", "sam-news", { name: "Sam Smith", email: "sam@example.com" });
    await setSubscription(q, "demo", contactId, "product-tips", "opted_out", "preference_page", null);
  });
  const sam = await (await browser.newContext()).newPage();
  const due = sam.waitForResponse((r) => r.url().endsWith("/v1/messenger/due"), { timeout: 15000 });
  await sam.goto(relay.hostOrigin + "/?user=sam-news");
  expect((await (await due).json()).news).toEqual({ pushed: 0, unread: 0 });
  await expect
    .poll(async () => (await sql("SELECT e.status FROM outbound_entries e JOIN contacts c ON c.workspace_id=e.workspace_id AND c.id=e.contact_id WHERE e.message_id='news-shared-reports' AND c.external_id='sam-news'"))[0]?.status, { timeout: 15000 })
    .toBe("suppressed");
  await sam.getByRole("button", { name: "Open support" }).click();
  const frame = await messengerFrame(sam);
  await frame.getByRole("button", { name: "News", exact: true }).click({ timeout: 15000 });
  await expect(frame.getByRole("region", { name: "News" }).getByRole("button", { name: /Shared reports are here/ })).toBeVisible();
  await expect(frame.getByRole("region", { name: "News" })).not.toContainText("New");
  await frame.getByRole("region", { name: "News" }).getByRole("button", { name: /Shared reports are here/ }).click();
  await expect(frame.getByRole("article", { name: "Shared reports are here" })).toContainText("Hi Sam, reports can now be shared");

  // A news item with no title: what's missing is listed, and it can't go live.
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByRole("button", { name: "New message" }).click();
  const form = page.getByRole("form", { name: "New message" });
  await form.getByLabel("Title").fill("Untitled news");
  await form.getByLabel("Type").selectOption("news");
  await form.getByRole("button", { name: "Create" }).click();
  const problems = page.getByRole("list", { name: "What stops it going live" });
  await expect(problems).toContainText("Write the news item's title (120 characters at most).");
  await expect(problems).toContainText("Write the news item.");
  await expect(page.getByRole("checkbox", { name: /^Notify the audience/ })).toBeVisible();
  await expect(page.getByLabel("Control group (%)")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "A/B test" })).toHaveCount(0);
});

test("while the messenger is open: a new item shows, Back finds the card, slow and failed answers, the last item gone; the badge ends with the session", async ({ browser }) => {
  // Their own items, whatever the other tests did; the launcher's closed shadow root opened, to read its badge.
  await sql("UPDATE outbound_messages SET state='paused' WHERE type='news'");
  const make = async (id: string, title: string, state = "live") => {
    const from = (await sql("SELECT definition FROM outbound_versions WHERE message_id='news-shared-reports' AND version=1"))[0].definition;
    const def = JSON.stringify({ ...from, quietHours: false, content: { ...from.content, title } });
    await sql("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,live_version,created_by,updated_by) VALUES('demo',$1,'news',$2,$3,$4,1,'owner','owner')", [id, title, state, def]);
    await sql("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) VALUES('demo',$1,1,$2,'owner')", [id, def]);
  };
  await make("news-dark-mode", "Dark mode");
  await make("news-exports", "Scheduled exports", "paused");
  const site = await (await browser.newContext()).newPage();
  await site.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      return attach.call(this, { ...init, mode: "open" });
    };
  });
  await site.goto(relay.hostOrigin + "/?user=lin-news");
  const launcher = site.locator("button:has(> .badge)");
  await expect(launcher).toHaveAccessibleName("Open support, 1 unread news", { timeout: 15000 });
  await expect(launcher.locator(".badge")).toHaveText("1");

  // Open, and read; the badge clears.
  await site.getByRole("button", { name: "Open support", exact: true }).click();
  const frame = await messengerFrame(site);
  const home = frame.getByRole("region", { name: "News" });
  await home.getByRole("button", { name: /Dark mode/ }).press("Enter");
  await expect(frame.getByRole("heading", { name: "Dark mode" })).toBeFocused();
  await expect(launcher.locator(".badge")).toHaveText("");
  // Back is Home, on its card: that's where it was opened.
  await frame.getByRole("button", { name: "Back" }).click();
  await expect(home.getByRole("button", { name: /Dark mode/ })).toBeFocused();

  // Another item is published; the page asks what's due: it shows, with the messenger still open.
  await sql("UPDATE outbound_messages SET state='live' WHERE id='news-exports'");
  await site.evaluate(() => history.pushState({}, "", location.href + "&page=2"));
  await expect(home.getByRole("button", { name: /^New · .*Scheduled exports$/ })).toBeVisible({ timeout: 15000 });
  await expect(launcher.locator(".badge")).toHaveText("1");

  // Dark mode's answer is slow; Scheduled exports is opened meanwhile, and stays.
  await frame.getByRole("button", { name: "News, 1 unread" }).click();
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let failing = false;
  await site.route("**/v1/messenger/news-read", async (route) => {
    if (failing) return route.abort();
    if (route.request().postDataJSON()?.id === "news-dark-mode") await held;
    await route.continue();
  });
  const items = frame.getByRole("region", { name: "News" });
  await items.getByRole("button", { name: /Dark mode/ }).click();
  await frame.getByRole("button", { name: "Back" }).click();
  await items.getByRole("button", { name: /Scheduled exports/ }).click();
  await expect(frame.getByRole("article", { name: "Scheduled exports" })).toBeVisible();
  const late = site.waitForResponse((r) => r.url().endsWith("/news-read"));
  release();
  await late;
  await expect(frame.getByRole("article", { name: "Scheduled exports" })).toBeVisible();
  await expect(frame.getByRole("heading", { name: "Dark mode" })).toHaveCount(0);

  // A failed load says so, and trying again loads it.
  await frame.getByRole("button", { name: "Back" }).click();
  failing = true;
  await items.getByRole("button", { name: /Dark mode/ }).click();
  const failed = frame.getByRole("alert", { name: "Couldn't load this news item" });
  await expect(failed).toBeVisible();
  failing = false;
  await failed.getByRole("button", { name: "Try again" }).click();
  await expect(frame.getByRole("article", { name: "Dark mode" })).toContainText("reports can now be shared");

  // Both are taken down: opening one says it isn't available, and Back is Home, with no News tab.
  await frame.getByRole("button", { name: "Back" }).click();
  await sql("UPDATE outbound_messages SET state='paused' WHERE id IN ('news-dark-mode','news-exports')");
  await items.getByRole("button", { name: /Dark mode/ }).click();
  await expect(failed).toContainText("That news item isn't available.");
  await expect(frame.getByRole("button", { name: /^News/ })).toHaveCount(0);
  await frame.getByRole("button", { name: "Back" }).click();
  await expect(frame.locator(".home")).toBeVisible();

  // Unread again, then logged out: the next person starts with no badge.
  await make("news-goodbye", "One more thing");
  await site.evaluate(() => history.pushState({}, "", location.href + "&page=3"));
  await expect(launcher.locator(".badge")).toHaveText("1", { timeout: 15000 });
  await site.evaluate(() => (window as unknown as { Relay: (c: string) => Promise<void> }).Relay("logout"));
  await expect(launcher).toHaveAccessibleName("Open support", { timeout: 15000 });
  await expect(launcher.locator(".badge")).toHaveText("");
});

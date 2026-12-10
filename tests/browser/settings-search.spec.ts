import { test, expect, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";

/**
 * Searching Settings (December 2026): the menu's "Search settings" field, or the same field at the
 * top of Settings home while the menu is hidden. The matching itself is tested in
 * tests/settings-search.test.ts; this is what a teammate sees and does.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9310, hostPort: 9311 });
});
test.afterAll(async () => {
  await relay?.close();
});

async function open(page: Page, hash = "#settings", as = "") {
  await page.goto(relay.hostOrigin + "/agent" + as + hash);
  await expect(page.getByRole("navigation", { name: "Settings pages" }).locator("h2 button").first()).toBeVisible({
    timeout: 15000,
  });
}
const menu = (page: Page) => page.getByRole("complementary", { name: "Settings menu" });
const field = (page: Page) => menu(page).getByRole("searchbox", { name: "Search settings" });
const results = (page: Page) => menu(page).locator(".pg-settings-results > li button");

test("the menu's search finds pages by their name and by the words people use, opens one from the keyboard, and gives the groups back", async ({
  page,
}) => {
  await open(page);
  await field(page).fill("password");
  await expect(results(page)).toHaveCount(1);
  await expect(results(page).first()).toContainText("Your sign-in");
  // Settings home shows only the matches too.
  await expect(page.locator(".pg-settings-home-group")).toHaveCount(1);
  await expect(page.locator(".pg-settings-tile")).toHaveText([/Your sign-in/]);

  // Every page of a group, best first, each named with its group; the arrows move, Enter opens.
  await field(page).fill("bill");
  await expect(results(page)).toHaveText([/Plan.*Billing/, /Seats.*Billing/, /Usage.*Billing/, /Invoices.*Billing/]);
  await field(page).press("ArrowDown");
  await expect(results(page).nth(0)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#settings\/seats$/);
  await expect(page.locator("#settings-title")).toHaveText("Seats");
  // A search is done with once a page opens: the groups are back, with the page's open.
  await expect(field(page)).toHaveValue("");
  await expect(menu(page).getByRole("button", { name: "Billing" })).toHaveAttribute("aria-expanded", "true");

  // Enter in the field opens the best match.
  await field(page).fill("dark mode");
  await field(page).press("Enter");
  await expect(page).toHaveURL(/#settings\/appearance$/);

  // Nothing matches: said so, with a way back; Escape clears too.
  await field(page).fill("xyzzy");
  await expect(menu(page).locator("[data-empty='none']")).toContainText("No settings match");
  await menu(page).getByRole("button", { name: "Clear search" }).click();
  await expect(field(page)).toHaveValue("");
  await expect(field(page)).toBeFocused();
  await field(page).fill("webhook");
  await expect(results(page)).toHaveCount(1);
  await field(page).press("Escape");
  await expect(field(page)).toHaveValue("");
  await expect(menu(page).locator("h2 button").first()).toBeVisible();
});

test("with the menu hidden, Settings home has the field; a teammate finds only the pages they may open", async ({ page }) => {
  await open(page);
  await menu(page).getByRole("button", { name: "Hide menu" }).click();
  const homeField = page.locator(".pg-settings-head").getByRole("searchbox", { name: "Search settings" });
  await expect(homeField).toBeVisible();
  await homeField.fill("2fa");
  await expect(page.locator(".pg-settings-tile")).toHaveText([/Access/]);
  await homeField.press("Enter");
  await expect(page).toHaveURL(/#settings\/access$/);
  // Shown again, the menu has its field back and the home page has none.
  await page.getByRole("button", { name: "Show menu" }).click();
  await open(page);
  await expect(page.locator(".pg-settings-head").getByRole("searchbox")).toHaveCount(0);

  // An agent may not manage webhooks or billing: searching never offers those pages.
  await open(page, "#settings", "?as=grace");
  await field(page).fill("webhook");
  await expect(menu(page).locator("[data-empty='none']")).toContainText("No settings match");
  await field(page).fill("invoices");
  await expect(results(page)).toHaveCount(0);
  await field(page).fill("profile");
  await expect(results(page).first()).toContainText("Your profile");
});

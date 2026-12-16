import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * The help articles about Relay (docs/HELP_ARTICLES.md), as a prospective client sees them in a
 * demo (with L4c2a's workspace collection and L4c2b's channels, people and developers ones): the help center's collections, an illustrated article and its links, the same articles
 * in Knowledge, and everything still there (pictures included) after the relay restarts.
 */
test.use({ viewport: { width: 1280, height: 900 } });

/** True once every image on the page has loaded with real pixels. */
async function imagesLoaded(page: Page) {
  return page.evaluate(() => {
    const images = [...document.querySelectorAll("main img")] as HTMLImageElement[];
    return images.length > 0 && images.every((i) => i.complete && i.naturalWidth > 0);
  });
}

test("a visitor browses the help center's collections, reads an illustrated article and follows its links; teammates find the same articles in Knowledge", async ({
  page,
  browser,
}) => {
  const relay = await startLocalRelay({ apiPort: 8988, hostPort: 8989, helpArticles: true });
  try {
    const reader = await (await browser.newContext()).newPage();
    await reader.goto(relay.apiOrigin + "/help/demo/relay-help/en");
    for (const name of [
      "Getting started",
      "The inbox",
      "Tickets and service levels",
      "Automation and AI",
      "Knowledge and channels",
      "Your workspace and security",
      "Channels",
      "People, outbound and reports",
      "Developers",
    ])
      await expect(reader.getByRole("link", { name: new RegExp(name) })).toBeVisible();

    await reader.getByRole("link", { name: /The inbox/ }).click();
    await reader.getByRole("link", { name: /Saving replies as macros/ }).click();
    await expect(reader.getByRole("heading", { level: 1 })).toHaveText("Saving replies as macros");
    await expect(reader.getByRole("heading", { name: "Create a macro" })).toBeVisible();
    await expect(reader.getByRole("img", { name: /Creating a macro called Delivery delayed/ })).toBeVisible();
    await expect.poll(() => imagesLoaded(reader)).toBe(true);

    // A link to another article, by its record, opens that article.
    await reader
      .locator("a.rich-article-link", { hasText: "Replying, internal notes and @mentions" })
      .click();
    await expect(reader.getByRole("heading", { level: 1 })).toHaveText(
      "Replying, internal notes and @mentions",
    );
    await expect.poll(() => imagesLoaded(reader)).toBe(true);

    // Search finds them.
    await reader.getByRole("searchbox").first().fill("office hours");
    await reader.getByRole("searchbox").first().press("Enter");
    await expect(reader.getByRole("link", { name: /Office hours and SLAs/ })).toBeVisible();

    // L4c2a: the workspace articles, in their own collection, illustrated and linked to Zoe's.
    await reader.goto(relay.apiOrigin + "/help/demo/relay-help/en");
    await reader.getByRole("link", { name: /Your workspace and security/ }).click();
    for (const title of ["Signing in, two-factor and your devices", "Moving from Intercom", "Your plan, seats, usage and invoices"])
      await expect(reader.getByRole("link", { name: new RegExp(title.replace(/[(),]/g, ".")) })).toBeVisible();
    await reader.getByRole("link", { name: /Moving from Intercom/ }).click();
    await expect(reader.getByRole("heading", { level: 1 })).toHaveText("Moving from Intercom");
    await expect(reader.getByRole("img", { name: /dry run's counts/ })).toBeVisible();
    await expect.poll(() => imagesLoaded(reader)).toBe(true);
    await reader.getByRole("searchbox").first().fill("recovery codes");
    await reader.getByRole("searchbox").first().press("Enter");
    await reader.getByRole("link", { name: /Signing in, two-factor and your devices/ }).click();
    await reader.locator("a.rich-article-link", { hasText: "Security: two-factor, single sign-on, sessions and the audit log" }).click();
    await expect(reader.getByRole("heading", { level: 1 })).toHaveText("Security: two-factor, single sign-on, sessions and the audit log");
    await expect.poll(() => imagesLoaded(reader)).toBe(true);

    // L4c2b: channels, people and developers, each in its collection, illustrated and linked.
    await reader.goto(relay.apiOrigin + "/help/demo/relay-help/en");
    await reader.getByRole("link", { name: /^Channels/ }).click();
    for (const title of ["Email: your inbound address, sending domain and suppressions", "WhatsApp, SMS, Instagram, Facebook, Slack and Discord", "Phone calls"])
      await expect(reader.getByRole("link", { name: new RegExp(title.replace(/[(),]/g, ".")) })).toBeVisible();
    await reader.getByRole("link", { name: /Phone calls/ }).click();
    await expect(reader.getByRole("heading", { level: 1 })).toHaveText("Phone calls");
    await expect(reader.getByRole("img", { name: /recording by the caller's country/ })).toBeVisible();
    await expect.poll(() => imagesLoaded(reader)).toBe(true);
    await reader.locator("a.rich-article-link", { hasText: "WhatsApp, SMS, Instagram, Facebook, Slack and Discord" }).click();
    await expect(reader.getByRole("heading", { level: 1 })).toHaveText("WhatsApp, SMS, Instagram, Facebook, Slack and Discord");
    await expect.poll(() => imagesLoaded(reader)).toBe(true);
    await reader.goto(relay.apiOrigin + "/help/demo/relay-help/en");
    await reader.getByRole("link", { name: /People, outbound and reports/ }).click();
    await reader.getByRole("link", { name: /Outbound messages, events and subscriptions/ }).click();
    await expect(reader.getByRole("img", { name: /A chat's audience/ })).toBeVisible();
    await reader.locator("a.rich-article-link", { hasText: "Reports and the live dashboard" }).click();
    await expect(reader.getByRole("heading", { level: 1 })).toHaveText("Reports and the live dashboard");
    await expect.poll(() => imagesLoaded(reader)).toBe(true);
    await reader.getByRole("searchbox").first().fill("webhook");
    await reader.getByRole("searchbox").first().press("Enter");
    await reader.getByRole("link", { name: /The API, webhooks and apps/ }).first().click();
    await expect(reader.getByRole("img", { name: /A new webhook/ })).toBeVisible();
    await expect.poll(() => imagesLoaded(reader)).toBe(true);

    // Teammates see the same articles in Knowledge, published.
    await page.goto(relay.hostOrigin + "/agent");
    await page.getByTestId("rail").getByRole("button", { name: "Knowledge", exact: true }).click();
    await page.getByRole("textbox", { name: "Search knowledge" }).fill("tour");
    const records = page.getByRole("region", { name: "Knowledge records" });
    await expect(records.getByText("A tour of Relay")).toBeVisible();
    await records.getByText("A tour of Relay").click();
    await expect(page.getByLabel("Article body")).toContainText("The five parts of the screen");
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.querySelectorAll(".pg-article-body img")].every(
            (i) => (i as HTMLImageElement).complete && (i as HTMLImageElement).naturalWidth > 0,
          ),
        ),
      )
      .toBe(true);
  } finally {
    await relay.close();
  }
});

test("after a restart, a teammate's edit to a seeded article is kept, nothing is added twice, and the pictures still load", async ({
  browser,
}) => {
  const directory = await mkdtemp(join(tmpdir(), "relay-help-articles-"));
  const start = () =>
    startLocalRelay({ apiPort: 8992, hostPort: 8993, directory, helpArticles: true });
  const TOUR = "00000000-0000-4000-8000-0000000b0001";
  const count = (relay: Awaited<ReturnType<typeof start>>) =>
    tenant(relay.db.connect, "demo", async (q) =>
      (
        await q.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM knowledge_files WHERE workspace_id=$1 AND purpose='article_image'",
          ["demo"],
        )
      ).rows[0].n,
    );
  try {
    let relay = await start();
    const files = await count(relay);
    expect(files).toBeGreaterThan(20);
    // A teammate retitles the tour (as publishing a new title would leave it).
    await tenant(relay.db.connect, "demo", (q) =>
      q.query(
        "UPDATE knowledge_locales SET published_title='Welcome to Relay', draft_title='Welcome to Relay' WHERE workspace_id=$1 AND record_id=$2",
        ["demo", TOUR],
      ),
    );
    await relay.close();

    // Uploads are kept in memory, so the restart starts with none: the seed puts the pictures back.
    relay = await start();
    try {
      expect(await count(relay)).toBe(files);
      const reader = await (await browser.newContext()).newPage();
      await reader.goto(relay.apiOrigin + "/help/demo/relay-help/en/articles/a-tour-of-relay");
      await expect(reader.getByRole("heading", { level: 1 })).toHaveText("Welcome to Relay");
      await expect.poll(() => imagesLoaded(reader)).toBe(true);
    } finally {
      await relay.close();
    }
  } finally {
    // The database may still be finishing its last writes as it closes.
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

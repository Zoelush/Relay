import { test, expect, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * Posts and lists (phase 13, O4b; docs/OUTBOUND_STEP5.md), end to end with the demo's seed: the
 * "Beta: shared reports" post draft and its list (Ada and Grace). Happy path: a manager replaces
 * the list (one row matched nobody, offered to download) and sets it live; Grace's visit opens the
 * messenger on the post, personalised; her reply is a conversation that starts with the post, for
 * the team; once closed, the post is a card at the top of Home until she dismisses it. Failure
 * path: a CSV without an email or user_id column is refused in words, a post without a title can't
 * go live, and Ada, who isn't on the list, gets nothing.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9342, hostPort: 9343, inboxViews: true, aiAgent: false, examplePeople: true, exampleOutbound: true });
});
test.afterAll(async () => {
  await relay?.close();
});
const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (db) => (await db.query<T>(text, values)).rows);
const messengerFrame = async (page: Page) => {
  await expect.poll(() => page.frames().some((f) => f.url().includes("/messenger/frame.html")), { timeout: 15000 }).toBe(true);
  return page.frames().find((f) => f.url().includes("/messenger/frame.html"))!;
};
const csv = (name: string, text: string) => ({ name, mimeType: "text/csv", buffer: Buffer.from(text) });

test("a list is replaced and the post set live; Grace's visit opens it, she replies, the team sees the post first; it stays on Home until dismissed", async ({ browser, page }) => {
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByLabel("Content type").selectOption("post");
  const list = page.getByRole("table", { name: "Messages" });
  await list.getByRole("button", { name: "Beta: shared reports" }).click();
  await expect(page).toHaveURL(/#outbound\/m\/beta-post$/);
  await expect(page.getByLabel("Post title")).toHaveValue("Shared reports are here");
  await expect(page.getByRole("textbox", { name: "Post body" })).toContainText("thanks for testing the beta");
  await expect(page.getByLabel("Uploaded list")).toHaveText("beta-testers.csv: 2 people, from 3 rows.");

  // Replaced by a new upload: Grace matched, the stranger not (and offered back to download).
  await page.getByLabel("List file").setInputFiles(csv("grace.csv", "Email,Note\ngrace@example.com,beta\nstranger@example.com,\n"));
  await expect(page.getByLabel("Uploaded list")).toHaveText("grace.csv: 1 person, from 2 rows.");
  await expect(page.getByRole("status").filter({ hasText: "matched nobody" })).toHaveText("1 row matched nobody. Download them");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download them" }).click();
  expect((await download).suggestedFilename()).toBe("not-matched.csv");
  await expect(page.getByRole("list", { name: "What stops it going live" })).toHaveCount(0);
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByLabel("Message state")).toHaveText("Live");

  // Grace visits: the messenger opens on the post, from its sender, with her name in it.
  const site = await (await browser.newContext()).newPage();
  await site.goto(relay.hostOrigin + "/?user=grace-demo");
  const frame = await messengerFrame(site);
  const post = frame.getByRole("article", { name: "Shared reports are here" });
  await expect(post).toBeVisible({ timeout: 15000 });
  await expect(post).toContainText("Hi Grace, thanks for testing the beta.");
  await expect(post.getByRole("link", { name: "See how it works" })).toHaveAttribute("href", "https://acme.example/shared-reports");
  await expect.poll(async () => (await sql("SELECT seen_at IS NOT NULL AS seen,status FROM outbound_entries WHERE message_id='beta-post'"))[0], { timeout: 15000 }).toEqual({ seen: true, status: "sent" });

  // Her reply: the conversation opens, starting with the post.
  await post.getByRole("textbox", { name: "Write a reply" }).fill("Can I share them with clients?");
  await post.getByRole("button", { name: "Send reply" }).click();
  await expect(frame.getByText("Can I share them with clients?")).toBeVisible({ timeout: 15000 });
  await expect(frame.getByText("Hi Grace, thanks for testing the beta.")).toBeVisible();
  await expect.poll(async () => (await sql("SELECT replied_at IS NOT NULL AS replied,conversation_id IS NOT NULL AS conversation FROM outbound_entries WHERE message_id='beta-post'"))[0]).toEqual({ replied: true, conversation: true });

  // The team: her reply is in the inbox, after the post from its sender.
  await page.goto(relay.hostOrigin + "/agent");
  await page.locator(".pg-card", { hasText: "share them with clients" }).click();
  const timeline = page.getByRole("region", { name: "Conversation timeline" });
  await expect(timeline.locator(".pg-message", { hasText: "thanks for testing the beta" })).toBeVisible();
  await expect(timeline.locator(".pg-message", { hasText: "Can I share them with clients?" })).toBeVisible();

  // Next visit: not opened again (counted once), but a card at the top of Home until dismissed.
  await site.reload();
  await site.getByRole("button", { name: "Open support" }).click();
  const again = await messengerFrame(site);
  const cards = again.getByRole("region", { name: "News" });
  await expect(cards.getByRole("button", { name: /^From .*Shared reports are here$/ })).toBeVisible({ timeout: 15000 });
  expect((await sql("SELECT count(*)::int AS n FROM outbound_entries WHERE message_id='beta-post'"))[0].n).toBe(1);
  await cards.getByRole("button", { name: "Dismiss: Shared reports are here" }).click();
  await expect(again.getByRole("region", { name: "News" })).toHaveCount(0);
  await expect.poll(async () => (await sql("SELECT dismissed_at IS NOT NULL AS dismissed FROM outbound_entries WHERE message_id='beta-post'"))[0].dismissed).toBe(true);

  // The numbers.
  await page.goto(relay.hostOrigin + "/agent#outbound/m/beta-post");
  const numbers = page.getByRole("table", { name: "Message numbers" });
  await expect(numbers.getByRole("row", { name: /^Replied/ })).toContainText("1 (100%)", { timeout: 15000 });
  await expect(numbers.getByRole("row", { name: /^Dismissed/ })).toContainText("1 (100%)");
});

test("a CSV without an email or user_id column is refused; a post without a title can't go live; someone not on the list gets nothing", async ({ browser, page }) => {
  await page.goto(relay.hostOrigin + "/agent#outbound/m/beta-post");
  await expect(page.getByLabel("Post title")).toHaveValue("Shared reports are here");
  const before = await page.getByLabel("Uploaded list").textContent();
  await page.getByLabel("List file").setInputFiles(csv("names.csv", "Name,Plan\nAda,pro\n"));
  await expect(page.getByRole("alert")).toHaveText("The first row names its columns: include one called email or user_id.");
  await expect(page.getByLabel("Uploaded list")).toHaveText(before ?? "", { timeout: 10000 });

  await page.getByLabel("Post title").fill("");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("list", { name: "What stops it going live" })).toContainText("Write the post's title (120 characters at most).");
  await page.getByRole("button", { name: /^(Set live|Publish changes)$/ }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Write the post's title" })).toHaveCount(1);

  // Ada isn't on the live version's list: her visit brings no post (her welcome chat is another matter).
  const site = await (await browser.newContext()).newPage();
  await site.goto(relay.hostOrigin + "/?user=ada-demo");
  await expect(site.locator("[data-launcher]")).toHaveCount(1, { timeout: 15000 });
  await site.waitForTimeout(1500);
  const ada = (await sql<{ id: string }>("SELECT id FROM contacts WHERE external_id='ada-demo'"))[0].id;
  expect((await sql("SELECT count(*)::int AS n FROM outbound_entries WHERE message_id='beta-post' AND contact_id=$1", [ada]))[0].n).toBe(0);
});

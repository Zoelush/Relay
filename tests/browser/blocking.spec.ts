import { test, expect, type Frame, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * Blocked contacts (docs/PEOPLE_STEP7.md, phase 01 P4a), end to end. Happy path: a teammate blocks
 * a customer from the details panel (after confirming), which closes their conversation and marks
 * them blocked; unblocking lets them write again. Failure path: while blocked, the customer's
 * message in the messenger is refused in words, and nothing reaches the inbox.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9240, hostPort: 9241, inboxViews: true, aiAgent: false });
});
test.afterAll(async () => {
  await relay?.close();
});

/** The host page as a signed-in customer, the messenger open on a new conversation. */
async function messenger(page: Page, user: string, text: string): Promise<Frame> {
  await page.goto(relay.hostOrigin + "/?user=" + user);
  await expect(page.locator("relay-launcher")).toHaveAttribute("data-ready", "true");
  await page.getByRole("button", { name: "Open support", exact: true }).click();
  await expect.poll(() => !!page.frames().find((f) => f.url().includes("/messenger/frame.html"))).toBe(true);
  const widget = page.frames().find((f) => f.url().includes("/messenger/frame.html"))!;
  await widget.getByRole("button", { name: "Start a conversation" }).click();
  await widget.getByRole("textbox", { name: "Write your message" }).fill(text);
  await widget.getByRole("button", { name: "Send message" }).click();
  await expect(widget.locator(".message").filter({ hasText: text })).toHaveCount(1);
  return widget;
}

test("a teammate blocks a customer, who is then refused in the messenger in words; unblocking lets them write again", async ({ browser, page }) => {
  const customer = await (await browser.newContext()).newPage();
  const widget = await messenger(customer, "spammy", "Buy cheap watches now");

  // The teammate blocks them from the conversation's details, after confirming.
  await page.goto(relay.hostOrigin + "/agent");
  await page.getByRole("button", { name: /Buy cheap watches now/ }).first().click();
  const details = page.getByRole("complementary", { name: "Conversation details" });
  await details.getByRole("button", { name: /^Block / }).click({ timeout: 20000 });
  const confirm = details.getByRole("group", { name: /^Block .*\?$/ });
  await expect(confirm).toContainText("their open conversations are closed");
  await confirm.getByRole("button", { name: "Block", exact: true }).click();
  await expect(details.getByRole("status")).toContainText("closed 1 conversation");
  await expect(details.getByRole("note")).toContainText("Blocked");

  // The customer's next message is refused in words, and nothing reaches the inbox.
  await widget.getByRole("textbox", { name: "Write your message" }).fill("Hello?? Anyone??");
  await widget.getByRole("button", { name: "Send message" }).click();
  await expect(widget.getByRole("alert")).toContainText("You can't send messages here.");
  const kept = await tenant(relay.db.connect, "demo", (db) => db.query("SELECT 1 FROM conversation_parts WHERE body=$1", ["Hello?? Anyone??"]));
  expect(kept.rows).toHaveLength(0);
  await expect(page.getByRole("log", { name: "Messages" })).not.toContainText("Hello?? Anyone??");

  // Unblocked: they can write again.
  await details.getByRole("button", { name: /^Unblock / }).click();
  await expect(details.getByRole("status")).toContainText("Unblocked");
  await messenger(customer, "spammy", "Sorry, a real question");
});

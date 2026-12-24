import { test, expect, type Page } from "./test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";
import { outboundSweep } from "../../server/outbound";

/**
 * Surveys by email (phase 13, O6c; docs/OUTBOUND_STEP10.md), end to end with the demo's seed: a
 * draft asked after a conversation by email closes, and the demo brand's proven domain. Happy path:
 * a manager makes a survey, chooses email, writes it, sends a test and sets it live; Ada opens it
 * from her email with scripts off, on a phone, answers page by page with the keyboard and the
 * mouse, and the editor shows it. An emailed conversation is closed; an hour later its customer is
 * asked, and the rating is the conversation's. Failure path: Next with nothing chosen says so and
 * keeps nothing, a survey that can't go live says why, and a link that isn't one says so.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9362, hostPort: 9363, inboxViews: true, aiAgent: false, examplePeople: true, exampleOutbound: true, exampleSurveys: true, exampleEmail: true });
  await tenant(relay.db.connect, "demo", (db) =>
    db.query("INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) VALUES('demo','owner','owner@demo.relay.localhost','x') ON CONFLICT DO NOTHING"),
  );
});
test.afterAll(async () => {
  await relay?.close();
});
const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (db) => (await db.query<T>(text, values)).rows);
const verified = () => expect.poll(async () => (await sql("SELECT status FROM email_domains WHERE domain='acme.example'"))[0]?.status, { timeout: 20000 }).toBe("verified");
const mailTo = async (address: string, subject: string) => {
  for (const m of relay.email.outbox) {
    const read = await relay.email.read(m);
    if (read.to === address && read.subject === subject) return read;
  }
  return null;
};
const arrives = async (address: string, subject: string) => {
  await expect.poll(() => mailTo(address, subject), { timeout: 20000 }).not.toBeNull();
  return (await mailTo(address, subject))!;
};
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test("a survey is written for email, tested and set live; answered from the email without scripts; its numbers", async ({ page, browser }) => {
  await verified();
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByRole("button", { name: "New message" }).click();
  const form = page.getByRole("form", { name: "New message" });
  await form.getByLabel("Title").fill("Pro survey");
  await form.getByLabel("Type").selectOption("survey");
  await form.getByRole("button", { name: "Create" }).click();
  await expect(page.getByLabel("Message title")).toHaveValue("Pro survey");
  // In the messenger until email is chosen; then it has an email's fields, an email subscription and no page rules.
  await expect(page.getByLabel("Ask in")).toHaveValue("messenger");
  await expect(page.getByLabel("Subject")).toHaveCount(0);
  await expect(page.getByText("On the page", { exact: true })).toBeVisible();
  await page.getByLabel("Ask in").selectOption("email");
  await expect(page.getByText("On the page", { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("Subscription type").locator("option:checked")).toHaveText("Product updates");
  await page.getByLabel("Survey title").fill("How is Pro?");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("list", { name: "What stops it going live" })).toContainText("Write the subject");
  await page.getByLabel("Subject").fill("How is Pro going?");
  await page.getByRole("textbox", { name: "Introduction (optional)" }).fill("You've had Pro for a month.");
  await page.getByRole("button", { name: "NPS, 0 to 10" }).click();
  await page.getByRole("textbox", { name: "Question 1: text" }).fill("How likely are you to recommend Pro?");
  await page.getByRole("button", { name: "Free text" }).click();
  await page.getByRole("textbox", { name: "Question 2: text" }).fill("Why that number?");
  await page.getByLabel("Segment").first().selectOption({ label: "Pro users" });
  await page.getByLabel("Wait during quiet hours").uncheck();
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("status")).toHaveText("Saved.");
  await expect(page.getByRole("list", { name: "What stops it going live" })).toHaveCount(0);
  await page.getByRole("button", { name: "Send a test" }).click();
  await expect(page.getByRole("status")).toHaveText("Test sent to owner@demo.relay.localhost.");
  await arrives("owner@demo.relay.localhost", "[Test] How is Pro going?");
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByLabel("Message state")).toHaveText("Live");

  // Ada's email, as her mail app shows it, on a phone and without scripts.
  const mail = await arrives("ada@example.com", "How is Pro going?");
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 360, height: 740 } });
  const phone = await context.newPage();
  await phone.setContent(mail.html);
  await expect(phone.getByText("How likely are you to recommend Pro?")).toBeVisible();
  await expect(phone.getByRole("link", { name: /^\d+$/ })).toHaveCount(11);
  const ten = (await phone.getByRole("link", { name: "10", exact: true }).boundingBox())!;
  expect(ten.x + ten.width, "all eleven fit a phone").toBeLessThanOrEqual(360);
  await phone.getByRole("link", { name: "8", exact: true }).click();
  // The page, with 8 chosen; nothing's kept yet.
  await expect(phone.getByRole("heading", { name: "How likely are you to recommend Pro?" })).toBeVisible();
  await expect(phone.getByRole("radio", { name: "8 out of 10" })).toBeChecked();
  expect(await sql("SELECT 1 FROM survey_answers")).toHaveLength(0);
  // She changes it to 9 with the keyboard, then goes on, writes why, and finishes.
  await phone.getByRole("radio", { name: "8 out of 10" }).focus();
  await phone.keyboard.press("ArrowRight");
  await expect(phone.getByRole("radio", { name: "9 out of 10" })).toBeChecked();
  await phone.getByRole("button", { name: "Next" }).click();
  await expect(phone.getByRole("heading", { name: "Why that number?" })).toBeVisible();
  await phone.getByRole("textbox", { name: "Why that number?" }).fill("It saves me an hour a day.");
  await phone.getByRole("button", { name: "Next" }).click();
  await expect(phone.getByRole("heading", { name: "Thanks for telling us." })).toBeVisible();
  await phone.reload();
  await expect(phone.getByRole("heading", { name: "Thanks for telling us." })).toBeVisible();
  await context.close();

  await page.reload();
  const numbers = page.getByRole("table", { name: "Message numbers" });
  await expect(numbers.getByRole("row", { name: /^Sent/ })).toContainText("1", { timeout: 15000 });
  await expect(numbers.getByRole("row", { name: /^Completed/ })).toContainText("1 (100%)");
  await expect(page.getByRole("region", { name: "Results" }).getByLabel("NPS score")).toHaveText("+100");
  await expect(page.getByRole("region", { name: "Results" })).toContainText("It saves me an hour a day.");
});

test("a conversation by email closes: its customer is asked an hour later, and rates it; nothing chosen says so; a wrong link says so", async ({ page }) => {
  await verified();
  await page.goto(relay.hostOrigin + "/agent#outbound/m/survey-csat-email");
  await expect(page.getByLabel("Ask in")).toHaveValue("email");
  await expect(page.getByText("Sent an hour after a conversation by email with this brand closes", { exact: false })).toBeVisible();
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByLabel("Message state")).toHaveText("Live");
  const got = await fetch(relay.apiOrigin + "/dev/email", {
    method: "POST",
    headers: { "X-Envelope-To": "demo+support@" + (await sql("SELECT envelope_to FROM email_inbound LIMIT 1"))[0].envelope_to.split("@")[1], "X-Envelope-From": "noor@example.com" },
    body: ["From: Noor Haddad <noor@example.com>", "To: help@acme.example", "Subject: Invoice", "Message-ID: <o6c-1@example.com>", `Date: ${new Date().toUTCString()}`, "Content-Type: text/plain; charset=utf-8", "", "Where is my invoice for November?"].join("\r\n"),
  });
  expect(got.status).toBe(202);
  await page.goto(relay.hostOrigin + "/agent");
  await page.locator(".pg-card", { hasText: "invoice for November" }).click();
  await page.getByRole("button", { name: "Close", exact: true }).first().click();
  const entry = async () => (await sql("SELECT e.status,e.occurrence FROM outbound_entries e WHERE e.message_id='survey-csat-email'"))[0];
  await expect.poll(async () => (await entry())?.status).toBe("pending");
  await outboundSweep(relay.db.connect, "demo", new Date(Date.now() + 61 * 60_000));
  const mail = await arrives("noor@example.com", "How did we do?");
  const link = /https?:\/\/\S+\/v1\/email\/s\/demo\/[a-z0-9]{24}/.exec(mail.text)![0];

  // Opened without a choice, and Next: with scripts the browser asks for one; without, the server does.
  await page.goto(link);
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page).toHaveURL(link);
  const bare = await page.request.post(link, { form: { q: "rate" } });
  expect(bare.status()).toBe(400);
  expect(await bare.text()).toContain("Please answer this question.");
  expect(await sql("SELECT 1 FROM survey_responses WHERE message_id='survey-csat-email'")).toHaveLength(0);
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await fits(page)).toBe(true);
  await page.goto(link + "/5");
  await expect(page.getByRole("radio", { name: "5 out of 5, Excellent" })).toBeChecked();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("heading", { name: "Thanks. That helps us get better." })).toBeVisible();
  expect((await sql("SELECT rating FROM conversations WHERE id=$1", [(await entry()).occurrence.slice(6)]))[0].rating).toBe(5);

  await page.goto(link.slice(0, -24) + "x".repeat(24));
  await expect(page.getByRole("heading", { name: "This link isn't valid." })).toBeVisible();
});

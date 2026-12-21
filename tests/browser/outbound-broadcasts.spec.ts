import { test, expect, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { LOCAL_TWILIO } from "../../scripts/local-sms";
import { tenant } from "../../server/db";

/**
 * Texts and WhatsApp broadcasts (phase 13, O4c; docs/OUTBOUND_STEP6.md), end to end with the
 * demo's seed: the "Pro offer by text" and "Order update on WhatsApp" drafts, the UK Twilio number
 * and the WhatsApp number with its approved template (Ada has a mobile, agreed to offers by text
 * and opted in to WhatsApp). Happy path: each is set live, sent through the stand-in, Ada replies,
 * and the team sees the broadcast first in the conversation. Failure path: a text over 10 segments
 * can't go live; after Ada texts STOP, a new text gets nothing to her, with the reason.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9344, hostPort: 9345, inboxViews: true, aiAgent: false, examplePeople: true, exampleOutbound: true, exampleSms: true, exampleWhatsApp: true });
});
test.afterAll(async () => {
  await relay?.close();
});
const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (db) => (await db.query<T>(text, values)).rows);
const ADA = "+447700900456";
const UK = LOCAL_TWILIO.numbers[0];

/** A text from a number, as Twilio calls the hook (signed), handled before going on. */
async function texted(from: string, body: string) {
  const url = `${relay.apiOrigin}/v1/hooks/sms/demo/message`;
  const call = await relay.sms.signed(url, relay.sms.text({ from, to: UK, body }));
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": call.signature }, body: call.body });
  expect([200, 204]).toContain(r.status);
  await expect.poll(async () => (await sql("SELECT count(*)::int AS n FROM sms_inbound WHERE status='received'"))[0].n, { timeout: 15000 }).toBe(0);
}
/** A WhatsApp message from a number, signed as Meta signs it, handled before going on. */
async function said(from: string, body: string) {
  const call = await relay.whatsapp.signed(relay.whatsapp.message({ from, name: "Ada", message: { type: "text", text: { body } } }));
  const r = await fetch(relay.apiOrigin + "/v1/hooks/whatsapp/demo", { method: "POST", headers: { "x-hub-signature-256": call.signature }, body: call.body });
  expect(r.status).toBe(200);
  await expect.poll(async () => (await sql("SELECT count(*)::int AS n FROM whatsapp_inbound WHERE status='received'"))[0].n, { timeout: 15000 }).toBe(0);
}
async function openMessage(page: Page, type: string, title: string) {
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByLabel("Content type").selectOption(type);
  await page.getByRole("table", { name: "Messages" }).getByRole("button", { name: title }).click();
}
const timeline = (page: Page) => page.getByRole("region", { name: "Conversation timeline" });

test("a text is set live with its estimate, sent from the UK number, and Ada's reply is a conversation that starts with it", async ({ page }) => {
  const before = relay.sms.sent.length;
  await openMessage(page, "sms", "Pro offer by text");
  await expect(page).toHaveURL(/#outbound\/m\/pro-offer-text$/);
  await expect(page.getByRole("textbox", { name: "Text" })).toContainText("Pro add-ons are 20% off this week");
  await expect(page.getByLabel("Text length")).toHaveText("84 characters · 1 segment (10 at most)");
  await expect(page.getByRole("region", { name: "Audience" })).toContainText(/1 person matches now\. Estimated cost: 1 with a number × 1 segment, about .*0\.05 at Relay's rough prices/);
  await expect(page.getByRole("list", { name: "What stops it going live" })).toHaveCount(0);
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByLabel("Message state")).toHaveText("Live");

  await expect.poll(() => relay.sms.sent.length, { timeout: 20000 }).toBe(before + 1);
  expect(relay.sms.sent.at(-1)).toMatchObject({ from: UK, to: ADA, body: "Hi Ada, Pro add-ons are 20% off this week with code PRO20.\n\nReply STOP to opt out." });

  // Ada answers: a conversation, starting with the text, for the team.
  await texted(ADA, "Does PRO20 work on yearly plans?");
  await expect.poll(async () => (await sql("SELECT replied_at IS NOT NULL AS replied FROM outbound_entries WHERE message_id='pro-offer-text'"))[0]?.replied, { timeout: 15000 }).toBe(true);
  await page.goto(relay.hostOrigin + "/agent");
  await page.locator(".pg-card", { hasText: "work on yearly plans" }).click();
  await expect(timeline(page).locator(".pg-message", { hasText: "Pro add-ons are 20% off" })).toBeVisible();
  await expect(timeline(page).locator(".pg-message", { hasText: "Does PRO20 work on yearly plans?" })).toContainText("via SMS");

  // Its numbers.
  await openMessage(page, "sms", "Pro offer by text");
  const numbers = page.getByRole("table", { name: "Message numbers" });
  await expect(numbers.getByRole("row", { name: /^Sent/ })).toHaveText(/Sent\s*1/);
  await expect(numbers.getByRole("row", { name: /^Replied/ })).toHaveText(/Replied\s*1 \(100%\)/);
});

test("a WhatsApp broadcast sends the approved template with Ada's values; her reply is a conversation that starts with it", async ({ page }) => {
  const before = relay.whatsapp.sent.length;
  await openMessage(page, "whatsapp", "Order update on WhatsApp");
  await expect(page.getByRole("combobox", { name: "Template", exact: true })).toHaveValue("demo-template");
  await expect(page.getByLabel("Template preview")).toHaveText("Hi [First name], your order #4411 has shipped. Reply here if you need anything.");
  await expect(page.getByRole("group", { name: "Value 2" }).getByRole("textbox", { name: "Text" })).toHaveValue("#4411");
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByLabel("Message state")).toHaveText("Live");

  await expect.poll(() => relay.whatsapp.sent.length, { timeout: 20000 }).toBe(before + 1);
  expect(relay.whatsapp.sent.at(-1)!.message).toMatchObject({
    to: "447700900456",
    type: "template",
    template: { name: "order_update", language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: "Ada" }, { type: "text", text: "#4411" }] }] },
  });

  await said("447700900456", "Which courier is it?");
  await expect.poll(async () => (await sql("SELECT replied_at IS NOT NULL AS replied FROM outbound_entries WHERE message_id='order-whatsapp'"))[0]?.replied, { timeout: 15000 }).toBe(true);
  await page.goto(relay.hostOrigin + "/agent");
  await page.locator(".pg-card", { hasText: "Which courier is it?" }).click();
  await expect(timeline(page).locator(".pg-message", { hasText: "Hi Ada, your order #4411 has shipped." })).toBeVisible();
  await expect(timeline(page).locator(".pg-message", { hasText: "Which courier is it?" })).toContainText("via WhatsApp");
});

test("a text over 10 segments can't go live; after Ada texts STOP, a new text gets nothing to her, with the reason", async ({ page }) => {
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByRole("button", { name: "New message" }).click();
  const form = page.getByRole("form", { name: "New message" });
  await form.getByLabel("Title").fill("Flash sale");
  await form.getByLabel("Type").selectOption("sms");
  await form.getByRole("button", { name: "Create" }).click();
  await expect(page.getByLabel("Message title")).toHaveValue("Flash sale");
  await page.getByLabel("Subscription type").selectOption({ label: "Offers by SMS" });
  // Not held by quiet hours, whatever the time of the run.
  await page.getByLabel("Wait during quiet hours").uncheck();
  const box = page.getByRole("textbox", { name: "Text" });
  await box.fill("Sale! ".repeat(300));
  await expect(page.getByLabel("Text length")).toContainText("12 segments (10 at most)");
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Too long" })).toHaveText("Too long for a text: 12 segments (10 at most).");
  await expect(page.getByLabel("Message state")).toHaveText("Draft");

  // Ada opts out by text; the shorter text goes live, and she isn't texted.
  await texted(ADA, "STOP");
  const before = relay.sms.sent.length;
  await box.fill("Flash sale today only.");
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByLabel("Message state")).toHaveText("Live");
  const reached = page.getByRole("table", { name: "Who it reached" });
  await expect(async () => {
    await page.reload();
    await expect(reached.getByRole("row", { name: /Ada Lovelace/ })).toContainText("The address is suppressed (opt out).", { timeout: 2000 });
  }).toPass({ timeout: 20000 });
  expect(relay.sms.sent.length).toBe(before);
});

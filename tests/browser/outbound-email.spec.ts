import { test, expect } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";
import { changeOutboundMessage } from "../../server/outbound";

/**
 * Email campaigns (phase 13, O4a; docs/OUTBOUND_STEP4.md), end to end with the demo's seed: the
 * "Pro news" draft (to the Pro users segment, from the owner, with placeholders) and the demo
 * brand's proven domain. Happy path: a manager sends themselves a test, sets it live; Ada gets it
 * through the stand-in provider, clicks its link and replies, and her reply is a conversation that
 * starts with the email; the numbers say so. Failure path: without a postal address it can't go
 * live, and once Ada unsubscribes in one click, the next campaign isn't sent to her.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9340, hostPort: 9341, inboxViews: true, aiAgent: false, examplePeople: true, exampleOutbound: true, exampleEmail: true });
  // A test goes to the teammate's own sign-in address.
  await tenant(relay.db.connect, "demo", (db) =>
    db.query("INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) VALUES('demo','owner','owner@demo.relay.localhost','x') ON CONFLICT DO NOTHING"),
  );
});
test.afterAll(async () => {
  await relay?.close();
});
const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (db) => (await db.query<T>(text, values)).rows);
const verified = () =>
  expect.poll(async () => (await sql("SELECT status FROM email_domains WHERE domain='acme.example'"))[0]?.status, { timeout: 20000 }).toBe("verified");
const mailTo = async (address: string) => {
  for (const m of relay.email.outbox) {
    const read = await relay.email.read(m);
    if (read.to === address) return read;
  }
  return null;
};

test("a campaign is tested, set live, delivered through the gate, clicked and replied to; the reply is a conversation starting with the email", async ({ page }) => {
  await verified();
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByLabel("Content type").selectOption("email");
  const list = page.getByRole("table", { name: "Messages" });
  await expect(list.getByRole("row")).toHaveCount(2);
  await list.getByRole("button", { name: "Pro news" }).click();
  await expect(page).toHaveURL(/#outbound\/m\/pro-news$/);
  await expect(page.getByLabel("Subject")).toHaveValue("What's new in Pro this month");
  await expect(page.getByRole("textbox", { name: "Email body" })).toContainText("Reports can now be shared with anyone at");
  await expect(page.getByRole("list", { name: "What stops it going live" })).toHaveCount(0);

  // A test, to the manager's own address: marked, and with their own name in its placeholder.
  await page.getByRole("button", { name: "Send a test" }).click();
  await expect(page.getByRole("status")).toHaveText("Test sent to owner@demo.relay.localhost.");
  await expect.poll(() => mailTo("owner@demo.relay.localhost"), { timeout: 15000 }).not.toBeNull();
  const testMail = (await mailTo("owner@demo.relay.localhost"))!;
  expect([testMail.subject, testMail.from]).toEqual(["[Test] What's new in Pro this month", "help@acme.example"]);

  // Live: Ada (the demo's pro user) gets it, from the owner at the brand, with its unsubscribe headers.
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByLabel("Message state")).toHaveText("Live");
  await expect.poll(() => mailTo("ada@example.com"), { timeout: 20000 }).not.toBeNull();
  const mail = (await mailTo("ada@example.com"))!;
  expect(mail.subject).toBe("What's new in Pro this month");
  expect(mail.text).toMatch(/^Hi Ada,\n\nReports can now be shared with anyone at Analytical Engines Ltd, and the inbox loads twice as fast\./);
  expect(mail.headers["list-unsubscribe-post"]).toBe("List-Unsubscribe=One-Click");
  expect(mail.text).toContain("1 Demo Street, London");
  const token = /^demo\+c-([a-z0-9]{24})@/.exec(mail.replyTo)?.[1];
  expect(token).toBeTruthy();

  // Her click goes through the redirect to the page; it's counted.
  const click = await fetch(`${relay.apiOrigin}/v1/email/c/demo/${token}/0`, { redirect: "manual" });
  expect([click.status, click.headers.get("location")]).toEqual([302, "https://acme.example/whats-new"]);

  // Her reply opens a conversation that starts with the email, as the owner's.
  const reply = await fetch(relay.apiOrigin + "/dev/email", {
    method: "POST",
    headers: { "X-Envelope-To": mail.replyTo, "X-Envelope-From": "ada@example.com" },
    body: [
      "From: Ada Lovelace <ada@example.com>",
      `To: ${mail.replyTo}`,
      "Subject: Re: What's new in Pro this month",
      "Message-ID: <o4a-reply@example.com>",
      `In-Reply-To: ${mail.messageId}`,
      `Date: ${new Date().toUTCString()}`,
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Can I share reports with my whole team?",
    ].join("\r\n"),
  });
  expect(reply.status).toBe(202);
  await page.goto(relay.hostOrigin + "/agent");
  await page.locator(".pg-card", { hasText: "share reports with my whole team" }).click();
  const timeline = page.getByRole("region", { name: "Conversation timeline" });
  await expect(timeline.locator(".pg-message").first()).toContainText("Reports can now be shared with anyone at Analytical Engines Ltd");
  await expect(timeline.locator(".pg-message").last()).toContainText("Can I share reports with my whole team?");

  // The numbers.
  await page.goto(relay.hostOrigin + "/agent#outbound/m/pro-news");
  const numbers = page.getByRole("table", { name: "Message numbers" });
  await expect(numbers.getByRole("row", { name: /^Sent/ })).toContainText("1", { timeout: 15000 });
  await expect(numbers.getByRole("row", { name: /^Clicked/ })).toContainText("1 (100%)");
  await expect(numbers.getByRole("row", { name: /^Replied/ })).toContainText("1 (100%)");
});

test("without a postal address a campaign can't go live; after a one-click unsubscribe the next one isn't sent to her", async ({ page }) => {
  await verified();
  // Settings › Outbound: the brand's postal address removed.
  await page.goto(relay.hostOrigin + "/agent#settings/outbound");
  const brand = page.getByRole("form", { name: "Relay email" });
  await brand.getByLabel("Postal address").fill("");
  await brand.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").first()).toHaveText("Saved Relay's email settings.");

  // A new email: refused, with the reason.
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByRole("button", { name: "New message" }).click();
  const form = page.getByRole("form", { name: "New message" });
  await form.getByLabel("Title").fill("Pro news, part two");
  await form.getByLabel("Type").selectOption("email");
  await form.getByRole("button", { name: "Create" }).click();
  await expect(page.getByLabel("Message title")).toHaveValue("Pro news, part two");
  await expect(page.getByRole("list", { name: "What stops it going live" })).toContainText("Relay has no postal address for the footer: add it in Settings › Outbound.");
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByRole("alert")).toContainText("Write the subject");
  await expect(page.getByLabel("Message state")).toHaveText("Draft");

  // Ada unsubscribes in one click, from her mail client.
  const token = (await sql<{ email_token: string }>("SELECT email_token FROM outbound_entries WHERE message_id='pro-news'"))[0].email_token;
  const one = await fetch(`${relay.apiOrigin}/v1/email/u/demo/${token}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
  expect(one.status).toBe(200);

  // With the address back, the next campaign to Pro users goes live, and isn't sent to her.
  await page.goto(relay.hostOrigin + "/agent#settings/outbound");
  await page.getByRole("form", { name: "Relay email" }).getByLabel("Postal address").fill("1 Demo Street, London");
  await page.getByRole("form", { name: "Relay email" }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").first()).toHaveText("Saved Relay's email settings.");
  const before = relay.email.outbox.length;
  const id = await tenant(relay.db.connect, "demo", async (db) => {
    const draft = (await db.query<{ draft: Record<string, any> }>("SELECT draft FROM outbound_messages WHERE id='pro-news'")).rows[0].draft;
    const made = (await changeOutboundMessage(db, "demo", "local-owner", crypto.randomUUID(), { action: "create", type: "email", title: "Pro news, part three" })) as { message: { id: string } };
    await changeOutboundMessage(db, "demo", "local-owner", crypto.randomUUID(), { action: "save", id: made.message.id, definition: { ...draft, content: { ...draft.content, subject: "More Pro news" } } });
    await changeOutboundMessage(db, "demo", "local-owner", crypto.randomUUID(), { action: "publish", id: made.message.id });
    return made.message.id;
  });
  await expect
    .poll(async () => (await sql<{ status: string; reason: string }>("SELECT status,reason FROM outbound_entries WHERE message_id=$1", [id]))[0], { timeout: 20000 })
    .toMatchObject({ status: "suppressed" });
  await page.goto(relay.hostOrigin + `/agent#outbound/m/${id}`);
  await expect(page.getByRole("table", { name: "Who it reached" })).toContainText("Not subscribed to Product updates.", { timeout: 15000 });
  expect(relay.email.outbox.length).toBe(before);
});

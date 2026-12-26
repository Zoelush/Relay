import { test, expect, type Browser, type Page } from "./test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * Recognising someone who comes from a campaign email (phase 13, O4d; docs/OUTBOUND_STEP17.md), end
 * to end with the demo's "Trial tips" email to leads. Happy path: Linus's email is clicked, the link's
 * token leaves the address at once, and the conversation started there says whose email it came from;
 * a teammate says it's him, then separates them again. Failure path: the same email forwarded says
 * nothing, "No" is kept, and turned off the link is only the link.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1500, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9430, hostPort: 9431, inboxViews: true, aiAgent: false, examplePeople: true, exampleOutbound: true, exampleEmail: true, exampleRecognise: true });
  await sql("UPDATE outbound_messages SET state='paused' WHERE state='live'");
});
test.afterAll(async () => {
  await relay?.close();
});
const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (db) => (await db.query<T>(text, values)).rows);
/** The tracked link in the last email with this subject to Linus. */
const linkTo = async (subject: string) => {
  for (const m of [...relay.email.outbox].reverse()) {
    const read = await relay.email.read(m);
    if (read.to === "linus@example.com" && read.subject === subject) return /https?:\/\/\S+\/v1\/email\/c\/demo\/[a-z0-9]{24}\/0/.exec(read.text)?.[0] ?? null;
  }
  return null;
};
const send = async (page: Page, title: string) => {
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByLabel("Content type").selectOption("email");
  await page.getByRole("table", { name: "Messages" }).getByRole("button", { name: title }).click();
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByLabel("Message state")).toHaveText("Live");
};
/** Opens an email's link in a new browser, and writes in the messenger there. */
const writeFrom = async (browser: Browser, url: string, text: string) => {
  const site = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const started = site.waitForResponse((r) => r.url().endsWith("/v1/messenger/boot"), { timeout: 15000 });
  await site.goto(url);
  await started;
  expect(site.url()).toBe(relay.hostOrigin + "/reports");
  await site.locator("#open-support").click();
  await expect.poll(() => site.frames().some((f) => f.url().includes("/messenger/frame.html")), { timeout: 20000 }).toBe(true);
  const frame = site.frames().find((f) => f.url().includes("/messenger/frame.html"))!;
  await frame.getByRole("button", { name: "Start a conversation" }).click();
  await frame.getByRole("textbox", { name: "Write your message" }).fill(text);
  await frame.getByRole("button", { name: "Send message" }).click();
  await expect(frame.locator(".message", { hasText: text })).toBeVisible();
  await expect(frame.locator("body")).not.toContainText("Linus");
  await site.close();
};
const open = async (page: Page, text: string) => {
  await page.goto(relay.hostOrigin + "/agent");
  await page.locator(".pg-card", { hasText: text }).click();
  await expect(page.getByRole("complementary", { name: "Conversation details" }).getByRole("heading", { name: "Customer" })).toBeVisible();
  return page.getByRole("complementary", { name: "Conversation details" });
};

test("a click in an email suggests whose it was; a teammate says it's them, then separates them", async ({ page, browser }) => {
  await expect.poll(async () => (await sql("SELECT status FROM email_domains WHERE domain='acme.example'"))[0]?.status, { timeout: 20000 }).toBe("verified");
  await send(page, "Trial tips");
  await expect.poll(() => linkTo("Your trial, and what to try first"), { timeout: 20000 }).not.toBeNull();
  await writeFrom(browser, (await linkTo("Your trial, and what to try first"))!, "Which report should I start with?");

  const details = await open(page, "Which report should I start with?");
  const who = details.getByRole("group", { name: "Who this may be" });
  await expect(who).toContainText("Came from an email sent to Linus Lead (linus@example.com).");
  await expect(who).toContainText("“Trial tips”");
  await expect(details.locator(".pg-ctx-role")).toContainText("Visitor");
  await who.getByRole("button", { name: "Yes, it's Linus" }).click();
  await expect(who).toContainText("confirmed by");
  await expect(details.locator(".pg-ctx-card")).toContainText("Linus Lead");
  await expect(details.locator(".pg-ctx-role")).toContainText("Lead");

  await who.getByRole("button", { name: "Not Linus? Separate them" }).click();
  await expect(details.locator(".pg-ctx-role")).toContainText("Visitor");
  await expect(who).toHaveCount(0);
  await expect(details.locator(".pg-ctx-card")).not.toContainText("Linus");
});

test("a forwarded email says nothing, “No” is kept, and turned off the link is only the link", async ({ page, browser }) => {
  await writeFrom(browser, (await linkTo("Your trial, and what to try first"))!, "A colleague sent me this");
  let details = await open(page, "A colleague sent me this");
  await expect(details.locator(".pg-ctx-role")).toContainText("Visitor");
  await expect(details.getByRole("group", { name: "Who this may be" })).toHaveCount(0);

  await sql("INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,created_by,updated_by) SELECT workspace_id,'trial-tips-2',type,'Trial tips again','draft',jsonb_set(draft,'{content,subject}','\"One more thing\"'),'owner','owner' FROM outbound_messages WHERE id='trial-tips'");
  await send(page, "Trial tips again");
  await expect.poll(() => linkTo("One more thing"), { timeout: 20000 }).not.toBeNull();
  await writeFrom(browser, (await linkTo("One more thing"))!, "Not who you think");
  details = await open(page, "Not who you think");
  await details.getByRole("button", { name: "No, it isn't Linus" }).click();
  await expect(details.getByRole("group", { name: "Who this may be" })).toHaveCount(0);
  await page.reload();
  details = await open(page, "Not who you think");
  await expect(details.getByRole("group", { name: "Who this may be" })).toHaveCount(0);

  await sql("DELETE FROM email_recognitions WHERE message_id='trial-tips-2'");
  await sql("UPDATE workspace_features SET enabled=false WHERE name='outbound_recognise_v1'");
  const plain = await fetch((await linkTo("One more thing"))!, { redirect: "manual" });
  expect([plain.status, plain.headers.get("location")]).toEqual([302, relay.hostOrigin + "/reports"]);
});

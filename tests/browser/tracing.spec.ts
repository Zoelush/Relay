import { test, expect, type Frame, type Page } from "./test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * Tracing, O1 (docs/OBSERVABILITY_PLAN.md, phase 17; decisions 1 to 4), end to end.
 * Happy path: a customer writes in and Zoe answers; the teammate who manages the workspace opens the
 * conversation and its Trace panel shows the message saved, Zoe's job and model calls and her reply,
 * in order. The trace's reference, pasted in Settings › Traces, finds the conversation and opens it.
 * Failure path: a blocked customer's message is refused, and the error shows a reference to quote.
 * The reference finds no conversation (nothing was saved), and saying so is all that happens; a
 * reference that isn't one is refused in words.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9258, hostPort: 9259 });
});
test.afterAll(async () => {
  await relay?.close();
});
const sql = async <T = any>(text: string, values: unknown[] = []) => (await tenant(relay.db.connect, "demo", (db) => db.query<T>(text, values))).rows;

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

test("a conversation's Trace panel shows how its message travelled, and its reference finds it again", async ({ browser, page }) => {
  test.setTimeout(90_000);
  const customer = await (await browser.newContext()).newPage();
  const sent = new Promise<string>((resolve) =>
    customer.on("request", (r) => {
      if (r.url().endsWith("/v1/messenger/command") && r.method() === "POST") resolve(r.headers()["traceparent"] ?? "");
    }),
  );
  await messenger(customer, "tracy", "How do I reset my password?");
  // The messenger started the trace: its send carried a traceparent.
  const traceparent = await sent;
  expect(traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
  const trace = traceparent.split("-")[1];
  const code = trace.slice(0, 8);
  // Zoe answers within the same trace.
  await expect.poll(async () => (await sql("SELECT 1 FROM conversation_parts WHERE kind='ai_reply' AND trace_id=$1", [trace])).length, { timeout: 30000 }).toBeGreaterThan(0);

  await page.goto(relay.hostOrigin + "/agent");
  await page.getByRole("button", { name: /How do I reset my password/ }).first().click();
  const details = page.getByRole("complementary", { name: "Conversation details" });
  const panel = details.getByRole("region", { name: "Trace" });
  await expect(panel).toBeVisible({ timeout: 20000 });
  const steps = panel.getByRole("list", { name: `Trace ${code}` });
  await expect(steps).toBeVisible();
  const items = steps.getByRole("listitem");
  await expect(items.filter({ hasText: "The customer's message saved" })).toHaveCount(1);
  await expect(items.filter({ hasText: "Job ai.reply done" })).toContainText("interactive lane, waited");
  await expect(items.filter({ hasText: "Zoe's classifier model answered" })).toHaveCount(1);
  await expect(items.filter({ hasText: "Zoe's reply saved" })).toHaveCount(1);
  await expect(items.filter({ hasText: "Live update published" }).first()).toBeVisible();
  // In order: the message before the job, the job before her reply.
  const labels = await items.locator("strong").allTextContents();
  expect(labels.indexOf("The customer's message saved")).toBeLessThan(labels.indexOf("Job ai.reply done"));
  expect(labels.indexOf("Job ai.reply done")).toBeLessThan(labels.indexOf("Zoe's reply saved"));
  // Internals only: never the customer's words.
  await expect(panel).not.toContainText("reset my password");

  // The details scroll in their own panel, however long they are: the page itself never moves.
  await page.setViewportSize({ width: 1440, height: 600 });
  expect(await details.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.scrollingElement!.scrollHeight - innerHeight)).toBe(0);
  await page.mouse.move(700, 250);
  await page.mouse.wheel(0, 2000);
  await page.mouse.move(1300, 250);
  await page.mouse.wheel(0, 5000);
  await expect.poll(() => details.evaluate((e) => Math.round(e.scrollHeight - e.clientHeight - e.scrollTop))).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await page.setViewportSize({ width: 1440, height: 1000 });

  // The reference finds the conversation from Settings › Traces, and opens it.
  await page.goto(relay.hostOrigin + "/agent#settings/traces");
  const find = page.getByRole("region", { name: "Find a conversation by its reference" }).or(page.locator("form.pg-trace-find"));
  await page.getByRole("textbox", { name: "Reference" }).fill(code.toUpperCase());
  await page.getByRole("button", { name: "Find", exact: true }).click();
  const matches = page.getByRole("list", { name: "Conversations with that reference" });
  await expect(matches.getByRole("listitem")).toHaveCount(1);
  await expect(matches).toContainText(code);
  await matches.getByRole("button").click();
  await expect(page.getByRole("log", { name: "Messages" })).toContainText("How do I reset my password?", { timeout: 15000 });
  await expect(find).toHaveCount(0);
});

test("a refused message shows a reference to quote; it finds no conversation, and a wrong reference is refused in words", async ({ browser, page }) => {
  test.setTimeout(90_000);
  const customer = await (await browser.newContext()).newPage();
  const widget = await messenger(customer, "blocked-one", "First message, before the block");
  const contact = (
    await sql<{ id: string }>(
      `SELECT m.contact_id AS id FROM conversation_parts p JOIN conversations c ON c.workspace_id=p.workspace_id AND c.id=p.conversation_id
       JOIN identity_contact_mappings m ON m.workspace_id=c.workspace_id AND m.identity_id=c.primary_identity_id WHERE p.body=$1`,
      ["First message, before the block"],
    )
  )[0]?.id;
  expect(contact).toBeTruthy();
  expect((await relay.agent({ contactId: contact, blocked: true }, "demo", "", "/v1/agent/contact-block")).status).toBe(200);

  const refused = new Promise<string>((resolve) =>
    customer.on("request", (r) => {
      if (r.url().endsWith("/v1/messenger/command") && r.method() === "POST" && (r.postData() ?? "").includes("After the block")) resolve(r.headers()["traceparent"] ?? "");
    }),
  );
  await widget.getByRole("textbox", { name: "Write your message" }).fill("After the block");
  await widget.getByRole("button", { name: "Send message" }).click();
  const alert = widget.getByRole("alert");
  await expect(alert).toContainText("You can't send messages here.");
  const code = (await refused).split("-")[1].slice(0, 8);
  await expect(alert).toContainText(`Reference: ${code}`);

  // Nothing was saved, so the reference leads nowhere: said plainly.
  await page.goto(relay.hostOrigin + "/agent#settings/traces");
  await page.getByRole("textbox", { name: "Reference" }).fill(code);
  await page.getByRole("button", { name: "Find", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "No conversation has that reference." })).toBeVisible();
  await page.getByRole("textbox", { name: "Reference" }).fill("not-a-code");
  await page.getByRole("button", { name: "Find", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "A reference is 8 letters and numbers" })).toBeVisible();
});

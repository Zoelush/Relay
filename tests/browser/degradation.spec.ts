import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";
import type { AnswerModel } from "../../server/ai-model";

/**
 * Graceful degradation, S1 (docs/SCALE_STEP1.md, phase 17; decisions 1 and 2), end to end.
 * Happy path: live updates down (every WebSocket refused), the inbox and the messenger each say so
 * and keep up by polling: a new conversation reaches the inbox's list, a teammate's reply reaches the
 * open conversation, and it reaches the customer's messenger. Failure path: the AI provider down, a
 * customer asking Zoe is handed to the team at once, with her handover message.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
const down: AnswerModel = {
  model: "down",
  async answer() {
    throw new Error("provider unavailable");
  },
};
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9250, hostPort: 9251, inboxViews: true, examplePeople: true, ai: { model: down } });
});
test.afterAll(async () => {
  await relay?.close();
});
const sql = async <T = any>(text: string, values: unknown[] = []) => (await tenant(relay.db.connect, "demo", (db) => db.query<T>(text, values))).rows;
/** Live updates down: every WebSocket in this context fails at once. */
const noLiveUpdates = (context: BrowserContext) =>
  context.addInitScript(() => {
    class Refused extends EventTarget {
      readyState = 3;
      onopen: ((e: Event) => void) | null = null;
      onclose: ((e: { code: number }) => void) | null = null;
      onerror: ((e: Event) => void) | null = null;
      onmessage: ((e: MessageEvent) => void) | null = null;
      constructor() {
        super();
        setTimeout(() => {
          this.onerror?.(new Event("error"));
          this.onclose?.({ code: 1006 });
        }, 20);
      }
      send() {}
      close() {}
    }
    (window as unknown as { WebSocket: unknown }).WebSocket = Refused;
  });
const messengerFrame = async (page: Page) => {
  await expect.poll(() => page.frames().some((f) => f.url().includes("/messenger/frame.html")), { timeout: 15000 }).toBe(true);
  return page.frames().find((f) => f.url().includes("/messenger/frame.html"))!;
};

test("live updates down: the inbox and the messenger say so and keep up by polling", async ({ browser }) => {
  test.setTimeout(120_000);
  // The inbox, without live updates.
  const team = await browser.newContext();
  await noLiveUpdates(team);
  const page = await team.newPage();
  await page.goto(relay.hostOrigin + "/agent");
  await expect(page.getByText("Live updates paused, refreshing every few seconds")).toBeVisible({ timeout: 25000 });
  // A conversation started elsewhere reaches the list.
  const ask = <T,>(path: string, body: Record<string, unknown>) =>
    page.evaluate(
      async ([path, body]) =>
        (await (await fetch("/api/agent/" + path, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify(body) })).json()) as T,
      [path, body] as const,
    );
  const { token } = await ask<{ token: string }>("developer-token", { action: "create", name: "e2e", scopes: ["contacts.personal_data", "conversations.reply"] });
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(relay.apiOrigin + "/rest" + path, {
      method,
      headers: { authorization: "Bearer " + token, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return (await r.json()) as any;
  };
  const ada = (await sql<{ id: string }>("SELECT id FROM contacts WHERE external_id='ada-demo'"))[0].id;
  await call("POST", "/conversations", { contact_id: ada, body: "Can I change my billing date?" });
  const card = page.getByRole("button", { name: /Can I change my billing date\?/ }).first();
  await expect(card).toBeVisible({ timeout: 15000 });
  // A reply made elsewhere reaches the open conversation.
  await card.click();
  const id = (await sql<{ id: string }>("SELECT id FROM conversations WHERE title LIKE 'Can I change my billing date%'"))[0].id;
  await call("POST", `/conversations/${id}/reply`, { body: "Yes, from Settings › Billing." });
  await expect(page.getByRole("region", { name: "Conversation timeline" })).toContainText("Yes, from Settings › Billing.", { timeout: 15000 });

  // The customer's messenger, without live updates: their reply arrives, and it says so.
  const site = await browser.newContext();
  await noLiveUpdates(site);
  const customer = await site.newPage();
  await customer.goto(relay.hostOrigin + "/?user=ada-demo");
  await customer.getByRole("button", { name: "Open support", exact: true }).click();
  const frame = await messengerFrame(customer);
  await frame.getByRole("button", { name: "Start a conversation" }).click();
  await frame.getByRole("textbox", { name: "Write your message" }).fill("Is anyone there?");
  await frame.getByRole("button", { name: "Send message" }).click();
  await expect(frame.getByText("Is anyone there?")).toBeVisible();
  await expect(frame.getByText("Live updates paused, refreshing every few seconds")).toBeVisible({ timeout: 25000 });
  const theirs = (await sql<{ id: string }>("SELECT c.id FROM conversations c JOIN conversation_parts p ON p.workspace_id=c.workspace_id AND p.conversation_id=c.id WHERE p.body='Is anyone there?'"))[0].id;
  await call("POST", `/conversations/${theirs}/reply`, { body: "Yes, I'm here." });
  await expect(frame.getByText("Yes, I'm here.")).toBeVisible({ timeout: 15000 });
});

test("the AI provider down: a customer asking Zoe is handed to the team at once", async ({ page }) => {
  await expect.poll(async () => (await sql("SELECT 1 FROM knowledge_index_generations WHERE status='active'")).length, { timeout: 30000 }).toBe(1);
  // Retrieval passes whatever it finds, so the question reaches the (failing) model.
  await sql("UPDATE ai_agents SET confidence_threshold=0");
  await page.goto(relay.hostOrigin);
  await page.getByRole("button", { name: "Open support", exact: true }).click();
  const frame = await messengerFrame(page);
  await frame.getByRole("button", { name: "Start a conversation" }).click();
  await frame.getByRole("textbox", { name: "Write your message" }).fill("How do I reset my password?");
  await frame.getByRole("button", { name: "Send message" }).click();
  // Her handover message, by office hours; no retries while the customer waits.
  await expect(frame.getByText(/connecting you with someone from the team|team is away right now/)).toBeVisible({ timeout: 20000 });
  const [answer] = await sql<{ outcome: string; trigger: string }>("SELECT a.outcome,a.trigger FROM ai_answers a JOIN conversation_parts p ON p.workspace_id=a.workspace_id AND p.id=a.question_part_id WHERE p.body='How do I reset my password?'");
  expect([answer.outcome, answer.trigger]).toEqual(["escalated", "ai_unavailable"]);
});

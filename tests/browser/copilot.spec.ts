import { test, expect, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";
import { getIdentity } from "../../server/people";
import { command } from "../../server/conversations";
import { chooseCopilot, closeCopilot, copilotButton, copilotItem } from "./copilot-menu";

/**
 * The agent copilot, K1 (phase 10; docs/COPILOT_STEP1.md): a suggested reply streamed beside the
 * conversation, inserted and marked as copilot's until edited, then sent as the teammate's own;
 * Ask copilot; and copilot switched off in Settings and paused at its budget.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 900 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9330, hostPort: 9331, inboxViews: true, aiAgent: false });
});
test.afterAll(async () => {
  await relay?.close();
});

const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (q) => (await q.query<T>(text, values)).rows);
let n = 0;
async function conversation(name: string, text: string) {
  return tenant(relay.db.connect, "demo", async (db) => {
    const identity = await getIdentity(db, "demo", "user", "copilot-" + ++n, { name, email: `copilot-${n}@customer.example` });
    const { conversationId } = (await command(db, "demo", { type: "contact", identityId: identity.identityId, brandId: "default" }, "copilot-start-" + n, {
      action: "start",
      text,
    })) as { conversationId: string };
    await db.query("UPDATE conversations SET name=$2 WHERE id=$1", [conversationId, name]);
    return conversationId;
  });
}
async function openConversation(page: Page, text: string) {
  await page.goto(relay.hostOrigin + "/agent");
  await expect(page.getByRole("status").filter({ hasText: "●" })).toHaveText("● Live", { timeout: 15000 });
  await page.getByRole("navigation", { name: "Inbox views" }).getByRole("button", { name: /^All/ }).click();
  await page.getByTestId("virtual-conversations").locator(".pg-card", { hasText: text }).click();
  await expect(page.getByRole("textbox", { name: "Reply message" })).toBeVisible();
}

test("a suggested reply streams in with its sources, is inserted marked as copilot's until edited, and is sent as the teammate's own; Ask copilot answers from internal knowledge", async ({ page }) => {
  // The demo's knowledge, once its AI index is built (the local relay builds it as it starts).
  await expect.poll(async () => (await sql("SELECT count(*)::int AS n FROM knowledge_index_generations WHERE status='active'"))[0].n, { timeout: 30000 }).toBe(1);
  const id = await conversation("Ada Lovelace", "Hello, how soon do replies arrive?");
  await openConversation(page, "how soon do replies arrive?");

  await chooseCopilot(page, "Suggest reply");
  const panel = page.getByRole("region", { name: "Suggested reply" });
  await expect(panel).toContainText("Only you can see this");
  await expect(panel.locator(".pg-copilot-text")).toContainText("Hi Ada, thanks for getting in touch.", { timeout: 15000 });
  // Each record is one source, however many of its passages matched.
  await expect(panel.getByRole("list", { name: "Sources" }).locator("li", { hasText: "Getting started with Relay" })).toHaveCount(1);
  await expect(panel.locator(".pg-copilot-text")).toContainText(/\[\d\]/); // cited, for the teammate
  // While it writes, the reply box stays usable.
  await expect(page.getByRole("textbox", { name: "Reply message" })).toBeEditable();
  await panel.getByRole("button", { name: "Insert into reply" }).click();
  await expect(panel).toBeHidden();

  const reply = page.getByRole("textbox", { name: "Reply message" });
  await expect(reply).toContainText("Hi Ada, thanks for getting in touch.");
  await expect(reply).not.toContainText(/\[\d+\]/); // citations are for the teammate
  const chip = page.locator("[data-copilot-provenance]");
  await expect(chip).toHaveText("Written by copilot · review before sending");
  // Edited, it's the teammate's own.
  await reply.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Hi Ada, we usually reply within the hour.");
  await expect(chip).toBeHidden();
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.locator(".pg-thread")).toContainText("Hi Ada, we usually reply within the hour.");
  // The sent reply is an ordinary teammate reply: nothing in it says copilot.
  const [sent] = await sql<{ kind: string; data: Record<string, unknown> }>(
    "SELECT kind,data FROM conversation_parts WHERE conversation_id=$1 AND kind='teammate_reply' ORDER BY seq DESC LIMIT 1",
    [id],
  );
  expect(sent.kind).toBe("teammate_reply");
  expect(JSON.stringify(sent.data)).not.toMatch(/copilot/i);

  // Ask copilot: an answer for the teammate, nothing to insert.
  await chooseCopilot(page, "Ask copilot");
  const ask = page.getByRole("region", { name: "Ask copilot" });
  await ask.getByRole("textbox", { name: "Question for copilot" }).fill("How does a customer start a conversation?");
  await ask.getByRole("textbox", { name: "Question for copilot" }).press("Enter");
  // Answered with citations (the local embedder doesn't rank by meaning, so not which comes first).
  await expect(ask.locator(".pg-copilot-text")).toContainText(/\[\d\]/, { timeout: 15000 });
  // Internal knowledge teammates may read (Zoe may not) is among its sources, marked as internal;
  // the internal article that's still a draft isn't.
  const sources = ask.getByRole("list", { name: "Sources" });
  await expect(sources.locator("li", { hasText: "Start a conversation" }).getByLabel("Internal")).toBeVisible();
  await expect(sources).not.toContainText("Refund approvals");
  await expect(ask.getByRole("button", { name: "Insert into reply" })).toHaveCount(0);
  // Enter asked copilot; it didn't send the reply box's contents.
  expect((await sql("SELECT count(*)::int AS n FROM conversation_parts WHERE conversation_id=$1 AND kind='teammate_reply'", [id]))[0].n).toBe(1);
  // Each call was recorded as copilot's, with its tokens.
  const calls = await sql<{ capability: string; tokens: number }>(
    "SELECT capability,input_tokens+output_tokens AS tokens FROM ai_model_calls WHERE kind='copilot' AND capability<>'triage' AND conversation_id=$1 ORDER BY created_at",
    [id],
  );
  expect(calls.map((c) => c.capability)).toEqual(["suggest", "ask"]);
  expect(calls.every((c) => c.tokens > 0)).toBe(true);
});

test("switched off in Settings, a capability is gone from the inbox; at its budget, copilot pauses and says why", async ({ page }) => {
  await conversation("Grace Hopper", "Where is my invoice?");

  // Settings › Copilot: suggested replies off for the workspace.
  await page.goto(relay.hostOrigin + "/agent#settings/copilot");
  await expect(page.getByRole("heading", { name: "What copilot does" })).toBeVisible();
  // Each change saves at once; the box shows what's saved.
  const suggestOn = page.getByRole("checkbox", { name: /Suggested replies/ }).first();
  await suggestOn.click();
  await expect(suggestOn).not.toBeChecked();
  await expect(page.getByRole("status").filter({ hasText: "Suggested replies off for the workspace." })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Suggested replies for Support teammate" })).toBeDisabled();

  await openConversation(page, "Where is my invoice?");
  await expect(await copilotItem(page, "Ask copilot")).toBeVisible();
  await expect(await copilotItem(page, "Suggest reply")).toHaveCount(0);
  await closeCopilot(page);

  // The budget: a limit on the copilot tokens meter, already used up.
  await sql("INSERT INTO usage_limits(workspace_id,meter,units) VALUES('demo','copilot_tokens',1) ON CONFLICT (workspace_id,meter) DO UPDATE SET units=1");
  await sql(
    "INSERT INTO ai_model_calls(workspace_id,id,conversation_id,kind,model,sent,redacted,redactions,capability,teammate_id,input_tokens,output_tokens) SELECT 'demo','spent',id,'copilot','m','x',false,'{}','ask','owner',10,10 FROM conversations WHERE workspace_id='demo' LIMIT 1",
  );
  await page.reload();
  await page.getByRole("navigation", { name: "Inbox views" }).getByRole("button", { name: /^All/ }).click();
  await page.getByTestId("virtual-conversations").locator(".pg-card", { hasText: "Where is my invoice?" }).click();
  // Paused: the Copilot menu says why, and nothing in it can be chosen.
  await expect(copilotButton(page)).toHaveAttribute("title", "Copilot is paused. This period's limit for copilot tokens (1) is reached.");
  await expect(await copilotItem(page, "Ask copilot")).toBeDisabled();
  await closeCopilot(page);
  // The page says so too.
  await page.goto(relay.hostOrigin + "/agent#settings/copilot");
  await expect(page.getByRole("alert")).toHaveText(/Copilot is paused\. This period's limit for copilot tokens \(1\) is reached\./);

  // Put back what this test changed, for any spec after it.
  await sql("DELETE FROM usage_limits WHERE meter='copilot_tokens'");
  await sql("DELETE FROM copilot_settings");
});

test("at 1440 × 900 with the conversation at its narrowest, the composer's top row stays on one line, with copilot in one menu", async ({ page }) => {
  await conversation("Ada Rows", "Where did my parcel go?");
  await openConversation(page, "Where did my parcel go?");
  const thread = page.getByRole("region", { name: "Conversation timeline" });
  const composer = thread.locator("form.pg-composer");
  await expect(page.getByRole("complementary", { name: "Conversation details" })).toBeVisible();
  // Menu, list and details all open: the conversation is at THREAD_MIN (agent/resize.tsx).
  await expect.poll(async () => Math.round((await thread.boundingBox())!.width)).toBe(440);

  // Reply, Internal note, the hint, Side conversation, Macros and Copilot share one line: in a narrow
  // composer the last three keep their icons, and their names are their labels and tooltips.
  const reply = (await composer.getByRole("button", { name: "Reply", exact: true }).boundingBox())!;
  const frame = (await composer.boundingBox())!;
  for (const control of [composer.getByRole("button", { name: /^Macros/ }), copilotButton(page)]) {
    const box = (await control.boundingBox())!;
    expect(Math.abs(box.y + box.height / 2 - (reply.y + reply.height / 2)), "on Reply's line").toBeLessThan(6);
    expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
  }
  await expect(copilotButton(page)).toHaveAttribute("title", /Suggest a reply/);

  // Copilot's actions are in its menu; Escape closes it back to its button.
  for (const name of ["Suggest reply", "Ask copilot", "Summarize", "Similar conversations", "Writing help: Make shorter"])
    await expect(await copilotItem(page, name)).toBeVisible();
  await closeCopilot(page);
  await expect(page.getByRole("menu", { name: "Copilot" })).toHaveCount(0);
  await expect(copilotButton(page)).toBeFocused();
});

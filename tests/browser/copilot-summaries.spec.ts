import { test, expect, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";
import { getIdentity } from "../../server/people";
import { command } from "../../server/conversations";
import { chooseCopilot, closeCopilot, copilotItem } from "./copilot-menu";

/**
 * The agent copilot, K2 (phase 10; docs/COPILOT_STEP2.md): a summary on request, kept until
 * something new is said and added as a note by the teammate; catch-up on what's new since they
 * last looked; copilot's own note when the conversation is reassigned; and summaries switched off.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 900 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9332, hostPort: 9333, inboxViews: true, aiAgent: false });
});
test.afterAll(async () => {
  await relay?.close();
});

const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (q) => (await q.query<T>(text, values)).rows);
const owner = { type: "teammate" as const, principal: "local-owner" };
let n = 0;
/** A conversation with an exchange and a teammate's note: long enough to summarize. */
async function conversation(name: string, opening: string) {
  return tenant(relay.db.connect, "demo", async (db) => {
    const identity = await getIdentity(db, "demo", "user", "summary-" + ++n, { name, email: `summary-${n}@customer.example` });
    const contact = { type: "contact" as const, identityId: identity.identityId, brandId: "default" };
    const { conversationId } = (await command(db, "demo", contact, "summary-start-" + n, { action: "start", text: opening })) as { conversationId: string };
    await command(db, "demo", owner, "summary-reply-" + n, { action: "reply", conversationId, text: "Sorry about that, I'm checking with the courier." });
    await command(db, "demo", owner, "summary-note-" + n, { action: "note", conversationId, text: "Courier says it was left with a neighbour." });
    await command(db, "demo", contact, "summary-again-" + n, { action: "reply", conversationId, text: "Any news? I need it by Friday." });
    return { conversationId, contact };
  });
}
const customerSays = (contact: { type: "contact"; identityId: string; brandId: string }, conversationId: string, text: string) =>
  tenant(relay.db.connect, "demo", (db) => command(db, "demo", contact, "summary-said-" + ++n, { action: "reply", conversationId, text }));
const assign = (conversationId: string, teammateId: string) =>
  tenant(relay.db.connect, "demo", (db) => command(db, "demo", owner, "summary-assign-" + ++n, { action: "assign", conversationId, teammateId }));

async function openConversation(page: Page, text: string) {
  await page.goto(relay.hostOrigin + "/agent");
  await expect(page.getByRole("status").filter({ hasText: "●" })).toHaveText("● Live", { timeout: 15000 });
  await page.getByRole("navigation", { name: "Inbox views" }).getByRole("button", { name: /^All/ }).click();
  await page.getByTestId("virtual-conversations").locator(".pg-card", { hasText: text }).first().click();
  await expect(page.getByRole("textbox", { name: "Reply message" })).toBeVisible();
}

test("a summary is written on request and kept until something new is said; catch-up says what's new; reassigning adds copilot's note", async ({ page }) => {
  const { conversationId, contact } = await conversation("Ada Lovelace", "My order 1234 hasn't arrived. Where is it?");
  await openConversation(page, "My order 1234");

  // On request: streamed into the panel, from the messages and the internal note.
  await chooseCopilot(page, "Summarize");
  const panel = page.getByRole("region", { name: "Summary" });
  await expect(panel).toContainText("Only you can see this");
  await expect(panel.locator(".pg-copilot-text")).toContainText('- The customer asked "My order 1234 hasn\'t arrived."', { timeout: 15000 });
  await expect(panel.locator(".pg-copilot-text")).toContainText("4 messages and notes so far");
  // Summaries draw on the conversation, not the knowledge: no sources, no insert into the reply.
  await expect(panel.getByRole("list", { name: "Sources" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Insert into reply" })).toHaveCount(0);
  // The teammate keeps it in the conversation as their own internal note.
  await panel.getByRole("button", { name: "Add as internal note" }).click();
  await expect(panel).toContainText("Added as an internal note.");
  await expect(page.locator(".pg-note", { hasText: "Summary by copilot:" })).toBeVisible();

  // Asked again with nothing new said: the same summary, kept (no model call).
  const calls = async () => (await sql("SELECT count(*)::int AS n FROM ai_model_calls WHERE kind='copilot' AND capability<>'triage' AND conversation_id=$1", [conversationId]))[0].n;
  expect(await calls()).toBe(1);
  await panel.getByRole("button", { name: "Close copilot" }).click();
  await chooseCopilot(page, "Summarize");
  await expect(panel).toContainText("Nothing has changed since this summary was written.");
  expect(await calls()).toBe(1);
  await panel.getByRole("button", { name: "Close copilot" }).click();

  // Away from it while the customer writes three more times: opened again, catch-up is offered.
  await page.goto("about:blank");
  await customerSays(contact, conversationId, "Can you send it again?");
  await customerSays(contact, conversationId, "Or refund me.");
  await customerSays(contact, conversationId, "Friday is my daughter's birthday.");
  await openConversation(page, "My order 1234");
  await page.getByRole("button", { name: "Catch up (3 new)" }).click();
  const caught = page.getByRole("region", { name: "Catch-up" });
  await expect(caught.locator(".pg-copilot-text")).toContainText("- 3 new since you last looked.", { timeout: 15000 });
  await expect(caught.locator(".pg-copilot-text")).toContainText("Friday is my daughter's birthday.");
  await caught.getByRole("button", { name: "Close copilot" }).click();

  // Reassigned to Grace: copilot's own summary arrives as an internal note, for teammates only.
  await assign(conversationId, "grace");
  const note = page.locator(".pg-note", { hasText: "Summary by copilot · Team only" });
  await expect(note).toBeVisible({ timeout: 15000 });
  await expect(note).toContainText("7 messages and notes so far");
  const [row] = await sql("SELECT kind,audience,author_id FROM conversation_parts WHERE conversation_id=$1 AND data ? 'copilotSummary'", [conversationId]);
  expect(row).toEqual({ kind: "internal_note", audience: "internal", author_id: "copilot" });
  // The customer's side never shows it.
  const publicParts = await sql("SELECT count(*)::int AS n FROM conversation_parts WHERE conversation_id=$1 AND audience='public' AND body LIKE '%messages and notes so far%'", [conversationId]);
  expect(publicParts[0].n).toBe(0);
});

test("with summaries switched off in Settings, there's no Summarize and reassigning writes no note", async ({ page }) => {
  const { conversationId } = await conversation("Grace Hopper", "My parcel 5678 is missing.");

  await page.goto(relay.hostOrigin + "/agent#settings/copilot");
  const summariesOn = page.getByRole("checkbox", { name: /^Summaries/ }).first();
  await summariesOn.click();
  await expect(summariesOn).not.toBeChecked();
  await expect(page.getByRole("status").filter({ hasText: "Summaries off for the workspace." })).toBeVisible();

  await openConversation(page, "My parcel 5678");
  await expect(await copilotItem(page, "Ask copilot")).toBeVisible();
  await expect(await copilotItem(page, "Summarize")).toHaveCount(0);
  await closeCopilot(page);

  // Reassigned: no summary job is queued, so no note, and nothing is spent.
  await assign(conversationId, "grace");
  await expect.poll(async () => (await sql("SELECT count(*)::int AS n FROM conversation_parts WHERE conversation_id=$1 AND kind='assignment_change'", [conversationId]))[0].n).toBe(1);
  expect((await sql("SELECT count(*)::int AS n FROM jobs WHERE kind='copilot.summary' AND payload->>'conversationId'=$1", [conversationId]))[0].n).toBe(0);
  await page.waitForTimeout(2000);
  await expect(page.locator(".pg-note", { hasText: "Summary by copilot" })).toHaveCount(0);
  expect((await sql("SELECT count(*)::int AS n FROM ai_model_calls WHERE kind='copilot' AND capability<>'triage' AND conversation_id=$1", [conversationId]))[0].n).toBe(0);

  await sql("DELETE FROM copilot_settings");
});

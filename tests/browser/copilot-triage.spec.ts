import { test, expect, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";
import { getIdentity } from "../../server/people";
import { command } from "../../server/conversations";
import { chooseCopilot, closeCopilot, copilotItem } from "./copilot-menu";

/**
 * The agent copilot, K4 (phase 10; docs/COPILOT_STEP4.md): a new conversation titled and given one
 * of Zoe's topics by copilot, both corrected by the teammate; similar resolved conversations found
 * and opened; each teammate's copilot on Settings › Teammates; and titles, topics and similar
 * conversations switched off.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 900 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9336, hostPort: 9337, inboxViews: true, aiAgent: false });
  // Zoe's topics, which copilot chooses from (decision 4). She isn't answering here.
  await sql(
    `INSERT INTO ai_agents(workspace_id,id,name,enabled,never_handle) VALUES('demo','default','Zoe',false,$1)
     ON CONFLICT(workspace_id,id) DO UPDATE SET enabled=false,never_handle=EXCLUDED.never_handle`,
    [JSON.stringify([
      { name: "Shipping", description: "Parcels and delivery", keywords: ["parcel", "delivery"] },
      { name: "Billing", description: "Refunds and invoices", keywords: ["refund", "invoice"] },
    ])],
  );
});
test.afterAll(async () => {
  await relay?.close();
});

const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (q) => (await q.query<T>(text, values)).rows);
const owner = { type: "teammate" as const, principal: "local-owner" };
let n = 0;
async function start(name: string, text: string, opts: { closedWith?: string } = {}) {
  return tenant(relay.db.connect, "demo", async (db) => {
    const identity = await getIdentity(db, "demo", "user", "triage-" + ++n, { name, email: `triage-${n}@customer.example` });
    const contact = { type: "contact" as const, identityId: identity.identityId, brandId: "default" };
    const { conversationId } = (await command(db, "demo", contact, "triage-start-" + n, { action: "start", text })) as { conversationId: string };
    if (opts.closedWith) {
      await command(db, "demo", owner, "triage-reply-" + n, { action: "reply", conversationId, text: opts.closedWith });
      await command(db, "demo", owner, "triage-close-" + n, { action: "close", conversationId });
    }
    return conversationId;
  });
}

async function openConversation(page: Page, text: string) {
  await page.goto(relay.hostOrigin + "/agent");
  await expect(page.getByRole("status").filter({ hasText: "●" })).toHaveText("● Live", { timeout: 15000 });
  await page.getByRole("navigation", { name: "Inbox views" }).getByRole("button", { name: /^All/ }).click();
  await page.getByTestId("virtual-conversations").locator(".pg-card", { hasText: text }).first().click();
  await expect(page.getByRole("textbox", { name: "Reply message" })).toBeVisible();
}

test("copilot titles a new conversation and gives it a topic; the teammate corrects both; similar resolved conversations open from the list", async ({ page }) => {
  const resolved = await start("Grace Hopper", "My parcel never arrived and the tracking is stuck.", { closedWith: "Sorry about that! We've sent a replacement parcel today." });
  const id = await start("Ada Lovelace", "My parcel never arrived. The tracking hasn't moved since Monday.");
  // The job runs in the background (the local relay's queue): title and topic arrive.
  await expect.poll(async () => (await sql("SELECT title_source FROM conversations WHERE id=$1", [id]))[0].title_source, { timeout: 15000 }).toBe("copilot");

  await openConversation(page, "The tracking hasn't moved");
  const header = page.locator(".pg-copilot-title");
  await expect(header.getByRole("heading", { level: 2 })).toHaveText("My parcel never arrived");
  await expect(header.locator("[data-copilot-title]")).toHaveText("by copilot");
  await expect(header.getByRole("combobox", { name: "Topic" })).toHaveValue("Shipping");
  await expect(header.locator("[data-copilot-topic]")).toBeVisible();
  // The timeline says who did it (folded with other updates).
  await page.getByRole("button", { name: /Show 2 updates/ }).click();
  await expect(page.locator(".pg-thread")).toContainText("Copilot renamed this to “My parcel never arrived”");
  await expect(page.locator(".pg-thread")).toContainText("Copilot set topics: Shipping");

  // Corrected: the marks go, and each correction is recorded with what copilot suggested.
  await header.getByRole("button", { name: "Rename conversation" }).click();
  await header.getByRole("textbox", { name: "Conversation title" }).fill("Lost parcel, order 1234");
  await page.keyboard.press("Enter");
  await expect(header.getByRole("heading", { level: 2 })).toHaveText("Lost parcel, order 1234");
  await expect(header.locator("[data-copilot-title]")).toHaveCount(0);
  await header.getByRole("combobox", { name: "Topic" }).selectOption("Billing");
  await expect(header.locator("[data-copilot-topic]")).toHaveCount(0);
  await expect
    .poll(async () => await sql("SELECT field,suggested,corrected FROM copilot_corrections WHERE conversation_id=$1 ORDER BY field", [id]))
    .toEqual([
      { field: "title", suggested: "My parcel never arrived", corrected: "Lost parcel, order 1234" },
      { field: "topic", suggested: "Shipping", corrected: "Billing" },
    ]);

  // Similar conversations: the resolved one, with its reply; opening it leaves this one.
  await chooseCopilot(page, "Similar conversations");
  const panel = page.getByRole("region", { name: "Similar conversations" });
  const list = panel.getByRole("list", { name: "Similar resolved conversations" });
  await expect(list.getByRole("listitem")).toHaveCount(1, { timeout: 15000 });
  await expect(list).toContainText("My parcel never arrived and the tracking is stuck.");
  await expect(list).toContainText("Last reply: Sorry about that! We've sent a replacement parcel today.");
  await expect(list).toContainText("Resolved");
  const [{ title }] = await sql("SELECT title FROM conversations WHERE id=$1", [resolved]);
  await list.getByRole("button", { name: title }).click();
  await expect(panel).toBeHidden();
  await expect(page.locator(".pg-thread")).toContainText("We've sent a replacement parcel today.");
  await expect(page.locator(".pg-copilot-title").getByRole("heading", { level: 2 })).toHaveText(title);

  // Settings › Teammates: each teammate's copilot, linked to where it's changed.
  await page.goto(relay.hostOrigin + "/agent#settings/teammates");
  const status = page.getByRole("list", { name: "Teammates" }).locator("[data-copilot-status]").first();
  await expect(status).toHaveText("Copilot: all on");
  await expect(status).toHaveAttribute("href", "#settings/copilot");
});

test("with titles and topics and similar conversations switched off, a new conversation keeps its own title and nothing is searched", async ({ page }) => {
  await page.goto(relay.hostOrigin + "/agent#settings/copilot");
  for (const name of [/^Titles and topics/, /^Similar conversations/]) {
    const box = page.getByRole("checkbox", { name }).first();
    await box.click();
    await expect(box).not.toBeChecked();
  }
  await expect(page.getByRole("status").filter({ hasText: "Similar conversations off for the workspace." })).toBeVisible();

  const id = await start("Alan Turing", "I was charged twice on my last invoice, please refund one.");
  await openConversation(page, "I was charged twice");
  // No job, no call: the title stays as Relay made it, with no topic and no mark.
  expect((await sql("SELECT count(*)::int AS n FROM jobs WHERE kind='copilot.triage' AND payload->>'conversationId'=$1", [id]))[0].n).toBe(0);
  const header = page.locator(".pg-copilot-title");
  await expect(header.locator("[data-copilot-title]")).toHaveCount(0);
  await expect(header.getByRole("combobox", { name: "Topic" })).toHaveValue("");
  await expect(await copilotItem(page, "Similar conversations")).toHaveCount(0);
  await closeCopilot(page);
  expect((await sql("SELECT count(*)::int AS n FROM ai_model_calls WHERE kind='copilot' AND conversation_id=$1", [id]))[0].n).toBe(0);
  // The settings page names the change on Teammates too.
  await page.goto(relay.hostOrigin + "/agent#settings/teammates");
  await expect(page.getByRole("list", { name: "Teammates" }).locator("[data-copilot-status]").first()).toHaveText(
    "Copilot: Titles and topics, Similar conversations off",
  );

  await sql("DELETE FROM copilot_settings");
});

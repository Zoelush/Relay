import { test, expect, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";
import { getIdentity } from "../../server/people";
import { command } from "../../server/conversations";

/**
 * The agent copilot, K3 (phase 10; docs/COPILOT_STEP3.md): writing help on the draft; a
 * conversation translated where the teammate switches it on, rated; a reply translated into the
 * customer's language with its original kept beside it; and translation switched off in Settings.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 900 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9334, hostPort: 9335, inboxViews: true, aiAgent: false });
});
test.afterAll(async () => {
  await relay?.close();
});

const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (q) => (await q.query<T>(text, values)).rows);
let n = 0;
/** A customer who writes in French. */
async function frenchConversation(name: string, opening: string) {
  return tenant(relay.db.connect, "demo", async (db) => {
    const identity = await getIdentity(db, "demo", "user", "translate-" + ++n, { name, email: `translate-${n}@customer.example` });
    const contact = { type: "contact" as const, identityId: identity.identityId, brandId: "default" };
    const { conversationId } = (await command(db, "demo", contact, "translate-start-" + n, { action: "start", text: opening })) as { conversationId: string };
    await command(db, "demo", contact, "translate-again-" + n, {
      action: "reply",
      conversationId,
      text: "Merci de me répondre rapidement, je suis vraiment pressée.",
    });
    return { conversationId };
  });
}

async function openConversation(page: Page, text: string) {
  await page.goto(relay.hostOrigin + "/agent");
  await expect(page.getByRole("status").filter({ hasText: "●" })).toHaveText("● Live", { timeout: 15000 });
  await page.getByRole("navigation", { name: "Inbox views" }).getByRole("button", { name: /^All/ }).click();
  await page.getByTestId("virtual-conversations").locator(".pg-card", { hasText: text }).first().click();
  await expect(page.getByRole("textbox", { name: "Reply message" })).toBeVisible();
}

test("a French conversation is translated once switched on and rated; a reply is improved, translated into French and sent with its original kept", async ({ page }) => {
  const { conversationId } = await frenchConversation("Amélie Poulain", "Bonjour, je voudrais savoir combien de jours prend le remboursement de ma commande.");
  await openConversation(page, "Bonjour, je voudrais");

  // Nothing is translated until the teammate asks.
  const bar = page.getByRole("group", { name: "Translation", exact: true });
  await expect(bar).toContainText("This customer writes in French.");
  await expect(page.locator("[data-translation]")).toHaveCount(0);
  await bar.getByRole("button", { name: "Translate this conversation" }).click();
  await expect(bar).toContainText("Showing French messages in English.");
  const translated = page.locator("[data-translation]");
  await expect(translated).toHaveCount(2, { timeout: 15000 });
  await expect(translated.first()).toContainText("Translated by copilot from French");
  await expect(translated.first()).toContainText("(en) Bonjour, je voudrais savoir");
  // The original stays as the customer wrote it.
  await expect(page.locator(".pg-thread")).toContainText("Bonjour, je voudrais savoir combien de jours");
  await translated.first().getByRole("button", { name: "Good translation" }).click();
  await expect(translated.first().getByRole("button", { name: "Good translation" })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(async () => (await sql("SELECT rating FROM copilot_translations WHERE conversation_id=$1 AND rating IS NOT NULL", [conversationId])).map((r) => r.rating)).toEqual(["good"]);

  // Writing help: the draft made shorter, replaced in place.
  const reply = page.getByRole("textbox", { name: "Reply message" });
  await reply.click();
  await page.keyboard.type("your refund is on its way. It usually takes five working days. Let me know if you need anything.");
  await page.getByRole("combobox", { name: "Writing help" }).selectOption("shorter");
  const help = page.getByRole("region", { name: "Writing help · Make shorter" });
  await expect(help.locator(".pg-copilot-text")).toHaveText("your refund is on its way.", { timeout: 15000 });
  await help.getByRole("button", { name: "Replace" }).click();
  await expect(help).toBeHidden();
  await expect(reply).toHaveText("your refund is on its way.");
  // And its grammar fixed.
  await page.getByRole("combobox", { name: "Writing help" }).selectOption("grammar");
  const grammar = page.getByRole("region", { name: "Writing help · Fix grammar" });
  await expect(grammar.locator(".pg-copilot-text")).toHaveText("Your refund is on its way.", { timeout: 15000 });
  await grammar.getByRole("button", { name: "Replace" }).click();
  await expect(reply).toHaveText("Your refund is on its way.");

  // Translated into the customer's language: an editable draft, marked until it's edited or sent.
  await page.getByRole("button", { name: "Translate to French" }).click();
  const translation = page.getByRole("region", { name: "Translation" });
  await expect(translation.locator(".pg-copilot-text")).toHaveText("(fr) Your refund is on its way.", { timeout: 15000 });
  await translation.getByRole("button", { name: "Use translation" }).click();
  await expect(reply).toHaveText("(fr) Your refund is on its way.");
  await expect(page.locator("[data-copilot-provenance]")).toHaveText("Translated into French by copilot · review before sending");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.locator(".pg-thread")).toContainText("(fr) Your refund is on its way.");

  // The customer gets only the translation; the teammate's own words are kept beside it.
  const [sent] = await sql("SELECT id,body,data FROM conversation_parts WHERE conversation_id=$1 AND kind='teammate_reply'", [conversationId]);
  expect(sent.body).toBe("(fr) Your refund is on its way.");
  expect(JSON.stringify(sent.data)).not.toMatch(/copilot|Your refund is on its way\.\"/i);
  expect(await sql("SELECT capability,original,language FROM copilot_uses WHERE part_id=$1", [sent.id])).toEqual([
    { capability: "translate", original: "Your refund is on its way.", language: "fr" },
  ]);
  const original = page.locator("[data-original]");
  await original.getByRole("button", { name: /Translated into French by copilot · Show your original/ }).click();
  await expect(original).toContainText("Your refund is on its way.");

  // Switched off for this conversation: the translations are hidden again.
  await bar.getByRole("button", { name: "Stop translating" }).click();
  await expect(bar).toContainText("This customer writes in French.");
  await expect(translated).toHaveCount(0);
});

test("writing help needs some text; with translation switched off in Settings, nothing is offered", async ({ page }) => {
  const { conversationId } = await frenchConversation("Jean Valjean", "Bonjour, mon colis n'est toujours pas arrivé et je voudrais savoir où il est.");
  await openConversation(page, "mon colis n'est toujours");

  // An empty draft: nothing is sent to copilot.
  await page.getByRole("combobox", { name: "Writing help" }).selectOption("friendlier");
  await expect(page.getByRole("alert").filter({ hasText: "Write something first" })).toBeVisible();
  await expect(page.locator(".pg-copilot")).toHaveCount(0);
  // Translating a reply needs one written first.
  await page.getByRole("button", { name: "Translate to French" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Write your reply first, in your own language." })).toBeVisible();

  // A manager switches translation off, sets the tone and adds a glossary term.
  await page.goto(relay.hostOrigin + "/agent#settings/copilot");
  const translationOn = page.getByRole("checkbox", { name: /^Translation/ }).first();
  await translationOn.click();
  await expect(translationOn).not.toBeChecked();
  await expect(page.getByRole("status").filter({ hasText: "Translation off for the workspace." })).toBeVisible();
  await page.getByLabel("Tone").selectOption("formal");
  await expect(page.getByRole("status").filter({ hasText: "Translations now use: Formal." })).toBeVisible();
  const term = page.getByRole("group", { name: "Add a term" });
  await term.getByRole("textbox", { name: "Term" }).fill("Relay");
  await term.getByRole("button", { name: "Add term" }).click();
  await expect(page.getByRole("list", { name: "Glossary" })).toContainText("Relay kept as it is");

  await openConversation(page, "mon colis n'est toujours");
  await expect(page.getByRole("combobox", { name: "Writing help" })).toBeVisible();
  await expect(page.getByRole("group", { name: "Translation", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Translate to French" })).toHaveCount(0);
  // Nothing was translated or spent for this conversation.
  expect((await sql("SELECT count(*)::int AS n FROM ai_model_calls WHERE kind='copilot' AND capability<>'triage' AND conversation_id=$1", [conversationId]))[0].n).toBe(0);

  await sql("DELETE FROM copilot_settings");
  await sql("DELETE FROM copilot_glossary");
});

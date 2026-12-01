import { test, expect, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * Attribute protections (docs/PEOPLE_STEP8.md, phase 01 P4b1), end to end with the demo's Ada (plan
 * pro, 12 seats). Happy path: Settings › Attributes lists customer attributes with their switches;
 * a new one is made; in Ada's conversation a teammate edits her plan inline. Failure path: with the
 * inbox switch off, seats can't be edited in the panel, and with the API switch off, the API is
 * refused in words naming the attribute.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9242, hostPort: 9243, inboxViews: true, aiAgent: false, examplePeople: true });
});
test.afterAll(async () => {
  await relay?.close();
});

const ask = <T,>(page: Page, path: string, body: Record<string, unknown>) =>
  page.evaluate(
    async ([path, body]) =>
      (await (
        await fetch("/api/agent/" + path, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify(body) })
      ).json()) as T,
    [path, body] as const,
  );

test("protections set in Settings hold in the inbox and the API; a teammate edits what the inbox may write", async ({ page }) => {
  // Settings: the customer attributes, with their switches; a new one made.
  await page.goto(relay.hostOrigin + "/agent#settings/attributes");
  const customer = page.getByRole("region", { name: "Customer attributes" });
  await expect(customer.getByRole("list", { name: "Customer attributes" })).toContainText("plan", { timeout: 20000 });
  await expect(customer.getByRole("checkbox", { name: "Messenger can write plan" })).not.toBeChecked();
  await customer.getByRole("checkbox", { name: "Inbox can write seats" }).uncheck();
  await expect(customer.getByRole("status")).toHaveText("seats is protected from the inbox.");
  await customer.getByRole("checkbox", { name: "API can write plan" }).uncheck();
  await expect(customer.getByRole("status")).toHaveText("plan is protected from the API.");
  const make = customer.getByRole("form", { name: "New customer attribute" });
  await make.getByLabel("Name").fill("support_level");
  await make.getByLabel("Type").selectOption("options");
  await make.getByLabel("Options, separated by commas").fill("standard, priority");
  await make.getByRole("button", { name: "Make attribute" }).click();
  await expect(customer.getByRole("list", { name: "Customer attributes" })).toContainText("support_level");

  // The API: plan is refused in words; support_level is written.
  const { token } = await ask<{ token: string }>(page, "developer-token", { action: "create", name: "e2e", scopes: ["contacts.personal_data", "conversations.reply"] });
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(relay.apiOrigin + "/rest" + path, {
      method,
      headers: { authorization: "Bearer " + token, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, body: (await r.json()) as any };
  };
  const ada = (await tenant(relay.db.connect, "demo", (db) => db.query<{ id: string }>("SELECT id FROM contacts WHERE external_id='ada-demo'"))).rows[0].id;
  const refused = await call("PATCH", `/contacts/${ada}`, { custom_attributes: { plan: "free" } });
  expect(refused.status).toBe(400);
  expect(refused.body.errors[0]).toMatchObject({ field: "custom_attributes.plan", message: "plan is protected: the API can't change it." });
  expect((await call("PATCH", `/contacts/${ada}`, { custom_attributes: { support_level: "priority" } })).status).toBe(200);
  await call("POST", "/conversations", { contact_id: ada, body: "Can I change my plan?" });

  // The inbox: plan is edited in place; seats isn't editable.
  await page.goto(relay.hostOrigin + "/agent");
  await page.getByRole("button", { name: /Can I change my plan\?/ }).first().click();
  const details = page.getByRole("complementary", { name: "Conversation details" });
  await details.getByRole("button", { name: "Edit plan: pro" }).click({ timeout: 20000 });
  const field = details.getByLabel("plan", { exact: true });
  await field.fill("enterprise");
  await field.press("Enter");
  await expect(details.locator(".pg-ctx-row", { hasText: "plan" })).toContainText("enterprise");
  expect((await call("GET", `/contacts/${ada}`)).body.custom_attributes.plan).toBe("enterprise");
  await expect(details.locator(".pg-ctx-row", { hasText: "seats" })).toContainText("12");
  await expect(details.getByRole("button", { name: /^Edit seats/ })).toHaveCount(0);
  await expect(details.getByRole("button", { name: "Edit support_level: priority" })).toBeVisible();
});

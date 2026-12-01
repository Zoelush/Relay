import { test, expect, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * Custom objects (docs/PEOPLE_STEP6.md, phase 01 P3), end to end, with the demo's Order type and
 * Ada's two orders. Happy path: a Subscription type made in Settings with a list field and a
 * reference to its customer; a record written through the API; Ada's orders and subscription in
 * the details sidebar of her conversation. Failure path: a type key already taken, and a record with
 * a value its field doesn't allow, are refused in words, and nothing is shown for them.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9238, hostPort: 9239, inboxViews: true, aiAgent: false, examplePeople: true });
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

test("a type made in Settings, a record from the API, and a customer's records in the sidebar; refusals in words", async ({ page }) => {
  // Settings: the demo's Order type is there; a Subscription type is made with its fields.
  await page.goto(relay.hostOrigin + "/agent#settings/custom-objects");
  const order = page.getByRole("region", { name: "Order" });
  await expect(order.getByRole("list", { name: "Order fields" })).toContainText("status", { timeout: 20000 });
  await expect(order).toContainText("2 records");
  const make = page.getByRole("region", { name: "New object type" });
  await make.getByLabel("Name").fill("Subscription");
  await make.getByLabel("Key").fill("order");
  await page.getByRole("button", { name: "Make type" }).click();
  await expect(page.getByRole("alert")).toHaveText("There's already a type with the key order.");
  await make.getByLabel("Key").fill("subscription");
  await page.getByRole("button", { name: "Make type" }).click();
  await expect(page.getByRole("status")).toHaveText("Made Subscription. Add its fields below.");
  const sub = page.getByRole("region", { name: "Subscription" });
  const fieldForm = sub.getByRole("form", { name: "Add a field to Subscription" });
  await fieldForm.getByLabel("Field").fill("tier");
  await fieldForm.getByLabel("Type").selectOption("options");
  await fieldForm.getByLabel("Options, separated by commas").fill("basic, plus, premium");
  await fieldForm.getByRole("button", { name: "Add field" }).click();
  const refForm = sub.getByRole("form", { name: "Add a reference to Subscription" });
  await refForm.getByLabel("Reference").fill("customer");
  await refForm.getByRole("button", { name: "Add reference" }).click();
  await expect(sub.getByRole("list", { name: "Subscription fields" })).toContainText("List of options: basic, plus, premium");
  await expect(sub.getByRole("list", { name: "Subscription fields" })).toContainText("Refers to a contact");

  // The API: a subscription for Ada, and one with a tier its field doesn't allow.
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
  expect((await call("POST", "/custom_objects/subscription/records", { external_id: "SUB-7", attributes: { tier: "plus" }, references: { customer: ada } })).status).toBe(200);
  const refused = await call("POST", "/custom_objects/subscription/records", { external_id: "SUB-8", attributes: { tier: "gold" }, references: { customer: ada } });
  expect(refused.status).toBe(400);
  expect(refused.body.errors[0]).toMatchObject({ field: "attributes.tier" });
  expect(refused.body.errors[0].message).toContain("tier is one of: basic, plus, premium.");

  // Ada writes in: her orders and her subscription are beside the conversation.
  await call("POST", "/conversations", { contact_id: ada, body: "Can I upgrade my plan?" });
  await page.goto(relay.hostOrigin + "/agent");
  await page.getByRole("button", { name: /Can I upgrade my plan\?/ }).first().click();
  const records = page.getByRole("complementary", { name: "Conversation details" }).getByRole("region", { name: "Records" });
  const orders = records.getByRole("group", { name: "Order" });
  await expect(orders.getByRole("article", { name: "Order ORD-1042" })).toContainText("shipped", { timeout: 20000 });
  await expect(orders.getByRole("article", { name: "Order ORD-1042" })).toContainText("Through customer");
  await expect(orders.getByRole("article")).toHaveCount(2);
  await expect(records.getByRole("group", { name: "Subscription" }).getByRole("article", { name: "Subscription SUB-7" })).toContainText("plus");
  await expect(records).not.toContainText("SUB-8");
});

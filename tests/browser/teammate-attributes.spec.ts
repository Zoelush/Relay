import { test, expect, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * The teammate attribute type (docs/PEOPLE_STEP9.md, phase 01 P4b2), end to end with the demo's Ada
 * and its two teammates (Support teammate and Grace). Happy path: Settings › Attributes makes a
 * customer's teammate attribute, with no Messenger switch; the API sets it; in Ada's conversation the
 * panel shows the teammate by name and a teammate picks Grace. Failure path: the API is refused,
 * in words naming the attribute, for someone who isn't a teammate here, and nothing changes.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9244, hostPort: 9245, inboxViews: true, aiAgent: false, examplePeople: true });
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

test("a teammate attribute is made in Settings, set by the API and picked by name in the inbox; anyone else is refused", async ({ page }) => {
  // Settings: a customer's teammate attribute, which the messenger never writes.
  await page.goto(relay.hostOrigin + "/agent#settings/attributes");
  const customer = page.getByRole("region", { name: "Customer attributes" });
  await expect(customer.getByRole("list", { name: "Customer attributes" })).toContainText("plan", { timeout: 20000 });
  const make = customer.getByRole("form", { name: "New customer attribute" });
  await make.getByLabel("Name").fill("account_owner");
  await make.getByLabel("Type").selectOption("teammate");
  await make.getByRole("button", { name: "Make attribute" }).click();
  await expect(customer.getByRole("list", { name: "Customer attributes" })).toContainText("account_owner");
  await expect(customer.getByRole("checkbox", { name: "Inbox can write account_owner" })).toBeChecked();
  await expect(customer.getByRole("checkbox", { name: "Messenger can write account_owner" })).toHaveCount(0);

  // The API: a current teammate is set; someone who isn't a teammate here is refused in words.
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
  expect((await call("PATCH", `/contacts/${ada}`, { custom_attributes: { account_owner: "owner" } })).status).toBe(200);
  const refused = await call("PATCH", `/contacts/${ada}`, { custom_attributes: { account_owner: "someone-else" } });
  expect(refused.status).toBe(400);
  expect(refused.body.errors[0]).toMatchObject({ field: "custom_attributes.account_owner", message: "account_owner is a teammate, and there's no teammate someone-else here." });
  expect((await call("GET", `/contacts/${ada}`)).body.custom_attributes.account_owner).toBe("owner");
  await call("POST", "/conversations", { contact_id: ada, body: "Who looks after my account?" });

  // The inbox: shown by name, and changed with a picker of the workspace's teammates.
  await page.goto(relay.hostOrigin + "/agent");
  await page.getByRole("button", { name: /Who looks after my account\?/ }).first().click();
  const details = page.getByRole("complementary", { name: "Conversation details" });
  await details.getByRole("button", { name: "Edit account_owner: Support teammate" }).click({ timeout: 20000 });
  await details.getByLabel("account_owner", { exact: true }).selectOption({ label: "Grace" });
  await expect(details.locator(".pg-ctx-row", { hasText: "account_owner" })).toContainText("Grace");
  expect((await call("GET", `/contacts/${ada}`)).body.custom_attributes.account_owner).toBe("grace");
});

import { test, expect, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";

/**
 * Tags on articles and outbound messages (docs/PEOPLE_STEP10.md, phase 01 P4c), end to end with the
 * demo's knowledge and outbound messages. Happy path: the seeded article is tagged Refund in its
 * editor, which the API reads; the "Maintenance tonight" banner is tagged VIP in the Outbound
 * editor. Failure path: a snippet offers no tags, the archived Legacy tag isn't offered, and the API
 * refuses it in words.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9246, hostPort: 9247, inboxViews: true, aiAgent: false, examplePeople: true, exampleOutbound: true });
});
test.afterAll(async () => {
  await relay?.close();
});

const ARTICLE = "00000000-0000-4000-8000-00000000a001";
const ask = <T,>(page: Page, path: string, body: Record<string, unknown>) =>
  page.evaluate(
    async ([path, body]) =>
      (await (
        await fetch("/api/agent/" + path, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify(body) })
      ).json()) as T,
    [path, body] as const,
  );

test("an article and an outbound message are tagged in their editors; a snippet and an archived tag aren't", async ({ page }) => {
  // Knowledge: the seeded article, tagged in its editor.
  await page.goto(relay.hostOrigin + "/agent");
  await page.getByRole("button", { name: "Knowledge" }).click();
  const list = page.getByRole("region", { name: "Knowledge records" });
  await list.getByRole("button", { name: /Getting started with Relay/ }).click();
  await expect(page.getByLabel("Title")).toHaveValue("Getting started with Relay", { timeout: 20000 });
  const tags = page.getByRole("group", { name: "Tags on this article" });
  await tags.getByRole("button", { name: "+ Tag" }).click();
  const picker = tags.getByRole("combobox", { name: "Add a tag to this article" });
  await expect(picker.getByRole("option", { name: "Legacy" })).toHaveCount(0);
  await picker.selectOption({ label: "Refund" });
  await expect(tags.getByRole("button", { name: "Remove tag Refund from this article" })).toBeVisible();

  // The API reads it, and refuses the archived tag in words.
  const { token } = await ask<{ token: string }>(page, "developer-token", { action: "create", name: "e2e", scopes: ["knowledge.manage", "conversations.read"] });
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(relay.apiOrigin + "/rest" + path, {
      method,
      headers: { authorization: "Bearer " + token, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: r.status, body: (await r.json()) as any };
  };
  expect((await call("GET", `/articles/${ARTICLE}`)).body.tags.map((t: any) => t.name)).toEqual(["Refund"]);
  const refused = await call("POST", `/articles/${ARTICLE}/tags`, { tag_id: "legacy" });
  expect(refused.status).toBe(400);
  expect(refused.body.errors[0].message).toBe("That tag is archived, so it isn't added any more.");

  // A snippet takes no tags.
  await list.getByRole("button", { name: /Start a conversation/ }).click();
  await expect(page.getByLabel("Title")).toHaveValue("Start a conversation", { timeout: 20000 });
  await expect(page.getByRole("group", { name: "Tags on this article" })).toHaveCount(0);

  // Outbound: the banner draft, tagged in its editor; it stays a draft.
  await page.goto(relay.hostOrigin + "/agent#outbound/m/maintenance");
  await expect(page.getByLabel("Message state")).toHaveText("Draft", { timeout: 20000 });
  const messageTags = page.getByRole("group", { name: "Tags on this message" });
  await messageTags.getByRole("button", { name: "+ Tag" }).click();
  await messageTags.getByRole("combobox", { name: "Add a tag to this message" }).selectOption({ label: "VIP" });
  await expect(messageTags.getByRole("button", { name: "Remove tag VIP from this message" })).toBeVisible();
  await expect(page.getByLabel("Message state")).toHaveText("Draft");
  await page.reload();
  await expect(page.getByRole("group", { name: "Tags on this message" })).toContainText("VIP", { timeout: 20000 });
});

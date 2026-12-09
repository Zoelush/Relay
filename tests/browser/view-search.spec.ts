import { test, expect } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * Phase 17 S3a (docs/SCALE_STEP3.md): searching within an inbox view. The search starts from the
 * matching words and follows merges to the conversation that's listed, so it stays quick on a large
 * workspace (docs/SCALE.md's index review). Happy path: the words find their conversations, and
 * words in a merged conversation find the one it was merged into. Failure path: a search the server
 * refuses shows its reason, and changing it brings the list back.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (db) => (await db.query<T>(text, values)).rows);

test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9254, hostPort: 9255, inboxViews: true });
  await sql(
    "INSERT INTO conversations(workspace_id,id,brand_id,token_hash,name,email,title,status,assigned,created_at,updated_at) SELECT 'demo','search-e2e-'||i,'default','','Customer','','Search fixture '||i,'open','',now(),now() FROM generate_series(1,3) i",
  );
  await sql("UPDATE conversations SET merged_into_id='search-e2e-1' WHERE workspace_id='demo' AND id='search-e2e-2'");
  const words: Record<string, string> = { 1: "Hello there", 2: "Zebracrossing refund please", 3: "Zebracrossing delivery late" };
  for (const [i, text] of Object.entries(words)) {
    await sql(
      "INSERT INTO conversation_parts(workspace_id,id,conversation_id,seq,kind,author_type,author_id,audience,channel,body) VALUES('demo',$1,$2,1,'customer_message','contact','k','public','messenger',$3)",
      [`search-e2e-part-${i}`, `search-e2e-${i}`, text],
    );
    await sql(
      "INSERT INTO conversation_search_documents(workspace_id,conversation_id,part_id,audience,document,revision) VALUES('demo',$1,$2,'public',to_tsvector('simple',$3),1)",
      [`search-e2e-${i}`, `search-e2e-part-${i}`, text],
    );
  }
});
test.afterAll(async () => {
  await relay?.close();
});

const titles = (page: import("@playwright/test").Page) =>
  page
    .getByTestId("virtual-conversations")
    .getByRole("button", { name: /Search fixture/ })
    .allInnerTexts()
    .then((all) => all.map((t) => t.match(/Search fixture \d/)?.[0]).sort());

test("searching a view finds conversations by their words, and by words merged into them", async ({ page }) => {
  await page.goto(relay.hostOrigin + "/agent");
  await expect(page.getByRole("status")).toHaveText("● Live");
  const all = page.getByRole("navigation", { name: "Inbox views" }).getByRole("button", { name: /^All/ });
  await expect(all).toBeVisible({ timeout: 15000 });
  await all.click();
  const search = page.getByLabel("Search within view");
  await search.fill("zebracrossing");
  // search-e2e-2 was merged into search-e2e-1: its words find search-e2e-1.
  await expect.poll(() => titles(page), { timeout: 15000 }).toEqual(["Search fixture 1", "Search fixture 3"]);
  await search.fill("zebracrossing delivery");
  await expect.poll(() => titles(page), { timeout: 15000 }).toEqual(["Search fixture 3"]);
  await search.fill("nothing matches this");
  // L2a: no matches says so, and clearing the search brings the view back.
  const none = page.getByRole("group", { name: "No conversations match" });
  await expect(none).toBeVisible();
  await none.getByRole("button", { name: "Clear search" }).click();
  await expect(search).toHaveValue("");
  await expect.poll(() => titles(page), { timeout: 15000 }).toContain("Search fixture 1");
});

test("a search the server refuses shows why, and changing it brings the list back", async ({ page }) => {
  await page.goto(relay.hostOrigin + "/agent");
  await expect(page.getByRole("status")).toHaveText("● Live");
  const all = page.getByRole("navigation", { name: "Inbox views" }).getByRole("button", { name: /^All/ });
  await expect(all).toBeVisible({ timeout: 15000 });
  await all.click();
  const search = page.getByLabel("Search within view");
  await search.fill("x".repeat(301));
  const list = page.getByRole("region", { name: "Conversations" });
  await expect(list.getByRole("alert")).toHaveText("Search up to 300 characters.");
  await search.fill("zebracrossing");
  await expect.poll(() => titles(page), { timeout: 15000 }).toEqual(["Search fixture 1", "Search fixture 3"]);
  await expect(list.getByRole("alert")).toHaveCount(0);
});

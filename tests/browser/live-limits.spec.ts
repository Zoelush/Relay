import { test, expect, type Page } from "./test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * Live limits, S3b (docs/SCALE_STEP4.md, phase 17; decisions 17 and 21), end to end, with the
 * workspace's live customers capped at one.
 * Happy path: under the cap, a customer's messenger is live: a teammate's reply arrives at once and
 * nothing says live updates are paused.
 * Failure path: a second customer is over the cap: their messenger says live updates are paused
 * straight away (not after S1's ten seconds), shows no error, and the teammate's reply still arrives.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
// The first customer's window, opened here so it outlives the first test (./test closes a test's own).
let first: Page;
test.beforeAll(async ({ browser }) => {
  relay = await startLocalRelay({ apiPort: 9256, hostPort: 9257, liveCustomerCap: "1" });
  first = await (await browser.newContext()).newPage();
});
test.afterAll(async () => {
  await first?.context().close();
  await relay?.close();
});
const sql = async <T = any>(text: string, values: unknown[] = []) => (await tenant(relay.db.connect, "demo", (db) => db.query<T>(text, values))).rows;
const messengerFrame = async (page: Page) => {
  await expect.poll(() => page.frames().some((f) => f.url().includes("/messenger/frame.html")), { timeout: 15000 }).toBe(true);
  return page.frames().find((f) => f.url().includes("/messenger/frame.html"))!;
};
/** A customer opens the messenger and writes in; returns their frame and conversation. */
async function writeIn(page: Page, text: string) {
  await page.goto(relay.hostOrigin + "/");
  await page.getByRole("button", { name: "Open support", exact: true }).click();
  const frame = await messengerFrame(page);
  await frame.getByRole("button", { name: "Start a conversation" }).click();
  await frame.getByRole("textbox", { name: "Write your message" }).fill(text);
  await frame.getByRole("button", { name: "Send message" }).click();
  await expect(frame.getByRole("log", { name: "Messages" }).getByText(text)).toBeVisible();
  const id = (await sql<{ id: string }>("SELECT conversation_id AS id FROM conversation_parts WHERE workspace_id='demo' AND body=$1", [text]))[0].id;
  return { frame, id };
}
const reply = async (conversationId: string, text: string) => expect((await relay.agent({ action: "reply", conversationId, text })).status).toBe(200);
const paused = "Live updates paused, refreshing every few seconds";

// The second test needs the first customer still holding the one live place.
test.describe.configure({ mode: "serial" });
let one: { frame: Awaited<ReturnType<typeof messengerFrame>>; id: string };

test("under the cap: a customer's messenger is live, and nothing says it's paused", async () => {
  test.setTimeout(60_000);
  one = await writeIn(first, "First customer, live");
  await reply(one.id, "Live reply to the first");
  // Polling would take up to five seconds; live is at once.
  await expect(one.frame.getByRole("log", { name: "Messages" }).getByText("Live reply to the first")).toBeVisible({ timeout: 3000 });
  await expect(one.frame.getByText(paused)).toHaveCount(0);
});

test("over the cap: the next customer polls at once, sees no error, and still gets the reply; the first stays live", async ({ browser }) => {
  test.setTimeout(60_000);
  const second = await (await browser.newContext()).newPage();
  const started = Date.now();
  const two = await writeIn(second, "Second customer, over the cap");
  await expect(two.frame.getByText(paused)).toBeVisible({ timeout: 8000 });
  // S1 alone would wait ten seconds after the socket went down.
  expect(Date.now() - started).toBeLessThan(10_000);
  await expect(two.frame.getByRole("alert")).toHaveCount(0);
  await reply(two.id, "Reply that arrives by polling");
  await expect(two.frame.getByRole("log", { name: "Messages" }).getByText("Reply that arrives by polling")).toBeVisible({ timeout: 12000 });

  await reply(one.id, "Second live reply");
  await expect(one.frame.getByRole("log", { name: "Messages" }).getByText("Second live reply")).toBeVisible({ timeout: 3000 });
  await expect(one.frame.getByText(paused)).toHaveCount(0);
});

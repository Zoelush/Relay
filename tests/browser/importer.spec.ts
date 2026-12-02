import { test, expect } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * Importing from Intercom, I1 (docs/IMPORT_STEP1.md, phase 17), end to end against the local
 * relay's own Intercom stand-in (made-up data: 60 people, 8 companies, 12 conversations, 4 tickets, a help center, 6 articles and 3 macros; never a real Intercom).
 * Failure path: a wrong token is refused in words and nothing is connected. Happy path: connected,
 * a dry run writes nothing, an import brings the people in, and the counts add up; an imported
 * conversation (I2a) is in the inbox, still open, said to be imported, with its original replies and note.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9248, hostPort: 9249, inboxViews: true, aiAgent: false });
});
test.afterAll(async () => {
  await relay?.close();
});
const people = async () => (await tenant(relay.db.connect, "demo", (db) => db.query<{ n: number }>("SELECT count(*)::int AS n FROM import_map WHERE object_type='contact'"))).rows[0].n;

test("Intercom is connected, a dry run writes nothing, and an import brings the people across", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto(relay.hostOrigin + "/agent#settings/import");
  const connect = page.getByRole("form", { name: "Connect Intercom" });
  await expect(connect).toBeVisible({ timeout: 20000 });

  // A wrong token: refused in words, nothing connected.
  await connect.getByLabel("Access token").fill("not-the-right-token-at-all-0000");
  await connect.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByRole("alert")).toHaveText("Intercom refused the token (401). Connect again with a working access token.");
  await expect(connect).toBeVisible();

  // The right one.
  await connect.getByLabel("Where your Intercom workspace is hosted").selectOption("eu");
  await connect.getByLabel("Access token").fill("local-intercom-token-00000000");
  await connect.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByText(/Connected to Example Co \(Intercom\) \(Europe\) as owner@example\.test, with the token ending 0000/)).toBeVisible();

  // A dry run: counted, nothing written.
  await page.getByRole("button", { name: "Start a dry run" }).click();
  const dry = page.getByRole("region", { name: "Dry run · Finished" });
  await expect(dry).toBeVisible({ timeout: 60000 });
  await expect(dry.getByRole("row", { name: /^People/ })).toContainText("60");
  await expect(dry.getByRole("status")).toHaveText("Everything read is accounted for.");
  expect(await people()).toBe(0);

  // The import.
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const done = page.getByRole("region", { name: "Import · Finished" });
  await expect(done).toBeVisible({ timeout: 60000 });
  await expect(done.getByRole("row", { name: /^Companies/ })).toContainText("8");
  await expect(done.getByRole("status")).toHaveText("Everything read is accounted for.");
  expect(await people()).toBe(60);
  await expect(done.getByRole("row", { name: /^Conversations/ })).toContainText("12");
  // I2b: tickets (one of them a conversation Intercom converted) and files.
  await expect(done.getByRole("row", { name: /^Tickets/ })).toContainText("4");
  // Files: four from conversations and tickets, and (I3a) an article's image; read, added, matched, already, skipped, conflicts.
  await expect(done.getByRole("row", { name: /^Files/ }).getByRole("cell")).toHaveText(["10", "5", "0", "0", "5", "0"]);
  const tickets = await tenant(relay.db.connect, "demo", (db) => db.query<{ n: number }>("SELECT count(*)::int AS n FROM tickets t JOIN conversations c ON c.workspace_id=t.workspace_id AND c.id=t.conversation_id WHERE c.imported_from='intercom'"));
  expect(tickets.rows[0].n).toBe(4);
  // I3a: the help center, its articles and macros.
  await expect(done.getByRole("row", { name: /^Articles/ })).toContainText("6");
  await expect(done.getByRole("row", { name: /^Macros/ })).toContainText("3");
  // The demo's brand already has a help center: both of Intercom's join it (decision 18), so none is made.
  await expect(done.getByRole("row", { name: /^Help centers/ }).getByRole("cell")).toHaveText(["2", "0", "2", "0", "0", "2"]);

  // I2a: an imported conversation in the inbox, still open, its history by its original authors.
  await page.goto(relay.hostOrigin + "/agent");
  await page.getByRole("button", { name: /Where is my order 1001\?/ }).first().click({ timeout: 20000 });
  await expect(page.getByText("Imported from Intercom")).toBeVisible();
  const timeline = page.getByRole("region", { name: "Conversation timeline" });
  await expect(timeline).toContainText("Thanks for writing in about order 1001.");
  await expect(timeline).toContainText("Owner Admin");
  await expect(timeline).toContainText("Checked the order: it shipped.");
  await expect(page.getByTestId("conversation-state")).toContainText("open");
});

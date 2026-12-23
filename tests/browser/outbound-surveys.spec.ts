import { readFile } from "node:fs/promises";
import { test, expect, type Page } from "./test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";
import { parseCsv } from "../../lib/csv";

/**
 * Surveys (phase 13, O6b; docs/OUTBOUND_STEP9.md), end to end with the demo's seed: a live NPS
 * survey for signed-in users on pages with "survey" in their address, and one after a conversation
 * closes. Happy path: Grace is shown the card, which takes no focus and stays from page to page;
 * she answers, a branch skips a question, and the editor shows the score and exports the answers; a
 * conversation she wrote is closed while she has it open, she rates it there, and it's the
 * conversation's rating. Failure path: an answer that can't be saved says so and can be tried
 * again; closed, the card doesn't come back; a visitor outside the audience never sees it; a survey
 * that can't go live says why, and a branch whose question moved asks for another.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9360, hostPort: 9361, inboxViews: true, aiAgent: false, examplePeople: true, exampleOutbound: true, exampleSurveys: true });
});
test.afterAll(async () => {
  await relay?.close();
});
const sql = <T = any>(text: string, values: unknown[] = []) => tenant(relay.db.connect, "demo", async (db) => (await db.query<T>(text, values)).rows);
const framed = async (page: Page, file: "frame" | "survey") => {
  await expect.poll(() => page.frames().some((f) => f.url().includes(`/messenger/${file}.html`)), { timeout: 15000 }).toBe(true);
  return page.frames().find((f) => f.url().includes(`/messenger/${file}.html`))!;
};
const cardShown = (page: Page) => page.frames().some((f) => f.url().includes("/messenger/survey.html"));
const answered = (page: Page) => page.waitForResponse((r) => r.url().endsWith("/v1/messenger/survey-answer"));

test("the card: shown without taking focus, kept from page to page, a branch taken; the results and the CSV", async ({ browser, page }) => {
  const site = await (await browser.newContext()).newPage();
  await site.goto(relay.hostOrigin + "/survey?user=grace-demo");
  let card = await framed(site, "survey");
  await expect(card.getByRole("heading", { name: "How likely are you to recommend us to a friend?" })).toBeVisible({ timeout: 15000 });
  await expect(card.getByText("How are we doing?")).toBeVisible();
  expect(await site.evaluate(() => document.activeElement?.tagName)).toBe("BODY");
  expect(site.frames().some((f) => f.url().includes("/messenger/frame.html")), "the messenger stays closed").toBe(false);
  await expect(card.getByRole("button", { name: "0 out of 10, Not likely" })).toBeVisible();
  // 7: the next question, focused for a keyboard or screen reader.
  await card.getByRole("button", { name: "7 out of 10" }).click();
  const why = card.getByRole("heading", { name: "What should we improve?" });
  await expect(why).toBeFocused();
  // Another page: she carries on where she was. Off the survey's pages it isn't shown.
  await site.goto(relay.hostOrigin + "/?user=grace-demo");
  await site.waitForResponse((r) => r.url().endsWith("/v1/messenger/due"));
  expect(cardShown(site)).toBe(false);
  await site.goto(relay.hostOrigin + "/survey/2?user=grace-demo");
  card = await framed(site, "survey");
  await expect(card.getByRole("heading", { name: "What should we improve?" })).toBeVisible({ timeout: 15000 });
  const next = card.getByRole("button", { name: "Next" });
  await expect(next).toBeDisabled();
  await card.getByRole("checkbox", { name: "Speed" }).check();
  await card.getByRole("checkbox", { name: "Price" }).check();
  await next.click();
  await card.getByRole("textbox", { name: "What do you like most?" }).fill("=The people");
  await next.click();
  await expect(card.getByRole("heading", { name: "Thanks for telling us. We read every answer." })).toBeFocused();
  await card.getByRole("button", { name: "Close survey" }).click();
  await expect.poll(() => cardShown(site)).toBe(false);
  await site.reload();
  await site.waitForResponse((r) => r.url().endsWith("/v1/messenger/due"));
  expect(cardShown(site), "finished: not shown again").toBe(false);

  // Its page: the numbers, each question's answers, and the CSV with the formula made safe.
  await page.goto(relay.hostOrigin + "/agent#outbound/m/survey-nps");
  const numbers = page.getByRole("table", { name: "Message numbers" });
  await expect(numbers.getByRole("row", { name: /^Completed 1 \(100%\)$/ })).toBeVisible({ timeout: 15000 });
  const results = page.getByRole("region", { name: "Results" });
  await expect(results.getByLabel("NPS score")).toHaveText("0");
  await expect(results.getByRole("row", { name: "Speed 1 (100%)" })).toBeVisible();
  await expect(results.getByRole("row", { name: "Support 0 (0%)" })).toBeVisible();
  // A bar only where someone answered: her 7, Speed and Price.
  await expect(results.locator(".pg-survey-bar span")).toHaveCount(3);
  // The editor scrolls inside the app; the page itself never does.
  expect(await page.evaluate(() => document.scrollingElement!.scrollHeight - innerHeight)).toBeLessThanOrEqual(0);
  await expect(results.getByText("=The people")).toBeVisible();
  const download = page.waitForEvent("download");
  await results.getByRole("button", { name: "Export CSV" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("survey-would-you-recommend-us-responses.csv");
  const [header, row] = parseCsv(await readFile((await file.path())!, "utf8"));
  expect(header.slice(-3)).toEqual(["How likely are you to recommend us to a friend?", "What should we improve?", "What do you like most?"]);
  expect(row.slice(-3)).toEqual(["7", "Speed; Price", "'=The people"]);
  await expect(results.getByText("1 response downloaded.")).toBeVisible();
});

test("after a conversation closes: asked inside it, and the first answer is its rating", async ({ browser, page }) => {
  const site = await (await browser.newContext()).newPage();
  await site.goto(relay.hostOrigin + "/?user=ada-demo");
  await site.getByRole("button", { name: "Open support" }).click();
  const frame = await framed(site, "frame");
  await frame.getByRole("navigation").getByRole("button", { name: "Messages" }).click();
  await frame.locator("#first-message").fill("My survey order never came");
  await frame.getByRole("button", { name: "Send" }).click();
  await expect(frame.getByRole("log").getByText("My survey order never came")).toBeVisible({ timeout: 15000 });
  const [{ id }] = await sql<{ id: string }>("SELECT conversation_id AS id FROM conversation_parts WHERE body='My survey order never came'");
  await expect(frame.getByTestId("survey")).toHaveCount(0);

  // A teammate closes it while she's looking: she's asked there and then.
  await page.goto(relay.hostOrigin + "/agent#conversation/" + id);
  await expect(page.getByText("My survey order never came").first()).toBeVisible({ timeout: 15000 });
  const closed = await page.evaluate(
    (conversationId) =>
      fetch("/api/agent/command", { method: "POST", headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: JSON.stringify({ action: "close", conversationId }) }).then((r) => r.status),
    id,
  );
  expect(closed).toBe(200);
  const survey = frame.getByTestId("survey");
  await expect(survey.getByRole("heading", { name: "How was the help you got?" })).toBeVisible({ timeout: 15000 });
  await survey.getByRole("button", { name: "2 out of 5" }).click();
  await expect(survey.getByRole("heading", { name: "What could we have done better?" })).toBeFocused();
  expect((await sql("SELECT rating,status FROM conversations WHERE id=$1", [id]))[0]).toEqual({ rating: 2, status: "closed" });
  await survey.getByRole("button", { name: "Skip" }).click();
  await expect(survey.getByRole("heading", { name: "Thanks. That helps us get better." })).toBeVisible();
  // Seen again later: answered, so it isn't asked again.
  await site.reload();
  await site.getByRole("button", { name: "Open support" }).click();
  const again = await framed(site, "frame");
  await again.getByRole("navigation").getByRole("button", { name: "Messages" }).click();
  const asked = site.waitForResponse((r) => r.url().includes("/v1/messenger/survey?conversation="));
  await again.getByRole("button", { name: /My survey order/ }).first().click();
  expect((await (await asked).json()).survey).toBeNull();
});

test("an answer that isn't saved can be tried again; closed for good; who isn't asked; what stops one going live", async ({ browser, page }) => {
  const site = await (await browser.newContext()).newPage();
  await site.goto(relay.hostOrigin + "/survey?user=jo");
  const card = await framed(site, "survey");
  await site.route("**/v1/messenger/survey-answer", (r) => r.abort(), { times: 1 });
  await card.getByRole("button", { name: "9 out of 10" }).click({ timeout: 15000 });
  await expect(card.getByRole("alert")).toBeVisible();
  await expect(card.getByRole("heading", { name: "How likely are you to recommend us to a friend?" })).toBeVisible();
  const saved = answered(site);
  await card.getByRole("button", { name: "9 out of 10" }).click();
  expect((await saved).status()).toBe(200);
  await expect(card.getByRole("heading", { name: "What do you like most?" })).toBeVisible();
  // While the messenger is open the card waits out of sight, then comes back; closed, it doesn't.
  await site.getByRole("button", { name: "Open support" }).click();
  await expect(card.getByRole("heading", { name: "What do you like most?" })).toBeHidden();
  await (await framed(site, "frame")).getByRole("button", { name: "Close support" }).click();
  await expect(card.getByRole("heading", { name: "What do you like most?" })).toBeVisible();
  await card.getByRole("button", { name: "Close survey" }).click();
  await expect.poll(() => cardShown(site)).toBe(false);
  // Kept though its frame has gone (the request outlives it).
  await expect.poll(async () => (await sql("SELECT count(*)::int AS n FROM outbound_entries WHERE message_id='survey-nps' AND dismissed_at IS NOT NULL"))[0].n).toBe(1);
  await site.goto(relay.hostOrigin + "/survey/2?user=jo");
  await site.waitForResponse((r) => r.url().endsWith("/v1/messenger/due"));
  expect(cardShown(site)).toBe(false);
  // A visitor isn't in "All users".
  const visitor = await (await browser.newContext()).newPage();
  const due = visitor.waitForResponse((r) => r.url().endsWith("/v1/messenger/due"), { timeout: 15000 });
  await visitor.goto(relay.hostOrigin + "/survey");
  expect((await (await due).json()).surveys).toEqual([]);

  // A new one, from the list: what stops it, then a branch, tried in the editor.
  await page.goto(relay.hostOrigin + "/agent#outbound");
  await page.getByRole("button", { name: "New message" }).click();
  const form = page.getByRole("form", { name: "New message" });
  await form.getByLabel("Title").fill("Onboarding survey");
  await form.getByLabel("Type").selectOption("survey");
  await form.getByRole("button", { name: "Create" }).click();
  const problems = page.getByRole("list", { name: "What stops it going live" });
  await expect(problems.getByText("Add a question.")).toBeVisible({ timeout: 15000 });
  await expect(page.getByRole("region", { name: "A/B test" })).toHaveCount(0);
  await page.getByLabel("Survey title").fill("Getting started");
  const add = page.getByRole("group", { name: "Add a question" });
  await add.getByRole("button", { name: "Rating, 1 to 5" }).click();
  await add.getByRole("button", { name: "Dropdown" }).click();
  await add.getByRole("button", { name: "Free text" }).click();
  await page.getByLabel("Question 1: text").fill("How easy was it?");
  await page.getByLabel("Question 2: text").fill("Which part was hard?");
  await page.getByLabel("Question 2: option 1").fill("Signing up");
  await page.getByLabel("Question 2: option 2").fill("Importing");
  await page.getByLabel("Question 3: text").fill("Anything else?");
  const first = page.getByRole("group", { name: "Question 1", exact: true });
  await first.getByRole("button", { name: "Add a rule" }).click();
  await page.getByLabel("Question 1, rule 1: when").selectOption("at_least");
  await page.getByLabel("Question 1, rule 1: go to").selectOption({ label: "3. Anything else?" });
  await page.getByRole("button", { name: "Try it" }).click();
  const tryIt = page.getByRole("region", { name: "Try it" });
  await tryIt.getByRole("button", { name: "5 out of 5" }).click();
  await expect(tryIt.getByRole("heading", { name: "Anything else?" })).toBeFocused();
  await tryIt.getByRole("button", { name: "Start again" }).click();
  await tryIt.getByRole("button", { name: "1 out of 5" }).click();
  await expect(tryIt.getByRole("heading", { name: "Which part was hard?" })).toBeVisible();
  // The third question moved first: the rule has nowhere later to go, and says so.
  await page.getByRole("button", { name: "Move question 3 up" }).click();
  await page.getByRole("button", { name: "Move question 2 up" }).click();
  await expect(page.getByLabel("Question 2, rule 1: go to")).toHaveValue("");
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(problems.getByText("Question 2, rule 1: go to a later question, or to the end.")).toBeVisible();
  await expect(page.getByLabel("Message state")).toHaveText("Draft");
  await page.getByLabel("Question 2, rule 1: go to").selectOption("end");
  await page.getByLabel("Subscription type").selectOption({ index: 1 });
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByLabel("Message state")).toHaveText("Live");
  // After a close, it must start with the rating.
  await page.getByRole("region", { name: "Delivery" }).getByRole("combobox").first().selectOption("close");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(problems.getByText(/^A survey after a conversation closes starts with a rating/)).toBeVisible();
});

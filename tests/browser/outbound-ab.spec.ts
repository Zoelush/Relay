import { test, expect, type Browser } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * Outbound A/B tests (phase 13, O5; docs/OUTBOUND_STEP7.md), with the demo's seeded banner draft
 * and its test: a manager sees both versions and the size each needs, and sets it live; customers
 * each see one version (both are seen), the readout counts them and says nothing yet; the manager
 * sends only B, and the next customer sees B. A test without a goal can't go live, too small a
 * difference says how many people it would need, and a running test's goal can't change.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9346, hostPort: 9347, inboxViews: true, aiAgent: false, examplePeople: true, exampleOutbound: true, exampleAbTest: true });
});
test.afterAll(async () => {
  await relay?.close();
});
const A = "New: share any report with your team.";
const B = "Your team can now see your reports: share one in a click.";
const variants = async (id: string) =>
  Object.fromEntries(
    (await tenant(relay.db.connect, "demo", (db) => db.query<{ variant: string; n: number }>("SELECT variant,count(*)::int AS n FROM outbound_entries WHERE message_id=$1 GROUP BY 1", [id]))).rows.map((r) => [r.variant, r.n]),
  );
/** A customer's visit, in a context of their own: the banner's text. */
const visit = async (browser: Browser, user: string) => {
  const context = await browser.newContext();
  try {
    const site = await context.newPage();
    await site.goto(relay.hostOrigin + "/?user=" + user);
    const bar = site.getByRole("region", { name: "Announcement" });
    await expect(bar).toBeVisible({ timeout: 15000 });
    return (await bar.innerText()).includes(B) ? "b" : (await bar.innerText()).includes(A) ? "a" : "neither";
  } finally {
    await context.close();
  }
};

test("an A/B test goes live; each customer sees one version; the readout waits; sending only B ends it", async ({ page, browser }) => {
  test.setTimeout(180_000);
  await page.goto(relay.hostOrigin + "/agent#outbound/m/reports-ab");
  await expect(page.getByLabel("Message state")).toHaveText("Draft");
  await expect(page.getByLabel("Banner text")).toHaveValue(A);
  await page.getByRole("radio", { name: "Version B" }).click();
  await expect(page.getByLabel("Banner text")).toHaveValue(B);
  await expect(page.getByLabel("Sample size")).toContainText("Each version needs 683 people");
  // A larger difference to find: fewer people.
  await page.getByLabel("Smallest difference to find (points)").fill("30");
  await expect(page.getByLabel("Sample size")).toContainText("Each version needs 29 people");
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByRole("status")).toHaveText("Published: it's live.");
  await expect(page.getByLabel("Message state")).toHaveText("Live");
  // Running: locked, and read out.
  await expect(page.getByLabel("Banner text")).toBeDisabled();
  await expect(page.getByLabel("Sample size")).toContainText("Running: its versions and goal stay as they are");
  await expect(page.getByLabel("A/B verdict")).toHaveText("Not enough data yet: 0 of 29 in A, 0 of 29 in B.");

  // Customers: each sees one version, until both have been seen.
  const seen: string[] = [];
  for (let i = 0; i < 12 && !(seen.includes("a") && seen.includes("b")); i++) seen.push(await visit(browser, `ab-visitor-${i}`));
  expect(seen).not.toContain("neither");
  expect(new Set(seen)).toEqual(new Set(["a", "b"]));
  const counted = await variants("reports-ab");
  expect(counted).toEqual({ a: seen.filter((v) => v === "a").length, b: seen.filter((v) => v === "b").length });

  await page.reload();
  const numbers = page.getByRole("table", { name: "A/B test numbers" });
  await expect(numbers.getByRole("row", { name: /^A / })).toContainText(`A${counted.a}0 of 29`);
  await expect(numbers.getByRole("row", { name: /^B / })).toContainText(`B${counted.b}0 of 29`);
  await expect(page.getByLabel("A/B verdict")).toHaveText("Not enough data yet: 0 of 29 in A, 0 of 29 in B.", { timeout: 1000 });
  await expect(page.getByRole("table", { name: "Who it reached" })).toContainText(/Version 1 · [AB]/);

  // Only B from now: version 2, no test; the next customer sees B.
  await page.getByRole("button", { name: "Send only B" }).click();
  await expect(page.getByRole("status")).toHaveText("Only version B is sent from now. People already in keep theirs.");
  await expect(page.getByRole("list", { name: "Versions" })).toContainText("Version 2");
  await expect(page.getByRole("radio", { name: "Version B" })).toHaveCount(0);
  await expect(page.getByLabel("Banner text")).toHaveValue(B);
  await expect(page.getByLabel("Banner text")).toBeEnabled();
  await expect(page.getByRole("heading", { name: "A/B test (ended)" })).toBeVisible();
  expect(await visit(browser, "ab-visitor-late")).toBe("b");
  expect((await variants("reports-ab")).message).toBe(1);
});

test("a test without a goal stays a draft; too small a difference says how many it would need; a running test's goal stays", async ({ page }) => {
  // Its own draft (the seeded one may be live by now): the seeded test with no goal.
  await tenant(relay.db.connect, "demo", async (db) => {
    const seed = (await db.query<{ draft: Record<string, unknown> }>("SELECT draft FROM outbound_messages WHERE id='reports-ab'")).rows[0].draft;
    const draft = {
      ...seed,
      content: { text: A, position: "top", dismissible: true, action: null },
      test: { content: { text: B, position: "top", dismissible: true, action: null }, expectedPercent: 10, minPoints: 5 },
      goal: null,
    };
    await db.query(
      "INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,created_by,updated_by) VALUES('demo','ab-no-goal','banner','No goal yet','draft',$1,'owner','owner') ON CONFLICT (workspace_id,id) DO UPDATE SET draft=$1,state='draft',live_version=NULL",
      [JSON.stringify(draft)],
    );
  });
  await page.goto(relay.hostOrigin + "/agent#outbound/m/ab-no-goal");
  await expect(page.getByLabel("Message state")).toHaveText("Draft");
  const problems = page.getByRole("list", { name: "What stops it going live" });
  await expect(problems).toContainText("An A/B test needs a goal to decide it.");
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByRole("alert")).toHaveText("An A/B test needs a goal to decide it.");
  await expect(page.getByLabel("Message state")).toHaveText("Draft");

  // Too small a difference: the size it would need, and a refusal.
  await page.getByLabel("Goal event").selectOption("exported report");
  await page.getByLabel("Expected goal rate (%)").fill("40");
  await page.getByLabel("Smallest difference to find (points)").fill("0.1");
  await expect(page.getByLabel("Sample size")).toHaveText("That needs 3,769,024 people in each version: look for a larger difference.");
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByRole("alert")).toHaveText("A difference that small needs 3,769,024 people in each version: look for a larger one.");
  await expect(page.getByLabel("Message state")).toHaveText("Draft");
  // Version B the same as A.
  await page.getByLabel("Smallest difference to find (points)").fill("5");
  await page.getByRole("radio", { name: "Version B" }).click();
  await page.getByLabel("Banner text").fill(A);
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(problems).toContainText("Version B is the same as A: change it, or remove the test.");

  // Running, its goal can't change: refused in words, and the live version stays.
  await page.getByLabel("Banner text").fill(B + " Today.");
  await page.getByRole("button", { name: "Set live" }).click();
  await expect(page.getByRole("status")).toHaveText("Published: it's live.");
  await page.getByLabel("Within (days)").fill("30");
  await page.getByRole("button", { name: "Publish changes" }).click();
  await expect(page.getByRole("alert")).toHaveText("A running A/B test's versions and goal stay as they are: send only A or only B to change them.");
  await expect(page.getByRole("list", { name: "Versions" }).getByRole("listitem")).toHaveCount(1);
});

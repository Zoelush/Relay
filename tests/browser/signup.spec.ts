import { test, expect } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";

/**
 * Phase 17 L1b (docs/LAUNCH_STEP2.md), end to end. Ada signs up at relay.localhost/signup: the
 * address is suggested from her company's name and checked as she types; the bot check is the local
 * stand-in. The link is emailed; opened at northwind-traders.relay.localhost, she chooses her name and
 * password and lands in her new workspace. The first run asks its two questions, then "Get set up"
 * shows her five steps, none done. She hides the banner, and the checklist is still in her account menu.
 * Failure path: an address that's taken is refused as she types, and the used link can't be used again.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9272, hostPort: 9273, aiAgent: false });
});
test.afterAll(async () => {
  await relay?.close();
});
const PASSWORD = "a long, varied passphrase";
let link = "";

test("Ada signs up, confirms her email, and starts at her own address with a first run and a checklist", async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto("http://relay.localhost:9273/signup");
  const form = page.getByRole("region", { name: "Sign up" });
  await expect(form.getByRole("heading", { name: "Start your Relay workspace" })).toBeVisible();
  await form.getByLabel("Work email").fill("ada@northwind.example");
  await form.getByLabel("Company name").fill("Northwind Traders");
  await expect(form.getByLabel("Workspace address")).toHaveValue("northwind-traders");
  await expect(form.getByText("northwind-traders.relay.localhost:9273 is yours if you want it.")).toBeVisible();
  await form.getByRole("button", { name: "Email me a link" }).click();
  const sent = page.getByRole("region", { name: "Check your email" });
  await expect(sent).toContainText("ada@northwind.example");

  await expect.poll(() => relay.email.outbox.filter((m) => m.to === "ada@northwind.example").length, { timeout: 20000 }).toBe(1);
  const email = await relay.email.read(relay.email.outbox.find((m) => m.to === "ada@northwind.example")!);
  expect(email.subject).toBe("Confirm your email to start Northwind Traders on Relay");
  link = /http:\/\/northwind-traders\.relay\.localhost:9273\/welcome#relay_sup_[A-Za-z0-9]{40}/.exec(email.text)![0];

  await page.goto(link);
  const welcome = page.getByRole("region", { name: "Start your workspace" });
  await expect(welcome.getByRole("heading", { name: "Start Northwind Traders" })).toBeVisible();
  await welcome.getByLabel("Your name").fill("Ada Lovelace");
  await welcome.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await welcome.getByLabel("Password again").fill(PASSWORD);
  await welcome.getByRole("button", { name: "Start my workspace" }).click();

  // The first run, over the new workspace.
  const first = page.getByRole("dialog", { name: "Welcome to Relay" });
  await expect(first).toBeVisible({ timeout: 15000 });
  expect(new URL(page.url()).host).toBe("northwind-traders.relay.localhost:9273");
  await expect(first.getByLabel("What should we call your workspace?")).toHaveValue("Northwind Traders");
  await first.getByLabel("What should we call your workspace?").fill("Northwind Support");
  await first.getByLabel("Your website (optional)").fill("https://northwind.example");
  await first.getByRole("button", { name: "Continue" }).click();

  // Then "Get set up": five steps, each ticked only by the real thing.
  const setup = page.getByRole("dialog", { name: "Get set up" });
  await expect(setup).toBeVisible();
  await expect(setup.getByRole("status")).toHaveText("0 of 5 done. Each step ticks itself once it's really done.");
  await expect(setup.getByRole("listitem")).toHaveText([/Install the messenger/, /Invite a teammate/, /Connect your support email/, /Add help content/, /Turn on Zoe/]);
  await setup.getByRole("button", { name: "Close" }).click();

  const banner = page.getByRole("region", { name: "Get set up" });
  await expect(banner).toContainText("Get set up: 0 of 5 done");
  await banner.getByRole("button", { name: "Hide the checklist from my inbox" }).click();
  await expect(banner).toHaveCount(0);
  await page.getByRole("button", { name: /^Account: Ada Lovelace/ }).click();
  await expect(page.getByRole("dialog").first()).toContainText("Northwind Support");
  await page.getByRole("button", { name: "Get set up" }).click();
  await expect(page.getByRole("dialog", { name: "Get set up" }).getByRole("button", { name: "Show in my inbox" })).toBeVisible();
});

test("an address that's taken is refused as it's typed, and a used link can't be used again", async ({ browser }) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto("http://relay.localhost:9273/signup");
  const form = page.getByRole("region", { name: "Sign up" });
  await form.getByLabel("Company name").fill("Demo");
  await form.getByLabel("Workspace address").fill("demo");
  await expect(form.getByText("That address is taken. Choose another.")).toBeVisible();
  await form.getByLabel("Workspace address").fill("api");
  await expect(form.getByText("That address is kept by Relay. Choose another.")).toBeVisible();
  await form.getByLabel("Work email").fill("bo@demo.example");
  await form.getByRole("button", { name: "Email me a link" }).click();
  await expect(form.getByRole("alert")).toHaveText("That address is kept by Relay. Choose another.");

  test.skip(!link, "needs the first test's link");
  const used = await (await browser.newContext()).newPage();
  await used.goto(link);
  await expect(used.getByRole("region", { name: "Start your workspace" }).getByRole("alert")).toHaveText("This link isn't valid any more. Start again at sign-up.");
});

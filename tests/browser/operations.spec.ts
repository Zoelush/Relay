import { test, expect, type Page } from "@playwright/test";
import { createServer, type Server } from "node:http";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";
import { OPS_TENANT } from "../../server/ops";

/**
 * Phase 17 O2 (docs/OBSERVABILITY_PLAN.md, decisions 9 to 12; docs/OBSERVABILITY_STEP2.md), end to
 * end. Happy path: a webhook's receiver is down when a customer writes in; the sweep's rollup and
 * check open a webhook alert for the workspace and email the on-call address; Rae (on the staff list)
 * signs in at /ops through the stand-in provider and sees the alert, the objectives with the requests
 * just made, and the signals; signing out ends the session. Failure path: someone off the staff list,
 * and someone who cancels at the provider, are refused in words and shown nothing.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
let receiver: Server;
let port = 0;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  receiver = createServer((_req, res) => {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end("receiver is down");
  });
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
  port = (receiver.address() as { port: number }).port;
  relay = await startLocalRelay({
    apiPort: 9260,
    hostPort: 9261,
    idpPort: 9262,
    aiAgent: false,
    inboxViews: true,
    webhooks: { policy: { allowHosts: [`127.0.0.1:${port}`] } },
    ops: { minimumVolume: 1, everyMs: 1000 },
  });
});
test.afterAll(async () => {
  await relay?.close();
  receiver?.close();
});
const staffSignIn = async (page: Page, person: RegExp | "cancel") => {
  await page.goto(relay.apiOrigin + "/ops");
  await page.getByRole("link", { name: "Sign in with your Relay staff account" }).click();
  if (person === "cancel") await page.getByRole("link", { name: "Cancel" }).click();
  else await page.getByRole("navigation", { name: "People" }).getByRole("link", { name: person }).click();
};

test("a failing webhook opens an alert that's emailed to on-call, and staff see it with the objectives at /ops", async ({ page, browser }) => {
  // A webhook whose receiver is down, made in Settings.
  await page.goto(relay.hostOrigin + "/agent#settings/webhooks");
  const form = page.locator("section", { hasText: "New webhook" }).last();
  await form.getByLabel("Address").fill(`http://127.0.0.1:${port}/relay`);
  await form.getByRole("checkbox", { name: "conversation.customer_replied" }).check();
  await form.getByRole("button", { name: "Create webhook" }).click();
  await expect(page.getByLabel("Your webhook secret")).toContainText("whsec_", { timeout: 15000 });

  // A customer writes in.
  const site = await (await browser.newContext()).newPage();
  await site.goto(relay.hostOrigin + "/");
  await site.getByRole("button", { name: "Open support", exact: true }).click();
  await expect.poll(() => site.frames().some((f) => f.url().includes("/messenger/frame.html")), { timeout: 15000 }).toBe(true);
  const frame = site.frames().find((f) => f.url().includes("/messenger/frame.html"))!;
  await frame.getByRole("button", { name: "Start a conversation" }).click();
  await frame.getByRole("textbox", { name: "Write your message" }).fill("Is my order on its way?");
  await frame.getByRole("button", { name: "Send message" }).click();

  // The sweep rolls the failed attempt up, the check opens an alert, and on-call is emailed.
  const alerts = () =>
    tenant(relay.db.connect, OPS_TENANT, async (db) => (await db.query<{ rule: string; subject: string }>("SELECT rule,subject FROM ops_alerts WHERE resolved_at IS NULL")).rows);
  await expect.poll(alerts, { timeout: 45000 }).toContainEqual({ rule: "webhook_failures", subject: "demo" });
  type Sent = { to: string; subject: string; text: string };
  const mail = async () => ((await (await fetch(relay.apiOrigin + "/dev/outbox")).json()) as { sent: Sent[] }).sent;
  await expect.poll(async () => (await mail()).find((m) => m.to === "oncall@relay-staff.test")?.subject, { timeout: 30000 }).toBe("Warning: Webhooks failing in workspace demo: 100%");
  const email = (await mail()).find((m) => m.to === "oncall@relay-staff.test")!;
  expect(email.text).toContain("webhook attempts in workspace demo failed in the last 15 minutes");
  expect(email.text).not.toContain("Is my order on its way?");

  // Rae signs in at /ops and sees it, with the objectives and the signals.
  const staff = await (await browser.newContext()).newPage();
  await staffSignIn(staff, /Rae Support/);
  await expect(staff).toHaveURL(relay.apiOrigin + "/ops");
  await expect(staff.getByRole("heading", { name: "Relay operations" })).toBeVisible();
  await expect(staff.getByText("Signed in as rae@relay-staff.test")).toBeVisible();
  const open = staff.getByRole("region", { name: "Open alerts" });
  await expect(open).toContainText("Webhooks failing in workspace demo");
  await expect(open).toContainText("Warning");
  const objectives = staff.getByRole("table", { name: "Service objectives" });
  await expect(objectives.getByRole("row", { name: /The messenger and the inbox available/ })).toContainText(/\d+ events?,/);
  await expect(objectives.getByRole("row", { name: /A customer's message accepted/ })).toContainText(/\d+ events?,/);
  const signals = staff.getByRole("region", { name: "Signals, last 15 minutes" });
  await expect(signals).toContainText(/Webhook attempts\s*\d+ of \d+ failed/);
  await expect(signals.getByRole("row", { name: /demo/ })).toBeVisible();
  // Never anyone's words.
  expect(await staff.content()).not.toContain("Is my order on its way?");
  await expect
    .poll(async () => (await tenant(relay.db.connect, OPS_TENANT, (db) => db.query("SELECT 1 FROM audit_events WHERE action='ops.viewed'"))).rows.length)
    .toBeGreaterThan(0);

  // Signing out ends the session: the page asks to sign in again.
  await staff.getByRole("button", { name: "Sign out" }).click();
  await expect(staff.getByRole("alert")).toHaveText("You're signed out.");
  await staff.goto(relay.apiOrigin + "/ops");
  await expect(staff.getByRole("link", { name: "Sign in with your Relay staff account" })).toBeVisible();
  await expect(staff.getByRole("region", { name: "Open alerts" })).toHaveCount(0);
});

test("someone off the staff list, or who cancels at the provider, is refused in words and shown nothing", async ({ browser }) => {
  const outsider = await (await browser.newContext()).newPage();
  await staffSignIn(outsider, /Sam Okafor/);
  await expect(outsider).toHaveURL(/\/ops\?error=OPS_NOT_STAFF$/);
  await expect(outsider.getByRole("alert")).toHaveText("That account isn't on Relay's staff list.");
  await expect(outsider.getByRole("heading", { name: "Service objectives" })).toHaveCount(0);
  await outsider.goto(relay.apiOrigin + "/ops");
  await expect(outsider.getByRole("region", { name: "Open alerts" })).toHaveCount(0);

  const cancelled = await (await browser.newContext()).newPage();
  await staffSignIn(cancelled, "cancel");
  await expect(cancelled.getByRole("alert")).toHaveText("Relay's identity provider didn't let you sign in.");
  await expect(cancelled.getByRole("heading", { name: "Service objectives" })).toHaveCount(0);

  const refusals = await tenant(relay.db.connect, OPS_TENANT, async (db) => (await db.query<{ reason: string }>("SELECT details->>'reason' AS reason FROM audit_events WHERE action='ops.sign_in_refused' ORDER BY seq")).rows);
  expect(refusals.map((r) => r.reason)).toEqual(["not_staff", "provider_error"]);
});

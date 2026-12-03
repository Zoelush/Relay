import { test, expect } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";
import { changeOutboundMessage } from "../../server/outbound";

/**
 * Priority lanes and backpressure, S2 (docs/SCALE_STEP2.md, phase 17; decisions 9 and 12), end to
 * end. Happy path: a manager lowers the launch pace in Settings › Outbound to 100 people a minute,
 * and a one-off to 250 people enters the first 100 and then waits for its next step, as paced.
 * Failure path: a pace beyond the ceiling is refused with the reason, and the saved one stays.
 * (The lanes themselves are measured under load in tests/postgres/lanes.test.ts.)
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9252, hostPort: 9253, inboxViews: true, aiAgent: false, examplePeople: true, exampleOutbound: true });
});
test.afterAll(async () => {
  await relay?.close();
});
const sql = async <T = any>(text: string, values: unknown[] = []) => (await tenant(relay.db.connect, "demo", (db) => db.query<T>(text, values))).rows;

test("a launch keeps to the pace set in Settings › Outbound", async ({ page }) => {
  await page.goto(relay.hostOrigin + "/agent#settings/outbound");
  const form = page.getByRole("form", { name: "Outbound limits" });
  const pace = form.getByLabel(/Launches reach at most \(people a minute, up to 6,000\)/);
  await expect(pace).toHaveValue("6000");
  await pace.fill("100");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status")).toHaveText("Limits saved.");
  expect((await sql("SELECT max_per_minute FROM outbound_settings"))[0].max_per_minute).toBe(100);

  // A one-off to everyone, with 250 more people to reach.
  await sql("INSERT INTO contacts(workspace_id,id,role,name,external_id,first_seen_at,last_seen_at) SELECT 'demo','pace-'||g,'user','Person '||g,'pace-'||g,now(),now() FROM generate_series(1,250) g");
  const total = (await sql<{ n: number }>("SELECT count(*)::int AS n FROM contacts"))[0].n;
  await tenant(relay.db.connect, "demo", async (db) => {
    const made = (await changeOutboundMessage(db, "demo", "local-owner", crypto.randomUUID(), { action: "create", type: "chat", title: "New plans" })) as { message: { id: string }; draft: Record<string, unknown> };
    await changeOutboundMessage(db, "demo", "local-owner", crypto.randomUUID(), {
      action: "save",
      id: made.message.id,
      definition: { ...made.draft, content: { text: "Our new plans are here.", senderId: "owner" }, subscriptionTypeId: "product-tips", delivery: { mode: "once" }, quietHours: false },
    });
    await changeOutboundMessage(db, "demo", "local-owner", crypto.randomUUID(), { action: "publish", id: made.message.id });
  });
  const launch = () => sql<{ state: string; entered: number | null; waits: boolean }>("SELECT state,(result->>'entered')::int AS entered,not_before>now() AS waits FROM jobs WHERE kind='outbound.launch'");
  // The first step: 100 people, then a minute before the next.
  await expect.poll(async () => (await launch())[0]?.entered ?? 0, { timeout: 20000 }).toBe(100);
  const [first] = await launch();
  expect([first.state, first.waits]).toEqual(["queued", true]);
  await page.waitForTimeout(5000);
  expect((await launch())[0].entered, "still waiting for its next step").toBe(100);
  // Once its time comes (brought forward here), it carries on.
  await sql("UPDATE jobs SET not_before=now() WHERE kind='outbound.launch'");
  await expect.poll(async () => (await launch())[0].entered, { timeout: 20000 }).toBe(200);
  expect(total).toBeGreaterThan(200);
});

test("a pace beyond the ceiling is refused, and the saved one stays", async ({ page }) => {
  await page.goto(relay.hostOrigin + "/agent#settings/outbound");
  const form = page.getByRole("form", { name: "Outbound limits" });
  const pace = form.getByLabel(/Launches reach at most/);
  // The browser keeps the field in range…
  await expect(pace).toHaveAttribute("max", "6000");
  await expect(pace).toHaveAttribute("min", "100");
  // …and the server refuses what gets past it, saying why.
  const refused = await page.evaluate(async () => {
    const r = await fetch("/api/agent/outbound-settings", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
      body: JSON.stringify({ capCount: 3, capDays: 7, quietStart: "21:00", quietEnd: "08:00", timezone: "Europe/London", maxPerMinute: 60000 }),
    });
    return { status: r.status, body: await r.json() };
  });
  expect(refused.status).toBe(400);
  expect(JSON.stringify(refused.body)).toContain("Launches reach 100 to 6,000 people a minute.");
  await page.reload();
  await expect(page.getByRole("form", { name: "Outbound limits" }).getByLabel(/Launches reach at most/)).toHaveValue("100");
});

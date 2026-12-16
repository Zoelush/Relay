import { test, expect, type Frame, type Page } from "@playwright/test";
import { startLocalRelay, HELP_WORKSPACE } from "../../scripts/local-relay";
import { tenant } from "../../server/db";

/**
 * Phase 17 L3b (docs/LAUNCH_STEP7.md; docs/LAUNCH_PLAN.md, decisions 30 to 33), end to end. Happy
 * path: the owner opens Help from the account menu; Relay's own messenger opens beside the inbox,
 * signed in as them; they write, Relay's team (in Relay's own workspace) sees who they are, their
 * workspace and role, and answers, and the answer arrives; they give Relay support access from the
 * panel, revoke it, and close it. Failure path: a teammate with no sign-in email is told why, with no
 * support access offered; when Relay's messenger is switched off, Help says so in Relay's words, and
 * "Try again" opens it once it's back.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1400, height: 950 } });
test.setTimeout(180_000);
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9310, hostPort: 9311, aiAgent: false, help: true });
  // The fixture's owner signs in without an email; Help needs one, as a Relay sign-in has.
  await sql("demo", "INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) VALUES('demo','owner','owner@demo.example','x') ON CONFLICT DO NOTHING");
});
test.afterAll(async () => {
  await relay?.close();
});
const sql = <T = any>(w: string, text: string, values: unknown[] = []) => tenant(relay.db.connect, w, async (x) => (await x.query<T>(text, values)).rows);
const openHelp = async (page: Page) => {
  await page.getByRole("button", { name: /^Account:/ }).click();
  await page.getByRole("dialog", { name: "Account" }).getByRole("button", { name: "Help" }).click();
  const panel = page.getByRole("dialog", { name: "Help from Relay" });
  await expect(panel).toBeVisible();
  return panel;
};
const messenger = async (page: Page): Promise<Frame> => {
  await expect.poll(() => page.frames().some((f) => f.url().includes("/messenger/frame.html")), { timeout: 20_000 }).toBe(true);
  return page.frames().find((f) => f.url().includes("/messenger/frame.html"))!;
};

test("Help opens Relay's own messenger signed in as the teammate, Relay's team answers knowing their workspace and role, and support access is given from it", async ({ page }) => {
  await page.goto(relay.hostOrigin + "/agent");
  const panel = await openHelp(page);
  // Beside the inbox, with no launcher bubble: the inbox is still there behind it.
  await expect(page.getByRole("navigation").first()).toBeVisible();
  const frame = await messenger(page);
  await frame.getByRole("button", { name: "Start a conversation" }).click();
  await frame.getByRole("textbox", { name: "Write your message" }).fill("How do I add a teammate?");
  await frame.getByRole("button", { name: "Send message" }).click();
  await expect(frame.locator(".message").filter({ hasText: "How do I add a teammate?" })).toHaveCount(1);

  // In Relay's own workspace: the conversation, from the teammate, with their workspace and role.
  const inbox = (await (await relay.agent(undefined, HELP_WORKSPACE)).json()) as any;
  const conversation = inbox.conversations.find((c: any) => c.title === "How do I add a teammate?");
  expect(conversation).toBeTruthy();
  const person = (
    await sql<{ id: string; name: string }>(
      HELP_WORKSPACE,
      `SELECT c.id,c.name FROM conversations v
       JOIN identity_contact_mappings m ON m.workspace_id=v.workspace_id AND m.identity_id=v.primary_identity_id
       JOIN contacts c ON c.workspace_id=m.workspace_id AND c.id=m.contact_id WHERE v.id=$1`,
      [conversation.id],
    )
  )[0];
  expect(person.name).toBe("Support teammate");
  const values = await sql<{ name: string; text_value: string }>(
    HELP_WORKSPACE,
    "SELECT d.name,v.text_value FROM contact_attribute_values v JOIN attribute_definitions d ON d.workspace_id=v.workspace_id AND d.id=v.attribute_id WHERE v.contact_id=$1 ORDER BY d.name",
    [person.id],
  );
  expect(values).toEqual([
    { name: "relay_role", text_value: "owner" },
    { name: "relay_workspace", text_value: "demo" },
  ]);
  // Their own workspace's people are untouched.
  expect(await sql("demo", "SELECT 1 FROM contacts WHERE external_id LIKE 'demo:%'")).toHaveLength(0);

  // Relay's team answers in its own inbox; the answer reaches the panel.
  expect((await relay.agent({ action: "reply", conversationId: conversation.id, text: "Settings, then Teammates, then Invite." }, HELP_WORKSPACE)).status).toBe(200);
  await expect(frame.getByText("Settings, then Teammates, then Invite.", { exact: true })).toBeVisible();

  // Support access, offered to the owner beside the messenger: given for 7 days, then revoked.
  const access = panel.getByRole("region", { name: "Support access" });
  await expect(access).toContainText("Relay support can't see this workspace.");
  await access.getByLabel("For").selectOption("7");
  await access.getByRole("button", { name: "Give access" }).click();
  await expect(access.getByRole("status")).toHaveText("Relay support can see this workspace, read-only, for 7 days.");
  await expect(access).toContainText("Support teammate gave access.");
  expect(await sql("demo", "SELECT 1 FROM support_grants WHERE revoked_at IS NULL AND expires_at>now()")).toHaveLength(1);
  // The same audit as Settings: a grant is an administrative change, recorded.
  expect((await sql<{ n: number }>("demo", "SELECT count(*)::int AS n FROM audit_events WHERE action LIKE 'support%'"))[0].n).toBeGreaterThan(0);
  await access.getByRole("button", { name: "Revoke access" }).click();
  await expect(access.getByRole("status")).toHaveText("Relay support's access was revoked, and anyone signed in was signed out.");
  expect(await sql("demo", "SELECT 1 FROM support_grants WHERE revoked_at IS NULL AND expires_at>now()")).toHaveLength(0);

  // The messenger's own close closes the panel (one close, not two), and it opens again on their history.
  await expect(panel.getByRole("button", { name: "Close help" })).toHaveCount(0);
  await frame.getByRole("button", { name: "Close support" }).click();
  await expect(panel).toBeHidden();
  await openHelp(page);
  const again = await messenger(page);
  await expect(again.getByText("Settings, then Teammates, then Invite.").or(again.getByText("How do I add a teammate?")).first()).toBeVisible();
});

test("Help says why it can't open: no sign-in email (and no support access for an agent), or Relay's messenger switched off until it's back", async ({ page }) => {
  // Grace (an agent) signs in without an email: Help says why, and offers no support access.
  await page.goto(relay.hostOrigin + "/agent?as=grace");
  let panel = await openHelp(page);
  await expect(panel.getByRole("alert")).toHaveText(
    "Help needs the email you sign in with. Sign in with your email and password, or single sign-on, to write to Relay's team.",
  );
  await expect(panel.getByRole("region", { name: "Support access" })).toHaveCount(0);
  await panel.getByRole("button", { name: "Close help" }).click();

  // Relay's messenger switched off: said in Relay's words, never "this workspace".
  await sql(HELP_WORKSPACE, "UPDATE workspace_features SET enabled=false WHERE name='messenger_v2'");
  await page.goto(relay.hostOrigin + "/agent");
  panel = await openHelp(page);
  await expect(panel.getByRole("alert")).toHaveText("Relay's help isn't available just now. Try again in a while.");
  await expect(page.locator("iframe[title=\"Relay's messenger\"]")).toHaveCount(0);
  // Back on, "Try again" opens it.
  await sql(HELP_WORKSPACE, "UPDATE workspace_features SET enabled=true WHERE name='messenger_v2'");
  await panel.getByRole("button", { name: "Try again" }).click();
  const frame = await messenger(page);
  await expect(frame.getByRole("button", { name: "Start a conversation" }).or(frame.getByRole("textbox", { name: "Write your message" })).first()).toBeVisible();
});

test("Help's panel is a drawer of its own, and Knowledge's Websites, AI index and Content health still fill the page", async ({ page }) => {
  // L4c2b found L3b's panel style on a class Knowledge's pages already used (and whose layout the help
  // center rebuild had removed): they drew as the drawer.
  await page.setViewportSize({ width: 1280, height: 800 });
  for (const [hash, selector] of [
    ["#knowledge/websites", ".pg-websites"],
    ["#knowledge/ai-index", ".pg-ai-index"],
    ["#knowledge/health", ".pg-health"],
  ] as const) {
    await page.goto(relay.hostOrigin + "/agent" + hash);
    const body = page.locator(selector).first();
    await expect(body).toBeVisible();
    const box = await body.evaluate((e) => ({ position: getComputedStyle(e).position, width: e.getBoundingClientRect().width, padding: getComputedStyle(e).paddingLeft, overflow: getComputedStyle(e).overflowY }));
    expect(box.position, hash).not.toBe("fixed");
    expect(box.width, hash).toBeGreaterThan(600);
    // Their own layout: padded, and scrolling within the page.
    expect(box.padding, hash).toBe("22px");
    expect(box.overflow, hash).toBe("auto");
    // And their bars are laid out in a row, not left to the browser.
    expect(await page.locator(".pg-knowledge-bar").first().evaluate((e) => getComputedStyle(e).display), hash).toBe("flex");
  }
  const panel = await openHelp(page);
  expect(await panel.evaluate((e) => getComputedStyle(e).position)).toBe("fixed");
});

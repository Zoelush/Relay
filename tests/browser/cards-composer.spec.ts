import { test, expect, type Page } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { tenant } from "../../server/db";
import { getIdentity } from "../../server/people";
import { command } from "../../server/conversations";
import { closeCopilot, copilotButton, copilotItem } from "./copilot-menu";

/**
 * Conversation cards, the conversation header, the composer and the details card
 * (docs/AGENT_CARDS_AND_COMPOSER.md).
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 900 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({
    apiPort: 8906,
    hostPort: 8907,
    inboxViews: true,
    // The AI agent (phase 08) would reply and become the cards' latest message.
    aiAgent: false,
  });
});
test.afterAll(async () => {
  await relay?.close();
});
const teammate = { type: "teammate" as const, principal: "local-owner" };
type Step = [string, Record<string, unknown>];
/** A conversation started by a named customer, then the teammate's steps; returns its id and parts. */
async function conversation(name: string, title: string, steps: Step[] = []) {
  return tenant(relay.db.connect, "demo", async (db) => {
    const identity = await getIdentity(
      db,
      "demo",
      "anonymous",
      "cards-" + name,
    );
    const { conversationId } = (await command(
      db,
      "demo",
      { type: "contact", identityId: identity.identityId, brandId: "default" },
      "cards-start-" + title,
      { action: "start", text: title },
    )) as { conversationId: string };
    // The list and header read the conversation's name; the details card reads the contact's.
    await db.query("UPDATE conversations SET name=$2 WHERE id=$1", [
      conversationId,
      name,
    ]);
    await db.query("UPDATE contacts SET name=$2 WHERE id=$1", [
      identity.contactId,
      name,
    ]);
    const parts: string[] = [];
    for (const [i, [action, extra]] of steps.entries()) {
      const r = (await command(db, "demo", teammate, `cards-${title}-${i}`, {
        action,
        conversationId,
        ...extra,
      })) as { partId?: string };
      parts.push(r.partId ?? "");
    }
    return { id: conversationId, parts };
  });
}
const list = (page: Page) => page.getByTestId("virtual-conversations");
const card = (page: Page, title: string) =>
  list(page).locator(".pg-card", { hasText: title });
async function open(page: Page) {
  await page.goto(relay.hostOrigin + "/agent");
  await expect(page.getByRole("status").filter({ hasText: "●" })).toHaveText(
    "● Live",
  );
  await page
    .getByRole("navigation", { name: "Inbox views" })
    .getByRole("button", { name: /^All/ })
    .click();
}

test("cards show who, when, the latest message and the assignee; the header, composer and details follow Intercom", async ({
  page,
}) => {
  // Room for the composer's whole layout: with the menu, list and details open, 1440 leaves the
  // conversation exactly THREAD_MIN, where copilot's buttons wrap Macros off Reply's row and Send
  // moves below the formatting (the 1280 test below covers that).
  await page.setViewportSize({ width: 1680, height: 900 });
  await conversation("Zack Jones", "How do I set up KYC verification?", [
    ["reply", { text: "Kindly provide your account email address." }],
    ["note", { text: "Kindly assist this trader with the KYC link." }],
    ["priority", { value: true }],
    ["assign", { teammateId: "owner" }],
  ]);
  await conversation("Isaiah Brooks", "What platforms do you offer?", [
    ["reply", { text: "Currently we only offer Tradovate." }],
  ]);
  await conversation("Maria Silva", "Payout request pending");
  await open(page);

  // Reaching the team, a conversation is titled by copilot's triage (phase 10 K4); the local stand-in
  // takes the customer's first message without its closing "?", so cards are found by that.
  // A note leads with "Note", your own reply with "You", a customer's message with nothing.
  const zack = card(page, "How do I set up KYC verification");
  await expect(zack).toBeVisible({ timeout: 15000 });
  await expect(zack.locator(".pg-avatar")).toHaveText("ZJ");
  await expect(zack).toContainText("Zack Jones");
  await expect(zack.locator(".pg-card-preview")).toHaveText(
    "Note: Kindly assist this trader with the KYC link.",
  );
  await expect(zack.locator("time")).toHaveText(/^(now|\d+m)$/);
  await expect(zack.locator(".pg-card-priority")).toBeVisible();
  await expect(zack.locator(".pg-card-assignee")).toHaveAttribute(
    "title",
    "Assigned to Support teammate",
  );
  await expect(
    card(page, "What platforms do you offer").locator(".pg-card-preview"),
  ).toHaveText("You: Currently we only offer Tradovate.");
  await expect(
    card(page, "Payout request pending").locator(".pg-card-preview"),
  ).toHaveText("Payout request pending");
  await expect(
    card(page, "Payout request pending").locator(".pg-card-assignee"),
  ).toHaveCount(0);
  // Cards are the virtual list's fixed height.
  expect((await zack.boundingBox())!.height).toBe(112);

  // The header: the customer's avatar, name and the conversation's title.
  await zack.click();
  const thread = page.getByRole("region", { name: "Conversation timeline" });
  const header = thread.locator(".pg-thread-who");
  await expect(header.locator(".pg-avatar")).toHaveText("ZJ");
  await expect(header).toContainText("Zack Jones");
  await expect(
    thread.getByRole("heading", { name: "How do I set up KYC verification" }),
  ).toBeVisible();

  // Bubbles: the customer's on the left, the team's on the right in a different colour.
  const log = page.getByRole("log", { name: "Messages" });
  const theirs = log.locator(".pg-bubble-row.customer .from-customer").first();
  const ours = log.locator(".pg-bubble-row.team .from-team").first();
  await expect(theirs).toContainText("How do I set up KYC verification?");
  await expect(ours).toContainText(
    "Kindly provide your account email address.",
  );
  await expect(log.locator(".pg-bubble-row.team .pg-note")).toContainText(
    "Kindly assist this trader",
  );
  const [left, right] = [await theirs.boundingBox(), await ours.boundingBox()];
  expect(left!.x).toBeLessThan(right!.x);
  expect(left!.x + left!.width).toBeLessThan(right!.x + right!.width);
  const background = (l: typeof ours) =>
    l.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await background(theirs)).not.toBe(await background(ours));

  // The composer: Reply and Internal note with Macros on top; formatting beside Send below.
  const composer = thread.locator("form.pg-composer");
  const reply = composer.getByRole("button", { name: "Reply", exact: true });
  const macros = composer.getByRole("button", { name: /^Macros/ });
  const formatting = composer.getByRole("toolbar", { name: "Formatting" });
  const sendButton = composer.getByRole("button", { name: "Send reply" });
  const editor = composer.getByRole("textbox", { name: "Reply message" });
  await expect(macros).toBeVisible();
  const [top, tools, sendBox, box] = await Promise.all([
    reply.boundingBox(),
    formatting.boundingBox(),
    sendButton.boundingBox(),
    editor.boundingBox(),
  ]);
  expect(Math.abs(top!.y - (await macros.boundingBox())!.y)).toBeLessThan(6);
  expect(tools!.y).toBeGreaterThan(box!.y + box!.height - 1);
  expect(
    Math.abs(tools!.y + tools!.height / 2 - (sendBox!.y + sendBox!.height / 2)),
  ).toBeLessThan(12);
  expect(tools!.x).toBeLessThan(sendBox!.x);
  // Macros opens the macro picker.
  await macros.click();
  await expect(page.getByRole("listbox", { name: "Macros" })).toBeVisible();
  await page.keyboard.press("Escape");

  // The details panel starts with a contact card.
  const details = page.getByRole("complementary", {
    name: "Conversation details",
  });
  await expect(details.locator(".pg-ctx-card")).toContainText("Zack Jones");
  await expect(details.locator(".pg-ctx-role")).toHaveText("Type: Visitor");
});

/** No box among `boxes` shares any area with `other`. */
function apart(
  boxes: { x: number; y: number; width: number; height: number }[],
  other: { x: number; y: number; width: number; height: number },
) {
  return boxes.every(
    (b) =>
      b.x + b.width <= other.x ||
      other.x + other.width <= b.x ||
      b.y + b.height <= other.y ||
      other.y + other.height <= b.y,
  );
}

test("at 1280 × 800 with the details panel open, the conversation keeps 440 pixels and Send never covers the formatting", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await conversation("Ada Laptop", "Where is my order?");
  await open(page);
  await card(page, "Where is my order?").click();

  const details = page.getByRole("complementary", { name: "Conversation details" });
  const thread = page.getByRole("region", { name: "Conversation timeline" });
  const menu = page.getByRole("complementary", { name: "Inbox menu" });
  await expect(details).toBeVisible();
  // The conversation keeps THREAD_MIN (agent/resize.tsx): the inbox menu gives way to the details
  // panel for the time being, peeking back from "Show menu" as a hidden menu does.
  await expect
    .poll(async () => (await thread.boundingBox())!.width)
    .toBeGreaterThanOrEqual(440);
  await expect(menu).toBeHidden();
  await page.getByRole("button", { name: "Show menu" }).hover();
  await expect(menu).toBeVisible();
  await page.mouse.move(900, 400);
  await expect(menu).toBeHidden();

  // Send sits beside the formatting buttons without covering any of them, in both modes; in a
  // narrow composer (about 360 pixels in a 700-pixel window) it moves below them.
  const composer = thread.locator("form.pg-composer");
  const tools = composer.getByRole("toolbar", { name: "Formatting" }).getByRole("button");
  const sendClear = async () => {
    for (const [mode, send] of [
      ["Internal note", "Add internal note"],
      ["Reply", "Send reply"],
    ]) {
      await composer.getByRole("button", { name: mode, exact: true }).click();
      const sendBox = (await composer.getByRole("button", { name: send }).boundingBox())!;
      const boxes = await tools.evaluateAll((els) =>
        els.map((el) => {
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        }),
      );
      expect(boxes.length).toBeGreaterThanOrEqual(9);
      expect(apart(boxes, sendBox), `${send} covers a formatting button`).toBe(true);
      // Every button is drawn inside the composer, none cut off at its edge.
      const frame = (await composer.boundingBox())!;
      for (const b of [...boxes, sendBox]) {
        expect(b.x).toBeGreaterThanOrEqual(frame.x);
        expect(b.x + b.width).toBeLessThanOrEqual(frame.x + frame.width);
      }
    }
  };
  await sendClear();
  await page.setViewportSize({ width: 700, height: 800 });
  await expect.poll(async () => (await composer.boundingBox())!.width).toBeLessThan(400);
  await sendClear();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(details).toBeVisible();

  // With the details panel closed, or in a wider window, there's room again and the menu is back:
  // the choice was never changed.
  await thread.getByRole("button", { name: "Details" }).click();
  await expect(details).toBeHidden();
  await expect(menu).toBeVisible();
  await thread.getByRole("button", { name: "Details" }).click();
  await expect(menu).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(menu).toBeVisible();
  await expect(details).toBeVisible();
  await expect
    .poll(async () => (await thread.boundingBox())!.width)
    .toBeGreaterThanOrEqual(440);
});

test("between 1,000 and 1,112 pixels the details panel gives way too, and Details shows it over the conversation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await conversation("Ada Narrow", "Can I change my address?");
  await open(page);
  await card(page, "Can I change my address?").click();

  const details = page.getByRole("complementary", { name: "Conversation details" });
  const thread = page.getByRole("region", { name: "Conversation timeline" });
  const toggle = thread.getByRole("button", { name: "Details", exact: true });
  await expect(details).toBeVisible();
  const saved = () => page.evaluate(() => localStorage.getItem("relay.sidebar"));
  const before = await saved();

  for (const width of [1050, 1001]) {
    await page.setViewportSize({ width, height: 800 });
    // With the menu put away and the list at its narrowest there's still no room: the details
    // panel gives way, and the conversation keeps THREAD_MIN.
    await expect(details).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect
      .poll(async () => (await thread.boundingBox())!.width)
      .toBeGreaterThanOrEqual(440);

    // Asked for, it lies over the conversation, which keeps its width; Escape or its close button
    // puts it away, and the teammate's choice to have it open is kept.
    await toggle.click();
    await expect(details).toBeVisible();
    await expect(details).toBeFocused();
    expect((await thread.boundingBox())!.width).toBeGreaterThanOrEqual(440);
    await page.keyboard.press("Escape");
    await expect(details).toBeHidden();
    await page.keyboard.press("i");
    await expect(details).toBeVisible();
    await details.getByRole("button", { name: "Hide conversation details" }).click();
    await expect(details).toBeHidden();
    expect(await saved()).toBe(before);
  }

  // With room again it's back beside the conversation, as the teammate left it.
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(details).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect
    .poll(async () => (await thread.boundingBox())!.width)
    .toBeGreaterThanOrEqual(440);
});

test("at 1440 × 900 with the conversation at its narrowest, the composer's top row takes two lines at most, with copilot in one menu", async ({
  page,
}) => {
  await conversation("Ada Rows", "Where did my parcel go?");
  await open(page);
  await card(page, "Where did my parcel go").click();
  const thread = page.getByRole("region", { name: "Conversation timeline" });
  const composer = thread.locator("form.pg-composer");
  await expect(page.getByRole("complementary", { name: "Conversation details" })).toBeVisible();
  // Menu, list and details all open: the conversation is at THREAD_MIN.
  await expect.poll(async () => Math.round((await thread.boundingBox())!.width)).toBe(440);

  // Every control in the row, by the line it sits on (centres within 12 pixels share a line).
  const centres = await composer.locator(".pg-modes > *").evaluateAll((els) =>
    els
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 0)
      .map((r) => r.y + r.height / 2),
  );
  const lines = centres
    .sort((a, b) => a - b)
    .reduce<number[]>((acc, y) => (acc.length && y - acc[acc.length - 1] < 12 ? acc : [...acc, y]), []);
  expect(lines.length, "the composer's top row wraps onto more than two lines").toBeLessThanOrEqual(2);

  // Macros and copilot's one menu are in the row, inside the composer; copilot's actions are in its menu.
  const frame = (await composer.boundingBox())!;
  for (const control of [composer.getByRole("button", { name: /^Macros/ }), copilotButton(page)]) {
    const box = (await control.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(frame.x);
    expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width);
  }
  for (const name of ["Suggest reply", "Ask copilot", "Summarize", "Similar conversations", "Writing help: Make shorter"])
    await expect(await copilotItem(page, name)).toBeVisible();
  await closeCopilot(page);
  await expect(page.getByRole("menu", { name: "Copilot" })).toHaveCount(0);
  await expect(copilotButton(page)).toBeFocused();
});

test("a deleted last message previews the one before it, and a conversation with no messages says so", async ({
  page,
}) => {
  const { id, parts } = await conversation("Ada Okafor", "Refund question", [
    ["reply", { text: "We can refund that today." }],
    ["note", { text: "Wrong customer, deleting this note." }],
  ]);
  await tenant(relay.db.connect, "demo", (db) =>
    command(db, "demo", teammate, "cards-delete-note", {
      action: "delete",
      conversationId: id,
      partId: parts[1],
    }),
  );
  await tenant(relay.db.connect, "demo", (db) =>
    db.query(
      "INSERT INTO conversations(workspace_id,id,brand_id,token_hash,name,email,title,status,assigned,created_at,updated_at) VALUES('demo','cards-empty','default','','Customer','','Imported without messages','open','',now(),now())",
    ),
  );
  await open(page);
  await expect(
    card(page, "Refund question").locator(".pg-card-preview"),
  ).toHaveText("You: We can refund that today.", { timeout: 15000 });
  await expect(card(page, "Refund question")).not.toContainText("deleting");
  await expect(
    card(page, "Imported without messages").locator(".pg-card-preview"),
  ).toHaveText("No messages yet");
});

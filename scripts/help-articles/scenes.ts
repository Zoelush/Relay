/**
 * The scenes behind the help articles' illustrations (docs/HELP_ARTICLES.md): each records one
 * clip or still from a local Relay with the dev command's examples. A scene's name is its file
 * in `media/` and what an article's image refers to.
 */
import type { Page } from "@playwright/test";
import type { Studio } from "./studio";
import { WORKSPACE_SCENES } from "./scenes-workspace";
import { CHANNEL_SCENES } from "./scenes-channels";
import { COPILOT_SCENES } from "./scenes-copilot";

export type Scene = {
  name: string;
  /** `origin` serves the agent app and the demo site; `api` serves the public help center. */
  run: (s: Studio, origin: string, api: string) => Promise<Buffer>;
};

const rail = (p: Page) => p.getByTestId("rail");
const railButton = (p: Page, name: string | RegExp) =>
  rail(p).getByRole("button", { name, exact: typeof name === "string" });
const card = (p: Page, text: string) => p.locator(".pg-card", { hasText: text }).first();

/** The inbox, settled, on "All" with the list loaded. */
async function inbox(s: Studio, origin: string, hash = "") {
  await s.go(origin + "/agent" + hash, 2500);
  const all = s.page
    .getByRole("navigation", { name: "Inbox views" })
    .getByRole("button", { name: /^All/ });
  if (await all.count()) await all.click();
  await s.page.waitForTimeout(800);
  await s.prepare();
}


/** A conversation open, with the details panel put away so the timeline and composer have room. */
async function conversation(s: Studio, origin: string, title: string, details = false) {
  await inbox(s, origin);
  await card(s.page, title).click();
  await s.page.waitForTimeout(1500);
  const toggle = s.page
    .getByRole("toolbar", { name: "Conversation actions" })
    .getByRole("button", { name: "Details" });
  const open = await s.page.getByRole("complementary", { name: "Conversation details" }).count();
  if (!!open !== details) await toggle.click();
  await s.page.waitForTimeout(500);
  await s.prepare();
}
const actions = (p: Page) => p.getByRole("toolbar", { name: "Conversation actions" });
const composer = (p: Page) => p.locator("form.pg-composer");

/** A Settings page by its address, settled. */
async function settings(s: Studio, origin: string, page: string) {
  await s.go(origin + "/agent#settings/" + page, 2500);
}

/** The Knowledge area, opened from the strip, on one of its pages. */
async function knowledge(s: Studio, origin: string, area = "Content") {
  await s.go(origin + "/agent", 2500);
  await railButton(s.page, "Knowledge").click();
  await s.page.waitForTimeout(900);
  if (area !== "Content") {
    await s.page.getByRole("button", { name: area, exact: true }).click();
    await s.page.waitForTimeout(2500);
  }
  await s.prepare();
}

/**
 * The local demo site, dressed as an ordinary product page. The dev command's page is
 * deliberately unfriendly (it proves the messenger survives hostile styles); for a picture its
 * stylesheet is set aside and a plain page drawn instead. The page's content security policy
 * refuses inline styles, so the new look goes in as a constructed stylesheet. The messenger
 * itself is untouched.
 */
async function demoSite(s: Studio, origin: string) {
  await s.page.addInitScript(() => {
    // The launcher's shadow root is closed; opened here only so Playwright can click it.
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      return attach.call(this, { ...init, mode: "open" });
    };
  });
  await s.go(origin + "/", 2500);
  await s.page.evaluate(() => {
    document.querySelectorAll("head style, head link[rel=stylesheet]").forEach((e) => e.remove());
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      body{margin:0;background:#f7f8fa;color:#1f2933;font:16px/1.6 system-ui,sans-serif}
      .site{max-width:560px;margin:0 0 0 72px;padding:48px 0}
      .logo{font-weight:700;font-size:20px;color:#0b7a57;margin-bottom:64px}
      .site h1{font-size:42px;line-height:1.15;margin:0 0 16px}
      .lead{font-size:18px;color:#52606d;margin:0 0 32px}
      .cta{display:flex;gap:16px}
      .cta span{padding:12px 22px;border-radius:10px;font-weight:600;border:1px solid #cbd2d9}
      .cta span:first-child{background:#0b7a57;border-color:#0b7a57;color:#fff}`);
    document.adoptedStyleSheets = [sheet];
    const article = document.querySelector("article");
    if (article) {
      article.className = "site";
      article.innerHTML =
        '<div class="logo">Your website</div>' +
        "<h1>The messenger sits on every page of your site.</h1>" +
        '<p class="lead">Customers open it from the corner, ask a question, and Zoe answers from your published articles.</p>' +
        '<div class="cta"><span>Get started</span><span>Pricing</span></div>';
    }
  });
  await s.page.waitForTimeout(300);
  await s.prepare();
}
const messengerFrame = (p: Page) => p.frameLocator('iframe[src*="/messenger/frame.html"]');

export const SCENES: Scene[] = [
  {
    name: "tour-overview",
    async run(s, origin) {
      await inbox(s, origin);
      await card(s.page, "Change my plan").click();
      await s.page.waitForTimeout(1500);
      await s.hideCursor();
      await s.markers([
        { target: rail(s.page), n: 1, place: "right" },
        { target: s.page.getByRole("complementary", { name: "Inbox menu" }), n: 2, place: "inside" },
        { target: s.page.getByRole("region", { name: "Conversations" }), n: 3, place: "inside" },
        { target: s.page.getByRole("region", { name: "Conversation timeline" }), n: 4, place: "inside" },
        { target: s.page.getByRole("complementary", { name: "Conversation details" }), n: 5, place: "inside" },
      ]);
      return s.still();
    },
  },
  {
    name: "tour-strip",
    async run(s, origin) {
      await inbox(s, origin);
      await s.snap(600);
      await s.caption("Point at the strip to see every area by name");
      await s.hover(railButton(s.page, /^Inbox/), 900);
      await s.wait(900);
      await s.moveTo(railButton(s.page, "Knowledge"));
      await s.wait(500);
      await s.caption("Pin it to keep it open");
      await s.click(rail(s.page).getByRole("button", { name: "Pin navigation" }));
      await s.moveTo({ x: 900, y: 420 });
      await s.wait(900);
      await s.caption(null);
      await s.click(rail(s.page).getByRole("button", { name: "Unpin navigation" }));
      await s.moveTo({ x: 900, y: 420 });
      await s.wait(1200);
      return s.clip();
    },
  },
  {
    name: "tour-open-conversation",
    async run(s, origin) {
      await inbox(s, origin);
      await s.snap(500);
      await s.click(card(s.page, "Change my plan"), { settle: 1500 });
      await s.wait(1200);
      await s.moveTo(s.page.getByRole("complementary", { name: "Conversation details" }));
      await s.wait(1200);
      return s.clip();
    },
  },
  {
    name: "inbox-reply",
    async run(s, origin) {
      await conversation(s, origin, "Where is my order?");
      await s.snap(500);
      await s.click(s.page.getByRole("textbox", { name: "Reply message" }));
      await s.type("Hi! Your order left our warehouse this morning. It should arrive by Thursday.");
      await s.click(composer(s.page).getByRole("button", { name: "Send reply" }), { settle: 1200 });
      await s.wait(1500);
      return s.clip();
    },
  },
  {
    name: "inbox-note-mention",
    async run(s, origin) {
      await conversation(s, origin, "Where is my order?");
      await s.snap(500);
      await s.click(composer(s.page).getByRole("button", { name: "Internal note", exact: true }));
      await s.click(s.page.getByRole("textbox", { name: "Internal note", exact: true }));
      await s.type("Courier says it's delayed. ");
      await s.type("@Gra", 1);
      await s.page.waitForTimeout(500);
      await s.snap(500);
      await s.page.keyboard.press("Enter");
      await s.snap(300);
      await s.type(" can you check with the warehouse?");
      await s.click(composer(s.page).getByRole("button", { name: "Add internal note" }), { settle: 1200 });
      await s.wait(1500);
      return s.clip();
    },
  },
  {
    name: "inbox-composer",
    async run(s, origin) {
      await conversation(s, origin, "Where is my order?");
      await s.hideCursor();
      const c = composer(s.page);
      await s.markers([
        { target: c.getByRole("button", { name: "Reply", exact: true }), n: 1, place: "top" },
        { target: c.getByRole("button", { name: "Internal note", exact: true }), n: 2, place: "top" },
        { target: c.getByRole("button", { name: "Side conversation" }), n: 3, place: "top" },
        // In a narrow composer Macros starts the top row's second line: its marker goes beside it.
        { target: c.getByRole("button", { name: /^Macros/ }), n: 4, place: "left" },
        { target: c.getByRole("toolbar").first(), n: 5, place: "left" },
        { target: c.getByRole("button", { name: "Send reply" }), n: 6, place: "left" },
      ]);
      return s.still();
    },
  },
  {
    name: "inbox-assign-priority",
    async run(s, origin) {
      await conversation(s, origin, "Change my plan");
      await s.snap(500);
      await s.caption("Take it yourself");
      await s.click(actions(s.page).getByRole("button", { name: "Assign to me" }), { settle: 900 });
      await s.wait(600);
      await s.caption("Flag it as priority");
      await s.click(actions(s.page).getByRole("button", { name: "Priority" }), { settle: 900 });
      await s.wait(900);
      await s.caption(null);
      await s.wait(600);
      return s.clip();
    },
  },
  {
    name: "inbox-snooze-close",
    async run(s, origin) {
      await conversation(s, origin, "Long history demo");
      await s.snap(500);
      await s.caption("Snooze it until it needs you again");
      await s.click(actions(s.page).getByRole("button", { name: "Snooze" }), { settle: 700 });
      await s.wait(900);
      await s.click(
        s.page.getByRole("dialog", { name: "Snooze conversation" }).getByRole("button", { name: /^Tomorrow/ }),
        { settle: 900 },
      );
      await s.wait(700);
      await s.caption("Or close it when it's done");
      await s.click(actions(s.page).getByRole("button", { name: /^(Close|Reopen)$/ }), { settle: 900 });
      await s.wait(900);
      await s.caption(null);
      await s.wait(500);
      return s.clip();
    },
  },
  {
    name: "inbox-shortcuts",
    async run(s, origin) {
      await inbox(s, origin);
      await railButton(s.page, "Shortcuts").click();
      await s.page.waitForTimeout(700);
      await s.hideCursor();
      return s.still();
    },
  },
  {
    name: "inbox-status-sort",
    async run(s, origin) {
      await inbox(s, origin);
      await s.snap(500);
      await s.click(s.page.getByRole("button", { name: /^Status:/ }), { settle: 500 });
      await s.wait(900);
      await s.click(s.page.getByRole("menu", { name: "Status" }).getByRole("menuitemradio", { name: /Snoozed/ }), { settle: 900 });
      await s.wait(700);
      await s.click(s.page.getByRole("button", { name: /^Status:/ }), { settle: 500 });
      await s.click(s.page.getByRole("menu", { name: "Status" }).getByRole("menuitemradio", { name: /^Open/ }), { settle: 900 });
      await s.click(s.page.getByRole("button", { name: /^Sort:/ }), { settle: 500 });
      await s.wait(900);
      await s.click(s.page.getByRole("menu", { name: "Sort by" }).getByRole("menuitemradio", { name: /Waiting since/ }), { settle: 900 });
      await s.wait(1200);
      return s.clip();
    },
  },
  {
    name: "inbox-new-view",
    async run(s, origin) {
      await inbox(s, origin);
      await s.snap(500);
      await s.click(s.page.getByRole("button", { name: "Create view" }), { settle: 700 });
      const dialog = s.page.getByRole("dialog", { name: "Edit inbox view" });
      await s.click(dialog.getByLabel("Name"));
      await s.type("Priority, unassigned");
      await dialog.getByLabel("Filter field").first().selectOption("priority");
      await s.wait(500);
      await s.click(dialog.getByRole("button", { name: "Save view" }), { settle: 1500 });
      await s.wait(1500);
      return s.clip();
    },
  },
  {
    name: "inbox-bulk",
    async run(s, origin) {
      await inbox(s, origin);
      await s.snap(500);
      const checks = s.page.locator(".pg-row-check");
      await s.click(checks.nth(0), { settle: 300 });
      await s.click(checks.nth(1), { settle: 500 });
      await s.wait(900);
      const bar = s.page.locator(".pg-bulk").first();
      await s.moveTo(bar);
      await s.wait(1200);
      return s.clip();
    },
  },
  {
    name: "macro-create",
    async run(s, origin) {
      await settings(s, origin, "macros");
      await s.snap(600);
      await s.click(s.page.getByRole("button", { name: "New macro" }), { settle: 700 });
      await s.click(s.page.getByLabel("Name", { exact: true }));
      await s.type("Delivery delayed");
      await s.click(s.page.getByRole("textbox", { name: "Macro text" }));
      await s.type("Sorry for the wait! Your parcel is running a day late, and should reach you tomorrow.", 4);
      await s.wait(600);
      await s.click(s.page.getByRole("button", { name: "Save macro" }), { settle: 1200 });
      await s.wait(1200);
      return s.clip();
    },
  },
  {
    name: "macro-apply",
    async run(s, origin) {
      await conversation(s, origin, "Where is my order?");
      await s.snap(500);
      await s.click(composer(s.page).getByRole("button", { name: /^Macros/ }), { settle: 700 });
      await s.wait(700);
      await s.click(s.page.getByRole("combobox", { name: "Search macros" }));
      await s.type("order", 2);
      await s.wait(500);
      await s.page.keyboard.press("Enter");
      await s.page.waitForTimeout(1200);
      await s.prepare();
      await s.wait(1500);
      return s.clip();
    },
  },
  {
    name: "settings-profile",
    async run(s, origin) {
      await inbox(s, origin);
      await s.snap(500);
      await s.click(railButton(s.page, "Settings"), { settle: 1500 });
      await s.wait(800);
      await s.click(s.page.getByRole("main").getByRole("button", { name: /Your profile/ }).first(), { settle: 1200 });
      await s.click(s.page.getByLabel("Signature", { exact: true }));
      await s.type("Best wishes,\nThe Relay support team", 3);
      await s.click(s.page.getByRole("button", { name: "Save", exact: true }), { settle: 1000 });
      await s.wait(1400);
      return s.clip();
    },
  },
  {
    name: "settings-theme",
    async run(s, origin) {
      await settings(s, origin, "appearance");
      await s.snap(600);
      await s.click(s.page.getByRole("radio", { name: "Dark" }), { settle: 900 });
      await s.wait(1200);
      await s.click(s.page.getByRole("radio", { name: "System" }), { settle: 900 });
      await s.wait(700);
      await s.click(s.page.getByRole("radio", { name: "Light" }), { settle: 900 });
      await s.wait(900);
      return s.clip();
    },
  },
  {
    name: "ticket-convert",
    async run(s, origin) {
      await conversation(s, origin, "placed last Tuesday", true);
      await s.snap(500);
      await s.click(actions(s.page).getByRole("button", { name: "Convert to ticket" }), { settle: 1200 });
      const form = s.page.getByRole("group", { name: "Convert to ticket" });
      await form.waitFor();
      await s.moveTo(form.getByLabel("Ticket type"));
      await form.getByLabel("Ticket type").selectOption({ label: "Bug report" });
      await s.wait(700);
      await s.click(form.getByRole("button", { name: "Convert" }), { settle: 1500 });
      await s.wait(1500);
      return s.clip();
    },
  },
  {
    name: "ticket-types",
    async run(s, origin) {
      await settings(s, origin, "ticket-types");
      await s.hideCursor();
      return s.still();
    },
  },
  {
    name: "team-edit",
    async run(s, origin) {
      await settings(s, origin, "teams");
      await s.snap(600);
      await s.click(s.page.getByRole("button", { name: "Edit Billing" }), { settle: 900 });
      const editor = s.page.getByRole("form", { name: "Edit Billing" });
      await s.click(editor.getByRole("radio", { name: /^Round robin/ }));
      await s.wait(500);
      await s.click(editor.getByRole("radio", { name: /^Balanced/ }));
      await s.click(editor.getByLabel("Inbox limit"));
      await s.page.keyboard.press("ControlOrMeta+a");
      await s.type("25");
      await s.click(editor.getByRole("button", { name: "Save team" }), { settle: 1200 });
      await s.wait(1500);
      return s.clip();
    },
  },
  {
    name: "workload-away",
    async run(s, origin) {
      await inbox(s, origin);
      await s.snap(500);
      await s.click(s.page.getByRole("button", { name: /^Your workload:/ }), { settle: 900 });
      await s.wait(1600);
      await s.page.keyboard.press("Escape");
      await s.page.waitForTimeout(400);
      await s.snap(300);
      await s.click(s.page.getByRole("button", { name: /^Account:/ }), { settle: 700 });
      await s.click(s.page.getByRole("dialog", { name: "Account" }).getByRole("switch", { name: "Away" }), { settle: 900 });
      await s.wait(1200);
      await s.click(s.page.getByRole("dialog", { name: "Account" }).getByRole("switch", { name: "Away" }), { settle: 900 });
      await s.wait(800);
      return s.clip();
    },
  },
  {
    name: "office-hours",
    async run(s, origin) {
      await settings(s, origin, "office-hours");
      await s.snap(600);
      await s.click(s.page.getByRole("button", { name: "New calendar" }), { settle: 800 });
      const cal = s.page.getByRole("form", { name: "New calendar" });
      await s.click(cal.getByLabel("Calendar name"));
      await s.type("Weekend cover");
      await s.click(cal.getByRole("group", { name: "Saturday" }).getByRole("checkbox"));
      await s.click(cal.getByLabel("Saturday opens"));
      await s.page.keyboard.press("ControlOrMeta+a");
      await s.type("10:00");
      await s.click(cal.getByLabel("Saturday closes"));
      await s.page.keyboard.press("ControlOrMeta+a");
      await s.type("14:00");
      await s.click(cal.getByRole("button", { name: "Publish" }), { settle: 1200 });
      await s.wait(1500);
      return s.clip();
    },
  },
  {
    name: "sla-policy",
    async run(s, origin) {
      await settings(s, origin, "slas");
      await s.snap(600);
      await s.click(s.page.getByRole("button", { name: "New SLA" }), { settle: 800 });
      const sla = s.page.getByRole("form", { name: "New SLA" });
      await s.click(sla.getByLabel("Policy name"));
      await s.type("VIP customers");
      await s.click(sla.getByLabel("First response target"));
      await s.type("15");
      await sla.getByLabel("First response unit").selectOption("minutes");
      await s.snap(400);
      await s.click(sla.getByLabel("Only conversations that match"));
      await s.wait(800);
      await s.click(sla.getByRole("button", { name: "Create SLA" }), { settle: 1200 });
      await s.wait(1500);
      return s.clip();
    },
  },
  {
    name: "sla-on-card",
    async run(s, origin) {
      await conversation(s, origin, "Here are the invoice", true);
      await s.hideCursor();
      await s.markers([
        { target: card(s.page, "Here are the invoice").locator(".pg-sla-chip"), n: 1, place: "right" },
        { target: s.page.getByRole("complementary", { name: "Conversation details" }).getByText("SLA", { exact: true }), n: 2, place: "left" },
      ]);
      return s.still();
    },
  },

  {
    name: "zoe-overview",
    async run(s, origin) {
      await s.go(origin + "/agent#zoe", 2500);
      await s.hideCursor();
      const main = s.page.getByRole("main");
      await s.markers([
        { target: main.getByRole("switch", { name: /Answering customers/ }), n: 1, place: "left" },
        { target: main.getByText("Resolution rate").locator(".."), n: 2, place: "inside" },
        { target: s.page.getByRole("button", { name: "Guidance", exact: true }), n: 3, place: "right" },
        { target: s.page.getByRole("button", { name: "Playground", exact: true }), n: 4, place: "right" },
      ]);
      return s.still();
    },
  },
  {
    name: "zoe-guidance",
    async run(s, origin) {
      await s.go(origin + "/agent#zoe/guidance", 2500);
      await s.snap(600);
      await s.caption("Choose how she sounds");
      await s.click(s.page.getByRole("radio", { name: /^Concise/ }));
      await s.click(s.page.getByRole("radio", { name: "Informal" }));
      await s.wait(500);
      await s.caption("Add plain instructions she follows");
      await s.click(s.page.getByRole("button", { name: "Add communication style guidance" }), { settle: 800 });
      await s.click(s.page.getByLabel("Title", { exact: true }));
      await s.type("Plain words");
      await s.click(s.page.getByRole("textbox", { name: "Guidance" }));
      await s.type("Say \"conversation\", never \"ticket\", unless it is one. Use British spelling.", 4);
      await s.caption("Try it before you save");
      const ask = s.page.getByRole("textbox", { name: "Question to try" });
      await s.click(ask);
      await s.type("How do I snooze a conversation?", 3);
      await s.click(s.page.getByRole("button", { name: "Ask", exact: true }), { settle: 2000 });
      await s.wait(1600);
      await s.caption(null);
      await s.click(s.page.getByRole("button", { name: "Save", exact: true }), { settle: 1200 });
      await s.wait(1200);
      return s.clip();
    },
  },
  {
    name: "zoe-playground",
    async run(s, origin) {
      await s.go(origin + "/agent#zoe/playground", 2500);
      await s.snap(600);
      await s.click(s.page.getByRole("textbox", { name: "Question" }));
      await s.type("What are office hours for?", 3);
      await s.click(s.page.getByRole("button", { name: "Ask", exact: true }), { settle: 2500 });
      await s.wait(1200);
      await s.moveTo(s.page.getByText("Outcome", { exact: true }));
      await s.wait(1400);
      await s.moveTo(s.page.getByRole("heading", { name: "Passages she weighed" }));
      await s.wait(1600);
      return s.clip();
    },
  },
  {
    name: "workflow-list",
    async run(s, origin) {
      await s.go(origin + "/agent#workflows", 2500);
      await s.hideCursor();
      const main = s.page.getByRole("main");
      await s.markers([
        { target: main.getByRole("button", { name: /^All workflows/ }).first(), n: 1, place: "right" },
        { target: main.getByRole("button", { name: "Run log" }), n: 2, place: "right" },
        { target: main.getByRole("button", { name: "New workflow" }), n: 3, place: "left" },
        { target: main.getByRole("button", { name: "Move Example: route refund requests up" }), n: 4, place: "left" },
      ]);
      return s.still();
    },
  },
  {
    name: "workflow-builder",
    async run(s, origin) {
      await s.go(origin + "/agent#workflows", 2500);
      await s.snap(500);
      await s.click(s.page.getByRole("button", { name: "Example: route refund requests" }).first(), { settle: 1500 });
      await s.wait(900);
      await s.caption("The trigger, then paths, then steps");
      await s.click(s.page.getByText("Refunds", { exact: true }).first(), { settle: 900 });
      await s.wait(1400);
      await s.caption("Test it on a real conversation: nothing is changed or sent");
      await s.click(s.page.getByRole("button", { name: "Test", exact: true }), { settle: 900 });
      await s.click(s.page.getByRole("button", { name: "Run test" }), { settle: 1500 });
      await s.wait(1800);
      await s.caption(null);
      await s.wait(400);
      return s.clip();
    },
  },
  {
    name: "knowledge-write",
    async run(s, origin) {
      await knowledge(s, origin);
      await s.snap(600);
      await s.click(s.page.getByRole("button", { name: "New article", exact: true }), { settle: 1200 });
      await s.click(s.page.getByPlaceholder("Title"));
      await s.type("Returning an item");
      await s.click(s.page.getByLabel("Article body"));
      await s.type("You can return anything within 30 days.", 4);
      await s.page.keyboard.press("Enter");
      await s.click(s.page.getByRole("button", { name: "Callout", exact: true }));
      await s.type("Keep the original packaging if you can.", 4);
      await s.wait(500);
      await s.click(s.page.getByRole("button", { name: "Publish", exact: true }), { settle: 1500 });
      await s.wait(1600);
      return s.clip();
    },
  },
  {
    name: "knowledge-settings",
    async run(s, origin) {
      await knowledge(s, origin);
      await s.page.getByText("Getting started with Relay").first().click();
      await s.page.waitForTimeout(1500);
      const box = s.page.locator("section.pg-knowledge-settings");
      await box.evaluate((e) => e.scrollIntoView({ block: "center" }));
      await s.page.waitForTimeout(500);
      await s.hideCursor();
      const label = (text: string) => box.locator("label", { hasText: text }).first();
      await s.markers([
        { target: label("Audience"), n: 1, place: "left" },
        { target: label("AI agent can use it"), n: 2, place: "left" },
        { target: label("Show in the help center"), n: 3, place: "left" },
        { target: label("Teammates can use it in the inbox"), n: 4, place: "left" },
      ]);
      return s.still();
    },
  },
  {
    name: "help-center-editor",
    async run(s, origin) {
      await knowledge(s, origin, "Help centers");
      await s.hideCursor();
      await s.markers([
        { target: s.page.getByRole("button", { name: "New collection" }), n: 1, place: "left" },
        { target: s.page.getByRole("button", { name: /^Show what is in/ }).first(), n: 2, place: "left" },
        { target: s.page.getByRole("radiogroup", { name: "Page" }), n: 3, place: "top" },
        { target: s.page.getByRole("button", { name: "Configure and style" }), n: 4, place: "top" },
        { target: s.page.getByRole("link", { name: /Visit/ }), n: 5, place: "top" },
      ]);
      return s.still();
    },
  },
  {
    name: "help-center-style",
    async run(s, origin) {
      await knowledge(s, origin, "Help centers");
      await s.snap(600);
      await s.click(s.page.getByRole("button", { name: "Configure and style" }), { settle: 1500 });
      await s.click(s.page.getByRole("tab", { name: "Styling" }).or(s.page.getByRole("button", { name: "Styling", exact: true })), { settle: 800 });
      const hex = s.page.getByLabel("Action colour (hex)");
      await s.click(hex);
      // The field takes whole colours only, so the new one goes in at once.
      await hex.fill("#3b5bdb");
      await hex.press("Enter");
      await s.page.waitForTimeout(900);
      await s.snap(500);
      await s.click(s.page.getByRole("button", { name: "Card", exact: true }).or(s.page.getByRole("radio", { name: "Card" })), { settle: 600 });
      await s.click(s.page.getByRole("button", { name: "Floating", exact: true }).or(s.page.getByRole("radio", { name: "Floating" })), { settle: 900 });
      await s.wait(900);
      await s.click(s.page.getByRole("radio", { name: "Article", exact: true }), { settle: 1500 });
      await s.wait(1600);
      await s.click(s.page.getByRole("button", { name: "Cancel", exact: true }), { settle: 900 });
      await s.wait(600);
      return s.clip();
    },
  },
  {
    name: "help-center-public",
    async run(s, _origin, api) {
      await s.go(api + "/help/demo/relay-help/en", 1500);
      await s.hideCursor();
      return s.still();
    },
  },
  {
    name: "help-center-search",
    async run(s, _origin, api) {
      await s.go(api + "/help/demo/relay-help/en", 1500);
      await s.snap(600);
      await s.click(s.page.getByRole("searchbox").or(s.page.getByPlaceholder(/Search/)).first());
      await s.type("snooze", 2);
      await s.page.keyboard.press("Enter");
      await s.page.waitForTimeout(1500);
      await s.prepare();
      await s.snap(1200);
      await s.click(s.page.getByRole("link", { name: /^Assign, snooze, close and prioritise/ }).first(), { settle: 1500 });
      await s.wait(1200);
      for (let i = 0; i < 4; i++) {
        await s.page.mouse.wheel(0, 220);
        await s.wait(450);
      }
      await s.wait(1200);
      return s.clip();
    },
  },
  {
    name: "messenger-settings",
    async run(s, origin) {
      await settings(s, origin, "messenger");
      await s.page.getByRole("main").evaluate((m) => m.scrollTo(0, 0));
      await s.snap(600);
      await s.click(s.page.getByRole("button", { name: /Set your welcome message/ }), { settle: 900 });
      const greeting = s.page.getByLabel("Greeting (English)");
      await s.click(greeting);
      await s.page.keyboard.press("ControlOrMeta+a");
      await s.type("Hi {first_name}, welcome to Relay support", 3);
      await s.click(s.page.getByLabel("Introduction (English)"));
      await s.page.keyboard.press("ControlOrMeta+a");
      await s.type("Ask us anything, any time.", 3);
      await s.moveTo(s.page.locator('iframe[title="Messenger preview"]'));
      await s.wait(1400);
      await s.click(s.page.getByRole("button", { name: "Save draft" }), { settle: 1200 });
      await s.wait(1400);
      return s.clip();
    },
  },
  {
    name: "messenger-install",
    async run(s, origin) {
      await settings(s, origin, "messenger");
      await s.page.getByRole("tab", { name: "Install" }).or(s.page.getByRole("button", { name: "Install", exact: true })).first().click();
      await s.page.waitForTimeout(1200);
      await s.hideCursor();
      await s.markers([
        { target: s.page.getByRole("button", { name: "HTML", exact: true }).or(s.page.getByRole("tab", { name: "HTML" })), n: 1, place: "top" },
        { target: s.page.getByLabel("Visitors (no sign-in)"), n: 2, place: "left" },
        { target: s.page.getByRole("button", { name: "Copy", exact: true }), n: 3, place: "right" },
      ]);
      return s.still();
    },
  },
  {
    name: "messenger-customer",
    async run(s, origin) {
      await demoSite(s, origin);
      await s.snap(700);
      await s.click(s.page.locator("relay-launcher button").first(), { settle: 2500 });
      const f = messengerFrame(s.page);
      await f.getByRole("button", { name: "Start a conversation" }).waitFor();
      await s.prepare();
      await s.wait(900);
      await s.click(f.getByRole("button", { name: "Start a conversation" }), { settle: 1200 });
      await s.click(f.getByRole("textbox", { name: "Write your message" }));
      await s.type("How do I snooze a conversation?", 3);
      await s.click(f.getByRole("button", { name: "Send message" }), { settle: 2500 });
      await s.wait(2500);
      return s.clip();
    },
  },
  // Phase 17 L4c2a.
  ...WORKSPACE_SCENES,
  // Phase 17 L4c2b.
  ...CHANNEL_SCENES,
  // Phase 10 K4.
  ...COPILOT_SCENES,
];

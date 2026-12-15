/**
 * Phase 17 L4c2b (docs/LAUNCH_PLAN.md, decision 50): the scenes behind the articles about channels,
 * knowledge sources, people, outbound, reports and developers (`articles-channels.ts`), appended to
 * `SCENES`. Channels are shown connected to the capture relay's stand-ins (`exampleWhatsApp` and
 * the rest). Nothing here reaches an outside provider: no website is synced and no webhook is
 * created (their forms are filled, never submitted), and the token made is the throwaway relay's.
 */
import type { Locator, Page } from "@playwright/test";
import type { Scene } from "./scenes";
import type { Studio } from "./studio";

async function open(s: Studio, origin: string, hash: string) {
  await s.go(origin + "/agent#" + hash, 3000);
}
/** The first of these that's on screen (pages keep hidden copies of some words). */
const seen = (l: Locator) => l.filter({ visible: true }).first();
const heading = (p: Page, name: string | RegExp) => p.getByRole("main").getByRole("heading", { name }).first();
/** Puts an element at the top of the view, so what follows it is in the picture too. */
async function toTop(s: Studio, target: Locator) {
  await target.first().evaluate((e) => e.scrollIntoView({ block: "start" }));
  await s.page.waitForTimeout(500);
}

export const CHANNEL_SCENES: Scene[] = [
  // ─── Email ──────────────────────────────────────────────────────────────────────────────────
  {
    name: "email-inbound",
    async run(s, origin) {
      await open(s, origin, "settings/email");
      await s.hideCursor();
      await s.markers([
        { target: s.page.getByRole("main").getByRole("button", { name: "Copy" }).first(), n: 1, place: "right" },
        { target: s.page.getByLabel("Your support address"), n: 2, place: "left" },
        { target: s.page.getByRole("main").getByRole("table").first(), n: 3, place: "left" },
      ]);
      return s.still();
    },
  },
  {
    name: "email-suppress",
    async run(s, origin) {
      await open(s, origin, "settings/suppressions");
      const block = s.page.getByRole("region", { name: "Block an address" });
      await s.snap(700);
      await s.click(block.getByLabel("Channel"));
      await block.getByLabel("Channel").selectOption({ label: "Email" });
      await s.click(block.getByRole("textbox", { name: "Address" }));
      await s.type("noreply@spam.example", 3);
      await s.click(block.getByLabel("Note (optional)"));
      await s.type("Sends us spam", 3);
      await s.click(block.getByRole("button", { name: "Block" }), { settle: 1500 });
      await s.moveTo(s.page.getByText("noreply@spam.example").last());
      await s.wait(1800);
      return s.clip();
    },
  },

  // ─── Messaging apps ─────────────────────────────────────────────────────────────────────────
  {
    name: "whatsapp-connected",
    async run(s, origin) {
      await open(s, origin, "settings/whatsapp");
      await s.hideCursor();
      await s.markers([
        { target: heading(s.page, /^Relay: \+/), n: 1, place: "left" },
        { target: heading(s.page, "Message templates"), n: 2, place: "left" },
      ]);
      return s.still();
    },
  },
  {
    name: "sms-numbers",
    async run(s, origin) {
      await open(s, origin, "settings/sms");
      await s.hideCursor();
      await s.markers([
        { target: heading(s.page, "Twilio account"), n: 1, place: "left" },
        { target: heading(s.page, "Numbers"), n: 2, place: "left" },
      ]);
      return s.still();
    },
  },

  // ─── Phone calls ────────────────────────────────────────────────────────────────────────────
  {
    name: "voice-settings",
    async run(s, origin) {
      await open(s, origin, "settings/voice");
      await toTop(s, heading(s.page, "Numbers taking calls"));
      await s.hideCursor();
      await s.markers([
        { target: heading(s.page, "Numbers taking calls"), n: 1, place: "left" },
        { target: seen(s.page.getByRole("combobox", { name: "Recording (every other country)" })), n: 2, place: "left" },
        { target: seen(s.page.getByRole("checkbox", { name: /Zoe answers calls/ })), n: 3, place: "left" },
      ]);
      return s.still();
    },
  },
  {
    name: "voice-teammates",
    async run(s, origin) {
      await open(s, origin, "settings/voice");
      await toTop(s, heading(s.page, "Teammates who take calls"));
      await s.hideCursor();
      return s.still();
    },
  },

  // ─── Knowledge sources ──────────────────────────────────────────────────────────────────────
  {
    name: "websites-add",
    async run(s, origin) {
      await open(s, origin, "knowledge/websites");
      await s.page.getByRole("button", { name: "Add a website" }).first().click();
      const address = s.page.getByLabel("Address or sitemap");
      await address.waitFor();
      // Filled to show the form; never submitted, so nothing is fetched.
      await address.fill("https://docs.example.com/sitemap.xml");
      await s.page.getByLabel("Name", { exact: true }).fill("Product docs");
      await s.hideCursor();
      await s.markers([
        { target: address, n: 1, place: "right" },
        { target: s.page.getByText("Who can use its pages", { exact: true }), n: 2, place: "left" },
      ]);
      return s.still();
    },
  },
  {
    name: "ai-index-try",
    async run(s, origin) {
      await open(s, origin, "knowledge/ai-index");
      const question = s.page.getByRole("main").getByRole("textbox").first();
      await s.snap(700);
      await s.click(question);
      await s.type("How do I start a conversation?", 3);
      await s.click(s.page.getByRole("button", { name: "Search" }), { settle: 1500 });
      await s.moveTo(s.page.getByText(/match \d+%/).first());
      await s.wait(2200);
      return s.clip();
    },
  },
  {
    name: "content-health",
    async run(s, origin) {
      await open(s, origin, "knowledge/health");
      await s.hideCursor();
      await s.markers([
        { target: s.page.locator(".pg-health-summary"), n: 1, place: "inside" },
        { target: s.page.getByRole("button", { name: /^Mark .* reviewed$/ }).first(), n: 2, place: "left" },
      ]);
      return s.still();
    },
  },

  // ─── People ─────────────────────────────────────────────────────────────────────────────────
  {
    name: "people-person",
    async run(s, origin) {
      await open(s, origin, "people");
      await s.snap(700);
      await s.click(s.page.getByRole("main").getByText("Ada Lovelace").first(), { settle: 1500 });
      await s.moveTo(s.page.getByText("Latest events").first());
      await s.wait(2200);
      return s.clip();
    },
  },
  {
    name: "people-segment",
    async run(s, origin) {
      await open(s, origin, "people");
      await s.page.getByRole("button", { name: /Pro users/ }).first().click();
      await s.page.waitForTimeout(1500);
      await s.hideCursor();
      await s.markers([
        { target: s.page.getByRole("region", { name: "Rules" }), n: 1, place: "left" },
        { target: s.page.getByRole("main").getByRole("table").first(), n: 2, place: "left" },
      ]);
      return s.still();
    },
  },
  {
    name: "custom-objects",
    async run(s, origin) {
      await open(s, origin, "settings/custom-objects");
      await s.hideCursor();
      await s.markers([
        { target: s.page.getByRole("button", { name: "Make type" }), n: 1, place: "left" },
        { target: s.page.getByText(/^Orders from the shop/), n: 2, place: "left" },
        { target: s.page.getByRole("button", { name: "Add reference" }), n: 3, place: "right" },
      ]);
      return s.still();
    },
  },

  // ─── Outbound ───────────────────────────────────────────────────────────────────────────────
  {
    name: "outbound-list",
    async run(s, origin) {
      await open(s, origin, "outbound");
      await s.hideCursor();
      await s.markers([
        { target: s.page.getByRole("main").getByRole("table").first(), n: 1, place: "left" },
        { target: s.page.getByRole("button", { name: "New message" }), n: 2, place: "left" },
      ]);
      return s.still();
    },
  },
  {
    name: "outbound-audience",
    async run(s, origin) {
      await open(s, origin, "outbound");
      await s.page.getByText("Welcome to Pro").first().click();
      const audience = s.page.getByText(/matches now\./).first();
      await audience.waitFor();
      await toTop(s, heading(s.page, "Audience"));
      await s.hideCursor();
      await s.markers([
        { target: audience, n: 1, place: "left" },
        { target: heading(s.page, "Delivery"), n: 2, place: "left" },
      ]);
      return s.still();
    },
  },

  // ─── Reports ────────────────────────────────────────────────────────────────────────────────
  {
    name: "reports-overview",
    async run(s, origin) {
      await open(s, origin, "reports");
      await seen(s.page.getByText("How conversations were handled", { exact: true })).waitFor();
      await s.page.waitForTimeout(1000);
      await s.hideCursor();
      await s.markers([
        { target: seen(s.page.getByText("Today", { exact: true })), n: 1, place: "left" },
        { target: seen(s.page.getByText("How conversations were handled", { exact: true })), n: 2, place: "left" },
        { target: seen(s.page.getByText("AI agent involvement", { exact: true })), n: 3, place: "left" },
      ]);
      return s.still();
    },
  },
  {
    name: "reports-live",
    async run(s, origin) {
      await open(s, origin, "reports/live");
      await s.page.getByText("Longest wait").first().waitFor();
      await s.page.waitForTimeout(1000);
      await s.hideCursor();
      return s.still();
    },
  },

  // ─── Developers ─────────────────────────────────────────────────────────────────────────────
  {
    name: "api-token",
    async run(s, origin) {
      await open(s, origin, "settings/developers");
      await s.snap(700);
      await s.click(s.page.getByLabel("Name", { exact: true }).first());
      await s.type("Order sync", 3);
      await s.click(s.page.getByRole("checkbox", { name: "conversations.read", exact: true }));
      await s.click(s.page.getByRole("button", { name: "Make token" }), { settle: 1500 });
      await s.moveTo(s.page.getByLabel("Your new token"));
      await s.wait(2200);
      return s.clip();
    },
  },
  {
    name: "webhooks-new",
    async run(s, origin) {
      await open(s, origin, "settings/webhooks");
      const form = s.page.getByRole("region", { name: "New webhook" });
      // Filled to show the form; never created, so nothing is sent anywhere.
      await form.getByLabel("Address").fill("https://hooks.example.com/relay");
      await form.getByRole("checkbox", { name: "conversation.created" }).check();
      await form.getByRole("checkbox", { name: "conversation.closed" }).check();
      await toTop(s, form);
      await s.hideCursor();
      await s.markers([
        { target: form.getByLabel("Address"), n: 1, place: "left" },
        { target: form.getByText("Conversations", { exact: true }), n: 2, place: "left" },
      ]);
      return s.still();
    },
  },
];

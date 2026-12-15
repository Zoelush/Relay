/**
 * Phase 10 K4 (docs/COPILOT_STEP4.md): the scenes behind the agent copilot's article
 * (`articles-copilot.ts`), appended to `SCENES`. The capture relay's copilot is the stand-in, so
 * nothing reaches a model provider; nothing is sent to a customer (a suggestion is inserted, never sent).
 */
import type { Locator } from "@playwright/test";
import type { Scene } from "./scenes";
import type { Studio } from "./studio";

/** A demo conversation open, details put away, with the composer's copilot buttons in view. */
async function conversation(s: Studio, origin: string, text: string) {
  await s.go(origin + "/agent", 2500);
  const all = s.page.getByRole("navigation", { name: "Inbox views" }).getByRole("button", { name: /^All/ });
  if (await all.count()) await all.click();
  await s.page.waitForTimeout(800);
  await s.page.locator(".pg-card", { hasText: text }).first().click();
  await s.page.waitForTimeout(1500);
  const open = await s.page.getByRole("complementary", { name: "Conversation details" }).count();
  if (open) await s.page.getByRole("toolbar", { name: "Conversation actions" }).getByRole("button", { name: "Details" }).click();
  await s.page.waitForTimeout(500);
  await s.prepare();
}
const panel = (s: Studio, name: string): Locator => s.page.getByRole("region", { name });

export const COPILOT_SCENES: Scene[] = [
  {
    name: "copilot-ask",
    async run(s, origin) {
      await conversation(s, origin, "Where is my order?");
      await s.click(s.page.getByRole("button", { name: "Ask copilot" }));
      const ask = panel(s, "Ask copilot");
      const question = ask.getByRole("textbox", { name: "Question for copilot" });
      await s.click(question);
      await s.type("How do I turn on two-factor sign-in for the team?", 3);
      await question.press("Enter");
      // The seeded help articles answer it, so the answer has sources.
      await ask.getByRole("list", { name: "Sources" }).waitFor();
      await s.page.waitForTimeout(1500);
      await s.hideCursor();
      await s.markers([
        { target: s.page.getByRole("button", { name: "Suggest reply" }), n: 1, place: "top" },
        { target: s.page.getByRole("button", { name: "Ask copilot" }), n: 2, place: "top" },
        { target: ask.getByRole("list", { name: "Sources" }), n: 3, place: "left" },
      ]);
      return s.still();
    },
  },
  {
    name: "copilot-summary",
    async run(s, origin) {
      // A conversation with the customer's own messages to sum up.
      await conversation(s, origin, "It's order 1042, placed last Tuesday");
      await s.click(s.page.getByRole("button", { name: "Summarize" }), { settle: 2500 });
      const summary = panel(s, "Summary");
      await summary.locator(".pg-copilot-text").waitFor();
      await s.page.waitForTimeout(1500);
      await s.hideCursor();
      await s.markers([
        { target: s.page.getByRole("button", { name: "Summarize" }), n: 1, place: "top" },
        { target: summary.getByRole("button", { name: "Add as internal note" }), n: 2, place: "right" },
      ]);
      return s.still();
    },
  },
  {
    name: "copilot-settings",
    async run(s, origin) {
      await s.go(origin + "/agent#settings/copilot", 3000);
      await s.hideCursor();
      const card = (name: string) => s.page.getByRole("main").getByRole("heading", { name, exact: true }).first();
      await s.markers([
        { target: card("What copilot does"), n: 1, place: "left" },
        { target: card("This month's budget"), n: 2, place: "left" },
      ]);
      return s.still();
    },
  },
];

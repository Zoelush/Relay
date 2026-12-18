import type { Page } from "@playwright/test";

/**
 * The composer's Copilot menu (agent/copilot.tsx): copilot's actions sit in one menu after Macros.
 * Writing help's actions are named with their heading ("Writing help: Make shorter").
 */
export const copilotButton = (page: Page) =>
  page.locator("form.pg-composer").getByRole("button", { name: "Copilot", exact: true });

/** Opens the Copilot menu and returns its action by name (open, so it can be checked or chosen). */
export async function copilotItem(page: Page, name: string) {
  const button = copilotButton(page);
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  return page.getByRole("menu", { name: "Copilot" }).getByRole("menuitem", { name, exact: true });
}

/** Chooses an action from the Copilot menu. */
export async function chooseCopilot(page: Page, name: string) {
  await (await copilotItem(page, name)).click();
}

/** Closes the Copilot menu, if it's open. */
export async function closeCopilot(page: Page) {
  if ((await copilotButton(page).getAttribute("aria-expanded")) === "true") await page.keyboard.press("Escape");
}

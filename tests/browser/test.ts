import { test as base } from "@playwright/test";

/**
 * What every browser spec imports instead of "@playwright/test": the same, but windows a test opens
 * itself (`browser.newContext()`) are closed when it ends. Playwright closes only its own `page`,
 * and all specs share one browser: left open, their pages keep retrying servers that have shut
 * down, and the load grows until some later test times out.
 */
export * from "@playwright/test";
export const test = base.extend<{ closeWindows: void }>({
  closeWindows: [
    async ({ browser }, use) => {
      const before = new Set(browser.contexts());
      await use();
      await Promise.all(browser.contexts().filter((c) => !before.has(c)).map((c) => c.close()));
    },
    { auto: true },
  ],
});

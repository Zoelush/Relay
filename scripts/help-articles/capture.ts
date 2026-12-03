/**
 * Records the help articles' illustrations from a local Relay (docs/HELP_ARTICLES.md).
 *
 *   npm run help:capture                 every scene
 *   npm run help:capture -- reply note   only these scenes
 *
 * It starts its own throwaway Relay (in memory, ports 8980 to 8982) with the dev command's
 * examples, so every recording starts from the same data. HELP_CAPTURE_ORIGIN reuses a Relay
 * that's already running instead (faster while writing a scene; its data may have moved on).
 * Each scene saves `media/<name>.webp`. Loopback-only tooling: never imported by the Worker.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { startLocalRelay } from "../local-relay";
import { Studio } from "./studio";
import { SCENES } from "./scenes";

const MEDIA = resolve(import.meta.dirname, "media");
const wanted = process.argv.slice(2);
const unknown = wanted.filter((w) => !SCENES.some((s) => s.name === w));
if (unknown.length) {
  console.error("Unknown scenes: " + unknown.join(", "));
  process.exit(1);
}

const relay = process.env.HELP_CAPTURE_ORIGIN
  ? null
  : await startLocalRelay({
      inboxViews: true,
      longTimeline: true,
      exampleEmail: true,
      exampleWhatsApp: true,
      exampleSms: true,
      exampleMeta: true,
      exampleCommunity: true,
      exampleVoice: true,
      examplePeople: true,
      exampleOutbound: true,
      exampleWorkflow: true,
      helpArticles: true,
      apiPort: 8980,
      hostPort: 8981,
      idpPort: 8982,
    });
const origin = process.env.HELP_CAPTURE_ORIGIN ?? relay!.hostOrigin;
// The public help center is served by the API: HELP_CAPTURE_API names it alongside HELP_CAPTURE_ORIGIN.
const api = process.env.HELP_CAPTURE_API ?? relay?.apiOrigin ?? origin;
await mkdir(MEDIA, { recursive: true });
const browser = await chromium.launch();
let failed = 0;
try {
  for (const scene of SCENES.filter((s) => !wanted.length || wanted.includes(s.name))) {
    // A fresh browser context per scene: no sign-in, menu or theme state carries over.
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
      colorScheme: "light",
      // Fixed, so the pictures never show the recording computer's own timezone or language.
      timezoneId: "UTC",
      locale: "en-GB",
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      try {
        localStorage.setItem("relay.agent.theme", "light");
      } catch {
        // Storage blocked: the default theme is light anyway.
      }
    });
    const studio = new Studio(page);
    try {
      const out = await scene.run(studio, origin, api);
      await writeFile(resolve(MEDIA, scene.name + ".webp"), out);
      console.log(`${scene.name}: ${(out.length / 1024).toFixed(0)} KB`);
    } catch (e) {
      failed++;
      await page.screenshot({ path: resolve(MEDIA, `../${scene.name}.failed.png`) }).catch(() => {});
      console.error(`${scene.name}: failed. ${e instanceof Error ? e.message : e}`);
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
  await relay?.close();
}
if (failed) process.exit(1);

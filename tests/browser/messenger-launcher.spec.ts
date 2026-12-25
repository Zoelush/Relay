import { test, expect, type Browser, type Locator, type Page } from "./test";
import { startLocalRelay } from "../../scripts/local-relay";
import { section, setLive } from "./messenger-sections";

/** Messenger settings M6 (docs/MESSENGER_SETTINGS_STEP6.md): the launcher's icon, and a logo that smiles. */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1500, height: 1100 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9390, hostPort: 9391, aiAgent: false });
});
test.afterAll(async () => {
  await relay?.close();
});
async function settings(page: Page) {
  await page.goto(relay.hostOrigin + "/agent#settings/messenger");
  await expect(page.getByTestId("publish-state")).toBeVisible({ timeout: 15000 });
  await section(page, "Widget", "Launcher icon", "Appearance");
}
/** The messenger's window, once it's open. */
async function opened(page: Page) {
  const find = () => page.frames().find((f) => f.url().includes("/messenger/frame.html"));
  await expect.poll(() => !!find()).toBe(true);
  return find()!;
}
/** The customer's site. The launcher's shadow root is closed; opened here only so the test can read it. */
async function site(browser: Browser, options: Parameters<Browser["newContext"]>[0] = {}, blockLogo = false) {
  const page = await (await browser.newContext(options)).newPage();
  await page.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      return attach.call(this, { ...init, mode: "open" });
    };
  });
  if (blockLogo) await page.route("**/v1/messenger/brand-asset*", (r) => r.abort());
  await page.goto(relay.hostOrigin);
  await expect(page.locator("relay-launcher")).toHaveAttribute("data-ready", "true", { timeout: 15000 });
  return { page, button: page.locator("relay-launcher button").first(), art: page.locator("relay-launcher .art") };
}
/** A solid red square: a colour nothing else in the launcher has. */
const redLogo = async (browser: Browser) => {
  const page = await browser.newPage({ viewport: { width: 144, height: 144 } });
  await page.setContent('<body style="margin:0;background:rgb(255,0,0)">');
  const buffer = await page.screenshot();
  await page.close();
  return { name: "logo.png", mimeType: "image/png", buffer };
};
type Colour = [red: number, green: number, blue: number];
const RED: Colour = [255, 0, 0];
const BRAND: Colour = [8, 122, 87];
/** How many pixels of a colour a person sees in the launcher's middle: being there isn't the same as showing. */
async function seen(browser: Browser, target: Locator, colour: Colour) {
  const shot = (await target.screenshot()).toString("base64");
  const page = await browser.newPage();
  const n = await page.evaluate(
    async ({ src, colour }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = Object.assign(document.createElement("canvas"), { width: img.width, height: img.height });
      const context = canvas.getContext("2d")!;
      context.drawImage(img, 0, 0);
      const { data } = context.getImageData(img.width * 0.25, img.height * 0.15, img.width / 2, img.height / 2);
      let n = 0;
      for (let i = 0; i < data.length; i += 4)
        if (colour.every((c, j) => Math.abs(data[i + j] - c) < 16)) n++;
      return n;
    },
    { src: "data:image/png;base64," + shot, colour },
  );
  await page.close();
  return n;
}
const preview = (page: Page) => page.getByRole("img", { name: "Launcher preview" }).locator(".art");
const published = (page: Page, version: number) =>
  expect(page.locator(".pg-settings-notice")).toContainText(`Published version ${version}.`);

test("the smiling R on a hostile, strict site: it becomes an arrow while the messenger is open, and a brand can choose another", async ({
  page,
  browser,
}) => {
  const first = await site(browser);
  await expect(first.art).toHaveAttribute("data-art", "smiling-r");
  await expect(first.art.locator(".ink")).toHaveCSS("fill", "rgb(255, 255, 255)");
  await expect(first.art.locator(".cut")).toHaveCSS("fill", "rgb(8, 122, 87)");
  await expect(first.art.locator(".arrow")).toHaveCSS("opacity", "0");
  await first.button.click();
  await expect(first.art.locator(".arrow")).toHaveCSS("opacity", "1");
  await expect(first.art.locator(".icon")).toHaveCSS("opacity", "0");
  // Inside, the header has the same icon as the launcher.
  const header = (await opened(first.page)).locator("header .brand-mark");
  await expect(header).toHaveCSS("background-color", "rgb(8, 122, 87)");
  await expect(header.locator(".grin")).toBeVisible();
  await first.button.click();
  await expect(first.art.locator(".icon")).toHaveCSS("opacity", "1");
  expect(await first.page.evaluate(() => (window as any).relayViolations)).toEqual([]);

  // Settings: Relay's four, by name; the preview is the launcher itself and follows the choice.
  await settings(page);
  const icons = page.getByRole("radiogroup", { name: "Launcher icon" });
  await expect(icons.getByRole("radio")).toHaveCount(4);
  await expect(icons.getByRole("radio", { name: /Smiling R/ })).toBeChecked();
  await expect(preview(page)).toHaveAttribute("data-art", "smiling-r");
  await icons.getByText("Peek", { exact: true }).click();
  await expect(preview(page)).toHaveAttribute("data-art", "peek");
  await page.getByRole("radiogroup", { name: "Preview launcher" }).getByRole("radio", { name: "Open" }).click();
  await expect(preview(page).locator(".arrow")).toHaveCSS("opacity", "1");
  await setLive(page);
  await published(page, 1);

  // Its eyes follow the pointer, unless the customer asked for less motion.
  const looking = await site(browser);
  await expect(looking.art).toHaveAttribute("data-art", "peek");
  const eyes = (p: Page) => p.locator("relay-launcher .eyes").evaluate((el) => (el as SVGElement).style.transform);
  await looking.page.mouse.move(100, 100);
  await expect.poll(() => eyes(looking.page)).toMatch(/^translate\(-[\d.]+px, -[\d.]+px\)$/);
  const still = await site(browser, { reducedMotion: "reduce" });
  await still.page.mouse.move(100, 100);
  await still.page.mouse.move(200, 200);
  expect(await eyes(still.page)).toBe("");
  await expect(still.art.locator(".lids")).toHaveCSS("transition-duration", "0s");
});

test("an uploaded logo gets a smile that laughs at a new message; where the logo can't load, Relay's icon stands in", async ({
  page,
  browser,
}) => {
  await settings(page);
  await page
    .getByLabel("Upload the launcher logo")
    .setInputFiles(await redLogo(browser));
  // Uploading it chooses it, smiling.
  const icons = page.getByRole("radiogroup", { name: "Launcher icon" });
  await expect(icons.getByRole("radio", { name: /Your logo/ })).toBeChecked({ timeout: 15000 });
  await expect(preview(page)).toHaveAttribute("data-style", "smiling");
  await expect.poll(() => seen(browser, preview(page), RED)).toBeGreaterThan(300);
  const styles = page.getByRole("radiogroup", { name: "How your logo looks" });
  await styles.getByText("On its own", { exact: true }).click();
  await expect(preview(page)).toHaveAttribute("data-style", "plain");
  await expect(page.getByRole("checkbox", { name: /White behind your logo/ })).toHaveCount(0);
  await styles.getByText("Smiling", { exact: true }).click();
  await page.getByRole("checkbox", { name: /White behind your logo/ }).uncheck();
  await expect(preview(page).locator(".disc")).toHaveCount(0);
  await page.getByRole("checkbox", { name: /White behind your logo/ }).check();
  await setLive(page);
  await expect(page.locator(".pg-settings-notice")).toContainText("Published version");

  const { page: customer, button, art } = await site(browser);
  await expect(art).toHaveAttribute("data-style", "smiling");
  await expect
    .poll(() => art.locator("img").evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0))
    .toBe(true);
  await expect(art.locator(".smile")).toHaveCSS("opacity", "1");
  await expect.poll(() => seen(browser, button, RED)).toBeGreaterThan(300);

  // The customer writes, closes the messenger, and the team answers: the smile opens into a laugh.
  await button.click();
  // Open: the logo gives way to the arrow, over the white behind it.
  await expect.poll(() => seen(browser, button, RED)).toBe(0);
  await expect.poll(() => seen(browser, button, BRAND)).toBeGreaterThan(20);
  const frame = await opened(customer);
  await expect.poll(() => seen(browser, frame.locator("header .brand-mark"), RED)).toBeGreaterThan(80);
  await frame.getByRole("button", { name: "Start a conversation" }).click();
  await frame.getByRole("textbox", { name: "Write your message" }).fill("Does the launcher smile?");
  await frame.getByRole("button", { name: "Send message" }).click();
  await expect(frame.locator(".message").filter({ hasText: "Does the launcher smile?" })).toHaveCount(1);
  await button.click();
  // Found by what was written: the conversation's title may be tidied by copilot.
  const conversation = async () =>
    ((await (await relay.agent()).json()) as any).conversations.find((c: any) => c.preview?.text === "Does the launcher smile?")?.id;
  await expect.poll(conversation, { timeout: 15000 }).toBeTruthy();
  const id = await conversation();
  await relay.agent({ action: "reply", conversationId: id, text: "It does" });
  await expect(customer.locator("relay-launcher .badge")).toHaveText("1", { timeout: 15000 });
  await expect(art.locator(".laugh")).toHaveCSS("opacity", "1");
  await expect(art.locator(".smile")).toHaveCSS("opacity", "0");
  await expect(button).toHaveAttribute("data-hop", "");
  // Read: back to a smile.
  await button.click();
  await expect(customer.locator("relay-launcher .badge")).toHaveText("", { timeout: 15000 });
  await button.click();
  await expect(art.locator(".smile")).toHaveCSS("opacity", "1");

  // A site whose policy or network refuses the image still has a launcher.
  const blocked = await site(browser, {}, true);
  await expect(blocked.art).toHaveAttribute("data-art", "smiling-r");
  await expect(blocked.art).toHaveCount(1);
  await blocked.button.click();
  await expect((await opened(blocked.page)).locator("header .brand-mark .grin")).toBeVisible();

  // Removing the logo goes back to Relay's icon.
  await page.getByRole("button", { name: "Remove the launcher logo" }).click();
  await expect(icons.getByRole("radio", { name: /Smiling R/ })).toBeChecked();
  await expect(preview(page)).toHaveAttribute("data-art", "smiling-r");
});

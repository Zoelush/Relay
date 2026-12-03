/**
 * The studio that records the help articles' illustrations (docs/HELP_ARTICLES.md): drives a
 * local Relay with Playwright, shows a cursor and click ripples the way a person would see them,
 * and turns the frames into an animated WebP (a clip) or one annotated frame (a still).
 * Loopback-only development tooling: never imported by the deployed Worker.
 */
import sharp from "sharp";
import type { Locator, Page } from "@playwright/test";

export type Marker = { target: Locator; n: number; place?: "left" | "right" | "top" | "inside" };
type Frame = { png: Buffer; delay: number };

/** The width every illustration is saved at: sharp enough to read, small enough to ship. */
export const OUTPUT_WIDTH = 960;
const CURSOR_STEPS = 7;

const OVERLAY_CSS = `
#__studio-cursor{position:fixed;left:0;top:0;width:22px;height:22px;z-index:2147483647;pointer-events:none;
 transform:translate(-3px,-2px);filter:drop-shadow(0 2px 3px rgba(0,0,0,.35));}
.__studio-ripple{position:fixed;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;
 background:rgba(16,140,100,.28);border:2px solid rgba(16,140,100,.75);z-index:2147483646;pointer-events:none;}
.__studio-marker{position:fixed;z-index:2147483645;pointer-events:none;width:30px;height:30px;border-radius:50%;
 background:#0b7a57;color:#fff;font:700 15px/30px system-ui,sans-serif;text-align:center;
 box-shadow:0 0 0 3px #fff,0 4px 12px rgba(0,0,0,.35);}
.__studio-outline{position:fixed;z-index:2147483644;pointer-events:none;border:3px solid #0b7a57;border-radius:10px;
 box-shadow:0 0 0 4px rgba(11,122,87,.18);}
.__studio-caption{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:2147483647;pointer-events:none;
 background:rgba(17,24,39,.9);color:#fff;font:600 17px/1.35 system-ui,sans-serif;padding:10px 18px;border-radius:12px;
 box-shadow:0 8px 24px rgba(0,0,0,.3);max-width:80%;text-align:center;}
`;
const CURSOR_SVG = `<svg viewBox="0 0 24 24" width="22" height="22"><path d="M3 2l7.5 19 2.6-7.8L21 10.6z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`;

export class Studio {
  private frames: Frame[] = [];
  private cursor = { x: 640, y: 420 };
  constructor(readonly page: Page) {}

  /** Puts the cursor and overlay styles on the current page (call after each navigation). */
  async prepare() {
    await this.page.evaluate(
      ([css, svg, x, y]) => {
        if (!document.getElementById("__studio-style")) {
          const style = document.createElement("style");
          style.id = "__studio-style";
          style.textContent = css as string;
          document.head.appendChild(style);
        }
        if (!document.getElementById("__studio-cursor")) {
          const c = document.createElement("div");
          c.id = "__studio-cursor";
          c.innerHTML = svg as string;
          document.body.appendChild(c);
        }
        const c = document.getElementById("__studio-cursor")!;
        c.style.left = x + "px";
        c.style.top = y + "px";
      },
      [OVERLAY_CSS, CURSOR_SVG, this.cursor.x, this.cursor.y] as const,
    );
  }
  async go(url: string, settle = 1500) {
    await this.page.goto(url);
    await this.page.waitForTimeout(settle);
    await this.prepare();
  }
  private async placeCursor(x: number, y: number) {
    this.cursor = { x, y };
    await this.page.evaluate(
      ([x, y]) => {
        const c = document.getElementById("__studio-cursor");
        if (c) {
          c.style.left = x + "px";
          c.style.top = y + "px";
        }
      },
      [x, y],
    );
    await this.page.mouse.move(x, y);
  }

  /** One frame of what's on screen, shown for `delay` milliseconds. */
  async snap(delay = 90) {
    this.frames.push({ png: await this.page.screenshot(), delay });
  }
  /** Holds the last frame longer (a pause to read). */
  hold(ms: number) {
    const last = this.frames.at(-1);
    if (last) last.delay += ms;
  }
  async wait(ms: number, snap = true) {
    await this.page.waitForTimeout(ms);
    if (snap) await this.snap(ms);
  }
  /** Glides the cursor to an element's centre (or a point), recording the motion. */
  async moveTo(target: Locator | { x: number; y: number }, offset = { x: 0, y: 0 }) {
    let to: { x: number; y: number };
    if ("x" in target) to = target;
    else {
      await target.scrollIntoViewIfNeeded();
      const box = (await target.boundingBox())!;
      to = { x: box.x + box.width / 2 + offset.x, y: box.y + box.height / 2 + offset.y };
    }
    const from = { ...this.cursor };
    for (let i = 1; i <= CURSOR_STEPS; i++) {
      const t = i / CURSOR_STEPS;
      const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      await this.placeCursor(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e);
      await this.snap(45);
    }
  }
  /** Moves to an element and clicks it, with a ripple. */
  async click(target: Locator, opts: { offset?: { x: number; y: number }; settle?: number } = {}) {
    await this.moveTo(target, opts.offset);
    await this.ripple();
    await target.click({ force: true });
    await this.page.waitForTimeout(opts.settle ?? 450);
    await this.prepare();
    await this.snap(350);
  }
  private async ripple() {
    await this.page.evaluate(([x, y]) => {
      const r = document.createElement("div");
      r.className = "__studio-ripple";
      r.style.left = x + "px";
      r.style.top = y + "px";
      document.body.appendChild(r);
      setTimeout(() => r.remove(), 450);
    }, [this.cursor.x, this.cursor.y]);
    await this.snap(140);
  }
  /** Types into a focused field a few characters per frame, like a person typing. */
  async type(text: string, perFrame = 3) {
    for (let i = 0; i < text.length; i += perFrame) {
      await this.page.keyboard.type(text.slice(i, i + perFrame));
      await this.snap(70);
    }
    this.hold(250);
  }
  async hover(target: Locator, settle = 500) {
    await this.moveTo(target);
    await target.hover({ force: true });
    await this.page.waitForTimeout(settle);
    await this.snap(300);
  }
  /** A caption across the bottom, for the frames that follow (null removes it). */
  async caption(text: string | null) {
    await this.page.evaluate((text) => {
      document.querySelector(".__studio-caption")?.remove();
      if (!text) return;
      const c = document.createElement("div");
      c.className = "__studio-caption";
      c.textContent = text;
      document.body.appendChild(c);
    }, text);
  }
  /** Numbered markers beside elements, with an outline around each. */
  async markers(list: Marker[]) {
    const boxes = [];
    for (const m of list) {
      const box = await m.target.first().boundingBox();
      if (!box) throw new Error("A marker's element isn't on screen: " + m.n);
      boxes.push({ ...box, n: m.n, place: m.place ?? "left" });
    }
    await this.page.evaluate((boxes) => {
      for (const b of boxes) {
        const o = document.createElement("div");
        o.className = "__studio-outline";
        Object.assign(o.style, {
          left: b.x - 4 + "px",
          top: b.y - 4 + "px",
          width: b.width + 8 + "px",
          height: b.height + 8 + "px",
        });
        const m = document.createElement("div");
        m.className = "__studio-marker";
        m.textContent = String(b.n);
        const cx = b.place === "right" ? b.x + b.width + 10 : b.place === "inside" ? b.x + 8 : b.x - 40;
        const cy = b.place === "top" ? b.y - 40 : b.y + Math.min(b.height / 2, 24) - 15;
        Object.assign(m.style, {
          left: Math.max(4, b.place === "top" ? b.x + 8 : cx) + "px",
          top: Math.max(4, cy) + "px",
        });
        document.body.appendChild(o);
        document.body.appendChild(m);
      }
    }, boxes);
  }
  async clearMarkers() {
    await this.page.evaluate(() =>
      document.querySelectorAll(".__studio-marker,.__studio-outline").forEach((e) => e.remove()),
    );
  }
  async hideCursor(hidden = true) {
    await this.page.evaluate((hidden) => {
      const c = document.getElementById("__studio-cursor");
      if (c) c.style.display = hidden ? "none" : "";
    }, hidden);
  }

  /** The recorded frames as one looping animated WebP, `OUTPUT_WIDTH` wide. */
  async clip(): Promise<Buffer> {
    const frames = this.frames.splice(0);
    if (frames.length < 2) throw new Error("A clip needs at least two frames.");
    frames.at(-1)!.delay += 1800; // rest on the result before looping
    const resized = await Promise.all(
      frames.map((f) => sharp(f.png).resize({ width: OUTPUT_WIDTH }).png().toBuffer()),
    );
    return sharp(resized, { join: { animated: true } })
      .webp({ quality: 74, effort: 6, loop: 0, delay: frames.map((f) => Math.round(f.delay)) })
      .toBuffer();
  }
  /** What's on screen now, as one WebP, `OUTPUT_WIDTH` wide. */
  async still(): Promise<Buffer> {
    this.frames = [];
    const png = await this.page.screenshot();
    return sharp(png).resize({ width: OUTPUT_WIDTH }).webp({ quality: 82, effort: 6 }).toBuffer();
  }
}

/**
 * Relay's tooltips (phase 13 O7a; docs/OUTBOUND_STEP11.md), loaded by loader.js only on a page that
 * has one. They're on the page's own elements, drawn in one shadow root (tooltip.css). Nothing on the
 * page is changed: elements are only looked for, listened to and measured. A tooltip opens as
 * someone points at its element or reaches it by keyboard, or from a small marker beside it, where
 * its author chose one or where the element can't be reached that way (touch, or no focus). One
 * whose element isn't there, or can't be seen, isn't drawn; after ten seconds without it, that's
 * reported.
 */
(() => {
  "use strict";
  /** `config()`: the loader's; `text(key)`: its words; `report(entryId, action, more)`: tells Relay. */
  window.Relay.tooltips = ({ config, text, report }) => {
    const GAP = 10;
    const EDGE = 8;
    const REACHABLE = "a[href],button,input,select,textarea,summary,[tabindex],[contenteditable]";
    const NAMED = "button,a[href],summary,label,[role=button],[role=link],[role=menuitem],[role=tab],input[type=button],input[type=submit]";
    let list = [];
    let tipHost, shadow, bubble, say, observer, sizes, frameId, searchTimer, openTimer, closeTimer;
    // The one that's open, and focus moved by us, which opens nothing.
    let current, moving;
    const words = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
    const drawn = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";
    const reachable = (el) => [el, ...el.querySelectorAll(REACHABLE)].some((x) => x.matches(REACHABLE) && x.tabIndex >= 0 && !x.matches(":disabled"));

    /** The first element on the page that one of its ways finds, in order. */
    function find(tip) {
      for (const t of tip.targets) {
        try {
          const found =
            t.by === "text"
              ? [...document.querySelectorAll(NAMED)].filter((el) => words(el.matches("input") ? el.value : el.textContent) === words(t.value))
              : [...document.querySelectorAll(t.by === "tag" ? '[data-relay-target="' + CSS.escape(t.value) + '"]' : t.value)];
          const el = found.find(drawn);
          if (el) return el;
        } catch {
          // Not a selector this browser knows: the next way.
        }
      }
    }
    /** In a browser's own modal dialog, which is above everything Relay can draw. */
    const inModal = (el) => {
      try {
        return !!el.closest("dialog:modal");
      } catch {
        return false;
      }
    };
    /** What can be seen of it: null when it's off the screen, scrolled out of its box, or covered. */
    function seen(el) {
      if (!el.isConnected || !drawn(el) || inModal(el)) return null;
      const r = el.getBoundingClientRect();
      const left = Math.max(r.left, 0);
      const top = Math.max(r.top, 0);
      const right = Math.min(r.right, innerWidth);
      const bottom = Math.min(r.bottom, innerHeight);
      if (right - left < 2 || bottom - top < 2) return null;
      const at = (x, y) => {
        // What's on top there, but for Relay's own marker and bubble.
        const over = document.elementsFromPoint(x, y).find((e) => e !== tipHost);
        return over && (el.contains(over) || over.contains(el));
      };
      const x = (left + right) / 2;
      const y = (top + bottom) / 2;
      return at(x, y) || at(left + 1.5, y) || at(right - 1.5, y) || at(x, top + 1.5) || at(x, bottom - 1.5) ? { left, top, right, bottom } : null;
    }
    /** Where a marker goes beside: a control's own box, else its words' (a heading's box is as wide as the page). */
    function wordsOf(el, box) {
      if (el.matches(REACHABLE)) return box;
      const range = document.createRange();
      range.selectNodeContents(el);
      const r = range.getBoundingClientRect();
      const inner = { left: Math.max(r.left, box.left), top: Math.max(r.top, box.top), right: Math.min(r.right, box.right), bottom: Math.min(r.bottom, box.bottom) };
      return inner.right - inner.left > 2 && inner.bottom - inner.top > 2 ? inner : box;
    }
    const put = (el, x, y) => {
      el.style.setProperty("left", Math.round(x) + "px");
      el.style.setProperty("top", Math.round(y) + "px");
    };

    /** Everything back in its place, once a frame at most. */
    function layout() {
      frameId = 0;
      for (const tip of list) {
        let box = tip.el && seen(tip.el);
        if (box && tip.marker) box = wordsOf(tip.el, box);
        if (tip.marker) {
          tip.marker.hidden = !box;
          if (box) {
            const rtl = getComputedStyle(tip.el).direction === "rtl";
            const size = 24;
            // Beside it, else in the corner of what's too wide to have anything beside it.
            const beside = rtl ? box.left - size - 2 : box.right + 2;
            const fits = beside >= 0 && beside + size <= innerWidth;
            put(tip.marker, fits ? beside : rtl ? box.left + 2 : box.right - size - 2, fits ? (box.top + box.bottom - size) / 2 : box.top + 2);
          }
        }
        if (tip === current) {
          if (!box) close();
          else if (!tip.marker) place([box], box, tip.side);
          else {
            // Clear of the element and its marker, else (one that fills the screen) of the marker.
            const mark = tip.marker.getBoundingClientRect();
            const both = { left: Math.min(box.left, mark.left), top: Math.min(box.top, mark.top), right: Math.max(box.right, mark.right), bottom: Math.max(box.bottom, mark.bottom) };
            place([both, mark], mark, tip.side);
          }
        }
      }
    }
    const refresh = () => {
      if (!frameId && list.length) frameId = requestAnimationFrame(layout);
    };
    /** The bubble beside the first of `boxes` with room, on the side asked for if it can be, pointing at `aim`; never off the screen. */
    function place(boxes, aim, side) {
      const w = bubble.offsetWidth;
      const h = bubble.offsetHeight;
      const midX = (aim.left + aim.right) / 2;
      const midY = (aim.top + aim.bottom) / 2;
      const keep = (v, size, room) => Math.max(EDGE, Math.min(v, room - size - EDGE));
      const around = (box) => ({
        top: { x: keep(midX - w / 2, w, innerWidth), y: box.top - GAP - h },
        bottom: { x: keep(midX - w / 2, w, innerWidth), y: box.bottom + GAP },
        left: { x: box.left - GAP - w, y: keep(midY - h / 2, h, innerHeight) },
        right: { x: box.right + GAP, y: keep(midY - h / 2, h, innerHeight) },
      });
      const room = (p) => p && p.x >= EDGE && p.y >= EDGE && p.x + w <= innerWidth - EDGE && p.y + h <= innerHeight - EDGE;
      let chosen, spot;
      for (const box of boxes) {
        const at = around(box);
        chosen ||= [side, "top", "bottom", "right", "left"].find((s) => room(at[s]));
        spot ||= chosen && at[chosen];
      }
      if (!spot) {
        const { bottom } = around(aim);
        spot = { x: bottom.x, y: keep(bottom.y, h, innerHeight) };
      }
      put(bubble, spot.x, spot.y);
      bubble.dataset.side = chosen || "none";
      bubble.style.setProperty("--at-x", Math.max(12, Math.min(midX - spot.x, w - 12)) + "px");
      bubble.style.setProperty("--at-y", Math.max(12, Math.min(midY - spot.y, h - 12)) + "px");
    }

    function open(tip, spoken) {
      clearTimeout(closeTimer);
      clearTimeout(openTimer);
      if (current === tip) return;
      close();
      const parts = [];
      for (const [tag, words] of [["strong", tip.title], ["p", tip.text]])
        if (words) {
          const el = document.createElement(tag);
          el.dir = "auto";
          el.textContent = words;
          parts.push(el);
        }
      if (tip.action && /^https:\/\//.test(tip.action.url)) {
        const a = document.createElement("a");
        a.href = tip.action.url;
        a.rel = "noopener";
        a.dir = "auto";
        a.textContent = tip.action.label;
        a.addEventListener("click", () => report(tip.entryId, "clicked"));
        // From an element of the page, Tab went into the bubble: it goes back out where it left off.
        if (!tip.marker)
          a.addEventListener("keydown", (e) => {
            if (e.key !== "Tab") return;
            if (e.shiftKey) e.preventDefault();
            const back = tip.el;
            if (!e.shiftKey) close();
            focus(back);
          });
        parts.push(a);
      }
      bubble.replaceChildren(...parts);
      // After its marker, so Tab goes on into it.
      if (tip.marker) tip.marker.after(bubble);
      else shadow.append(bubble);
      bubble.hidden = false;
      current = tip;
      tip.marker?.setAttribute("aria-expanded", "true");
      say.textContent = spoken ? [tip.title, tip.text].filter(Boolean).join(". ") : "";
      layout();
      if (current === tip && !tip.opened) {
        tip.opened = true;
        report(tip.entryId, "opened");
      }
    }
    function close() {
      clearTimeout(openTimer);
      clearTimeout(closeTimer);
      if (!current) return;
      current.marker?.setAttribute("aria-expanded", "false");
      current = undefined;
      bubble.hidden = true;
      say.textContent = "";
    }
    // Time to move the pointer from the element into the bubble.
    const closeSoon = () => {
      clearTimeout(openTimer);
      clearTimeout(closeTimer);
      // Not while they're on its link by keyboard.
      closeTimer = setTimeout(() => shadow?.activeElement?.closest(".bubble") || close(), 250);
    };
    function focus(el) {
      moving = true;
      el.focus();
      moving = false;
    }

    /** Its element, listened to; or a marker beside it. */
    function attach(tip, el) {
      detach(tip);
      tip.el = el;
      sizes.observe(el);
      if (tip.show === "marker" || matchMedia("(hover: none)").matches || !reachable(el)) {
        const marker = document.createElement("button");
        marker.type = "button";
        marker.className = "marker";
        marker.textContent = "?";
        marker.hidden = true;
        marker.setAttribute("aria-label", text("hint") + ": " + (tip.title || tip.text));
        marker.setAttribute("aria-expanded", "false");
        marker.addEventListener("click", () => (current === tip ? close() : open(tip, true)));
        tip.marker = marker;
        shadow.insertBefore(marker, say);
        return;
      }
      const on = (name, run) => {
        el.addEventListener(name, run);
        tip.off.push(() => el.removeEventListener(name, run));
      };
      on("pointerenter", (e) => {
        if (e.pointerType === "touch") return;
        clearTimeout(closeTimer);
        clearTimeout(openTimer);
        // Passing over it isn't asking.
        openTimer = setTimeout(() => open(tip), 200);
      });
      on("pointerleave", closeSoon);
      on("pointerdown", close);
      on("focusin", (e) => {
        if (!moving && e.target.matches(":focus-visible")) open(tip, true);
      });
      on("focusout", (e) => {
        if (current === tip && e.relatedTarget !== tipHost) closeSoon();
      });
      on("keydown", (e) => {
        const link = current === tip && e.key === "Tab" && !e.shiftKey && !e.defaultPrevented && document.activeElement === el && bubble.querySelector("a");
        if (!link) return;
        e.preventDefault();
        clearTimeout(closeTimer);
        link.focus();
      });
    }
    function detach(tip) {
      if (current === tip) close();
      for (const off of tip.off) off();
      tip.off = [];
      if (tip.el) sizes.unobserve(tip.el);
      tip.el = undefined;
      tip.marker?.remove();
      tip.marker = undefined;
    }
    /** Looks for every element again: the page changed. */
    function search() {
      searchTimer = undefined;
      for (const tip of list) {
        const el = find(tip);
        if (el !== tip.el) {
          if (el) attach(tip, el);
          else detach(tip);
        }
        if (el && tip.check) {
          tip.check = false;
          clearTimeout(tip.timer);
          report(tip.entryId, "found", { version: tip.version });
        }
      }
      refresh();
    }
    const changed = () => {
      searchTimer ??= setTimeout(search, 120);
    };
    /** Ten seconds in front of someone without its element: said once. */
    function wait(tip) {
      tip.timer = setTimeout(() => {
        if (document.hidden) return wait(tip);
        if (tip.check) report(tip.entryId, "missing", { version: tip.version, pageUrl: tip.page });
      }, 10000);
    }
    const escape = (e) => {
      if (e.key !== "Escape" || !current) return;
      const back = document.activeElement === tipHost && (current.marker || current.el);
      close();
      if (back) focus(back);
    };
    const outside = (e) => {
      if (current?.marker && e.target !== tipHost) close();
    };
    const listeners = [
      ["scroll", refresh, true],
      ["resize", refresh, false],
      ["transitionend", refresh, true],
      ["keydown", escape, true],
      ["pointerdown", outside, true],
    ];
    function start() {
      tipHost = document.createElement("relay-tooltips");
      tipHost.hidden = true;
      // Open, as the banner's: it holds only public text, which tests and tools can read.
      shadow = tipHost.attachShadow({ mode: "open" });
      const sheets = [config().api + "/messenger/tooltip.css", config().api + "/messenger/theme.css?workspace=" + encodeURIComponent(config().workspaceId) + "&brand=" + encodeURIComponent(config().brandId)].map((href) => {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = href;
        shadow.append(link);
        return new Promise((resolve) => (link.onload = resolve));
      });
      bubble = document.createElement("div");
      bubble.className = "bubble";
      bubble.hidden = true;
      bubble.addEventListener("pointerenter", () => clearTimeout(closeTimer));
      for (const name of ["pointerleave", "focusout"]) bubble.addEventListener(name, () => current && !current.marker && closeSoon());
      say = document.createElement("div");
      say.className = "say";
      say.setAttribute("role", "status");
      shadow.append(say, bubble);
      const mine = tipHost;
      document.body.append(tipHost);
      // Nothing shows without its styles.
      void Promise.all(sheets).then(() => {
        mine.hidden = false;
        if (mine === tipHost) refresh();
      });
      observer = new MutationObserver(changed);
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
      sizes = new ResizeObserver(refresh);
      sizes.observe(document.documentElement);
      for (const [name, run, capture] of listeners) addEventListener(name, run, { capture, passive: true });
    }
    function stop() {
      if (!tipHost) return;
      close();
      observer.disconnect();
      sizes.disconnect();
      for (const [name, run, capture] of listeners) removeEventListener(name, run, { capture });
      clearTimeout(searchTimer);
      cancelAnimationFrame(frameId);
      searchTimer = undefined;
      frameId = 0;
      tipHost.remove();
      tipHost = undefined;
    }
    return {
      /** The tooltips for this page; those already on it stay as they are. */
      show(next) {
        const page = location.origin + location.pathname;
        const same = (a, b) => a.page === page && a.key === JSON.stringify(b);
        // Its text or element is what makes it the same one, not whether to say it was found.
        const mine = next.map(({ check, ...t }) => list.find((x) => same(x, t)) || { ...t, check, page, key: JSON.stringify(t), off: [], fresh: true });
        for (const tip of list)
          if (!mine.includes(tip)) {
            clearTimeout(tip.timer);
            detach(tip);
          }
        list = mine;
        if (!list.length) return stop();
        if (!tipHost) start();
        for (const tip of list)
          if (tip.fresh) {
            tip.fresh = false;
            if (tip.check) wait(tip);
          }
        search();
      },
    };
  };
})();

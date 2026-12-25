/**
 * What Relay's tooltips, tours and builder (phase 13 O7a, O8a, O8b; docs/OUTBOUND_STEP11.md, 13, 14) share: an
 * element of the customer's page found, what can be seen of it, and a bubble beside it. Loaded by
 * loader.js with whichever of them the page has. The page is only read, never changed.
 */
(() => {
  "use strict";
  window.Relay.elements = (() => {
    const GAP = 10;
    const EDGE = 8;
    const NAMED = "button,a[href],summary,label,[role=button],[role=link],[role=menuitem],[role=tab],input[type=button],input[type=submit]";
    const OURS = /^relay-(tooltips|tour|builder)$/;
    const words = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
    const drawn = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible";

    /** Everything on the page one way finds, drawn or not. */
    function matches(t) {
      try {
        return t.by === "text"
          ? [...document.querySelectorAll(NAMED)].filter((el) => words(el.matches("input") ? el.value : el.textContent) === words(t.value))
          : [...document.querySelectorAll(t.by === "tag" ? '[data-relay-target="' + CSS.escape(t.value) + '"]' : t.value)];
      } catch {
        // Not a selector this browser knows: the next way.
        return [];
      }
    }
    /** The first element on the page that one of its ways finds, in order. */
    function find(targets) {
      for (const t of targets) {
        const el = matches(t).find(drawn);
        if (el) return el;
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
        // What's on top there, but for what Relay draws itself.
        const over = document.elementsFromPoint(x, y).find((e) => !OURS.test(e.localName));
        return over && (el.contains(over) || over.contains(el));
      };
      const x = (left + right) / 2;
      const y = (top + bottom) / 2;
      return at(x, y) || at(left + 1.5, y) || at(right - 1.5, y) || at(x, top + 1.5) || at(x, bottom - 1.5) ? { left, top, right, bottom } : null;
    }
    const put = (el, x, y) => {
      el.style.setProperty("left", Math.round(x) + "px");
      el.style.setProperty("top", Math.round(y) + "px");
    };

    /** The bubble beside the first of `boxes` with room, on the side asked for if it can be, pointing at `aim`; never off the screen. */
    function place(bubble, boxes, aim, side) {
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

    return { NAMED, matches, find, drawn, seen, put, place };
  })();
})();

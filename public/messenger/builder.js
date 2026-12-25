/**
 * Relay's builder on the customer's page (phase 13 O8b; docs/OUTBOUND_STEP14.md), loaded by loader.js
 * only in a tab a teammate opened from Relay. It holds Relay's own panel (builder.html, a frame the
 * page can't read), lets the teammate point at an element, works out ways to find it again, and
 * plays the tour or tooltip on the real page. Nothing it plays is told to Relay, and nothing on the
 * page is changed: while an element is chosen, a sheet over the page takes the presses.
 */
(() => {
  "use strict";
  window.Relay.builder = ({ config, code, text, elements, load, done }) => {
    const { NAMED, matches, find, drawn, seen, put } = elements;
    const CONTROL = NAMED + ",input,select,textarea,[role=checkbox],[role=switch],[contenteditable]";
    const TRYING = "relay:builder:tour";
    const PLACE = "relay:builder:tour-step";
    const channel = crypto.randomUUID();
    const api = config().api;
    let watched, told, at, picking, trying, tours, tips, happened, tried;

    /* ---------------------------------------------------------------- */
    /* The panel                                                         */

    const make = (tag, className) => Object.assign(document.createElement(tag), { className });
    const host = document.createElement("relay-builder");
    host.hidden = true;
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("link");
    style.rel = "stylesheet";
    style.href = api + "/messenger/builder.css";
    style.onload = () => (host.hidden = false);
    const sheet = make("div", "sheet");
    sheet.tabIndex = -1;
    sheet.hidden = true;
    const box = make("div", "box");
    box.hidden = true;
    const label = make("div", "label");
    label.hidden = true;
    const frame = make("iframe", "panel");
    frame.title = "Relay: build on your site";
    frame.src = api + "/messenger/builder.html?" + new URLSearchParams({ workspace: config().workspaceId, brand: config().brandId, parent: location.origin, channel });
    shadow.append(style, sheet, box, label, frame);
    document.body.append(host);
    const post = (type, data) => frame.contentWindow?.postMessage({ relay: channel, type, ...data }, api);

    const kept = (key) => {
      try {
        return JSON.parse(sessionStorage.getItem(key) || "null");
      } catch {
        return null;
      }
    };
    const keep = (key, value) => {
      try {
        if (value) sessionStorage.setItem(key, JSON.stringify(value));
        else sessionStorage.removeItem(key);
      } catch {
        // No storage here: a tour tried goes no further than this page.
      }
    };

    /* ---------------------------------------------------------------- */
    /* Choosing an element                                               */

    /** What's under the pointer: the button or link rather than the words or picture in it. */
    function under(x, y) {
      const el = document.elementsFromPoint(x, y).find((e) => e !== host && !/^relay-/.test(e.localName));
      if (!el || el === document.body || el === document.documentElement) return;
      const control = el.closest(CONTROL);
      if (control) return control;
      const svg = el.closest("svg");
      return svg || el;
    }
    const wordsOf = (el) => (el.getAttribute("aria-label") || (el.matches("input") ? el.value || el.placeholder : el.textContent) || "").replace(/\s+/g, " ").trim().slice(0, 60);
    const kindOf = (el) => (el.matches("a[href],[role=link]") ? "Link" : el.matches("button,[role=button],input[type=button],input[type=submit],summary") ? "Button" : el.matches("input,textarea,select,[contenteditable]") ? "Field" : el.matches("h1,h2,h3,h4,h5,h6") ? "Heading" : el.matches("img,svg,picture,video,canvas") ? "Picture" : el.matches("iframe") ? "Embedded page" : "Part of the page");
    const describe = (el) => kindOf(el) + (wordsOf(el) ? ": " + wordsOf(el) : "");
    function outline(el, words) {
      const r = el && seen(el);
      box.hidden = !r;
      label.hidden = !r || !words;
      if (!r) return;
      put(box, r.left - 3, r.top - 3);
      box.style.setProperty("width", r.right - r.left + 6 + "px");
      box.style.setProperty("height", r.bottom - r.top + 6 + "px");
      if (!words) return;
      label.textContent = words;
      put(label, Math.max(4, Math.min(r.left - 3, innerWidth - label.offsetWidth - 4)), r.top > label.offsetHeight + 10 ? r.top - label.offsetHeight - 8 : Math.min(r.bottom + 8, innerHeight - label.offsetHeight - 4));
    }
    const point = (el) => {
      picking.el = el;
      outline(el, el && describe(el));
    };
    const stop = (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    /** Before the page hears of it: the sheet's presses are only the panel's, never the page's. */
    function pointer(e) {
      if (!e.composedPath().includes(sheet)) return;
      stop(e);
      // The browser says "over", too, for a pointer that was still when the sheet came.
      if (e.type === "pointermove" || e.type === "pointerover") {
        const el = under(e.clientX, e.clientY);
        if (e.type === "pointerover" && picking.el) return;
        picking.inner = [];
        point(el);
      } else if (e.type === "click") {
        const el = under(e.clientX, e.clientY);
        // One widened to with the arrow keys stays the one.
        if (!picking.inner.length) point(el);
        if (picking.el) choose(picking.el);
      } else if (e.type === "wheel") {
        let n = document.elementsFromPoint(e.clientX, e.clientY).find((x) => x !== host);
        while (n && n !== document.body && !(/(auto|scroll)/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight)) n = n.parentElement;
        (n && n !== document.body ? n : document.scrollingElement).scrollBy(e.deltaX, e.deltaY);
        point(under(e.clientX, e.clientY));
      }
    }
    const POINTERS = ["pointermove", "pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "auxclick", "contextmenu", "touchstart", "touchend", "wheel", "mousemove", "pointerover", "mouseover"];
    function key(e) {
      if (e.key === "Escape") {
        stop(e);
        unpick();
        frame.focus();
        return post("pickCancelled");
      }
      const { el, inner } = picking;
      if (!el || !["ArrowUp", "ArrowDown", "Enter"].includes(e.key)) return;
      stop(e);
      if (e.key === "Enter") return choose(el);
      if (e.key === "ArrowDown") return inner.length && point(inner.pop());
      const out = el.parentElement;
      if (!out || out === document.body) return;
      inner.push(el);
      point(out);
    }
    function pick() {
      if (picking) return;
      picking = { inner: [] };
      sheet.hidden = false;
      sheet.focus({ preventScroll: true });
      outline();
      for (const name of POINTERS) addEventListener(name, pointer, { capture: true, passive: false });
      addEventListener("keydown", key, true);
    }
    function unpick() {
      if (!picking) return;
      picking = undefined;
      sheet.hidden = true;
      outline();
      for (const name of POINTERS) removeEventListener(name, pointer, { capture: true });
      removeEventListener("keydown", key, true);
    }
    function choose(el) {
      const ways = waysTo(el);
      const said = describe(el);
      unpick();
      frame.focus();
      post("picked", { ways, label: said, embedded: el.matches("iframe,object,embed"), path: location.pathname + location.search });
    }

    /** One that a build tool or a framework made up, and will again. */
    const madeUp = (s) => /\d{3,}|[0-9a-f]{8,}|^:|:$|^(css|sc|jsx|mui|radix|headlessui|ember|react-aria|ext-gen|yui)[-_:]|(^|[-_])[a-z\d]*([a-z]\d+[a-z]|\d[a-z]+\d)[a-z\d]*$/i.test(s);
    const attribute = (el, name) => {
      const value = el.getAttribute(name);
      return value && value.length <= 120 && !/[{}<;\n]/.test(value) && !madeUp(value) ? "[" + name + '="' + value.replace(/["\\]/g, "\\$&") + '"]' : "";
    };
    const byId = (el) => (el.id && !madeUp(el.id) ? "#" + CSS.escape(el.id) : "");
    const byTest = (el) => ["data-testid", "data-test", "data-test-id", "data-cy", "data-qa"].map((n) => attribute(el, n)).find(Boolean) || "";
    /** Where it is, from the nearest part of the page with a name of its own: it breaks when the page is rearranged. */
    function placeOf(el) {
      const parts = [];
      for (let n = el; n && n !== document.body; n = n.parentElement) {
        const named = n !== el && (byId(n) || byTest(n));
        if (named) {
          parts.unshift(named);
          break;
        }
        const same = n.parentElement ? [...n.parentElement.children].filter((x) => x.localName === n.localName) : [];
        parts.unshift(CSS.escape(n.localName) + (same.length > 1 ? ":nth-of-type(" + (same.indexOf(n) + 1) + ")" : ""));
      }
      return parts.join(" > ");
    }
    /**
     * Up to three ways to find it again, the steadiest first. Each finds this element here and now;
     * `count` says how many it finds on this page, and `fragile` that the page changing can break it.
     */
    function waysTo(el) {
      const out = [];
      const add = (by, value, fragile = false) => {
        if (!value || value.length > (by === "text" ? 80 : by === "tag" ? 60 : 300) || /[{}<;]/.test(by === "selector" ? value : "") || out.some((w) => w.by === by && w.value === value)) return;
        const found = matches({ by, value });
        if (found.find(drawn) === el) out.push({ by, value, count: found.filter(drawn).length, fragile });
      };
      add("tag", el.dataset.relayTarget);
      add("selector", byId(el));
      add("selector", byTest(el));
      const tag = CSS.escape(el.localName);
      if (attribute(el, "name")) add("selector", tag + attribute(el, "name"));
      if (el.matches(NAMED)) add("text", (el.matches("input") ? el.value : el.textContent).replace(/\s+/g, " ").trim());
      if (attribute(el, "aria-label")) add("selector", tag + attribute(el, "aria-label"));
      if (el.localName === "a" && attribute(el, "href")) add("selector", "a" + attribute(el, "href"));
      // The ones that find only it come first; where it is on the page comes last, if there's need of it.
      out.sort((a, b) => (a.count > 1) - (b.count > 1));
      if (out.length < 3 && !out.some((w) => w.count === 1 && w.by !== "text")) add("selector", placeOf(el), true);
      return out.slice(0, 3);
    }

    /* ---------------------------------------------------------------- */
    /* What the panel is on: its page, and whether its element is there  */

    function look() {
      const path = location.pathname + location.search;
      if (path !== at) {
        at = path;
        post("page", { path });
      }
      if (!watched) return;
      const el = watched.length ? find(watched) : undefined;
      const now = JSON.stringify([watched, watched.map((t) => matches(t).filter(drawn).length), !!el]);
      if (now !== told) {
        told = now;
        post("found", { targets: watched, counts: JSON.parse(now)[1] });
      }
      if (!picking && !trying) outline(el);
    }
    const refresh = () => !picking && !trying && watched && outline(find(watched));
    const looking = setInterval(look, 700);
    addEventListener("scroll", refresh, { capture: true, passive: true });
    addEventListener("resize", refresh);

    /* ---------------------------------------------------------------- */
    /* Trying it: drawn as customers get it, and told to nobody          */

    function ended(state, stepId) {
      if (!trying) return;
      trying = undefined;
      keep(TRYING);
      post("tried", (tried = { state, stepId }));
    }
    async function preview(what) {
      unpick();
      untry();
      outline();
      trying = what;
      happened = false;
      if (what.kind === "tooltip") {
        await load("tooltips");
        tips ||= window.Relay.tooltips({ config, text, report() {}, elements });
        if (trying === what) tips.show([{ entryId: "try", version: 0, check: false, ...what.tooltip }]);
        return;
      }
      keep(TRYING, what);
      await load("tours");
      tours ||= window.Relay.tours({
        config,
        text,
        key: () => PLACE,
        busy: () => false,
        elements,
        async ask({ action }) {
          if (action === "resume") return { tour: trying && tourOf(trying) };
          const yes = happened;
          happened = false;
          return { happened: yes };
        },
        tell({ action, stepId }) {
          if (action === "step") {
            if (trying) trying.step = stepId;
            post("tried", (tried = { state: "step", stepId }));
          } else if (action !== "chose") ended(action, stepId);
        },
      });
      if (trying !== what) return;
      if (what.resumed) await tours.resume();
      else tours.start(tourOf(what), Math.max(0, what.steps.findIndex((s) => s.id === what.from)));
      if (!tours.running()) ended("closed");
    }
    const tourOf = ({ steps, plain }) => ({ entryId: "try", version: 0, steps, plain });
    function untry() {
      if (!trying) return;
      trying = undefined;
      keep(TRYING);
      keep(PLACE);
      tours?.stop();
      tips?.show([]);
    }
    /** What a step waits for: the site did it, or the teammate says it's as if it had. */
    function happen() {
      happened = true;
      tours?.check();
    }

    /* ---------------------------------------------------------------- */

    function close() {
      untry();
      unpick();
      clearInterval(looking);
      removeEventListener("scroll", refresh, { capture: true });
      removeEventListener("resize", refresh);
      removeEventListener("message", hear);
      host.remove();
      done();
    }
    function hear(event) {
      if (event.source !== frame.contentWindow || event.origin !== api || event.data?.relay !== channel) return;
      const { type, ...data } = event.data;
      if (type === "ready") {
        at = location.pathname + location.search;
        post("initialize", { code: code || null, path: at, trying: !!trying });
        code = null;
      }
      // On a page a preview went on to, it may have shown its step before the panel was there.
      if (type === "listening" && tried) post("tried", tried);
      if (type === "place") {
        frame.dataset.side = data.side === "left" ? "left" : "right";
        frame.toggleAttribute("data-small", !!data.small);
        if (data.small) frame.style.setProperty("height", Math.max(40, Math.min(240, Number(data.height) || 60)) + "px");
        else frame.style.removeProperty("height");
      }
      if (type === "watch") {
        watched = data.targets;
        told = undefined;
        look();
        if (data.show && !trying) find(watched || [])?.scrollIntoView({ block: "center", behavior: "smooth" });
      }
      if (type === "pick") pick();
      if (type === "unpick") unpick();
      if (type === "try") preview(data).catch(() => ended("failed"));
      if (type === "untry") {
        untry();
        look();
      }
      if (type === "happened") happen();
      if (type === "go") {
        const to = new URL(String(data.path), location.origin);
        if (to.origin === location.origin) location.assign(to.href);
      }
      if (type === "close") close();
    }
    addEventListener("message", hear);
    // A tour being tried goes on on the next page, as it does for customers.
    const was = kept(TRYING);
    if (was) preview({ ...was, resumed: true }).catch(() => ended("failed"));
    return {
      track(name) {
        const step = trying?.steps?.find((s) => s.id === trying.step);
        if (step?.advance === "event" && step.event === name) happen();
      },
    };
  };
})();

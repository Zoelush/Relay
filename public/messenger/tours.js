/**
 * Relay's product tours (phase 13 O8a; docs/OUTBOUND_STEP13.md), loaded by loader.js only once there
 * is one. A step is drawn beside an element of the page, or in the middle of the window, in a shadow
 * root of its own (tour.css). Nothing on the page is changed or blocked: it's looked at, scrolled to
 * and listened to. One tour at a time; where they are in it is kept for this tab, so it goes on on
 * the next page. A step whose element isn't there for ten seconds ends the tour quietly, and says so
 * to Relay.
 */
(() => {
  "use strict";
  /**
   * `ask(body)`: tells Relay, and waits for its answer; `tell(body)`: just tells it, even as the page
   * goes; `key()`: where this tab keeps its place; `busy()`: whether the messenger is open.
   */
  window.Relay.tours = ({ config, text, key, busy, ask, tell, elements: { find, seen, put, place } }) => {
    const WAIT = 10000;
    const LEFT = 30 * 60000;
    const TYPED = "input:not([type=button],[type=submit],[type=checkbox],[type=radio]),textarea,select,[contenteditable]";
    // Tours that would start by themselves here; the one they're in.
    let offers = [];
    let run;
    let starting = false;
    let tourHost, shadow, ring, bubble, say, observer, sizes, frameId, searchTimer, alive;

    /** Whether this is the page a step names: its path, and its query if it has one. */
    const here = (page) => {
      const u = new URL(page, location.origin);
      const path = (p) => p.replace(/\/+$/, "") || "/";
      return path(u.pathname) === path(location.pathname) && (!u.search || u.search === location.search);
    };
    const typing = () => !!document.activeElement?.matches(TYPED);
    const modal = (el) => !!el.closest("dialog[open]") && !seen(el);
    /** Off the screen, rather than under something. */
    const away = (el) => {
      const r = el.getBoundingClientRect();
      return r.bottom < 2 || r.right < 2 || r.top > innerHeight - 2 || r.left > innerWidth - 2;
    };

    /* What this tab remembers. */
    function save() {
      // Off on a page of their own choosing, they're leaving it: the half hour runs on.
      if (!run.off) run.at = Date.now();
      try {
        sessionStorage.setItem(key(), JSON.stringify({ entryId: run.tour.entryId, step: run.step.id, shown: run.shown || run.resumed, went: run.went, at: run.at }));
      } catch {
        // No storage here: the tour ends with the page.
      }
    }
    function forget() {
      try {
        sessionStorage.removeItem(key());
      } catch {
        // Nothing was kept.
      }
    }
    function remembered() {
      try {
        return JSON.parse(sessionStorage.getItem(key()) || "null");
      } catch {
        return null;
      }
    }
    const about = (action, more) => ({ action, entryId: run.tour.entryId, version: run.tour.version, stepId: run.step.id, ...more });

    /* ---------------------------------------------------------------- */
    /* One that starts by itself                                         */

    function look() {
      if (starting || busy() || typing()) return;
      for (const o of offers) {
        if (o.page && !here(o.page)) continue;
        const el = o.targets.length ? find(o.targets) : document.body;
        if (!el) continue;
        clearTimeout(o.timer);
        o.timer = undefined;
        // It's there, under something: once that has gone.
        if (o.targets.length && !seen(el) && !(away(el) && !modal(el))) continue;
        starting = true;
        offers = offers.filter((x) => x !== o);
        ask({ action: "start", id: o.id })
          .then(({ tour }) => {
            starting = false;
            if (run || !tourHost) return;
            if (tour) begin(tour, false);
            else if (offers.length) changed();
            else stop();
          })
          .catch(() => {
            starting = false;
          });
        return;
      }
    }
    /** Ten seconds in front of someone without its first element: said once. */
    function absent(o) {
      o.timer = setTimeout(() => {
        if (document.hidden || busy() || run) return absent(o);
        if (!offers.includes(o) || (o.page && !here(o.page)) || find(o.targets)) return;
        tell({ action: "absent", id: o.id, version: o.version });
      }, WAIT);
    }

    /* ---------------------------------------------------------------- */
    /* The one they're in                                                */

    function begin(tour, asked, at = 0) {
      start();
      // One tour is enough for this page.
      for (const o of offers) clearTimeout(o.timer);
      offers = [];
      run = { tour, back: document.activeElement };
      go(at, asked);
    }
    /** On to a step (-1: the end). `moved`: by a button of the tour, so its place is where they are. */
    function go(i, moved, resumed) {
      if (i < 0) return finish();
      leave();
      Object.assign(run, { i, step: run.tour.steps[i], moved, el: undefined, shown: false, resumed: !!resumed });
      hide();
      const { step } = run;
      if (run.went !== step.id) run.went = undefined;
      const elsewhere = !!step.page && !here(step.page);
      // They've seen this step, and went somewhere else: it's there if they come back.
      run.off = elsewhere && run.resumed;
      save();
      if (elsewhere && !run.off) {
        // Taken there already, and the site sent them somewhere else.
        if (run.went) return gone();
        const travel = () => {
          run.went = step.id;
          save();
          location.assign(new URL(step.page, location.origin).href);
        };
        if (moved) return travel();
        // What they pressed may be taking them there: a moment for it.
        run.travel = setTimeout(() => !here(step.page) && travel(), 2000);
      }
      locate();
    }
    /** Nothing of the last step's still running. */
    function leave() {
      for (const t of ["absent", "travel", "poll", "settling"]) {
        clearTimeout(run[t]);
        run[t] = undefined;
      }
      if (run.el) sizes.unobserve(run.el);
    }
    const next = (to, moved) => {
      const { steps } = run.tour;
      const at = to === "end" ? -1 : to === "next" ? run.i + 1 : steps.findIndex((s) => s.id === to);
      go(at < steps.length ? at : -1, moved);
    };
    function finish() {
      tell(about("finished"));
      end();
    }
    function gone() {
      tell(about("missing"));
      end();
    }
    function closed() {
      tell(about("closed"));
      end();
    }
    function end() {
      const inside = document.activeElement === tourHost;
      const { back } = run;
      leave();
      forget();
      run = undefined;
      hide();
      if (inside && back?.isConnected) back.focus({ preventScroll: true });
      stop();
    }

    /** Its element looked for: found, it's drawn beside it; not, there are ten seconds for it to come. */
    function locate() {
      const { step } = run;
      if (step.page && !here(step.page)) return hide();
      run.off = false;
      if (step.targets.length) {
        const el = find(step.targets);
        if (el !== run.el) {
          if (run.el) sizes.unobserve(run.el);
          run.el = el;
          if (el) sizes.observe(el);
        }
        if (!el) {
          hide();
          run.absent ||= setTimeout(function late() {
            if (document.hidden) run.absent = setTimeout(late, WAIT);
            else gone();
          }, WAIT);
          return;
        }
        clearTimeout(run.absent);
        run.absent = undefined;
        if (run.scrolled !== step.id) {
          run.scrolled = step.id;
          if (!seen(el)) {
            // On its way there, it isn't drawn at the foot of the window.
            run.settling = setTimeout(() => {
              run.settling = undefined;
              refresh();
            }, 800);
            el.scrollIntoView({ block: "center", inline: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
          }
        }
      }
      refresh();
    }
    function hide() {
      if (!bubble) return;
      bubble.hidden = true;
      ring.hidden = true;
    }
    /** Everything in its place, once a frame at most. */
    function layout() {
      frameId = 0;
      if (!run || tourHost.hidden || (run.step.page && !here(run.step.page))) return;
      const { step, el } = run;
      const box = el && seen(el);
      if (step.targets.length && !box && (run.settling || !(el && away(el) && !modal(el)))) return hide();
      if (bubble.dataset.step !== step.id) draw(step);
      bubble.hidden = false;
      ring.hidden = !box;
      if (box) {
        const pad = 4;
        put(ring, box.left - pad, box.top - pad);
        ring.style.setProperty("width", box.right - box.left + pad * 2 + "px");
        ring.style.setProperty("height", box.bottom - box.top + pad * 2 + "px");
        place(bubble, [box], box, step.side);
      } else {
        // No element, in the middle; scrolled away from it, at the foot of the window.
        bubble.dataset.side = "none";
        put(bubble, (innerWidth - bubble.offsetWidth) / 2, step.targets.length ? innerHeight - bubble.offsetHeight - 16 : Math.max(8, (innerHeight - bubble.offsetHeight) / 2));
      }
      if (!run.shown) shown();
    }
    function shown() {
      const { step } = run;
      run.shown = true;
      save();
      if (!run.resumed) tell(about("step"));
      const at = document.activeElement;
      if (run.moved || !at || at === document.body || at === tourHost) bubble.focus({ preventScroll: true });
      else say.textContent = [step.title, step.text].filter(Boolean).join(". ");
      if (step.advance === "event") poll(run.resumed ? 0 : 3000, 0);
    }
    /** Whether the event this step waits for has happened: often at first, then less so. */
    function poll(after, asked) {
      const mine = run;
      const { step } = run;
      clearTimeout(run.poll);
      run.poll = setTimeout(() => {
        if (document.hidden) return poll(3000, asked);
        ask(about("happened"))
          .then((r) => {
            if (run !== mine || run.step !== step) return;
            if (r.happened) next(step.then, false);
            else poll(asked < 40 ? 3000 : 10000, asked + 1);
          })
          .catch((e) => {
            if (run !== mine || run.step !== step) return;
            // Paused, or no longer theirs.
            if (e.code === "OUTBOUND_NOT_FOUND") end();
            else poll(10000, asked + 1);
          });
      }, after);
    }

    const make = (tag, words, className) => {
      const el = document.createElement(tag);
      if (words) {
        el.textContent = words;
        el.dir = "auto";
      }
      if (className) el.className = className;
      return el;
    };
    const press = (el, act) => {
      el.type = "button";
      el.addEventListener("click", act);
      return el;
    };
    function draw(step) {
      const { tour, i } = run;
      const parts = [];
      const x = press(make("button", "✕", "close"), closed);
      x.setAttribute("aria-label", text("endTour"));
      if (step.title) parts.push(Object.assign(make("strong", step.title), { id: "title" }));
      parts.push(Object.assign(make("p", step.text), { id: "text" }));
      const foot = make("div", "", "foot");
      if (tour.plain && tour.steps.length > 1) foot.append(make("small", text("progress").replace("{n}", i + 1).replace("{max}", tour.steps.length)));
      const actions = make("div", "", "actions");
      if (step.advance === "button") {
        const last = step.then === "end" || (step.then === "next" && i === tour.steps.length - 1);
        const list = step.buttons.length ? step.buttons : [{ label: text(last ? "done" : "next"), to: step.then }];
        list.forEach((b, j) =>
          actions.append(
            press(make("button", b.label, j ? "other" : "main"), () => {
              if (step.buttons.length) tell(about("chose", { choice: j }));
              next(b.to, true);
            }),
          ),
        );
      } else if (step.targets.length) {
        // By keyboard, from here to what they're asked to use.
        actions.append(
          press(make("button", text("goTo"), "skip"), () => {
            const el = run?.el;
            const to = el && [el, ...el.querySelectorAll("a[href],button,input,select,textarea,summary,[tabindex]")].find((e) => e.tabIndex >= 0 && !e.matches(":disabled"));
            to?.focus();
          }),
        );
      }
      if (foot.firstChild || actions.firstChild) foot.append(actions);
      if (foot.firstChild) parts.push(foot);
      bubble.replaceChildren(...parts, x);
      bubble.dir = getComputedStyle(document.documentElement).direction;
      bubble.dataset.step = step.id;
      bubble.setAttribute("aria-labelledby", step.title ? "title" : "text");
      if (step.title) bubble.setAttribute("aria-describedby", "text");
      else bubble.removeAttribute("aria-describedby");
      say.textContent = "";
    }

    /* ---------------------------------------------------------------- */
    /* Watching the page                                                 */

    const refresh = () => {
      if (!frameId && run) frameId = requestAnimationFrame(layout);
    };
    function search() {
      searchTimer = undefined;
      if (run) locate();
      else look();
    }
    const changed = () => {
      searchTimer ??= setTimeout(search, 120);
    };
    const clicked = (e) => {
      if (run?.shown && run.step.advance === "press" && run.el && e.composedPath().includes(run.el)) next(run.step.then, false);
    };
    const escape = (e) => {
      if (e.key === "Escape" && run?.shown && !bubble.hidden && [tourHost, document.body, null].includes(document.activeElement)) closed();
    };
    const keep = () => run && save();
    const listeners = [
      ["scroll", refresh, true],
      ["resize", refresh, false],
      ["transitionend", refresh, true],
      ["focusout", changed, true],
      ["click", clicked, true],
      ["keydown", escape, false],
      ["pagehide", keep, false],
    ];
    function start() {
      if (tourHost) return;
      tourHost = document.createElement("relay-tour");
      tourHost.hidden = true;
      // Open, as the banner's: it holds only public text, which tests and tools can read.
      shadow = tourHost.attachShadow({ mode: "open" });
      const sheets = [config().api + "/messenger/tour.css", config().api + "/messenger/theme.css?workspace=" + encodeURIComponent(config().workspaceId) + "&brand=" + encodeURIComponent(config().brandId)].map((href) => {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = href;
        shadow.append(link);
        return new Promise((resolve) => (link.onload = resolve));
      });
      ring = make("div", "", "ring");
      bubble = make("div", "", "bubble");
      bubble.tabIndex = -1;
      bubble.setAttribute("role", "dialog");
      say = make("div", "", "say");
      say.setAttribute("role", "status");
      hide();
      shadow.append(ring, bubble, say);
      const mine = tourHost;
      document.body.append(tourHost);
      // Nothing shows without its styles.
      void Promise.all(sheets).then(() => {
        mine.hidden = false;
        if (mine === tourHost) refresh();
      });
      observer = new MutationObserver(changed);
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
      sizes = new ResizeObserver(refresh);
      sizes.observe(document.documentElement);
      for (const [name, act, capture] of listeners) addEventListener(name, act, { capture, passive: true });
      // While it's in front of them, they haven't left it.
      alive = setInterval(() => run && !document.hidden && save(), 60000);
    }
    /** Everything taken off the page; what the tab remembers stays. */
    function stop() {
      if (run) leave();
      run = undefined;
      for (const o of offers) clearTimeout(o.timer);
      offers = [];
      if (!tourHost) return;
      observer.disconnect();
      sizes.disconnect();
      for (const [name, act, capture] of listeners) removeEventListener(name, act, { capture });
      clearInterval(alive);
      clearTimeout(searchTimer);
      cancelAnimationFrame(frameId);
      searchTimer = undefined;
      frameId = 0;
      tourHost.remove();
      tourHost = undefined;
      bubble = undefined;
    }
    return {
      running: () => !!run,
      stop,
      /** Tours that may start by themselves on this page. */
      offer(list) {
        for (const o of offers) clearTimeout(o.timer);
        offers = run ? [] : list.map((o) => ({ ...o }));
        if (!offers.length) return run || starting ? undefined : stop();
        start();
        for (const o of offers) if (o.targets.length) absent(o);
        changed();
      },
      /** One they asked for, in place of any they're in; O8b: a preview may start at a step (`at`). */
      start(tour, at) {
        if (run) {
          if (run.tour.entryId !== tour.entryId) tell(about("closed"));
          leave();
          run = undefined;
        }
        begin(tour, true, at);
      },
      /** The one they were in on the last page of this tab. */
      async resume() {
        const was = remembered();
        if (!was) return;
        if (Date.now() - was.at > LEFT) return forget();
        const { tour } = await ask({ action: "resume", entryId: was.entryId });
        const i = tour ? tour.steps.findIndex((s) => s.id === was.step) : -1;
        if (run) return;
        if (i < 0) return forget();
        start();
        run = { tour, back: document.activeElement, went: was.went, at: was.at };
        go(i, false, was.shown);
      },
      /** The site tracked an event: perhaps the one a step waits for. */
      check() {
        if (run?.shown && run.step.advance === "event") poll(0, 0);
      },
    };
  };
})();

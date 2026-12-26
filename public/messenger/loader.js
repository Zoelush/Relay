/* Relay v2: dependency-free, asynchronous launcher. The full messenger loads on first open. */
(() => {
  "use strict";
  const pending = window.Relay?.q || [];
  let config, boot, host, root, button, badge, frame, channel, socket, custom;
  // Phase 13 O2: an outbound chat to open once the frame is ready. O3: the banner shown, if any.
  let pendingConversation, pendingPost, bannerHost;
  // Phase 13 O6b: the survey's card, if any, and those closed here (an answer on its way can't bring one back).
  let card, cardChannel, cardSurvey;
  const closedSurveys = new Set();
  let generation = 0,
    opened = false,
    retry = 0,
    reconnect,
    lastFocus,
    sound = false,
    notifications = false,
    openRequested,
    lastUnread,
    // Phase 13 O6a: unread conversations and unread news items share the launcher's badge.
    conversationsUnread = 0,
    newsUnread = 0,
    // Counts the messenger's own reports, so an older answer from `due` can't undo one.
    newsReports = 0;
  const messages = {
    en: {
      open: "Open support",
      unread: "unread conversations",
      news: "unread news",
      title: "Support messenger",
      alerts: "Browser reply alerts",
      prompt: "Allow this website to show alerts for support replies?",
      enable: "Enable browser alerts",
      dismiss: "Not now",
      reply: "You have a new support reply.",
      hint: "Hint",
      next: "Next",
      done: "Done",
      endTour: "End the tour",
      progress: "Step {n} of {max}",
      goTo: "Go to this part of the page",
    },
    ar: {
      open: "فتح الدعم",
      unread: "محادثات غير مقروءة",
      news: "أخبار غير مقروءة",
      title: "مراسلة الدعم",
      alerts: "تنبيهات المتصفح للردود",
      prompt: "هل تسمح لهذا الموقع بإظهار تنبيهات ردود الدعم؟",
      enable: "تفعيل تنبيهات المتصفح",
      dismiss: "ليس الآن",
      reply: "لديك رد جديد من الدعم.",
      hint: "تلميح",
      next: "التالي",
      done: "تم",
      endTour: "إنهاء الجولة",
      progress: "الخطوة {n} من {max}",
      goTo: "الانتقال إلى هذا الجزء من الصفحة",
    },
  };
  const text = (key) => {
    const locales = [
      building && (config?.locale || document.documentElement.lang).split("-")[0],
      boot?.locale,
      boot?.locale?.split("-")[0],
      boot?.brand.locale,
      boot?.brand.locale?.split("-")[0],
      "en",
    ];
    return messages[locales.find((x) => messages[x])][key];
  };
  const uid = () => crypto.randomUUID();
  // Phase 13 O8b: a teammate builds a tour or a tooltip on this page, from a link Relay gave them
  // (its code is taken out of the address at once). Until they close the panel, this tab is no
  // visitor's: nothing is booted, sent or shown.
  const BUILD = "relay:builder";
  const link = /[#&]relay-builder=([A-Za-z0-9_-]{43})$/.exec(location.hash);
  let building = !!link,
    builder;
  try {
    if (link) sessionStorage.setItem(BUILD, "1");
    building ||= !!sessionStorage.getItem(BUILD);
  } catch {
    // No storage here: on this page only.
  }
  if (link) history.replaceState(history.state, "", location.href.slice(0, -link[0].length));
  // Phase 13 O4d: from a campaign email's link, its token (taken out of the address at once), told to
  // Relay when the messenger first starts. Nothing here depends on it.
  let from = (/#relay-from=([\w.-]{20,1000})$/.exec(location.hash) || [])[1];
  if (from) history.replaceState(history.state, "", location.href.slice(0, -("#relay-from=" + from).length));
  const emit = (name, detail) =>
    window.dispatchEvent(new CustomEvent("relay:" + name, { detail }));
  const fail = (error) =>
    emit("error", {
      code: error.code || "NETWORK_ERROR",
      message: error.message,
    });
  const storageKey = () =>
    "relay:device:" + config.workspaceId + ":" + config.brandId;
  const device = () => {
    try {
      let v = localStorage.getItem(storageKey());
      if (!v) localStorage.setItem(storageKey(), (v = uid() + uid()));
      return v;
    } catch {
      return config.deviceToken || (config.deviceToken = uid() + uid());
    }
  };
  async function api(path, body, token, key = uid()) {
    const response = await fetch(config.api + "/v1/messenger/" + path, {
      method: "POST",
      credentials: "omit",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": key,
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok)
      throw Object.assign(
        new Error(data.error?.message || "Relay is unavailable."),
        { code: data.error?.code },
      );
    return data;
  }
  function post(type, data = {}) {
    if (frame?.contentWindow)
      frame.contentWindow.postMessage(
        { relay: channel, type, ...data },
        config.api,
      );
  }
  function connect(epoch) {
    clearTimeout(reconnect);
    socket?.close();
    if (!boot?.realtime || epoch !== generation) return;
    const url = new URL(boot.realtime.url);
    url.searchParams.set("workspace", config.workspaceId);
    const ws = (socket = new WebSocket(url));
    ws.onopen = () =>
      ws.send(
        JSON.stringify({ type: "authenticate", ticket: boot.realtime.ticket }),
      );
    ws.onmessage = (e) => {
      const data = JSON.parse(e.data);
      if (data.type === "ready") retry = 0;
      if (data.type === "reauthenticate") ws.close();
      if (data.type === "unread") {
        const n = data.unread_count;
        conversationsUnread = n;
        paintBadge();
        // A new message, not one already waiting when the page loaded: the icon hops.
        if (lastUnread !== undefined && n > lastUnread) replay("hop");
        if (
          lastUnread !== undefined &&
          n > lastUnread &&
          !opened &&
          notifications &&
          Notification.permission === "granted"
        )
          new Notification(boot.brand.name, {
            body: text("reply"),
            tag: "relay-support",
          });
        lastUnread = n;
        emit("unread", n);
      }
    };
    ws.onclose = (e) => {
      if (epoch !== generation || e.code === 4401) {
        if (e.code === 4401) emit("identityRequired", {});
        return;
      }
      reconnect = setTimeout(
        async () => {
          try {
            boot.realtime = await api("realtime-ticket", {}, boot.token);
            connect(epoch);
          } catch (e) {
            fail(e);
          }
        },
        Math.min(30000, 500 * 2 ** retry++) + Math.random() * 300,
      );
    };
  }
  function configure(options) {
    config = { brandId: "default", ...options };
    const apiUrl = new URL(config.api);
    if (
      apiUrl.protocol !== "https:" &&
      !["localhost", "127.0.0.1"].includes(apiUrl.hostname)
    )
      throw new Error("Relay requires HTTPS.");
    config.api = apiUrl.origin;
  }
  async function initialize(options) {
    const epoch = ++generation;
    clearTimeout(reconnect);
    socket?.close();
    frame?.remove();
    host?.remove();
    custom?.removeEventListener("click", open);
    frame = undefined;
    button = undefined;
    bannerHost?.remove();
    bannerHost = undefined;
    showSurvey();
    showTips([]);
    tours?.stop();
    boot = undefined;
    root = undefined;
    opened = false;
    lastUnread = undefined;
    // The counts were the last person's.
    conversationsUnread = 0;
    newsUnread = 0;
    if (document.readyState !== "complete")
      await new Promise((resolve) =>
        addEventListener("load", resolve, { once: true }),
      );
    // A resolved load listener resumes in a microtask, before loadEventEnd.
    // Keep cold Intl/storage/identity boot work out of the host's load task.
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (epoch !== generation) return;
    configure(options);
    const result = await api("boot", {
      workspaceId: config.workspaceId,
      brandId: config.brandId,
      deviceToken: device(),
      user: config.user,
      pageUrl: location.href,
      ...(from ? { from } : {}),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      locale:
        config.locale || document.documentElement.lang || navigator.language,
    });
    from = undefined;
    if (epoch !== generation) return;
    boot = result;
    host = document.createElement("relay-launcher");
    host.hidden = true;
    root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("link");
    style.rel = "stylesheet";
    style.href = config.api + "/messenger/launcher.css";
    root.append(style);
    const theme = document.createElement("link");
    theme.rel = "stylesheet";
    theme.href =
      config.api +
      "/messenger/theme.css?workspace=" +
      encodeURIComponent(config.workspaceId) +
      "&brand=" +
      encodeURIComponent(config.brandId);
    root.append(theme);
    const stylesReady = Promise.all(
      [style, theme].map(
        (link) =>
          new Promise((resolve, reject) => {
            link.onload = resolve;
            link.onerror = () =>
              reject(new Error("Relay stylesheet could not load."));
          }),
      ),
    );
    document.body.append(host);
    await stylesReady;
    if (epoch !== generation) return;
    host.hidden = false;
    button = document.createElement("button");
    button.type = "button";
    // Messenger settings M6: the brand's launcher icon, or its own logo.
    drawLauncher(epoch);
    const look = boot.brand.messenger3 && boot.brand.messenger3.look;
    if (look && look.launcherSpacing) {
      host.style.setProperty("--relay-side", Number(look.launcherSpacing.side) + "px");
      host.style.setProperty("--relay-bottom", Number(look.launcherSpacing.bottom) + "px");
    }
    button.setAttribute("aria-label", text("open"));
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-haspopup", "dialog");
    button.dataset.position = boot.brand.position;
    button.dataset.shape = boot.brand.shape;
    badge = document.createElement("span");
    badge.className = "badge";
    badge.setAttribute("aria-hidden", "true");
    button.append(badge);
    button.addEventListener("click", () => (opened ? close() : open()));
    root.append(button);
    custom = config.launcherSelector
      ? document.querySelector(config.launcherSelector)
      : null;
    if (custom) {
      button.hidden = true;
      custom.addEventListener("click", open);
    } else button.hidden = !launcherShown();
    host.dataset.launcher = button.hidden ? "hidden" : "shown";
    host.dataset.ready = "true";
    connect(epoch);
    emit("ready", { brand: boot.brand.name, capabilities: boot.capabilities });
    if (openRequested) {
      const requested = openRequested;
      openRequested = undefined;
      open(requested);
    } else due(epoch);
    // O8a: a tour asked for before Relay was ready, or the one they were in on the last page.
    if (tourRequested) startTour(tourRequested).catch(fail);
    else if (touring()) withTours((t) => t.resume()).catch(fail);
  }
  /** One node of the launcher's picture (lib/launcher.ts), built without markup for sites that require Trusted Types. */
  function draw([tag, attributes, ...children]) {
    const node = /^(span|img)$/.test(tag)
      ? document.createElement(tag)
      : document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const name in attributes) node.setAttribute(name, attributes[name]);
    node.append(...children.map(draw));
    return node;
  }
  /**
   * Messenger settings M6: the launcher's icon. A logo is an uploaded one served by Relay itself or
   * an https address (M5); one that can't be shown gives way to Relay's icon, never an empty button.
   */
  function drawLauncher(epoch) {
    const { art, fallback } = boot.brand.launcher;
    const picture = draw(art);
    button.prepend(picture);
    const logo = picture.querySelector("img");
    if (logo) {
      const instead = () => picture.isConnected && picture.replaceWith(draw(fallback));
      logo.addEventListener("error", instead);
      const src = logo.getAttribute("src");
      if (!/^https:\/\//.test(src) && !src.startsWith(config.api + "/")) instead();
    }
    const eyes = picture.querySelector(".eyes");
    if (!eyes || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // The eyes follow the pointer, and blink when it moves again after a rest. Nothing is kept or sent.
    let waiting = false,
      moved = 0;
    const follow = (event) => {
      if (epoch !== generation) return removeEventListener("pointermove", follow);
      if (waiting || opened || button.hidden) return;
      waiting = true;
      requestAnimationFrame((now) => {
        waiting = false;
        const box = button.getBoundingClientRect();
        const x = event.clientX - box.x - box.width / 2,
          y = event.clientY - box.y - box.height / 2,
          far = Math.hypot(x, y) || 1,
          reach = Math.min(3, far / 30) / far;
        eyes.style.transform = `translate(${x * reach}px, ${y * reach * 0.8}px)`;
        if (now - moved > 4000) replay("blink");
        moved = now;
      });
    };
    addEventListener("pointermove", follow, { passive: true });
  }
  /** Plays one of the launcher's animations from its start. */
  function replay(name) {
    button.removeAttribute("data-" + name);
    void button.offsetWidth;
    button.setAttribute("data-" + name, "");
  }
  /** The launcher's badge: unread conversations, plus unread news items (O6a). */
  function paintBadge() {
    if (!badge) return;
    const total = conversationsUnread + newsUnread;
    button.toggleAttribute("data-unread", total > 0);
    badge.textContent = total ? String(total) : "";
    button.setAttribute(
      "aria-label",
      text("open") +
        (conversationsUnread ? ", " + conversationsUnread + " " + text("unread") : "") +
        (newsUnread ? ", " + newsUnread + " " + text("news") : ""),
    );
  }
  // Phase 13 O2: what outbound has for this person on this page. A chat opens the messenger on it.
  function due(epoch, again) {
    if (!boot) return;
    const reports = newsReports;
    clearTimeout(againTimer);
    api("due", { pageUrl: location.href, open: opened, tour: touring(), ...(again ? { again } : {}) }, boot.token)
      .then((r) => {
        if (epoch !== generation) return;
        // O9b: a workflow may be starting a conversation for this page. Asked again soon, and once later, to open on it.
        const tries = r && r.again ? 1 : again === 1 && !(r && r.outbound && r.outbound[0]) ? 2 : 0;
        if (tries) againTimer = setTimeout(() => due(epoch, tries), tries * 2000);
        showBanner(r && r.banners && r.banners[0]);
        showSurvey(r && r.surveys && r.surveys[0]);
        showTips((r && r.tooltips) || []);
        showTours((r && r.tours) || []);
        // O6a: news items pushed to them and not read yet.
        if (reports === newsReports) newsUnread = Number((r && r.news && r.news.unread) || 0);
        paintBadge();
        // Open already: it shows the new ones (and reports the count).
        if (opened && r && r.news && r.news.pushed) post("news");
        const chat = r && r.outbound && r.outbound[0];
        // O4b: a new post opens the messenger on it (never with a chat: the engine sends one or the other).
        const news = r && r.posts && r.posts[0];
        if (chat) open({ conversation: chat.conversationId });
        else if (news) open({ post: news.entryId });
      })
      .catch(fail);
  }
  // Phase 13 O3: what they did with a banner, sent even as the page navigates away.
  const report = (entryId, action, more) => tell("outbound", { entryId, action, ...more });
  function tell(path, body) {
    if (!boot) return;
    fetch(config.api + "/v1/messenger/" + path, {
      method: "POST",
      credentials: "omit",
      keepalive: true,
      headers: { "Content-Type": "application/json", "Idempotency-Key": uid(), Authorization: "Bearer " + boot.token },
      body: JSON.stringify(body),
    }).catch(() => {});
  }
  /** Phase 13 O3: a banner at the top or bottom of the page, in its own shadow root; none is null. */
  function showBanner(b) {
    if (bannerHost && b && bannerHost.dataset.entry === b.entryId) return;
    bannerHost?.remove();
    bannerHost = undefined;
    if (!b) return;
    bannerHost = document.createElement("relay-banner");
    bannerHost.dataset.entry = b.entryId;
    // Open, unlike the launcher's: a banner holds only public text, and tools that read the page
    // (tests, assistive software) can reach it. The host's styles still can't.
    const shadow = bannerHost.attachShadow({ mode: "open" });
    for (const href of [
      config.api + "/messenger/banner.css",
      config.api + "/messenger/theme.css?workspace=" + encodeURIComponent(config.workspaceId) + "&brand=" + encodeURIComponent(config.brandId),
    ]) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      shadow.append(link);
    }
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.dataset.position = b.position === "bottom" ? "bottom" : "top";
    bar.setAttribute("role", "region");
    bar.setAttribute("aria-label", "Announcement");
    const p = document.createElement("p");
    p.textContent = b.text;
    bar.append(p);
    if (b.action && /^https:\/\//.test(b.action.url)) {
      const a = document.createElement("a");
      a.href = b.action.url;
      a.rel = "noopener";
      a.textContent = b.action.label;
      a.addEventListener("click", () => report(b.entryId, "clicked"));
      bar.append(a);
    }
    if (b.dismissible) {
      const x = document.createElement("button");
      x.type = "button";
      x.textContent = "✕";
      x.setAttribute("aria-label", "Close announcement");
      x.addEventListener("click", () => {
        report(b.entryId, "dismissed");
        bannerHost?.remove();
        bannerHost = undefined;
      });
      bar.append(x);
    }
    shadow.append(bar);
    document.body.append(bannerHost);
  }
  // Phase 13 O7a, O8a: what's drawn on the page's elements comes in parts, each fetched the first
  // time a page needs it.
  const parts = {};
  const part = (name) =>
    (parts[name] ||= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = config.api + "/messenger/" + name + ".js";
      script.onload = resolve;
      script.onerror = () => {
        parts[name] = undefined;
        reject(new Error("Relay's " + name + " could not load."));
      };
      document.head.append(script);
    }));
  const load = (name) => Promise.all([part("elements"), part(name)]);
  let tips,
    tipsHere = [];
  function showTips(list) {
    tipsHere = list;
    if (tips) return tips.show(list);
    if (list.length)
      load("tooltips")
        .then(() => {
          tips ||= window.Relay.tooltips({ config: () => config, text, report, elements: window.Relay.elements });
          tips.show(tipsHere);
        })
        .catch(fail);
  }
  // Phase 13 O8a: tours.js runs one at a time. Where they are in it is kept for this tab, so it goes
  // on on the next page.
  let tours, tourRequested;
  const tourKey = () => "relay:tour:" + config.workspaceId + ":" + config.brandId;
  const touring = () => {
    try {
      return !!sessionStorage.getItem(tourKey());
    } catch {
      return !!tours && tours.running();
    }
  };
  function withTours(run) {
    const epoch = generation;
    return load("tours").then(() => {
      if (epoch !== generation || !boot) return false;
      tours ||= window.Relay.tours({
        config: () => config,
        text,
        key: tourKey,
        busy: () => opened,
        ask: (body) => api("tour", { pageUrl: location.href, ...body }, boot && boot.token),
        tell: (body) => tell("tour", { pageUrl: location.href, ...body }),
        elements: window.Relay.elements,
      });
      return run(tours);
    });
  }
  function showTours(list) {
    if (tours || list.length) withTours((t) => t.offer(list)).catch(fail);
  }
  /** Relay goes, or they do: so does the tour, without a word. */
  function endTour() {
    tours?.stop();
    try {
      sessionStorage.removeItem(tourKey());
    } catch {
      // No storage here: nothing kept.
    }
  }
  /** One they asked for: from the site's own button, or a checklist's task. */
  async function startTour(id) {
    if (!boot) {
      tourRequested = id;
      return;
    }
    tourRequested = undefined;
    const { tour } = await api("tour", { action: "start", id: String(id), asked: true, pageUrl: location.href }, boot.token);
    if (!tour) return false;
    return withTours((t) => {
      if (opened) close();
      t.start(tour);
      return true;
    });
  }
  /** Phase 13 O8b: the builder's panel in place of the messenger (builder.js). What else the site asks of Relay waits. */
  async function build(name, value) {
    if (name === "track") return builder?.track(value && value.name);
    if (name !== "boot" || config) return;
    configure(value);
    if (document.readyState === "loading") await new Promise((resolve) => addEventListener("DOMContentLoaded", resolve, { once: true }));
    await load("builder");
    builder = window.Relay.builder({
      config: () => config,
      code: link && link[1],
      text,
      elements: window.Relay.elements,
      load,
      done() {
        try {
          sessionStorage.removeItem(BUILD);
        } catch {
          // Nothing was kept.
        }
      },
    });
  }
  /**
   * Phase 13 O6b: a survey's card above the launcher; none takes it away. Relay's own page in a
   * frame, as the messenger is, so this site can't read the answers. It never takes focus, and
   * waits out of sight while the messenger is open.
   */
  function showSurvey(s) {
    if (s && (closedSurveys.has(s.entryId) || (card && cardSurvey.entryId === s.entryId))) return;
    card?.remove();
    card = undefined;
    if (!s || !root) return;
    cardSurvey = s;
    cardChannel = uid();
    card = document.createElement("iframe");
    card.className = "survey";
    card.title = s.title;
    card.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms");
    card.referrerPolicy = "no-referrer";
    card.dataset.position = boot.brand.position;
    card.hidden = opened;
    const url = new URL(config.api + "/messenger/survey.html");
    for (const [k, v] of Object.entries({ parent: location.origin, channel: cardChannel, workspace: config.workspaceId, brand: config.brandId })) url.searchParams.set(k, v);
    card.src = url.href;
    root.append(card);
  }
  addEventListener("message", (event) => {
    if (!card || event.source !== card.contentWindow || event.origin !== config.api || event.data?.relay !== cardChannel) return;
    const { type, height } = event.data;
    if (type === "ready") card.contentWindow.postMessage({ relay: cardChannel, type: "initialize", boot, api: config.api, survey: cardSurvey }, config.api);
    // Shown once it has something in it, at its own height.
    if (type === "surveySize" && height > 0) {
      card.style.height = Math.min(Number(height), 560) + "px";
      card.dataset.ready = "true";
    }
    if (type === "surveyDone") closedSurveys.add(cardSurvey.entryId);
    if (type === "surveyClose") {
      closedSurveys.add(cardSurvey.entryId);
      const inside = document.activeElement === host;
      showSurvey();
      if (inside && !button.hidden) button.focus();
    }
  });
  function open(space) {
    if (space && typeof space === "object" && space.conversation && !frame) pendingConversation = space.conversation;
    if (space && typeof space === "object" && space.post && !frame) pendingPost = space.post;
    if (!boot || !root || !button) {
      openRequested = space || true;
      return;
    }
    lastFocus =
      document.activeElement === host ? button : document.activeElement;
    if (!frame) {
      channel = uid();
      frame = document.createElement("iframe");
      frame.title = text("title");
      frame.setAttribute(
        "sandbox",
        "allow-scripts allow-same-origin allow-forms allow-downloads allow-popups allow-popups-to-escape-sandbox",
      );
      frame.referrerPolicy = "no-referrer";
      frame.dataset.position = boot.brand.position;
      const url = new URL(config.api + "/messenger/frame.html");
      url.searchParams.set("parent", location.origin);
      url.searchParams.set("channel", channel);
      url.searchParams.set("workspace", config.workspaceId);
      url.searchParams.set("brand", config.brandId);
      frame.src = url.href;
      root.append(frame);
    }
    frame.hidden = false;
    opened = true;
    if (card) card.hidden = true;
    button.setAttribute("aria-expanded", "true");
    frame.focus();
    post("open", {
      space: typeof space === "string" ? space : undefined,
      conversation: space && typeof space === "object" ? space.conversation : undefined,
      post: space && typeof space === "object" ? space.post : undefined,
    });
    emit("open", {});
  }
  function close() {
    if (!frame) return;
    frame.hidden = true;
    opened = false;
    if (card) card.hidden = false;
    button.setAttribute("aria-expanded", "false");
    post("close");
    (lastFocus?.isConnected ? lastFocus : custom || button)?.focus();
    emit("close", {});
  }
  function notificationPrompt() {
    if (!("Notification" in window)) {
      post("notificationState", { permission: "unsupported" });
      return;
    }
    root.querySelector(".notification-prompt")?.remove();
    const panel = document.createElement("section");
    panel.className = "notification-prompt";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", text("alerts"));
    const description = document.createElement("p");
    description.textContent = text("prompt");
    const allow = document.createElement("button");
    allow.type = "button";
    allow.textContent = text("enable");
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.textContent = text("dismiss");
    allow.onclick = async () => {
      const permission = await Notification.requestPermission();
      notifications = permission === "granted";
      post("notificationState", { permission });
      panel.remove();
      frame?.focus();
    };
    dismiss.onclick = () => {
      panel.remove();
      frame?.focus();
    };
    panel.append(description, allow, dismiss);
    root.append(panel);
    allow.focus();
  }
  addEventListener("message", (event) => {
    if (
      !frame ||
      event.source !== frame.contentWindow ||
      event.origin !== config.api ||
      event.data?.relay !== channel
    )
      return;
    const data = event.data;
    if (data.type === "ready") {
      post("initialize", { boot, api: config.api, open: opened, conversation: pendingConversation, post: pendingPost });
      pendingConversation = pendingPost = undefined;
    }
    if (data.type === "close") close();
    if (data.type === "error") fail(data);
    if (data.type === "sound") sound = data.enabled;
    if (data.type === "requestNotifications") notificationPrompt();
    if (data.type === "newReply" && !opened && sound)
      emit("soundRequested", {});
    if (data.type === "identityRequired") emit("identityRequired", {});
    // O7b: a checklist's task is done on another page of this site, and of this site only.
    if (data.type === "navigate") {
      const to = new URL(String(data.url), location.href);
      if (to.origin === location.origin) location.assign(to.href);
    }
    // O8a: a checklist's task starts a tour.
    if (data.type === "tour") startTour(data.id).catch(fail);
    // O6a: the messenger read a news item (or loaded News): the badge follows.
    if (data.type === "news") {
      ++newsReports;
      newsUnread = Math.max(0, Number(data.unread) || 0);
      paintBadge();
    }
  });
  /**
   * Messenger settings M1: whether this page shows the launcher, for this customer's audience
   * (visitors or verified users). Opening from the host page's own code still works when hidden.
   */
  function launcherShown() {
    const m3 = boot && boot.brand.messenger3;
    const audience =
      boot && boot.session && boot.session.verified ? "users" : "visitors";
    const launcher =
      m3 &&
      m3.audiences &&
      m3.audiences[audience] &&
      m3.audiences[audience].launcher;
    if (!launcher || launcher.show === "always") return true;
    if (launcher.show === "never") return false;
    const url = location.href.split("#")[0];
    const hit = (launcher.rules || []).some((r) =>
      r.op === "equals"
        ? url === r.value
        : r.op === "starts_with"
          ? url.startsWith(r.value)
          : url.includes(r.value),
    );
    return launcher.show === "only_matching" ? hit : !hit;
  }
  let navigationTimer, againTimer;
  function context() {
    if (button && !custom && !opened) {
      button.hidden = !launcherShown();
      host.dataset.launcher = button.hidden ? "hidden" : "shown";
    }
    clearTimeout(navigationTimer);
    navigationTimer = setTimeout(() => {
      if (boot) {
        api("context", { pageUrl: location.href }, boot.token).catch(fail);
        due(generation);
      }
    }, 100);
  }
  for (const name of ["pushState", "replaceState"]) {
    const original = history[name];
    history[name] = function (...args) {
      const result = original.apply(this, args);
      context();
      return result;
    };
  }
  addEventListener("popstate", context);
  async function command(name, value) {
    if (building) return build(name, value);
    if (name === "boot") return initialize(value);
    if (name === "open" || name === "showSpace") return open(value);
    if (name === "close") return close();
    if (name === "update") return context();
    // Phase 13 O1: what a signed-in user did (`Relay("track", {name, metadata})`), kept once.
    if (name === "track") {
      if (!boot) throw new Error("Relay isn't started yet: boot it first.");
      return api("events", { name: value && value.name, metadata: value && value.metadata }, boot.token).then((r) => {
        // O7b: it may have done a task of a checklist.
        if (opened) post("checklists");
        // O8a: or be what a tour's step is waiting for.
        tours?.check();
        return r;
      });
    }
    // Phase 13 O8a: `Relay("startTour", "its id")`, from a button of the site.
    if (name === "startTour") return startTour(value);
    if (name === "setUser") return initialize({ ...config, user: value });
    if (name === "enableNotifications") {
      if (!("Notification" in window)) return false;
      notifications = (await Notification.requestPermission()) === "granted";
      return notifications;
    }
    if (name === "logout") {
      if (boot)
        void api("logout", {}, boot.token)
          .then(() => emit("logout", { remoteRevoked: true }))
          .catch(() => emit("logout", { remoteRevoked: false }));
      try {
        localStorage.removeItem(storageKey());
      } catch {}
      endTour();
      return initialize({
        ...config,
        user: undefined,
        deviceToken: uid() + uid(),
      });
    }
    if (name === "destroy") {
      ++generation;
      endTour();
      clearTimeout(reconnect);
      socket?.close();
      frame?.remove();
      host?.remove();
      bannerHost?.remove();
      showSurvey();
      showTips([]);
      custom?.removeEventListener("click", open);
      boot = undefined;
      return;
    }
    throw new Error("Unknown Relay command: " + name);
  }
  window.Relay = (name, value) => command(name, value).catch(fail);
  for (const args of pending) window.Relay(...args);
})();

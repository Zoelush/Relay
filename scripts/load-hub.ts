import { createServer } from "node:http";
import { execFileSync, fork, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { WebSocketServer, WebSocket } from "ws";
import { SignJWT } from "jose";
import { tenant, digest } from "../server/db";
import { seedFoundation } from "../server/people";
import { command } from "../server/conversations";
import { handleApi, errorFingerprint, type ApiEnvironment } from "../server/api";
import { RealtimeClient, fanOutSignal } from "../server/realtime";
import { notifyWorkspace } from "../server/realtime-batch";
import { drainConversationOutbox } from "../server/outbox";
import { CoalescedPublisher } from "../server/publication";
import { server } from "../tests/postgres/server";

/**
 * Phase 17 S3b's live-connection measurement (docs/SCALE_STEP4.md; decisions 17, 21 and 22 of
 * docs/SCALE_PLAN.md). One workspace's hub, as the deployed one is: Relay's own `RealtimeClient`,
 * fan-out (`notifyWorkspace`) and outbox drain, behind a `ws` server, on real PostgreSQL 17.
 *
 * Messenger customers connect in steps (`HUB_SIZES`, default 1,000 to 10,000), one in ten with a
 * conversation of their own, and 20 teammates stay connected throughout. At each step a teammate
 * replies to one customer `HUB_UPDATES` times (default 20); measured: how long until that customer's
 * socket has the reply, until a teammate watching the conversation has it, and how long the hub's
 * fan-out took. Durable Objects and Hyperdrive aren't measured here (docs/RUNBOOK.md measures the
 * hosted hub before launch). Writes `test-results/load-hub.txt`.
 *
 * The customers' own sockets are held by a second process (macOS allows a process 10,240 open
 * files, and each socket is one on each side); the measured customer and teammate stay in this one.
 *
 * Run: npm run load:hub
 */
const SIZES = (process.env.HUB_SIZES ?? "1000,2000,5000,10000").split(",").map(Number);
const UPDATES = Number(process.env.HUB_UPDATES ?? 20);
const TEAMMATES = 20;
const W = "a";

/** The measurement's own failures: their messages name sizes, timings and close codes, never anyone's data. */
class HubError extends Error {}
const describe = (failure: unknown) => (failure instanceof HubError ? failure.message : errorFingerprint(failure));

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] ?? 0;
};
async function pool<T>(n: number, width: number, each: (i: number) => Promise<T>) {
  const out: T[] = new Array(n);
  let next = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (next < n) {
        const i = next++;
        out[i] = await each(i);
      }
    }),
  );
  return out;
}

/** The second process: opens each customer's socket it's sent, authenticates, says when it's live, and ignores what follows. */
function customerSockets() {
  const held: WebSocket[] = [];
  process.on("message", (m: { id: number; url: string; ticket: string } | "stop") => {
    if (m === "stop") {
      for (const ws of held) ws.terminate();
      process.exit(0);
    }
    const ws = new WebSocket(m.url);
    let settled = false;
    const reply = (ok: boolean, error?: string) => settled || ((settled = true), process.send!({ id: m.id, ok, error }));
    ws.on("open", () => ws.send(JSON.stringify({ type: "authenticate", ticket: m.ticket })));
    ws.on("message", (raw) => {
      const data = JSON.parse(raw.toString());
      if (data.type === "ready") reply(true);
      if (data.type === "error") reply(false, JSON.stringify(data));
    });
    ws.on("error", (e) => reply(false, e.message));
    ws.on("close", (code) => reply(false, "closed " + code));
    held.push(ws);
  });
}

/** How many files this process has open (macOS allows 10,240: kern.maxfilesperproc). */
const openFiles = () => {
  try {
    return execFileSync("lsof", ["-p", String(process.pid)], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).split("\n").length - 2;
  } catch {
    return -1;
  }
};

async function main() {
  // embedded-postgres stops the server on any uncaught exception (async-exit-hook), which hides the
  // exception behind the connections it ends: say what it was first.
  process.on("uncaughtException", (failure) => (failure as { code?: string }).code === "57P01" || console.error("uncaught:", describe(failure)));
  const { pg, connect } = await server();
  const http = createServer();
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const port = (http.address() as { port: number }).port;
  const clients = new Set<RealtimeClient>();
  const fanouts: number[] = [];
  const publisher = new CoalescedPublisher((ids) =>
    drainConversationOutbox(
      connect,
      W,
      async (all) => {
        const t = performance.now();
        await notifyWorkspace(connect, W, clients, all);
        fanouts.push(performance.now() - t);
      },
      ids,
    ).then(() => {}),
  );
  const env: ApiEnvironment = {
    connect,
    sessionSecret: "s".repeat(40),
    identityMaster: "m".repeat(40),
    bridgeSecret: "b".repeat(40),
    realtimeUrl: `ws://127.0.0.1:${port}/realtime`,
    storageTransport: "hyperdrive",
    notify: (_w, id) => publisher.publish(id).then(() => {}),
  };
  const hub = new WebSocketServer({ server: http, path: "/realtime" });
  hub.on("connection", (socket) => {
    const c = new RealtimeClient(
      { send: (d) => socket.readyState === 1 && socket.send(d), close: (code, reason) => socket.close(code, reason) },
      env,
      (sender, data) => fanOutSignal(clients, sender, data),
      W,
    );
    clients.add(c);
    socket.on("error", (e) => console.error("hub socket:", (e as Error).message));
    socket.on("message", (d) => void c.receive(d.toString()));
    socket.on("close", () => {
      c.leave();
      clients.delete(c);
    });
  });
  const api = async (path: string, body: unknown, token?: string) => {
    const r = await handleApi(
      new Request("https://relay.test" + path, {
        method: "POST",
        headers: { origin: "https://shop.test", "content-type": "application/json", "idempotency-key": crypto.randomUUID(), ...(token ? { authorization: "Bearer " + token } : {}) },
        body: JSON.stringify(body),
      }),
      env,
    );
    const json = (await r.json()) as Record<string, string>;
    if (!r.ok) throw new HubError(`${path} answered ${r.status}`);
    return json;
  };
  // A socket that authenticates and reports each timeline it's sent.
  const socketErrors: string[] = [];
  const open = (ticket: string, onTimeline?: (parts: { id: string }[]) => void) =>
    new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/realtime?workspace=${W}`);
      ws.on("open", () => ws.send(JSON.stringify({ type: "authenticate", ticket })));
      ws.on("message", (raw) => {
        const data = JSON.parse(raw.toString());
        if (data.type === "ready") resolve(ws);
        if (data.type === "error") {
          socketErrors.push(data.code);
          reject(new HubError("socket error " + data.code));
        }
        if (data.type === "timeline") onTimeline?.(data.parts);
      });
      ws.on("error", (e) => (reject(e), console.error("client socket:", e.message)));
    });
  // The customers' sockets, in the second process.
  const child: ChildProcess = fork(process.argv[1], [], { env: { ...process.env, HUB_ROLE: "customers" }, execArgv: process.execArgv });
  const pending = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();
  child.on("message", (m: { id: number; ok: boolean; error?: string }) => {
    const p = pending.get(m.id);
    pending.delete(m.id);
    if (m.ok) p?.resolve();
    else p?.reject(new HubError("customer socket: " + m.error));
  });
  let sent = 0;
  const openElsewhere = (ticket: string) =>
    new Promise<void>((resolve, reject) => {
      const id = sent++;
      pending.set(id, { resolve, reject });
      child.send({ id, url: `ws://127.0.0.1:${port}/realtime?workspace=${W}`, ticket });
    });
  const lines: string[] = [];
  const say = (l: string) => (lines.push(l), console.log(l));
  const sockets: WebSocket[] = [];
  try {
    await tenant(connect, W, (db) => seedFoundation(db, W, "owner-a", { origins: ["https://shop.test"], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    await tenant(connect, W, (db) => db.query("INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) SELECT $1,'hub-agent-'||i,'hub-agent-'||i,'Agent '||i,'agent' FROM generate_series(1,$2::int) i", [W, TEAMMATES]));
    // A customer: booted on their own device, with a live-updates ticket.
    const customer = async (i: number) => {
      const boot = await api("/v1/messenger/boot", { workspaceId: W, brandId: "default", deviceToken: `hub-device-${i}-`.padEnd(48, "x"), pageUrl: "https://shop.test/", locale: "en" });
      let conversationId: string | undefined;
      if (i % 10 === 0) conversationId = (await api("/v1/messenger/command", { action: "start", text: `Question ${i}` }, boot.token)).conversationId;
      const ticket = await api("/v1/messenger/realtime-ticket", {}, boot.token);
      return { ticket: ticket.ticket as string, conversationId };
    };
    const teammateTicket = async (i: number) => {
      const path = "/v1/agent/realtime-ticket",
        key = crypto.randomUUID();
      const token = await new SignJWT({ workspace: W, principal: "hub-agent-" + i, method: "POST", path, key, digest: await digest({}) })
        .setProtectedHeader({ alg: "HS256" })
        .setIssuer("relay-sites")
        .setAudience("relay-agent")
        .setIssuedAt()
        .setExpirationTime("1m")
        .sign(new TextEncoder().encode(env.bridgeSecret));
      const r = await handleApi(new Request("https://relay.test" + path, { method: "POST", headers: { authorization: "Bearer " + token, "idempotency-key": key, "content-type": "application/json" }, body: "{}" }), env);
      if (!r.ok) throw new HubError("teammate ticket " + r.status);
      return ((await r.json()) as { ticket: string }).ticket;
    };

    // The customer who is replied to, and a teammate watching the conversation.
    const target = await customer(0);
    let waitingFor = "";
    let customerGot: (() => void) | undefined;
    let teammateGot: (() => void) | undefined;
    const customerSocket = await open(target.ticket, (parts) => parts.some((p) => p.id === waitingFor) && customerGot?.());
    customerSocket.send(JSON.stringify({ type: "subscribe", conversationId: target.conversationId }));
    sockets.push(customerSocket);
    const watcher = await open(await teammateTicket(1), (parts) => parts.some((p) => p.id === waitingFor) && teammateGot?.());
    watcher.send(JSON.stringify({ type: "subscribe", conversationId: target.conversationId }));
    sockets.push(watcher);
    for (let i = 2; i <= TEAMMATES; i++) sockets.push(await open(await teammateTicket(i)));

    say(`Phase 17 S3b's live-connection measurement (${new Date().toISOString()}): one workspace's hub on PostgreSQL 17, ${TEAMMATES} teammates connected, ${UPDATES} replies at each size.`);
    let connected = 1;
    for (const size of SIZES) {
      const t = Date.now();
      // Each customer connects as soon as they have a ticket: tickets are short-lived.
      await pool(size - connected, 16, async (i) => openElsewhere((await customer(connected + i)).ticket));
      connected = size;
      const joining = Date.now() - t;
      fanouts.length = 0;
      const toCustomer: number[] = [];
      const toTeammate: number[] = [];
      for (let k = 0; k < UPDATES; k++) {
        const started = performance.now();
        const arrived = Promise.all([
          new Promise<void>((r) => (customerGot = () => (toCustomer.push(performance.now() - started), (customerGot = undefined), r()))),
          new Promise<void>((r) => (teammateGot = () => (toTeammate.push(performance.now() - started), (teammateGot = undefined), r()))),
        ]);
        const result = (await tenant(connect, W, (db) => command(db, W, { type: "teammate", principal: "owner-a" }, crypto.randomUUID(), { action: "reply", conversationId: target.conversationId!, text: `Reply ${k} at ${size}` }))) as { partId?: string; part?: { id: string } };
        waitingFor = result.partId ?? result.part?.id ?? "";
        await env.notify!(W, target.conversationId!);
        await Promise.race([
          arrived,
          new Promise((_, no) =>
            setTimeout(() => no(new HubError(`reply ${k} at ${size} not delivered in 30 s (fan-outs meanwhile: ${fanouts.map((f) => f.toFixed(0)).join(", ") || "none"}; customer ${customerGot ? "waiting" : "had it"}, teammate ${teammateGot ? "waiting" : "had it"}; socket errors: ${socketErrors.join(", ") || "none"}; ${openFiles()} files open here)`)), 30_000),
          ),
        ]);
        await new Promise((r) => setTimeout(r, 100));
      }
      // A broadcast (`notify("")`, sent hosted after each job and on a sign-out) still reaches every customer.
      const broadcasts: number[] = [];
      for (let k = 0; k < 5; k++) {
        const t = performance.now();
        await notifyWorkspace(connect, W, clients, "");
        broadcasts.push(performance.now() - t);
      }
      say(
        `${String(size).padStart(6)} customers: reply reached the customer p50 ${pct(toCustomer, 50).toFixed(0)} ms, p95 ${pct(toCustomer, 95).toFixed(0)} ms, max ${pct(toCustomer, 100).toFixed(0)} ms; ` +
          `the watching teammate p95 ${pct(toTeammate, 95).toFixed(0)} ms; fan-out p50 ${pct(fanouts, 50).toFixed(0)} ms, p95 ${pct(fanouts, 95).toFixed(0)} ms; ` +
          `a broadcast p50 ${pct(broadcasts, 50).toFixed(0)} ms, max ${pct(broadcasts, 100).toFixed(0)} ms (${(joining / 1000).toFixed(0)} s to connect; ${openFiles()} files open in the hub's process)`,
      );
    }
  } catch (failure) {
    console.error("load-hub failed:", describe(failure));
    process.exitCode = 1;
  } finally {
    mkdirSync("test-results", { recursive: true });
    writeFileSync("test-results/load-hub.txt", lines.join("\n") + "\n");
    for (const s of sockets) s.terminate();
    child.send("stop");
    hub.close();
    http.close();
    await pg.stop();
  }
}

if (process.env.HUB_ROLE === "customers") customerSockets();
else await main();

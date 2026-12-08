import test from "node:test";
import assert from "node:assert/strict";
import { WebSocket } from "ws";
import { startLocalRelay } from "../scripts/local-relay";
import { LIVE_CUSTOMER_CAP, LIVE_FULL, admitCustomer, liveCustomerCap, type RealtimeClient } from "../server/realtime";

/**
 * Phase 17 S3b (docs/SCALE.md, "Live limits"; decisions 17 and 21 of docs/SCALE_PLAN.md): a
 * workspace's hub keeps a capped number of messenger customers live; one over the cap is closed with
 * LIVE_FULL (and polls), and teammates always connect.
 */
test("the cap: a constant with a deployment's override, counting only the workspace's customers", () => {
  assert.equal(liveCustomerCap(undefined), LIVE_CUSTOMER_CAP);
  assert.equal(liveCustomerCap("250"), 250);
  for (const bad of ["", "0", "-3", "2.5", "many"]) assert.equal(liveCustomerCap(bad), LIVE_CUSTOMER_CAP, bad);
  let n = 0;
  const session = (workspace: string, sessionId = "s" + n++) => ({ workspace, brandId: "default", identityId: "i", sessionId, verified: false });
  const live = (s: object | undefined) => ({ session: s }) as unknown as RealtimeClient;
  const teammate = { kind: "agent" as const, workspace: "a", principal: "p", teammateId: "t", expiresAt: 0 };
  const newcomer = session("a");
  // Two other sessions of "a" fill a cap of 2; teammates, other workspaces and unauthenticated sockets don't count.
  assert.equal(admitCustomer([live(session("a")), live(teammate), live(teammate), live(session("b")), live(undefined)], newcomer, 2), true);
  assert.equal(admitCustomer([live(session("a")), live(session("a")), live(teammate)], newcomer, 2), false);
  // A session counts once, however many sockets it has, and never against itself (a reconnect).
  const twice = session("a");
  assert.equal(admitCustomer([live(twice), live(twice), live(newcomer)], newcomer, 2), true);
  assert.equal(admitCustomer([live(newcomer)], newcomer, 1), true);
  // A teammate is always admitted.
  assert.equal(admitCustomer([live(session("a"))], teammate as never, 1), true);
});

test("over the cap a customer is closed with LIVE_FULL, without an error; a teammate still connects, and a freed place admits again", async () => {
  const relay = await startLocalRelay({ apiPort: 8970, hostPort: 8971, liveCustomerCap: "2" });
  try {
    const boot = async (i: number) =>
      (await (
        await fetch(relay.apiOrigin + "/v1/messenger/boot", {
          method: "POST",
          headers: { origin: relay.hostOrigin, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
          body: JSON.stringify({ workspaceId: "demo", brandId: "default", deviceToken: `live-cap-device-${i}-`.padEnd(48, "x"), pageUrl: relay.hostOrigin }),
        })
      ).json()) as { realtime: { url: string; ticket: string } };
    // Resolves with "ready", or the close code if the socket is closed first.
    const open = (url: string, ticket: string) =>
      new Promise<{ ws: WebSocket; outcome: string; frames: any[] }>((resolve) => {
        const ws = new WebSocket(url + "?workspace=demo");
        const frames: any[] = [];
        ws.on("open", () => ws.send(JSON.stringify({ type: "authenticate", ticket })));
        ws.on("message", (raw) => {
          const data = JSON.parse(raw.toString());
          frames.push(data);
          if (data.type === "ready") resolve({ ws, outcome: "ready", frames });
        });
        ws.on("close", (code) => resolve({ ws, outcome: String(code), frames }));
      });
    const customers = await Promise.all([0, 1, 2].map(boot));
    const first = await open(customers[0].realtime.url, customers[0].realtime.ticket);
    const second = await open(customers[1].realtime.url, customers[1].realtime.ticket);
    assert.equal(first.outcome, "ready");
    assert.equal(second.outcome, "ready");
    const third = await open(customers[2].realtime.url, customers[2].realtime.ticket);
    assert.equal(third.outcome, String(LIVE_FULL));
    assert.deepEqual(third.frames.filter((f) => f.type === "error"), []);

    // Teammates are never counted.
    const { ticket } = (await (await relay.agent({}, "demo", "", "/v1/agent/realtime-ticket")).json()) as { ticket: string };
    const teammate = await open(customers[0].realtime.url, ticket);
    assert.equal(teammate.outcome, "ready");

    // A customer leaves; the next one in is admitted.
    await new Promise<void>((r) => (first.ws.once("close", () => r()), first.ws.close()));
    await new Promise((r) => setTimeout(r, 100));
    const ticket3 = (await (
      await fetch(relay.apiOrigin + "/v1/messenger/realtime-ticket", { method: "POST", headers: { authorization: "Bearer " + (customers[2] as any).token, origin: relay.hostOrigin, "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: "{}" })
    ).json()) as { ticket: string };
    const again = await open(customers[2].realtime.url, ticket3.ticket);
    assert.equal(again.outcome, "ready");
    for (const s of [second, teammate, again]) s.ws.close();
  } finally {
    await relay.close();
  }
});

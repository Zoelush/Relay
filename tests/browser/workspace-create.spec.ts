import { test, expect } from "@playwright/test";
import { startLocalRelay } from "../../scripts/local-relay";
import { createWorkspace } from "../../server/workspaces";

/**
 * Phase 17 L1a (docs/LAUNCH_STEP1.md), end to end. A Relay operator makes Acme's workspace at
 * acme.relay.localhost (`createWorkspace`, as `npm run workspace:create` does); the sweep emails the
 * owner an invitation; the owner opens it at Acme's own address, chooses a password and lands in
 * Acme's inbox as its only teammate, on Acme's name, with nothing of the demo workspace in it (after
 * L1b's first run).
 * Failure path: the same link opened at another workspace's address is refused, and an address
 * nobody has says there's no workspace there.
 */
let relay: Awaited<ReturnType<typeof startLocalRelay>>;
test.use({ viewport: { width: 1440, height: 1000 } });
test.beforeAll(async () => {
  relay = await startLocalRelay({ apiPort: 9270, hostPort: 9271, aiAgent: false });
});
test.afterAll(async () => {
  await relay?.close();
});
const PASSWORD = "a long, varied passphrase";
let link = "";
async function invitation() {
  if (link) return link;
  const made = await createWorkspace(relay.db.connect, { identityMaster: relay.env.identityMaster, key: relay.env.connectors!.key, appDomain: relay.appDomain }, {
    address: "acme",
    name: "Acme Support",
    ownerEmail: "owner@acme.example",
    ownerName: "Ada",
    createdBy: "e2e",
  });
  expect(made.origin).toBe("http://acme.relay.localhost:9271");
  // The sweep sends it; the link is only in the email.
  await expect.poll(() => relay.email.outbox.filter((m) => m.to === "owner@acme.example").length, { timeout: 20000 }).toBe(1);
  const sent = await relay.email.read(relay.email.outbox.find((m) => m.to === "owner@acme.example")!);
  expect(sent.subject).toBe("Relay invited you to Acme Support");
  link = /http:\/\/acme\.relay\.localhost:9271\/invite#relay_inv_\S+/.exec(sent.text)![0];
  return link;
}

test("made by an operator, Acme's owner accepts at acme.relay.localhost and lands in Acme's own, empty inbox", async ({ browser }) => {
  const owner = await (await browser.newContext()).newPage();
  await owner.goto(await invitation());
  const join = owner.getByRole("region", { name: "Join a workspace" });
  await expect(join).toContainText("owner@acme.example");
  await expect(join).toContainText("Acme Support");
  await join.getByLabel("Your name").fill("Ada Owner");
  await join.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await join.getByLabel("Password again").fill(PASSWORD);
  await join.getByRole("button", { name: "Join and sign in" }).click();
  await expect(owner.getByRole("button", { name: /^Account: Ada Owner/ })).toBeVisible({ timeout: 15000 });
  expect(new URL(owner.url()).host).toBe("acme.relay.localhost:9271");
  // L1b: the first run, over the new workspace, then "Get set up".
  const first = owner.getByRole("dialog", { name: "Welcome to Relay" });
  await expect(first.getByLabel("What should we call your workspace?")).toHaveValue("Acme Support");
  await first.getByRole("button", { name: "Continue" }).click();
  await owner.getByRole("dialog", { name: "Get set up" }).getByRole("button", { name: "Close" }).click();
  // Acme's, and only Acme's: none of the demo workspace's conversations.
  await owner.getByRole("button", { name: /^Account: Ada Owner/ }).click();
  await expect(owner.getByRole("dialog")).toContainText("Acme Support");
  await owner.keyboard.press("Escape");
  const [{ n }] = await (async () => {
    const { tenant } = await import("../../server/db");
    const { workspaceAt } = await import("../../server/workspaces");
    const w = (await workspaceAt(relay.db.connect, "acme"))!;
    return tenant(relay.db.connect, w, async (q) => (await q.query<{ n: number }>("SELECT count(*)::int AS n FROM conversations")).rows);
  })();
  expect(n).toBe(0);
  await expect(owner.getByText("Demo customer")).toHaveCount(0);
  // Signed in at Acme's address only: the demo workspace's address doesn't know this session.
  const demo = await owner.context().newPage();
  await demo.goto("http://demo.relay.localhost:9271/agent");
  await expect(demo.getByRole("button", { name: /^Account: Ada Owner/ })).toHaveCount(0);
});

test("the link at another workspace's address is refused, and an address nobody has says so", async ({ browser }) => {
  const url = new URL(await invitation());
  const elsewhere = await (await browser.newContext()).newPage();
  await elsewhere.goto(`http://demo.relay.localhost:9271/invite${url.hash}`);
  await expect(elsewhere.getByRole("region", { name: "Join a workspace" }).getByRole("alert")).toContainText("This invitation link isn't valid");
  const nowhere = await (await browser.newContext()).newPage();
  await nowhere.goto("http://nobody.relay.localhost:9271/signin");
  const signin = nowhere.getByRole("region", { name: "Sign in" });
  await signin.getByLabel("Email").fill("owner@acme.example");
  await signin.getByLabel("Password").fill(PASSWORD);
  await signin.getByRole("button", { name: "Sign in" }).click();
  await expect(signin.getByRole("alert")).toHaveText("There's no Relay workspace at this address.");
});

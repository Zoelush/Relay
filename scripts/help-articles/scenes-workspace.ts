/**
 * Phase 17 L4c2a (docs/LAUNCH_PLAN.md, decision 50): the scenes behind the articles about running a
 * workspace (`articles-workspace.ts`), appended to `SCENES`. Stills of each page as it looks on the
 * capture's local Relay, with clips where a flow matters. Nothing here reaches an outside provider:
 * the Intercom import reads the local stand-in, and no AI provider is saved or tested.
 *
 * Scenes share the capture's Relay, so one that needs earlier state (a password, a connection)
 * makes it itself when it's missing, and each can be recorded alone.
 */
import type { Locator, Page } from "@playwright/test";
import type { Scene } from "./scenes";
import type { Studio } from "./studio";

const PASSWORD = "correct horse battery staple";

async function settings(s: Studio, origin: string, page: string) {
  await s.go(origin + "/agent#settings/" + page, 2500);
}
const card = (p: Page, name: string) => p.getByRole("region", { name, exact: true });
/** Brings an element into view and lets the page settle before a still. */
async function bring(s: Studio, target: Locator, settle = 500) {
  await target.first().scrollIntoViewIfNeeded();
  await s.page.waitForTimeout(settle);
}
/** A password for the signed-in teammate, so two-factor can be set up. */
async function ensurePassword(s: Studio) {
  const set = s.page.getByRole("button", { name: "Set password" });
  if (!(await set.count())) return;
  await s.page.getByLabel("Email to sign in with").fill("support@relay.test");
  await s.page.getByLabel("New password", { exact: true }).fill(PASSWORD);
  await s.page.getByLabel("New password again").fill(PASSWORD);
  await set.click();
  await s.page.getByText("You can now sign in with your email and password.").waitFor();
}
/** Connected to the local Intercom stand-in. */
async function ensureIntercom(s: Studio) {
  if (await s.page.getByRole("button", { name: "Start a dry run" }).count()) return;
  await s.page.getByLabel("Access token").fill("local-intercom-token-00000000");
  await s.page.getByRole("button", { name: "Connect" }).click();
  await s.page.getByRole("button", { name: "Start a dry run" }).waitFor();
}

export const WORKSPACE_SCENES: Scene[] = [
  // ─── Signing in ─────────────────────────────────────────────────────────────────────────────
  {
    name: "signin-password",
    async run(s, origin) {
      await settings(s, origin, "sign-in");
      await s.snap(600);
      await s.click(s.page.getByLabel("Email to sign in with"));
      await s.page.getByLabel("Email to sign in with").fill("");
      await s.type("support@relay.test", 3);
      await s.click(s.page.getByLabel("New password", { exact: true }));
      await s.type(PASSWORD, 4);
      await s.click(s.page.getByLabel("New password again"));
      await s.type(PASSWORD, 4);
      await s.click(s.page.getByRole("button", { name: "Set password" }), { settle: 1500 });
      await s.wait(1600);
      return s.clip();
    },
  },
  {
    name: "signin-two-factor",
    async run(s, origin) {
      await settings(s, origin, "sign-in");
      await ensurePassword(s);
      await s.page.getByRole("button", { name: "Set up two-factor" }).click();
      const form = s.page.getByRole("form", { name: "Turn on two-factor" });
      await form.waitFor();
      await s.page.waitForTimeout(800);
      const qr = card(s.page, "Two-factor").locator("img, svg, canvas").first();
      await bring(s, card(s.page, "Two-factor"));
      await s.hideCursor();
      await s.markers([
        { target: qr, n: 1, place: "left" },
        { target: form.getByLabel("Code from your app"), n: 2, place: "left" },
        { target: form.getByRole("button", { name: "Turn on" }), n: 3, place: "right" },
      ]);
      return s.still();
    },
  },

  // ─── Teammates and roles ────────────────────────────────────────────────────────────────────
  {
    name: "teammates-invite",
    async run(s, origin) {
      await settings(s, origin, "teammates");
      const invitations = card(s.page, "Invitations");
      await bring(s, invitations);
      await s.prepare();
      await s.snap(600);
      await s.click(invitations.getByLabel("Email", { exact: true }));
      await s.type("sam@shop.test", 3);
      await s.click(invitations.getByLabel("Name (optional)"));
      await s.type("Sam", 2);
      await s.click(invitations.getByLabel("Role"));
      await invitations.getByLabel("Role").selectOption({ label: "Agent" });
      await s.snap(500);
      await s.click(invitations.getByRole("button", { name: "Invite", exact: true }), { settle: 1500 });
      await bring(s, invitations.getByRole("button", { name: "Withdraw" }), 300);
      await s.wait(1800);
      return s.clip();
    },
  },
  {
    name: "roles-edit",
    async run(s, origin) {
      await settings(s, origin, "roles");
      await s.page.getByRole("button", { name: "Edit Agent" }).click();
      await s.page.getByLabel("Role name").waitFor();
      const which = s.page.getByText("Which conversations", { exact: true });
      // The form's top at the top of the page, so its permissions are in view below.
      await s.page.getByLabel("Role name").evaluate((e) => e.scrollIntoView({ block: "start" }));
      await s.page.waitForTimeout(500);
      await s.hideCursor();
      await s.markers([
        { target: which, n: 1, place: "left" },
        { target: s.page.getByText("Conversations", { exact: true }).last(), n: 2, place: "left" },
      ]);
      return s.still();
    },
  },

  // ─── Workspace and brands ───────────────────────────────────────────────────────────────────
  {
    name: "workspace-general",
    async run(s, origin) {
      await settings(s, origin, "general");
      await s.hideCursor();
      await bring(s, s.page.getByLabel("Workspace name"));
      await s.markers([
        { target: s.page.getByLabel("Workspace name"), n: 1, place: "left" },
        { target: s.page.getByLabel("Timezone"), n: 2, place: "left" },
        { target: s.page.getByLabel("Team language"), n: 3, place: "left" },
        { target: s.page.getByRole("button", { name: "Create a test workspace" }), n: 4, place: "left" },
      ]).catch(async () => {
        // The test workspace is lower on a short window: mark the first three only.
        await s.clearMarkers();
        await s.markers([
          { target: s.page.getByLabel("Workspace name"), n: 1, place: "left" },
          { target: s.page.getByLabel("Timezone"), n: 2, place: "left" },
          { target: s.page.getByLabel("Team language"), n: 3, place: "left" },
        ]);
      });
      return s.still();
    },
  },
  {
    name: "brands-new",
    async run(s, origin) {
      await settings(s, origin, "brands");
      await s.snap(700);
      await s.click(s.page.getByLabel("Brand name"));
      await s.type("Acme Garden", 3);
      await s.click(s.page.getByRole("button", { name: "Add brand" }), { settle: 1500 });
      await s.moveTo(s.page.getByRole("button", { name: "Messenger for Acme Garden" }));
      await s.wait(1600);
      return s.clip();
    },
  },

  // ─── Moving from Intercom ───────────────────────────────────────────────────────────────────
  {
    name: "import-connect",
    async run(s, origin) {
      await settings(s, origin, "import");
      await s.snap(700);
      await s.click(s.page.getByLabel("Where your Intercom workspace is hosted"));
      await s.page.getByLabel("Where your Intercom workspace is hosted").selectOption({ label: "United States" });
      await s.click(s.page.getByLabel("Access token"));
      await s.type("local-intercom-token-00000000", 4);
      await s.click(s.page.getByRole("button", { name: "Connect" }), { settle: 2000 });
      await s.moveTo(s.page.getByRole("button", { name: "Start a dry run" }));
      await s.wait(1800);
      return s.clip();
    },
  },
  {
    name: "import-dry-run",
    async run(s, origin) {
      await settings(s, origin, "import");
      await ensureIntercom(s);
      await s.page.getByRole("button", { name: "Start a dry run" }).click();
      const counts = s.page.getByRole("table").first();
      await counts.waitFor();
      // Let the run read every stage, so the counts are complete.
      await s.page.getByText(/Dry run · (Done|Finished|Complete)/).waitFor({ timeout: 60000 }).catch(() => {});
      await s.page.waitForTimeout(1500);
      await bring(s, counts);
      await s.hideCursor();
      const examples = s.page.getByText(/Conflicts, skips and renamed attributes/);
      await s.markers([
        { target: counts, n: 1, place: "left" },
        ...((await examples.count()) && (await examples.first().isVisible()) ? [{ target: examples, n: 2, place: "left" as const }] : []),
      ]);
      return s.still();
    },
  },

  // ─── Security ───────────────────────────────────────────────────────────────────────────────
  {
    name: "security-health-check",
    async run(s, origin) {
      await settings(s, origin, "health-check");
      await s.hideCursor();
      const attention = card(s.page, "Needs attention");
      await bring(s, attention);
      await s.markers([
        { target: attention, n: 1, place: "left" },
        { target: attention.getByRole("link", { name: "Change" }).or(attention.getByRole("button", { name: "Change" })).first(), n: 2, place: "right" },
      ]);
      return s.still();
    },
  },
  {
    name: "security-access",
    async run(s, origin) {
      await settings(s, origin, "access");
      await s.hideCursor();
      await s.markers([
        { target: s.page.getByText("Require two-factor for everyone who signs in with a password"), n: 1, place: "left" },
        { target: s.page.getByLabel("The app", { exact: true }), n: 2, place: "left" },
      ]);
      return s.still();
    },
  },
  {
    name: "security-audit",
    async run(s, origin) {
      await settings(s, origin, "audit");
      await s.hideCursor();
      await s.markers([
        { target: s.page.getByLabel("From"), n: 1, place: "left" },
        { target: s.page.getByRole("table").first(), n: 2, place: "left" },
      ]);
      return s.still();
    },
  },

  // ─── Privacy ────────────────────────────────────────────────────────────────────────────────
  {
    name: "privacy-data-request",
    async run(s, origin) {
      await settings(s, origin, "data-requests");
      await s.snap(700);
      await s.click(s.page.getByLabel("Email, phone, external ID or contact ID"));
      await s.type("ada@example.com", 3);
      await s.click(s.page.getByRole("button", { name: "Find" }), { settle: 1500 });
      await s.moveTo(s.page.getByRole("button", { name: "Export their data" }));
      await s.wait(1200);
      await s.moveTo(s.page.getByRole("button", { name: /Delete everything about them/ }));
      await s.wait(1600);
      return s.clip();
    },
  },
  {
    name: "privacy-redaction",
    async run(s, origin) {
      await settings(s, origin, "data-protection");
      const patterns = s.page.getByRole("form", { name: "Add a pattern" });
      await bring(s, patterns);
      await s.prepare();
      await s.snap(700);
      await s.click(patterns.getByLabel("Name", { exact: true }));
      await s.type("Account numbers", 3);
      await s.click(patterns.getByRole("textbox", { name: /^Pattern/ }));
      await s.type("ACC-\\d{8}", 2);
      await s.click(patterns.getByLabel("Try it on"));
      await s.type("My account is ACC-12345678, thanks", 4);
      await s.click(patterns.getByRole("button", { name: "Try", exact: true }), { settle: 1200 });
      await s.moveTo(patterns.getByLabel("Result"));
      await s.wait(2200);
      return s.clip();
    },
  },

  // ─── Billing ────────────────────────────────────────────────────────────────────────────────
  {
    name: "billing-plan",
    async run(s, origin) {
      await settings(s, origin, "plan");
      await s.hideCursor();
      await s.markers([
        { target: s.page.getByText(/^You're on /), n: 1, place: "left" },
        { target: s.page.getByRole("button", { name: /^Move to / }).first(), n: 2, place: "left" },
        { target: card(s.page, "Compare plans").getByRole("heading").first(), n: 3, place: "left" },
      ]);
      return s.still();
    },
  },
  {
    name: "billing-usage",
    async run(s, origin) {
      await settings(s, origin, "usage");
      await s.hideCursor();
      const limits = card(s.page, "Limits and spend cap");
      await s.markers([
        { target: s.page.getByRole("table").first(), n: 1, place: "inside" },
        ...((await limits.isVisible()) ? [{ target: limits.getByRole("heading").first(), n: 2, place: "left" as const }] : []),
      ]);
      return s.still();
    },
  },
  {
    name: "billing-invoices",
    async run(s, origin) {
      await settings(s, origin, "invoices");
      await s.hideCursor();
      await s.markers([
        { target: card(s.page, "Payment method").getByRole("heading").first(), n: 1, place: "left" },
        { target: s.page.getByLabel("Billing email"), n: 2, place: "left" },
      ]);
      return s.still();
    },
  },

  // ─── Your own AI provider ───────────────────────────────────────────────────────────────────
  {
    name: "ai-provider-connect",
    async run(s, origin) {
      await settings(s, origin, "ai-providers");
      await s.page.getByRole("button", { name: "Connect" }).first().click();
      const key = s.page.getByLabel("API key");
      await key.waitFor();
      // A made-up key, typed only to show the form; the form is never saved or tested.
      await key.fill("sk-ant-example-only");
      await s.page.getByLabel("Model", { exact: true }).fill("claude-sonnet-5-5");
      await bring(s, key);
      await s.hideCursor();
      await s.markers([
        { target: key, n: 1, place: "left" },
        { target: s.page.getByLabel("Model", { exact: true }), n: 2, place: "left" },
        { target: s.page.getByLabel("Model for classifying messages (optional)"), n: 3, place: "left" },
      ]);
      return s.still();
    },
  },
  {
    name: "ai-provider-choice",
    async run(s, origin) {
      await settings(s, origin, "ai-providers");
      await s.hideCursor();
      await s.markers([
        { target: s.page.getByLabel("Primary"), n: 1, place: "left" },
        { target: s.page.getByLabel("Fallback"), n: 2, place: "left" },
        { target: card(s.page, "Providers").getByRole("heading").first(), n: 3, place: "left" },
      ]);
      return s.still();
    },
  },
];

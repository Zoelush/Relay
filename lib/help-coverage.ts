/**
 * Phase 17 L4c1 (docs/LAUNCH_STEP10.md; decisions 37 and 44): which help article explains each
 * area of the agent app and each Settings page, by its key in `scripts/help-articles/articles.ts`.
 * L4c1 listed the articles still owed; L4c2a and L4c2b (docs/LAUNCH_STEP11.md, LAUNCH_STEP12.md)
 * wrote them, so every entry now names a written article.
 *
 * `tests/launch-docs.test.ts` fails on an area in the strip or a page `settingsOverview` lists that
 * isn't here, and on an article key that doesn't exist: a new area or page needs its article. What
 * only Relay's operators use is `OPERATOR_ONLY`, documented in the operator docs rather than the
 * help center.
 *
 * Imports nothing, so the test and the article scripts can both read it.
 */
export type Coverage = { article: string };

const a = (article: string): Coverage => ({ article });

/** The agent app's strip, by area id (`components/relay/postgres-inbox.tsx`). */
export const AREA_COVERAGE: Record<string, Coverage> = {
  inbox: a("replying-notes-and-mentions"),
  zoe: a("zoe-your-ai-agent"),
  workflows: a("building-a-workflow"),
  knowledge: a("writing-articles-and-your-help-center"),
  people: a("people-and-their-data"),
  reports: a("reports"),
  outbound: a("outbound-messages"),
  notifications: a("your-profile-notifications-and-theme"),
  shortcuts: a("assign-snooze-close-and-prioritise"),
};

/** Every Settings page `settingsOverview` lists, by page id. */
export const SETTINGS_COVERAGE: Record<string, Coverage> = {
  // Personal
  profile: a("your-profile-notifications-and-theme"),
  notifications: a("your-profile-notifications-and-theme"),
  appearance: a("your-profile-notifications-and-theme"),
  "sign-in": a("signing-in-and-your-devices"),
  views: a("views-team-inboxes-and-bulk-actions"),
  // Workspace
  general: a("your-workspace-and-brands"),
  teammates: a("teammates-and-roles"),
  roles: a("teammates-and-roles"),
  "office-hours": a("office-hours-and-slas"),
  import: a("moving-from-intercom"),
  // Inbox
  teams: a("teams-assignment-and-workload"),
  assignments: a("teams-assignment-and-workload"),
  macros: a("saving-replies-as-macros"),
  customizations: a("assign-snooze-close-and-prioritise"),
  "ticket-types": a("tickets-and-ticket-types"),
  slas: a("office-hours-and-slas"),
  // Data
  tags: a("people-and-their-data"),
  attributes: a("people-and-their-data"),
  "custom-objects": a("people-and-their-data"),
  // Channels
  brands: a("your-workspace-and-brands"),
  messenger: a("setting-up-the-messenger"),
  portal: a("tickets-and-ticket-types"),
  email: a("email-as-a-channel"),
  suppressions: a("email-as-a-channel"),
  whatsapp: a("messaging-apps"),
  sms: a("messaging-apps"),
  meta: a("messaging-apps"),
  community: a("messaging-apps"),
  voice: a("phone-calls"),
  // Knowledge and AI
  "ai-agent": a("zoe-your-ai-agent"),
  "ai-providers": a("your-own-ai-provider"),
  copilot: a("the-agent-copilot"),
  workflows: a("building-a-workflow"),
  "help-centers": a("writing-articles-and-your-help-center"),
  websites: a("knowledge-sources"),
  "ai-index": a("knowledge-sources"),
  "content-health": a("knowledge-sources"),
  // Outbound
  outbound: a("outbound-messages"),
  events: a("outbound-messages"),
  subscriptions: a("outbound-messages"),
  // Reports
  reporting: a("reports"),
  // Developers
  developers: a("api-webhooks-and-apps"),
  webhooks: a("api-webhooks-and-apps"),
  apps: a("api-webhooks-and-apps"),
  "app-directory": a("api-webhooks-and-apps"),
  traces: a("api-webhooks-and-apps"),
  // Security
  access: a("security-settings"),
  sso: a("security-settings"),
  sessions: a("security-settings"),
  audit: a("security-settings"),
  "support-access": a("security-settings"),
  "health-check": a("security-settings"),
  links: a("security-settings"),
  "data-requests": a("privacy-and-data-protection"),
  retention: a("privacy-and-data-protection"),
  "data-protection": a("privacy-and-data-protection"),
  trust: a("privacy-and-data-protection"),
  // Billing
  plan: a("plan-and-billing"),
  seats: a("plan-and-billing"),
  usage: a("plan-and-billing"),
  invoices: a("plan-and-billing"),
};

/**
 * What only Relay's operators use: never in the help center. Each is explained in the operator doc
 * named, which the test checks mentions it.
 */
export const OPERATOR_ONLY: Record<string, { doc: string; mentions: string }> = {
  "The Operations page": { doc: "docs/RUNBOOK.md", mentions: "/ops" },
  "Posting status page incidents": { doc: "docs/RUNBOOK.md", mentions: "status:post" },
  "Making a workspace": { doc: "docs/RUNBOOK.md", mentions: "workspace:create" },
  "Reviewing apps for the directory": { doc: "docs/TEST_WORKSPACE_STEP6.md", mentions: "npm run directory" },
  "Restoring a workspace": { doc: "docs/RUNBOOK.md", mentions: "restore:workspace" },
  "The dependency audit and bundle scan": { doc: "docs/RUNBOOK.md", mentions: "security:audit" },
  "Incidents and on-call": { doc: "docs/RUNBOOK.md", mentions: "## Incidents and on-call" },
  "The Workers' configuration": { doc: "docs/CONFIGURATION.md", mentions: "RELAY_ONCALL_EMAIL" },
};

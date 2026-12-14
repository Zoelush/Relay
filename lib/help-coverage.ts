/**
 * Phase 17 L4c1 (docs/LAUNCH_STEP10.md; decisions 37 and 44): which help article explains each
 * area of the agent app and each Settings page. Each entry is one of:
 * - an article in `scripts/help-articles/articles.ts`;
 * - an article planned for L4c2 (`TO_WRITE`).
 *
 * `tests/launch-docs.test.ts` fails on an area in the strip or a page `settingsOverview` lists that
 * isn't here, and on an article key that doesn't exist. What only Relay's operators use is
 * `OPERATOR_ONLY`, documented in the operator docs rather than the help center.
 *
 * Imports nothing, so the test and the article scripts can both read it.
 */
export type Coverage = { article: string } | { toWrite: PlannedArticle };

/** L4c2's articles: key, then title. Each one covers the entries that name it. */
export const TO_WRITE = {
  "signing-in-and-your-devices": "Signing in, two-factor and your devices",
  "teammates-and-roles": "Teammates, roles and permissions",
  "your-workspace-and-brands": "Your workspace and its brands",
  "moving-from-intercom": "Moving from Intercom",
  "email-as-a-channel": "Email: your inbound address, sending domain and suppressions",
  "messaging-apps": "WhatsApp, SMS, Instagram, Facebook, Slack and Discord",
  "phone-calls": "Phone calls",
  "security-settings": "Security: two-factor, single sign-on, sessions and the audit log",
  "privacy-and-data-protection": "Privacy: data requests, retention and redaction",
  "knowledge-sources": "Websites, the AI index and content health",
  "your-own-ai-provider": "Using your own AI provider",
  "plan-and-billing": "Your plan, seats, usage and invoices",
  "reports": "Reports and the live dashboard",
  "api-webhooks-and-apps": "The API, webhooks and apps",
  "outbound-messages": "Outbound messages, events and subscriptions",
  "people-and-their-data": "People, companies and their data",
} as const;
export type PlannedArticle = keyof typeof TO_WRITE;

const a = (article: string): Coverage => ({ article });
const w = (planned: PlannedArticle): Coverage => ({ toWrite: planned });

/** The agent app's strip, by area id (`components/relay/postgres-inbox.tsx`). */
export const AREA_COVERAGE: Record<string, Coverage> = {
  inbox: a("replying-notes-and-mentions"),
  zoe: a("zoe-your-ai-agent"),
  workflows: a("building-a-workflow"),
  knowledge: a("writing-articles-and-your-help-center"),
  people: w("people-and-their-data"),
  reports: w("reports"),
  outbound: w("outbound-messages"),
  notifications: a("your-profile-notifications-and-theme"),
  shortcuts: a("assign-snooze-close-and-prioritise"),
};

/** Every Settings page `settingsOverview` lists, by page id. */
export const SETTINGS_COVERAGE: Record<string, Coverage> = {
  // Personal
  profile: a("your-profile-notifications-and-theme"),
  notifications: a("your-profile-notifications-and-theme"),
  appearance: a("your-profile-notifications-and-theme"),
  "sign-in": w("signing-in-and-your-devices"),
  views: a("views-team-inboxes-and-bulk-actions"),
  // Workspace
  general: w("your-workspace-and-brands"),
  teammates: w("teammates-and-roles"),
  roles: w("teammates-and-roles"),
  "office-hours": a("office-hours-and-slas"),
  import: w("moving-from-intercom"),
  // Inbox
  teams: a("teams-assignment-and-workload"),
  assignments: a("teams-assignment-and-workload"),
  macros: a("saving-replies-as-macros"),
  customizations: a("assign-snooze-close-and-prioritise"),
  "ticket-types": a("tickets-and-ticket-types"),
  slas: a("office-hours-and-slas"),
  // Data
  tags: w("people-and-their-data"),
  attributes: w("people-and-their-data"),
  "custom-objects": w("people-and-their-data"),
  // Channels
  brands: w("your-workspace-and-brands"),
  messenger: a("setting-up-the-messenger"),
  portal: a("tickets-and-ticket-types"),
  email: w("email-as-a-channel"),
  suppressions: w("email-as-a-channel"),
  whatsapp: w("messaging-apps"),
  sms: w("messaging-apps"),
  meta: w("messaging-apps"),
  community: w("messaging-apps"),
  voice: w("phone-calls"),
  // Knowledge and AI
  "ai-agent": a("zoe-your-ai-agent"),
  "ai-providers": w("your-own-ai-provider"),
  workflows: a("building-a-workflow"),
  "help-centers": a("writing-articles-and-your-help-center"),
  websites: w("knowledge-sources"),
  "ai-index": w("knowledge-sources"),
  "content-health": w("knowledge-sources"),
  // Outbound
  outbound: w("outbound-messages"),
  events: w("outbound-messages"),
  subscriptions: w("outbound-messages"),
  // Reports
  reporting: w("reports"),
  // Developers
  developers: w("api-webhooks-and-apps"),
  webhooks: w("api-webhooks-and-apps"),
  apps: w("api-webhooks-and-apps"),
  "app-directory": w("api-webhooks-and-apps"),
  traces: w("api-webhooks-and-apps"),
  // Security
  access: w("security-settings"),
  sso: w("security-settings"),
  sessions: w("security-settings"),
  audit: w("security-settings"),
  "support-access": w("security-settings"),
  "health-check": w("security-settings"),
  links: w("security-settings"),
  "data-requests": w("privacy-and-data-protection"),
  retention: w("privacy-and-data-protection"),
  "data-protection": w("privacy-and-data-protection"),
  trust: w("privacy-and-data-protection"),
  // Billing
  plan: w("plan-and-billing"),
  seats: w("plan-and-billing"),
  usage: w("plan-and-billing"),
  invoices: w("plan-and-billing"),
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

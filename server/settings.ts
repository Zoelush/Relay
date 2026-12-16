import { TEAMMATE_LANGUAGES } from "../lib/copilot";
import { assert, DomainError, type Sql } from "./db";
import { authorize, can, type Capability } from "./policy";
import { featureOn } from "./plans";

/**
 * Settings (S1; docs/SETTINGS_STEP1.md). One area for everything a teammate or a workspace
 * manager can configure, behind `settings_v1`. This step holds the personal pages (your profile
 * and notifications) and the workspace's General page; the other pages either link to where a
 * feature is already managed (Knowledge, saved views) or arrive in S2 and S3.
 *
 * Personal settings follow the account, not the browser. Workspace settings need
 * `workspace.manage`. Every page a teammate may open is listed by `settingsOverview`, so the
 * client never offers a page the server would refuse.
 */
export type NotificationPrefs = { desktop: boolean; sound: boolean };
const invalid = (message: string): never => {
  throw new DomainError("INVALID_SETTINGS", message, 400);
};

export async function settingsEnabled(db: Sql, w: string) {
  return (
    (
      await db.query(
        "SELECT 1 FROM workspace_features WHERE workspace_id=$1 AND name='settings_v1' AND enabled",
        [w],
      )
    ).rows.length > 0
  );
}
export async function requireSettings(db: Sql, w: string) {
  assert(
    await settingsEnabled(db, w),
    "SETTINGS_DISABLED",
    "Settings are not enabled for this workspace.",
    404,
  );
}
// Phase 16 C8a: a page listed by its rollout flag is listed only when the plan has its feature too.
const flag = (db: Sql, w: string, name: string) => featureOn(db, w, name);

/** A valid IANA timezone, such as Europe/London. */
export function validTimezone(value: unknown) {
  if (typeof value !== "string" || !value || value.length > 64)
    return invalid("Choose a timezone, such as Europe/London.");
  try {
    return new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions()
      .timeZone;
  } catch {
    return invalid("Choose a timezone, such as Europe/London.");
  }
}
/** A language tag for the team's language, such as en or pt-BR. */
export function validLanguage(value: unknown) {
  if (typeof value !== "string" || value.length < 2 || value.length > 35)
    return invalid("Choose a language.");
  try {
    return Intl.getCanonicalLocales(value)[0];
  } catch {
    return invalid("Choose a language.");
  }
}
const name = (value: unknown, what: string) => {
  const v = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (!v || v.length > 80)
    invalid(`Give ${what} a name of up to 80 characters.`);
  return v;
};
const prefs = (value: unknown): NotificationPrefs => {
  const v = (value ?? {}) as Partial<NotificationPrefs>;
  return { desktop: v.desktop === true, sound: v.sound === true };
};

/**
 * The pages this teammate may open, by id. Personal pages are everyone's; the rest follow the
 * permission (and flag) of what they configure.
 */
export async function settingsOverview(db: Sql, w: string, principal: string) {
  await authorize(db, w, principal, "conversations.read");
  await requireSettings(db, w);
  const has = (c: Capability) => can(db, w, principal, c);
  const knowledge = await flag(db, w, "knowledge_v1");
  const manageKnowledge = knowledge && (await has("knowledge.manage"));
  const pages: string[] = ["profile", "notifications", "appearance"];
  if (await has("workspace.manage")) pages.push("general");
  // People (S3a): teammates' roles, and the roles themselves.
  if (await has("teammates.manage")) pages.push("teammates", "roles");
  const manage = await has("workspace.manage");
  // Helpdesk (S2a): teams and routing, office hours and SLAs, each with its feature.
  if (manage && (await flag(db, w, "routing_v1"))) pages.push("teams", "assignments");
  if (manage && (await flag(db, w, "sla_v1")))
    pages.push("office-hours", "slas");
  // Helpdesk data (S2b): tags and conversation attributes; ticket types with tickets.
  if (manage) pages.push("tags", "attributes");
  // Phase 01 P3: custom object types, while the feature is on.
  if (manage && (await featureOn(db, w, "custom_objects_v1"))) pages.push("custom-objects");
  if ((await flag(db, w, "tickets_v1")) && (await has("tickets.manage")))
    pages.push("ticket-types");
  // Channels (S3b): brands, each brand's messenger, and the customer portal.
  if (manage) {
    pages.push("brands");
    if (await flag(db, w, "messenger_v2")) pages.push("messenger");
    if (await flag(db, w, "portal_v1")) pages.push("portal");
    // Phase 12 E1: the suppression list, while channels are on.
    if (await flag(db, w, "channels_v1")) {
      // Phase 12 E2: email's inbound addresses and forwarding.
      if (await flag(db, w, "channel_email_v1")) pages.push("email");
      // Phase 12 E5: WhatsApp's numbers, templates and opt-ins.
      if (await flag(db, w, "channel_whatsapp_v1")) pages.push("whatsapp");
      // Phase 12 E6: SMS's account, numbers, prices and consent.
      if (await flag(db, w, "channel_sms_v1")) pages.push("sms");
      // Phase 12 E7: a Facebook Page and its Instagram account (either channel on).
      if ((await flag(db, w, "channel_facebook_v1")) || (await flag(db, w, "channel_instagram_v1"))) pages.push("meta");
      // Phase 12 E8: Slack and Discord (either channel on).
      if ((await flag(db, w, "channel_slack_v1")) || (await flag(db, w, "channel_discord_v1"))) pages.push("community");
      // Phase 12 E9: calls (through SMS's Twilio account).
      if (await flag(db, w, "channel_voice_v1")) pages.push("voice");
      pages.push("suppressions");
    }
  }
  if (await has("macros.use")) pages.push("macros");
  // Customizations is about how the inbox works for you (its shortcuts, for now): every teammate.
  pages.push("customizations");
  if (await flag(db, w, "agent_inbox_views_v1")) pages.push("views");
  // Workflows (phase 11 W2) have their own area; Settings links to it for those who manage them.
  if (manage && (await flag(db, w, "workflows_v1"))) pages.push("workflows");
  // Phase 13 O1: the events tracked, and subscription types.
  if (manage && (await flag(db, w, "segments_v1"))) pages.push("events", "subscriptions");
  // Phase 14 R1: reporting's data (how current it is) and the metric dictionary.
  if ((await has("reports.view")) && (await flag(db, w, "reports_v1"))) pages.push("reporting");
  // Phase 13 O2: outbound's limits (the cap across all messages, quiet hours).
  if (manage && (await flag(db, w, "segments_v1")) && (await flag(db, w, "outbound_v1"))) pages.push("outbound");
  // The AI agent (phase 08 A2a): its handover choices, for workspace managers.
  if (manage && (await flag(db, w, "ai_agent_v1"))) pages.push("ai-agent");
  // Phase 16 C9d: the workspace's own AI providers for Zoe.
  if (manage && (await flag(db, w, "ai_providers_v1"))) pages.push("ai-providers");
  // Phase 10 K1: the agent copilot's switches and budget.
  if (manage && (await flag(db, w, "copilot_v1"))) pages.push("copilot");
  // Phase 17 I1: importing from Intercom.
  if (manage && (await featureOn(db, w, "import_v1"))) pages.push("import");
  if (manageKnowledge) {
    pages.push("help-centers");
    if (await flag(db, w, "knowledge_sync_v1")) pages.push("websites");
    if (await flag(db, w, "knowledge_index_v1")) pages.push("ai-index");
    if (await flag(db, w, "knowledge_health_v1")) pages.push("content-health");
  }
  // Phase 15 D1: personal access tokens and the API's usage, for every teammate (their own tokens).
  if (await flag(db, w, "developer_api_v1")) pages.push("developers");
  // Phase 17 O1: finding a conversation by the reference a customer quotes.
  if (manage) pages.push("traces");
  // Phase 15 D3: webhooks, for who manages the workspace.
  if (manage && (await flag(db, w, "developer_api_v1"))) pages.push("webhooks");
  // Phase 15 D4: apps registered here, and apps installed here.
  if (manage && (await flag(db, w, "developer_api_v1"))) pages.push("apps");
  // T3b: the app directory, for who may install apps here.
  if (manage && (await flag(db, w, "developer_api_v1"))) pages.push("app-directory");
  // Phase 16 C3a: your own sign-in for everyone; sessions for who manages security.
  if (await flag(db, w, "security_v1")) pages.push("sign-in");
  if ((await has("security.manage")) && (await flag(db, w, "security_v1"))) pages.push("sessions");
  // Phase 16 C3b: requiring two-factor, and the IP allowlists.
  if ((await has("security.manage")) && (await flag(db, w, "security_v1"))) pages.push("access");
  // Phase 16 C4a: single sign-on.
  if ((await has("security.manage")) && (await flag(db, w, "security_v1"))) pages.push("sso");
  // Phase 16 C5a: exporting and deleting a person's data.
  if ((await has("security.manage")) && (await flag(db, w, "security_v1"))) pages.push("data-requests");
  // Phase 16 C6a: retention policies.
  if ((await has("security.manage")) && (await flag(db, w, "security_v1"))) pages.push("retention");
  // Phase 16 C6b: redaction rules and what reaches the model.
  if ((await has("security.manage")) && (await flag(db, w, "security_v1"))) pages.push("data-protection");
  // Phase 16 C7a: trusted and blocked link domains.
  if ((await has("security.manage")) && (await flag(db, w, "security_v1"))) pages.push("links");
  // Phase 16 C7b: read-only access for Relay support.
  if ((await has("security.manage")) && (await flag(db, w, "security_v1"))) pages.push("support-access");
  // Phase 16 C7c: the security health check, and the subprocessors and how data is protected.
  if ((await has("security.manage")) && (await flag(db, w, "security_v1"))) pages.push("health-check", "trust");
  // Phase 16 C8a: the plan, for who manages billing.
  // Phase 16 C8b: and who occupies each seat.
  // Phase 16 C9a: and metered usage.
  if (await has("billing.manage")) pages.push("plan", "seats", "usage");
  // Phase 16 C10a: invoices, the card and the billing details, once billing is on.
  if ((await has("billing.manage")) && (await flag(db, w, "billing_v1"))) pages.push("invoices");
  // Phase 16 C1: the audit log, for who manages security (C2's permission).
  if ((await has("security.manage")) && (await flag(db, w, "security_v1"))) pages.push("audit");
  // TODO(phase 16 C3–C10): sign-in, sessions, data, usage and billing. TODO(phase 12): email and other channels. TODO(phase 08 B1): more AI agent pages.
  return { pages };
}

export async function readSettings(
  db: Sql,
  w: string,
  principal: string,
  section: string,
) {
  await requireSettings(db, w);
  if (section === "profile") {
    const t = await authorize(db, w, principal, "conversations.read");
    const row = (
      await db.query<{
        name: string;
        timezone: string | null;
        signature: string;
        language: string;
        notification_prefs: unknown;
        role: string;
      }>(
        `SELECT t.name,t.timezone,t.signature,t.language,t.notification_prefs,r.name AS role FROM teammates t
         JOIN roles r ON r.workspace_id=t.workspace_id AND r.id=t.role_id WHERE t.workspace_id=$1 AND t.id=$2`,
        [w, t.id],
      )
    ).rows[0];
    return {
      name: row.name,
      role: row.role,
      timezone: row.timezone,
      signature: row.signature,
      // Phase 10 K3 (decision 14): the language copilot translates to and from for them.
      language: row.language,
      notifications: prefs(row.notification_prefs),
    };
  }
  if (section === "general") {
    await authorize(db, w, principal, "workspace.manage");
    const row = (
      await db.query<{
        brand: string;
        timezone: string | null;
        locale: string | null;
        teammates: string;
        contacts: string;
        conversations: string;
      }>(
        `SELECT w.brand,w.timezone,w.locale,
          (SELECT count(*) FROM teammates WHERE workspace_id=w.id)::text AS teammates,
          (SELECT count(*) FROM contacts WHERE workspace_id=w.id AND merged_into_contact_id IS NULL)::text AS contacts,
          (SELECT count(*) FROM conversations WHERE workspace_id=w.id AND merged_into_id IS NULL)::text AS conversations
         FROM workspace w WHERE w.id=$1`,
        [w],
      )
    ).rows[0];
    return {
      id: w,
      name: row.brand,
      timezone: row.timezone ?? "UTC",
      language: row.locale ?? "en",
      counts: {
        teammates: Number(row.teammates),
        contacts: Number(row.contacts),
        conversations: Number(row.conversations),
      },
    };
  }
  return invalid("Choose a settings page.");
}

export async function saveSettings(
  db: Sql,
  w: string,
  principal: string,
  p: Record<string, unknown>,
) {
  await requireSettings(db, w);
  if (p.section === "profile") {
    const t = await authorize(db, w, principal, "conversations.read");
    const signature =
      typeof p.signature === "string"
        ? p.signature.replace(/\r\n/g, "\n").trim()
        : "";
    if (signature.length > 1000)
      invalid("Keep your signature to 1,000 characters.");
    // Phase 10 K3: the teammate's language (kept as it was when a client doesn't send one).
    const language = p.language === undefined ? null : String(p.language);
    if (language !== null && !(TEAMMATE_LANGUAGES as readonly string[]).includes(language)) invalid("Choose a language.");
    if (language !== null) await db.query("UPDATE teammates SET language=$3 WHERE workspace_id=$1 AND id=$2", [w, t.id, language]);
    await db.query(
      "UPDATE teammates SET name=$3,timezone=$4,signature=$5 WHERE workspace_id=$1 AND id=$2",
      [
        w,
        t.id,
        name(p.name, "yourself"),
        p.timezone === null || p.timezone === ""
          ? null
          : validTimezone(p.timezone),
        signature,
      ],
    );
    return readSettings(db, w, principal, "profile");
  }
  if (p.section === "notifications") {
    const t = await authorize(db, w, principal, "conversations.read");
    await db.query(
      "UPDATE teammates SET notification_prefs=$3 WHERE workspace_id=$1 AND id=$2",
      [w, t.id, JSON.stringify(prefs(p.notifications))],
    );
    return readSettings(db, w, principal, "profile");
  }
  if (p.section === "general") {
    await authorize(db, w, principal, "workspace.manage");
    await db.query(
      "UPDATE workspace SET brand=$2,timezone=$3,locale=$4 WHERE id=$1",
      [
        w,
        name(p.name, "the workspace"),
        validTimezone(p.timezone),
        validLanguage(p.language),
      ],
    );
    return readSettings(db, w, principal, "general");
  }
  return invalid("Choose a settings page.");
}

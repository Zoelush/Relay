import { DomainError, type Sql } from "./db";
import { authorize, can, type Capability } from "./policy";
import { featureOn } from "./plans";
import { recordAudit } from "./audit";
import { websiteOrigin } from "./channel-settings";

/**
 * Phase 17 L1b (docs/LAUNCH_PLAN.md, decisions 2 and 13; docs/LAUNCH_STEP2.md): a new workspace's
 * first run, then its "Get set up" checklist.
 *
 * - **The first run** is due in a workspace made by `makeWorkspace` until someone who manages the
 *   workspace answers its two questions: the workspace's name and its website. The website becomes
 *   the messenger's allowed origin. Workspaces made before L1b have no onboarding row, so nothing is
 *   asked of them.
 * - **The checklist's steps tick themselves from records**, never a box someone ticks. Each step
 *   shows only to teammates with its permission, and only while its feature is in the plan. Someone
 *   with none of them never sees the checklist. Dismissing it hides it (the inbox's banner) for that
 *   person only. It's always reachable from the account menu.
 */
export type StepId = "messenger" | "teammate" | "email" | "help" | "zoe";
type Step = { id: StepId; title: string; detail: string; href: string; capability: Capability; flag?: string; done: string };
/** Each step: what it asks, where it's done, who may do it, and the record that ticks it. */
const STEPS: Step[] = [
  {
    id: "messenger",
    title: "Install the messenger on your website",
    detail: "Add Relay's snippet to your site, so customers can start a conversation from any page.",
    href: "#settings/messenger",
    capability: "workspace.manage",
    // A messenger session from one of its brand's allowed websites (Settings' preview starts none).
    done: `SELECT 1 FROM messenger_sessions s JOIN brands b ON b.workspace_id=s.workspace_id AND b.id=s.brand_id
           WHERE s.workspace_id=$1 AND jsonb_exists(COALESCE(b.settings->'allowedOrigins','[]'::jsonb), substring(s.page_url from '^[a-z]+://[^/]+')) LIMIT 1`,
  },
  {
    id: "teammate",
    title: "Invite a teammate",
    detail: "Bring in the people who answer customers. They get an email with a link to join.",
    href: "#settings/teammates",
    capability: "teammates.manage",
    // An invitation a teammate sent (not the owner's own from Relay), or a second teammate.
    done: `SELECT 1 FROM teammate_invitations WHERE workspace_id=$1 AND invited_by<>'relay-operator'
           UNION ALL SELECT 1 FROM (SELECT 1 FROM teammates WHERE workspace_id=$1 LIMIT 2) t HAVING count(*)>1 LIMIT 1`,
  },
  {
    id: "email",
    title: "Connect your support email",
    detail: "Forward your support address to Relay, so emails arrive in the inbox as conversations.",
    href: "#settings/email",
    capability: "workspace.manage",
    flag: "channel_email_v1",
    done: `SELECT 1 FROM email_inbound WHERE workspace_id=$1 UNION ALL SELECT 1 FROM email_domains WHERE workspace_id=$1 AND status='verified' LIMIT 1`,
  },
  {
    id: "help",
    title: "Add help content",
    detail: "Write an article or sync your website, so customers and Zoe can find answers.",
    href: "#knowledge",
    capability: "knowledge.manage",
    flag: "knowledge_v1",
    done: `SELECT 1 FROM knowledge_records WHERE workspace_id=$1 UNION ALL SELECT 1 FROM knowledge_sources WHERE workspace_id=$1 LIMIT 1`,
  },
  {
    id: "zoe",
    title: "Turn on Zoe",
    detail: "Let Zoe, Relay's AI agent, answer customers from your help content and hand over to your team.",
    href: "#zoe/settings",
    capability: "workspace.manage",
    flag: "ai_agent_v1",
    done: `SELECT 1 FROM ai_agents WHERE workspace_id=$1 AND enabled LIMIT 1`,
  },
];
export const STEP_IDS = STEPS.map((s) => s.id);

export type Onboarding = {
  /** The first run's questions, with what's there now, while it's due and this teammate may answer it. */
  firstRun: { name: string; website: string } | null;
  /** This teammate's steps (only those they may do); empty when they may do none. */
  steps: { id: StepId; title: string; detail: string; href: string; done: boolean }[];
  /** Whether the inbox shows the checklist's banner: a new workspace, not dismissed, steps left. */
  banner: boolean;
  dismissed: boolean;
};

export async function readOnboarding(db: Sql, w: string, principal: string): Promise<Onboarding> {
  const me = await authorize(db, w, principal, "conversations.read");
  const row = (await db.query<{ first_run_done_at: string | null }>("SELECT first_run_done_at FROM workspace_onboarding WHERE workspace_id=$1", [w])).rows[0];
  const manages = await can(db, w, principal, "workspace.manage");
  let firstRun: Onboarding["firstRun"] = null;
  if (row && !row.first_run_done_at && manages) {
    const r = (
      await db.query<{ brand: string; origins: string[] | null }>(
        "SELECT w.brand,(SELECT ARRAY(SELECT jsonb_array_elements_text(b.settings->'allowedOrigins')) FROM brands b WHERE b.workspace_id=w.id AND b.id='default') AS origins FROM workspace w WHERE w.id=$1",
        [w],
      )
    ).rows[0];
    firstRun = { name: r?.brand ?? "", website: r?.origins?.[0] ?? "" };
  }
  const steps: Onboarding["steps"] = [];
  for (const s of STEPS) {
    if (!(await can(db, w, principal, s.capability))) continue;
    if (s.flag && !(await featureOn(db, w, s.flag))) continue;
    const done = (await db.query(s.done, [w])).rows.length > 0;
    steps.push({ id: s.id, title: s.title, detail: s.detail, href: s.href, done });
  }
  const dismissed = (await db.query("SELECT 1 FROM checklist_dismissals WHERE workspace_id=$1 AND teammate_id=$2", [w, me.id])).rows.length > 0;
  const banner = !!row && !!row.first_run_done_at && !dismissed && steps.some((s) => !s.done);
  return { firstRun, steps, banner, dismissed };
}

/**
 * The first run answered: the workspace's name (and its default brand's, which the messenger and
 * emails show) and its website, added to the messenger's allowed websites. Once only.
 */
export async function finishFirstRun(db: Sql, w: string, principal: string, p: Record<string, unknown>) {
  const me = await authorize(db, w, principal, "workspace.manage");
  const row = (await db.query<{ first_run_done_at: string | null }>("SELECT first_run_done_at FROM workspace_onboarding WHERE workspace_id=$1 FOR UPDATE", [w])).rows[0];
  if (!row || row.first_run_done_at) throw new DomainError("FIRST_RUN_DONE", "This workspace is already set up. Change its name in Settings › General.", 409);
  const name = typeof p.name === "string" ? p.name.trim().replace(/\s+/g, " ") : "";
  if (!name || name.length > 80) throw new DomainError("INVALID_FIELD", "Give the workspace a name of up to 80 characters.", 400, { field: "name" });
  const website = typeof p.website === "string" && p.website.trim() ? websiteOrigin(p.website.trim().replace(/^(?!https?:\/\/)/i, "https://")) : null;
  await db.query("UPDATE workspace SET brand=$2 WHERE id=$1", [w, name]);
  await db.query("UPDATE brands SET name=$2 WHERE workspace_id=$1 AND id='default'", [w, name]);
  if (website)
    await db.query(
      `UPDATE brands SET settings=jsonb_set(settings,'{allowedOrigins}',
         (SELECT to_jsonb(ARRAY(SELECT DISTINCT o FROM unnest(ARRAY(SELECT jsonb_array_elements_text(COALESCE(settings->'allowedOrigins','[]'::jsonb))) || $2::text) o ORDER BY o))))
       WHERE workspace_id=$1 AND id='default'`,
      [w, website],
    );
  await db.query("UPDATE workspace_onboarding SET first_run_done_at=now(),first_run_by=$2 WHERE workspace_id=$1", [w, me.id]);
  await recordAudit(db, w, "onboarding.first_run", { type: "workspace", id: w, name }, { website });
  return readOnboarding(db, w, principal);
}

/** Hide the checklist's banner for this teammate, or show it again (the checklist page has both). */
export async function changeChecklist(db: Sql, w: string, principal: string, p: Record<string, unknown>) {
  const me = await authorize(db, w, principal, "conversations.read");
  if (p.dismissed === true) await db.query("INSERT INTO checklist_dismissals(workspace_id,teammate_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [w, me.id]);
  else if (p.dismissed === false) await db.query("DELETE FROM checklist_dismissals WHERE workspace_id=$1 AND teammate_id=$2", [w, me.id]);
  else throw new DomainError("INVALID_FIELD", "Say whether to hide the checklist.", 400, { field: "dismissed" });
  return readOnboarding(db, w, principal);
}

import { assert, type Sql } from "./db";
import { featureOn } from "./plans";
import { resolveContact } from "./people";
import { effectiveSubscriptions } from "./subscriptions";
import { admit, inAudience, prepare, outboundOn, versionOf, entryKey, type Live } from "./outbound";
import { withFamily } from "./outbound-news";
import { sendTimeMatches, type AnchorTarget, type PageContext } from "../lib/outbound";

/**
 * Outbound tooltips (phase 13, step O7a; docs/OUTBOUND_STEP11.md), behind `outbound_tooltip_v1`: a
 * hint on an element of the customer's own page, drawn by the loader.
 *
 * - **Who gets one** (`dueTooltips`): while it's live, everyone its audience matches and who is
 *   subscribed, on the pages its rules allow; asked again on every page, so opting out or leaving
 *   the audience takes it away. Always its live version, as news is: a corrected element reaches
 *   everyone.
 * - **The ledger:** the first time, `admit` writes the entry (and the control group's). People open a
 *   tooltip themselves, so it counts against no cap, and neither caps nor quiet hours hold it back.
 *   Someone not subscribed gets no entry: once they subscribe, it's theirs.
 * - **Opened, found, missing** (`tooltipAction`): the entry's `seen_at` is when it was first opened.
 *   The loader says whether the page had the element; "missing" is what tells a manager that a
 *   redesign broke it (`tooltipStats`).
 */
export const TOOLTIP_FLAG = "outbound_tooltip_v1";
/** Tooltips on one page, at most. */
export const TOOLTIPS_PER_PAGE = 20;
/** Found within this long, the element isn't reported on again. */
const RECHECK_MS = 24 * 3_600_000;
export async function tooltipsOn(db: Sql, w: string) {
  return (await outboundOn(db, w)) && (await featureOn(db, w, TOOLTIP_FLAG));
}

export type ShownTooltip = {
  entryId: string;
  version: number;
  title: string;
  text: string;
  action: { label: string; url: string } | null;
  targets: AnchorTarget[];
  show: "hover" | "marker";
  side: "auto" | "top" | "bottom" | "left" | "right";
  /** Whether to say if the page has its element (not when it was found in the last day). */
  check: boolean;
};
type Entry = { id: string; message_id: string; contact_id: string; status: string; anchor_version: number | null; anchor_found_at: Date | null };

/** The tooltips for this person on this page, oldest first (20 at most). */
export async function dueTooltips(db: Sql, w: string, session: { identityId: string }, ctx: Omit<PageContext, "openConversation">, now = new Date()): Promise<ShownTooltip[]> {
  if (!(await featureOn(db, w, TOOLTIP_FLAG))) return [];
  const p = await prepare(db, w, session.identityId, "tooltip", ctx, now);
  if (!p) return [];
  const here = p.live.filter((m) => sendTimeMatches(m.def.audience.sendTime, p.page));
  if (!here.length) return [];
  const { family } = await withFamily(db, w, p.contactId);
  const entries = (
    await db.query<Entry>(
      "SELECT id,message_id,contact_id,status,anchor_version,anchor_found_at FROM outbound_entries WHERE workspace_id=$1 AND contact_id=ANY($2::text[]) AND message_id=ANY($3::text[]) AND status IN ('sent','held_out') ORDER BY entered_at,id",
      [w, family, here.map((m) => m.id)],
    )
  ).rows;
  const subscribed = await effectiveSubscriptions(db, w, p.contactId, [...new Set(here.map((m) => m.def.subscriptionTypeId))]);
  const out: ShownTooltip[] = [];
  for (const m of here) {
    if (out.length === TOOLTIPS_PER_PAGE) break;
    // One person: what they entered as a visitor is theirs once they sign in (the control group too).
    let e: Entry | undefined = entries.find((x) => x.message_id === m.id);
    if (e?.status === "held_out" || subscribed[m.def.subscriptionTypeId] !== "opted_in" || !(await inAudience(db, w, m.def, p.contactId, now.getTime()))) continue;
    if (!e) {
      const r = await admit(db, w, m, m.def, m.version, p.contactId, entryKey(m.def, p.contactId, "", now.getTime()), async () => ({ channel: "in_app", conversationId: null, partId: null }), now);
      if (r.status !== "sent" && r.status !== "already") continue;
      // "Already": another tab got there first. Its entry says whether it's theirs to see.
      e = (await db.query<Entry>("SELECT id,message_id,contact_id,status,anchor_version,anchor_found_at FROM outbound_entries WHERE workspace_id=$1 AND id=$2 AND status='sent'", [w, r.entryId])).rows[0];
      if (!e) continue;
    }
    out.push(shown(e, m, now));
  }
  return out;
}
const shown = (e: Entry, m: Live, now: Date): ShownTooltip => ({
  entryId: e.id,
  version: m.version,
  title: m.def.content.title ?? "",
  text: m.def.content.text,
  action: m.def.content.action ?? null,
  targets: m.def.content.targets ?? [],
  show: m.def.content.show ?? "hover",
  side: m.def.content.side ?? "auto",
  check: e.anchor_version !== m.version || !e.anchor_found_at || now.getTime() - new Date(e.anchor_found_at).getTime() > RECHECK_MS,
});

export const TOOLTIP_ACTIONS = ["opened", "found", "missing"] as const;
/**
 * What the loader says about a tooltip: opened (kept once), or whether the page had its element,
 * for the version it was shown. A report about a version that's no longer live changes nothing.
 */
export async function tooltipAction(db: Sql, w: string, identityId: string, p: { entryId: string; action: string; version: unknown; page: string | null }, now = new Date()) {
  const mapping = (await db.query<{ contact_id: string }>("SELECT contact_id FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2", [w, identityId])).rows[0];
  const family = mapping ? (await withFamily(db, w, await resolveContact(db, w, mapping.contact_id))).family : [];
  const e = (
    await db.query<{ id: string; message_id: string }>(
      `SELECT e.id,e.message_id FROM outbound_entries e JOIN outbound_messages m ON m.workspace_id=e.workspace_id AND m.id=e.message_id AND m.type='tooltip'
       WHERE e.workspace_id=$1 AND e.id=$2 AND e.contact_id=ANY($3::text[]) AND e.status='sent'`,
      [w, p.entryId, family],
    )
  ).rows[0];
  assert(e, "OUTBOUND_NOT_FOUND", "That message isn't yours.", 404);
  if (p.action === "opened") {
    await db.query("UPDATE outbound_entries SET seen_at=COALESCE(seen_at,$3) WHERE workspace_id=$1 AND id=$2", [w, e.id, now.toISOString()]);
    return { ok: true };
  }
  assert(Number.isInteger(p.version) && (await versionOf(db, w, e.message_id, p.version as number)), "INVALID_OUTBOUND", "Say which version it was.", 400);
  const version = p.version as number;
  // A newer version starts afresh; an older one's report comes too late.
  if (p.action === "found")
    await db.query(
      `UPDATE outbound_entries SET anchor_missing_at=CASE WHEN anchor_version=$3 THEN anchor_missing_at END,anchor_missing_page=CASE WHEN anchor_version=$3 THEN anchor_missing_page END,
         anchor_version=$3,anchor_found_at=$4 WHERE workspace_id=$1 AND id=$2 AND COALESCE(anchor_version,0)<=$3`,
      [w, e.id, version, now.toISOString()],
    );
  else
    await db.query(
      `UPDATE outbound_entries SET anchor_found_at=CASE WHEN anchor_version=$3 THEN anchor_found_at END,
         anchor_version=$3,anchor_missing_at=$4,anchor_missing_page=$5 WHERE workspace_id=$1 AND id=$2 AND COALESCE(anchor_version,0)<=$3`,
      [w, e.id, version, now.toISOString(), p.page?.slice(0, 500) ?? null],
    );
  return { ok: true };
}

/** Whether a live tooltip's element is on people's pages, from what their browsers said about its live version. */
export type AnchorHealth = {
  /** `waiting`: nobody's page has said; `never`: no page has had it; `lost`: pages had it, and lately don't. */
  state: "waiting" | "ok" | "never" | "lost";
  found: number;
  /** People whose page didn't have it, since it was last found for anyone. */
  missing: number;
  lastFoundAt: string | null;
  missingPage: string | null;
};
/** Pages without it are normal (a menu that's closed), so it's lost only once it hasn't been found for two days and five people missed it since. */
const LOST_AFTER_MS = 2 * 86_400_000;
const LOST_PEOPLE = 5;
export const anchorState = (last: Date | null, missing: number, now: Date): AnchorHealth["state"] =>
  !last ? (missing ? "never" : "waiting") : now.getTime() - last.getTime() > LOST_AFTER_MS && missing >= LOST_PEOPLE ? "lost" : "ok";
export async function tooltipStats(db: Sql, w: string, messageId: string, now = new Date()): Promise<AnchorHealth> {
  const r = (
    await db.query<{ found: number; last_found: Date | null; missing: number; page: string | null }>(
      // The version in force now (a scheduled one isn't yet).
      `WITH e AS (SELECT o.* FROM outbound_entries o WHERE o.workspace_id=$1 AND o.message_id=$2
                  AND o.anchor_version=(SELECT max(version) FROM outbound_versions WHERE workspace_id=$1 AND message_id=$2 AND effective_at<=$3)),
            f AS (SELECT count(anchor_found_at)::int AS found,max(anchor_found_at) AS last_found FROM e),
            x AS (SELECT e.anchor_missing_at,e.anchor_missing_page FROM e,f WHERE e.anchor_missing_at>COALESCE(f.last_found,'-infinity'))
       SELECT f.found,f.last_found,(SELECT count(*)::int FROM x) AS missing,(SELECT anchor_missing_page FROM x ORDER BY anchor_missing_at DESC LIMIT 1) AS page FROM f`,
      [w, messageId, now.toISOString()],
    )
  ).rows[0];
  const last = r.last_found ? new Date(r.last_found) : null;
  return { state: anchorState(last, r.missing, now), found: r.found, missing: r.missing, lastFoundAt: last?.toISOString() ?? null, missingPage: r.page };
}

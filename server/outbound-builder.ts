import { assert, digest, DomainError, type Sql } from "./db";
import { isSupport } from "./policy";
import { featureOn } from "./plans";
import { managed, outboundOn } from "./outbound";
import { tooltipsOn } from "./outbound-tooltips";
import { tourProblemsHere, toursOn } from "./outbound-tours";
import { tooltipProblems, tourProblems, type OutboundContent, type OutboundDefinition } from "../lib/outbound";

/**
 * Building tours and tooltips on the customer's own site (phase 13, step O8b;
 * docs/OUTBOUND_STEP14.md), behind `outbound_builder_v1`: the teammate opens a page of an allowed
 * website with Relay's panel at its side, points at elements and writes there.
 *
 * - **The link** (`startBuilding`) is for one teammate, one message and one website, and ends after
 *   two hours. Its code is in the address's fragment, which no server sees, and works once.
 * - **The panel** is Relay's own frame (`messenger/builder-panel.tsx`), which gives the code for a
 *   token (`openBuilder`) that the site's page can't read. Only their hashes are kept here. Each call
 *   asks again whether the teammate may, and whether the website is still allowed.
 * - **It changes the draft's words, elements and steps, and nothing else** (`saveBuilder`): never its
 *   audience, and never what's live.
 * - **Nobody's change is lost:** a save names the `draft_revision` it's from, and is refused with who
 *   changed it when that has moved on.
 */
export const BUILDER_FLAG = "outbound_builder_v1";
export const BUILDER_MS = 2 * 60 * 60_000;
export async function builderOn(db: Sql, w: string) {
  return (await outboundOn(db, w)) && (await featureOn(db, w, BUILDER_FLAG));
}

const random = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};
const refuse = (message: string, status = 400): never => {
  throw new DomainError("INVALID_OUTBOUND", message, status);
};
/** The websites Relay may be on, over all the workspace's brands (the default brand's first). */
export async function builderSites(db: Sql, w: string): Promise<string[]> {
  const rows = (await db.query<{ origins: unknown }>("SELECT settings->'allowedOrigins' AS origins FROM brands WHERE workspace_id=$1 ORDER BY id='default' DESC,lower(name),id", [w])).rows;
  return [...new Set(rows.flatMap((r) => (Array.isArray(r.origins) ? r.origins : [])).filter((x): x is string => typeof x === "string" && /^https?:\/\//.test(x)))];
}
/** What the editor offers: the websites, or null while building isn't on. */
export const builderChoices = async (db: Sql, w: string) => ({ builder: (await builderOn(db, w)) ? { sites: await builderSites(db, w) } : null });

type Message = { id: string; title: string; type: string; state: string; draft: OutboundDefinition; draft_revision: number; draft_by: string | null };
const messageOf = async (db: Sql, w: string, id: string, lock = false) => {
  const m = (
    await db.query<Message>(`SELECT id,title,type,state,draft,draft_revision,draft_by FROM outbound_messages WHERE workspace_id=$1 AND id=$2 AND state<>'archived' AND series_id IS NULL AND workflow_id IS NULL${lock ? " FOR UPDATE" : ""}`, [w, id])
  ).rows[0];
  assert(m, "OUTBOUND_NOT_FOUND", "That message isn't available.", 404);
  const on = m.type === "tour" ? await toursOn(db, w) : m.type === "tooltip" ? await tooltipsOn(db, w) : false;
  assert(on, "OUTBOUND_NOT_FOUND", "Only tours and tooltips are built on your site.", 404);
  return m;
};

/** A link to a page of the site with the panel on it: `{ url }`, to open in a new tab. */
export async function startBuilding(db: Sql, w: string, principal: string, p: { id?: unknown; url?: unknown }, now = new Date()): Promise<{ url: string; expiresAt: string }> {
  const t = await managed(db, w, principal);
  // Their sign-in is a person's of Relay, and the panel outlives it.
  assert(!isSupport(principal), "FORBIDDEN", "Relay support can't build on your site.", 403);
  assert(await builderOn(db, w), "OUTBOUND_DISABLED", "Building on your site is not enabled for this workspace.", 404);
  const m = await messageOf(db, w, String(p.id ?? ""));
  let url: URL;
  try {
    url = new URL(String(p.url ?? ""));
  } catch {
    return refuse("Give the page's whole address, starting with https://.");
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.href.length > 2000) refuse("Give the page's whole address, starting with https://.");
  if (!(await builderSites(db, w)).includes(url.origin)) refuse(`${url.host} isn't one of your websites in Relay. Add it in Settings › Messenger first.`);
  // Theirs that have ended go.
  await db.query("DELETE FROM outbound_builder_sessions WHERE workspace_id=$1 AND teammate_id=$2 AND expires_at<$3", [w, t.id, now.toISOString()]);
  const code = random();
  const expiresAt = new Date(now.getTime() + BUILDER_MS).toISOString();
  await db.query("INSERT INTO outbound_builder_sessions(workspace_id,id,message_id,teammate_id,origin,code_hash,created_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)", [
    w,
    crypto.randomUUID(),
    m.id,
    t.id,
    url.origin,
    await digest(code),
    now.toISOString(),
    expiresAt,
  ]);
  // A site may keep its own place in the fragment ("#/settings"): the code goes after it.
  url.hash = (url.hash ? url.hash.slice(1) + "&" : "") + "relay-builder=" + code;
  return { url: url.href, expiresAt };
}

type Session = { id: string; message_id: string; teammate_id: string; origin: string; expires_at: Date };
const ENDED = "This has ended. Open it again from the message in Relay.";
/** The teammate behind a panel, if it's still theirs to use; their role is asked again each time. */
async function allowed(db: Sql, w: string, s: Session | undefined) {
  assert(s && (await builderOn(db, w)), "BUILDER_ENDED", ENDED, 401);
  const principal = (await db.query<{ principal_id: string }>("SELECT principal_id FROM teammates WHERE workspace_id=$1 AND id=$2", [w, s.teammate_id])).rows[0]?.principal_id;
  assert(principal && (await builderSites(db, w)).includes(s.origin), "BUILDER_ENDED", ENDED, 401);
  return managed(db, w, principal);
}
const sessionOf = async (db: Sql, w: string, token: string, now: Date) =>
  (
    await db.query<Session>("SELECT id,message_id,teammate_id,origin,expires_at FROM outbound_builder_sessions WHERE workspace_id=$1 AND token_hash=$2 AND expires_at>$3", [w, await digest(token), now.toISOString()])
  ).rows[0];

/** What the panel edits of a message: the rest of its draft stays as Relay's own editor left it. */
const EDITS: Record<string, readonly (keyof OutboundContent)[]> = { tour: ["steps"], tooltip: ["title", "text", "action", "targets", "show", "side"] };
const part = (type: string, content: OutboundContent) => Object.fromEntries((EDITS[type] ?? []).filter((k) => content?.[k] !== undefined).map((k) => [k, content[k]])) as Partial<OutboundContent>;

export type BuilderState = {
  expiresAt: string;
  message: { id: string; title: string; type: "tour" | "tooltip"; live: boolean };
  content: Partial<OutboundContent>;
  revision: number;
  /** What's still missing in it, in words (its audience and the rest are Relay's own editor's). */
  problems: string[];
  events: string[];
};
async function stateOf(db: Sql, w: string, s: Session, m: Message): Promise<BuilderState> {
  return {
    expiresAt: new Date(s.expires_at).toISOString(),
    message: { id: m.id, title: m.title, type: m.type as "tour" | "tooltip", live: m.state === "live" },
    content: part(m.type, m.draft.content),
    revision: m.draft_revision,
    problems: m.type === "tour" ? [...new Set([...tourProblems(m.draft), ...(await tourProblemsHere(db, w, m.draft))])] : tooltipProblems(m.draft),
    events: (await db.query<{ name: string }>("SELECT name FROM event_definitions WHERE workspace_id=$1 AND archived_at IS NULL ORDER BY lower(name)", [w])).rows.map((r) => r.name),
  };
}

/** The link's code, once, for the panel's token. `origin`: the site the panel is on. */
export async function openBuilder(db: Sql, w: string, p: { code: string; origin: string }, now = new Date()): Promise<BuilderState & { token: string }> {
  const token = random();
  const s = (
    await db.query<Session>(
      `UPDATE outbound_builder_sessions SET token_hash=$4,opened_at=$5 WHERE workspace_id=$1 AND code_hash=$2 AND origin=$3 AND token_hash IS NULL AND expires_at>$5
       RETURNING id,message_id,teammate_id,origin,expires_at`,
      [w, await digest(p.code), p.origin, await digest(token), now.toISOString()],
    )
  ).rows[0];
  assert(s, "BUILDER_ENDED", "This link has been used, or has ended. Open it again from the message in Relay.", 401);
  await allowed(db, w, s);
  return { token, ...(await stateOf(db, w, s, await messageOf(db, w, s.message_id))) };
}
export async function readBuilder(db: Sql, w: string, token: string, now = new Date()): Promise<BuilderState> {
  const s = await sessionOf(db, w, token, now);
  await allowed(db, w, s);
  return stateOf(db, w, s!, await messageOf(db, w, s!.message_id));
}
/** The panel's work, into the draft; refused when the draft has changed since `revision`. */
export async function saveBuilder(db: Sql, w: string, token: string, p: { content?: unknown; revision?: unknown }, now = new Date()): Promise<BuilderState> {
  const s = await sessionOf(db, w, token, now);
  const t = await allowed(db, w, s);
  const m = await messageOf(db, w, s!.message_id, true);
  if (!p.content || typeof p.content !== "object" || Array.isArray(p.content)) refuse("Say what it says.");
  const steps = (p.content as OutboundContent).steps;
  if (steps !== undefined && !(Array.isArray(steps) && steps.every((x) => x && typeof x === "object"))) refuse("Say what its steps are.");
  const draft: OutboundDefinition = { ...m.draft, content: { ...m.draft.content, ...part(m.type, p.content as OutboundContent) } };
  if (JSON.stringify(draft).length > 50_000) refuse("That message is too large.");
  await assertRevision(db, w, m, p.revision, t.id);
  return stateOf(db, w, s!, { ...m, draft, draft_revision: await saveDraft(db, w, m, draft, t.id) });
}
/** The panel closed for good: its token works no longer. */
export async function endBuilder(db: Sql, w: string, token: string) {
  await db.query("DELETE FROM outbound_builder_sessions WHERE workspace_id=$1 AND token_hash=$2", [w, await digest(token)]);
  return { ok: true as const };
}

/** Refused, with who changed it, when the draft isn't the one they were looking at. */
export async function assertRevision(db: Sql, w: string, m: { draft_revision: number; draft_by: string | null }, revision: unknown, me: string) {
  if (revision === m.draft_revision) return;
  if (m.draft_by === me) throw new DomainError("OUTBOUND_CHANGED", "You changed this draft somewhere else after you opened it here, so this isn't saved.", 409);
  const by = (await db.query<{ name: string }>("SELECT name FROM teammates WHERE workspace_id=$1 AND id=$2", [w, m.draft_by])).rows[0]?.name ?? "Someone";
  throw new DomainError("OUTBOUND_CHANGED", `${by} changed this draft after you opened it, so yours isn't saved.`, 409);
}
/** The draft, and a new revision if it's a different one. */
export async function saveDraft(db: Sql, w: string, m: { id: string }, draft: OutboundDefinition, by: string, title: string | null = null): Promise<number> {
  return (
    await db.query<{ draft_revision: number }>(
      `UPDATE outbound_messages SET draft_revision=draft_revision+CASE WHEN draft<>$3::jsonb OR title<>COALESCE($4,title) THEN 1 ELSE 0 END,
       draft_by=CASE WHEN draft<>$3::jsonb OR title<>COALESCE($4,title) THEN $5 ELSE draft_by END,draft=$3,title=COALESCE($4,title),updated_by=$5,updated_at=now() WHERE workspace_id=$1 AND id=$2 RETURNING draft_revision`,
      [w, m.id, JSON.stringify(draft), title, by],
    )
  ).rows[0].draft_revision;
}

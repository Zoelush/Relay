import { assert, type Sql } from "./db";
import { featureOn } from "./plans";
import { effectiveSubscriptions } from "./subscriptions";
import { admit, entryKey, inAudience, liveMessages, outboundOn, prepare, versionOf, type Live } from "./outbound";
import { personOf, withFamily, type Person } from "./outbound-news";
import { anchorState, type AnchorHealth } from "./outbound-tooltips";
import { sendTimeMatches, tourGoes, type AnchorTarget, type OutboundDefinition, type PageContext, type TourStep } from "../lib/outbound";

/**
 * Outbound product tours (phase 13, step O8a; docs/OUTBOUND_STEP13.md), behind `outbound_tour_v1`:
 * steps beside elements of the customer's own site, drawn by the loader.
 *
 * - **By itself, once a person.** `dueTours` offers a page its tours without sending any: the loader
 *   looks for the first step's element, and only then asks for it (`startTour`). That asks everything
 *   again and goes through `admit`, so a page without the element uses nobody's one time, or cap.
 * - **Asked for** (a button of the site, a checklist's task), as often as they like: `admit` with
 *   `asked`, which no limit holds and which counts against none. Someone in the control group, or
 *   opted out, gets it too: it's their doing, not ours. The control group's entry stays as it was.
 * - **Where they are** is on the entry (`tour_state`, `tour_step`, `tour_at`): the last run of it.
 *   Each step they met is in `outbound_tour_steps`, for the version they met it in.
 * - **One that's paused** ends on the next page: `resumeTour` gives the live version or nothing.
 */
export const TOUR_FLAG = "outbound_tour_v1";
/** Tours offered to a page at once: the first whose element is there starts. */
export const TOURS_OFFERED = 5;
/** Nothing for this long, and they've left it. */
export const TOUR_LEFT_MS = 30 * 60_000;
export async function toursOn(db: Sql, w: string) {
  return (await outboundOn(db, w)) && (await featureOn(db, w, TOUR_FLAG));
}

export type OfferedTour = { id: string; version: number; stepId: string; targets: AnchorTarget[]; page: string | null };
export type ShownTour = { entryId: string; version: number; steps: TourStep[]; /** One after another, with no choices: "2 of 5" means something. */ plain: boolean };
type Entry = { id: string; message_id: string; status: string; tour_state: string | null; tour_step: string | null; tour_at: Date | null };
const COLUMNS = "id,message_id,status,tour_state,tour_step,tour_at";
type Page = Omit<PageContext, "openConversation">;
const stepsOf = (def: OutboundDefinition | undefined) => def?.content.steps ?? [];
const entriesOf = async (db: Sql, w: string, person: Person, ids: string[]) =>
  (
    await db.query<Entry>(`SELECT ${COLUMNS} FROM outbound_entries WHERE workspace_id=$1 AND contact_id=ANY($2::text[]) AND message_id=ANY($3::text[]) ORDER BY entered_at,created_at,id`, [
      w,
      person.family,
      ids,
    ])
  ).rows;

type Offer = Live & { key: string };
/** The tours that would start by themselves for this person on this page, oldest first (5 at most). */
async function startable(db: Sql, w: string, identityId: string, ctx: Page, now: Date, id?: string) {
  const p = await prepare(db, w, identityId, "tour", ctx, now);
  const here = p?.live.filter((m) => m.def.delivery.mode !== "series" && m.def.content.autoStart && (!id || m.id === id) && stepsOf(m.def).length && sendTimeMatches(m.def.audience.sendTime, p.page)) ?? [];
  if (!p) return null;
  const person = await withFamily(db, w, p.contactId);
  const had = new Set((await entriesOf(db, w, person, here.map((m) => m.id))).map((e) => e.message_id));
  const subscribed = await effectiveSubscriptions(db, w, p.contactId, [...new Set(p.live.map((m) => m.def.subscriptionTypeId))]);
  const subscribedTo = (def: OutboundDefinition) => subscribed[def.subscriptionTypeId] === "opted_in";
  // O9a: a series' tour, for whoever its series has brought to it, in the version they started.
  const waiting = (
    await db.query<{ message_id: string; version: number; entry_key: string }>(
      "SELECT message_id,version,entry_key FROM outbound_entries WHERE workspace_id=$1 AND contact_id=$2 AND status='pending' AND due_at<=$3 AND series_member_id IS NOT NULL AND message_id=ANY($4::text[]) ORDER BY due_at,id",
      [w, p.contactId, now.toISOString(), p.live.map((m) => m.id)],
    )
  ).rows;
  const out: Offer[] = [];
  for (const e of waiting) {
    const m = p.live.find((x) => x.id === e.message_id)!;
    const def = e.version === m.version ? m.def : await versionOf(db, w, m.id, e.version);
    if ((!id || m.id === id) && out.length < TOURS_OFFERED && stepsOf(def).length && subscribedTo(def!) && sendTimeMatches(def!.audience.sendTime, p.page)) out.push({ ...m, def: def!, version: e.version, key: e.entry_key });
  }
  for (const m of here) {
    if (out.length === TOURS_OFFERED) break;
    if (!had.has(m.id) && subscribedTo(m.def) && (await inAudience(db, w, m.def, p.contactId, now.getTime()))) out.push({ ...m, key: entryKey(m.def, p.contactId, "", now.getTime()) });
  }
  return { person, tours: out };
}
export async function dueTours(db: Sql, w: string, session: { identityId: string }, ctx: Page, now = new Date()): Promise<OfferedTour[]> {
  if (!(await featureOn(db, w, TOUR_FLAG))) return [];
  return ((await startable(db, w, session.identityId, ctx, now))?.tours ?? []).map((m) => {
    const [first] = stepsOf(m.def);
    return { id: m.id, version: m.version, stepId: first.id, targets: first.targets, page: first.page };
  });
}

const shown = (entryId: string, m: Live): ShownTour => {
  const steps = stepsOf(m.def);
  return { entryId, version: m.version, steps, plain: steps.every((s, i) => (s.advance !== "button" || !s.buttons.length) && tourGoes(steps, i, s.then) === tourGoes(steps, i, "next")) };
};
const liveTour = async (db: Sql, w: string, id: string, now: Date) => (await liveMessages(db, w, now, id)).find((m) => m.def.type === "tour" && stepsOf(m.def).length);

/** A tour started: by itself (null when it no longer may), or because they asked for it. */
export async function startTour(db: Sql, w: string, session: { identityId: string }, p: { id: string; asked: boolean }, ctx: Page, now = new Date()): Promise<ShownTour | null> {
  const deliver = async () => ({ channel: "in_app", conversationId: null, partId: null });
  let m: Live | undefined, entryId: string | undefined;
  if (p.asked) {
    const person = (await toursOn(db, w)) ? await personOf(db, w, session.identityId) : null;
    m = person ? await liveTour(db, w, p.id, now) : undefined;
    // O9a: a series' tour is only for those it brings to it.
    if (m?.def.delivery.mode === "series") m = undefined;
    assert(person && m, "OUTBOUND_NOT_FOUND", "That tour isn't available.", 404);
    // Theirs already, as a visitor or before: it's shown again, and what they've done of it stays.
    const theirs = await entriesOf(db, w, person, [m.id]);
    entryId = (theirs.find((e) => e.status === "sent") ?? theirs.find((e) => e.status === "held_out"))?.id;
    if (!entryId) entryId = (await admit(db, w, m, m.def, m.version, person.contactId, entryKey(m.def, person.contactId, "", now.getTime()), deliver, now, "", true)).entryId;
  } else {
    if (!(await featureOn(db, w, TOUR_FLAG))) return null;
    const r = await startable(db, w, session.identityId, ctx, now, p.id);
    const offer = r?.tours[0];
    if (!r || !offer) return null;
    m = offer;
    const sent = await admit(db, w, m, m.def, m.version, r.person.contactId, offer.key, deliver, now);
    // "Already": another tab got there first, and shows it.
    if (sent.status !== "sent") return null;
    entryId = sent.entryId;
  }
  if (!entryId) return null;
  await db.query("UPDATE outbound_entries SET tour_state='running',tour_step=$3,tour_at=$4 WHERE workspace_id=$1 AND id=$2", [w, entryId, stepsOf(m.def)[0].id, now.toISOString()]);
  return shown(entryId, m);
}

/** Their entry of a tour, if it's still theirs to be in. */
async function running(db: Sql, w: string, identityId: string, entryId: string, now: Date) {
  const person = (await toursOn(db, w)) ? await personOf(db, w, identityId) : null;
  const e = person
    ? (await db.query<Entry>(`SELECT ${COLUMNS} FROM outbound_entries WHERE workspace_id=$1 AND id=$2 AND contact_id=ANY($3::text[]) AND tour_state IS NOT NULL`, [w, entryId, person.family])).rows[0]
    : undefined;
  const m = e ? await liveTour(db, w, e.message_id, now) : undefined;
  return person && e && m ? { person, e, m } : null;
}
/** The tour they're in, on their next page: its live version, or null when it has ended or been taken down. */
export async function resumeTour(db: Sql, w: string, session: { identityId: string }, entryId: string, now = new Date()): Promise<ShownTour | null> {
  const r = await running(db, w, session.identityId, entryId, now);
  return r && r.e.tour_state === "running" ? shown(r.e.id, r.m) : null;
}

const upsertStep = (db: Sql, w: string, messageId: string, contactId: string, stepId: string, version: number, set: { shownAt?: string; missingAt?: string; page?: string | null; choice?: number }) =>
  // A newer version starts afresh; what's said of an older one comes too late.
  db.query(
    `INSERT INTO outbound_tour_steps AS x(workspace_id,message_id,contact_id,step_id,version,shown_at,missing_at,missing_page,choice) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT(workspace_id,message_id,contact_id,step_id) DO UPDATE SET version=EXCLUDED.version,
       shown_at=COALESCE(EXCLUDED.shown_at,CASE WHEN x.version=EXCLUDED.version THEN x.shown_at END),
       missing_at=COALESCE(EXCLUDED.missing_at,CASE WHEN x.version=EXCLUDED.version THEN x.missing_at END),
       missing_page=COALESCE(EXCLUDED.missing_page,CASE WHEN x.version=EXCLUDED.version THEN x.missing_page END),
       choice=COALESCE(EXCLUDED.choice,CASE WHEN x.version=EXCLUDED.version THEN x.choice END)
     WHERE x.version<=EXCLUDED.version`,
    [w, messageId, contactId, stepId, version, set.shownAt ?? null, set.missingAt ?? null, set.page?.slice(0, 500) ?? null, set.choice ?? null],
  );

export const TOUR_ACTIONS = ["step", "chose", "finished", "closed", "missing", "happened"] as const;
/**
 * What the loader says of a tour they're in: a step shown, a button pressed (its place on the step),
 * finished, closed, or a step's element not there (which ends it). "happened" asks whether the event
 * a step waits for has happened since the step was shown.
 */
export async function tourAction(
  db: Sql,
  w: string,
  session: { identityId: string },
  p: { entryId: string; action: string; stepId: string; version: unknown; choice: unknown; page: string | null },
  now = new Date(),
): Promise<{ ok: true; happened?: boolean }> {
  assert((TOUR_ACTIONS as readonly string[]).includes(p.action), "INVALID_OUTBOUND", "Say step, chose, finished, closed, missing or happened.", 400);
  const r = await running(db, w, session.identityId, p.entryId, now);
  assert(r, "OUTBOUND_NOT_FOUND", "That tour isn't available any more.", 404);
  const { e, m, person } = r;
  const def = p.version === m.version ? m.def : Number.isInteger(p.version) ? await versionOf(db, w, m.id, p.version as number) : undefined;
  const step = stepsOf(def ?? undefined).find((s) => s.id === p.stepId);
  assert(step, "INVALID_OUTBOUND", "Say which step of which version it was.", 400);
  const version = p.version as number,
    at = now.toISOString();
  const ended = (state: string, more = "") => db.query(`UPDATE outbound_entries SET tour_state=$3,tour_step=$4,tour_at=$5${more} WHERE workspace_id=$1 AND id=$2`, [w, e.id, state, step.id, at]);
  if (p.action === "step") {
    await upsertStep(db, w, m.id, person.contactId, step.id, version, { shownAt: at });
    await ended("running", ",seen_at=COALESCE(seen_at,$5::timestamptz)");
  } else if (p.action === "chose") {
    assert(Number.isInteger(p.choice) && step.buttons[p.choice as number], "INVALID_OUTBOUND", "Say which button it was.", 400);
    await upsertStep(db, w, m.id, person.contactId, step.id, version, { choice: p.choice as number });
  } else if (p.action === "finished") await ended("finished", ",finished_at=COALESCE(finished_at,$5::timestamptz)");
  else if (p.action === "closed") await ended("closed", ",dismissed_at=COALESCE(dismissed_at,$5::timestamptz)");
  else if (p.action === "missing") {
    await upsertStep(db, w, m.id, person.contactId, step.id, version, { missingAt: at, page: p.page });
    await ended("missing");
  } else
    return {
      ok: true,
      happened:
        step.advance === "event" &&
        e.tour_step === step.id &&
        !!e.tour_at &&
        (await db.query("SELECT 1 FROM contact_events WHERE workspace_id=$1 AND contact_id=ANY($2::text[]) AND name=$3 AND occurred_at>=$4 LIMIT 1", [w, person.family, step.event, new Date(e.tour_at).toISOString()])).rows.length > 0,
    };
  return { ok: true };
}
/** A page that should have started a tour, without its first step's element. */
export async function tourAbsent(db: Sql, w: string, session: { identityId: string }, p: { id: string; version: unknown }, ctx: Page, page: string | null, now = new Date()) {
  const r = (await featureOn(db, w, TOUR_FLAG)) ? await startable(db, w, session.identityId, ctx, now, p.id) : null;
  const m = r?.tours[0];
  if (r && m && m.version === p.version) await upsertStep(db, w, m.id, r.person.contactId, stepsOf(m.def)[0].id, m.version, { missingAt: now.toISOString(), page });
  return { ok: true };
}

/* ------------------------------------------------------------------------------------------ */
/* For the editor                                                                               */

/** Live tours: what a checklist's task can start. */
export async function tourChoices(db: Sql, w: string) {
  const tours = await toursOn(db, w);
  return {
    tours,
    liveTours: tours
      ? (await db.query<{ id: string; title: string }>("SELECT id,title FROM outbound_messages WHERE workspace_id=$1 AND type='tour' AND state='live' AND series_id IS NULL ORDER BY lower(title),id LIMIT 500", [w])).rows
      : [],
  };
}
export async function liveTourIds(db: Sql, w: string, ids: string[]) {
  return new Set(
    ids.length && (await toursOn(db, w))
      ? (await db.query<{ id: string }>("SELECT id FROM outbound_messages WHERE workspace_id=$1 AND type='tour' AND state='live' AND series_id IS NULL AND id=ANY($2::text[])", [w, ids])).rows.map((r) => r.id)
      : [],
  );
}
export async function tourProblemsHere(db: Sql, w: string, def: OutboundDefinition) {
  const out: string[] = [];
  if (!(await toursOn(db, w))) out.push("Product tours are not enabled for this workspace.");
  const waits = stepsOf(def).map((s) => (s.advance === "event" ? s.event : null));
  const tracked = new Set(
    (await db.query<{ name: string }>("SELECT name FROM event_definitions WHERE workspace_id=$1 AND name=ANY($2::text[]) AND archived_at IS NULL", [w, waits.filter(Boolean)])).rows.map((r) => r.name),
  );
  waits.forEach((name, i) => name && !tracked.has(name) && out.push(`Step ${i + 1}: the event “${name}” isn't tracked, so it would never go on.`));
  return out;
}

export type TourStats = {
  people: number;
  /** Of them, those who started it themselves. */
  asked: number;
  finished: number;
  /** How the others' last run stands: closed, left (nothing for half an hour), a step missing, or still in it. */
  closed: number;
  left: number;
  missing: number;
  now: number;
  /** Of the version in force. `stopped`: people who haven't finished, and got no further than this step. */
  steps: { id: string; title: string; shown: number; stopped: number; buttons: { label: string; people: number }[]; anchor: AnchorHealth | null }[];
};
const PERSON = "COALESCE(c.merged_into_contact_id,c.id)";
export async function tourStats(db: Sql, w: string, messageId: string, now = new Date()): Promise<TourStats> {
  const v = (await db.query<{ version: number }>("SELECT version FROM outbound_versions WHERE workspace_id=$1 AND message_id=$2 AND effective_at<=$3 ORDER BY version DESC LIMIT 1", [w, messageId, now.toISOString()])).rows[0];
  const steps = v ? stepsOf((await versionOf(db, w, messageId, v.version)) ?? undefined) : [];
  const people = (
    await db.query<{ asked: boolean; state: string; step: string | null; n: number }>(
      // One person: finished if they ever have, else as their latest run stands.
      `WITH e AS (SELECT ${PERSON} AS person,bool_or(o.finished_at IS NOT NULL) AS finished,bool_and(o.asked) AS asked,
                    (array_agg(o.tour_state ORDER BY o.tour_at DESC NULLS LAST))[1] AS state,(array_agg(o.tour_step ORDER BY o.tour_at DESC NULLS LAST))[1] AS step,max(o.tour_at) AS at
                  FROM outbound_entries o JOIN contacts c ON c.workspace_id=o.workspace_id AND c.id=o.contact_id WHERE o.workspace_id=$1 AND o.message_id=$2 AND o.status='sent' GROUP BY 1)
       SELECT asked,CASE WHEN finished THEN 'finished' WHEN state='running' AND at<$3 THEN 'left' WHEN state='running' THEN 'now' ELSE COALESCE(state,'left') END AS state,step,count(*)::int AS n FROM e GROUP BY 1,2,3`,
      [w, messageId, new Date(now.getTime() - TOUR_LEFT_MS).toISOString()],
    )
  ).rows;
  const sum = (test: (r: (typeof people)[number]) => boolean) => people.filter(test).reduce((n, r) => n + r.n, 0);
  const rows = v
    ? (
        await db.query<{ step_id: string; shown: number; last_shown: Date | null; missing: number; page: string | null; choices: Record<string, number> | null }>(
          `WITH x AS (SELECT t.*,${PERSON} AS person FROM outbound_tour_steps t JOIN contacts c ON c.workspace_id=t.workspace_id AND c.id=t.contact_id WHERE t.workspace_id=$1 AND t.message_id=$2 AND t.version=$3),
                f AS (SELECT step_id,count(DISTINCT person) FILTER (WHERE shown_at IS NOT NULL)::int AS shown,max(shown_at) AS last_shown FROM x GROUP BY 1),
                g AS (SELECT step_id,choice,count(DISTINCT person)::int AS n FROM x WHERE choice IS NOT NULL GROUP BY 1,2)
           SELECT f.step_id,f.shown,f.last_shown,
             (SELECT count(DISTINCT x.person)::int FROM x WHERE x.step_id=f.step_id AND x.missing_at>COALESCE(f.last_shown,'-infinity')) AS missing,
             (SELECT x.missing_page FROM x WHERE x.step_id=f.step_id AND x.missing_at>COALESCE(f.last_shown,'-infinity') ORDER BY x.missing_at DESC LIMIT 1) AS page,
             (SELECT jsonb_object_agg(g.choice::text,g.n) FROM g WHERE g.step_id=f.step_id) AS choices FROM f`,
          [w, messageId, v.version],
        )
      ).rows
    : [];
  return {
    people: sum(() => true),
    asked: sum((r) => r.asked),
    finished: sum((r) => r.state === "finished"),
    closed: sum((r) => r.state === "closed"),
    left: sum((r) => r.state === "left"),
    missing: sum((r) => r.state === "missing"),
    now: sum((r) => r.state === "now"),
    steps: steps.map((s) => {
      const r = rows.find((x) => x.step_id === s.id);
      const last = r?.last_shown ? new Date(r.last_shown) : null;
      return {
        id: s.id,
        title: s.title || s.text,
        shown: r?.shown ?? 0,
        stopped: sum((x) => x.step === s.id && x.state !== "finished" && x.state !== "now"),
        buttons: s.advance === "button" ? s.buttons.map((b, i) => ({ label: b.label, people: r?.choices?.[i] ?? 0 })) : [],
        anchor: s.targets.length ? { state: anchorState(last, r?.missing ?? 0, now), found: r?.shown ?? 0, missing: r?.missing ?? 0, lastFoundAt: last?.toISOString() ?? null, missingPage: r?.page ?? null } : null,
      };
    }),
  };
}

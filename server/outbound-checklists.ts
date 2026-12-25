import { assert, type Sql } from "./db";
import { featureOn } from "./plans";
import { effectiveSubscriptions } from "./subscriptions";
import { admit, entryKey, inAudience, liveMessages, outboundOn, prepare, versionOf, type Live } from "./outbound";
import { personOf, withFamily, type Person } from "./outbound-news";
import { enabled as helpEnabled } from "./help-content";
import { readableArticles, type MessengerScope } from "./help-messenger";
import { liveTourIds } from "./outbound-tours";
import type { ChecklistTask, OutboundDefinition } from "../lib/outbound";

/**
 * Outbound checklists (phase 13, step O7b; docs/OUTBOUND_STEP12.md), behind `outbound_checklist_v1`:
 * tasks in order, on the messenger's Home.
 *
 * - **Who gets one** (`checklistsFor`): asked as the messenger opens. While it's live, whoever its
 *   audience matches and who is subscribed; `admit` writes the entry (and the control group's), as for
 *   a tooltip: no cap, no quiet hours. Once someone has it they keep it, even out of its audience,
 *   until they hide it, or a week after they finish. Always its live version.
 * - **A task is done** (`outbound_checklist_tasks`, one row per person and task) by its event, now
 *   (`checklistEvent`) or before they had the checklist, or marked by them if it has none. It's never
 *   taken back. With every task of the live version done, the entry is `finished_at`, and stays so.
 * - **One person:** what a visitor did is theirs once they sign in (`withFamily`).
 */
export const CHECKLIST_FLAG = "outbound_checklist_v1";
/** Checklists on Home at once: the ones they have come first, and another takes the place of one that's gone. */
export const CHECKLISTS_ON_HOME = 3;
/** A finished one stays on Home this long, unless they hide it. */
const FINISHED_FOR_MS = 7 * 86_400_000;
export async function checklistsOn(db: Sql, w: string) {
  return (await outboundOn(db, w)) && (await featureOn(db, w, CHECKLIST_FLAG));
}

export type ShownTask = { id: string; title: string; text: string; done: boolean; /** Ticked off by an event, not by them. */ byEvent: boolean; action: ChecklistTask["action"] };
export type ShownChecklist = { entryId: string; title: string; text: string; thanks: string; tasks: ShownTask[]; done: number; finished: boolean; canHide: boolean };
type Entry = { id: string; message_id: string; status: string; seen_at: Date | null; dismissed_at: Date | null; finished_at: Date | null };
const COLUMNS = "id,message_id,status,seen_at,dismissed_at,finished_at";
const tasksOf = (def: OutboundDefinition | undefined) => def?.content.tasks ?? [];

/** The tasks they've done of this version; any whose event has happened since is recorded first. */
async function doneTasks(db: Sql, w: string, m: Live, person: Person, now: Date) {
  const tasks = tasksOf(m.def);
  const done = new Set(
    (await db.query<{ task_id: string }>("SELECT task_id FROM outbound_checklist_tasks WHERE workspace_id=$1 AND message_id=$2 AND contact_id=ANY($3::text[])", [w, m.id, person.family])).rows.map((r) => r.task_id),
  );
  const waiting = tasks.filter((t) => t.event && !done.has(t.id));
  if (waiting.length) {
    const happened = new Map(
      (
        await db.query<{ name: string; at: Date }>("SELECT name,min(occurred_at) AS at FROM contact_events WHERE workspace_id=$1 AND contact_id=ANY($2::text[]) AND name=ANY($3::text[]) GROUP BY name", [
          w,
          person.family,
          [...new Set(waiting.map((t) => t.event))],
        ])
      ).rows.map((r) => [r.name, r.at]),
    );
    for (const t of waiting) {
      const at = happened.get(t.event!);
      if (!at) continue;
      await complete(db, w, m.id, person.contactId, t.id, "event", new Date(at));
      done.add(t.id);
    }
  }
  if (tasks.every((t) => done.has(t.id)))
    await db.query("UPDATE outbound_entries SET finished_at=$4 WHERE workspace_id=$1 AND message_id=$2 AND contact_id=ANY($3::text[]) AND status='sent' AND finished_at IS NULL", [w, m.id, person.family, now.toISOString()]);
  return done;
}
const complete = (db: Sql, w: string, messageId: string, contactId: string, taskId: string, how: "event" | "marked", at: Date) =>
  db.query("INSERT INTO outbound_checklist_tasks(workspace_id,message_id,contact_id,task_id,how,done_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING", [w, messageId, contactId, taskId, how, at.toISOString()]);

/** The checklists on this person's Home, unfinished ones first (3 at most). */
export async function checklistsFor(db: Sql, s: MessengerScope, now = new Date()): Promise<ShownChecklist[]> {
  const w = s.workspace;
  if (!(await featureOn(db, w, CHECKLIST_FLAG))) return [];
  const p = await prepare(db, w, s.identity, "checklist", { pageUrl: "", device: "desktop", locale: "" }, now);
  if (!p) return [];
  const person = await withFamily(db, w, p.contactId);
  const entries = (
    await db.query<Entry>(`SELECT ${COLUMNS} FROM outbound_entries WHERE workspace_id=$1 AND contact_id=ANY($2::text[]) AND message_id=ANY($3::text[]) AND status IN ('sent','held_out') ORDER BY entered_at,id`, [
      w,
      person.family,
      p.live.map((m) => m.id),
    ])
  ).rows;
  const subscribed = await effectiveSubscriptions(db, w, p.contactId, [...new Set(p.live.map((m) => m.def.subscriptionTypeId))]);
  const found: { m: Live; e: Entry; done: Set<string>; finished: boolean }[] = [];
  const add = async (m: Live, e: Entry) => {
    const done = await doneTasks(db, w, m, person, now);
    found.push({ m, e, done, finished: !!e.finished_at || tasksOf(m.def).every((t) => done.has(t.id)) });
  };
  const fresh: Live[] = [];
  for (const m of p.live) {
    if (subscribed[m.def.subscriptionTypeId] !== "opted_in") continue;
    // One person: what they had as a visitor counts (its first entry says whether they're in the control group).
    const theirs = entries.filter((e) => e.message_id === m.id);
    if (!theirs.length) fresh.push(m);
    else if (theirs[0].status === "sent" && !theirs.some((e) => e.dismissed_at)) {
      const finished = theirs.find((e) => e.finished_at)?.finished_at;
      if (!finished || now.getTime() - new Date(finished).getTime() < FINISHED_FOR_MS) await add(m, { ...theirs[0], finished_at: finished ?? null });
    }
  }
  for (const m of fresh) {
    if (found.filter((x) => !x.finished).length >= CHECKLISTS_ON_HOME) break;
    if (!(await inAudience(db, w, m.def, p.contactId, now.getTime()))) continue;
    const r = await admit(db, w, m, m.def, m.version, p.contactId, entryKey(m.def, p.contactId, "", now.getTime()), async () => ({ channel: "in_app", conversationId: null, partId: null }), now);
    if (r.status !== "sent" && r.status !== "already") continue;
    // "Already": another tab got there first. Its entry says whether it's theirs to see.
    const e = (await db.query<Entry>(`SELECT ${COLUMNS} FROM outbound_entries WHERE workspace_id=$1 AND id=$2 AND status='sent' AND dismissed_at IS NULL`, [w, r.entryId])).rows[0];
    if (e) await add(m, e);
  }
  const shown = found.sort((a, b) => Number(a.finished) - Number(b.finished)).slice(0, CHECKLISTS_ON_HOME);
  // An article they can't read (unpublished since, or for signed-in customers) has no button.
  const articles = await readableArticles(db, s, [...new Set(shown.flatMap((x) => tasksOf(x.m.def).flatMap((t) => (t.action?.kind === "article" ? [t.action.articleId] : []))))]);
  // O8a: nor has a tour that isn't live.
  const tours = await liveTourIds(db, w, [...new Set(shown.flatMap((x) => tasksOf(x.m.def).flatMap((t) => (t.action?.kind === "tour" ? [t.action.tourId] : []))))]);
  return shown.map(({ m, e, done, finished }) => {
    const c = m.def.content;
    const tasks = tasksOf(m.def).map((t) => ({
      id: t.id,
      title: t.title,
      text: t.text,
      done: done.has(t.id),
      byEvent: !!t.event,
      action: (t.action?.kind === "article" && !articles.has(t.action.articleId)) || (t.action?.kind === "tour" && !tours.has(t.action.tourId)) ? null : t.action,
    }));
    return { entryId: e.id, title: c.title ?? "", text: c.text, thanks: c.thanks ?? "", tasks, done: tasks.filter((t) => t.done).length, finished, canHide: finished || c.dismissible !== false };
  });
}

/** What the person did with a checklist of theirs: opened it, marked a task that has no event, or hid it. */
export async function checklistAction(db: Sql, w: string, identityId: string, p: { entryId: string; action: string; taskId: string }, now = new Date()) {
  assert(p.action === "opened" || p.action === "done" || p.action === "hide", "INVALID_OUTBOUND", "Say opened, done or hide.", 400);
  const person = (await checklistsOn(db, w)) ? await personOf(db, w, identityId) : null;
  const e = person
    ? (await db.query<Entry>(`SELECT ${COLUMNS} FROM outbound_entries WHERE workspace_id=$1 AND id=$2 AND contact_id=ANY($3::text[]) AND status='sent'`, [w, p.entryId, person.family])).rows[0]
    : undefined;
  const m = e ? (await liveMessages(db, w, now, e.message_id)).find((x) => x.def.type === "checklist") : undefined;
  assert(person && e && m, "OUTBOUND_NOT_FOUND", "That checklist isn't available any more.", 404);
  if (p.action === "opened") await db.query("UPDATE outbound_entries SET seen_at=COALESCE(seen_at,$3) WHERE workspace_id=$1 AND id=$2", [w, e.id, now.toISOString()]);
  else if (p.action === "done") {
    const task = tasksOf(m.def).find((t) => t.id === p.taskId);
    assert(task, "OUTBOUND_NOT_FOUND", "That task isn't on the checklist any more.", 404);
    assert(!task.event, "OUTBOUND_TASK_BY_EVENT", "That task is ticked off once you've done it.", 409);
    const already = (await db.query("SELECT 1 FROM outbound_checklist_tasks WHERE workspace_id=$1 AND message_id=$2 AND contact_id=ANY($3::text[]) AND task_id=$4", [w, m.id, person.family, task.id])).rows.length;
    if (!already) await complete(db, w, m.id, person.contactId, task.id, "marked", now);
    await doneTasks(db, w, m, person, now);
  } else {
    assert(m.def.content.dismissible !== false || e.finished_at, "OUTBOUND_NOT_DISMISSIBLE", "That checklist can't be hidden until it's done.", 409);
    await db.query("UPDATE outbound_entries SET dismissed_at=COALESCE(dismissed_at,$3) WHERE workspace_id=$1 AND id=$2", [w, e.id, now.toISOString()]);
  }
}

/** An event of someone's: the tasks it completes, if they have this checklist (hidden or not). */
export async function checklistEvent(db: Sql, w: string, m: Live, contactId: string, now: Date) {
  if (!(await featureOn(db, w, CHECKLIST_FLAG))) return;
  const person = await withFamily(db, w, contactId);
  if ((await db.query("SELECT 1 FROM outbound_entries WHERE workspace_id=$1 AND message_id=$2 AND contact_id=ANY($3::text[]) AND status='sent' LIMIT 1", [w, m.id, person.family])).rows.length)
    await doneTasks(db, w, m, person, now);
}

/* ------------------------------------------------------------------------------------------ */
/* For the editor                                                                               */

/** Help articles a task can open: published, for customers, and placed in a help center. */
const ARTICLES = `FROM knowledge_records r JOIN knowledge_locales l ON l.workspace_id=r.workspace_id AND l.record_id=r.id
  WHERE r.workspace_id=$1 AND r.source='article' AND r.for_help_center AND r.audience IN ('public','signed_in') AND l.status='published' AND l.slug IS NOT NULL
  AND EXISTS (SELECT 1 FROM help_placements p WHERE p.workspace_id=r.workspace_id AND p.record_id=r.id)`;
export async function checklistChoices(db: Sql, w: string) {
  const checklists = await checklistsOn(db, w);
  const articles =
    checklists && (await helpEnabled(db, w))
      ? (await db.query<{ id: string; title: string }>(`SELECT id,title FROM (SELECT DISTINCT ON (r.id) r.id,l.published_title AS title ${ARTICLES} ORDER BY r.id,l.published_at) x ORDER BY lower(title),id LIMIT 1000`, [w])).rows
      : [];
  return { checklists, articles };
}
export async function checklistProblemsHere(db: Sql, w: string, def: OutboundDefinition) {
  const out: string[] = [];
  if (!(await checklistsOn(db, w))) out.push("Checklists are not enabled for this workspace.");
  const tasks = tasksOf(def);
  const events = tasks.flatMap((t) => (t.event ? [t.event] : []));
  const tracked = new Set((await db.query<{ name: string }>("SELECT name FROM event_definitions WHERE workspace_id=$1 AND name=ANY($2::text[]) AND archived_at IS NULL", [w, events])).rows.map((r) => r.name));
  const ids = tasks.flatMap((t) => (t.action?.kind === "article" ? [t.action.articleId] : []));
  const readable = new Set(ids.length && (await helpEnabled(db, w)) ? (await db.query<{ id: string }>(`SELECT DISTINCT r.id ${ARTICLES} AND r.id=ANY($2::text[])`, [w, ids])).rows.map((r) => r.id) : []);
  const tours = await liveTourIds(db, w, tasks.flatMap((t) => (t.action?.kind === "tour" ? [t.action.tourId] : [])));
  tasks.forEach((t, i) => {
    if (t.action?.kind === "tour" && !tours.has(t.action.tourId)) out.push(`Task ${i + 1}: its tour isn't live.`);
    if (t.event && !tracked.has(t.event)) out.push(`Task ${i + 1}: the event “${t.event}” isn't tracked, so it would never be done.`);
    if (t.action?.kind === "article" && !readable.has(t.action.articleId)) out.push(`Task ${i + 1}: its article isn't published in a help center.`);
  });
  return out;
}

/** The version in force, whose tasks the numbers are about. */
async function currentTasks(db: Sql, w: string, messageId: string) {
  const v = (await db.query<{ version: number }>("SELECT version FROM outbound_versions WHERE workspace_id=$1 AND message_id=$2 AND effective_at<=now() ORDER BY version DESC LIMIT 1", [w, messageId])).rows[0];
  return v ? tasksOf(await versionOf(db, w, messageId, v.version)) : [];
}
/** Whoever a contact was merged into, so nobody counts twice. */
const person = (alias: string) => `COALESCE(${alias}.merged_into_contact_id,${alias}.id)`;
const PEOPLE = `e AS (SELECT ${person("c")} AS person,bool_or(o.seen_at IS NOT NULL) AS opened,bool_or(o.finished_at IS NOT NULL) AS finished,bool_or(o.dismissed_at IS NOT NULL) AS hidden
    FROM outbound_entries o JOIN contacts c ON c.workspace_id=o.workspace_id AND c.id=o.contact_id WHERE o.workspace_id=$1 AND o.message_id=$2 AND o.status='sent' GROUP BY 1),
  t AS (SELECT DISTINCT ${person("c")} AS person,x.task_id FROM outbound_checklist_tasks x JOIN contacts c ON c.workspace_id=x.workspace_id AND c.id=x.contact_id
    WHERE x.workspace_id=$1 AND x.message_id=$2 AND x.task_id=ANY($3::text[]))`;
export type ChecklistStats = {
  people: number;
  opened: number;
  /** Did a task or more. */
  started: number;
  finished: number;
  /** Hid it without finishing. */
  hidden: number;
  /** `stopped`: of the people who haven't finished, those whose first task to do is this one. */
  tasks: { id: string; title: string; done: number; stopped: number }[];
};
export async function checklistStats(db: Sql, w: string, messageId: string): Promise<ChecklistStats> {
  const tasks = await currentTasks(db, w, messageId);
  const params = [w, messageId, tasks.map((t) => t.id)];
  const all = (
    await db.query<Omit<ChecklistStats, "tasks">>(
      `WITH ${PEOPLE} SELECT count(*)::int AS people,count(*) FILTER (WHERE opened)::int AS opened,count(*) FILTER (WHERE EXISTS (SELECT 1 FROM t WHERE t.person=e.person))::int AS started,
         count(*) FILTER (WHERE finished)::int AS finished,count(*) FILTER (WHERE hidden AND NOT finished)::int AS hidden FROM e`,
      params,
    )
  ).rows[0];
  const each = new Map(
    (
      await db.query<{ id: string; done: number; stopped: number }>(
        `WITH ${PEOPLE},k AS (SELECT id,n FROM unnest($3::text[]) WITH ORDINALITY AS u(id,n)),
           d AS (SELECT e.person,e.finished,k.id,k.n,EXISTS (SELECT 1 FROM t WHERE t.person=e.person AND t.task_id=k.id) AS done FROM e CROSS JOIN k),
           s AS (SELECT DISTINCT ON (person) person,id FROM d WHERE NOT done AND NOT finished ORDER BY person,n)
         SELECT k.id,(SELECT count(*)::int FROM d WHERE d.id=k.id AND d.done) AS done,(SELECT count(*)::int FROM s WHERE s.id=k.id) AS stopped FROM k`,
        params,
      )
    ).rows.map((r) => [r.id, r]),
  );
  return { ...all, tasks: tasks.map((t) => ({ id: t.id, title: t.title, done: each.get(t.id)?.done ?? 0, stopped: each.get(t.id)?.stopped ?? 0 })) };
}
/** Each entry's tasks done, of the version in force. */
export async function checklistProgress(db: Sql, w: string, messageId: string) {
  const ids = (await currentTasks(db, w, messageId)).map((t) => t.id);
  return new Map(
    (
      await db.query<{ id: string; n: number }>(
        `SELECT o.id,count(DISTINCT x.task_id)::int AS n FROM (SELECT * FROM outbound_entries WHERE workspace_id=$1 AND message_id=$2 ORDER BY created_at DESC,id LIMIT 50) o
         JOIN contacts c ON c.workspace_id=o.workspace_id AND c.id=o.contact_id
         JOIN contacts k ON k.workspace_id=o.workspace_id AND (k.id=${person("c")} OR k.merged_into_contact_id=${person("c")})
         JOIN outbound_checklist_tasks x ON x.workspace_id=o.workspace_id AND x.message_id=o.message_id AND x.contact_id=k.id AND x.task_id=ANY($3::text[]) GROUP BY o.id`,
        [w, messageId, ids],
      )
    ).rows.map((r) => [r.id, r.n]),
  );
}

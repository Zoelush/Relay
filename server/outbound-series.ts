import { assert, DomainError, once, tenant, type Connect, type Sql } from "./db";
import { errorFingerprint } from "./api";
import { featureOn } from "./plans";
import { compileSegment, inSegment } from "./segments";
import { effectiveSubscriptions } from "./subscriptions";
import { audienceWhere, enter, inAudience, managed, outboundOn, problemsHere, SERIES_FLAG, settingsOf } from "./outbound";
import { bucket, goalReadout, sentBy, type OutboundDefinition } from "../lib/outbound";
import { PREDEFINED } from "../lib/segments";
import { blankSeries, checkable, messageDefinition, readDefinition, seriesLayout, seriesProblems, SeriesShapeError, waysOn, type MessageBlock, type SeriesBlock, type SeriesCheck, type SeriesDefinition, type SeriesLayout, type SeriesProblem } from "../lib/series";

/**
 * Outbound series (phase 13, step O9a; docs/OUTBOUND_STEP15.md), behind `outbound_series_v1`: each
 * person's way through a planned path of messages (`lib/series.ts` says what the blocks mean).
 *
 * - **Its messages are outbound messages of its own** (`outbound_messages.series_id`), whose version
 *   is the series'. Nobody enters one but through `step` here, and it's delivered where any other of
 *   its type is, through `admit`: subscriptions, quiet hours and limits hold.
 * - **One person at a time** (`step`): in one transaction, with their lock row taken as `admit` takes
 *   it, they go on through every block that doesn't wait. Each block they leave is written down with
 *   the way they went and why.
 * - **Looked at when something may have changed**, never by polling each: at `due_at` (a wait's end),
 *   when a message they wait on is sent, seen, clicked or answered (0142's trigger), when an event
 *   happens (`seriesOnEvent`), and when the sweep finds they no longer match who it's for, or now
 *   match the rules they were waiting for (`recheck`, every 5 minutes).
 * - **Everyone finishes the version they started.** A series that's paused moves nobody and sends
 *   nothing, and its waits go on from where they were (`resume`).
 */
export const RECHECK_MS = 5 * 60_000;
const DAY = 86_400_000;
const NO_LONGER = "Stopped matching who it's for.";
const GOAL = "Reached the goal.";
export async function seriesOn(db: Sql, w: string) {
  return (await outboundOn(db, w)) && (await featureOn(db, w, SERIES_FLAG));
}
const audience = (d: SeriesDefinition) => ({ audience: { segmentId: d.entry.segmentId, rules: d.entry.rules } });
type Live = { id: string; version: number; def: SeriesDefinition; checked_at: Date | null; since: Date };
const liveSeries = async (db: Sql, w: string): Promise<Live[]> =>
  (
    await db.query<Live>(
      `SELECT s.id,v.version,v.definition AS def,s.checked_at,(SELECT min(published_at) FROM outbound_series_versions f WHERE f.workspace_id=s.workspace_id AND f.series_id=s.id) AS since
       FROM outbound_series s JOIN outbound_series_versions v ON v.workspace_id=s.workspace_id AND v.series_id=s.id AND v.version=s.live_version
       WHERE s.workspace_id=$1 AND s.state='live' ORDER BY s.created_at,s.id`,
      [w],
    )
  ).rows;

/* ------------------------------------------------------------------------------------------ */
/* Entering                                                                                     */

/** Whether `c` may enter: not in it, not in its control group, and once, or long enough since they left. */
const mayEnter = (series: string, now: string, repeatDays: number | null) =>
  `NOT EXISTS (SELECT 1 FROM outbound_series_members x WHERE x.workspace_id=c.workspace_id AND x.series_id=${series} AND x.contact_id=c.id${
    repeatDays === null ? "" : ` AND (x.status IN ('active','control') OR x.ended_at>${now}::timestamptz-make_interval(days=>${Math.floor(repeatDays)}))`
  })`;
async function enterSeries(db: Sql, w: string, s: Live, contactId: string, now: Date) {
  const control = s.def.holdoutPercent > 0 && (await bucket(contactId, s.id)) < s.def.holdoutPercent;
  await db.query(
    `INSERT INTO outbound_series_members(workspace_id,id,series_id,version,contact_id,run,status,reason,block_id,arrived_at,due_at,entered_at)
     SELECT $1,$2,$3,$4,$5,COALESCE(max(run),0)+1,$6,$7,$8,$9,$10,$11 FROM outbound_series_members WHERE workspace_id=$1 AND series_id=$3 AND contact_id=$5
     ON CONFLICT DO NOTHING`,
    [
      w,
      crypto.randomUUID(),
      s.id,
      s.version,
      contactId,
      control ? "control" : "active",
      control ? "In the control group." : "",
      control ? null : s.def.start,
      control ? null : now.toISOString(),
      control ? null : now.toISOString(),
      now.toISOString(),
    ],
  );
}

/**
 * O9b: a workflow starts it for someone, by the series' own rules: live, they match who it's for, and they
 * haven't been through it (unless it lets people go through again). Else why not, in words.
 */
export async function startSeries(db: Sql, w: string, seriesId: string, contactId: string, now = new Date()): Promise<{ name: string } | { reason: string }> {
  if (!(await seriesOn(db, w))) return { reason: "Series are off." };
  const row = (await db.query<{ name: string }>("SELECT name FROM outbound_series WHERE workspace_id=$1 AND id=$2 AND state<>'archived'", [w, seriesId])).rows[0];
  if (!row) return { reason: "That series isn't there any more." };
  const s = (await liveSeries(db, w)).find((x) => x.id === seriesId);
  if (!s) return { reason: `“${row.name}” isn't live.` };
  await db.query("INSERT INTO outbound_contact_locks(workspace_id,contact_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [w, contactId]);
  await db.query("SELECT 1 FROM outbound_contact_locks WHERE workspace_id=$1 AND contact_id=$2 FOR UPDATE", [w, contactId]);
  if (!(await db.query(`SELECT 1 FROM contacts c WHERE c.workspace_id=$1 AND c.id=$2 AND ${mayEnter("$3", "$4", s.def.repeatDays)} AND $4::text IS NOT NULL`, [w, contactId, s.id, now.toISOString()])).rows.length)
    return { reason: `They're in “${row.name}”, or have been through it.` };
  if (!(await inAudience(db, w, audience(s.def), contactId, now.getTime()))) return { reason: `They don't match who “${row.name}” is for.` };
  await enterSeries(db, w, s, contactId, now);
  return { name: row.name };
}

/* ------------------------------------------------------------------------------------------ */
/* Going on                                                                                     */

type Member = { id: string; series_id: string; version: number; contact_id: string; status: string; block_id: string; arrived_at: Date; entry_id: string | null; deadline: Date | null; due_at: Date | null; steps: number; entered_at: Date };
const MEMBER = "m.id,m.series_id,m.version,m.contact_id,m.status,m.block_id,m.arrived_at,m.entry_id,m.deadline,m.due_at,m.steps,m.entered_at";
const definitionOf = async (db: Sql, w: string, seriesId: string, version: number) =>
  (await db.query<{ definition: SeriesDefinition }>("SELECT definition FROM outbound_series_versions WHERE workspace_id=$1 AND series_id=$2 AND version=$3", [w, seriesId, version])).rows[0].definition;
const didEvent = async (db: Sql, w: string, contactId: string, name: string, since: Date) =>
  (await db.query("SELECT 1 FROM contact_events WHERE workspace_id=$1 AND contact_id=$2 AND name=$3 AND occurred_at>=$4 LIMIT 1", [w, contactId, name, new Date(since).toISOString()])).rows.length > 0;

/** Their time in it over, for `reason`: what still waited to reach them isn't sent. */
async function end(db: Sql, w: string, id: string, status: "finished" | "left", reason: string, now: Date) {
  await db.query("UPDATE outbound_series_members SET status=$3,reason=$4,due_at=NULL,deadline=NULL,ended_at=$5 WHERE workspace_id=$1 AND id=$2 AND status='active'", [w, id, status, reason, now.toISOString()]);
  await withdraw(db, w, id, "They left the series first.");
}
const withdraw = (db: Sql, w: string, id: string, reason: string) =>
  db.query("UPDATE outbound_entries SET status='suppressed',reason=$3 WHERE workspace_id=$1 AND series_member_id=$2 AND status='pending'", [w, id, reason]);

/** Way on: `at`, when it became true (a wait's end, a message seen), so waits after it run from then. */
type Go = { way: string; to: string; why: Record<string, unknown>; at?: Date } | { wait: Date | null; entryId?: string } | "end";
async function decide(db: Sql, w: string, m: Member, b: SeriesBlock, now: Date): Promise<Go> {
  const over = !!m.deadline && new Date(m.deadline) <= now;
  const holds = async (c: SeriesCheck, since: Date) => {
    if (c.by === "rules") return inSegment(db, w, c.rules, m.contact_id, now.getTime());
    if (c.by === "event") return didEvent(db, w, m.contact_id, c.event, since);
    const column = { seen: "seen_at", clicked: "clicked_at", replied: "replied_at", finished: "finished_at" }[c.did];
    const messageId = (await definitionOf(db, w, m.series_id, m.version)).blocks.find((x) => x.id === c.block) as MessageBlock;
    return (await db.query(`SELECT 1 FROM outbound_entries WHERE workspace_id=$1 AND series_member_id=$2 AND message_id=$3 AND ${column} IS NOT NULL`, [w, m.id, messageId.messageId])).rows.length > 0;
  };
  switch (b.kind) {
    case "exit":
      return "end";
    case "split": {
      const n = await bucket(m.contact_id, `${m.series_id}:${b.id}`);
      let up = 0;
      const way = b.ways.find((x) => n < (up += x.percent)) ?? b.ways[b.ways.length - 1];
      return { way: way.id, to: way.to, why: { chance: way.percent } };
    }
    case "condition": {
      for (const x of b.ways) if (await holds(x.check, m.entered_at)) return { way: x.id, to: x.to, why: { matched: true } };
      return { way: "else", to: b.else, why: { matched: false } };
    }
    case "wait": {
      const until = m.deadline ? new Date(m.deadline) : new Date(new Date(m.arrived_at).getTime() + b.minutes * 60_000);
      return until <= now ? { way: "next", to: b.next, why: { waited: b.minutes }, at: until } : { wait: until };
    }
    case "until": {
      if (await holds(b.check, m.arrived_at)) return { way: "met", to: b.met, why: { met: true } };
      const until = m.deadline ? new Date(m.deadline) : new Date(new Date(m.arrived_at).getTime() + b.minutes * 60_000);
      return until <= now ? { way: "timedOut", to: b.timedOut, why: { met: false }, at: until } : { wait: until };
    }
    case "message": {
      const on = (why: Record<string, unknown>, at?: Date | null): Go => ({ way: "next", to: b.next, why, ...(at ? { at: new Date(at) } : {}) });
      if (!m.entry_id) {
        // Someone who said no to it is passed over, and goes on.
        const type = (await db.query<{ name: string }>("SELECT name FROM subscription_types WHERE workspace_id=$1 AND id=$2", [w, b.subscriptionTypeId])).rows[0];
        if (!type || (await effectiveSubscriptions(db, w, m.contact_id, [b.subscriptionTypeId]))[b.subscriptionTypeId] !== "opted_in") return on({ skipped: `Not subscribed to ${type?.name ?? "its subscription"}.` });
        const entryId = await enter(db, w, { id: b.messageId }, messageDefinition(b), m.version, m.contact_id, `series:${m.id}`, now, now, m.id);
        return { wait: sentBy(b) ? null : new Date(now.getTime() + b.giveUpDays * DAY), entryId };
      }
      const e = (await db.query<{ status: string; reason: string; entered_at: Date | null; seen_at: Date | null }>("SELECT status,reason,entered_at,seen_at FROM outbound_entries WHERE workspace_id=$1 AND id=$2", [w, m.entry_id])).rows[0];
      if (!e || e.status === "suppressed") return on({ skipped: e?.reason || "It wasn't sent." });
      if (e.status === "sent" && sentBy(b)) return on({ sent: true }, e.entered_at);
      if (e.status === "sent" && e.seen_at) return on({ seen: true }, e.seen_at);
      if (!over) return { wait: m.deadline ? new Date(m.deadline) : null };
      // Never opened the messenger, or never read it: it isn't offered any more.
      await withdraw(db, w, m.id, "Not seen in time, so they went on.");
      return { way: "notSeen", to: b.notSeen || b.next, why: { notSeen: b.giveUpDays }, at: new Date(m.deadline!) };
    }
  }
}

/** One person looked at: out of it, or on through every block that doesn't wait. */
export async function step(db: Sql, w: string, memberId: string, now = new Date()) {
  const who = (await db.query<{ contact_id: string }>("SELECT contact_id FROM outbound_series_members WHERE workspace_id=$1 AND id=$2 AND status='active'", [w, memberId])).rows[0];
  if (!who) return false;
  // The person first (a merge holds them), then their lock, as `admit` takes it, then their place.
  await db.query("SELECT 1 FROM contacts WHERE workspace_id=$1 AND id=$2 FOR KEY SHARE", [w, who.contact_id]);
  await db.query("INSERT INTO outbound_contact_locks(workspace_id,contact_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [w, who.contact_id]);
  await db.query("SELECT 1 FROM outbound_contact_locks WHERE workspace_id=$1 AND contact_id=$2 FOR UPDATE", [w, who.contact_id]);
  const m = (
    await db.query<Member>(
      `SELECT ${MEMBER} FROM outbound_series_members m JOIN outbound_series s ON s.workspace_id=m.workspace_id AND s.id=m.series_id AND s.state='live'
       WHERE m.workspace_id=$1 AND m.id=$2 AND m.status='active' AND m.due_at<=$3 FOR UPDATE OF m`,
      [w, memberId, now.toISOString()],
    )
  ).rows[0];
  if (!m || m.contact_id !== who.contact_id) return false;
  const def = await definitionOf(db, w, m.series_id, m.version);
  if (def.goal && (await didEvent(db, w, m.contact_id, def.goal.event, m.entered_at))) return (await end(db, w, m.id, "left", GOAL, now), true);
  if (def.leaveWhenNoMatch && !(await inAudience(db, w, audience(def), m.contact_id, now.getTime()))) return (await end(db, w, m.id, "left", NO_LONGER, now), true);
  for (;;) {
    const b = def.blocks.find((x) => x.id === m.block_id);
    const go: Go = b ? await decide(db, w, m, b, now) : "end";
    if (go === "end") {
      await end(db, w, m.id, "finished", "", now);
      return true;
    }
    if ("wait" in go) {
      await db.query("UPDATE outbound_series_members SET block_id=$3,arrived_at=$4,entry_id=$5,deadline=$6,due_at=$6,steps=$7 WHERE workspace_id=$1 AND id=$2", [
        w,
        m.id,
        m.block_id,
        new Date(m.arrived_at).toISOString(),
        go.entryId ?? m.entry_id,
        go.wait?.toISOString() ?? null,
        m.steps,
      ]);
      return true;
    }
    const left = go.at && go.at < now ? go.at : now;
    await db.query("INSERT INTO outbound_series_steps(workspace_id,member_id,seq,series_id,block_id,way,why,arrived_at,left_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)", [
      w,
      m.id,
      ++m.steps,
      m.series_id,
      b!.id,
      go.way,
      JSON.stringify(go.why),
      new Date(m.arrived_at).toISOString(),
      left.toISOString(),
    ]);
    Object.assign(m, { block_id: go.to, arrived_at: left, entry_id: null, deadline: null });
  }
}

/** Those waiting who no longer match who it's for, or who now match the rules they waited for, looked at next. */
async function recheck(db: Sql, w: string, s: Live, now: Date) {
  const versions = (
    await db.query<{ version: number; definition: SeriesDefinition }>(
      `SELECT version,definition FROM outbound_series_versions v WHERE v.workspace_id=$1 AND v.series_id=$2
         AND EXISTS (SELECT 1 FROM outbound_series_members m WHERE m.workspace_id=v.workspace_id AND m.series_id=v.series_id AND m.version=v.version AND m.status='active')`,
      [w, s.id],
    )
  ).rows;
  const look = async (version: number, where: (params: unknown[]) => Promise<string> | string) => {
    const params: unknown[] = [w];
    const sql = await where(params);
    params.push(s.id, version, now.toISOString());
    const n = params.length;
    await db.query(`UPDATE outbound_series_members m SET due_at=$${n} WHERE m.workspace_id=$1 AND m.series_id=$${n - 2} AND m.version=$${n - 1} AND m.status='active' AND (m.due_at IS NULL OR m.due_at>$${n}) AND ${sql}`, params);
  };
  for (const v of versions) {
    if (v.definition.leaveWhenNoMatch) await look(v.version, async (p) => `m.contact_id NOT IN (SELECT c.id FROM contacts c WHERE ${await audienceWhere(db, w, audience(v.definition), p, now.getTime())})`);
    for (const b of v.definition.blocks)
      if (b.kind === "until" && b.check.by === "rules") {
        const rules = b.check.rules;
        await look(v.version, (p) => {
          p.push(b.id);
          return `m.block_id=$${p.length} AND m.contact_id IN (SELECT c.id FROM contacts c WHERE c.workspace_id=$1 AND ${compileSegment(rules, p, now.getTime())})`;
        });
      }
  }
  await db.query("UPDATE outbound_series SET checked_at=$3 WHERE workspace_id=$1 AND id=$2", [w, s.id, now.toISOString()]);
}

/** Each minute: whoever matches a live series enters it, and those due go on, at the workspace's pace. */
export async function seriesSweep(connect: Connect, w: string, now = new Date()) {
  const plan = await tenant(connect, w, async (db) => {
    if (!(await seriesOn(db, w))) return null;
    const live = await liveSeries(db, w);
    if (!live.length) return null;
    const pace = Math.min(500, (await settingsOf(db, w)).max_per_minute);
    for (const s of live) {
      if (s.def.entry.on === "audience") {
        const params: unknown[] = [w];
        const where = await audienceWhere(db, w, audience(s.def), params, now.getTime());
        params.push(s.id, now.toISOString());
        const fresh = (await db.query<{ id: string }>(`SELECT c.id FROM contacts c WHERE ${where} AND ${mayEnter(`$${params.length - 1}`, `$${params.length}`, s.def.repeatDays)} AND $${params.length}::text IS NOT NULL ORDER BY c.id LIMIT ${pace}`, params)).rows;
        for (const c of fresh) await enterSeries(db, w, s, c.id, now);
      }
      if (!s.checked_at || now.getTime() - new Date(s.checked_at).getTime() >= RECHECK_MS) await recheck(db, w, s, now);
    }
    return (
      await db.query<{ id: string }>(
        `SELECT m.id FROM outbound_series_members m WHERE m.workspace_id=$1 AND m.status='active' AND m.due_at<=$2 AND m.series_id=ANY($3::text[]) ORDER BY m.due_at,m.id LIMIT $4`,
        [w, now.toISOString(), live.map((s) => s.id), pace],
      )
    ).rows;
  });
  let moved = 0;
  for (const m of plan ?? []) {
    try {
      if (await tenant(connect, w, (db) => step(db, w, m.id, now))) moved++;
    } catch (e) {
      // One person's trouble holds up nobody else: they're looked at again in ten minutes.
      console.error("A person couldn't go on in a series:", errorFingerprint(e));
      await tenant(connect, w, (db) => db.query("UPDATE outbound_series_members SET due_at=$3 WHERE workspace_id=$1 AND id=$2 AND status='active'", [w, m.id, new Date(now.getTime() + 600_000).toISOString()]));
    }
  }
  return moved;
}

/** An event kept (`outboundOnEvent`): it starts series, ends them for whoever it's the goal of, and is waited for. */
export async function seriesOnEvent(db: Sql, w: string, contactId: string, name: string, occurredAt: Date, now: Date) {
  if (!(await featureOn(db, w, SERIES_FLAG))) return;
  const inThem = (
    await db.query<{ id: string; state: string; entered_at: Date; def: SeriesDefinition }>(
      `SELECT m.id,s.state,m.entered_at,v.definition AS def FROM outbound_series_members m JOIN outbound_series s ON s.workspace_id=m.workspace_id AND s.id=m.series_id
       JOIN outbound_series_versions v ON v.workspace_id=m.workspace_id AND v.series_id=m.series_id AND v.version=m.version
       WHERE m.workspace_id=$1 AND m.contact_id=$2 AND m.status='active'`,
      [w, contactId],
    )
  ).rows.filter((m) => m.def.goal?.event === name || m.def.blocks.some((b) => b.kind === "until" && b.check.by === "event" && b.check.event === name));
  if (inThem.length) {
    await db.query("INSERT INTO outbound_contact_locks(workspace_id,contact_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [w, contactId]);
    await db.query("SELECT 1 FROM outbound_contact_locks WHERE workspace_id=$1 AND contact_id=$2 FOR UPDATE", [w, contactId]);
  }
  for (const m of inThem) {
    // At once, so nothing of it reaches them after. In a paused series, they're looked at when it resumes.
    if (m.def.goal?.event === name && m.state === "live" && occurredAt >= new Date(m.entered_at)) await end(db, w, m.id, "left", GOAL, now);
    else await db.query("UPDATE outbound_series_members SET due_at=$3 WHERE workspace_id=$1 AND id=$2 AND status='active'", [w, m.id, now.toISOString()]);
  }
  for (const s of await liveSeries(db, w)) {
    // One told of late, from before the series first went live, starts nothing.
    if (s.def.entry.on !== "event" || s.def.entry.event !== name || occurredAt < new Date(s.since)) continue;
    if (!(await db.query(`SELECT 1 FROM contacts c WHERE c.workspace_id=$1 AND c.id=$2 AND ${mayEnter("$3", "$4", s.def.repeatDays)} AND $4::text IS NOT NULL`, [w, contactId, s.id, now.toISOString()])).rows.length) continue;
    if (await inAudience(db, w, audience(s.def), contactId, now.getTime())) await enterSeries(db, w, s, contactId, now);
  }
}

/** Two people became one (`mergeVisitorIdentity`): their places in series go with them. In one they were both in, the survivor's stays. */
export async function seriesMerged(db: Sql, w: string, loser: string, survivor: string) {
  const theirs = (await db.query<{ id: string; series_id: string; status: string }>("SELECT id,series_id,status FROM outbound_series_members WHERE workspace_id=$1 AND contact_id=$2 ORDER BY run,id FOR UPDATE", [w, loser])).rows;
  for (const m of theirs) {
    if (m.status === "active" && (await db.query("SELECT 1 FROM outbound_series_members WHERE workspace_id=$1 AND series_id=$2 AND contact_id=$3 AND status IN ('active','control')", [w, m.series_id, survivor])).rows.length)
      await end(db, w, m.id, "left", "Merged with someone who was in it already.", new Date());
    await db.query(
      "UPDATE outbound_series_members SET contact_id=$3,run=(SELECT COALESCE(max(run),0)+1 FROM outbound_series_members x WHERE x.workspace_id=$1 AND x.series_id=$4 AND x.contact_id=$3) WHERE workspace_id=$1 AND id=$2",
      [w, m.id, survivor, m.series_id],
    );
    await db.query("UPDATE outbound_entries SET contact_id=$3 WHERE workspace_id=$1 AND series_member_id=$2 AND status='pending'", [w, m.id, survivor]);
  }
}

/* ------------------------------------------------------------------------------------------ */
/* Making and reading them                                                                      */

type Row = { id: string; name: string; state: string; draft: SeriesDefinition; layout: SeriesLayout; draft_revision: number; draft_by: string | null; live_version: number | null; updated_at: Date };
const COLUMNS = "id,name,state,draft,layout,draft_revision,draft_by,live_version,updated_at";
const allowed = async (db: Sql, w: string, principal: string) => {
  const t = await managed(db, w, principal);
  assert(await featureOn(db, w, SERIES_FLAG), "SERIES_DISABLED", "Series are not enabled for this workspace.", 404);
  return t;
};
const rowOf = async (db: Sql, w: string, id: string, lock = false) => {
  const s = (await db.query<Row>(`SELECT ${COLUMNS} FROM outbound_series WHERE workspace_id=$1 AND id=$2 AND state<>'archived'${lock ? " FOR UPDATE" : ""}`, [w, id])).rows[0];
  assert(s, "SERIES_NOT_FOUND", "That series isn't available.", 404);
  return s;
};
export type SeriesTotals = { active: number; finished: number; left: number; goal: number; control: number };
const NOBODY: SeriesTotals = { active: 0, finished: 0, left: 0, goal: 0, control: 0 };
async function totalsOf(db: Sql, w: string) {
  const rows = (
    await db.query<{ series_id: string } & SeriesTotals>(
      `SELECT series_id,count(*) FILTER (WHERE status='active')::int AS active,count(*) FILTER (WHERE status='finished')::int AS finished,count(*) FILTER (WHERE status='left')::int AS left,
         count(*) FILTER (WHERE status='left' AND reason=$2)::int AS goal,count(*) FILTER (WHERE status='control')::int AS control FROM outbound_series_members WHERE workspace_id=$1 GROUP BY series_id`,
      [w, GOAL],
    )
  ).rows;
  return new Map(rows.map(({ series_id, ...t }) => [series_id, t]));
}
export type SeriesRow = { id: string; name: string; state: string; liveVersion: number | null; updatedAt: string; messages: number; totals: SeriesTotals };
export async function readSeriesList(db: Sql, w: string, principal: string): Promise<{ series: SeriesRow[] }> {
  await allowed(db, w, principal);
  const totals = await totalsOf(db, w);
  const rows = (await db.query<Row>(`SELECT ${COLUMNS} FROM outbound_series WHERE workspace_id=$1 AND state<>'archived' ORDER BY updated_at DESC,id`, [w])).rows;
  return {
    series: rows.map((s) => ({
      id: s.id,
      name: s.name,
      state: s.state,
      liveVersion: s.live_version,
      updatedAt: new Date(s.updated_at).toISOString(),
      messages: s.draft.blocks.filter((b) => b.kind === "message").length,
      totals: totals.get(s.id) ?? NOBODY,
    })),
  };
}

/** What stops it going live here, on top of its own checks: its segment, its events, and each message's own. */
async function problemsOf(db: Sql, w: string, d: SeriesDefinition): Promise<SeriesProblem[]> {
  const out = seriesProblems(d);
  const seg = d.entry.segmentId;
  if (seg && !PREDEFINED.some((s) => s.id === seg)) {
    const found = (await db.query<{ target: string }>("SELECT target FROM segments WHERE workspace_id=$1 AND id=$2 AND archived_at IS NULL", [w, seg])).rows[0];
    if (!found) out.push({ block: null, text: "Its segment isn't available." });
    else if (found.target !== "contacts") out.push({ block: null, text: "Its segment is of companies: choose a segment of people." });
  }
  const events: [string | null, string, string][] = [];
  if (d.entry.on === "event" && d.entry.event) events.push([null, "", d.entry.event]);
  if (d.goal?.event) events.push([null, "", d.goal.event]);
  for (const b of d.blocks) for (const c of b.kind === "until" ? [b.check] : b.kind === "condition" ? b.ways.map((x) => x.check) : []) if (c.by === "event" && c.event) events.push([b.id, `${b.name}: `, c.event]);
  const tracked = new Set((await db.query<{ name: string }>("SELECT name FROM event_definitions WHERE workspace_id=$1 AND name=ANY($2::text[]) AND archived_at IS NULL", [w, events.map((e) => e[2])])).rows.map((r) => r.name));
  for (const [block, where, name] of events) if (!tracked.has(name)) out.push({ block, text: `${where}the event “${name}” isn't tracked.` });
  // A message's own checks here only once it's written: until then, what it lacks is said already.
  for (const b of d.blocks)
    if (b.kind === "message" && !out.some((p) => p.block === b.id)) for (const p of await problemsHere(db, w, checkable(b), b.messageId)) out.push({ block: b.id, text: `${b.name}: ${p[0].toLowerCase() === p[0] || /^[A-Z]{2}/.test(p) || / A\/B /.test(p) ? p : p[0].toLowerCase() + p.slice(1)}` });
  return out;
}

export type SeriesNumbers = {
  totals: SeriesTotals;
  /** By block: how many are there now, and how many have gone each way from it. */
  blocks: Record<string, { here: number; ways: Record<string, number> }>;
  /** By message (`messageId`). */
  messages: Record<string, { sent: number; seen: number; clicked: number; replied: number; waiting: number; notSent: number }>;
  goal: null | ({ event: string; days: number; sent: { n: number; converted: number }; control: { n: number; converted: number } } & ReturnType<typeof goalReadout>);
};
async function numbersOf(db: Sql, w: string, id: string, goal: SeriesDefinition["goal"]): Promise<SeriesNumbers> {
  const blocks: SeriesNumbers["blocks"] = {};
  const at = (b: string) => (blocks[b] ??= { here: 0, ways: {} });
  for (const r of (await db.query<{ block_id: string; n: number }>("SELECT block_id,count(*)::int AS n FROM outbound_series_members WHERE workspace_id=$1 AND series_id=$2 AND status='active' GROUP BY block_id", [w, id])).rows) at(r.block_id).here = r.n;
  for (const r of (await db.query<{ block_id: string; way: string; n: number }>("SELECT block_id,way,count(*)::int AS n FROM outbound_series_steps WHERE workspace_id=$1 AND series_id=$2 GROUP BY block_id,way", [w, id])).rows) at(r.block_id).ways[r.way] = r.n;
  const messages: SeriesNumbers["messages"] = {};
  for (const { message_id, ...n } of (
    await db.query<{ message_id: string; sent: number; seen: number; clicked: number; replied: number; waiting: number; notSent: number }>(
      `SELECT e.message_id,count(*) FILTER (WHERE e.status='sent')::int AS sent,count(e.seen_at) FILTER (WHERE e.status='sent')::int AS seen,count(e.clicked_at) FILTER (WHERE e.status='sent')::int AS clicked,
         count(e.replied_at) FILTER (WHERE e.status='sent')::int AS replied,count(*) FILTER (WHERE e.status='pending')::int AS waiting,count(*) FILTER (WHERE e.status='suppressed')::int AS "notSent"
       FROM outbound_entries e JOIN outbound_messages m ON m.workspace_id=e.workspace_id AND m.id=e.message_id WHERE e.workspace_id=$1 AND m.series_id=$2 GROUP BY e.message_id`,
      [w, id],
    )
  ).rows)
    messages[message_id] = n;
  let readout: SeriesNumbers["goal"] = null;
  if (goal) {
    // Each person once, from the first time they entered.
    const g = (
      await db.query<{ control: boolean; n: number; converted: number }>(
        `SELECT e.control,count(*)::int AS n,count(*) FILTER (WHERE EXISTS (SELECT 1 FROM contact_events ev WHERE ev.workspace_id=$1 AND ev.contact_id=e.contact_id AND ev.name=$3
             AND ev.occurred_at>=e.entered_at AND ev.occurred_at<e.entered_at+make_interval(days=>$4)))::int AS converted
         FROM (SELECT DISTINCT ON (contact_id) contact_id,status='control' AS control,entered_at FROM outbound_series_members WHERE workspace_id=$1 AND series_id=$2 ORDER BY contact_id,entered_at,run) e GROUP BY e.control`,
        [w, id, goal.event, goal.days],
      )
    ).rows;
    const of = (control: boolean) => ({ n: g.find((x) => x.control === control)?.n ?? 0, converted: g.find((x) => x.control === control)?.converted ?? 0 });
    readout = { event: goal.event, days: goal.days, sent: of(false), control: of(true), ...goalReadout(of(false), of(true)) };
  }
  return { totals: (await totalsOf(db, w)).get(id) ?? NOBODY, blocks, messages, goal: readout };
}

export type SeriesDetail = {
  series: { id: string; name: string; state: string; liveVersion: number | null; revision: number; changed: boolean };
  draft: SeriesDefinition;
  layout: SeriesLayout;
  problems: SeriesProblem[];
  versions: { version: number; publishedAt: string; publishedBy: string }[];
  numbers: SeriesNumbers;
};
export async function readSeries(db: Sql, w: string, principal: string, id: string): Promise<SeriesDetail> {
  await allowed(db, w, principal);
  const s = await rowOf(db, w, id);
  const live = s.live_version ? await definitionOf(db, w, id, s.live_version) : null;
  return {
    series: {
      id: s.id,
      name: s.name,
      state: s.state,
      liveVersion: s.live_version,
      revision: s.draft_revision,
      changed: !!s.live_version && !(await db.query<{ same: boolean }>("SELECT definition=$4::jsonb AS same FROM outbound_series_versions WHERE workspace_id=$1 AND series_id=$2 AND version=$3", [w, id, s.live_version, JSON.stringify(s.draft)])).rows[0]?.same,
    },
    draft: s.draft,
    layout: s.layout,
    problems: await problemsOf(db, w, s.draft),
    versions: (
      await db.query<{ version: number; published_at: Date; name: string | null }>(
        "SELECT v.version,v.published_at,t.name FROM outbound_series_versions v LEFT JOIN teammates t ON t.workspace_id=v.workspace_id AND t.id=v.published_by WHERE v.workspace_id=$1 AND v.series_id=$2 ORDER BY v.version DESC LIMIT 50",
        [w, id],
      )
    ).rows.map((v) => ({ version: v.version, publishedAt: new Date(v.published_at).toISOString(), publishedBy: v.name ?? "Someone who has left" })),
    numbers: await numbersOf(db, w, id, (live ?? s.draft).goal),
  };
}

const iso = (d: Date | string | null) => (d ? new Date(d).toISOString() : null);
export type SeriesPerson = { id: string; contactId: string; name: string; email: string | null; version: number; status: string; reason: string; block: { id: string; name: string } | null; /** What a message they're at waits for, in words. */ waiting: string; since: string | null; until: string | null; enteredAt: string; endedAt: string | null };
export type SeriesStep = { block: string; name: string; way: string; label: string; why: Record<string, unknown>; /** The rules of the way they went, to be said in words. */ check: SeriesCheck | null; arrivedAt: string; leftAt: string };
/** Who's in it (newest first, 50 at a time), or, with `member`, one person's whole way through. */
export async function readSeriesPeople(db: Sql, w: string, principal: string, p: { id: string; status?: string | null; block?: string | null; before?: string | null; member?: string | null }): Promise<{ people: SeriesPerson[]; more: string | null; steps?: SeriesStep[]; blocks?: { id: string; name: string }[] }> {
  await allowed(db, w, principal);
  await rowOf(db, w, p.id);
  const status = p.status && ["active", "finished", "left", "control"].includes(p.status) ? p.status : null;
  const [beforeAt, beforeId] = (p.before ?? "").split("~");
  const cursor = beforeId && Number.isFinite(Date.parse(beforeAt)) ? [beforeAt, beforeId] : [null, null];
  const rows = (
    await db.query<{ id: string; contact_id: string; name: string; email: string | null; version: number; status: string; reason: string; block_id: string | null; waiting: string | null; arrived_at: Date | null; deadline: Date | null; entered_at: Date; at: string; ended_at: Date | null }>(
      `SELECT m.id,m.contact_id,c.name,(SELECT min(email) FROM contact_emails x WHERE x.workspace_id=m.workspace_id AND x.contact_id=m.contact_id) AS email,m.version,m.status,m.reason,m.block_id,
         e.reason AS waiting,m.arrived_at,m.deadline,m.entered_at,m.entered_at::text AS at,m.ended_at
       FROM outbound_series_members m JOIN contacts c ON c.workspace_id=m.workspace_id AND c.id=m.contact_id LEFT JOIN outbound_entries e ON e.workspace_id=m.workspace_id AND e.id=m.entry_id AND e.status='pending'
       WHERE m.workspace_id=$1 AND m.series_id=$2 AND ($3::text IS NULL OR m.status=$3) AND ($4::text IS NULL OR (m.block_id=$4 AND m.status='active')) AND ($5::text IS NULL OR m.id=$5)
         AND ($6::timestamptz IS NULL OR (m.entered_at,m.id)<($6::timestamptz,$7)) ORDER BY m.entered_at DESC,m.id DESC LIMIT 51`,
      [w, p.id, status, p.block || null, p.member || null, ...cursor],
    )
  ).rows;
  const page = rows.slice(0, 50);
  const defs = new Map<number, SeriesDefinition>();
  for (const v of new Set(page.map((r) => r.version))) defs.set(v, await definitionOf(db, w, p.id, v));
  const nameOf = (version: number, block: string) => defs.get(version)?.blocks.find((b) => b.id === block)?.name ?? "";
  const people = page.map((r) => ({
    id: r.id,
    contactId: r.contact_id,
    name: r.name,
    email: r.email,
    version: r.version,
    status: r.status,
    reason: r.reason,
    block: r.block_id && r.status === "active" ? { id: r.block_id, name: nameOf(r.version, r.block_id) } : null,
    waiting: r.waiting ?? "",
    since: r.status === "active" ? iso(r.arrived_at) : null,
    until: r.status === "active" ? iso(r.deadline) : null,
    enteredAt: iso(r.entered_at)!,
    endedAt: iso(r.ended_at),
  }));
  if (!p.member) return { people, more: rows.length > 50 ? `${page[49].at}~${page[49].id}` : null };
  assert(people.length, "SERIES_NOT_FOUND", "That person isn't in this series.", 404);
  const def = defs.get(people[0].version)!;
  const steps = (
    await db.query<{ block_id: string; way: string; why: Record<string, unknown>; arrived_at: Date; left_at: Date }>("SELECT block_id,way,why,arrived_at,left_at FROM outbound_series_steps WHERE workspace_id=$1 AND member_id=$2 ORDER BY seq", [w, people[0].id])
  ).rows.map((x): SeriesStep => {
    const b = def.blocks.find((y) => y.id === x.block_id)!;
    const check = b.kind === "until" ? b.check : b.kind === "condition" ? (b.ways.find((y) => y.id === x.way)?.check ?? null) : null;
    return { block: b.id, name: b.name, way: x.way, label: waysOn(b).find((y) => y.id === x.way)?.label ?? "", why: x.why, check, arrivedAt: iso(x.arrived_at)!, leftAt: iso(x.left_at)! };
  });
  return { people, more: null, steps, blocks: def.blocks.map((b) => ({ id: b.id, name: b.name })) };
}

/** A message block's own row, so it can be delivered (or, before it's live, sent as a test). Another message's id is never taken. */
async function ownMessage(db: Sql, w: string, s: { id: string; name: string }, b: MessageBlock, version: number | null, by: string) {
  const def = JSON.stringify(messageDefinition(b));
  const title = `${s.name}: ${b.name}`.slice(0, 120);
  const kept = await db.query(
    `INSERT INTO outbound_messages(workspace_id,id,type,title,state,draft,live_version,series_id,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
     ON CONFLICT (workspace_id,id) DO UPDATE SET title=EXCLUDED.title,draft=EXCLUDED.draft,updated_by=EXCLUDED.updated_by,updated_at=now(),
       state=CASE WHEN EXCLUDED.live_version IS NULL THEN outbound_messages.state ELSE 'live' END,live_version=COALESCE(EXCLUDED.live_version,outbound_messages.live_version)
     WHERE outbound_messages.series_id=EXCLUDED.series_id AND outbound_messages.type=EXCLUDED.type RETURNING id`,
    [w, b.messageId, b.type, title, version ? "live" : "draft", def, version, s.id, by],
  );
  if (!kept.rows.length) throw new DomainError("INVALID_SERIES", `${b.name}: it can't be this message. Remove the block and add it again.`, 400);
}

/**
 * `outbound-series` actions: `create`, `save` (the draft, its name and its layout), `publish` (a new
 * version of it and of every message in it), `pause`, `resume`, `archive`, `audience` (how many match
 * now: nothing is written) and `test` (an email of it, to the teammate's own address).
 */
export async function changeSeries(db: Sql, w: string, principal: string, key: string, p: Record<string, unknown>) {
  const t = await allowed(db, w, principal);
  const invalid = (m: string): never => {
    throw new DomainError("INVALID_SERIES", m, 400);
  };
  const read = (raw: unknown) => {
    try {
      return readDefinition(raw);
    } catch (e) {
      if (e instanceof SeriesShapeError) return invalid(e.message);
      throw e;
    }
  };
  if (p.action === "audience") {
    const d = read(p.definition);
    const problem = seriesProblems(d).find((x) => x.text.startsWith("Who it's for"));
    if (problem) invalid(problem.text);
    const params: unknown[] = [w];
    const where = await audienceWhere(db, w, audience(d), params, Date.now());
    return { count: (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM contacts c WHERE ${where}`, params)).rows[0].n };
  }
  return once(db, w, "outbound-series:" + principal, key, p, async () => {
    const name = p.name === undefined ? undefined : typeof p.name === "string" ? p.name.trim() : "";
    if (name !== undefined && (!name || name.length > 80)) invalid("Name the series (80 characters at most).");
    if (p.action === "create") {
      const id = crypto.randomUUID();
      const d = blankSeries();
      await db.query("INSERT INTO outbound_series(workspace_id,id,name,draft,layout,draft_by,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$6,$6)", [w, id, name || "Untitled series", JSON.stringify(d), JSON.stringify(seriesLayout(d)), t.id]);
      return readSeries(db, w, principal, id);
    }
    const id = String(p.id ?? "");
    const s = await rowOf(db, w, id, true);
    const setState = (state: string, more = "") => db.query(`UPDATE outbound_series SET state=$3,updated_by=$4,updated_at=now()${more} WHERE workspace_id=$1 AND id=$2`, [w, id, state, t.id]);
    if (p.action === "save") {
      if (p.revision !== s.draft_revision) {
        const by = s.draft_by === t.id ? null : ((await db.query<{ name: string }>("SELECT name FROM teammates WHERE workspace_id=$1 AND id=$2", [w, s.draft_by])).rows[0]?.name ?? "Someone");
        throw new DomainError("SERIES_CHANGED", by ? `${by} changed this series after you opened it, so yours isn't saved.` : "You changed this series somewhere else after you opened it here, so this isn't saved.", 409);
      }
      const d = read(p.definition);
      for (const b of d.blocks) {
        if (b.kind !== "message") continue;
        if (JSON.stringify(b.content).length > 50_000) invalid(`${b.name}: that message is too large.`);
        if (b.content.doc) await (await import("./link-policy")).assertLinksAllowed(db, w, "", b.content.doc);
      }
      const places = p.layout && typeof p.layout === "object" ? (p.layout as Record<string, { x?: unknown; y?: unknown }>) : {};
      const fallback = seriesLayout(d);
      const spot = (n: unknown, or: number) => (typeof n === "number" && Number.isFinite(n) ? Math.round(Math.max(-100_000, Math.min(100_000, n))) : or);
      const layout = Object.fromEntries(Object.entries(fallback).map(([k, at]) => [k, { x: spot(places[k]?.x, at.x), y: spot(places[k]?.y, at.y) }]));
      await db.query("UPDATE outbound_series SET draft=$3,layout=$4,name=COALESCE($5,name),draft_revision=draft_revision+1,draft_by=$6,updated_by=$6,updated_at=now() WHERE workspace_id=$1 AND id=$2", [w, id, JSON.stringify(d), JSON.stringify(layout), name ?? null, t.id]);
    } else if (p.action === "publish") {
      const problems = await problemsOf(db, w, s.draft);
      if (problems.length) invalid(problems[0].text);
      const version = (s.live_version ?? 0) + 1;
      const now = new Date().toISOString();
      await db.query("INSERT INTO outbound_series_versions(workspace_id,series_id,version,definition,published_by,published_at) VALUES($1,$2,$3,$4,$5,$6)", [w, id, version, JSON.stringify(s.draft), t.id, now]);
      // Its messages at the same version: whoever is in an earlier one goes on getting that one's.
      for (const b of s.draft.blocks)
        if (b.kind === "message") {
          await ownMessage(db, w, s, b, version, t.id);
          await db.query("INSERT INTO outbound_versions(workspace_id,message_id,version,definition,effective_at,published_by) VALUES($1,$2,$3,$4,$5,$6)", [w, b.messageId, version, JSON.stringify(messageDefinition(b)), now, t.id]);
        }
      // Changing one that's paused doesn't set it going.
      await db.query("UPDATE outbound_series SET live_version=$3,state=CASE WHEN state='draft' THEN 'live' ELSE state END,updated_by=$4,updated_at=now() WHERE workspace_id=$1 AND id=$2", [w, id, version, t.id]);
    } else if (p.action === "pause") {
      if (s.state !== "live") invalid("Only a live series can be paused.");
      await setState("paused", ",paused_at=now()");
    } else if (p.action === "resume") {
      if (s.state !== "paused") invalid("Only a paused series can be resumed.");
      // A wait goes on from where it was; whatever happened meanwhile is looked at now.
      await db.query(
        `UPDATE outbound_series_members m SET deadline=m.deadline+(now()-s.paused_at),due_at=CASE WHEN m.due_at=m.deadline THEN m.deadline+(now()-s.paused_at) ELSE LEAST(m.due_at,now()) END
         FROM outbound_series s WHERE s.workspace_id=m.workspace_id AND s.id=m.series_id AND m.workspace_id=$1 AND m.series_id=$2 AND m.status='active'`,
        [w, id],
      );
      await setState("live", ",paused_at=NULL,checked_at=NULL");
    } else if (p.action === "archive") {
      await setState("archived");
      await db.query("UPDATE outbound_series_members SET status='left',reason='The series was archived.',due_at=NULL,deadline=NULL,ended_at=now() WHERE workspace_id=$1 AND series_id=$2 AND status='active'", [w, id]);
      await db.query("UPDATE outbound_entries SET status='suppressed',reason='The series was archived.' WHERE workspace_id=$1 AND status='pending' AND message_id IN (SELECT id FROM outbound_messages WHERE workspace_id=$1 AND series_id=$2)", [w, id]);
      await db.query("UPDATE outbound_messages SET state='archived',updated_by=$3,updated_at=now() WHERE workspace_id=$1 AND series_id=$2", [w, id, t.id]);
      return { archived: true };
    } else if (p.action === "test") {
      const b = read({ ...s.draft, blocks: [p.block] }).blocks[0];
      if (b.kind !== "message" || sentBy(b) !== "email") return invalid("Only an email can be sent as a test.");
      if (b.type === "survey" && !(await (await import("./outbound-surveys")).surveyEmailOn(db, w))) invalid("Surveys by email are not enabled for this workspace.");
      const { campaignsOn, testSend } = await import("./email-campaign");
      if (!(await campaignsOn(db, w))) invalid("Email campaigns are not enabled for this workspace.");
      const def: OutboundDefinition = checkable(b);
      // A live one's row stays as it was published.
      if (!(await db.query("SELECT 1 FROM outbound_messages WHERE workspace_id=$1 AND id=$2 AND series_id=$3", [w, b.messageId, id])).rows.length) await ownMessage(db, w, s, b, null, t.id);
      return testSend(db, w, t.id, b.messageId, def);
    } else invalid("Unknown change.");
    return readSeries(db, w, principal, id);
  });
}

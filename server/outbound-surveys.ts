import { assert, DomainError, type Sql } from "./db";
import { featureOn } from "./plans";
import { resolveContact } from "./people";
import { recordAudit } from "./audit";
import { can } from "./policy";
import { admit, enter, inAudience, liveMessages, managed, outboundOn, prepare, STILL_IN, tries, versionOf } from "./outbound";
import { personOf, withFamily } from "./outbound-news";
import { checkAnswer, npsScore, progress, type SurveyAnswer, type SurveyQuestion } from "../lib/survey";
import { sendTimeMatches, sentBy, type OutboundDefinition, type PageContext } from "../lib/outbound";
import { csvCell, csvText } from "../lib/csv";

/**
 * Outbound surveys (phase 13, step O6b; docs/OUTBOUND_STEP9.md), behind `outbound_survey_v1`.
 *
 * - **In the messenger** (`dueSurvey`): a card above the launcher, one at a time, through `admit`
 *   as a banner is. It stays on every page its rules allow until it's finished or dismissed.
 * - **After a close** (`enterOnClose`, `surveyAfterClose`): closing a messenger conversation the
 *   customer wrote in enters them; the survey is in that conversation while it's closed, for
 *   `CLOSE_DAYS`. Its first answer, 1 to 5, is the conversation's rating.
 * - **Answering** (`answerSurvey`): one question at a time, each kept as it's given. The server
 *   works out where they are from the answers it has, on the version they entered, so a repeated or
 *   late answer changes nothing.
 * - **By email** (O6c, `surveyEmailOn`; docs/OUTBOUND_STEP10.md): sent like a campaign
 *   (`server/email-campaign.ts`), answered on the page its links open (`server/survey-page.ts`) with
 *   the same rules (`record`). After a close it's for conversations that are by email, an hour later
 *   if the conversation is still closed (`closeReady`).
 * - A person is their contact and everyone merged into it, as for news.
 */
export const SURVEY_FLAG = "outbound_survey_v1";
/** O6c. */
export const SURVEY_EMAIL_FLAG = "outbound_survey_email_v1";
export const CLOSE_DAYS = 7;
/** O6c: how long after a close its email goes, so a conversation reopened at once isn't asked about. */
export const CLOSE_EMAIL_DELAY_MS = 3_600_000;
const DAY = 86_400_000;
const closeKey = (conversationId: string) => `close:${conversationId}`;
export async function surveysOn(db: Sql, w: string) {
  return (await outboundOn(db, w)) && (await featureOn(db, w, SURVEY_FLAG));
}

/** O6c: whether a survey can be asked by email: surveys, email campaigns and its own flag. */
export async function surveyEmailOn(db: Sql, w: string) {
  return (await surveysOn(db, w)) && (await featureOn(db, w, SURVEY_EMAIL_FLAG)) && (await (await import("./email-campaign")).campaignsOn(db, w));
}
/** The conversation an after-close entry is about, or null. */
export const aboutConversation = (occurrence: string) => (occurrence.startsWith("close:") ? occurrence.slice("close:".length) : null);

type Session = { identityId: string; brandId: string; verified?: boolean };
/** A question as the customer sees it: without its rules. */
export type ShownQuestion = Omit<SurveyQuestion, "rules">;
export type ShownSurvey = {
  entryId: string;
  title: string;
  sender: string;
  thanks: string;
  conversationId: string | null;
  /** How many they've answered or skipped; the one they're on, or null once it's finished. */
  answered: number;
  question: ShownQuestion | null;
};
export type Entry = { id: string; message_id: string; version: number; contact_id: string; occurrence: string; dismissed_at: Date | null };

async function answersOf(db: Sql, w: string, entryId: string) {
  const rows = (
    await db.query<{ question_id: string; number: number | null; options: string[] | null; body: string | null; kind: string }>(
      `SELECT a.question_id,a.number,a.options,a.body,a.kind FROM survey_responses r JOIN survey_answers a ON a.workspace_id=r.workspace_id AND a.response_id=r.id
       WHERE r.workspace_id=$1 AND r.entry_id=$2`,
      [w, entryId],
    )
  ).rows;
  return new Map<string, SurveyAnswer>(rows.map((a) => [a.question_id, a.number ?? a.body ?? (a.options ? (a.kind === "dropdown" ? a.options[0] : a.options) : null)]));
}

/** An entry as the customer sees it now. */
export async function shown(db: Sql, w: string, e: Pick<Entry, "id" | "occurrence">, def: OutboundDefinition): Promise<ShownSurvey> {
  const { path, at } = progress(def.content.questions ?? [], await answersOf(db, w, e.id));
  let question: ShownQuestion | null = null;
  if (at) {
    question = { ...at };
    delete (question as Partial<SurveyQuestion>).rules;
  }
  return {
    entryId: e.id,
    title: def.content.title ?? "",
    sender: (await db.query<{ name: string }>("SELECT name FROM teammates WHERE workspace_id=$1 AND id=$2", [w, def.content.senderId ?? ""])).rows[0]?.name ?? "",
    thanks: def.content.thanks ?? "",
    conversationId: aboutConversation(e.occurrence),
    answered: path.length,
    question,
  };
}

/** Of these entries, those not finished or dismissed. */
const OPEN = "e.status='sent' AND e.dismissed_at IS NULL AND NOT EXISTS (SELECT 1 FROM survey_responses r WHERE r.workspace_id=e.workspace_id AND r.entry_id=e.id AND r.completed_at IS NOT NULL)";
const inApp = async () => ({ channel: "in_app", conversationId: null, partId: null });
async function markSeen(db: Sql, w: string, entryId: string, now: Date) {
  await db.query("UPDATE outbound_entries SET seen_at=COALESCE(seen_at,$3) WHERE workspace_id=$1 AND id=$2", [w, entryId, now.toISOString()]);
}

/**
 * The survey card for this page, at most one: one they've started or been shown first, else a new
 * one through `admit`. `offer` is false while something else is opening: then only one already
 * showing is returned.
 */
export async function dueSurvey(db: Sql, w: string, session: Session, ctx: Omit<PageContext, "openConversation">, offer = true, now = new Date()): Promise<ShownSurvey[]> {
  if (!(await featureOn(db, w, SURVEY_FLAG))) return [];
  const p = await prepare(db, w, session.identityId, "survey", ctx, now);
  if (!p) return [];
  const live = p.live.filter((m) => m.def.delivery.mode !== "close" && !sentBy(m.def));
  if (!live.length) return [];
  const { family } = await withFamily(db, w, p.contactId);
  const entries = (
    await db.query<Entry & { open: boolean; entered_at: Date }>(
      `SELECT e.id,e.message_id,e.version,e.contact_id,e.occurrence,e.dismissed_at,e.entered_at,(${OPEN}) AS open FROM outbound_entries e
       WHERE e.workspace_id=$1 AND e.contact_id=ANY($2::text[]) AND e.status='sent' AND e.message_id=ANY($3::text[]) AND ${STILL_IN} ORDER BY e.entered_at DESC,e.id`,
      [w, family, live.map((m) => m.id)],
    )
  ).rows;
  for (const e of entries.filter((x) => x.open)) {
    const m = live.find((x) => x.id === e.message_id)!;
    const def = e.version === m.version ? m.def : await versionOf(db, w, m.id, e.version);
    if (def && sendTimeMatches(def.audience.sendTime, p.page)) return [await shown(db, w, e, def)];
  }
  if (!offer) return [];
  for (const t of await tries(db, w, p.contactId, live, now)) {
    if (!sendTimeMatches(t.def.audience.sendTime, p.page)) continue;
    // Had it before they were merged: once is once, and a period runs from then.
    const before = entries.filter((e) => e.message_id === t.m.id && e.contact_id !== p.contactId);
    if (t.def.reentry.mode === "once" && before.length) continue;
    if (t.def.reentry.mode === "period" && before.some((e) => new Date(e.entered_at).getTime() > now.getTime() - (t.def.reentry.days ?? 1) * DAY)) continue;
    const r = await admit(db, w, t.m, t.def, t.version, p.contactId, t.key, inApp, now, t.occurrence);
    if (r.status !== "sent") continue;
    await markSeen(db, w, r.entryId!, now);
    return [await shown(db, w, { id: r.entryId!, occurrence: t.occurrence }, t.def)];
  }
  return [];
}

/**
 * A conversation closed: whoever wrote in enters each live after-close survey whose audience they
 * match. Only conversations with something from the customer in them; not internal tickets, nor one
 * an outbound message started and they never answered. A messenger conversation gets the surveys
 * asked in the messenger; O6c: one that's by email gets its brand's asked by email, an hour from now.
 */
export async function enterOnClose(db: Sql, w: string, c: { id: string; brand_id?: string; primary_identity_id: string; visibility?: string; merged_into_id?: string | null; current_channel?: string | null }, now = new Date()) {
  const channel = c.current_channel ?? "messenger";
  const email = channel === "email";
  if (c.visibility !== "customer" || c.merged_into_id || (channel !== "messenger" && !email) || !(await (email ? surveyEmailOn : surveysOn)(db, w))) return;
  const live = (await liveMessages(db, w, now)).filter(
    (m) => m.def.type === "survey" && m.def.delivery.mode === "close" && (email ? sentBy(m.def) === "email" && m.def.content.brandId === c.brand_id : !sentBy(m.def)),
  );
  if (!live.length) return;
  // List mail (a newsletter, a mailing list) isn't someone writing in.
  if (!(await db.query("SELECT 1 FROM conversation_parts WHERE workspace_id=$1 AND conversation_id=$2 AND kind='customer_message' AND COALESCE(data->'email'->>'bulk','')<>'true' LIMIT 1", [w, c.id])).rows.length) return;
  const mapping = (await db.query<{ contact_id: string }>("SELECT contact_id FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2", [w, c.primary_identity_id])).rows[0];
  if (!mapping) return;
  const contactId = await resolveContact(db, w, mapping.contact_id);
  if ((await db.query("SELECT 1 FROM contacts WHERE workspace_id=$1 AND id=$2 AND blocked_at IS NOT NULL", [w, contactId])).rows.length) return;
  const { family } = await withFamily(db, w, contactId);
  for (const m of live) {
    // Had it before they were merged: once is once.
    if (
      m.def.reentry.mode === "once" &&
      (await db.query("SELECT 1 FROM outbound_entries WHERE workspace_id=$1 AND message_id=$2 AND contact_id=ANY($3::text[]) AND contact_id<>$4 AND status='sent' LIMIT 1", [w, m.id, family, contactId])).rows.length
    )
      continue;
    if (!(await inAudience(db, w, m.def, contactId, now.getTime()))) continue;
    const due = email ? new Date(now.getTime() + CLOSE_EMAIL_DELAY_MS) : now;
    await enter(db, w, m, m.def, m.version, contactId, closeKey(c.id), due, now);
    // Still waiting to be shown (or sent): it's about the latest conversation to close, from now.
    await db.query(
      `UPDATE outbound_entries SET occurrence=$4,due_at=$5 WHERE workspace_id=$1 AND message_id=$2 AND contact_id=$3 AND status='pending'
         AND ($6 OR occurrence=$4) AND NOT EXISTS (SELECT 1 FROM outbound_entries o WHERE o.workspace_id=$1 AND o.message_id=$2 AND o.occurrence=$4 AND o.id<>outbound_entries.id)`,
      [w, m.id, contactId, closeKey(c.id), due.toISOString(), m.def.reentry.mode !== "every"],
    );
  }
}
/**
 * O6c: as SQL over `outbound_entries e`: not about a close, or about a conversation that's closed
 * now, within `CLOSE_DAYS` of when it was due. One reopened waits, and closing it again sets when.
 */
export const closeReady = (now: string) =>
  `(e.occurrence NOT LIKE 'close:%' OR (e.due_at>${now}::timestamptz-make_interval(days=>${CLOSE_DAYS}) AND EXISTS (SELECT 1 FROM conversations k WHERE k.workspace_id=e.workspace_id AND k.id=substr(e.occurrence,7) AND k.status='closed' AND k.merged_into_id IS NULL)))`;

/** The survey about this closed conversation, if there's one for whoever is asking (who can already read it). */
export async function surveyAfterClose(db: Sql, w: string, session: Session, c: { id: string; status: string }, now = new Date()): Promise<ShownSurvey | null> {
  if (c.status !== "closed" || !(await surveysOn(db, w))) return null;
  const person = await personOf(db, w, session.identityId);
  if (!person) return null;
  const entries = (
    await db.query<Entry & { status: string; entry_key: string; at: Date }>(
      `SELECT e.id,e.message_id,e.version,e.contact_id,e.occurrence,e.dismissed_at,e.status,e.entry_key,COALESCE(e.entered_at,e.due_at) AS at FROM outbound_entries e
       WHERE e.workspace_id=$1 AND e.occurrence=$2 AND e.contact_id=ANY($3::text[]) AND (e.status='pending' OR (${OPEN})) ORDER BY e.status='sent' DESC,e.due_at,e.id`,
      [w, closeKey(c.id), person.family],
    )
  ).rows.filter((e) => new Date(e.at).getTime() > now.getTime() - CLOSE_DAYS * DAY);
  if (!entries.length) return null;
  const live = await liveMessages(db, w, now);
  for (const e of entries) {
    const m = live.find((x) => x.id === e.message_id);
    const def = m && (await versionOf(db, w, m.id, e.version));
    // O6c: one asked by email is answered from its email.
    if (!m || !def || sentBy(def)) continue;
    if (e.status === "pending") {
      const r = await admit(db, w, m, def, e.version, e.contact_id, e.entry_key, inApp, now, e.occurrence);
      if (r.status !== "sent") continue;
      await markSeen(db, w, e.id, now);
    }
    return shown(db, w, e, def);
  }
  return null;
}

/** Their own open entry, locked, on the version they entered; 404 for anyone else's. */
async function theirs(db: Sql, w: string, session: Session, entryId: string) {
  assert(await surveysOn(db, w), "SURVEY_NOT_FOUND", "That survey isn't available.", 404);
  const person = await personOf(db, w, session.identityId);
  const e = person
    ? (
        await db.query<Entry>(
          `SELECT e.id,e.message_id,e.version,e.contact_id,e.occurrence,e.dismissed_at FROM outbound_entries e JOIN outbound_messages m ON m.workspace_id=e.workspace_id AND m.id=e.message_id AND m.type='survey'
           WHERE e.workspace_id=$1 AND e.id=$2 AND e.contact_id=ANY($3::text[]) AND e.status='sent' FOR UPDATE OF e`,
          [w, entryId, person.family],
        )
      ).rows[0]
    : undefined;
  const def = e ? await versionOf(db, w, e.message_id, e.version) : undefined;
  assert(e && def && !sentBy(def), "SURVEY_NOT_FOUND", "That survey isn't available.", 404);
  return { e: e!, def: def! };
}

/**
 * One answer (null: skipped), to the question they're on. Anything else (a repeat after a lost
 * reply, an answer from another tab) changes nothing and gets where they are now. `rated` is the
 * conversation whose rating it set.
 */
export async function answerSurvey(db: Sql, w: string, session: Session, p: { entryId: string; questionId: string; answer: unknown }, now = new Date()): Promise<{ survey: ShownSurvey; rated: string | null }> {
  const { e, def } = await theirs(db, w, session, p.entryId);
  return record(db, w, e, def, p, async () => session, now);
}

/**
 * The same, for an entry already found, locked and known to be the asker's: the messenger's, or
 * (O6c) the one an email's link names. `as` is who rates the conversation an after-close survey is about.
 */
export async function record(
  db: Sql,
  w: string,
  e: Pick<Entry, "id" | "message_id" | "version" | "contact_id" | "occurrence" | "dismissed_at">,
  def: OutboundDefinition,
  p: { questionId: string; answer: unknown },
  as: (conversationId: string) => Promise<Session | null>,
  now = new Date(),
): Promise<{ survey: ShownSurvey; rated: string | null }> {
  const questions = def.content.questions ?? [];
  const { at } = progress(questions, await answersOf(db, w, e.id));
  if (!at || at.id !== p.questionId || e.dismissed_at) return { survey: await shown(db, w, e, def), rated: null };
  const r = checkAnswer(at, p.answer);
  if (!r.ok) throw new DomainError("INVALID_ANSWER", r.problem, 400);
  const conversationId = aboutConversation(e.occurrence);
  await db.query(
    "INSERT INTO survey_responses(workspace_id,id,entry_id,message_id,version,contact_id,conversation_id,started_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (workspace_id,entry_id) DO NOTHING",
    [w, crypto.randomUUID(), e.id, e.message_id, e.version, e.contact_id, conversationId, now.toISOString()],
  );
  const a = r.answer;
  await db.query(
    `INSERT INTO survey_answers(workspace_id,response_id,question_id,kind,number,options,body,answered_at)
     SELECT $1,id,$3,$4,$5,$6::text[],$7,$8 FROM survey_responses WHERE workspace_id=$1 AND entry_id=$2`,
    [
      w,
      e.id,
      at.id,
      at.kind,
      typeof a === "number" ? a : null,
      Array.isArray(a) ? a : at.kind === "dropdown" && a !== null ? [a] : null,
      at.kind === "text" ? a : null,
      now.toISOString(),
    ],
  );
  await db.query("UPDATE outbound_entries SET replied_at=COALESCE(replied_at,$3),seen_at=COALESCE(seen_at,$3) WHERE workspace_id=$1 AND id=$2", [w, e.id, now.toISOString()]);
  // The first answer after a close is the conversation's rating, as the customer's own command.
  let rated: string | null = null;
  const session = conversationId && at.id === questions[0].id && at.kind === "rating" ? await as(conversationId) : null;
  if (session) {
    const { command } = await import("./conversations");
    await command(db, w, { type: "contact", identityId: session.identityId, brandId: session.brandId, verified: session.verified }, `survey:${e.id}`, { action: "rating", conversationId: conversationId!, value: a } as never);
    rated = conversationId;
  }
  const survey = await shown(db, w, e, def);
  if (!survey.question) await db.query("UPDATE survey_responses SET completed_at=COALESCE(completed_at,$3) WHERE workspace_id=$1 AND entry_id=$2", [w, e.id, now.toISOString()]);
  return { survey, rated };
}

/** Closed without finishing: it isn't shown again. What they'd answered stays. */
export async function dismissSurvey(db: Sql, w: string, session: Session, entryId: string, now = new Date()) {
  const { e } = await theirs(db, w, session, entryId);
  await db.query(
    "UPDATE outbound_entries SET dismissed_at=COALESCE(dismissed_at,$3) WHERE workspace_id=$1 AND id=$2 AND NOT EXISTS (SELECT 1 FROM survey_responses r WHERE r.workspace_id=$1 AND r.entry_id=$2 AND r.completed_at IS NOT NULL)",
    [w, e.id, now.toISOString()],
  );
  return { ok: true };
}

/* ------------------------------------------------------------------------------------------ */
/* Results                                                                                     */

/** Every question asked in any version, in the latest one's order and words; dropped ones follow. */
async function questionsOf(db: Sql, w: string, messageId: string) {
  const versions = (
    await db.query<{ definition: OutboundDefinition }>("SELECT definition FROM outbound_versions WHERE workspace_id=$1 AND message_id=$2 ORDER BY version DESC", [w, messageId])
  ).rows;
  const out = new Map<string, SurveyQuestion & { removed: boolean }>();
  versions.forEach((v, i) => {
    for (const q of v.definition.content.questions ?? []) {
      const had = out.get(q.id);
      if (!had) out.set(q.id, { ...q, options: q.options?.map((o) => ({ ...o })), removed: i > 0 });
      // An option since taken away keeps its name.
      else for (const o of q.options ?? []) if (!had.options?.some((x) => x.id === o.id)) (had.options ??= []).push(o);
    }
  });
  return [...out.values()];
}

/** O6b: a question keeps its kind once it's been live: its answers wouldn't fit another. */
export async function changedKinds(db: Sql, w: string, messageId: string, questions: SurveyQuestion[]) {
  const before = await questionsOf(db, w, messageId);
  return questions.flatMap((q, i) => (before.some((b) => b.id === q.id && b.kind !== q.kind) ? [`Question ${i + 1}: its type can't change once it's been live. Remove it and add a new one.`] : []));
}

/** O6c: a survey is asked in one place for good: its waiting entries and its numbers are that place's. */
export async function changedChannel(db: Sql, w: string, messageId: string, channel: string) {
  const other = await db.query("SELECT 1 FROM outbound_versions WHERE workspace_id=$1 AND message_id=$2 AND COALESCE(definition->'content'->>'channel','messenger')<>$3 LIMIT 1", [w, messageId, channel]);
  return other.rows.length ? ["Where it's asked can't change once it's been live. Make a new survey for the other."] : [];
}

export type QuestionResult = {
  id: string;
  kind: SurveyQuestion["kind"];
  text: string;
  removed: boolean;
  answered: number;
  skipped: number;
  /** Ratings, NPS, choices and dropdowns: how many gave each, in order. */
  counts: { value: string; label: string; n: number }[];
  average: number | null;
  nps: number | null;
};
/** `waiting`: entered and not shown yet, without those whose `CLOSE_DAYS` have passed. */
export type SurveyResults = { shown: number; started: number; completed: number; dismissed: number; waiting: number; questions: QuestionResult[] };

/** The survey's numbers, for its page. Each is counted from every version's responses. */
export async function surveyStats(db: Sql, w: string, messageId: string): Promise<SurveyResults> {
  const totals = (
    await db.query<{ shown: number; started: number; completed: number; dismissed: number }>(
      `SELECT count(*)::int AS shown,count(r.id)::int AS started,count(r.completed_at)::int AS completed,count(e.dismissed_at)::int AS dismissed
       FROM outbound_entries e LEFT JOIN survey_responses r ON r.workspace_id=e.workspace_id AND r.entry_id=e.id WHERE e.workspace_id=$1 AND e.message_id=$2 AND e.status='sent'`,
      [w, messageId],
    )
  ).rows[0];
  const waiting = (
    await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM outbound_entries WHERE workspace_id=$1 AND message_id=$2 AND status='pending' AND (occurrence NOT LIKE 'close:%' OR due_at>now()-make_interval(days=>$3))",
      [w, messageId, CLOSE_DAYS],
    )
  ).rows[0].n;
  const rows = (
    await db.query<{ question_id: string; value: string | null; n: number }>(
      `SELECT a.question_id,CASE WHEN a.number IS NOT NULL THEN a.number::text WHEN a.options IS NOT NULL THEN o.id END AS value,count(DISTINCT a.response_id)::int AS n
       FROM survey_responses r JOIN survey_answers a ON a.workspace_id=r.workspace_id AND a.response_id=r.id
       LEFT JOIN LATERAL unnest(a.options) AS o(id) ON true
       WHERE r.workspace_id=$1 AND r.message_id=$2 GROUP BY 1,2`,
      [w, messageId],
    )
  ).rows;
  const each = (
    await db.query<{ question_id: string; answered: number; skipped: number; average: number | null }>(
      `SELECT a.question_id,count(*) FILTER (WHERE num_nonnulls(a.number,a.options,a.body)=1)::int AS answered,count(*) FILTER (WHERE num_nonnulls(a.number,a.options,a.body)=0)::int AS skipped,
         avg(a.number)::float8 AS average
       FROM survey_responses r JOIN survey_answers a ON a.workspace_id=r.workspace_id AND a.response_id=r.id WHERE r.workspace_id=$1 AND r.message_id=$2 GROUP BY 1`,
      [w, messageId],
    )
  ).rows;
  const questions = (await questionsOf(db, w, messageId)).map((q): QuestionResult => {
    const e = each.find((x) => x.question_id === q.id);
    const n = (value: string) => rows.find((x) => x.question_id === q.id && x.value === value)?.n ?? 0;
    const scale = q.kind === "rating" ? [1, 2, 3, 4, 5] : q.kind === "nps" ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] : [];
    const counts = scale.length ? scale.map((x) => ({ value: String(x), label: String(x), n: n(String(x)) })) : (q.options ?? []).map((o) => ({ value: o.id, label: o.label, n: n(o.id) }));
    return {
      id: q.id,
      kind: q.kind,
      text: q.text,
      removed: q.removed,
      answered: e?.answered ?? 0,
      skipped: e?.skipped ?? 0,
      counts,
      average: q.kind === "rating" && e?.average != null ? Math.round(e.average * 100) / 100 : null,
      nps: q.kind === "nps" ? npsScore(Object.fromEntries(counts.map((c) => [c.value, c.n]))) : null,
    };
  });
  return { ...totals, waiting, questions };
}

async function surveyMessage(db: Sql, w: string, id: string) {
  const m = (await db.query<{ id: string; title: string }>("SELECT id,title FROM outbound_messages WHERE workspace_id=$1 AND id=$2 AND type='survey'", [w, id])).rows[0];
  assert(m, "OUTBOUND_NOT_FOUND", "That survey isn't available.", 404);
  return m!;
}

/** What people wrote for one question, newest first, 25 at a time; by whom, for who may see personal data. */
export async function surveyWords(db: Sql, w: string, principal: string, id: string, questionId: string, before?: string) {
  await managed(db, w, principal);
  await surveyMessage(db, w, id);
  const personal = await can(db, w, principal, "contacts.personal_data");
  const [at, response] = before ? before.split("|") : [];
  assert(!before || (Number.isFinite(Date.parse(at)) && response), "INVALID_CURSOR", "Load the answers again.", 400);
  const rows = (
    await db.query<{ response_id: string; body: string; at: string; name: string | null; conversation_id: string | null }>(
      `SELECT a.response_id,a.body,to_char(a.answered_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,c.name,r.conversation_id
       FROM survey_responses r JOIN survey_answers a ON a.workspace_id=r.workspace_id AND a.response_id=r.id
       LEFT JOIN contacts k ON k.workspace_id=r.workspace_id AND k.id=r.contact_id LEFT JOIN contacts c ON c.workspace_id=k.workspace_id AND c.id=COALESCE(k.merged_into_contact_id,k.id)
       WHERE r.workspace_id=$1 AND r.message_id=$2 AND a.question_id=$3 AND a.body IS NOT NULL AND ($4::timestamptz IS NULL OR (a.answered_at,a.response_id)<($4::timestamptz,$5))
       ORDER BY a.answered_at DESC,a.response_id DESC LIMIT 26`,
      [w, id, questionId, at ?? null, response ?? null],
    )
  ).rows;
  const page = rows.slice(0, 25);
  return {
    answers: page.map((r) => ({ id: r.response_id, text: r.body, at: r.at, name: personal ? (r.name ?? "") : "", conversationId: r.conversation_id })),
    more: rows.length > 25 ? `${page.at(-1)!.at}|${page.at(-1)!.response_id}` : null,
  };
}

/** The most responses one export holds; the newest, and the export says when there are more. */
export const EXPORT_ROWS = 20_000;
/** The responses as CSV, one row each: who, when, the conversation, and each question's answer. Names and emails are for who may see personal data. Audited. */
export async function exportSurvey(db: Sql, w: string, principal: string, id: string) {
  await managed(db, w, principal);
  const m = await surveyMessage(db, w, id);
  const personal = await can(db, w, principal, "contacts.personal_data");
  const questions = await questionsOf(db, w, id);
  const responses = (
    await db.query<{ id: string; name: string | null; email: string | null; started_at: Date; completed_at: Date | null; version: number; conversation_id: string | null; answers: Record<string, { number: number | null; options: string[] | null; body: string | null }> | null; total: number }>(
      `SELECT r.id,c.name,(SELECT min(email) FROM contact_emails x WHERE x.workspace_id=c.workspace_id AND x.contact_id=c.id) AS email,r.started_at,r.completed_at,r.version,r.conversation_id,
         (SELECT jsonb_object_agg(a.question_id,jsonb_build_object('number',a.number,'options',a.options,'body',a.body)) FROM survey_answers a WHERE a.workspace_id=r.workspace_id AND a.response_id=r.id) AS answers,
         count(*) OVER ()::int AS total
       FROM survey_responses r LEFT JOIN contacts k ON k.workspace_id=r.workspace_id AND k.id=r.contact_id LEFT JOIN contacts c ON c.workspace_id=k.workspace_id AND c.id=COALESCE(k.merged_into_contact_id,k.id)
       WHERE r.workspace_id=$1 AND r.message_id=$2 ORDER BY r.started_at DESC,r.id LIMIT ${EXPORT_ROWS}`,
      [w, id],
    )
  ).rows;
  const say = (q: SurveyQuestion, a?: { number: number | null; options: string[] | null; body: string | null }) =>
    !a ? "" : a.number !== null ? String(a.number) : a.options ? a.options.map((o) => q.options?.find((x) => x.id === o)?.label ?? o).join("; ") : (a.body ?? "");
  const lines = [
    ["Started", "Finished", ...(personal ? ["Name", "Email"] : []), "Conversation", "Version", ...questions.map((q) => q.text)],
    ...responses.map((r) => [
      new Date(r.started_at).toISOString(),
      r.completed_at ? new Date(r.completed_at).toISOString() : "",
      ...(personal ? [r.name ?? "", r.email ?? ""] : []),
      r.conversation_id ?? "",
      String(r.version),
      ...questions.map((q) => say(q, r.answers?.[q.id])),
    ]),
  ];
  const total = responses[0]?.total ?? 0;
  await recordAudit(db, w, "survey.exported", { type: "outbound_message", id: m.id, name: m.title }, { responses: responses.length });
  return { fileName: `${m.title.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").toLowerCase() || "survey"}-responses.csv`, csv: lines.map((l) => l.map((v) => csvCell(csvText(v))).join(",")).join("\r\n") + "\r\n", rows: responses.length, total };
}

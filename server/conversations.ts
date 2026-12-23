import { workflowEvent, workflowHolds } from "./workflow-engine";
import { currentTeammate } from "./contact-attributes";
import { adapterOf, capabilitiesOf, queueDelivery } from "./channels";
import { resolveWake } from "./snooze";
import {
  assertClosable,
  assertFieldAllowed,
  assertMergeable,
  changeTicketType,
  convertToTicket,
  setTicketState,
  insertImportedTicket,
} from "./tickets";
import { linkToTracker, unlinkFromTracker } from "./ticket-links";
import { resolveCalendar } from "./calendars";
import { syncSla } from "./sla";
import { afterChange, handOffIfAway, overLimit } from "./routing";
import { verifyInlineImages } from "./attachments";
import { resolveMentions, recordMentions } from "./mentions";
import {
  normalizeDoc,
  plainText,
  isPlain,
  imageIds,
  mentions,
  RichDocError,
  type RichDoc,
} from "../lib/rich-doc";
import { assert, once, DomainError, type Sql } from "./db";
import { authorize, visibleTo, type Capability } from "./policy";
import { mergeLeadByEmail, resolveContact } from "./people";
import { customerReply, refreshCustomerUnread } from "./unread";
import { enqueueJob } from "./jobs";
import { recordAudit } from "./audit";
import { customerVisiblePart } from "./delivery-policy";
import { confirmAiHelped, queueAiReply } from "./ai-agent";
import { queueDefaultAssignment, selfAssignOnReply } from "./assignment-settings";
import { inboundRules } from "./messenger-config";
import { workspaceRedactor } from "./redaction";
import { assertLinksAllowed, noteLinks } from "./link-policy";
import { findLinks } from "../lib/links";

export type Actor = (
  | { type: "teammate"; principal: string }
  | {
      type: "contact";
      identityId: string;
      brandId: string;
      verified?: boolean;
      /** Phase 12: the channel it arrived on (set by `receiveInbound`; the messenger's is the default). */
      channel?: string;
    }
) & { originTimezone?: string };
/** Phase 11: a workflow's run, acting as Relay (its changes are attributed to it). */
export type WorkflowActor = { type: "workflow"; workflowId: string; runId: string; name: string; originTimezone?: undefined };
type AnyActor = Actor | WorkflowActor;
export interface Conversation {
  id: string;
  workspace_id: string;
  brand_id: string;
  primary_identity_id: string;
  /** "internal" for back-office and tracker tickets, which no customer can see. */
  visibility?: "customer" | "internal";
  /** P4a: a blocked person's conversation, kept but filed away: it starts nothing. */
  filed_away_at?: string | null;
  status: string;
  assigned: string;
  team_id: string | null;
  priority: boolean;
  next_seq: string;
  merged_into_id: string | null;
  timeline_revision: string;
  created_at: string;
  updated_at: string;
  title: string;
  snooze_version: string;
  snooze_unassign?: boolean;
  snooze_timezone?: string | null;
  sla_policy_id?: string | null;
  sla_next_due_at?: string | null;
  sla_sort_at?: string | null;
  sla_overdue?: boolean;
  sla_breached?: boolean;
  /** Phase 12: the channel the customer last wrote on, where replies go (`channel` is the first). */
  current_channel?: string;
  [key: string]: unknown;
}
export interface Part {
  id: string;
  conversation_id: string;
  seq: string;
  kind: string;
  author_type: string;
  author_id: string;
  audience: string;
  body: string;
  data: Record<string, unknown>;
  created_at: string;
  supersedes_id: string | null;
  [key: string]: unknown;
}
export interface Command {
  action: string;
  conversationId?: string;
  text?: string;
  title?: string;
  value?: unknown;
  participantId?: string;
  targetId?: string;
  partId?: string;
  wakeAt?: string;
  preset?: string;
  doc?: unknown;
  timezone?: string;
  unassignOnWake?: boolean;
  expectedVersion?: number;
  teammateId?: string;
  teamId?: string;
  attributeId?: string;
  tagId?: string;
  attributes?: Record<string, unknown>;
  typeId?: string;
  stateId?: string;
  mapping?: Record<string, string>;
  token?: string;
  trackerId?: string;
  /**
   * Set only by the server, never taken from a client (the API layer replaces whatever was sent):
   * what the customer did in the help center before starting (phase 07, B2). A verified search
   * receipt's query, and/or the article that didn't help.
   */
  helpContext?: HelpContext | null;
  /**
   * Phase 11 W3, honoured only for a workflow's own message (never a client's): its reply
   * buttons, or the expected reply time it shows.
   */
  workflowData?: { options?: string[]; replyTime?: unknown; availability?: unknown; email?: { subject: string } };
  /** Phase 12, honoured only from a channel (`receiveInbound`): what the inbox shows beside it. */
  channelData?: Record<string, unknown>;
  /** Phase 16 C7a: a merge of different people's conversations, confirmed (with the workspace's switch on). */
  acrossPeople?: boolean;
  /** Phase 12 E4: a teammate's copies on a reply (email's Cc and Bcc). */
  email?: { cc?: unknown; bcc?: unknown };
  /** Phase 12 E5: a channel's template as the reply (WhatsApp's, the only thing outside its window). */
  template?: { id?: unknown; params?: unknown };
  /**
   * Phase 10 K2: a teammate's reply that started as copilot's suggestion, and whether they edited
   * it. Kept in `copilot_uses`, never in the part's data (decision 6).
   */
  copilot?: { capability?: unknown; edited?: unknown; original?: unknown; language?: unknown };
}
export type HelpContext = {
  searched?: string;
  article?: { id: string; title: string };
  feedback?: "not_helpful";
};
export function agentConversation(c: Conversation, personalData: boolean) {
  const {
    id,
    brand_id,
    title,
    status,
    assigned,
    team_id,
    priority,
    channel,
    created_at,
    updated_at,
    snooze_until,
    snooze_unassign,
    snooze_timezone,
    first_response_ms,
    first_response_business_ms,
    last_contact_reply_at,
    last_teammate_reply_at,
    rating,
    topics,
    attributes,
    timeline_revision,
    sla_next_due_at,
    sla_overdue,
    sla_breached,
  } = c;
  return {
    // Phase 10 K4: who gave the title ("generated", "human", or "copilot", which the header marks).
    title_source: (c.title_source as string | undefined) ?? "generated",
    // Phase 17 I2a: brought from Intercom (the header says so).
    imported_from: (c.imported_from as string | null | undefined) ?? null,
    // Where the AI agent stands with it (phase 08 A2a), or null; and the specialist who has it (Z3a).
    ai_state: (c.ai_state as string | null | undefined) ?? null,
    ai_specialist_id: (c.ai_specialist_id as string | null | undefined) ?? null,
    sla_next_due_at: sla_next_due_at ?? null,
    sla_overdue: sla_overdue === true,
    sla_breached: sla_breached === true,
    id,
    brand_id,
    title,
    status,
    assigned,
    team_id,
    priority,
    channel,
    created_at,
    updated_at,
    snooze_until,
    snooze_unassign,
    snooze_timezone,
    first_response_ms,
    first_response_business_ms,
    last_contact_reply_at,
    last_teammate_reply_at,
    rating,
    topics,
    attributes,
    timeline_revision,
    ...(personalData ? { name: c.name, email: c.email } : {}),
  };
}

/**
 * The latest message in each listed conversation, for the agent list's preview line. Edited
 * messages count as their latest version; deleted ones, system events and older versions are
 * skipped. Internal notes are included and labelled: the list is only ever shown to teammates.
 * Read for a page's rows after the page is chosen (`listPreviews`): joined into the page query
 * itself, the planner could run it before the sort and limit, for every row in the view.
 */
const LATEST_MESSAGE = `LEFT JOIN LATERAL (
  SELECT p.kind AS preview_kind,p.author_type AS preview_author_type,p.audience AS preview_audience,
    left(p.body,400) AS preview_body,p.data->>'authorName' AS preview_author,p.author_id AS preview_author_id,p.data->>'name' AS preview_file
  FROM conversation_parts p
  WHERE p.workspace_id=c.workspace_id AND p.conversation_id=c.id
    AND p.kind IN ('customer_message','teammate_reply','internal_note','ai_reply','attachment','workflow_message')
    AND NOT COALESCE((p.data->>'deleted')::boolean,false)
    AND NOT EXISTS(SELECT 1 FROM conversation_parts s WHERE s.workspace_id=p.workspace_id AND s.supersedes_id=p.id)
  ORDER BY p.seq DESC LIMIT 1
) lp ON true`;
export type MessagePreview = {
  /** Who wrote it: the customer, a teammate, the AI agent, or a teammate's internal note. */
  from: "customer" | "teammate" | "ai" | "note";
  author: string | null;
  /** The teammate who wrote it, so the list can say "You". */
  authorId: string | null;
  text: string;
};
const PREVIEW_LENGTH = 160;
/** Previews for a page of conversations (at most 100 ids), each a short scan of `parts_timeline`. */
export async function listPreviews(db: Sql, w: string, ids: string[]) {
  const rows = ids.length
    ? (
        await db.query<Record<string, unknown> & { id: string }>(
          `SELECT c.id,lp.* FROM conversations c ${LATEST_MESSAGE} WHERE c.workspace_id=$1 AND c.id=ANY($2::text[])`,
          [w, ids],
        )
      ).rows
    : [];
  return new Map(rows.map((r) => [r.id, messagePreview(r)]));
}
/** The preview for a row read with LATEST_MESSAGE, or null when there is no message yet. */
export function messagePreview(
  row: Record<string, unknown>,
): MessagePreview | null {
  if (!row.preview_kind) return null;
  const note =
    row.preview_kind === "internal_note" || row.preview_audience === "internal";
  const body = String(row.preview_body ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const text =
    row.preview_kind === "attachment"
      ? `Attachment: ${row.preview_file || "file"}`
      : body.length > PREVIEW_LENGTH
        ? body.slice(0, PREVIEW_LENGTH - 1).trimEnd() + "…"
        : body;
  return {
    from: note
      ? "note"
      : row.preview_author_type === "contact"
        ? "customer"
        : row.preview_author_type === "ai"
          ? "ai"
          : "teammate",
    author:
      row.preview_author_type === "teammate" &&
      typeof row.preview_author === "string"
        ? row.preview_author
        : null,
    authorId:
      row.preview_author_type === "teammate"
        ? String(row.preview_author_id ?? "") || null
        : null,
    text,
  };
}

export async function conversation(
  db: Sql,
  w: string,
  id: string,
  lock = false,
): Promise<Conversation> {
  const visited = new Set<string>();
  while (!visited.has(id) && visited.size < 32) {
    visited.add(id);
    const c = (
      await db.query<Conversation>(
        "SELECT * FROM conversations WHERE workspace_id=$1 AND id=$2" +
          (lock ? " FOR UPDATE" : ""),
        [w, id],
      )
    ).rows[0];
    assert(c, "CONVERSATION_NOT_FOUND", "Conversation unavailable.", 404);
    if (!c.merged_into_id) return c;
    id = c.merged_into_id;
  }
  throw new Error("Conversation alias cycle");
}
async function identityContact(db: Sql, w: string, id: string) {
  const row = (
    await db.query<{ contact_id: string }>(
      "SELECT contact_id FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2",
      [w, id],
    )
  ).rows[0];
  assert(row, "IDENTITY_NOT_FOUND", "Identity unavailable.", 404);
  return resolveContact(db, w, row.contact_id);
}
export async function access(
  db: Sql,
  w: string,
  c: Conversation,
  actor: AnyActor,
  cap: Capability = "conversations.read",
) {
  if (actor.type === "workflow")
    // Phase 11: a published workflow acts as Relay, attributed to itself in the timeline.
    return {
      type: "system",
      id: "workflow:" + actor.workflowId,
      name: actor.name,
      runId: actor.runId,
    };
  if (actor.type === "teammate") {
    const t = await authorize(db, w, actor.principal, cap);
    // Phase 16 C2: a restricted role sees only conversations assigned to the teammate or their teams.
    assert(visibleTo(t, c), "CONVERSATION_NOT_FOUND", "Conversation unavailable.", 404);
    return {
      type: "teammate",
      id: t.id,
      name: t.name,
      originTimezone: actor.originTimezone,
    };
  }
  // Back-office and tracker tickets have no customer; no customer can ever open one.
  assert(
    c.brand_id === actor.brandId && c.visibility !== "internal",
    "CONVERSATION_NOT_FOUND",
    "Conversation unavailable.",
    404,
  );
  const participants = (
    await db.query<{ identity_id: string }>(
      "SELECT identity_id FROM conversation_participants WHERE workspace_id=$1 AND conversation_id=$2",
      [w, c.id],
    )
  ).rows;
  const identities = [
    c.primary_identity_id,
    ...participants.map((p) => p.identity_id),
  ];
  let valid = identities.includes(actor.identityId);
  if (actor.verified) {
    const expected = await identityContact(db, w, actor.identityId);
    for (const id of identities)
      if ((await identityContact(db, w, id)) === expected) valid = true;
  }
  assert(valid, "CONVERSATION_NOT_FOUND", "Conversation unavailable.", 404);
  return {
    type: "contact",
    id: actor.identityId,
    name: "You",
    originTimezone: actor.originTimezone,
  };
}
export async function append(
  db: Sql,
  w: string,
  c: Conversation,
  author: { type: string; id: string; name?: string; originTimezone?: string; runId?: string },
  kind: string,
  body = "",
  data: Record<string, unknown> = {},
  audience = "public",
  supersedes: string | null = null,
  /** Phase 12: the channel it arrived on; otherwise the conversation's current one. */
  channel: string | null = null,
  /**
   * Phase 17 I2a (docs/IMPORT_STEP2.md): an imported part, from `importConversation` only. It keeps
   * its original time (`at`), and sets nothing off (decision 6): no link checks or lookups (it's
   * history, already sent), no workflow trigger and no delivery. Redaction still applies.
   */
  imported: { at: string } | null = null,
): Promise<Part> {
  // Phase 16 C7a: a teammate can't send a link to a domain the workspace blocks.
  if (author.type === "teammate" && !imported) await assertLinksAllowed(db, w, body, data.doc);
  // Phase 16 C6b: the workspace's redaction rules, applied as the text is stored (the original is never kept).
  const r = await workspaceRedactor(db, w);
  if (r.on) {
    body = r.text(body);
    const email = data.email as { subject?: unknown } | undefined;
    data = {
      ...data,
      ...(typeof data.subject === "string" ? { subject: r.text(data.subject) } : {}),
      ...(email && typeof email.subject === "string" ? { email: { ...email, subject: r.text(email.subject) } } : {}),
      ...(data.doc ? { doc: r.doc(data.doc) } : {}),
    };
  }
  const version = (
    await db.query<{ next_seq: string; updated_at: string }>(
      imported
        ? "UPDATE conversations SET next_seq=next_seq+1,updated_at=GREATEST($3::timestamptz,updated_at) WHERE workspace_id=$1 AND id=$2 RETURNING next_seq,$3::timestamptz AS updated_at"
        : "UPDATE conversations SET next_seq=next_seq+1,updated_at=GREATEST(clock_timestamp(),updated_at) WHERE workspace_id=$1 AND id=$2 RETURNING next_seq,updated_at",
      imported ? [w, c.id, imported.at] : [w, c.id],
    )
  ).rows[0];
  const id = crypto.randomUUID();
  const part = (
    await db.query<Part>(
      `INSERT INTO conversation_parts(workspace_id,id,conversation_id,seq,kind,author_type,author_id,audience,channel,body,data,supersedes_id,created_at,origin_timezone)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
      [
        w,
        id,
        c.id,
        version.next_seq,
        kind,
        author.type,
        author.id,
        audience,
        channel ?? c.current_channel ?? c.channel ?? "messenger",
        body,
        JSON.stringify({
          ...data,
          ...(author.type === "teammate" && author.name
            ? { authorName: author.name }
            : {}),
          // Phase 11: a workflow's change names it and its run (loop detection, the timeline).
          ...(author.type === "system" && author.id.startsWith("workflow:")
            ? { workflowName: author.name, workflowRun: author.runId }
            : {}),
        }),
        supersedes,
        version.updated_at,
        author.originTimezone ?? (author.type === "system" ? "UTC" : null),
      ],
    )
  ).rows[0];
  await db.query(
    "INSERT INTO outbox(workspace_id,id,kind,resource_id,payload) VALUES($1,$2,$3,$4,$5)",
    [
      w,
      id,
      "conversation",
      c.id,
      JSON.stringify({ conversationId: c.id, seq: version.next_seq }),
    ],
  );
  if (body)
    await db.query(
      "INSERT INTO conversation_search_documents(workspace_id,conversation_id,part_id,audience,document,revision) VALUES($1,$2,$3,$4,to_tsvector('simple',$5),$6)",
      [w, c.id, id, audience, body, version.next_seq],
    );
  c.next_seq = version.next_seq;
  if (imported) return part;
  // Phase 16 C7a: a customer's links, kept for the reputation lookup (`links.check`).
  if (author.type === "contact" && body) await noteLinks(db, w, c.id, id, findLinks(body).map((l) => l.url));
  // Phase 11: what this part triggers (a job per trigger a live workflow listens to).
  await workflowEvent(db, w, c, part);
  // Phase 12: a reply on a conversation whose current channel isn't the messenger is delivered.
  await queueDelivery(db, w, c, part);
  return part;
}
async function transition(
  db: Sql,
  w: string,
  c: Conversation,
  author: { type: string; id: string },
  state: string,
  detail: Record<string, unknown> = {},
) {
  if (c.status === state && state !== "snoozed") return;
  const part = await append(db, w, c, author, "state_change", "", {
    from: c.status,
    to: state,
    ...detail,
  });
  if (state === "closed")
    await db.query(
      "UPDATE conversation_cycles SET closed_at=$3,closed_seq=$4 WHERE workspace_id=$1 AND conversation_id=$2 AND closed_at IS NULL",
      [w, c.id, part.created_at, part.seq],
    );
  // Phase 13 O6b: whoever wrote in may be asked how it went.
  if (state === "closed") await (await import("./outbound-surveys")).enterOnClose(db, w, c);
  if (state === "open" && c.status === "closed")
    await db.query(
      "INSERT INTO conversation_cycles(workspace_id,conversation_id,opened_seq,opened_at) VALUES($1,$2,$3,$4)",
      [w, c.id, part.seq, part.created_at],
    );
  await db.query(
    "UPDATE conversations SET status=$3,snooze_until=CASE WHEN $3='snoozed' THEN snooze_until ELSE NULL END,snooze_unassign=CASE WHEN $3='snoozed' THEN snooze_unassign ELSE false END,snooze_timezone=CASE WHEN $3='snoozed' THEN snooze_timezone ELSE NULL END,snooze_version=snooze_version+1 WHERE workspace_id=$1 AND id=$2",
    [w, c.id, state],
  );
  c.status = state;
}
function views(c: Conversation, t: string, teams: string[]) {
  return [
    "all",
    c.status,
    ...(c.assigned === t ? ["mine"] : []),
    ...(!c.assigned ? ["unassigned"] : []),
    ...(c.priority ? ["priority"] : []),
    ...(c.team_id && teams.includes(c.team_id) ? ["team:" + c.team_id] : []),
  ];
}
export async function syncUnread(
  db: Sql,
  w: string,
  c: Conversation,
  markUnread: boolean | ReadonlySet<string> = false,
  readBy?: string,
) {
  const old = (
    await db.query<{ teammate_id: string; views: string[] }>(
      "SELECT teammate_id,views FROM conversation_unread WHERE workspace_id=$1 AND conversation_id=$2",
      [w, c.id],
    )
  ).rows;
  const agents = (
    await db.query<{ id: string; teams: string[] }>(
      "SELECT t.id,ARRAY(SELECT team_id FROM teammate_teams WHERE workspace_id=t.workspace_id AND teammate_id=t.id) AS teams FROM teammates t WHERE t.workspace_id=$1",
      [w],
    )
  ).rows;
  const deltas: { teammate: string; view: string; delta: number }[] = [];
  const desired: { teammate_id: string; views: string[] }[] = [];
  for (const t of agents) {
    const before = old.find((x) => x.teammate_id === t.id)?.views ?? [],
      mark =
        typeof markUnread === "boolean" ? markUnread : markUnread.has(t.id);
    const after =
      t.id === readBy
        ? []
        : mark || before.length
          ? views(c, t.id, t.teams)
          : [];
    for (const v of before)
      if (!after.includes(v))
        deltas.push({ teammate: t.id, view: v, delta: -1 });
    for (const v of after)
      if (!before.includes(v))
        deltas.push({ teammate: t.id, view: v, delta: 1 });
    if (after.length) desired.push({ teammate_id: t.id, views: after });
  }
  if (deltas.length) {
    await db.query(
      `INSERT INTO inbox_counters(workspace_id,teammate_id,view,count,version)
  SELECT $1,x.teammate,x.view,0,0 FROM jsonb_to_recordset($2::jsonb) AS x(teammate text,view text,delta int)
  ORDER BY x.teammate,x.view ON CONFLICT DO NOTHING`,
      [w, JSON.stringify(deltas)],
    );
    await db.query(
      `UPDATE inbox_counters c SET count=c.count+x.delta,version=c.version+1 FROM jsonb_to_recordset($2::jsonb) AS x(teammate text,view text,delta int) WHERE c.workspace_id=$1 AND c.teammate_id=x.teammate AND c.view=x.view`,
      [w, JSON.stringify(deltas)],
    );
    await db.query(
      "DELETE FROM conversation_unread WHERE workspace_id=$1 AND conversation_id=$2",
      [w, c.id],
    );
    if (desired.length)
      await db.query(
        "INSERT INTO conversation_unread(workspace_id,conversation_id,teammate_id,views) SELECT $1,$2,x.teammate_id,x.views FROM jsonb_to_recordset($3::jsonb) AS x(teammate_id text,views text[])",
        [w, c.id, JSON.stringify(desired)],
      );
  }
}

/**
 * Message content from a command: plain `text`, or a rich `doc` (teammates only) that is
 * validated, rebuilt from allowed content and flattened to the plain-text `body`. A document
 * without formatting is stored as plain text only.
 */
function messageContent(
  p: Command,
  actor: AnyActor,
): { text: string; doc?: RichDoc } {
  if (p.doc === undefined) {
    assert(
      typeof p.text === "string" &&
        p.text.trim().length > 0 &&
        p.text.length <= 5000,
      "INVALID_MESSAGE",
      "Write a message of up to 5,000 characters.",
    );
    return { text: p.text.trim() };
  }
  assert(
    actor.type === "teammate",
    "FORBIDDEN",
    "Formatted messages are for teammates.",
    403,
  );
  let doc: RichDoc;
  try {
    doc = normalizeDoc(p.doc);
  } catch (e) {
    if (e instanceof RichDocError)
      throw new DomainError(e.code, e.message, 400);
    throw e;
  }
  const text = plainText(doc);
  assert(text.length > 0, "INVALID_MESSAGE", "Write a message.");
  return isPlain(doc) ? { text } : { text, doc };
}
/** Records which images a sent part places, after `verifyInlineImages` accepted them. */
async function recordImages(db: Sql, w: string, partId: string, doc?: RichDoc) {
  const ids = doc ? imageIds(doc) : [];
  if (ids.length)
    await db.query(
      "INSERT INTO conversation_part_images(workspace_id,part_id,attachment_id) SELECT $1,$2,unnest($3::text[]) ON CONFLICT DO NOTHING",
      [w, partId, ids],
    );
}
/**
 * Resolves mentions in a message: refused in customer replies; in notes, labels are rewritten
 * from the directory and the text re-derived. Returns the teammates to notify.
 */
async function prepareMentions(
  db: Sql,
  w: string,
  content: { text: string; doc?: RichDoc },
  note: boolean,
) {
  if (!content.doc || !mentions(content.doc).length) return [];
  assert(
    note,
    "MENTION_IN_REPLY",
    "Mention teammates in an internal note, not in a reply the customer sees.",
  );
  const resolved = await resolveMentions(db, w, content.doc);
  content.doc = resolved.doc;
  content.text = plainText(resolved.doc);
  return resolved.recipients;
}
export async function command(
  db: Sql,
  w: string,
  actor: AnyActor,
  key: string,
  p: Command,
) {
  const scope =
    actor.type === "contact"
      ? "contact:" + actor.identityId
      : actor.type === "workflow"
        ? "workflow:" + actor.runId
        : "teammate:" + actor.principal;
  // P4a (docs/PEOPLE_STEP7.md): a blocked person is refused in the messenger and the portal; what
  // they send on another channel is kept, filed away (`fileAway`).
  const blocked = actor.type === "contact" && (p.action === "start" || p.action === "reply") && (await blockedIdentity(db, w, actor.identityId));
  if (blocked && actor.type === "contact" && (!actor.channel || actor.channel === "messenger"))
    throw new DomainError("CONTACT_BLOCKED", "You can't send messages here.", 403);
  const result = await once(db, w, scope, key, p, async () => {
    if (blocked && actor.type === "contact") return fileAway(db, w, actor, p);
    if (p.action === "start") {
      assert(
        actor.type === "contact",
        "FORBIDDEN",
        "Only a customer can start through this endpoint.",
        403,
      );
      assert(
        typeof p.text === "string" &&
          p.text.trim().length > 0 &&
          p.text.length <= 5000,
        "INVALID_MESSAGE",
        "Write a message of up to 5,000 characters.",
      );
      const brand = (
        await db.query<{ settings: Record<string, unknown> }>(
          "SELECT settings FROM brands WHERE workspace_id=$1 AND id=$2",
          [w, actor.brandId],
        )
      ).rows[0];
      assert(brand, "BRAND_NOT_FOUND", "Brand unavailable.", 404);
      assert(
        brand.settings.allowVisitors !== false || actor.verified === true,
        "VISITORS_DISABLED",
        "Sign in to your account to start a conversation.",
        403,
      );
      // Messenger M3: one open conversation at a time, when the brand's messenger says so.
      const rules = await inboundRules(
        db,
        w,
        brand.settings,
        actor.verified === true,
      );
      if (rules?.oneConversation) {
        const open = (
          await db.query<{ id: string }>(
            "SELECT id FROM conversations WHERE workspace_id=$1 AND primary_identity_id=$2 AND brand_id=$3 AND status<>'closed' AND merged_into_id IS NULL ORDER BY updated_at DESC LIMIT 1",
            [w, actor.identityId, actor.brandId],
          )
        ).rows[0];
        if (open)
          throw new DomainError(
            "CONVERSATION_OPEN",
            "You already have an open conversation. Continue it in Messages.",
            409,
            { conversationId: open.id },
          );
      }
      // "Search before contacting": a verified search (or an article read) is the proof.
      const help = p.helpContext ?? null;
      assert(
        !brand.settings.requireSearch || !!(help?.searched || help?.article),
        "HELP_SEARCH_REQUIRED",
        "Search the help center before starting a conversation.",
        409,
      );
      const id = crypto.randomUUID();
      const c = (
        await db.query<Conversation>(
          `INSERT INTO conversations(workspace_id,id,brand_id,primary_identity_id,token_hash,name,email,title,channel,current_channel,created_at,updated_at)
           VALUES($1,$2,$3,$4,'','Customer','',$5,$6,$6,now(),now()) RETURNING *`,
          [w, id, actor.brandId, actor.identityId, p.text.slice(0, 70), actor.channel ?? "messenger"],
        )
      ).rows[0];
      // The calendar in force now (brand, then workspace default; a new conversation has no
      // team yet) is pinned, so later edits to it do not change this conversation's metrics.
      const calendar = await resolveCalendar(db, w, { brandId: actor.brandId, channel: actor.channel ?? "messenger" });
      if (calendar.calendarId)
        await db.query(
          "UPDATE conversations SET calendar_id=$3,calendar_version=$4,origin_timezone=$5 WHERE workspace_id=$1 AND id=$2",
          [
            w,
            id,
            calendar.calendarId,
            calendar.version,
            actor.originTimezone ?? null,
          ],
        );
      const opened = await append(
        db,
        w,
        c,
        { type: "system", id: "relay" },
        "state_change",
        "",
        { from: null, to: "open" },
      );
      await db.query(
        "INSERT INTO conversation_cycles(workspace_id,conversation_id,opened_seq,opened_at) VALUES($1,$2,$3,$4)",
        [w, id, opened.seq, opened.created_at],
      );
      const first = await append(
        db,
        w,
        c,
        {
          type: "contact",
          id: actor.identityId,
          originTimezone: actor.originTimezone,
        },
        "customer_message",
        p.text.trim(),
        actor.channel && p.channelData ? p.channelData : {},
      );
      // The AI agent (phase 08) answers when it's on and no teammate has the conversation, and
      // (phase 11 W3) once no customer-facing workflow takes the first message.
      if (!(await workflowHolds(db, w, c.id, first.id)))
        await queueAiReply(db, w, c, first.id);
      // Assignments › General: the default assignee, once nothing else takes it.
      await queueDefaultAssignment(db, w, c.id);
      // Phase 10 K4: copilot's title and topic, once it reaches the team (the job waits for Zoe).
      {
        const { queueCopilotTriage } = await import("./copilot");
        await queueCopilotTriage(db, w, c.id, "arrived");
      }
      // For the teammate only: what the customer searched or read first (never delivered to them).
      if (help?.searched || help?.article)
        await append(
          db,
          w,
          c,
          { type: "system", id: "relay" },
          "system_event",
          "",
          {
            event: "help_context",
            ...(help.searched ? { searched: help.searched } : {}),
            ...(help.article ? { article: help.article } : {}),
            ...(help.feedback ? { feedback: help.feedback } : {}),
          },
          "internal",
        );
      await db.query(
        "UPDATE conversations SET last_contact_reply_at=updated_at WHERE workspace_id=$1 AND id=$2",
        [w, id],
      );
      await syncUnread(db, w, c, true);
      await syncSla(db, w, id);
      return { conversationId: id };
    }
    assert(p.conversationId, "CONVERSATION_REQUIRED", "Choose a conversation.");
    // Merges lock both roots in stable order to avoid inconsistent interleavings.
    if (p.action === "merge") {
      assert(
        actor.type === "teammate" && p.targetId,
        "FORBIDDEN",
        "Choose a target conversation.",
        403,
      );
      const roots = [
        await conversation(db, w, p.conversationId),
        await conversation(db, w, p.targetId),
      ].sort((a, b) => a.id.localeCompare(b.id));
      for (const root of roots) await conversation(db, w, root.id, true);
      const source = await conversation(db, w, p.conversationId, true),
        target = await conversation(db, w, p.targetId, true);
      const who = await access(db, w, source, actor, "conversations.manage");
      await access(db, w, target, actor, "conversations.manage");
      await assertMergeable(db, w, source);
      assert(
        source.visibility !== "internal" && target.visibility !== "internal",
        "INTERNAL_TICKET",
        "Back-office and tracker tickets cannot be merged.",
        409,
      );
      assert(
        source.id !== target.id,
        "ALREADY_MERGED",
        "These conversations already share a timeline.",
        409,
      );
      assert(
        source.brand_id === target.brand_id,
        "MERGE_CONTACT_MISMATCH",
        "Merge requires the same brand and primary contact.",
        409,
      );
      const people = [
        await identityContact(db, w, source.primary_identity_id),
        await identityContact(db, w, target.primary_identity_id),
      ];
      if (people[0] !== people[1]) {
        // Phase 16 C7a: different people's conversations merge only with the workspace's switch on,
        // and only when the merge says it knows (both people then see the whole conversation).
        const allowed = (
          await db.query<{ on: boolean }>("SELECT merge_across_people AS on FROM security_settings WHERE workspace_id=$1", [w])
        ).rows[0]?.on;
        assert(
          allowed,
          "MERGE_CONTACT_MISMATCH",
          "These conversations are with different people. A manager can allow such merges in Settings › Security › Data protection.",
          409,
        );
        assert(
          p.acrossPeople === true,
          "MERGE_ACROSS_PEOPLE",
          "These conversations are with different people. Merged, both become participants and each sees the whole conversation, the other's messages included. Confirm to merge.",
          409,
        );
        await recordAudit(db, w, "conversation.merged_across_people", { type: "conversation", id: target.id }, { from: source.id, contacts: people });
      }
      await append(db, w, source, who, "merge_marker", "", { into: target.id });
      await append(db, w, target, who, "merge_marker", "", { from: source.id });
      await db.query(
        "UPDATE conversations SET merged_into_id=$3,timeline_revision=timeline_revision+1 WHERE workspace_id=$1 AND id=$2",
        [w, source.id, target.id],
      );
      await db.query(
        "UPDATE conversations SET timeline_revision=timeline_revision+1 WHERE workspace_id=$1 AND id=$2",
        [w, target.id],
      );
      await db.query(
        "INSERT INTO conversation_participants(workspace_id,conversation_id,identity_id) SELECT $1,$2,identity_id FROM conversation_participants WHERE workspace_id=$1 AND conversation_id=$3 UNION SELECT $1,$2,$4 ON CONFLICT DO NOTHING",
        [w, target.id, source.id, source.primary_identity_id],
      );
      // Move per-agent unread state without double-counting either original timeline.
      const unread = (
        await db.query<{ teammate_id: string; views: string[] }>(
          "DELETE FROM conversation_unread WHERE workspace_id=$1 AND conversation_id=$2 RETURNING teammate_id,views",
          [w, source.id],
        )
      ).rows;
      const remove = unread.flatMap((row) =>
        row.views.map((view) => ({ teammate: row.teammate_id, view })),
      );
      if (remove.length)
        await db.query(
          "UPDATE inbox_counters c SET count=c.count-1,version=c.version+1 FROM jsonb_to_recordset($2::jsonb) AS x(teammate text,view text) WHERE c.workspace_id=$1 AND c.teammate_id=x.teammate AND c.view=x.view",
          [w, JSON.stringify(remove)],
        );
      if (unread.length)
        await syncUnread(
          db,
          w,
          target,
          new Set(unread.map((row) => row.teammate_id)),
        );
      await refreshCustomerUnread(db, w, [target.id]);
      await syncSla(db, w, target.id);
      // The merged-away conversation no longer counts toward its assignee's workload.
      await afterChange(db, w, source.id, {
        assigned: source.assigned,
        status: source.status,
        team_id: source.team_id,
      });
      return {
        conversationId: target.id,
        aliases: [source.id, target.id],
        reset: true,
      };
    }
    const c = await conversation(db, w, p.conversationId, true);
    // Who had it and in what state, so routing can react afterwards (phase 06).
    const before = {
      assigned: c.assigned,
      status: c.status,
      team_id: c.team_id,
    };
    const capability: Capability =
      p.action === "reply"
        ? "conversations.reply"
        : p.action === "note"
          ? "conversations.note"
          : p.action === "assign"
            ? "conversations.assign"
            : p.action === "read" || p.action === "ai_helped"
              ? "conversations.read"
              : "conversations.manage";
    const who = await access(db, w, c, actor, capability);
    if (p.action === "ai_helped") {
      // The customer says an AI answer helped: a confirmed resolution (phase 08 A3).
      assert(
        actor.type === "contact",
        "FORBIDDEN",
        "Only the customer can say an answer helped.",
        403,
      );
      return confirmAiHelped(db, w, c, String(p.partId ?? ""));
    }
    if (p.action === "reply" || p.action === "note") {
      assert(
        p.action !== "note" || actor.type !== "contact",
        "FORBIDDEN",
        "Customers cannot add internal notes.",
        403,
      );
      assert(
        p.action === "note" || c.visibility !== "internal",
        "INTERNAL_TICKET",
        "This ticket has no customer to reply to. Add an internal note instead.",
        409,
      );
      // Phase 12 E5: a teammate's template reply: its text and data come from the channel's adapter.
      let templated: { text: string; data: Record<string, unknown> } | null = null;
      if (p.template && p.action === "reply" && actor.type === "teammate") {
        const a = adapterOf(c.current_channel);
        assert(a.templateReply, "TEMPLATES_UNSUPPORTED", "This conversation's channel has no templates.", 400);
        templated = await a.templateReply!(db, w, c.id, p.template);
      }
      const content = templated ? { text: templated.text } : messageContent(p, actor);
      const mentioned = await prepareMentions(
        db,
        w,
        content,
        p.action === "note",
      );
      if (content.doc)
        await verifyInlineImages(
          db,
          w,
          c,
          who.id,
          imageIds(content.doc),
          p.action === "note" ? "internal" : "public",
        );
      // Messenger M3: replies to a closed conversation or ticket, when the messenger forbids them.
      // Phase 13 O2: an outbound chat starts closed; its first reply is never refused.
      const unansweredOutbound = !!c.outbound_message_id && !c.last_contact_reply_at;
      if (actor.type === "contact" && c.status === "closed" && !unansweredOutbound) {
        const settings = (
          await db.query<{ settings: Record<string, unknown> }>(
            "SELECT settings FROM brands WHERE workspace_id=$1 AND id=$2",
            [w, c.brand_id],
          )
        ).rows[0]?.settings;
        const rules = settings
          ? await inboundRules(db, w, settings, actor.verified === true)
          : null;
        if (rules) {
          const ticket = (
            await db.query(
              "SELECT 1 FROM tickets WHERE workspace_id=$1 AND conversation_id=$2",
              [w, c.id],
            )
          ).rows.length;
          assert(
            !(ticket
              ? rules.blockClosedTicketReplies
              : rules.blockClosedReplies),
            ticket ? "TICKET_CLOSED" : "CONVERSATION_CLOSED",
            ticket
              ? "This request is closed. Start a new conversation if you need more help."
              : "This conversation is closed. Start a new one if you need more help.",
            409,
          );
        }
      }
      if (actor.type === "contact" && c.status !== "open")
        await transition(db, w, c, who, "open");
      // Phase 11 W3: a workflow's message is its own kind: never a teammate's first response.
      const kind =
        p.action === "note"
          ? "internal_note"
          : actor.type === "contact"
            ? "customer_message"
            : actor.type === "workflow"
              ? "workflow_message"
              : "teammate_reply";
      const extra =
        kind === "workflow_message" && p.workflowData
          ? {
              ...(Array.isArray(p.workflowData.options)
                ? { options: p.workflowData.options.map(String).slice(0, 8) }
                : {}),
              ...(p.workflowData.replyTime !== undefined
                ? { replyTime: p.workflowData.replyTime, availability: p.workflowData.availability ?? null }
                : {}),
              // Phase 12 E4: a "Send an email" step's subject.
              ...(p.workflowData.email ? { email: { subject: String(p.workflowData.email.subject).slice(0, 200) } } : {}),
            }
          : {};
      // Phase 12: the customer's message moves the conversation to its channel (replies go
      // there), and a reply must fit what that channel takes. The formatted version is kept for
      // the inbox; a channel without formatting is sent the plain text.
      const arrived = actor.type === "contact" ? (actor.channel ?? "messenger") : null;
      if (arrived && arrived !== (c.current_channel ?? "messenger")) {
        await db.query("UPDATE conversations SET current_channel=$3 WHERE workspace_id=$1 AND id=$2", [w, c.id, arrived]);
        c.current_channel = arrived;
      }
      let copies: { cc: string[]; bcc: string[] } | null = null;
      if (kind !== "internal_note" && actor.type !== "contact") {
        const caps = capabilitiesOf(c.current_channel);
        assert(
          content.text.length <= caps.maxLength,
          "MESSAGE_TOO_LONG",
          `This conversation's channel takes messages of up to ${caps.maxLength.toLocaleString("en")} characters.`,
          400,
        );
        // Phase 12 E5: the channel's own rule on sending now (WhatsApp's closed window), said at once.
        const refusal = await adapterOf(c.current_channel).refuses?.(db, w, c.id, { kind, data: templated?.data ?? {}, author: actor.type === "teammate" ? "teammate" : "system" });
        assert(!refusal, "CHANNEL_REFUSES", refusal ?? "", 409);
        // Phase 12 E4: a teammate's reply can copy others in, where the channel can (email's Cc and Bcc).
        const e = (p.email ?? null) as { cc?: unknown; bcc?: unknown } | null;
        if (actor.type === "teammate" && e && (e.cc || e.bcc)) {
          assert(caps.copies, "COPIES_UNSUPPORTED", "This conversation's channel can't copy anyone in.", 400);
          const { copiesOf } = await import("./email-out");
          const cc = copiesOf(e.cc ?? []);
          const bcc = copiesOf(e.bcc ?? []);
          assert(cc && bcc, "INVALID_COPIES", "Copy in up to ten email addresses each in Cc and Bcc.", 400);
          if (cc.length || bcc.length) copies = { cc, bcc };
        }
      }
      const part = await append(
        db,
        w,
        c,
        who,
        kind,
        content.text,
        {
          ...(actor.type === "teammate" && /^[0-9a-f-]{36}$/i.test(key)
            ? { clientMutationId: key }
            : {}),
          ...(content.doc ? { doc: content.doc } : {}),
          ...extra,
          ...(copies ? { email: copies } : {}),
          ...(templated ? templated.data : {}),
          ...(arrived && actor.type === "contact" && actor.channel && p.channelData ? p.channelData : {}),
        },
        p.action === "note" ? "internal" : "public",
        null,
        arrived,
      );
      await recordImages(db, w, part.id, content.doc);
      if (mentioned.length)
        await recordMentions(
          db,
          w,
          c.id,
          part,
          who.id,
          mentioned,
          content.doc!,
        );
      // Sending consumes the author's draft for this mode, in the same transaction.
      if (actor.type === "teammate")
        await db.query(
          "DELETE FROM conversation_drafts WHERE workspace_id=$1 AND conversation_id=$2 AND teammate_id=$3 AND mode=$4",
          [w, c.id, who.id, p.action],
        );
      if (kind === "customer_message") {
        await db.query(
          "UPDATE conversations SET last_contact_reply_at=$3 WHERE workspace_id=$1 AND id=$2",
          [w, c.id, part.created_at],
        );
        // Zoe waits while a workflow is waiting for this answer, or may still take it (W3).
        if (!(await workflowHolds(db, w, c.id, part.id)))
          await queueAiReply(db, w, c, part.id);
        // Assignments › General: a conversation's first customer message (one started another way,
        // such as by a teammate, gets its first here) may go to the default assignee.
        await queueDefaultAssignment(db, w, c.id, part.id);
        // Phase 10 K4: copilot's title and topic, if it hasn't given them yet.
        {
          const { queueCopilotTriage } = await import("./copilot");
          await queueCopilotTriage(db, w, c.id, "arrived");
        }
      }
      // The customer is told of a workflow's message as of a reply (unread, notifications).
      if (kind === "workflow_message") await customerReply(db, w, c, part.seq);
      let metricsJobId: string | undefined;
      if (kind === "teammate_reply") {
        // A teammate has picked up a conversation the AI agent handed over while the team was
        // away (phase 08 A2a): it's with the team now.
        await db.query(
          "UPDATE conversations SET last_teammate_reply_at=$3,first_response_ms=COALESCE(first_response_ms,(extract(epoch from ($3::timestamptz-created_at))*1000)::bigint),ai_state=CASE WHEN ai_state='needs_input' THEN 'escalated' ELSE ai_state END WHERE workspace_id=$1 AND id=$2",
          [w, c.id, part.created_at],
        );
        await customerReply(db, w, c, part.seq);
        // Assignments › General: replying to a conversation nobody is assigned may make it yours.
        if (actor.type === "teammate") await selfAssignOnReply(db, w, c, who);
        if (c.first_response_ms === null)
          metricsJobId = await enqueueJob(
            db,
            w,
            "conversation.metrics",
            { conversationId: c.id },
            { teammateId: who.id },
          );
        // Phase 10 K2 (decision 6): copilot helped with this reply. Kept beside the part, never in
        // its data, which customers' channels carry.
        if (actor.type === "teammate" && p.copilot?.capability === "suggest")
          await db.query(
            "INSERT INTO copilot_uses(workspace_id,part_id,conversation_id,teammate_id,capability,edited) VALUES($1,$2,$3,$4,'suggest',$5)",
            [w, part.id, c.id, who.id, p.copilot.edited === true],
          );
        // K3 (decision 3): sent as copilot's translation, the teammate's original is kept beside it,
        // internal only, with the workspace's redaction rules applied as it's stored.
        if (
          actor.type === "teammate" &&
          p.copilot?.capability === "translate" &&
          typeof p.copilot.original === "string" &&
          p.copilot.original.trim() &&
          p.copilot.original.length <= 5000 &&
          typeof p.copilot.language === "string" &&
          /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(p.copilot.language)
        ) {
          const r = await workspaceRedactor(db, w);
          const original = p.copilot.original.trim();
          await db.query(
            "INSERT INTO copilot_uses(workspace_id,part_id,conversation_id,teammate_id,capability,edited,original,language) VALUES($1,$2,$3,$4,'translate',$5,$6,$7)",
            [w, part.id, c.id, who.id, p.copilot.edited === true, r.on ? r.text(original) : original, p.copilot.language],
          );
        }
      }
      await syncUnread(
        db,
        w,
        c,
        kind === "customer_message",
        actor.type === "teammate" ? who.id : undefined,
      );
      // Replies start and stop response clocks; notes change nothing. A customer's reply can
      // reopen a closed conversation, which may send it back through its team's routing.
      if (p.action === "reply") {
        // A customer replying to an "away and reassign replies" teammate's conversation hands it on.
        if (actor.type === "contact") await handOffIfAway(db, w, c.id);
        // Phase 13 O2: a reply to an outbound chat, in its ledger.
        if (actor.type === "contact" && c.outbound_message_id) {
          const { outboundReplied } = await import("./outbound");
          await outboundReplied(db, w, c.id);
        }
        await syncSla(db, w, c.id);
        await afterChange(db, w, c.id, before);
      }
      return {
        conversationId: c.id,
        partId: part.id,
        ...(metricsJobId ? { metricsJobId } : {}),
      };
    }
    if (p.action === "read") {
      assert(
        actor.type === "teammate",
        "FORBIDDEN",
        "Use the customer session read endpoint.",
        403,
      );
      // Phase 10 K2: where this teammate had read to, and how many messages and notes are new since
      // (copilot's catch-up is offered from it). Null when they had never opened it.
      const before = (
        await db.query<{ read_seq: string }>(
          "SELECT read_seq FROM conversation_reads WHERE workspace_id=$1 AND conversation_id=$2 AND teammate_id=$3",
          [w, c.id, who.id],
        )
      ).rows[0];
      const previousSeq = before ? Number(before.read_seq) : null;
      const newSince =
        previousSeq === null
          ? 0
          : Number(
              (
                await db.query<{ n: number }>(
                  `SELECT count(*)::int AS n FROM conversation_parts WHERE workspace_id=$1 AND conversation_id=$2 AND seq>$3
                     AND ((audience='public' AND kind IN ('customer_message','teammate_reply','ai_reply','workflow_message')) OR kind='internal_note')
                     AND NOT (author_type='teammate' AND author_id=$4)`,
                  [w, c.id, previousSeq, who.id],
                )
              ).rows[0].n,
            );
      await db.query(
        "INSERT INTO conversation_reads(workspace_id,conversation_id,teammate_id,read_seq) VALUES($1,$2,$3,$4) ON CONFLICT(workspace_id,conversation_id,teammate_id) DO UPDATE SET read_seq=GREATEST(conversation_reads.read_seq,EXCLUDED.read_seq)",
        [w, c.id, who.id, c.next_seq],
      );
      await syncUnread(db, w, c, false, who.id);
      return { ok: true, previousSeq, newSince };
    }
    assert(
      actor.type === "teammate" ||
        actor.type === "workflow" ||
        p.action === "rating",
      "FORBIDDEN",
      "This action requires a teammate.",
      403,
    );
    if (["close", "reopen", "wake", "snooze"].includes(p.action)) {
      let detail: Record<string, unknown> = {};
      if (p.action === "snooze") {
        // Presets resolve on the server in the teammate's timezone; the client never sends a
        // computed instant for them. A custom wakeAt must carry an explicit offset.
        const wake = resolveWake(p);
        assert(
          p.unassignOnWake === undefined ||
            typeof p.unassignOnWake === "boolean",
          "INVALID_SNOOZE",
          "Choose whether waking unassigns.",
        );
        await db.query(
          "UPDATE conversations SET snooze_until=$3,snooze_unassign=$4,snooze_timezone=$5 WHERE workspace_id=$1 AND id=$2",
          [
            w,
            c.id,
            wake.wakeAt.toISOString(),
            p.unassignOnWake === true,
            wake.timeZone,
          ],
        );
        detail = {
          until: wake.wakeAt.toISOString(),
          timezone: wake.timeZone,
          ...(p.preset ? { preset: p.preset } : {}),
          ...(p.unassignOnWake ? { unassignOnWake: true } : {}),
        };
      }
      if (p.action === "wake" && p.expectedVersion !== undefined)
        assert(
          Number(c.snooze_version) === p.expectedVersion,
          "STALE_TIMER",
          "This wake timer has been replaced.",
          409,
        );
      if (p.action === "close") await assertClosable(db, w, c);
      await transition(
        db,
        w,
        c,
        who,
        p.action === "close"
          ? "closed"
          : p.action === "snooze"
            ? "snoozed"
            : "open",
        detail,
      );
    } else if (p.action === "priority") {
      assert(
        typeof p.value === "boolean",
        "INVALID_PRIORITY",
        "Priority must be true or false.",
      );
      await append(db, w, c, who, "priority_change", "", {
        before: c.priority,
        after: p.value,
      });
      await db.query(
        "UPDATE conversations SET priority=$3 WHERE workspace_id=$1 AND id=$2",
        [w, c.id, p.value],
      );
      c.priority = p.value;
    } else if (p.action === "assign") {
      if (p.teammateId)
        assert(
          (
            await db.query(
              "SELECT id FROM teammates WHERE workspace_id=$1 AND id=$2",
              [w, p.teammateId],
            )
          ).rows.length,
          "INVALID_ASSIGNEE",
          "Teammate unavailable.",
          404,
        );
      if (p.teamId)
        assert(
          (
            await db.query(
              "SELECT id FROM teams WHERE workspace_id=$1 AND id=$2",
              [w, p.teamId],
            )
          ).rows.length,
          "INVALID_TEAM",
          "Team unavailable.",
          404,
        );
      if (p.teammateId && !c.assigned)
        await append(db, w, c, who, "system_event", "", {
          event: "human_joined",
          teammateId: p.teammateId,
        });
      await append(
        db,
        w,
        c,
        who,
        "assignment_change",
        "",
        {
          before: { teammate: c.assigned, team: c.team_id },
          after: { teammate: p.teammateId ?? "", team: p.teamId ?? null },
        },
        "internal",
      );
      await db.query(
        "UPDATE conversations SET assigned=$3,team_id=$4 WHERE workspace_id=$1 AND id=$2",
        [w, c.id, p.teammateId ?? "", p.teamId ?? null],
      );
      const moved = c.assigned !== (p.teammateId ?? "") || c.team_id !== (p.teamId ?? null);
      c.assigned = p.teammateId ?? "";
      c.team_id = p.teamId ?? null;
      // Phase 10 K2: copilot summarizes it for whoever takes it over (not for taking it yourself).
      if (moved && (c.assigned || c.team_id) && !(actor.type === "teammate" && c.assigned === who.id)) {
        const { queueCopilotSummary } = await import("./copilot");
        await queueCopilotSummary(db, w, c.id, "reassigned", actor.type === "teammate" ? { teammateId: who.id } : {});
      }
    } else if (
      p.action === "participant_add" ||
      p.action === "participant_remove"
    ) {
      assert(p.participantId, "INVALID_PARTICIPANT", "Choose a participant.");
      assert(
        c.visibility !== "internal",
        "INTERNAL_TICKET",
        "Customers cannot be added to back-office or tracker tickets.",
        409,
      );
      await identityContact(db, w, p.participantId);
      if (p.action === "participant_add")
        await db.query(
          "INSERT INTO conversation_participants(workspace_id,conversation_id,identity_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
          [w, c.id, p.participantId],
        );
      else
        await db.query(
          "DELETE FROM conversation_participants WHERE workspace_id=$1 AND conversation_id=$2 AND identity_id=$3",
          [w, c.id, p.participantId],
        );
      await append(
        db,
        w,
        c,
        who,
        "participant_change",
        "",
        { action: p.action, identityId: p.participantId },
        "internal",
      );
      await refreshCustomerUnread(db, w, [c.id]);
    } else if (p.action === "edit" || p.action === "delete") {
      const part = (
        await db.query<Part>(
          "SELECT * FROM conversation_parts WHERE workspace_id=$1 AND id=$2",
          [w, p.partId],
        )
      ).rows[0];
      assert(
        part &&
          ["internal_note", "teammate_reply"].includes(part.kind) &&
          (await conversation(db, w, part.conversation_id)).id === c.id,
        "EDIT_NOT_ALLOWED",
        "Only notes and teammate replies in this timeline can be superseded.",
      );
      if (p.action === "delete")
        await authorize(
          db,
          w,
          actor.type === "teammate" ? actor.principal : "",
          part.kind === "internal_note"
            ? "conversations.delete_note"
            : "conversations.delete_reply",
        );
      assert(
        !(
          await db.query(
            "SELECT id FROM conversation_parts WHERE workspace_id=$1 AND supersedes_id=$2",
            [w, p.partId],
          )
        ).rows.length,
        "EDIT_CONFLICT",
        "This part has a newer version.",
        409,
      );
      const content: { text: string; doc?: RichDoc } =
        p.action === "delete" ? { text: "" } : messageContent(p, actor);
      const mentioned = await prepareMentions(
        db,
        w,
        content,
        part.kind === "internal_note",
      );
      if (content.doc)
        await verifyInlineImages(
          db,
          w,
          c,
          who.id,
          imageIds(content.doc),
          part.audience === "internal" ? "internal" : "public",
        );
      const replacement = await append(
        db,
        w,
        c,
        who,
        part.kind,
        content.text,
        {
          deleted: p.action === "delete",
          ...(content.doc ? { doc: content.doc } : {}),
        },
        part.audience,
        part.id,
      );
      await recordImages(db, w, replacement.id, content.doc);
      // Phase 16 C1: a deleted reply or note is audited (who, which part, which conversation).
      if (p.action === "delete") await recordAudit(db, w, "conversation.part_deleted", { type: "conversation", id: c.id }, { partId: part.id, kind: part.kind });
      if (mentioned.length)
        await recordMentions(
          db,
          w,
          c.id,
          { id: replacement.id, supersedes_id: part.id },
          who.id,
          mentioned,
          content.doc!,
        );
      await db.query(
        "DELETE FROM conversation_search_documents WHERE workspace_id=$1 AND part_id=$2",
        [w, part.id],
      );
    } else if (p.action === "title") {
      assert(
        p.title && p.title.length <= 200,
        "INVALID_TITLE",
        "Enter a title of up to 200 characters.",
      );
      // Phase 10 K4: changing a title copilot gave is recorded as a correction.
      if (actor.type === "teammate") {
        const { recordCopilotCorrection } = await import("./copilot");
        await recordCopilotCorrection(db, w, c, who.id, { title: p.title });
      }
      await append(
        db,
        w,
        c,
        who,
        "attribute_change",
        "",
        { attribute: "title", before: c.title, after: p.title },
        "internal",
      );
      await db.query(
        "UPDATE conversations SET title=$3,title_source='human' WHERE workspace_id=$1 AND id=$2",
        [w, c.id, p.title],
      );
    } else if (p.action === "tag_add" || p.action === "tag_remove") {
      const tag = p.tagId
        ? (
            await db.query<{ archived: boolean }>(
              "SELECT archived_at IS NOT NULL AS archived FROM tags WHERE workspace_id=$1 AND id=$2",
              [w, p.tagId],
            )
          ).rows[0]
        : undefined;
      assert(tag, "TAG_NOT_FOUND", "Tag unavailable.", 404);
      // An archived tag stays where it is and can be removed, but isn't added again.
      assert(
        p.action === "tag_remove" || !tag.archived,
        "TAG_ARCHIVED",
        "This tag is archived. Restore it in Settings to use it again.",
        409,
      );
      if (p.action === "tag_add")
        await db.query(
          "INSERT INTO conversation_tags(workspace_id,conversation_id,tag_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
          [w, c.id, p.tagId],
        );
      else
        await db.query(
          "DELETE FROM conversation_tags WHERE workspace_id=$1 AND conversation_id=$2 AND tag_id=$3",
          [w, c.id, p.tagId],
        );
      await append(
        db,
        w,
        c,
        who,
        "tag_change",
        "",
        { action: p.action, tagId: p.tagId },
        "internal",
      );
    } else if (p.action === "topics") {
      assert(
        Array.isArray(p.value) &&
          p.value.length <= 20 &&
          p.value.every(
            (x) => typeof x === "string" && x.length > 0 && x.length <= 100,
          ),
        "INVALID_TOPICS",
        "Choose up to 20 topic labels.",
      );
      const values = [...new Set(p.value)].sort();
      // Phase 10 K4: taking off the topic copilot gave is recorded as a correction.
      if (actor.type === "teammate") {
        const { recordCopilotCorrection } = await import("./copilot");
        await recordCopilotCorrection(db, w, c, who.id, { topics: values });
      }
      await append(
        db,
        w,
        c,
        who,
        "attribute_change",
        "",
        { attribute: "topics", before: c.topics, after: values },
        "internal",
      );
      await db.query(
        "UPDATE conversations SET topics=$3 WHERE workspace_id=$1 AND id=$2",
        [w, c.id, values],
      );
    } else if (p.action === "attribute_set") {
      const definition = (
        await db.query<{
          value_type: string;
          options: string[] | null;
          archived_at: string | null;
          name: string;
          inbox_writes: boolean;
        }>(
          "SELECT value_type,options,archived_at,name,inbox_writes FROM attribute_definitions WHERE workspace_id=$1 AND id=$2 AND owner_type='conversation'",
          [w, p.attributeId],
        )
      ).rows[0];
      assert(
        definition && !definition.archived_at,
        "ATTRIBUTE_NOT_FOUND",
        "Active conversation attribute unavailable.",
        404,
      );
      // P4b1: a teammate (the inbox, or the API acting as one) only where the inbox may write; a
      // workflow is the workspace's own automation and isn't bound (decision 26).
      assert(
        actor.type !== "teammate" || definition.inbox_writes,
        "ATTRIBUTE_PROTECTED",
        `${definition.name} is protected: the inbox can't change it.`,
        400,
      );
      await assertFieldAllowed(db, w, c, p.attributeId!);
      const value = p.value,
        kind = definition.value_type;
      const valid =
        value === null ||
        (kind === "string" &&
          typeof value === "string" &&
          value.length <= 10000) ||
        (kind === "integer" && Number.isSafeInteger(value)) ||
        (kind === "float" &&
          typeof value === "number" &&
          Number.isFinite(value)) ||
        (kind === "boolean" && typeof value === "boolean") ||
        (kind === "date" &&
          typeof value === "string" &&
          /^\d{4}-\d{2}-\d{2}$/.test(value) &&
          Number.isFinite(Date.parse(value)) &&
          new Date(value).toISOString().slice(0, 10) === value) ||
        (kind === "options" &&
          Array.isArray(value) &&
          value.length <= 100 &&
          value.every(
            (x) => typeof x === "string" && definition.options?.includes(x),
          )) ||
        (kind === "teammate" &&
          typeof value === "string" &&
          value.length <= 128);
      assert(
        valid,
        "ATTRIBUTE_TYPE",
        "Value does not match the attribute definition.",
      );
      // P4b2: a teammate attribute names a current teammate when it's set (decision 23).
      if (kind === "teammate" && value !== null)
        await currentTeammate(db, w, definition.name, value as string, "value");
      const before =
        (c.attributes as Record<string, unknown>)[p.attributeId!] ?? null;
      await append(
        db,
        w,
        c,
        who,
        "attribute_change",
        "",
        { attributeId: p.attributeId, before, after: value },
        "internal",
      );
      await db.query(
        "DELETE FROM conversation_attribute_values WHERE workspace_id=$1 AND conversation_id=$2 AND attribute_id=$3",
        [w, c.id, p.attributeId],
      );
      if (value !== null)
        await db.query(
          "INSERT INTO conversation_attribute_values(workspace_id,conversation_id,attribute_id,string_value,integer_value,float_value,boolean_value,date_value,option_values,origin_timezone) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
          [
            w,
            c.id,
            p.attributeId,
            kind === "string" || kind === "teammate" ? value : null,
            kind === "integer" ? value : null,
            kind === "float" ? value : null,
            kind === "boolean" ? value : null,
            kind === "date" ? value : null,
            kind === "options" ? [...new Set(value as string[])].sort() : null,
            actor.originTimezone ?? null,
          ],
        );
      if (value === null)
        await db.query(
          "UPDATE conversations SET attributes=attributes-$3 WHERE workspace_id=$1 AND id=$2",
          [w, c.id, p.attributeId],
        );
      else
        await db.query(
          "UPDATE conversations SET attributes=attributes||jsonb_build_object($3::text,$4::jsonb) WHERE workspace_id=$1 AND id=$2",
          [w, c.id, p.attributeId, JSON.stringify(value)],
        );
    } else if (p.action === "rating") {
      assert(
        Number.isInteger(p.value) &&
          Number(p.value) >= 1 &&
          Number(p.value) <= 5,
        "INVALID_RATING",
        "Choose a rating from 1 to 5.",
      );
      await append(db, w, c, who, "rating", "", { value: p.value });
      await db.query(
        "UPDATE conversations SET rating=$3 WHERE workspace_id=$1 AND id=$2",
        [w, c.id, p.value],
      );
    } else if (p.action === "ticket") {
      await convertToTicket(db, w, c, who, p, append);
    } else if (p.action === "ticket_state") {
      await setTicketState(db, w, c, who, p, append);
    } else if (p.action === "ticket_type") {
      await changeTicketType(db, w, c, who, p, append);
    } else if (p.action === "ticket_link") {
      await linkToTracker(db, w, c, who, p);
    } else if (p.action === "ticket_unlink") {
      await unlinkFromTracker(db, w, c, who, p);
    } else assert(false, "UNKNOWN_COMMAND", "Unsupported conversation action.");
    await syncUnread(db, w, c);
    // SLA clocks follow replies, state, priority, tags, team and ticket changes; recomputing
    // from the timeline is safe after any command.
    if (!["read", "note", "rating"].includes(p.action))
      await syncSla(db, w, c.id);
    // Arrivals in a team inbox are routed; a teammate whose workload dropped may get queued work.
    if (!["read", "note", "rating"].includes(p.action))
      await afterChange(db, w, c.id, before);
    // Limits bind automatic assignment only: assigning by hand beyond one is allowed, with a warning.
    const warning =
      p.action === "assign" &&
      p.teammateId &&
      (await overLimit(db, w, p.teammateId))
        ? { overLimit: true }
        : {};
    return { conversationId: c.id, ...warning };
  });
  // Phase 16 C7a: with the switch on, a messenger lead whose email is exactly one user's joins that
  // user. The device stays unverified, so it still sees only its own conversations.
  if (actor.type === "contact" && !actor.verified && !actor.channel && (p.action === "start" || p.action === "reply")) await mergeLeadByEmail(db, w, actor.identityId);
  return result;
}

export async function timeline(
  db: Sql,
  w: string,
  id: string,
  actor: Actor,
  after?: { revision: string; positions: Record<string, string> },
): Promise<{
  conversation: Conversation;
  parts: Part[];
  positions: Record<string, string>;
  hasMore: boolean;
  reset: boolean;
}> {
  const c = await conversation(db, w, id);
  await access(db, w, c, actor);
  const reset =
    !after ||
    String(after.revision) !== c.id + ":" + String(c.timeline_revision);
  const positions = reset ? {} : { ...after.positions };
  const scanned = (
    await db.query<Part>(
      `WITH RECURSIVE family AS (SELECT id FROM conversations WHERE workspace_id=$1 AND id=$2 UNION ALL SELECT c.id FROM conversations c JOIN family f ON c.merged_into_id=f.id WHERE c.workspace_id=$1)
 SELECT p.*,a.audience AS attachment_audience FROM conversation_parts p JOIN family f ON p.conversation_id=f.id
 LEFT JOIN attachments a ON p.kind='attachment' AND a.workspace_id=p.workspace_id AND a.id=p.data->>'attachmentId'
 WHERE p.workspace_id=$1 AND p.seq>COALESCE(($3::jsonb->>p.conversation_id)::bigint,0) ORDER BY p.created_at,p.conversation_id,p.seq LIMIT 200`,
      [w, c.id, JSON.stringify(positions)],
    )
  ).rows;
  for (const p of scanned) positions[p.conversation_id] = String(p.seq);
  return {
    conversation: c,
    parts: scanned.filter(
      (p) => actor.type === "teammate" || customerVisiblePart(p),
    ),
    positions,
    hasMore: scanned.length === 200,
    reset,
  };
}

/** Upper bounds (exclusive) on seq per family member, for reading history backwards. */
export type OlderBounds = Record<string, string>;
/**
 * Reads up to `limit` parts below `bounds`, newest first per member, then orders them by the
 * shared timeline key. Returns them oldest first with the new bounds and whether more exist.
 * Bounds are per-member seq values, so parts are never skipped or repeated even when
 * created_at and seq disagree across concurrent writers.
 */
async function partsBefore(
  db: Sql,
  w: string,
  c: Conversation,
  actor: Actor,
  bounds: OlderBounds,
  limit: number,
) {
  const rows = (
    await db.query<Part>(
      `WITH RECURSIVE family AS (SELECT id FROM conversations WHERE workspace_id=$1 AND id=$2 UNION ALL SELECT c.id FROM conversations c JOIN family f ON c.merged_into_id=f.id WHERE c.workspace_id=$1)
      SELECT p.*,a.audience AS attachment_audience FROM family f CROSS JOIN LATERAL (
        SELECT * FROM conversation_parts p WHERE p.workspace_id=$1 AND p.conversation_id=f.id
        AND p.seq<COALESCE(($3::jsonb->>f.id)::bigint,9223372036854775807) ORDER BY p.seq DESC LIMIT $4) p
      LEFT JOIN attachments a ON p.kind='attachment' AND a.workspace_id=p.workspace_id AND a.id=p.data->>'attachmentId'
      ORDER BY p.created_at DESC,p.conversation_id DESC,p.seq DESC`,
      [w, c.id, JSON.stringify(bounds), limit + 1],
    )
  ).rows;
  const taken = rows.slice(0, limit),
    next = { ...bounds };
  for (const p of taken)
    if (
      !next[p.conversation_id] ||
      BigInt(p.seq) < BigInt(next[p.conversation_id])
    )
      next[p.conversation_id] = String(p.seq);
  return {
    parts: taken
      .reverse()
      .filter((p) => actor.type === "teammate" || customerVisiblePart(p)),
    bounds: next,
    hasOlder: rows.length > limit,
  };
}
/**
 * First screen of a conversation: its newest `limit` parts, plus forward positions that start
 * exactly after them (for live replay) and bounds for reading older history. Positions are read
 * first and the window is capped at them, so a part committed in between is replayed, not lost.
 */
export async function recentTimeline(
  db: Sql,
  w: string,
  id: string,
  actor: Actor,
  limit = 50,
) {
  const c = await conversation(db, w, id);
  await access(db, w, c, actor);
  const positions: Record<string, string> = {};
  for (const r of (
    await db.query<{ conversation_id: string; seq: string }>(
      `WITH RECURSIVE family AS (SELECT id FROM conversations WHERE workspace_id=$1 AND id=$2 UNION ALL SELECT c.id FROM conversations c JOIN family f ON c.merged_into_id=f.id WHERE c.workspace_id=$1)
      SELECT f.id AS conversation_id,(SELECT max(seq) FROM conversation_parts p WHERE p.workspace_id=$1 AND p.conversation_id=f.id)::text AS seq FROM family f`,
      [w, c.id],
    )
  ).rows)
    if (r.seq) positions[r.conversation_id] = r.seq;
  const upper = Object.fromEntries(
    Object.entries(positions).map(([k, v]) => [
      k,
      String(BigInt(v) + BigInt(1)),
    ]),
  );
  const page = await partsBefore(db, w, c, actor, upper, limit);
  return {
    conversation: c,
    parts: page.parts,
    positions,
    revision: c.id + ":" + String(c.timeline_revision),
    older: page.hasOlder ? page.bounds : null,
  };
}
/** One page of history older than `bounds`, for a teammate scrolling back. */
export async function olderTimeline(
  db: Sql,
  w: string,
  id: string,
  actor: Actor,
  bounds: OlderBounds,
  limit = 100,
) {
  const c = await conversation(db, w, id);
  await access(db, w, c, actor);
  const page = await partsBefore(db, w, c, actor, bounds, limit);
  return {
    conversation: c,
    parts: page.parts,
    revision: c.id + ":" + String(c.timeline_revision),
    older: page.hasOlder ? page.bounds : null,
  };
}

export async function publishAttachment(
  db: Sql,
  w: string,
  jobId: string,
  id: string,
  conversationId: string,
  author: { type: string; id: string },
  metadata: Record<string, unknown>,
  audience: "customer_visible" | "internal" = "internal",
) {
  return once(
    db,
    w,
    "job.attachment",
    jobId,
    { id, conversationId },
    async () => {
      const c = await conversation(db, w, conversationId, true);
      const part = await append(
        db,
        w,
        c,
        author,
        "attachment",
        "",
        {
          attachmentId: id,
          ...metadata,
        },
        audience === "internal" ? "internal" : "public",
      );
      if (audience === "customer_visible")
        await syncUnread(
          db,
          w,
          c,
          author.type === "contact",
          author.type === "teammate" ? author.id : undefined,
        );
      if (audience === "customer_visible" && author.type === "teammate")
        await customerReply(db, w, c, part.seq);
      return { partId: part.id };
    },
  );
}

export async function wakeConversation(
  db: Sql,
  w: string,
  id: string,
  version: string,
) {
  const c = await conversation(db, w, id, true);
  if (
    c.id !== id ||
    c.status !== "snoozed" ||
    // Compare as text: the production driver returns bigint as a string, PGlite as a number.
    String(c.snooze_version) !== String(version) ||
    !c.snooze_until ||
    new Date(c.snooze_until as string).getTime() > Date.now()
  )
    return { woke: false };
  // Read before the transition, which clears it. The version check above rejects a stale timer.
  const unassign = c.snooze_unassign === true && !!c.assigned;
  await transition(db, w, c, { type: "system", id: "snooze-clock" }, "open", {
    woke: true,
  });
  if (unassign) {
    await append(
      db,
      w,
      c,
      { type: "system", id: "snooze-clock" },
      "assignment_change",
      "",
      {
        before: { teammate: c.assigned, team: c.team_id },
        after: { teammate: "", team: c.team_id },
        reason: "snooze_wake",
      },
      "internal",
    );
    await db.query(
      "UPDATE conversations SET assigned='' WHERE workspace_id=$1 AND id=$2",
      [w, c.id],
    );
    c.assigned = "";
  }
  await syncUnread(db, w, c);
  await syncSla(db, w, c.id);
  await afterChange(db, w, c.id, {
    assigned: unassign ? "" : c.assigned,
    status: "snoozed",
    team_id: c.team_id,
  });
  return { woke: true };
}

/** Whether the person behind an identity (the contact it maps to, after merges) is blocked (P4a). */
export async function blockedIdentity(db: Sql, w: string, identityId: string) {
  const r = (
    await db.query<{ blocked: boolean }>(
      `WITH RECURSIVE up AS (
         SELECT k.id,k.merged_into_contact_id,k.blocked_at,0 AS d FROM identity_contact_mappings m JOIN contacts k ON k.workspace_id=m.workspace_id AND k.id=m.contact_id
         WHERE m.workspace_id=$1 AND m.identity_id=$2
         UNION ALL SELECT k.id,k.merged_into_contact_id,k.blocked_at,u.d+1 FROM contacts k JOIN up u ON k.id=u.merged_into_contact_id WHERE k.workspace_id=$1 AND u.d<32
       ) SELECT blocked_at IS NOT NULL AS blocked FROM up WHERE merged_into_contact_id IS NULL LIMIT 1`,
      [w, identityId],
    )
  ).rows[0];
  return r?.blocked === true;
}

/**
 * A blocked person's message on a channel other than the messenger (P4a): kept, in a conversation
 * filed away. A new one is made closed; an existing one isn't reopened. Nothing else happens — no
 * workflow (it ignores a filed-away conversation), no Zoe, no SLA clock, no routing, nothing
 * unread for teammates — and a note says why.
 */
async function fileAway(db: Sql, w: string, actor: Extract<Actor, { type: "contact" }>, p: Command) {
  assert(typeof p.text === "string" && p.text.trim().length > 0 && p.text.length <= 5000, "INVALID_MESSAGE", "Write a message of up to 5,000 characters.");
  let c: Conversation;
  if (p.action === "start") {
    c = (
      await db.query<Conversation>(
        `INSERT INTO conversations(workspace_id,id,brand_id,primary_identity_id,token_hash,name,email,title,channel,current_channel,status,filed_away_at,created_at,updated_at)
         VALUES($1,$2,$3,$4,'','Customer','',$5,$6,$6,'closed',now(),now(),now()) RETURNING *`,
        [w, crypto.randomUUID(), actor.brandId, actor.identityId, p.text.slice(0, 70), actor.channel ?? "messenger"],
      )
    ).rows[0];
  } else {
    assert(p.conversationId, "CONVERSATION_REQUIRED", "Choose a conversation.");
    c = await conversation(db, w, p.conversationId, true);
    if (!c.filed_away_at) c = (await db.query<Conversation>("UPDATE conversations SET filed_away_at=now() WHERE workspace_id=$1 AND id=$2 RETURNING *", [w, c.id])).rows[0];
  }
  const part = await append(db, w, c, { type: "contact", id: actor.identityId, originTimezone: actor.originTimezone }, "customer_message", p.text.trim(), actor.channel && p.channelData ? p.channelData : {});
  await append(db, w, c, { type: "system", id: "relay" }, "system_event", "", { event: "filed_away", reason: "blocked" }, "internal");
  return { conversationId: c.id, partId: part.id, filedAway: true };
}

/* ------------------------------------------------------------------------------------------ */
/* Phase 17 I2a: an imported conversation                                                      */
/* ------------------------------------------------------------------------------------------ */

/**
 * I2b: a file re-hosted from Intercom, already checked and scanned by the importer and stored as a
 * clean object (decision 16: only the types and sizes Relay takes).
 */
export type ImportedFile = { id: string; name: string; mime: string; size: number; checksum: string; cleanKey: string; previewKey: string | null };
/** One imported part, at its original time, by its original author (decisions 5 and 11). */
export type ImportedPart =
  | { kind: "customer_message"; at: string; body: string; data?: Record<string, unknown>; files?: ImportedFile[] }
  | { kind: "teammate_reply" | "internal_note"; at: string; body: string; author: { id: string; name: string; teammate?: boolean }; data?: Record<string, unknown>; files?: ImportedFile[] }
  | { kind: "state_change"; at: string; to: "open" | "closed" | "snoozed"; author: { id: string; name: string } | null }
  | { kind: "assignment_change"; at: string; to: string; author: { id: string; name: string } | null }
  | { kind: "rating"; at: string; value: number; remark: string | null };
export type ImportedConversation = {
  brandId: string;
  /** Null for a back-office or tracker ticket (I2b), which is internal and has no customer. */
  identityId: string | null;
  visibility?: "customer" | "internal";
  channel: string;
  title: string;
  createdAt: string;
  parts: ImportedPart[];
  /** Where it was when read (decision 9): open, snoozed until a time, or closed; and who has it. */
  final: { status: "open" | "closed" | "snoozed"; snoozeUntil: string | null; assigned: string; priority: boolean };
  tagIds: string[];
  /** I2b: conversation attribute values, each already checked against its definition's type. */
  attributes?: ImportedAttribute[];
  /** I2b: the ticket it is (decision 13), with its type and state already the importer's. */
  ticket?: ImportedTicket;
};
export type ImportedAttribute = { attributeId: string; kind: string; value: string | number | boolean | string[] };
export type ImportedTicket = { typeId: string; typeName: string; stateId: string; createdBy: string; at: string };

/**
 * An imported conversation (docs/IMPORT_STEP2.md, phase 17 I2a), written by the importer only, in
 * its transaction (which has set `relay.importing`). Every part goes through `append`, so redaction,
 * search and reporting's sources see it as any other; each keeps its original time and author and
 * sets nothing off (decision 6): no workflow, Zoe, delivery, SLA, routing or notification, and no
 * unread marks. Its cycles follow its state changes; its last replies and first response come
 * from its parts. Its calendar is the one in force now, as a new conversation's is.
 */
export async function importConversation(db: Sql, w: string, input: ImportedConversation): Promise<string> {
  const guard = (await db.query<{ v: string | null }>("SELECT current_setting('relay.importing',true) AS v")).rows[0];
  assert(guard?.v, "NOT_IMPORTING", "Only an import writes imported conversations.", 500);
  const id = crypto.randomUUID();
  const internal = input.visibility === "internal";
  const c = (
    await db.query<Conversation>(
      `INSERT INTO conversations(workspace_id,id,brand_id,primary_identity_id,token_hash,name,email,title,visibility,channel,current_channel,imported_from,created_at,updated_at)
       VALUES($1,$2,$3,$4,'',$5,'',$6,$7,$8,$8,'intercom',$9,$9) RETURNING *`,
      [w, id, input.brandId, internal ? null : input.identityId, internal ? "Team" : "Customer", input.title.slice(0, 200) || "Imported conversation", internal ? "internal" : "customer", internal ? "internal" : input.channel, input.createdAt],
    )
  ).rows[0];
  const calendar = await resolveCalendar(db, w, { brandId: input.brandId, channel: input.channel });
  if (calendar.calendarId)
    await db.query("UPDATE conversations SET calendar_id=$3,calendar_version=$4 WHERE workspace_id=$1 AND id=$2", [w, id, calendar.calendarId, calendar.version]);
  const system = { type: "system", id: "relay" };
  const teammate = (a: { id: string; name: string } | null) => (a ? { type: "teammate", id: a.id, name: a.name } : system);
  let status = "open";
  let assigned = "";
  let lastContact: string | null = null,
    lastTeammate: string | null = null,
    firstResponse: string | null = null;
  const audience = internal ? "internal" : "public";
  const opened = await append(db, w, c, system, "state_change", "", { from: null, to: "open" }, audience, null, null, { at: input.createdAt });
  // I2b: each re-hosted file, recorded as a clean upload and shown as its own part at its message's time.
  const files = async (list: ImportedFile[] | undefined, author: { type: string; id: string; name?: string }, teammate: string | null, at: string, note: boolean) => {
    for (const f of list ?? []) {
      await db.query(
        `INSERT INTO attachments(workspace_id,id,conversation_id,owner_identity_id,owner_teammate_id,object_key,name,size,mime,status,checksum,clean_key,preview_key,audience,purpose)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'clean',$10,$11,$12,$13,'part')`,
        [w, f.id, id, author.type === "contact" ? input.identityId : null, teammate, `${encodeURIComponent(w)}/${f.id}/quarantine`, f.name, f.size, f.mime, f.checksum, f.cleanKey, f.previewKey, note || internal ? "internal" : "customer_visible"],
      );
      await append(db, w, c, author, "attachment", "", { attachmentId: f.id, name: f.name, mime: f.mime, size: f.size, hasPreview: !!f.previewKey, imported: "intercom" }, note || internal ? "internal" : "public", null, null, { at });
    }
  };
  await db.query("INSERT INTO conversation_cycles(workspace_id,conversation_id,opened_seq,opened_at) VALUES($1,$2,$3,$4)", [w, id, opened.seq, opened.created_at]);
  for (const p of input.parts) {
    const at = { at: p.at };
    if (p.kind === "customer_message") {
      if (!input.identityId) continue;
      const customer = { type: "contact", id: input.identityId };
      if (p.body) await append(db, w, c, customer, "customer_message", p.body, p.data ?? {}, "public", null, null, at);
      await files(p.files, customer, null, p.at, false);
      lastContact = p.at;
    } else if (p.kind === "teammate_reply" || p.kind === "internal_note") {
      const note = p.kind === "internal_note" || internal;
      if (p.body) await append(db, w, c, teammate(p.author), note ? "internal_note" : p.kind, p.body, { ...(p.data ?? {}), imported: "intercom" }, note ? "internal" : "public", null, null, at);
      await files(p.files, teammate(p.author), p.author.teammate ? p.author.id : null, p.at, note);
      if (p.kind === "teammate_reply") {
        lastTeammate = p.at;
        firstResponse ??= p.at;
      }
    } else if (p.kind === "state_change") {
      if (p.to === status) continue;
      const part = await append(db, w, c, teammate(p.author), "state_change", "", { from: status, to: p.to }, audience, null, null, at);
      if (p.to === "closed")
        await db.query("UPDATE conversation_cycles SET closed_at=$3,closed_seq=$4 WHERE workspace_id=$1 AND conversation_id=$2 AND closed_at IS NULL", [w, id, part.created_at, part.seq]);
      if (p.to === "open" && status === "closed")
        await db.query("INSERT INTO conversation_cycles(workspace_id,conversation_id,opened_seq,opened_at) VALUES($1,$2,$3,$4)", [w, id, part.seq, part.created_at]);
      status = p.to;
    } else if (p.kind === "assignment_change") {
      if (p.to === assigned) continue;
      await append(db, w, c, teammate(p.author), "assignment_change", "", { before: { teammate: assigned, team: null }, after: { teammate: p.to, team: null } }, "internal", null, null, at);
      assigned = p.to;
    } else if (p.kind === "rating") {
      if (!input.identityId || internal) continue;
      await append(db, w, c, { type: "contact", id: input.identityId }, "rating", p.remark ?? "", { value: p.value }, "public", null, null, at);
      await db.query("UPDATE conversations SET rating=$3 WHERE workspace_id=$1 AND id=$2", [w, id, p.value]);
    }
  }
  // Where Intercom had it when it was read (decision 9), if the parts didn't already say so.
  const last = input.parts.at(-1)?.at ?? input.createdAt;
  if (input.final.status !== status) {
    const part = await append(db, w, c, system, "state_change", "", { from: status, to: input.final.status }, audience, null, null, { at: last });
    if (input.final.status === "closed")
      await db.query("UPDATE conversation_cycles SET closed_at=$3,closed_seq=$4 WHERE workspace_id=$1 AND conversation_id=$2 AND closed_at IS NULL", [w, id, part.created_at, part.seq]);
    if (input.final.status !== "closed" && status === "closed")
      await db.query("INSERT INTO conversation_cycles(workspace_id,conversation_id,opened_seq,opened_at) VALUES($1,$2,$3,$4)", [w, id, part.seq, part.created_at]);
  }
  if (input.final.assigned !== assigned)
    await append(db, w, c, system, "assignment_change", "", { before: { teammate: assigned, team: null }, after: { teammate: input.final.assigned, team: null } }, "internal", null, null, { at: last });
  await db.query(
    `UPDATE conversations SET status=$3,assigned=$4,priority=$5,snooze_until=$6,last_contact_reply_at=$7,last_teammate_reply_at=$8,
       first_response_ms=CASE WHEN $9::timestamptz IS NULL THEN NULL ELSE (extract(epoch from ($9::timestamptz-created_at))*1000)::bigint END
     WHERE workspace_id=$1 AND id=$2`,
    [w, id, input.final.status, input.final.assigned, input.final.priority, input.final.status === "snoozed" ? input.final.snoozeUntil : null, lastContact, lastTeammate, firstResponse],
  );
  for (const tagId of input.tagIds)
    await db.query("INSERT INTO conversation_tags(workspace_id,conversation_id,tag_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING", [w, id, tagId]);
  await importAttributes(db, w, id, input.attributes ?? []);
  if (input.ticket) await importTicketOn(db, w, id, input.ticket);
  return id;
}

/**
 * I2b: conversation attribute values on an imported conversation, as `attribute_set` writes them
 * (a typed row and the conversation's own copy), each already checked by the importer.
 */
async function importAttributes(db: Sql, w: string, id: string, values: ImportedAttribute[]) {
  for (const a of values) {
    const kind = a.kind;
    await db.query(
      `INSERT INTO conversation_attribute_values(workspace_id,conversation_id,attribute_id,string_value,integer_value,float_value,boolean_value,date_value,option_values)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(workspace_id,conversation_id,attribute_id) DO NOTHING`,
      [
        w,
        id,
        a.attributeId,
        kind === "string" ? a.value : null,
        kind === "integer" ? a.value : null,
        kind === "float" ? a.value : null,
        kind === "boolean" ? a.value : null,
        kind === "date" ? a.value : null,
        kind === "options" ? [...new Set(a.value as string[])].sort() : null,
      ],
    );
    await db.query("UPDATE conversations SET attributes=attributes||jsonb_build_object($3::text,$4::jsonb) WHERE workspace_id=$1 AND id=$2", [w, id, a.attributeId, JSON.stringify(a.value)]);
  }
}

/**
 * I2b: an imported conversation made the ticket Intercom had it as (decision 13), at the ticket's
 * time; also for a conversation imported before its ticket was read (Intercom converted it). Nothing
 * is told the customer: it's history.
 */
export async function importTicketOn(db: Sql, w: string, conversationId: string, t: ImportedTicket, attributes: ImportedAttribute[] = []) {
  const guard = (await db.query<{ v: string | null }>("SELECT current_setting('relay.importing',true) AS v")).rows[0];
  assert(guard?.v, "NOT_IMPORTING", "Only an import writes imported tickets.", 500);
  const c = await conversation(db, w, conversationId, true);
  const number = await insertImportedTicket(db, w, conversationId, t);
  await append(db, w, c, { type: "system", id: "relay" }, "system_event", "", { event: "ticket_created", number, type: { id: t.typeId, name: t.typeName }, imported: "intercom" }, "internal", null, null, { at: t.at });
  await importAttributes(db, w, conversationId, attributes);
  return number;
}

import { assert, DomainError, once, tenant, type Connect, type Sql } from "./db";
import { authorize } from "./policy";
import { featureOn } from "./plans";
import { enqueueJob, type Job } from "./jobs";
import { recordAudit } from "./audit";
import { seal, unseal } from "./connectors";
import { getIdentity } from "./people";
import { attachCompany, upsertCompany, updateCompany } from "./companies";
import { tagCompany, tagContact } from "./people-tags";
import { companyAttributesJson, readContactAttributes, setCompanyAttributes, setContactAttributes, typedValue, type ValueType } from "./contact-attributes";
import { importAttribute, importTag } from "./workspace-data";
import { importConversation, importTicketOn, type ImportedAttribute, type ImportedFile, type ImportedPart } from "./conversations";
import { importTicketType, linkImportedTicket } from "./tickets";
import { importArticle, validLocale, type ImportedArticleImage, type ImportedArticleLocale } from "./knowledge";
import { importHelpCenter, importHelpNode, importPlacement } from "./help-centers";
import { importMacro } from "./macros";
import { htmlToDoc, imagesIn } from "./import-html";
import { detectedType, MAX_ATTACHMENT_BYTES, type AttachmentStorage } from "./attachments";
import { FetchRefused, safeFetch, type FetchPolicy } from "./safe-fetch";
import {
  IntercomError,
  intercomClient,
  type IcAdmin,
  type IcCompany,
  MACROS_VERSION,
  type IcArticle,
  type IcArticleContent,
  type IcCollection,
  type IcHelpCenter,
  type IcMacro,
  type IcAttachment,
  type IcAuthor,
  type IcContact,
  type IcConversation,
  type IcConversationAttribute,
  type IcPart,
  type IcPages,
  type IcTicket,
  type IcTicketType,
  type IcDataAttribute,
  type IcMe,
  type IcPaged,
  type IcScroll,
  type IcTag,
  type IntercomClient,
  type IntercomPolicy,
  type Region,
} from "./intercom";

/**
 * Importing from Intercom (docs/IMPORT_STEP1.md, phase 17 I1; plan docs/IMPORT_PLAN.md), behind
 * `import_v1`, for `workspace.manage`.
 *
 * - **The connection:** an access token, checked against Intercom's `/me` and sealed with the
 *   connector key (purpose `import`); never returned (only its last four characters).
 * - **A run** (`import_runs`) is a dry run (reads everything, writes only its report) or an import.
 *   The job `import.run` takes one step per invocation, one page from Intercom, then writes that
 *   page and the checkpoint in one transaction, as the teammate who started it. So a run is
 *   resumable at any point, and a second run writes nothing twice (the id map, `import_map`).
 * - **Stages, in order:** admins, tags, attribute definitions, companies, contacts.
 * - **Decision 5:** an admin whose email is a Relay teammate's becomes them; the rest are kept as
 *   names (`import_admins`).
 * - **Decision 6:** imported writes set nothing off. The write transaction sets `relay.importing`,
 *   which stops webhooks at their source (`webhook_emit`); only this module sets it.
 * - **Decision 7:** a person is matched by external id, then by a verified email; a company by its
 *   company id. Gaps are filled; Relay's own values are kept, and each difference is a conflict in
 *   the report.
 * - **Reports hold ids, never names or emails.**
 *
 * - **Conversations** (I2a, docs/IMPORT_STEP2.md): each with every part, at its original time and by
 *   its original author (a Relay teammate, or a former author by name; bots by name too, decision
 *   11), written by `importConversation`; open ones stay open (decision 9); email stays email where
 *   Relay has it (decision 10). Each page's conversations are named to reporting's projection.
 *
 * - **I2b** (docs/IMPORT_STEP3.md): attachments re-hosted as uploads are (decision 16); conversation
 *   attributes defined from Intercom's (decision 15); tickets with their types and states (decision
 *   13), back-office and tracker tickets internal and linked (decision 14). A conversation Intercom
 *   converted becomes the ticket, never a second copy.
 *
 * - **I3a** (docs/IMPORT_STEP4.md): help centers on their brands (switched off until the cutover),
 *   collections and sections (deeper ones join their section), articles in every language as they
 *   were, their images re-hosted and their old slugs redirected (decisions 17 and 18), and macros,
 *   shared, their placeholders as variables (decision 19).
 *
 * TODO(phase 17 I3b): the cutover runbook and the 100,000-conversation acceptance run.
 */
export type ImportEnvironment = {
  /** RELAY_CONNECTOR_KEY, which seals the token. */
  key: string;
  /** Tests and the local relay: the stand-in's address and loopback host. Never set when deployed. */
  intercom?: IntercomPolicy;
  /** I2b: where re-hosted attachments are stored (the inbox's file storage), and how they're downloaded. */
  storage?: AttachmentStorage;
  /** I2b: tests and the local relay allow the stand-in's loopback host for downloads. Never set when deployed. */
  downloads?: FetchPolicy;
};
export const IMPORT_FLAG = "import_v1";
const SEAL = ["import:intercom", "token"] as const;
const STAGES = ["admins", "tags", "attributes", "companies", "contacts", "conversations", "tickets", "help_centers", "articles", "macros"] as const;
type Stage = (typeof STAGES)[number] | "done";
const KINDS = ["admin", "tag", "contact_attribute", "company_attribute", "conversation_attribute", "company", "contact", "conversation", "part", "attachment", "ticket_type", "ticket", "help_center", "collection", "article", "macro"] as const;
type Kind = (typeof KINDS)[number];
/** What the id map holds: the kinds above, and (I2b) ticket states and a converted conversation's ticket id. */
type MapKind = Kind | "ticket_state" | "ticket_conversation";
type Count = { read: number; created: number; matched: number; already: number; skipped: number; conflicts: number };
type Report = {
  examples: Partial<Record<Kind, { created?: string[]; matched?: string[]; skipped?: { id: string; why: string }[]; conflicts?: { id: string; why: string }[] }>>;
  renamed?: { model: string; from: string; to: string }[];
  discrepancies?: string[];
};
type Checkpoint = {
  stage?: Stage;
  cursor?: string | null;
  waitUntil?: number;
  failures?: number;
  /** Intercom's attribute names, per model, as Relay names them (null: not imported, and why). */
  attrs?: { contact: Record<string, string | null>; company: Record<string, string | null> };
};
type RunRow = { id: string; mode: "dry_run" | "import"; status: string; started_by: string; checkpoint: Checkpoint; counts: Partial<Record<Kind, Count>>; report: Report };
const PER_PAGE = 150;
/** Conversations per step: each is its own request (its parts). */
const PER_CONVERSATIONS = 25;
const EXAMPLES = 10;

const invalid = (message: string, field?: string): never => {
  throw new DomainError("INVALID_FIELD", message, 400, field ? { field } : undefined);
};
async function available(db: Sql, w: string) {
  assert(await featureOn(db, w, IMPORT_FLAG), "NOT_FOUND", "Importing isn't available in this workspace.", 404);
}
const words = (e: IntercomError) =>
  e.code === "UNAUTHORIZED"
    ? "Intercom refused the token (401). Connect again with a working access token."
    : e.code === "FORBIDDEN"
      ? "The token can't read this (403). Give the Intercom app read access to people, companies, conversations and articles."
      : e.code === "RATE_LIMITED"
        ? "Intercom asked us to slow down (429)."
        : e.code === "UNAVAILABLE"
          ? `Intercom couldn't be reached${e.status ? ` (${e.status})` : ""}.`
          : `Intercom answered unexpectedly (${e.status}).`;

/* ------------------------------------------------------------------------------------------ */
/* The page: the connection and the runs                                                       */
/* ------------------------------------------------------------------------------------------ */

const RUN_COLUMNS = "id,mode,status,started_by,checkpoint,counts,report,error,created_at,updated_at,finished_at";
const runOut = (r: RunRow & { error: string | null; created_at: Date; updated_at: Date; finished_at: Date | null }) => ({
  id: r.id,
  mode: r.mode,
  status: r.status,
  stage: r.checkpoint.stage ?? "admins",
  counts: r.counts,
  report: r.report,
  error: r.error,
  createdAt: new Date(r.created_at).toISOString(),
  updatedAt: new Date(r.updated_at).toISOString(),
  finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
});

/** Settings › Import: the connection (never its token) and the latest runs. */
export async function readImport(db: Sql, w: string, principal: string) {
  await authorize(db, w, principal, "workspace.manage");
  await available(db, w);
  const c = (
    await db.query<{ region: Region; token_hint: string; app_id_code: string; app_name: string; admin_email: string; connected_at: Date }>(
      "SELECT region,token_hint,app_id_code,app_name,admin_email,connected_at FROM import_connections WHERE workspace_id=$1",
      [w],
    )
  ).rows[0];
  const runs = (await db.query<RunRow & { error: string | null; created_at: Date; updated_at: Date; finished_at: Date | null }>(`SELECT ${RUN_COLUMNS} FROM import_runs WHERE workspace_id=$1 ORDER BY created_at DESC,id LIMIT 10`, [w])).rows;
  return {
    connection: c ? { region: c.region, tokenHint: c.token_hint, appIdCode: c.app_id_code, appName: c.app_name, adminEmail: c.admin_email, connectedAt: new Date(c.connected_at).toISOString() } : null,
    runs: runs.map(runOut),
  };
}

/**
 * `import` actions: `connect` (a token and region, checked with Intercom), `disconnect`, `start`
 * (`mode`: dry_run or import), and `pause`, `resume` and `cancel` a run.
 */
export async function changeImport(db: Sql, w: string, principal: string, key: string, p: Record<string, unknown>, env: ImportEnvironment | undefined) {
  const t = await authorize(db, w, principal, "workspace.manage");
  await available(db, w);
  assert(env, "IMPORT_UNAVAILABLE", "Importing needs the connector key, which isn't set.", 503);
  return once(db, w, "import:" + principal, key, p, async () => {
    const active = (await db.query<{ id: string; status: string }>("SELECT id,status FROM import_runs WHERE workspace_id=$1 AND status IN ('running','paused')", [w])).rows[0];
    if (p.action === "connect") {
      const token = typeof p.token === "string" ? p.token.trim() : "";
      if (token.length < 20 || token.length > 500 || /\s/.test(token)) invalid("Paste the Intercom access token (from your Intercom app's Authentication page).", "token");
      const region = (["us", "eu", "au"] as const).find((r) => r === p.region) ?? invalid("Choose where your Intercom workspace is hosted: US, EU or Australia.", "region");
      assert(!active, "IMPORT_RUNNING", "Finish or cancel the run first.", 409);
      let me: IcMe;
      try {
        me = await intercomClient(token, region, env.intercom).get<IcMe>("/me");
      } catch (e) {
        if (e instanceof IntercomError) throw new DomainError("INTERCOM_REFUSED", words(e), 400, { field: "token" });
        throw e;
      }
      await db.query(
        `INSERT INTO import_connections(workspace_id,region,token_sealed,token_hint,app_id_code,app_name,admin_email,connected_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT(workspace_id) DO UPDATE SET region=excluded.region,token_sealed=excluded.token_sealed,token_hint=excluded.token_hint,app_id_code=excluded.app_id_code,
           app_name=excluded.app_name,admin_email=excluded.admin_email,connected_by=excluded.connected_by,connected_at=now()`,
        [w, region, await seal(env.key, w, ...SEAL, token), "…" + token.slice(-4), String(me.app?.id_code ?? "").slice(0, 100), String(me.app?.name ?? "").slice(0, 200), String(me.email ?? "").slice(0, 320), t.id],
      );
      return { connected: true };
    }
    if (p.action === "disconnect") {
      assert(!active, "IMPORT_RUNNING", "Finish or cancel the run first.", 409);
      await db.query("DELETE FROM import_connections WHERE workspace_id=$1", [w]);
      return { connected: false };
    }
    if (p.action === "start") {
      const mode = p.mode === "import" ? "import" : p.mode === "dry_run" ? "dry_run" : invalid("Choose a dry run or an import.", "mode");
      assert((await db.query("SELECT 1 FROM import_connections WHERE workspace_id=$1", [w])).rows.length, "NOT_CONNECTED", "Connect Intercom first.", 409);
      assert(!active, "IMPORT_RUNNING", "A run is already going: finish or cancel it first.", 409);
      const id = crypto.randomUUID();
      await db.query("INSERT INTO import_runs(workspace_id,id,mode,started_by) VALUES($1,$2,$3,$4)", [w, id, mode, principal]);
      const job = await enqueueJob(db, w, "import.run", { runId: id }, { teammateId: t.id });
      await db.query("UPDATE import_runs SET job_id=$3 WHERE workspace_id=$1 AND id=$2", [w, id, job]);
      await recordAudit(db, w, "import.started", { type: "import_run", id }, { mode });
      return { runId: id };
    }
    const runId = String(p.runId ?? "");
    const run = (await db.query<{ status: string }>("SELECT status FROM import_runs WHERE workspace_id=$1 AND id=$2 FOR UPDATE", [w, runId])).rows[0];
    assert(run, "NOT_FOUND", "No such run.", 404);
    if (p.action === "pause") {
      assert(run.status === "running", "NOT_RUNNING", "Only a running run can be paused.", 409);
      await db.query("UPDATE import_runs SET status='paused',updated_at=now() WHERE workspace_id=$1 AND id=$2", [w, runId]);
    } else if (p.action === "resume") {
      assert(run.status === "paused", "NOT_PAUSED", "Only a paused run can be resumed.", 409);
      await db.query("UPDATE import_runs SET status='running',updated_at=now() WHERE workspace_id=$1 AND id=$2", [w, runId]);
      const job = await enqueueJob(db, w, "import.run", { runId }, { teammateId: t.id });
      await db.query("UPDATE import_runs SET job_id=$3 WHERE workspace_id=$1 AND id=$2", [w, runId, job]);
    } else if (p.action === "cancel") {
      assert(run.status === "running" || run.status === "paused", "NOT_RUNNING", "That run has already finished.", 409);
      await db.query("UPDATE import_runs SET status='cancelled',updated_at=now(),finished_at=now() WHERE workspace_id=$1 AND id=$2", [w, runId]);
      await recordAudit(db, w, "import.cancelled", { type: "import_run", id: runId });
    } else invalid("Choose connect, disconnect, start, pause, resume or cancel.");
    return { runId };
  });
}

/* ------------------------------------------------------------------------------------------ */
/* The job                                                                                     */
/* ------------------------------------------------------------------------------------------ */

const blank = (): Count => ({ read: 0, created: 0, matched: 0, already: 0, skipped: 0, conflicts: 0 });
/** A run's tally for one step: counts and examples (ids only), merged into the run when the step commits. */
class Tally {
  constructor(
    private counts: Partial<Record<Kind, Count>>,
    private report: Report,
  ) {}
  private c(kind: Kind) {
    return (this.counts[kind] ??= blank());
  }
  private ex(kind: Kind) {
    return (this.report.examples[kind] ??= {});
  }
  read(kind: Kind, n = 1) {
    this.c(kind).read += n;
  }
  created(kind: Kind, id: string) {
    this.c(kind).created += 1;
    const e = (this.ex(kind).created ??= []);
    if (e.length < EXAMPLES) e.push(id);
  }
  matched(kind: Kind, id: string) {
    this.c(kind).matched += 1;
    const e = (this.ex(kind).matched ??= []);
    if (e.length < EXAMPLES) e.push(id);
  }
  already(kind: Kind) {
    this.c(kind).already += 1;
  }
  skipped(kind: Kind, id: string, why: string) {
    this.c(kind).skipped += 1;
    const e = (this.ex(kind).skipped ??= []);
    if (e.length < EXAMPLES) e.push({ id, why });
  }
  conflict(kind: Kind, id: string, why: string) {
    this.c(kind).conflicts += 1;
    const e = (this.ex(kind).conflicts ??= []);
    if (e.length < EXAMPLES) e.push({ id, why });
  }
  renamed(model: string, from: string, to: string) {
    const r = (this.report.renamed ??= []);
    if (r.length < 100) r.push({ model, from, to });
  }
}

const KEY = /^[A-Za-z0-9_.-]{1,64}$/;
/** An Intercom attribute's name as a Relay key (letters, digits, dots, dashes and underscores). */
const keyOf = (name: string) => (KEY.test(name) ? name : name.trim().replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64) || "attribute");
/** Intercom's data type as Relay's value type (relationship attributes aren't imported). */
function typeOf(a: IcDataAttribute): ValueType | null {
  if (a.data_type === "string") return a.options?.length ? "options" : "string";
  if (a.data_type === "integer") return "integer";
  if (a.data_type === "float") return "float";
  if (a.data_type === "boolean") return "boolean";
  if (a.data_type === "date" || a.data_type === "datetime") return "date";
  return null;
}
const iso = (seconds: number | null | undefined) => (typeof seconds === "number" && seconds > 0 ? new Date(seconds * 1000).toISOString() : null);

async function mapped(db: Sql, w: string, kind: MapKind, sourceIds: string[]) {
  const rows = (await db.query<{ source_id: string; relay_id: string }>("SELECT source_id,relay_id FROM import_map WHERE workspace_id=$1 AND source='intercom' AND object_type=$2 AND source_id=ANY($3::text[])", [w, kind, sourceIds])).rows;
  return new Map(rows.map((r) => [r.source_id, r.relay_id]));
}
async function remember(db: Sql, w: string, kind: MapKind, sourceId: string, relayId: string, runId: string) {
  await db.query("INSERT INTO import_map(workspace_id,object_type,source_id,relay_id,run_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [w, kind, sourceId, relayId, runId]);
}

/** Values that fit their Relay attribute, by Relay name; the rest are conflicts. */
async function fitting(db: Sql, w: string, owner: "contact" | "company", names: Record<string, string | null>, values: Record<string, unknown> | null | undefined, tally: Tally, kind: Kind, id: string) {
  const out: Record<string, unknown> = {};
  for (const [icName, value] of Object.entries(values ?? {})) {
    if (value === null || value === undefined || value === "") continue;
    const name = names[icName];
    if (!name) continue;
    const def = (await db.query<{ name: string; value_type: ValueType; options: string[] | null; archived: boolean }>("SELECT name,value_type,options,archived_at IS NOT NULL AS archived FROM attribute_definitions WHERE workspace_id=$1 AND owner_type=$2 AND lower(name)=lower($3) AND object_type_id IS NULL", [w, owner, name])).rows[0];
    if (!def) continue; // a dry run: not defined yet
    if (def.archived) {
      tally.conflict(kind, id, `${def.name} is archived in Relay`);
      continue;
    }
    try {
      typedValue(def, value);
      out[def.name] = value;
    } catch {
      tally.conflict(kind, id, `${icName} doesn't fit Relay's ${def.name} (${def.value_type})`);
    }
  }
  return out;
}

/** The Intercom side of one step: fetched before the write transaction, so a slow API holds no locks. */
type Page =
  | { stage: "admins"; admins: IcAdmin[] }
  | { stage: "tags"; tags: IcTag[] }
  | { stage: "attributes"; contact: IcDataAttribute[]; company: IcDataAttribute[]; conversation: IcConversationAttribute[] }
  | { stage: "companies"; companies: IcCompany[]; next: string | null }
  | { stage: "contacts"; contacts: (IcContact & { tagIds: string[]; companyIds: string[] })[]; next: string | null }
  | { stage: "conversations"; conversations: IcConversation[]; files: Record<string, Rehosted>; next: string | null }
  | { stage: "tickets"; tickets: IcTicket[]; files: Record<string, Rehosted>; next: string | null }
  | { stage: "help_centers"; centers: IcHelpCenter[]; collections: IcCollection[] }
  | { stage: "articles"; articles: IcArticle[]; images: Record<string, RehostedImage>; next: string | null }
  | { stage: "macros"; macros: IcMacro[]; next: string | null; unavailable?: string };

async function fetchPage(
  client: IntercomClient,
  stage: Exclude<Stage, "done">,
  cursor: string | null,
  files: (owner: string, groups: { part: string; attachments?: IcAttachment[] | null }[]) => Promise<Record<string, Rehosted>>,
  image: (src: string) => Promise<RehostedImage>,
): Promise<Page> {
  if (stage === "help_centers") {
    const centers = (await client.get<{ data?: IcHelpCenter[] }>("/help_center/help_centers")).data ?? [];
    // Every collection, page by page (Intercom pages them by number, 250 at most).
    const collections: IcCollection[] = [];
    for (let n = 1; n <= 40; n++) {
      const r = await client.get<{ data?: IcCollection[] } & IcPages>("/help_center/collections", { page: n, per_page: 250 });
      collections.push(...(r.data ?? []));
      if (!r.pages?.next || !(r.data ?? []).length) break;
    }
    return { stage, centers, collections };
  }
  if (stage === "articles") {
    const n = Number(cursor ?? 1) || 1;
    const r = await client.get<{ data?: IcArticle[] } & IcPages>("/articles", { page: n, per_page: PER_CONVERSATIONS });
    const articles = r.data ?? [];
    const images: Record<string, RehostedImage> = {};
    for (const a of articles)
      for (const c of [a, ...Object.values(a.translated_content ?? {})])
        if (c && typeof c === "object") for (const src of imagesIn(c.body)) images[src] ??= await image(src);
    return { stage, articles, images, next: r.pages?.next && articles.length ? String(n + 1) : null };
  }
  if (stage === "macros") {
    try {
      const r = await client.get<{ data?: IcMacro[] } & IcPages>("/macros", { per_page: 50, starting_after: cursor ?? undefined }, MACROS_VERSION);
      const next = r.pages?.next;
      return { stage, macros: r.data ?? [], next: next && typeof next === "object" ? (next.starting_after ?? null) : null };
    } catch (e) {
      // A token or workspace that can't read macros: the rest of the import stands.
      if (e instanceof IntercomError && (e.code === "NOT_FOUND" || e.code === "FORBIDDEN")) return { stage, macros: [], next: null, unavailable: `Intercom didn't let this token read macros (${e.status})` };
      throw e;
    }
  }
  if (stage === "admins") return { stage, admins: (await client.get<{ admins: IcAdmin[] }>("/admins")).admins ?? [] };
  if (stage === "tags") return { stage, tags: (await client.get<{ data: IcTag[] }>("/tags")).data ?? [] };
  if (stage === "attributes") {
    const custom = async (model: string) => ((await client.get<{ data: IcDataAttribute[] }>("/data_attributes", { model })).data ?? []).filter((a) => a.custom && !a.archived);
    // I2b: conversation attributes have their own listing.
    const conversation = ((await client.get<{ data: IcConversationAttribute[] }>("/conversations/attributes")).data ?? []).filter((a) => !a.archived);
    return { stage, contact: await custom("contact"), company: await custom("company"), conversation };
  }
  if (stage === "companies") {
    const r = await client.get<IcScroll<IcCompany>>("/companies/scroll", { scroll_param: cursor ?? undefined });
    return { stage, companies: r.data ?? [], next: r.data?.length ? (r.scroll_param ?? null) : null };
  }
  if (stage === "conversations") {
    const list = await client.get<IcPaged<{ id: string }> & { conversations?: { id: string }[] }>("/conversations", { per_page: PER_CONVERSATIONS, starting_after: cursor ?? undefined });
    const conversations: IcConversation[] = [];
    let got: Record<string, Rehosted> = {};
    for (const c of list.conversations ?? list.data ?? []) {
      const full = await client.get<IcConversation>(`/conversations/${encodeURIComponent(c.id)}`, { display_as: "plaintext" });
      conversations.push(full);
      got = { ...got, ...(await files(full.id, [{ part: "source", attachments: full.source?.attachments }, ...(full.conversation_parts?.conversation_parts ?? []).map((p) => ({ part: p.id, attachments: p.attachments }))])) };
    }
    return { stage, conversations, files: got, next: list.pages?.next?.starting_after ?? null };
  }
  if (stage === "tickets") {
    // Intercom lists tickets only by search; every ticket was created after the epoch.
    const found = await client.search<{ tickets?: { id: string }[]; pages?: { next?: { starting_after?: string } | null } | null }>("/tickets/search", {
      query: { field: "created_at", operator: ">", value: "0" },
      pagination: { per_page: PER_CONVERSATIONS, ...(cursor ? { starting_after: cursor } : {}) },
    });
    const tickets: IcTicket[] = [];
    let got: Record<string, Rehosted> = {};
    for (const t of found.tickets ?? []) {
      const full = await client.get<IcTicket>(`/tickets/${encodeURIComponent(t.id)}`);
      tickets.push(full);
      got = { ...got, ...(await files(full.id, (full.ticket_parts?.ticket_parts ?? []).map((p) => ({ part: p.id, attachments: p.attachments })))) };
    }
    return { stage, tickets, files: got, next: found.pages?.next?.starting_after ?? null };
  }
  const r = await client.get<IcPaged<IcContact>>("/contacts", { per_page: PER_PAGE, starting_after: cursor ?? undefined });
  const contacts = [];
  for (const c of r.data ?? []) {
    // Up to 10 tags and companies come inline; the rest from each list's own address.
    const tagIds = c.tags?.has_more ? ((await client.get<{ data: { id: string }[] }>(`/contacts/${encodeURIComponent(c.id)}/tags`)).data ?? []).map((t) => t.id) : (c.tags?.data ?? []).map((t) => t.id);
    const companyIds = c.companies?.has_more
      ? ((await client.get<{ data: { id: string }[] }>(`/contacts/${encodeURIComponent(c.id)}/companies`)).data ?? []).map((x) => x.id)
      : (c.companies?.data ?? []).map((x) => x.id);
    contacts.push({ ...c, tagIds, companyIds });
  }
  return { stage, contacts, next: r.pages?.next?.starting_after ?? null };
}

/** One page written (or, in a dry run, judged): returns where the run goes next. */
async function writePage(db: Sql, w: string, run: RunRow, page: Page, tally: Tally): Promise<{ stage: Stage; cursor: string | null; attrs?: Checkpoint["attrs"] }> {
  const write = run.mode === "import";
  const next = (stage: Exclude<Stage, "done">): Stage => STAGES[STAGES.indexOf(stage) + 1] ?? "done";
  if (page.stage === "admins") {
    for (const a of page.admins) {
      tally.read("admin");
      const teammate = a.email
        ? (await db.query<{ id: string }>("SELECT t.id FROM teammates t JOIN teammate_credentials c ON c.workspace_id=t.workspace_id AND c.teammate_id=t.id WHERE t.workspace_id=$1 AND lower(c.email)=lower($2)", [w, a.email])).rows[0]?.id ?? null
        : null;
      if (teammate) tally.matched("admin", a.id);
      else tally.created("admin", a.id);
      if (write)
        await db.query(
          `INSERT INTO import_admins(workspace_id,source_id,name,email,teammate_id) VALUES($1,$2,$3,$4,$5)
           ON CONFLICT(workspace_id,source,source_id) DO UPDATE SET name=excluded.name,email=excluded.email,teammate_id=excluded.teammate_id`,
          [w, a.id, String(a.name ?? "").slice(0, 200) || "Intercom teammate", a.email ? a.email.slice(0, 320) : null, teammate],
        );
    }
    return { stage: next("admins"), cursor: null };
  }
  if (page.stage === "tags") {
    const known = await mapped(db, w, "tag", page.tags.map((t) => t.id));
    for (const t of page.tags) {
      tally.read("tag");
      if (known.has(t.id)) {
        tally.already("tag");
        continue;
      }
      const same = (await db.query<{ id: string; archived: boolean }>("SELECT id,archived_at IS NOT NULL AS archived FROM tags WHERE workspace_id=$1 AND lower(name)=lower($2)", [w, t.name.trim()])).rows[0];
      if (same) {
        tally.matched("tag", t.id);
        if (same.archived) tally.conflict("tag", t.id, "archived in Relay, so it isn't put on anything");
        if (write) await remember(db, w, "tag", t.id, same.id, run.id);
      } else {
        tally.created("tag", t.id);
        if (write) await remember(db, w, "tag", t.id, (await importTag(db, w, t.name)).id, run.id);
      }
    }
    return { stage: next("tags"), cursor: null };
  }
  if (page.stage === "attributes") {
    const attrs: NonNullable<Checkpoint["attrs"]> = { contact: {}, company: {} };
    for (const owner of ["contact", "company"] as const) {
      const kind: Kind = owner === "contact" ? "contact_attribute" : "company_attribute";
      for (const a of page[owner]) {
        tally.read(kind);
        const type = typeOf(a);
        if (!type) {
          attrs[owner][a.name] = null;
          tally.skipped(kind, a.name, `Intercom's ${a.data_type} attributes aren't imported`);
          continue;
        }
        const name = keyOf(a.name);
        if (name !== a.name) tally.renamed(owner, a.name, name);
        attrs[owner][a.name] = name;
        const same = (await db.query<{ id: string; value_type: ValueType; archived: boolean }>("SELECT id,value_type,archived_at IS NOT NULL AS archived FROM attribute_definitions WHERE workspace_id=$1 AND owner_type=$2 AND lower(name)=lower($3) AND object_type_id IS NULL", [w, owner, name])).rows[0];
        if (same) {
          tally.matched(kind, a.name);
          if (same.archived) tally.conflict(kind, a.name, "archived in Relay, so its values aren't imported");
          else if (same.value_type !== type && same.value_type !== "string") tally.conflict(kind, a.name, `Relay's is ${same.value_type}, Intercom's ${type}: values that don't fit are skipped`);
          if (write) await remember(db, w, kind, a.name, same.id, run.id);
        } else {
          tally.created(kind, a.name);
          if (write) await remember(db, w, kind, a.name, await importAttribute(db, w, owner, name, type, type === "options" ? [...new Set((a.options ?? []).map((o) => String(o).slice(0, 100)))].slice(0, 100) : null), run.id);
        }
      }
    }
    // I2b: conversation attributes (decision 15), matched by name or defined from Intercom's.
    for (const a of page.conversation)
      await conversationAttribute(db, w, run, tally, { name: a.name, data_type: a.data_type, options: (a.options ?? []).filter((o) => !o.archived).map((o) => o.label) });
    return { stage: next("attributes"), cursor: null, attrs };
  }
  if (page.stage === "conversations") return writeConversations(db, w, run, page, tally);
  if (page.stage === "tickets") return writeTickets(db, w, run, page, tally);
  if (page.stage === "help_centers") return writeHelpCenters(db, w, run, page, tally);
  if (page.stage === "articles") return writeArticles(db, w, run, page, tally);
  if (page.stage === "macros") return writeMacros(db, w, run, page, tally);
  const attrs = run.checkpoint.attrs ?? { contact: {}, company: {} };
  if (page.stage === "companies") {
    if (!page.companies.length) return { stage: next("companies"), cursor: null };
    const known = await mapped(db, w, "company", page.companies.map((c) => c.id));
    for (const c of page.companies) {
      tally.read("company");
      if (known.has(c.id)) {
        tally.already("company");
        continue;
      }
      const companyId = (c.company_id ?? "").trim() || `intercom-${c.id}`;
      const name = (c.name ?? "").trim().slice(0, 255) || companyId;
      const custom = await fitting(db, w, "company", attrs.company, { ...(c.custom_attributes ?? {}) }, tally, "company", c.id);
      const existing = (await db.query<{ id: string; plan: string | null; monthly_spend: string | null; website: string | null; custom: Record<string, unknown> }>(`SELECT co.id,co.plan,co.monthly_spend,co.website,${companyAttributesJson("co")} AS custom FROM companies co WHERE co.workspace_id=$1 AND co.company_id=$2`, [w, companyId])).rows[0];
      const plan = c.plan?.name ? String(c.plan.name).slice(0, 255) : null;
      const spend = typeof c.monthly_spend === "number" && c.monthly_spend >= 0 ? c.monthly_spend : null;
      const website = typeof c.website === "string" && c.website.trim() ? c.website.trim().slice(0, 2000) : null;
      let relayId: string;
      if (existing) {
        tally.matched("company", c.id);
        // Decision 7: fill what Relay hasn't got; keep what it has.
        const gaps: Record<string, unknown> = {};
        if (!existing.plan && plan) gaps.plan = plan;
        if (existing.monthly_spend === null && spend !== null) gaps.monthly_spend = spend;
        if (!existing.website && website) gaps.website = website;
        const fill: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(custom)) {
          const have = Object.entries(existing.custom).find(([n]) => n.toLowerCase() === k.toLowerCase());
          if (!have) fill[k] = v;
          else if (String(have[1]) !== String(v)) tally.conflict("company", c.id, `kept Relay's ${have[0]}`);
        }
        if (write && (Object.keys(gaps).length || Object.keys(fill).length)) await updateCompany(db, w, existing.id, { ...gaps, custom_attributes: fill }, { define: false });
        relayId = existing.id;
      } else {
        tally.created("company", c.id);
        if (!write) continue;
        relayId = (await upsertCompany(db, w, { company_id: companyId, name, plan, monthly_spend: spend, website }, { define: false })).id;
        if (Object.keys(custom).length) await setCompanyAttributes(db, w, relayId, custom, { define: false });
      }
      if (!write) continue;
      const tags = await mapped(db, w, "tag", (c.tags?.tags ?? []).map((t) => t.id));
      for (const tagId of tags.values()) {
        const archived = (await db.query<{ a: boolean }>("SELECT archived_at IS NOT NULL AS a FROM tags WHERE workspace_id=$1 AND id=$2", [w, tagId])).rows[0]?.a;
        if (!archived) await tagCompany(db, w, relayId, tagId, "import");
      }
      await remember(db, w, "company", c.id, relayId, run.id);
    }
    return { stage: "companies", cursor: page.next };
  }
  // Contacts.
  const known = await mapped(db, w, "contact", page.contacts.map((c) => c.id));
  for (const c of page.contacts) {
    tally.read("contact");
    if (known.has(c.id)) {
      tally.already("contact");
      continue;
    }
    const external = (c.external_id ?? "").trim().slice(0, 200) || null;
    const email = typeof c.email === "string" && /^[^\s@]+@[^\s@]+$/.test(c.email.trim()) ? c.email.trim().slice(0, 320).toLowerCase() : null;
    const name = (c.name ?? "").trim().slice(0, 200);
    const byExternal = external ? (await db.query<{ id: string }>("SELECT id FROM contacts WHERE workspace_id=$1 AND external_id=$2 AND merged_into_contact_id IS NULL", [w, external])).rows[0]?.id : undefined;
    const byEmail = email
      ? (await db.query<{ id: string }>("SELECT e.contact_id AS id FROM contact_emails e JOIN contacts k ON k.workspace_id=e.workspace_id AND k.id=e.contact_id WHERE e.workspace_id=$1 AND lower(e.email)=$2 AND e.verified AND k.merged_into_contact_id IS NULL ORDER BY e.contact_id LIMIT 1", [w, email])).rows[0]?.id
      : undefined;
    if (byExternal && byEmail && byExternal !== byEmail) tally.conflict("contact", c.id, "its external id and its email belong to different people in Relay; matched by external id");
    const match = byExternal ?? byEmail;
    const values = await fitting(db, w, "contact", attrs.contact, c.custom_attributes, tally, "contact", c.id);
    let relayId: string;
    if (match) {
      tally.matched("contact", c.id);
      const have = (await readContactAttributes(db, w, [match]))[match] ?? {};
      const fill: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(values)) {
        const found = Object.entries(have).find(([n]) => n.toLowerCase() === k.toLowerCase());
        if (!found) fill[k] = v;
        else if (String(found[1]) !== String(v)) tally.conflict("contact", c.id, `kept Relay's ${found[0]}`);
      }
      if (!write) continue;
      if (Object.keys(fill).length) await setContactAttributes(db, w, match, fill, { define: false });
      if (name) await db.query("UPDATE contacts SET name=$3,version=version+1 WHERE workspace_id=$1 AND id=$2 AND name=''", [w, match, name]);
      relayId = match;
    } else {
      tally.created("contact", c.id);
      if (!write) continue;
      relayId = external
        ? (await getIdentity(db, w, "user", external, { name, email: email ?? undefined })).contactId
        : (await getIdentity(db, w, "anonymous", "intercom:" + c.id, { name, email: email ?? undefined })).contactId;
      // Their history's times, as Intercom has them.
      await db.query(
        "UPDATE contacts SET first_seen_at=COALESCE($3::timestamptz,first_seen_at),signed_up_at=COALESCE($4::timestamptz,signed_up_at),last_seen_at=COALESCE($5::timestamptz,last_seen_at) WHERE workspace_id=$1 AND id=$2",
        [w, relayId, iso(c.created_at), iso(c.signed_up_at), iso(c.last_seen_at)],
      );
      const phone = typeof c.phone === "string" ? c.phone.trim().slice(0, 40) : "";
      if (phone) await db.query("INSERT INTO contact_phones(workspace_id,contact_id,phone,verified) VALUES($1,$2,$3,false) ON CONFLICT DO NOTHING", [w, relayId, phone]);
      if (Object.keys(values).length) await setContactAttributes(db, w, relayId, values, { define: false });
    }
    const tags = await mapped(db, w, "tag", c.tagIds);
    for (const tagId of tags.values()) {
      const archived = (await db.query<{ a: boolean }>("SELECT archived_at IS NOT NULL AS a FROM tags WHERE workspace_id=$1 AND id=$2", [w, tagId])).rows[0]?.a;
      if (!archived) await tagContact(db, w, relayId, tagId, "import");
    }
    const companies = await mapped(db, w, "company", c.companyIds);
    for (const icId of c.companyIds) {
      const companyId = companies.get(icId);
      if (companyId) await attachCompany(db, w, relayId, companyId, undefined, "import");
      else tally.conflict("contact", c.id, `company ${icId} wasn't imported, so they aren't in it`);
    }
    await remember(db, w, "contact", c.id, relayId, run.id);
  }
  return { stage: page.next ? "contacts" : "conversations", cursor: page.next };
}

/** Who wrote a part (decisions 5 and 11): a customer, a Relay teammate, or a former author or bot by name. */
type Author = { customer: true } | { customer: false; id: string; name: string; teammate: boolean };
type Admins = Map<string, { teammate: string | null; name: string }>;
function authorOf(a: IcAuthor | null | undefined, admins: Admins): Author {
  const type = a?.type ?? "";
  if (type === "user" || type === "lead" || type === "contact") return { customer: true };
  const id = String(a?.id ?? "unknown");
  if (type === "bot") return { customer: false, id: "intercom-bot:" + id, name: `${(a?.name ?? "").trim() || "Bot"} (Intercom)`, teammate: false };
  const admin = admins.get(id);
  if (admin?.teammate) return { customer: false, id: admin.teammate, name: admin.name, teammate: true };
  return { customer: false, id: "intercom:" + id, name: (admin?.name ?? a?.name ?? "").trim() || "Former teammate", teammate: false };
}
async function adminsOf(db: Sql, w: string): Promise<Admins> {
  return new Map(
    (await db.query<{ source_id: string; teammate_id: string | null; name: string }>("SELECT source_id,teammate_id,name FROM import_admins WHERE workspace_id=$1 AND source='intercom'", [w])).rows.map((a) => [
      a.source_id,
      { teammate: a.teammate_id, name: a.name },
    ]),
  );
}
const STATE_PARTS: Record<string, "open" | "closed" | "snoozed"> = { open: "open", close: "closed", snoozed: "snoozed", unsnoozed: "open", timer_unsnooze: "open" };
const ASSIGN_PARTS = new Set(["assignment", "default_assignment", "away_mode_assignment", "assign_and_reopen", "assign_and_unsnooze", "admin_assignment"]);

/* ---- I2b: files (decision 16) -------------------------------------------------------------- */
/** What became of one of Intercom's attachments: re-hosted (checked, scanned, stored clean), or why not. */
type Rehosted = { file: ImportedFile } | { why: string; name: string };
const FILE_TYPES = new Set(["image/png", "image/jpeg", "application/pdf", "text/plain"]);
const fileKey = (owner: string, part: string, i: number) => `${owner}:${part}:${i}`;
const hex = async (bytes: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource)), (b) => b.toString(16).padStart(2, "0")).join("");
/**
 * One attachment brought across, as an upload is: only a type and size Relay takes, downloaded
 * through `safeFetch` (Intercom's addresses only, size-capped), its bytes the type Intercom says,
 * scanned, then stored as a clean object. A dry run only judges type and size.
 */
async function rehost(env: ImportEnvironment, w: string, a: IcAttachment, download: boolean): Promise<Rehosted> {
  const name = (a.name ?? "").trim().slice(0, 200) || "file";
  const mime = (a.content_type ?? "").split(";")[0].trim().toLowerCase();
  if (!FILE_TYPES.has(mime)) return { why: `a type Relay doesn't take (${mime || "unknown"})`, name };
  if ((a.filesize ?? 0) > MAX_ATTACHMENT_BYTES) return { why: "over 10 MB", name };
  if (!download) return { file: { id: "", name, mime, size: a.filesize ?? 0, checksum: "", cleanKey: "", previewKey: null } };
  if (!env.storage) return { why: "Relay has no file storage here", name };
  if (!a.url) return { why: "Intercom gave no address for it", name };
  let bytes: Uint8Array;
  try {
    const r = await safeFetch(a.url, env.downloads ?? {}, {}, { maxBytes: MAX_ATTACHMENT_BYTES, binary: true, timeoutMs: 30_000 });
    if (r.status !== 200 || !r.bytes?.length) return { why: `it couldn't be downloaded (${r.status})`, name };
    bytes = r.bytes;
  } catch (e) {
    return { why: `it couldn't be downloaded (${e instanceof FetchRefused ? e.code : "error"})`, name };
  }
  if (detectedType(bytes) !== mime) return { why: "its contents aren't the type Intercom says", name };
  if ((await env.storage.scan(bytes)) !== "clean") return { why: "the scan rejected it", name };
  const id = crypto.randomUUID();
  const checksum = await hex(bytes);
  const cleanKey = `${encodeURIComponent(w)}/${id}/${checksum}/clean`;
  await env.storage.putClean(cleanKey, bytes, mime, name);
  let previewKey: string | null = null;
  if (mime.startsWith("image/") && env.storage.preview) {
    previewKey = `${encodeURIComponent(w)}/${id}/${checksum}/preview.png`;
    await env.storage.putClean(previewKey, await env.storage.preview(bytes, mime), "image/png", "preview.png");
  }
  return { file: { id, name, mime, size: bytes.length, checksum, cleanKey, previewKey } };
}
/** Every attachment of a conversation or ticket, re-hosted before its page's transaction. */
async function rehostAll(env: ImportEnvironment, w: string, owner: string, groups: { part: string; attachments?: IcAttachment[] | null }[], download: boolean) {
  const out: Record<string, Rehosted> = {};
  for (const g of groups) for (const [i, a] of (g.attachments ?? []).entries()) out[fileKey(owner, g.part, i)] = await rehost(env, w, a, download);
  return out;
}

/* ---- I2b: conversation attributes (decision 15) -------------------------------------------- */
/** Intercom's conversation (and ticket) attribute type as Relay's; relationships and files aren't imported. */
function conversationTypeOf(dataType: string, options: string[]): ValueType | null {
  if (dataType === "string") return "string";
  if (dataType === "integer") return "integer";
  if (dataType === "decimal" || dataType === "float") return "float";
  if (dataType === "boolean") return "boolean";
  if (dataType === "datetime" || dataType === "date") return "date";
  if (dataType === "list") return options.length ? "options" : "string";
  return null;
}
/** A conversation attribute Relay has by name, or one defined from Intercom's (a dry run defines none). */
async function conversationAttribute(db: Sql, w: string, run: RunRow, tally: Tally, a: { name: string; data_type: string; options: string[] }) {
  const type = conversationTypeOf(a.data_type, a.options);
  const name = a.name.trim().slice(0, 80);
  if (!type || !name) {
    tally.read("conversation_attribute");
    tally.skipped("conversation_attribute", a.name, `Intercom's ${a.data_type} attributes aren't imported`);
    return null;
  }
  const known = (await mapped(db, w, "conversation_attribute", [name])).get(name);
  if (known) return known;
  tally.read("conversation_attribute");
  const same = (await db.query<{ id: string; value_type: string; archived: boolean }>("SELECT id,value_type,archived_at IS NOT NULL AS archived FROM attribute_definitions WHERE workspace_id=$1 AND owner_type='conversation' AND lower(name)=lower($2)", [w, name])).rows[0];
  if (same) {
    tally.matched("conversation_attribute", name);
    if (same.archived) tally.conflict("conversation_attribute", name, "archived in Relay, so its values aren't imported");
    else if (same.value_type !== type) tally.conflict("conversation_attribute", name, `Relay's is ${same.value_type}, Intercom's ${type}: values that don't fit are skipped`);
    if (run.mode === "import") await remember(db, w, "conversation_attribute", name, same.id, run.id);
    return same.id;
  }
  tally.created("conversation_attribute", name);
  if (run.mode !== "import") return null;
  const id = await importAttribute(db, w, "conversation", name, type, type === "options" ? [...new Set(a.options.map((o) => o.slice(0, 100)))].slice(0, 100) : null);
  await remember(db, w, "conversation_attribute", name, id, run.id);
  return id;
}
/** A conversation's (or ticket's) attribute values that fit their Relay attribute; the rest are conflicts. */
async function conversationValues(db: Sql, w: string, values: Record<string, unknown> | null | undefined, tally: Tally, kind: Kind, id: string): Promise<ImportedAttribute[]> {
  const out: ImportedAttribute[] = [];
  for (const [name, raw] of Object.entries(values ?? {})) {
    if (raw === null || raw === undefined || raw === "" || name.startsWith("_default_")) continue;
    const attributeId = (await mapped(db, w, "conversation_attribute", [name.trim().slice(0, 80)])).get(name.trim().slice(0, 80));
    if (!attributeId) continue;
    const def = (await db.query<{ value_type: string; options: string[] | null; archived: boolean }>("SELECT value_type,options,archived_at IS NOT NULL AS archived FROM attribute_definitions WHERE workspace_id=$1 AND id=$2", [w, attributeId])).rows[0];
    if (!def || def.archived) continue;
    const label = (v: unknown) => (typeof v === "object" && v !== null && "label" in v ? String((v as { label: unknown }).label) : String(v));
    let value: ImportedAttribute["value"] | null = null;
    if (def.value_type === "string" && ["string", "number", "boolean"].includes(typeof raw)) value = String(raw).slice(0, 10_000);
    else if (def.value_type === "integer" && Number.isSafeInteger(Number(raw)) && raw !== true && raw !== false) value = Number(raw);
    else if (def.value_type === "float" && Number.isFinite(Number(raw)) && typeof raw !== "boolean") value = Number(raw);
    else if (def.value_type === "boolean" && typeof raw === "boolean") value = raw;
    else if (def.value_type === "date") {
      const t = typeof raw === "number" ? raw * 1000 : typeof raw === "string" ? Date.parse(raw) : NaN;
      if (Number.isFinite(t)) value = new Date(t).toISOString().slice(0, 10);
    } else if (def.value_type === "options") {
      const labels = (Array.isArray(raw) ? raw : [raw]).map(label);
      if (labels.length && labels.every((l) => def.options?.includes(l))) value = labels;
    }
    if (value === null) tally.conflict(kind, id, `its ${name} doesn't fit Relay's (${def.value_type})`);
    else out.push({ attributeId, kind: def.value_type, value });
  }
  return out;
}

/* ---- Parts, for conversations and tickets -------------------------------------------------- */
/**
 * A conversation's or ticket's parts, as Relay's (decisions 5, 6 and 11): messages with their files
 * (those that couldn't be brought keep their names in the text), notes, assignments and states.
 * Other kinds are skipped and counted.
 */
function partsOf(
  owner: string,
  opening: { at: string; body: string | null | undefined; author: IcAuthor | null | undefined; attachments?: IcAttachment[] | null; subject?: string | null } | null,
  list: IcPart[],
  admins: Admins,
  files: Record<string, Rehosted>,
  tally: Tally,
  at: (s: number | null | undefined) => string,
) {
  const parts: ImportedPart[] = [];
  const add = (part: ImportedPart) => {
    tally.read("part");
    parts.push(part);
    tally.created("part", "");
  };
  const message = (part: string, body: string | null | undefined, attachments: IcAttachment[] | null | undefined) => {
    const got: ImportedFile[] = [];
    const missing: string[] = [];
    for (const [i] of (attachments ?? []).entries()) {
      const r = files[fileKey(owner, part, i)];
      if (!r) continue;
      tally.read("attachment");
      if ("file" in r) {
        got.push(r.file);
        tally.created("attachment", owner);
      } else {
        missing.push(r.name);
        tally.skipped("attachment", owner, r.why);
      }
    }
    const text = (body ?? "").replace(/\r\n/g, "\n").trim().slice(0, 50_000);
    const named = missing.length ? `(Attachment: ${missing.join(", ")})` : "";
    return { text: [text, named].filter(Boolean).join("\n"), files: got.filter((f) => f.id) };
  };
  if (opening) {
    const m = message("source", opening.body, opening.attachments);
    const who = authorOf(opening.author, admins);
    const data = opening.subject ? { subject: String(opening.subject).slice(0, 500) } : {};
    if (m.text || m.files.length)
      add(who.customer ? { kind: "customer_message", at: opening.at, body: m.text, data, files: m.files } : { kind: "teammate_reply", at: opening.at, body: m.text, author: who, data, files: m.files });
  }
  for (const p of list) {
    const who = authorOf(p.author, admins);
    const named = who.customer ? null : who;
    if (p.part_type === "comment" || p.part_type === "note") {
      const m = message(p.id, p.body, p.attachments);
      if (!m.text && !m.files.length) {
        tally.read("part");
        tally.skipped("part", p.id, "empty");
      } else if (p.part_type === "note" && !named) {
        tally.read("part");
        tally.skipped("part", p.id, "a note with no teammate as its author");
      } else if (p.part_type === "note" && named) add({ kind: "internal_note", at: at(p.created_at), body: m.text, author: named, files: m.files });
      else add(named ? { kind: "teammate_reply", at: at(p.created_at), body: m.text, author: named, files: m.files } : { kind: "customer_message", at: at(p.created_at), body: m.text, files: m.files });
    } else if (ASSIGN_PARTS.has(p.part_type)) {
      const to = p.assigned_to?.type === "admin" ? (admins.get(String(p.assigned_to.id))?.teammate ?? "") : "";
      add({ kind: "assignment_change", at: at(p.created_at), to, author: named });
      if (p.part_type === "assign_and_reopen" || p.part_type === "assign_and_unsnooze") parts.push({ kind: "state_change", at: at(p.created_at), to: "open", author: named });
    } else if (STATE_PARTS[p.part_type]) add({ kind: "state_change", at: at(p.created_at), to: STATE_PARTS[p.part_type], author: named });
    else {
      tally.read("part");
      tally.skipped("part", p.part_type, `Intercom's ${p.part_type} parts aren't imported`);
    }
  }
  return parts;
}
async function identityOf(db: Sql, w: string, contactSource: string | undefined) {
  const contact = contactSource ? (await mapped(db, w, "contact", [contactSource])).get(contactSource) : undefined;
  return contact
    ? (await db.query<{ id: string }>("SELECT m.identity_id AS id FROM identity_contact_mappings m JOIN identities i ON i.workspace_id=m.workspace_id AND i.id=m.identity_id WHERE m.workspace_id=$1 AND m.contact_id=$2 ORDER BY (i.kind='user') DESC,i.id LIMIT 1", [w, contact])).rows[0]?.id
    : undefined;
}
async function liveTags(db: Sql, w: string, sourceIds: string[]) {
  const live: string[] = [];
  for (const tagId of (await mapped(db, w, "tag", sourceIds)).values())
    if (!(await db.query<{ a: boolean }>("SELECT archived_at IS NOT NULL AS a FROM tags WHERE workspace_id=$1 AND id=$2", [w, tagId])).rows[0]?.a) live.push(tagId);
  return live;
}
const brandOf = async (db: Sql, w: string) => (await db.query<{ id: string }>("SELECT id FROM brands WHERE workspace_id=$1 ORDER BY (id='default') DESC,id LIMIT 1", [w])).rows[0]?.id;

async function writeConversations(db: Sql, w: string, run: RunRow, page: Extract<Page, { stage: "conversations" }>, tally: Tally): Promise<{ stage: Stage; cursor: string | null }> {
  const write = run.mode === "import";
  const known = await mapped(db, w, "conversation", page.conversations.map((c) => c.id));
  const admins = await adminsOf(db, w);
  const brand = await brandOf(db, w);
  const email = (await featureOn(db, w, "channels_v1")) && (await featureOn(db, w, "channel_email_v1"));
  const projected: string[] = [];
  for (const c of page.conversations) {
    tally.read("conversation");
    if (known.has(c.id)) {
      tally.already("conversation");
      continue;
    }
    const contactSource = c.contacts?.contacts?.[0]?.id;
    const identity = await identityOf(db, w, contactSource);
    if (!contactSource || !brand || (write && !identity)) {
      tally.skipped("conversation", c.id, !contactSource ? "it has no person" : !brand ? "the workspace has no brand" : "its person wasn't imported");
      continue;
    }
    // Decision 10: email stays email where Relay has it; anything else Relay hasn't set up is messenger history.
    const sourceType = c.source?.type ?? "conversation";
    const channel = sourceType === "email" && email ? "email" : "messenger";
    if (sourceType !== "conversation" && sourceType !== "chat" && channel === "messenger") tally.conflict("conversation", c.id, `arrived on Intercom's ${sourceType}, kept as messenger history`);
    const at = (seconds: number | null | undefined) => iso(seconds) ?? iso(c.created_at) ?? new Date().toISOString();
    const parts = partsOf(
      c.id,
      { at: at(c.created_at), body: c.source?.body, author: c.source?.author, attachments: c.source?.attachments, subject: c.source?.subject },
      c.conversation_parts?.conversation_parts ?? [],
      admins,
      page.files,
      tally,
      at,
    );
    const total = c.conversation_parts?.total_count ?? 0;
    const got = c.conversation_parts?.conversation_parts?.length ?? 0;
    if (total > got) tally.conflict("conversation", c.id, `Intercom sent ${got} of its ${total} parts`);
    const rating = c.conversation_rating?.rating;
    if (typeof rating === "number" && rating >= 1 && rating <= 5)
      parts.push({ kind: "rating", at: at(c.conversation_rating?.created_at ?? c.updated_at), value: Math.round(rating), remark: c.conversation_rating?.remark ? String(c.conversation_rating.remark).slice(0, 5000) : null });
    parts.sort((a, b) => a.at.localeCompare(b.at));
    const attributes = await conversationValues(db, w, c.custom_attributes, tally, "conversation", c.id);
    tally.created("conversation", c.id);
    if (!write) continue;
    const state = c.state === "closed" ? "closed" : c.state === "snoozed" ? "snoozed" : "open";
    const first = parts.find((p) => p.kind === "customer_message" || p.kind === "teammate_reply") as { body: string } | undefined;
    const id = await importConversation(db, w, {
      brandId: brand,
      identityId: identity!,
      channel,
      title: (c.title ?? "").trim() || (c.source?.subject ?? "").trim() || (first?.body ?? "").slice(0, 70),
      createdAt: at(c.created_at),
      parts,
      final: { status: state, snoozeUntil: state === "snoozed" ? iso(c.snoozed_until) : null, assigned: c.admin_assignee_id ? (admins.get(String(c.admin_assignee_id))?.teammate ?? "") : "", priority: c.priority === "priority" },
      tagIds: await liveTags(db, w, (c.tags?.tags ?? []).map((t) => t.id)),
      attributes,
    });
    await remember(db, w, "conversation", c.id, id, run.id);
    // I2b: the ticket it became, if Intercom names it by another id than the conversation's.
    if (c.ticket?.id && String(c.ticket.id) !== c.id) await remember(db, w, "ticket_conversation", String(c.ticket.id), id, run.id);
    projected.push(id);
  }
  // Reporting's projection reads by recent change; imported history is older, so it's named.
  if (projected.length) await enqueueJob(db, w, "analytics.project", { ids: projected }, {});
  return { stage: page.next ? "conversations" : "tickets", cursor: page.next };
}

/* ---- I2b: tickets (decisions 13 and 14) ----------------------------------------------------- */
const CATEGORY: Record<string, "customer" | "back_office" | "tracker"> = { Customer: "customer", "Back-office": "back_office", Tracker: "tracker" };
const KINDS_OF_STATE = ["submitted", "in_progress", "waiting_on_customer", "resolved"] as const;
type StateKind = (typeof KINDS_OF_STATE)[number];
/** Intercom's ticket type as Relay's: matched by name, or made with its states and fields (a dry run makes none). */
async function ticketType(db: Sql, w: string, run: RunRow, tally: Tally, t: IcTicketType) {
  const known = (await mapped(db, w, "ticket_type", [t.id])).get(t.id);
  const states = (t.ticket_states?.data ?? []).filter((s) => (KINDS_OF_STATE as readonly string[]).includes(s.category));
  const relayStates = async (typeId: string) =>
    (await db.query<{ id: string; kind: StateKind; name: string }>("SELECT id,kind,name FROM ticket_states WHERE workspace_id=$1 AND type_id=$2 AND NOT archived ORDER BY position,id", [w, typeId])).rows;
  // Each of Intercom's states: the one mapped, or Relay's of the same name, or the first of its kind.
  const stateMap = async (typeId: string) => {
    const relay = await relayStates(typeId);
    const known = await mapped(db, w, "ticket_state", states.map((s) => s.id));
    const out = new Map<string, string>();
    for (const s of states) {
      const id = known.get(s.id) ?? relay.find((r) => r.name.toLowerCase() === (s.internal_label ?? "").toLowerCase() && r.kind === s.category)?.id ?? relay.find((r) => r.kind === s.category)?.id ?? relay.find((r) => (s.category === "resolved") === (r.kind === "resolved"))?.id;
      if (id) out.set(s.id, id);
    }
    return out;
  };
  const category = CATEGORY[t.category] ?? "customer";
  if (known) {
    const row = (await db.query<{ name: string; category: string }>("SELECT name,category FROM ticket_types WHERE workspace_id=$1 AND id=$2", [w, known])).rows[0];
    return { id: known, name: row?.name ?? t.name, category: (row?.category ?? category) as typeof category, states: await stateMap(known) };
  }
  tally.read("ticket_type");
  const same = (await db.query<{ id: string; name: string; category: string }>("SELECT id,name,category FROM ticket_types WHERE workspace_id=$1 AND lower(name)=lower($2)", [w, t.name.trim().slice(0, 80)])).rows[0];
  if (same) {
    tally.matched("ticket_type", t.id);
    if (same.category !== category) tally.conflict("ticket_type", t.id, `Relay's ${same.name} is ${same.category.replace("_", "-")}, Intercom's ${category.replace("_", "-")}`);
    if (run.mode === "import") await remember(db, w, "ticket_type", t.id, same.id, run.id);
    const map = await stateMap(same.id);
    if (run.mode === "import") for (const [from, to] of map) await remember(db, w, "ticket_state", from, to, run.id);
    return { id: same.id, name: same.name, category: same.category as typeof category, states: map };
  }
  tally.created("ticket_type", t.id);
  // Its fields: conversation attributes, matched or defined from Intercom's (decision 15).
  const fields: string[] = [];
  for (const a of t.ticket_type_attributes?.data ?? []) {
    if (a.name.startsWith("_default_") || a.archived) continue;
    const id = await conversationAttribute(db, w, run, tally, { name: a.name, data_type: a.data_type, options: (a.input_options?.list_options ?? []).map((o) => o.label) });
    if (id) fields.push(id);
  }
  if (run.mode !== "import") return null;
  const ordered = [...states].sort((a, b) => KINDS_OF_STATE.indexOf(a.category as StateKind) - KINDS_OF_STATE.indexOf(b.category as StateKind));
  const made = await importTicketType(db, w, {
    name: t.name,
    category,
    description: t.description ?? "",
    archived: !!t.archived,
    states: (ordered.length ? ordered : [{ id: "submitted", category: "submitted", internal_label: "Submitted" }, { id: "resolved", category: "resolved", internal_label: "Resolved" }]).map((s) => ({
      name: (s.internal_label ?? s.category).trim(),
      customerLabel: (s.external_label ?? s.internal_label ?? s.category).trim(),
      kind: s.category as StateKind,
      sourceId: s.id,
    })),
    fieldIds: [...new Set(fields)],
  });
  await remember(db, w, "ticket_type", t.id, made.id, run.id);
  for (const s of made.states) if (states.some((x) => x.id === s.sourceId)) await remember(db, w, "ticket_state", s.sourceId, s.id, run.id);
  return { id: made.id, name: t.name.trim().slice(0, 80), category, states: new Map(made.states.map((s) => [s.sourceId, s.id])) };
}

async function writeTickets(db: Sql, w: string, run: RunRow, page: Extract<Page, { stage: "tickets" }>, tally: Tally): Promise<{ stage: Stage; cursor: string | null }> {
  const write = run.mode === "import";
  const ticketsOn = await featureOn(db, w, "tickets_v1");
  const known = await mapped(db, w, "ticket", page.tickets.map((t) => t.id));
  const admins = await adminsOf(db, w);
  const brand = await brandOf(db, w);
  const starter = (await db.query<{ id: string }>("SELECT id FROM teammates WHERE workspace_id=$1 AND principal_id=$2", [w, run.started_by])).rows[0]?.id;
  const projected: string[] = [];
  for (const t of page.tickets) {
    tally.read("ticket");
    if (known.has(t.id)) {
      tally.already("ticket");
      continue;
    }
    if (!ticketsOn || !t.ticket_type || !brand || !starter) {
      tally.skipped("ticket", t.id, !ticketsOn ? "tickets are off in Relay" : !t.ticket_type ? "it has no type" : !brand ? "the workspace has no brand" : "whoever started the run isn't a teammate");
      continue;
    }
    const type = await ticketType(db, w, run, tally, t.ticket_type);
    const category = CATEGORY[t.category] ?? type?.category ?? "customer";
    const internal = category !== "customer";
    const at = (seconds: number | null | undefined) => iso(seconds) ?? iso(t.created_at) ?? new Date().toISOString();
    // A conversation Intercom converted, already imported: it becomes the ticket (no second copy).
    const converted = (await mapped(db, w, "conversation", [t.id])).get(t.id) ?? (await mapped(db, w, "ticket_conversation", [t.id])).get(t.id);
    const contactSource = t.contacts?.contacts?.[0]?.id;
    const identity = internal ? undefined : await identityOf(db, w, contactSource);
    if (!converted && !internal && (!contactSource || (write && !identity))) {
      tally.skipped("ticket", t.id, !contactSource ? "it has no person" : "its person wasn't imported");
      continue;
    }
    const attributes = await conversationValues(db, w, t.ticket_attributes, tally, "ticket", t.id);
    tally.created("ticket", t.id);
    if (!write || !type) continue;
    const stateId = (t.ticket_state && type.states.get(t.ticket_state.id)) || [...type.states.values()][0];
    if (!stateId) {
      tally.conflict("ticket", t.id, "its type has no state to put it in");
      continue;
    }
    const ticket = { typeId: type.id, typeName: type.name, stateId, createdBy: starter, at: at(t.created_at) };
    let id: string;
    if (converted) {
      if ((await db.query("SELECT 1 FROM tickets WHERE workspace_id=$1 AND conversation_id=$2", [w, converted])).rows.length) {
        tally.conflict("ticket", t.id, "its conversation is already a ticket in Relay");
        id = converted;
      } else {
        await importTicketOn(db, w, converted, ticket, attributes);
        id = converted;
      }
    } else {
      const title = String(t.ticket_attributes?._default_title_ ?? "").trim() || `${type.name} ${t.id}`;
      const description = String(t.ticket_attributes?._default_description_ ?? "").trim();
      const list = t.ticket_parts?.ticket_parts ?? [];
      const parts = partsOf(t.id, description ? { at: at(t.created_at), body: description, author: internal ? { type: "admin", id: String(t.admin_assignee_id ?? "unknown") } : { type: "user", id: contactSource ?? "" } } : null, list, admins, page.files, tally, at);
      parts.sort((a, b) => a.at.localeCompare(b.at));
      const state = t.open === false ? "closed" : t.snoozed_until ? "snoozed" : "open";
      id = await importConversation(db, w, {
        brandId: brand,
        identityId: internal ? null : identity!,
        visibility: internal ? "internal" : "customer",
        channel: "messenger",
        title,
        createdAt: at(t.created_at),
        parts,
        final: { status: state, snoozeUntil: state === "snoozed" ? iso(t.snoozed_until) : null, assigned: t.admin_assignee_id ? (admins.get(String(t.admin_assignee_id))?.teammate ?? "") : "", priority: false },
        tagIds: [],
        attributes,
        ticket,
      });
      projected.push(id);
    }
    await remember(db, w, "ticket", t.id, id, run.id);
    // Decision 14: links between a back-office or tracker ticket and what it serves, once both are here.
    for (const o of t.linked_objects?.data ?? []) {
      const other = (await mapped(db, w, "ticket", [String(o.id)])).get(String(o.id)) ?? (await mapped(db, w, "conversation", [String(o.id)])).get(String(o.id));
      if (!other || other === id) continue;
      if (internal) await linkImportedTicket(db, w, id, other, category as "back_office" | "tracker", starter);
      else {
        const theirs = (await db.query<{ category: string }>("SELECT y.category FROM tickets t JOIN ticket_types y ON y.workspace_id=t.workspace_id AND y.id=t.type_id WHERE t.workspace_id=$1 AND t.conversation_id=$2", [w, other])).rows[0]?.category;
        if (theirs === "back_office" || theirs === "tracker") await linkImportedTicket(db, w, other, id, theirs, starter);
      }
    }
  }
  if (projected.length) await enqueueJob(db, w, "analytics.project", { ids: projected }, {});
  return { stage: page.next ? "tickets" : "help_centers", cursor: page.next };
}

/* ---- I3a: the help center and macros (decisions 17 to 19) ------------------------------------ */
/** An article image brought across (PNG or JPEG, 5 MB at most), checked and scanned as uploads are. */
type RehostedImage = { image: ImportedArticleImage } | { why: string };
async function rehostImage(env: ImportEnvironment, w: string, src: string): Promise<RehostedImage> {
  if (!env.storage) return { why: "Relay has no file storage here" };
  let bytes: Uint8Array;
  try {
    const r = await safeFetch(src, env.downloads ?? {}, {}, { maxBytes: 5 * 1024 * 1024, binary: true, timeoutMs: 30_000 });
    if (r.status !== 200 || !r.bytes?.length) return { why: `it couldn't be downloaded (${r.status})` };
    bytes = r.bytes;
  } catch (e) {
    return { why: `it couldn't be downloaded (${e instanceof FetchRefused ? e.code : "error"})` };
  }
  const mime = detectedType(bytes);
  if (mime !== "image/png" && mime !== "image/jpeg") return { why: "it isn't a PNG or JPEG" };
  if ((await env.storage.scan(bytes)) !== "clean") return { why: "the scan rejected it" };
  const id = crypto.randomUUID();
  const checksum = await hex(bytes);
  const cleanKey = `${encodeURIComponent(w)}/${id}/${checksum}/clean`;
  let name = "image";
  try {
    name = decodeURIComponent(new URL(src).pathname.split("/").pop() || "image").slice(0, 200) || "image";
  } catch {}
  await env.storage.putClean(cleanKey, bytes, mime, name);
  return { image: { id, name, mime, size: bytes.length, checksum, cleanKey } };
}
/** The last part of an address's path: Intercom's slug for an article or collection there. */
const slugOf = (url: string | null | undefined) => {
  try {
    const last = new URL(url ?? "").pathname.split("/").filter(Boolean).pop() ?? "";
    return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(last) && last.length <= 80 ? last : null;
  } catch {
    return null;
  }
};
const localeOf = (l: unknown) => {
  try {
    return validLocale(l);
  } catch {
    return null;
  }
};
const starterOf = async (db: Sql, w: string, run: RunRow) => (await db.query<{ id: string }>("SELECT id FROM teammates WHERE workspace_id=$1 AND principal_id=$2", [w, run.started_by])).rows[0]?.id;

async function writeHelpCenters(db: Sql, w: string, run: RunRow, page: Extract<Page, { stage: "help_centers" }>, tally: Tally): Promise<{ stage: Stage; cursor: string | null }> {
  const write = run.mode === "import";
  if (!(await featureOn(db, w, "help_center_v1"))) {
    for (const c of page.centers) {
      tally.read("help_center");
      tally.skipped("help_center", String(c.id), "help centers are off in Relay");
    }
    return { stage: "articles", cursor: null };
  }
  // Each Intercom help center on the brand of its name, or the default brand (decision 18).
  for (const c of page.centers) {
    const id = String(c.id);
    tally.read("help_center");
    if ((await mapped(db, w, "help_center", [id])).has(id)) {
      tally.already("help_center");
      continue;
    }
    const name = (c.display_name ?? "").trim() || (c.identifier ?? "").trim() || "Help center";
    const brand =
      (await db.query<{ id: string }>("SELECT id FROM brands WHERE workspace_id=$1 AND lower(name)=lower($2) ORDER BY id LIMIT 1", [w, name])).rows[0]?.id ?? (await brandOf(db, w));
    if (!brand) {
      tally.skipped("help_center", id, "the workspace has no brand");
      continue;
    }
    const locales = [...new Set((c.locales ?? []).map(localeOf).filter((l): l is string => !!l))];
    const has = (await db.query<{ id: string }>("SELECT id FROM help_centers WHERE workspace_id=$1 AND brand_id=$2", [w, brand])).rows[0]?.id;
    if (has) {
      tally.matched("help_center", id);
      tally.conflict("help_center", id, "its brand has a help center already; its collections join that one");
      if (write) await remember(db, w, "help_center", id, has, run.id);
      continue;
    }
    tally.created("help_center", id);
    if (!write) continue;
    try {
      const made = await importHelpCenter(db, w, { brandId: brand, name, slugFrom: c.identifier ?? name, defaultLocale: locales[0] ?? "en", locales: locales.length ? locales : ["en"] });
      await remember(db, w, "help_center", id, made.id, run.id);
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      tally.conflict("help_center", id, e.message);
    }
  }
  // Collections, parents first. Relay has collections and sections; deeper ones join their section.
  const byId = new Map(page.collections.map((c) => [String(c.id), c]));
  const chain = (c: IcCollection) => {
    const out = [c];
    for (let x = c; x.parent_id != null && byId.has(String(x.parent_id)) && out.length < 20; ) out.unshift((x = byId.get(String(x.parent_id))!));
    return out;
  };
  const fallbackCenter = String((page.centers.find((c) => c.default) ?? page.centers[0])?.id ?? "");
  const ordered = [...page.collections].sort((a, b) => chain(a).length - chain(b).length || (a.order ?? 0) - (b.order ?? 0));
  for (const c of ordered) {
    const id = String(c.id);
    tally.read("collection");
    if ((await mapped(db, w, "collection", [id])).has(id)) {
      tally.already("collection");
      continue;
    }
    const path = chain(c);
    const top = path[0];
    const centerSource = String(top.help_center_id ?? fallbackCenter);
    const centerId = (await mapped(db, w, "help_center", [centerSource])).get(centerSource);
    if (path.length > 2) {
      // Deeper than a section: its articles join the section it's in.
      const section = String(path[1].id);
      tally.matched("collection", id);
      tally.conflict("collection", id, `nested deeper than Relay's sections; its articles join collection ${section}`);
      const node = (await mapped(db, w, "collection", [section])).get(section);
      if (write && node) await remember(db, w, "collection", id, node, run.id);
      continue;
    }
    if (write && !centerId) {
      tally.skipped("collection", id, "its help center wasn't brought across");
      continue;
    }
    tally.created("collection", id);
    if (!write) continue;
    const parent = path.length === 2 ? (await mapped(db, w, "collection", [String(top.id)])).get(String(top.id)) : null;
    if (path.length === 2 && !parent) {
      tally.conflict("collection", id, "its parent wasn't brought across");
      continue;
    }
    const center = (await db.query<{ default_locale: string; locales: string[] }>("SELECT default_locale,locales FROM help_centers WHERE workspace_id=$1 AND id=$2", [w, centerId])).rows[0];
    const translated = (l: string) => {
      const t = c.translated_content?.[l];
      return t && typeof t === "object" ? t : null;
    };
    const locales = center.locales
      .map((l) => {
        const t = translated(l);
        const name = (t?.name ?? (l === center.default_locale || l === (c.default_locale ?? center.default_locale) ? c.name : "") ?? "").trim();
        return name ? { locale: l, name, description: (t?.description ?? (l === center.default_locale ? c.description : "") ?? "").trim(), oldSlug: l === center.default_locale ? slugOf(c.url) : null } : null;
      })
      .filter((x): x is NonNullable<typeof x> => !!x);
    if (!locales.some((l) => l.locale === center.default_locale)) locales.unshift({ locale: center.default_locale, name: c.name.trim() || "Collection", description: (c.description ?? "").trim(), oldSlug: slugOf(c.url) });
    const node = await importHelpNode(db, w, { centerId: centerId!, parentId: parent ?? null, position: c.order ?? 0, locales });
    await remember(db, w, "collection", id, node, run.id);
  }
  return { stage: "articles", cursor: null };
}

async function writeArticles(db: Sql, w: string, run: RunRow, page: Extract<Page, { stage: "articles" }>, tally: Tally): Promise<{ stage: Stage; cursor: string | null }> {
  const write = run.mode === "import";
  const next: Stage = page.next ? "articles" : "macros";
  if (!(await featureOn(db, w, "knowledge_v1"))) {
    for (const a of page.articles) {
      tally.read("article");
      tally.skipped("article", String(a.id), "knowledge is off in Relay");
    }
    return { stage: next, cursor: page.next };
  }
  const centers = await featureOn(db, w, "help_center_v1");
  const admins = await adminsOf(db, w);
  const starter = await starterOf(db, w, run);
  for (const a of page.articles) {
    const id = String(a.id);
    tally.read("article");
    if ((await mapped(db, w, "article", [id])).has(id)) {
      tally.already("article");
      continue;
    }
    // Each language: Intercom's own, then its translations.
    const contents: [string, IcArticleContent][] = [[a.default_locale ?? "en", a]];
    for (const [k, v] of Object.entries(a.translated_content ?? {})) if (v && typeof v === "object" && k !== (a.default_locale ?? "en")) contents.push([k, v]);
    const images = new Map<string, ImportedArticleImage>();
    const locales: ImportedArticleLocale[] = [];
    const dropped = new Set<string>();
    for (const [raw, c] of contents) {
      const locale = localeOf(raw);
      if (!locale || !(c.title ?? "").trim()) continue;
      const srcs = new Map<string, string>();
      for (const src of imagesIn(c.body)) {
        const r = page.images[src];
        tally.read("attachment");
        if (r && "image" in r) {
          images.set(src, r.image);
          srcs.set(src, r.image.id);
          tally.created("attachment", id);
        } else tally.skipped("attachment", id, r?.why ?? "it couldn't be downloaded");
      }
      const converted = htmlToDoc(c.body, { article: true, images: srcs });
      for (const d of converted.dropped) dropped.add(d);
      const published = c.state === "published";
      if (published && !converted.doc) tally.conflict("article", id, `its ${locale} version is published in Intercom but empty, so it's a draft`);
      locales.push({ locale, title: String(c.title).trim(), body: converted.doc, published, oldSlug: slugOf(c.url) });
    }
    if (!locales.length) {
      tally.skipped("article", id, "it has no title in any language");
      continue;
    }
    if (dropped.size) tally.conflict("article", id, `brought across without ${[...dropped].join(", ")}`);
    const audience = a.help_center_audience === "all_users" || a.help_center_audience === "restricted" ? "signed_in" : "public";
    if (a.help_center_audience === "restricted") tally.conflict("article", id, "its audience was restricted in Intercom; it's for signed-in customers here");
    const nodes = centers ? [...(await mapped(db, w, "collection", (a.parent_ids ?? []).map(String))).values()] : [];
    tally.created("article", id);
    if (!write || !starter) continue;
    const owner = a.author_id ? (admins.get(String(a.author_id))?.teammate ?? starter) : starter;
    const recordId = crypto.randomUUID();
    await importArticle(db, w, { id: recordId, ownerId: owner, audience, forHelpCenter: nodes.length > 0, locales, images: [...new Map([...images.values()].map((i) => [i.id, i])).values()] });
    for (const node of new Set(nodes)) await importPlacement(db, w, node, recordId);
    await remember(db, w, "article", id, recordId, run.id);
  }
  return { stage: next, cursor: page.next };
}

async function writeMacros(db: Sql, w: string, run: RunRow, page: Extract<Page, { stage: "macros" }>, tally: Tally): Promise<{ stage: Stage; cursor: string | null }> {
  const write = run.mode === "import";
  if (page.unavailable) {
    tally.read("macro");
    tally.skipped("macro", "macros", page.unavailable);
    return { stage: "done", cursor: null };
  }
  const starter = await starterOf(db, w, run);
  for (const m of page.macros) {
    tally.read("macro");
    if ((await mapped(db, w, "macro", [m.id])).has(m.id)) {
      tally.already("macro");
      continue;
    }
    const name = (m.name ?? "").trim().slice(0, 80);
    const same = name ? (await db.query<{ id: string }>("SELECT id FROM macros WHERE workspace_id=$1 AND shared AND NOT archived AND lower(name)=lower($2)", [w, name])).rows[0]?.id : undefined;
    if (same) {
      tally.matched("macro", m.id);
      if (write) await remember(db, w, "macro", m.id, same, run.id);
      continue;
    }
    const converted = m.body ? htmlToDoc(m.body, { variables: true }) : htmlToDoc((m.body_text ?? "").replace(/\n/g, "<br>"), { variables: true });
    if (!name || !converted.doc) {
      tally.skipped("macro", m.id, !name ? "it has no name" : "it has no text");
      continue;
    }
    if (m.visible_to === "specific_teams") tally.conflict("macro", m.id, "Intercom showed it only to some teams; Relay can't, so it's shared");
    if (converted.dropped.length) tally.conflict("macro", m.id, `brought across without ${converted.dropped.join(", ")}`);
    tally.created("macro", m.id);
    if (!write || !starter) continue;
    await remember(db, w, "macro", m.id, await importMacro(db, w, { name, body: converted.doc, ownerId: starter }), run.id);
  }
  return { stage: page.next ? "macros" : "done", cursor: page.next };
}

/** The verification report: what was read against what was written, per kind, and the id map. */
async function verify(db: Sql, w: string, run: RunRow) {
  const out: string[] = [];
  for (const kind of KINDS) {
    const c = run.counts[kind];
    if (!c) continue;
    const accounted = c.created + c.matched + c.already + c.skipped;
    if (accounted !== c.read) out.push(`${kind}: read ${c.read}, accounted for ${accounted}`);
    if (run.mode === "import" && kind !== "admin" && kind !== "part" && kind !== "attachment") {
      const inMap = Number((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM import_map WHERE workspace_id=$1 AND source='intercom' AND object_type=$2", [w, kind])).rows[0].n);
      if (inMap < c.created + c.matched) out.push(`${kind}: ${c.created + c.matched} imported this run, ${inMap} in the id map`);
    }
  }
  return out;
}

/** The job `import.run`: one step of a run. */
export async function runImport(connect: Connect, env: ImportEnvironment, job: Job): Promise<{ done: boolean; result: Record<string, unknown> }> {
  const w = job.workspace_id,
    runId = String(job.payload.runId);
  const loaded = await tenant(connect, w, async (db) => {
    const run = (await db.query<RunRow>("SELECT id,mode,status,started_by,checkpoint,counts,report FROM import_runs WHERE workspace_id=$1 AND id=$2", [w, runId])).rows[0];
    const conn = (await db.query<{ region: Region; token_sealed: string }>("SELECT region,token_sealed FROM import_connections WHERE workspace_id=$1", [w])).rows[0];
    return { run, conn };
  });
  const { run, conn } = loaded;
  if (!run || run.status !== "running") return { done: true, result: { runId, status: run?.status ?? "missing" } };
  const fail = async (error: string) => {
    await tenant(connect, w, (db) => db.query("UPDATE import_runs SET status='failed',error=$3,updated_at=now(),finished_at=now() WHERE workspace_id=$1 AND id=$2 AND status='running'", [w, runId, error.slice(0, 500)]));
    return { done: true, result: { runId, status: "failed" } };
  };
  if (!conn) return fail("The Intercom connection was removed.");
  const cp = run.checkpoint;
  if (cp.waitUntil && cp.waitUntil > Date.now()) {
    await new Promise((r) => setTimeout(r, Math.min(5000, cp.waitUntil! - Date.now())));
    return { done: false, result: { runId, waiting: true } };
  }
  const stage: Stage = cp.stage ?? "admins";
  let page: Page | null = null;
  if (stage !== "done") {
    const client = intercomClient(await unseal(env.key, w, ...SEAL, conn.token_sealed), conn.region, env.intercom);
    try {
      page = await fetchPage(
        client,
        stage,
        cp.cursor ?? null,
        (owner, groups) => rehostAll(env, w, owner, groups, run.mode === "import"),
        (src) => (run.mode === "import" ? rehostImage(env, w, src) : Promise.resolve({ image: { id: crypto.randomUUID(), name: "", mime: "", size: 0, checksum: "", cleanKey: "" } })),
      );
    } catch (e) {
      if (!(e instanceof IntercomError)) throw e;
      if (e.code === "UNAUTHORIZED" || e.code === "FORBIDDEN") return fail(words(e));
      // An expired company scroll starts again from the beginning; the id map skips what's done.
      const restart = stage === "companies" && e.code === "NOT_FOUND";
      const failures = restart ? 0 : (cp.failures ?? 0) + 1;
      if (failures >= 5) return fail(words(e) + " Five tries in a row failed; start the run again to carry on.");
      const checkpoint: Checkpoint = { ...cp, failures, ...(restart ? { cursor: null } : {}), ...(e.code === "RATE_LIMITED" ? { waitUntil: e.retryAt } : {}) };
      await tenant(connect, w, (db) => db.query("UPDATE import_runs SET checkpoint=$3,updated_at=now() WHERE workspace_id=$1 AND id=$2 AND status='running'", [w, runId, JSON.stringify(checkpoint)]));
      return { done: false, result: { runId, retrying: e.code } };
    }
  }
  return tenant(connect, w, async (db) => {
    // Still running (it may have been paused or cancelled while Intercom answered), locked for this step.
    const current = (await db.query<RunRow>("SELECT id,mode,status,started_by,checkpoint,counts,report FROM import_runs WHERE workspace_id=$1 AND id=$2 FOR UPDATE", [w, runId])).rows[0];
    if (!current || current.status !== "running" || JSON.stringify(current.checkpoint) !== JSON.stringify(cp)) return { done: true, result: { runId, status: current?.status } };
    // As the teammate who started it, while they still may (the audit log's actor too).
    try {
      await authorize(db, w, current.started_by, "workspace.manage");
    } catch {
      await db.query("UPDATE import_runs SET status='failed',error=$3,updated_at=now(),finished_at=now() WHERE workspace_id=$1 AND id=$2", [w, runId, "Whoever started the run can no longer manage the workspace."]);
      return { done: true, result: { runId, status: "failed" } };
    }
    if (current.mode === "import") await db.query("SELECT set_config('relay.importing','on',true)");
    const report: Report = { ...current.report, examples: current.report.examples ?? {} };
    const tally = new Tally(current.counts, report);
    let to: { stage: Stage; cursor: string | null; attrs?: Checkpoint["attrs"] } = { stage: "done", cursor: null };
    if (page) to = await writePage(db, w, current, page, tally);
    const checkpoint: Checkpoint = { stage: to.stage, cursor: to.cursor, failures: 0, attrs: to.attrs ?? cp.attrs };
    if (to.stage === "done") {
      report.discrepancies = await verify(db, w, { ...current, counts: current.counts });
      await db.query("UPDATE import_runs SET status='succeeded',checkpoint=$3,counts=$4,report=$5,updated_at=now(),finished_at=now() WHERE workspace_id=$1 AND id=$2", [w, runId, JSON.stringify(checkpoint), JSON.stringify(current.counts), JSON.stringify(report)]);
      return { done: true, result: { runId, status: "succeeded" } };
    }
    await db.query("UPDATE import_runs SET checkpoint=$3,counts=$4,report=$5,updated_at=now() WHERE workspace_id=$1 AND id=$2", [w, runId, JSON.stringify(checkpoint), JSON.stringify(current.counts), JSON.stringify(report)]);
    return { done: false, result: { runId, stage: to.stage } };
  });
}

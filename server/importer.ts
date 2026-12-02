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
import { importConversation, type ImportedPart } from "./conversations";
import {
  IntercomError,
  intercomClient,
  type IcAdmin,
  type IcCompany,
  type IcAuthor,
  type IcContact,
  type IcConversation,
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
 * TODO(phase 17 I2b): attachments re-hosted, conversation attributes and tickets. TODO(phase 17
 * I3): the help center, macros, the cutover runbook and the 100,000-conversation acceptance run.
 */
export type ImportEnvironment = {
  /** RELAY_CONNECTOR_KEY, which seals the token. */
  key: string;
  /** Tests and the local relay: the stand-in's address and loopback host. Never set when deployed. */
  intercom?: IntercomPolicy;
};
export const IMPORT_FLAG = "import_v1";
const SEAL = ["import:intercom", "token"] as const;
const STAGES = ["admins", "tags", "attributes", "companies", "contacts", "conversations"] as const;
type Stage = (typeof STAGES)[number] | "done";
const KINDS = ["admin", "tag", "contact_attribute", "company_attribute", "company", "contact", "conversation", "part"] as const;
type Kind = (typeof KINDS)[number];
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

async function mapped(db: Sql, w: string, kind: Kind, sourceIds: string[]) {
  const rows = (await db.query<{ source_id: string; relay_id: string }>("SELECT source_id,relay_id FROM import_map WHERE workspace_id=$1 AND source='intercom' AND object_type=$2 AND source_id=ANY($3::text[])", [w, kind, sourceIds])).rows;
  return new Map(rows.map((r) => [r.source_id, r.relay_id]));
}
async function remember(db: Sql, w: string, kind: Kind, sourceId: string, relayId: string, runId: string) {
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
  | { stage: "attributes"; contact: IcDataAttribute[]; company: IcDataAttribute[] }
  | { stage: "companies"; companies: IcCompany[]; next: string | null }
  | { stage: "contacts"; contacts: (IcContact & { tagIds: string[]; companyIds: string[] })[]; next: string | null }
  | { stage: "conversations"; conversations: IcConversation[]; next: string | null };

async function fetchPage(client: IntercomClient, stage: Exclude<Stage, "done">, cursor: string | null): Promise<Page> {
  if (stage === "admins") return { stage, admins: (await client.get<{ admins: IcAdmin[] }>("/admins")).admins ?? [] };
  if (stage === "tags") return { stage, tags: (await client.get<{ data: IcTag[] }>("/tags")).data ?? [] };
  if (stage === "attributes") {
    const custom = async (model: string) => ((await client.get<{ data: IcDataAttribute[] }>("/data_attributes", { model })).data ?? []).filter((a) => a.custom && !a.archived);
    return { stage, contact: await custom("contact"), company: await custom("company") };
  }
  if (stage === "companies") {
    const r = await client.get<IcScroll<IcCompany>>("/companies/scroll", { scroll_param: cursor ?? undefined });
    return { stage, companies: r.data ?? [], next: r.data?.length ? (r.scroll_param ?? null) : null };
  }
  if (stage === "conversations") {
    const list = await client.get<IcPaged<{ id: string }> & { conversations?: { id: string }[] }>("/conversations", { per_page: PER_CONVERSATIONS, starting_after: cursor ?? undefined });
    const conversations: IcConversation[] = [];
    for (const c of list.conversations ?? list.data ?? []) conversations.push(await client.get<IcConversation>(`/conversations/${encodeURIComponent(c.id)}`, { display_as: "plaintext" }));
    return { stage, conversations, next: list.pages?.next?.starting_after ?? null };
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
    return { stage: next("attributes"), cursor: null, attrs };
  }
  if (page.stage === "conversations") return writeConversations(db, w, run, page, tally);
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
type Author = { customer: true } | { customer: false; id: string; name: string };
function authorOf(a: IcAuthor | null | undefined, admins: Map<string, { teammate: string | null; name: string }>): Author {
  const type = a?.type ?? "";
  if (type === "user" || type === "lead" || type === "contact") return { customer: true };
  const id = String(a?.id ?? "unknown");
  if (type === "bot") return { customer: false, id: "intercom-bot:" + id, name: `${(a?.name ?? "").trim() || "Bot"} (Intercom)` };
  const admin = admins.get(id);
  if (admin?.teammate) return { customer: false, id: admin.teammate, name: admin.name };
  return { customer: false, id: "intercom:" + id, name: (admin?.name ?? a?.name ?? "").trim() || "Former teammate" };
}
/** A part's text, or its attachments' names when it has only those (I2b re-hosts the files). */
function textOf(body: string | null | undefined, attachments: { name?: string | null }[] | null | undefined) {
  const text = (body ?? "").replace(/\r\n/g, "\n").trim().slice(0, 50_000);
  if (text) return text;
  const names = (attachments ?? []).map((a) => (a.name ?? "").trim()).filter(Boolean);
  return names.length ? `(Attachment: ${names.join(", ")})` : "";
}
const STATE_PARTS: Record<string, "open" | "closed" | "snoozed"> = { open: "open", close: "closed", snoozed: "snoozed", unsnoozed: "open", timer_unsnooze: "open" };
const ASSIGN_PARTS = new Set(["assignment", "default_assignment", "away_mode_assignment", "assign_and_reopen", "assign_and_unsnooze", "admin_assignment"]);

async function writeConversations(db: Sql, w: string, run: RunRow, page: Extract<Page, { stage: "conversations" }>, tally: Tally): Promise<{ stage: Stage; cursor: string | null }> {
  const write = run.mode === "import";
  const known = await mapped(db, w, "conversation", page.conversations.map((c) => c.id));
  const admins = new Map(
    (await db.query<{ source_id: string; teammate_id: string | null; name: string }>("SELECT source_id,teammate_id,name FROM import_admins WHERE workspace_id=$1 AND source='intercom'", [w])).rows.map((a) => [
      a.source_id,
      { teammate: a.teammate_id, name: a.name },
    ]),
  );
  const brand = (await db.query<{ id: string }>("SELECT id FROM brands WHERE workspace_id=$1 ORDER BY (id='default') DESC,id LIMIT 1", [w])).rows[0]?.id;
  const email = (await featureOn(db, w, "channels_v1")) && (await featureOn(db, w, "channel_email_v1"));
  const projected: string[] = [];
  for (const c of page.conversations) {
    tally.read("conversation");
    if (known.has(c.id)) {
      tally.already("conversation");
      continue;
    }
    const contactSource = c.contacts?.contacts?.[0]?.id;
    const contact = contactSource ? (await mapped(db, w, "contact", [contactSource])).get(contactSource) : undefined;
    const identity = contact
      ? (await db.query<{ id: string }>("SELECT m.identity_id AS id FROM identity_contact_mappings m JOIN identities i ON i.workspace_id=m.workspace_id AND i.id=m.identity_id WHERE m.workspace_id=$1 AND m.contact_id=$2 ORDER BY (i.kind='user') DESC,i.id LIMIT 1", [w, contact])).rows[0]?.id
      : undefined;
    if (!contactSource || !brand || (write && !identity)) {
      tally.skipped("conversation", c.id, !contactSource ? "it has no person" : !brand ? "the workspace has no brand" : "its person wasn't imported");
      continue;
    }
    // Decision 10: email stays email where Relay has it; anything else Relay hasn't set up is messenger history.
    const sourceType = c.source?.type ?? "conversation";
    const channel = sourceType === "email" && email ? "email" : "messenger";
    if (sourceType !== "conversation" && sourceType !== "chat" && channel === "messenger") tally.conflict("conversation", c.id, `arrived on Intercom's ${sourceType}, kept as messenger history`);
    const parts: ImportedPart[] = [];
    const add = (part: ImportedPart) => {
      tally.read("part");
      parts.push(part);
      tally.created("part", "");
    };
    const at = (seconds: number | null | undefined) => iso(seconds) ?? iso(c.created_at) ?? new Date().toISOString();
    // The opening message.
    const first = textOf(c.source?.body, c.source?.attachments);
    const opener = authorOf(c.source?.author, admins);
    const subject = c.source?.subject ? { subject: String(c.source.subject).slice(0, 500) } : {};
    if (first) add(opener.customer ? { kind: "customer_message", at: at(c.created_at), body: first, data: subject } : { kind: "teammate_reply", at: at(c.created_at), body: first, author: opener, data: subject });
    for (const p of c.conversation_parts?.conversation_parts ?? []) {
      const who = authorOf(p.author, admins);
      const named = who.customer ? null : { id: who.id, name: who.name };
      if (p.part_type === "comment" || p.part_type === "note") {
        const body = textOf(p.body, p.attachments);
        if (!body) {
          tally.read("part");
          tally.skipped("part", p.id, "empty");
          continue;
        }
        if (p.part_type === "note" && !named) {
          tally.read("part");
          tally.skipped("part", p.id, "a note with no teammate as its author");
        } else if (p.part_type === "note" && named) add({ kind: "internal_note", at: at(p.created_at), body, author: named });
        else add(named ? { kind: "teammate_reply", at: at(p.created_at), body, author: named } : { kind: "customer_message", at: at(p.created_at), body });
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
    const total = c.conversation_parts?.total_count ?? 0;
    const got = c.conversation_parts?.conversation_parts?.length ?? 0;
    if (total > got) tally.conflict("conversation", c.id, `Intercom sent ${got} of its ${total} parts`);
    const rating = c.conversation_rating?.rating;
    if (typeof rating === "number" && rating >= 1 && rating <= 5)
      add({ kind: "rating", at: at(c.conversation_rating?.created_at ?? c.updated_at), value: Math.round(rating), remark: c.conversation_rating?.remark ? String(c.conversation_rating.remark).slice(0, 5000) : null });
    parts.sort((a, b) => a.at.localeCompare(b.at));
    tally.created("conversation", c.id);
    if (!write) continue;
    const state = c.state === "closed" ? "closed" : c.state === "snoozed" ? "snoozed" : "open";
    const assignee = c.admin_assignee_id ? (admins.get(String(c.admin_assignee_id))?.teammate ?? "") : "";
    const tags = await mapped(db, w, "tag", (c.tags?.tags ?? []).map((t) => t.id));
    const live = [];
    for (const tagId of tags.values()) if (!(await db.query<{ a: boolean }>("SELECT archived_at IS NOT NULL AS a FROM tags WHERE workspace_id=$1 AND id=$2", [w, tagId])).rows[0]?.a) live.push(tagId);
    const id = await importConversation(db, w, {
      brandId: brand,
      identityId: identity!,
      channel,
      title: (c.title ?? "").trim() || (c.source?.subject ?? "").trim() || first.slice(0, 70),
      createdAt: at(c.created_at),
      parts,
      final: { status: state, snoozeUntil: state === "snoozed" ? iso(c.snoozed_until) : null, assigned: assignee, priority: c.priority === "priority" },
      tagIds: live,
    });
    await remember(db, w, "conversation", c.id, id, run.id);
    projected.push(id);
  }
  // Reporting's projection reads by recent change; imported history is older, so it's named.
  if (projected.length) await enqueueJob(db, w, "analytics.project", { ids: projected }, {});
  return { stage: page.next ? "conversations" : "done", cursor: page.next };
}

/** The verification report: what was read against what was written, per kind, and the id map. */
async function verify(db: Sql, w: string, run: RunRow) {
  const out: string[] = [];
  for (const kind of KINDS) {
    const c = run.counts[kind];
    if (!c) continue;
    const accounted = c.created + c.matched + c.already + c.skipped;
    if (accounted !== c.read) out.push(`${kind}: read ${c.read}, accounted for ${accounted}`);
    if (run.mode === "import" && kind !== "admin" && kind !== "part") {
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
      page = await fetchPage(client, stage, cp.cursor ?? null);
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

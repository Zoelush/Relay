import { mergeContactAttributes, replaceContactAttributes, unmergeContactAttributes } from "./contact-attributes";
import { assert, digest, type Sql } from "./db";
import { capabilities } from "./policy";
import { wrapIdentityKey } from "./identity";
import { refreshIdentityUnread } from "./unread";
import { recordAudit } from "./audit";
import { mergeCompanies, unmergeCompanies } from "./companies";
import { mergeTags, unmergeTags } from "./people-tags";

export async function seedFoundation(
  db: Sql,
  workspace: string,
  owner: string,
  options: {
    origins: string[];
    master: string;
    identitySecret: Uint8Array;
    enable?: boolean;
    /** Phase 17 L1a: a real workspace's name (the demo and tests are "Relay"). */
    name?: string;
    /**
     * Phase 17 L1a: a workspace made for a customer has no placeholder teammate: its owner joins by
     * the invitation, so nobody holds a seat they didn't take.
     */
    placeholderTeammate?: boolean;
    /** Phase 17 L1a: every product flag on (the plan still decides what's included). */
    allFeatures?: boolean;
  },
) {
  const name = options.name ?? "Relay";
  await db.query(
    `INSERT INTO workspace(id,workspace_id,owner_id,brand,greeting,color,availability,timezone,locale) VALUES($1,$1,$2,$3,'How can we help?','#087a57','', 'UTC','en') ON CONFLICT DO NOTHING`,
    [workspace, owner, name],
  );
  // Phase 16 C8a: a new workspace starts on Enterprise until billing's trials (C10).
  await db.query("INSERT INTO workspace_plans(workspace_id) VALUES($1) ON CONFLICT DO NOTHING", [workspace]);
  for (const role of ["owner", "admin", "agent"]) {
    await db.query(
      "INSERT INTO roles(workspace_id,id,name) VALUES($1,$2,$2) ON CONFLICT DO NOTHING",
      [workspace, role],
    );
    for (const cap of capabilities.filter(
      (c) =>
        role !== "agent" ||
        [
          "conversations.reply",
          "conversations.note",
          "conversations.read",
          "conversations.manage",
          "contacts.personal_data",
          "macros.use",
        ].includes(c),
    ))
      await db.query(
        "INSERT INTO role_capabilities(workspace_id,role_id,capability) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
        [workspace, role, cap],
      );
  }
  if (options.placeholderTeammate !== false)
    await db.query(
      `INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES($1,'owner',$2,'Support teammate','owner') ON CONFLICT DO NOTHING`,
      [workspace, owner],
    );
  await db.query(
    "INSERT INTO brands(workspace_id,id,name,settings) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING",
    [
      workspace,
      "default",
      name,
      JSON.stringify({
        allowedOrigins: options.origins,
        color: "#087a57",
        theme: "auto",
        position: "right",
        shape: "rounded",
        locale: "en",
        allowVisitors: true,
        requireSearch: false,
        directConversation: false,
        teamIntroduction: "Talk to our support team",
        outOfHours:
          "We are away. Leave a message and we will reply when we return.",
        officeHours: {
          timezone: "UTC",
          weekly: {
            "1": [["09:00", "17:00"]],
            "2": [["09:00", "17:00"]],
            "3": [["09:00", "17:00"]],
            "4": [["09:00", "17:00"]],
            "5": [["09:00", "17:00"]],
          },
        },
        homeBlocks: [{ type: "start" }, { type: "recent" }],
      }),
    ],
  );
  await db.query(
    "INSERT INTO identity_keys(workspace_id,kid,slot,wrapped_key) VALUES($1,$2,1,$3) ON CONFLICT DO NOTHING",
    [
      workspace,
      "initial",
      await wrapIdentityKey(
        options.identitySecret,
        options.master,
        workspace,
        "initial",
      ),
    ],
  );
  await db.query(
    "INSERT INTO business_calendars(workspace_id,id,version,timezone,schedule) SELECT workspace_id,'default',1,settings->'officeHours'->>'timezone',settings->'officeHours' FROM brands WHERE workspace_id=$1 AND id='default' ON CONFLICT DO NOTHING",
    [workspace],
  );
  await db.query(
    "UPDATE brands SET settings=settings||jsonb_build_object('calendarId','default','calendarVersion',1) WHERE workspace_id=$1 AND id='default' AND NOT settings ? 'calendarId'",
    [workspace],
  );
  // Named, so it can be listed and republished (migration 0024 named older ones the same way).
  await db.query(
    "INSERT INTO calendars(workspace_id,id,name,current_version) SELECT $1,'default','Office hours',1 WHERE EXISTS(SELECT 1 FROM business_calendars WHERE workspace_id=$1 AND id='default' AND version=1) ON CONFLICT DO NOTHING",
    [workspace],
  );
  for (const flag of [
    "storage_postgres",
    "people_v1",
    "conversations_v1",
    "messenger_v2",
    "agent_inbox_v1",
  ])
    await db.query(
      "INSERT INTO workspace_features(workspace_id,name,enabled) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      [workspace, flag, options.enable ?? options.allFeatures ?? false],
    );
  for (const flag of [
    "agent_inbox_views_v1",
    "tickets_v1",
    "sla_v1",
    "portal_v1",
    "routing_v1",
    "knowledge_v1",
    "help_center_v1",
    "knowledge_sync_v1",
    "knowledge_index_v1",
    "settings_v1",
    "knowledge_health_v1",
    "ai_agent_v1",
    "messenger_v3",
    "zoe_review_v1",
    "zoe_monitors_v1",
    "ai_actions_v1",
    "workflows_v1",
    "channels_v1",
    "channel_email_v1",
    "channel_whatsapp_v1",
    "channel_sms_v1",
    "channel_facebook_v1",
    "channel_instagram_v1",
    "channel_slack_v1",
    "channel_discord_v1",
    "channel_voice_v1",
    "segments_v1",
    "custom_objects_v1",
    "import_v1",
    "outbound_v1",
    "outbound_email_v1", "outbound_post_v1", "outbound_broadcast_v1", "outbound_ab_v1", "outbound_news_v1", "outbound_survey_v1", "outbound_survey_email_v1", "outbound_tooltip_v1", "outbound_checklist_v1", "outbound_tour_v1", "outbound_builder_v1", "outbound_series_v1", "outbound_workflows_v1", "outbound_recognise_v1",
    "reports_v1",
    "developer_api_v1",
    "security_v1",
    "ai_providers_v1",
    "billing_v1",
    // Settings › Inbox › Assignments › General (docs/SETTINGS_STEP6.md).
    "assignments_general_v1",
    // Phase 10: the agent copilot (docs/COPILOT_STEP1.md).
    "copilot_v1",
  ])
    await db.query(
      "INSERT INTO workspace_features(workspace_id,name,enabled) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      [workspace, flag, options.allFeatures ?? false],
    );
}

export async function resolveContact(
  db: Sql,
  workspace: string,
  contactId: string,
): Promise<string> {
  const seen = new Set<string>();
  let id = contactId;
  while (!seen.has(id) && seen.size < 32) {
    seen.add(id);
    const row = (
      await db.query<{ merged_into_contact_id: string | null }>(
        "SELECT merged_into_contact_id FROM contacts WHERE workspace_id=$1 AND id=$2",
        [workspace, id],
      )
    ).rows[0];
    assert(row, "CONTACT_NOT_FOUND", "Contact unavailable.", 404);
    if (!row.merged_into_contact_id) return id;
    id = row.merged_into_contact_id;
  }
  throw new Error("Contact redirect cycle");
}
export async function getIdentity(
  db: Sql,
  workspace: string,
  kind: "anonymous" | "user",
  identifier: string,
  profile: { name?: string; email?: string } = {},
) {
  const hash = await digest(identifier);
  // A transaction-scoped advisory lock serializes creation across worker requests.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
    workspace + ":" + kind + ":" + hash,
  ]);
  const existing = (
    await db.query<{ id: string; contact_id: string }>(
      "SELECT i.id,m.contact_id FROM identities i JOIN identity_contact_mappings m ON m.workspace_id=i.workspace_id AND m.identity_id=i.id WHERE i.workspace_id=$1 AND i.kind=$2 AND i.identifier_hash=$3",
      [workspace, kind, hash],
    )
  ).rows[0];
  if (existing)
    return {
      identityId: existing.id,
      contactId: await resolveContact(db, workspace, existing.contact_id),
    };
  const contactId = crypto.randomUUID(),
    identityId = crypto.randomUUID();
  await db.query(
    "INSERT INTO contacts(workspace_id,id,role,name,external_id) VALUES($1,$2,$3,$4,$5)",
    [
      workspace,
      contactId,
      kind === "user" ? "user" : profile.email ? "lead" : "visitor",
      profile.name ?? "",
      kind === "user" ? identifier : null,
    ],
  );
  if (profile.email)
    await db.query(
      "INSERT INTO contact_emails(workspace_id,contact_id,email,verified) VALUES($1,$2,$3,$4)",
      [workspace, contactId, profile.email, kind === "user"],
    );
  await db.query(
    "INSERT INTO identities(workspace_id,id,kind,identifier_hash) VALUES($1,$2,$3,$4)",
    [workspace, identityId, kind, hash],
  );
  await db.query(
    "INSERT INTO identity_contact_mappings(workspace_id,identity_id,contact_id) VALUES($1,$2,$3)",
    [workspace, identityId, contactId],
  );
  return { identityId, contactId };
}
/**
 * Phase 13 O1: what a merged contact declined still holds for the one it joined (its opt-outs, and
 * unsubscribing from everything), recorded as changes. Its opt-ins don't carry: they need the
 * survivor's own consent. A reversed merge leaves them, which errs on the side of not sending.
 */
async function carryOptOuts(db: Sql, workspace: string, loser: string, survivor: string) {
  const declined = (
    await db.query<{ subscription_type_id: string }>(
      `SELECT l.subscription_type_id FROM contact_subscriptions l WHERE l.workspace_id=$1 AND l.contact_id=$2 AND l.state='opted_out'
       AND NOT EXISTS (SELECT 1 FROM contact_subscriptions s WHERE s.workspace_id=$1 AND s.contact_id=$3 AND s.subscription_type_id=l.subscription_type_id AND s.state='opted_out')`,
      [workspace, loser, survivor],
    )
  ).rows;
  for (const d of declined) {
    await db.query(
      `INSERT INTO contact_subscriptions(workspace_id,contact_id,subscription_type_id,state) VALUES($1,$2,$3,'opted_out')
       ON CONFLICT (workspace_id,contact_id,subscription_type_id) DO UPDATE SET state='opted_out',changed_at=now()`,
      [workspace, survivor, d.subscription_type_id],
    );
    await db.query(
      "INSERT INTO contact_subscription_changes(workspace_id,id,contact_id,subscription_type_id,state,source,actor) VALUES($1,$2,$3,$4,'opted_out','merge',$5)",
      [workspace, crypto.randomUUID(), survivor, d.subscription_type_id, loser],
    );
  }
  const all = await db.query(
    "UPDATE contacts SET global_unsubscribe=true WHERE workspace_id=$1 AND id=$2 AND NOT global_unsubscribe AND EXISTS (SELECT 1 FROM contacts WHERE workspace_id=$1 AND id=$3 AND global_unsubscribe) RETURNING id",
    [workspace, survivor, loser],
  );
  if (all.rows.length)
    await db.query(
      "INSERT INTO contact_subscription_changes(workspace_id,id,contact_id,subscription_type_id,state,source,actor) VALUES($1,$2,$3,NULL,'opted_out','merge',$4)",
      [workspace, crypto.randomUUID(), survivor, loser],
    );
}

export async function mergeVisitorIdentity(
  db: Sql,
  workspace: string,
  identityId: string,
  survivor: string,
  /** O4d: a teammate said this visitor is someone Relay emailed (`server/recognition.ts`), a lead included. */
  opts: { recognised?: boolean } = {},
) {
  const mapping = (
    await db.query<{ contact_id: string; version: number }>(
      "SELECT contact_id,version FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2 FOR UPDATE",
      [workspace, identityId],
    )
  ).rows[0];
  assert(mapping, "IDENTITY_NOT_FOUND", "Identity unavailable.", 404);
  survivor = await resolveContact(db, workspace, survivor);
  const loser = await resolveContact(db, workspace, mapping.contact_id);
  if (loser === survivor) return null;
  const rows = (
    await db.query<{
      id: string;
      role: string;
      profile: Record<string, unknown>;
      version: number;
    }>(
      "SELECT id,role,profile,version FROM contacts WHERE workspace_id=$1 AND id=ANY($2::text[]) ORDER BY id FOR UPDATE",
      [workspace, [loser, survivor]],
    )
  ).rows;
  const a = rows.find((r) => r.id === loser)!,
    b = rows.find((r) => r.id === survivor)!;
  assert(
    (a.role !== "user" && b.role === "user") || (opts.recognised && a.role === "visitor" && b.role === "lead"),
    "MERGE_NOT_ALLOWED",
    "Only anonymous/lead identity can merge into a verified user.",
    409,
  );
  // P1a: the values move through the one writer; the survivor's own win, false/0/empty included.
  await mergeContactAttributes(db, workspace, loser, survivor);
  // P1b: and the loser's companies it isn't in, recorded so a reversal takes exactly those away.
  const companiesAdded = await mergeCompanies(db, workspace, loser, survivor);
  // P1c: and their tags, the same way.
  const tagsAdded = await mergeTags(db, workspace, loser, survivor);
  // P4a: and their events (the brief's merge moves conversations, events and attributes), recorded
  // so a reversal moves exactly those back.
  const eventsMoved = (
    await db.query<{ id: string }>("UPDATE contact_events SET contact_id=$3 WHERE workspace_id=$1 AND contact_id=$2 RETURNING id", [workspace, loser, survivor])
  ).rows.map((r) => r.id);
  // Phase 13 O9a: and their places in series, so they go on where they were (a reversal leaves them there).
  await (await import("./outbound-series")).seriesMerged(db, workspace, loser, survivor);
  const after = (await db.query<{ profile: Record<string, unknown> }>("SELECT profile FROM contacts WHERE workspace_id=$1 AND id=$2", [workspace, survivor])).rows[0].profile;
  const changes = {
    identityId,
    mappingBefore: mapping,
    loserBefore: a,
    survivorBefore: b,
    survivorProfileAfter: after,
    companiesAdded,
    tagsAdded,
    eventsMoved,
  };
  await db.query(
    "UPDATE identity_contact_mappings SET contact_id=$3,version=version+1 WHERE workspace_id=$1 AND identity_id=$2",
    [workspace, identityId, survivor],
  );
  await db.query(
    "UPDATE contacts SET merged_into_contact_id=$3,version=version+1 WHERE workspace_id=$1 AND id=$2",
    [workspace, loser, survivor],
  );
  await db.query("UPDATE contacts SET version=version+1 WHERE workspace_id=$1 AND id=$2", [workspace, survivor]);
  await carryOptOuts(db, workspace, loser, survivor);
  const id = crypto.randomUUID();
  await db.query(
    "INSERT INTO contact_merges(workspace_id,id,loser_id,survivor_id,changes) VALUES($1,$2,$3,$4,$5)",
    [
      workspace,
      id,
      loser,
      survivor,
      JSON.stringify({
        ...changes,
        mappingAfter: {
          contact_id: survivor,
          version: Number(mapping.version) + 1,
        },
        loserAfter: {
          merged_into_contact_id: survivor,
          version: Number(a.version) + 1,
        },
        survivorAfter: { profile: after, version: Number(b.version) + 1 },
      }),
    ],
  );
  await refreshIdentityUnread(db, workspace, identityId);
  return id;
}

/**
 * Phase 16 C7a (docs/SECURITY_STEP11.md): with `security_settings.merge_leads_by_email` on, a
 * messenger lead whose email is exactly one user's is merged into that user (reversible, as every
 * contact merge is), and the merge is audited. Otherwise nothing happens.
 */
export async function mergeLeadByEmail(db: Sql, workspace: string, identityId: string) {
  const on = (await db.query<{ on: boolean }>("SELECT merge_leads_by_email AS on FROM security_settings WHERE workspace_id=$1", [workspace])).rows[0]?.on;
  if (!on) return null;
  const lead = (
    await db.query<{ contact_id: string; email: string }>(
      `SELECT c.id AS contact_id,e.email FROM identity_contact_mappings m JOIN contacts c ON c.workspace_id=m.workspace_id AND c.id=m.contact_id
       JOIN contact_emails e ON e.workspace_id=c.workspace_id AND e.contact_id=c.id
       WHERE m.workspace_id=$1 AND m.identity_id=$2 AND c.role='lead' AND c.merged_into_contact_id IS NULL ORDER BY e.email LIMIT 1`,
      [workspace, identityId],
    )
  ).rows[0];
  if (!lead) return null;
  const users = (
    await db.query<{ id: string }>(
      `SELECT DISTINCT c.id FROM contact_emails e JOIN contacts c ON c.workspace_id=e.workspace_id AND c.id=e.contact_id
       WHERE e.workspace_id=$1 AND lower(e.email)=lower($2) AND c.role='user' AND c.merged_into_contact_id IS NULL LIMIT 2`,
      [workspace, lead.email],
    )
  ).rows;
  if (users.length !== 1) return null;
  const merge = await mergeVisitorIdentity(db, workspace, identityId, users[0].id);
  if (merge) await recordAudit(db, workspace, "contact.lead_merged_by_email", { type: "contact", id: users[0].id }, { lead: lead.contact_id, merge });
  return merge;
}

/**
 * O4d: a device taken off someone it was joined to by mistake, however much has changed since
 * (`reverseContactMerge` refuses then). The visitor is their own contact again, with the device, its
 * conversations and the events the merge moved; what the merge gave the person is taken away where it's
 * still as given, and everything else about them stays. Opt-outs stay on both. Returns the visitor.
 */
export async function separateMerge(db: Sql, workspace: string, mergeId: string) {
  const merge = (
    await db.query<{
      loser_id: string;
      survivor_id: string;
      reversed_at: string | null;
      changes: { identityId: string; survivorBefore: { profile: Record<string, unknown> }; survivorProfileAfter: Record<string, unknown>; companiesAdded?: string[]; tagsAdded?: string[]; eventsMoved?: string[] };
    }>("SELECT loser_id,survivor_id,reversed_at,changes FROM contact_merges WHERE workspace_id=$1 AND id=$2 FOR UPDATE", [workspace, mergeId])
  ).rows[0];
  assert(merge, "MERGE_NOT_FOUND", "Merge unavailable.", 404);
  const { loser_id: visitor, survivor_id: person, changes } = merge;
  if (merge.reversed_at) return visitor;
  await db.query("SELECT 1 FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2 FOR UPDATE", [workspace, changes.identityId]);
  await db.query("SELECT 1 FROM contacts WHERE workspace_id=$1 AND id=ANY($2::text[]) ORDER BY id FOR UPDATE", [workspace, [visitor, person]]);
  await db.query("UPDATE identity_contact_mappings SET contact_id=$3,version=version+1 WHERE workspace_id=$1 AND identity_id=$2", [workspace, changes.identityId, visitor]);
  await db.query("UPDATE contacts SET merged_into_contact_id=NULL,version=version+1 WHERE workspace_id=$1 AND id=$2", [workspace, visitor]);
  const had = changes.survivorBefore.profile ?? {};
  await unmergeContactAttributes(db, workspace, visitor, person, Object.keys(changes.survivorProfileAfter ?? {}).filter((k) => !(k in had)));
  await unmergeCompanies(db, workspace, person, changes.companiesAdded);
  await unmergeTags(db, workspace, person, changes.tagsAdded);
  if (changes.eventsMoved?.length) await db.query("UPDATE contact_events SET contact_id=$2 WHERE workspace_id=$1 AND id=ANY($3::text[])", [workspace, visitor, changes.eventsMoved]);
  await db.query("UPDATE contacts SET version=version+1 WHERE workspace_id=$1 AND id=$2", [workspace, person]);
  await db.query("UPDATE contact_merges SET reversed_at=now(),changes=changes||'{\"separated\":true}' WHERE workspace_id=$1 AND id=$2", [workspace, mergeId]);
  await refreshIdentityUnread(db, workspace, changes.identityId);
  return visitor;
}

/** No time limit: retained loser rows and the changelog make reversal non-destructive. */
export async function reverseContactMerge(
  db: Sql,
  workspace: string,
  id: string,
) {
  const audit = (
    await db.query<{
      id: string;
      loser_id: string;
      survivor_id: string;
      changes: {
        identityId: string;
        mappingBefore: { contact_id: string; version: number };
        mappingAfter: { contact_id: string; version: number };
        loserAfter: { version: number };
        survivorAfter: { profile: Record<string, unknown>; version: number };
        survivorBefore: { profile: Record<string, unknown>; version: number };
        companiesAdded?: string[];
        tagsAdded?: string[];
        eventsMoved?: string[];
      };
      reversed_at: string | null;
    }>(
      "SELECT * FROM contact_merges WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
      [workspace, id],
    )
  ).rows[0];
  assert(audit, "MERGE_NOT_FOUND", "Merge unavailable.", 404);
  if (audit.reversed_at) return { id, reversed: true };
  const log = audit.changes;
  const mapping = (
    await db.query<{ contact_id: string; version: string }>(
      "SELECT contact_id,version FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2 FOR UPDATE",
      [workspace, log.identityId],
    )
  ).rows[0];
  const contacts = (
    await db.query<{
      id: string;
      version: string;
      merged_into_contact_id: string | null;
      profile: unknown;
    }>(
      "SELECT id,version,merged_into_contact_id,profile FROM contacts WHERE workspace_id=$1 AND id=ANY($2::text[]) ORDER BY id FOR UPDATE",
      [workspace, [audit.loser_id, audit.survivor_id]],
    )
  ).rows;
  const loser = contacts.find((c) => c.id === audit.loser_id),
    survivor = contacts.find((c) => c.id === audit.survivor_id);
  assert(
    mapping?.contact_id === log.mappingAfter.contact_id &&
      String(mapping.version) === String(log.mappingAfter.version) &&
      loser?.merged_into_contact_id === audit.survivor_id &&
      String(loser.version) === String(log.loserAfter.version) &&
      String(survivor?.version) === String(log.survivorAfter.version) &&
      (await digest(survivor?.profile)) ===
        (await digest(log.survivorAfter.profile)),
    "MERGE_REVERSAL_CONFLICT",
    "Later edits changed the identity mapping or a contact. Review the merge changelog before resolving this conflict.",
    409,
  );
  await db.query(
    "UPDATE identity_contact_mappings SET contact_id=$3,version=version+1 WHERE workspace_id=$1 AND identity_id=$2",
    [workspace, log.identityId, log.mappingBefore.contact_id],
  );
  await db.query(
    "UPDATE contacts SET merged_into_contact_id=NULL,version=version+1 WHERE workspace_id=$1 AND id=$2",
    [workspace, audit.loser_id],
  );
  // P1a: the survivor's values put back exactly as they were before the merge.
  await replaceContactAttributes(db, workspace, audit.survivor_id, log.survivorBefore.profile ?? {});
  // P1b: and the companies the merge gave them taken away again.
  await unmergeCompanies(db, workspace, audit.survivor_id, log.companiesAdded);
  await unmergeTags(db, workspace, audit.survivor_id, log.tagsAdded);
  // P4a: the events the merge moved go back to the contact they came from.
  if (log.eventsMoved?.length)
    await db.query("UPDATE contact_events SET contact_id=$2 WHERE workspace_id=$1 AND id=ANY($3::text[]) AND contact_id=$4", [workspace, audit.loser_id, log.eventsMoved, audit.survivor_id]);
  await db.query("UPDATE contacts SET version=version+1 WHERE workspace_id=$1 AND id=$2", [workspace, audit.survivor_id]);
  await db.query(
    "UPDATE contact_merges SET reversed_at=now(),changes=changes||jsonb_build_object('reversal',jsonb_build_object('mappingBefore',$3::jsonb,'survivorBefore',$4::jsonb,'restoredProfile',$5::jsonb)) WHERE workspace_id=$1 AND id=$2",
    [
      workspace,
      id,
      JSON.stringify(mapping),
      JSON.stringify(survivor),
      JSON.stringify(log.survivorBefore.profile),
    ],
  );
  await refreshIdentityUnread(db, workspace, log.identityId);
  return { id, reversed: true };
}

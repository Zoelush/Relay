import { jwtVerify, SignJWT } from "jose";
import { assert, once, type Sql } from "./db";
import { can, authorize } from "./policy";
import { featureOn } from "./plans";
import { recordAudit } from "./audit";
import { access, conversation } from "./conversations";
import { mergeVisitorIdentity, resolveContact, separateMerge } from "./people";

/**
 * Recognising someone who comes from an email (phase 13, O4d; docs/OUTBOUND_STEP17.md), behind
 * `outbound_recognise_v1` with `outbound_email_v1`. A click in a campaign email to one of the brand's
 * allowed websites carries a signed token. The messenger there hands it back when it starts, and
 * Relay notes which device came and whom the email was sent to. That is only a suggestion: nothing
 * about anyone changes, and the visitor is told nothing, until a teammate says it's them.
 *
 * - The first device from an email is the only one (`email_recognitions`, one row an entry), so an
 *   email forwarded after it was used suggests nobody.
 * - Only a device nobody is known on: never a user's, nor a lead's with an email or phone of its own.
 * - Confirmed, the visitor is merged into the person (`mergeVisitorIdentity`). The device stays
 *   unverified, so it still sees only its own conversations.
 * - If somebody else signs in there, it's separated from the person first (`signedIn`), whatever the
 *   flag says: the person's record must never merge into a stranger's.
 */
export const RECOGNISE_FLAG = "outbound_recognise_v1";
export const RECOGNISE_MINUTES = 10;
const AUDIENCE = "relay-recognise";
const key = (secret: string) => new TextEncoder().encode(secret);

const recognitionOn = async (db: Sql, w: string) => (await featureOn(db, w, RECOGNISE_FLAG)) && (await featureOn(db, w, "outbound_email_v1"));
const claimed = async (db: Sql, w: string, entryId: string) =>
  (await db.query("SELECT 1 FROM email_recognitions WHERE workspace_id=$1 AND entry_id=$2", [w, entryId])).rows.length > 0;

/**
 * A clicked link's address with the token after its `#`, which browsers never send to the website's
 * server; the loader takes it out at once. The address is unchanged when it isn't one of the brand's
 * websites, already has a `#` part, or the email has been used.
 */
export async function recognisable(db: Sql, w: string, secret: string, entryId: string, brandId: string, href: string, now = Date.now()) {
  if (href.includes("#") || !(await recognitionOn(db, w))) return href;
  let origin: string;
  try {
    origin = new URL(href).origin;
  } catch {
    return href;
  }
  const site = await db.query("SELECT 1 FROM brands WHERE workspace_id=$1 AND id=$2 AND jsonb_exists(COALESCE(settings->'allowedOrigins','[]'::jsonb),$3)", [w, brandId, origin]);
  if (!site.rows.length || (await claimed(db, w, entryId))) return href;
  const token = await new SignJWT({ w, e: entryId, b: brandId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("relay")
    .setAudience(AUDIENCE)
    .setExpirationTime(Math.floor(now / 1000) + RECOGNISE_MINUTES * 60)
    .sign(key(secret));
  return `${href}#relay-from=${token}`;
}

/** What a token names, or null for one that's forged, out of date, or another workspace's or brand's. */
async function read(secret: string, token: unknown, w: string, brandId: string) {
  if (typeof token !== "string" || token.length > 1000) return null;
  try {
    const { payload: p } = await jwtVerify(token, key(secret), { algorithms: ["HS256"], issuer: "relay", audience: AUDIENCE });
    return p.w === w && p.b === brandId && typeof p.e === "string" ? p.e : null;
  } catch {
    return null;
  }
}

/** Whether nobody is known on a device: an anonymous visitor's contact, with no email or phone. */
async function unknown(db: Sql, w: string, contactId: string) {
  return (
    (
      await db.query(
        `SELECT 1 FROM contacts c WHERE c.workspace_id=$1 AND c.id=$2 AND c.role='visitor'
         AND NOT EXISTS (SELECT 1 FROM contact_emails e WHERE e.workspace_id=c.workspace_id AND e.contact_id=c.id)
         AND NOT EXISTS (SELECT 1 FROM contact_phones p WHERE p.workspace_id=c.workspace_id AND p.contact_id=c.id)`,
        [w, contactId],
      )
    ).rows.length > 0
  );
}

/**
 * The messenger started with a link's token, on a device that isn't signed in. Whatever is wrong with
 * the token or the device, the messenger starts as it would have: nobody is told. A teammate who said
 * this device isn't that person isn't asked again.
 */
export async function arrived(db: Sql, w: string, secret: string, token: unknown, brandId: string, device: { identityId: string; contactId: string }) {
  const entryId = await read(secret, token, w, brandId);
  if (!entryId || !(await recognitionOn(db, w)) || !(await unknown(db, w, device.contactId))) return;
  const entry = (await db.query<{ contact_id: string; message_id: string }>("SELECT contact_id,message_id FROM outbound_entries WHERE workspace_id=$1 AND id=$2 AND status='sent'", [w, entryId])).rows[0];
  if (!entry) return;
  const person = await resolveContact(db, w, entry.contact_id);
  const said = (await rowsOf(db, w, device.identityId)).some((r) => r.person === person && (r.status === "declined" || r.status === "separated"));
  await db.query(
    "INSERT INTO email_recognitions(workspace_id,entry_id,message_id,contact_id,identity_id,status,decided_at) VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $6='declined' THEN now() END) ON CONFLICT DO NOTHING",
    [w, entryId, entry.message_id, person, device.identityId, said ? "declined" : "suggested"],
  );
}

type Row = { entry_id: string; message_id: string; contact_id: string; status: string; merge_id: string | null; created_at: string | Date; decided_by: string | null; person: string };
/** A device's rows, newest first, each with who its person is now (after merges). */
async function rowsOf(db: Sql, w: string, identityId: string, lock = false): Promise<Row[]> {
  const rows = (
    await db.query<Omit<Row, "person">>(
      `SELECT entry_id,message_id,contact_id,status,merge_id,created_at,decided_by FROM email_recognitions WHERE workspace_id=$1 AND identity_id=$2 ORDER BY created_at DESC,entry_id${lock ? " FOR UPDATE" : ""}`,
      [w, identityId],
    )
  ).rows;
  const out: Row[] = [];
  for (const r of rows) out.push({ ...r, person: await resolveContact(db, w, r.contact_id) });
  return out;
}

export type Recognition = { entryId: string; state: "suggested" | "confirmed"; name: string; email: string; message: string; at: string; by: string | null; canDecide: boolean };
/**
 * What the inbox says about a conversation's device: whom the email it came from was sent to, or that
 * a teammate confirmed it. Asked only for teammates who may see personal data.
 */
export async function recognitionOf(db: Sql, w: string, principal: string, identityId: string | null, contactId: string): Promise<Recognition | null> {
  if (!identityId || !(await recognitionOn(db, w))) return null;
  const rows = await rowsOf(db, w, identityId);
  const r = rows.find((x) => x.status === "confirmed") ?? ((await unknown(db, w, contactId)) ? rows.find((x) => x.status === "suggested") : undefined);
  if (!r) return null;
  const about = (
    await db.query<{ name: string; email: string | null; title: string | null; by: string | null }>(
      `SELECT c.name,(SELECT min(e.email) FROM contact_emails e WHERE e.workspace_id=c.workspace_id AND e.contact_id=c.id) AS email,
        (SELECT m.title FROM outbound_messages m WHERE m.workspace_id=c.workspace_id AND m.id=$3) AS title,
        (SELECT t.name FROM teammates t WHERE t.workspace_id=c.workspace_id AND t.id=$4) AS by
       FROM contacts c WHERE c.workspace_id=$1 AND c.id=$2`,
      [w, r.person, r.message_id, r.decided_by],
    )
  ).rows[0];
  return {
    entryId: r.entry_id,
    state: r.status as Recognition["state"],
    name: about.name,
    email: about.email ?? "",
    message: about.title ?? "",
    at: new Date(r.created_at).toISOString(),
    by: about.by,
    canDecide: await can(db, w, principal, "conversations.manage"),
  };
}

/** `POST /v1/agent/recognition`: a teammate says it's them, that it isn't, or separates a device joined before. */
export async function decideRecognition(db: Sql, w: string, principal: string, idempotencyKey: string, p: Record<string, unknown>) {
  const t = await authorize(db, w, principal, "conversations.manage");
  await authorize(db, w, principal, "contacts.personal_data");
  const action = String(p.action ?? "");
  assert(["confirm", "decline", "separate"].includes(action), "INVALID_REQUEST", "Say whether it's them, it isn't, or to separate them.", 400);
  assert(await recognitionOn(db, w), "FEATURE_DISABLED", "Recognising people from emails is not enabled for this workspace.", 404);
  return once(db, w, "recognition:" + principal, idempotencyKey, p, async () => {
    const c = await conversation(db, w, String(p.conversationId ?? ""));
    await access(db, w, c, { type: "teammate", principal });
    const identityId = c.primary_identity_id;
    const rows = identityId ? await rowsOf(db, w, identityId, true) : [];
    const r = rows.find((x) => x.entry_id === p.entryId);
    assert(identityId && r, "RECOGNITION_NOT_FOUND", "That suggestion isn't there any more.", 404);
    const from = action === "separate" ? "confirmed" : "suggested";
    assert(r.status === from, "RECOGNITION_DECIDED", "Someone has already answered this. Reload the conversation.", 409);
    // Every email of theirs this device came from, answered together.
    const same = rows.filter((x) => x.person === r.person && x.status === from).map((x) => x.entry_id);
    const answer = (status: string, mergeId: string | null) =>
      db.query("UPDATE email_recognitions SET status=$4,merge_id=COALESCE($5,merge_id),decided_at=now(),decided_by=$6 WHERE workspace_id=$1 AND identity_id=$2 AND entry_id=ANY($3::text[])", [w, identityId, same, status, mergeId, t.id]);
    if (action === "decline") {
      await answer("declined", null);
      return { state: "declined" };
    }
    if (action === "separate") {
      await separateMerge(db, w, r.merge_id!);
      await answer("separated", null);
      await recordAudit(db, w, "contact.separated_from_email", { type: "contact", id: r.person }, { merge: r.merge_id });
      return { state: "separated" };
    }
    const device = await deviceContact(db, w, identityId);
    assert(await unknown(db, w, device), "RECOGNITION_DECIDED", "This visitor is already known as someone. Reload the conversation.", 409);
    const mergeId = await mergeVisitorIdentity(db, w, identityId, r.person, { recognised: true });
    await answer("confirmed", mergeId);
    await recordAudit(db, w, "contact.recognised_from_email", { type: "contact", id: r.person }, { visitor: device, merge: mergeId });
    return { state: "confirmed" };
  });
}

async function deviceContact(db: Sql, w: string, identityId: string) {
  const m = (await db.query<{ contact_id: string }>("SELECT contact_id FROM identity_contact_mappings WHERE workspace_id=$1 AND identity_id=$2", [w, identityId])).rows[0];
  return resolveContact(db, w, m.contact_id);
}

/**
 * A verified user is signing in on a device a teammate said was someone's. If that is who they are
 * (the same person, or the lead at the address the email was sent to, which their token proves), the
 * match is proved and nothing else changes here. If not, the device is separated first, so what
 * follows merges only the visitor. An address added since doesn't count: whoever was on the device
 * may have typed it.
 * Returns the device's contact. Asked whatever the flag says.
 */
export async function signedIn(db: Sql, w: string, device: { identityId: string; contactId: string }, user: { contactId: string; email: string }) {
  const row = (await db.query<{ entry_id: string; contact_id: string; merge_id: string }>("SELECT entry_id,contact_id,merge_id FROM email_recognitions WHERE workspace_id=$1 AND identity_id=$2 AND status='confirmed' ORDER BY created_at DESC LIMIT 1 FOR UPDATE", [w, device.identityId])).rows[0];
  if (!row) return device.contactId;
  const person = await resolveContact(db, w, row.contact_id);
  const theirs =
    person === user.contactId ||
    (
      await db.query(
        `SELECT 1 FROM contacts c JOIN channel_deliveries d ON d.workspace_id=c.workspace_id AND d.outbound_entry_id=$3 WHERE c.workspace_id=$1 AND c.id=$2 AND c.role='lead' AND lower(d.address)=lower($4)`,
        [w, person, row.entry_id, user.email],
      )
    ).rows.length > 0;
  await db.query("UPDATE email_recognitions SET status=$3,decided_at=now() WHERE workspace_id=$1 AND identity_id=$2 AND status='confirmed'", [w, device.identityId, theirs ? "proved" : "separated"]);
  if (theirs) return device.contactId;
  const visitor = await separateMerge(db, w, row.merge_id);
  await recordAudit(db, w, "contact.separated_from_email", { type: "contact", id: person }, { merge: row.merge_id, signedIn: user.contactId });
  return visitor;
}

import { DomainError, once, type Sql } from "./db";
import { authorize } from "./policy";
import { resolveContact } from "./people";
import { recordAudit } from "./audit";
import { command } from "./conversations";

/**
 * Blocked contacts (docs/PEOPLE_STEP7.md, phase 01 P4a). Who works on conversations blocks and
 * unblocks (decision 21); both are in the audit log. A blocked person can't send through the
 * messenger or the portal, and what they send elsewhere is kept, filed away (`command`'s
 * `fileAway`). Blocking closes their open conversations, as the teammate's own close would, so
 * nothing of theirs waits in the inbox. Unblocking loses nothing: the next message is an ordinary one.
 */
export async function changeBlock(db: Sql, w: string, principal: string, key: string, p: Record<string, unknown>) {
  const t = await authorize(db, w, principal, "conversations.manage");
  if (typeof p.blocked !== "boolean") throw new DomainError("INVALID_REQUEST", "Say whether to block or unblock.", 400);
  return once(db, w, "block:" + principal, key, p, async () => {
    const contactId = await resolveContact(db, w, String(p.contactId ?? ""));
    const c = (await db.query<{ name: string; blocked_at: string | null }>("SELECT name,blocked_at FROM contacts WHERE workspace_id=$1 AND id=$2 FOR UPDATE", [w, contactId])).rows[0];
    if (p.blocked === (c.blocked_at !== null)) return { contactId, blocked: p.blocked, closed: 0 };
    await db.query("UPDATE contacts SET blocked_at=$3,blocked_by=$4,version=version+1 WHERE workspace_id=$1 AND id=$2", [w, contactId, p.blocked ? new Date().toISOString() : null, p.blocked ? t.id : null]);
    let closed = 0;
    if (p.blocked) {
      // Their open conversations (theirs, or a contact's merged into them), closed by this teammate.
      const open = (
        await db.query<{ id: string }>(
          `WITH RECURSIVE family AS (SELECT id FROM contacts WHERE workspace_id=$1 AND id=$2 UNION SELECT k.id FROM contacts k JOIN family f ON k.merged_into_contact_id=f.id WHERE k.workspace_id=$1)
           SELECT DISTINCT c.id FROM conversations c JOIN identity_contact_mappings m ON m.workspace_id=c.workspace_id AND m.identity_id=c.primary_identity_id
           WHERE c.workspace_id=$1 AND m.contact_id IN (SELECT id FROM family) AND c.status<>'closed' AND c.merged_into_id IS NULL ORDER BY c.id`,
          [w, contactId],
        )
      ).rows;
      for (const o of open)
        try {
          await db.query("SAVEPOINT block_close");
          await command(db, w, { type: "teammate", principal }, `${key}:close:${o.id}`, { action: "close", conversationId: o.id } as never);
          await db.query("RELEASE SAVEPOINT block_close");
          closed++;
        } catch {
          // One this teammate may not see, or may not close yet (a ticket's required fields): left as it is.
          await db.query("ROLLBACK TO SAVEPOINT block_close");
        }
    }
    await recordAudit(db, w, p.blocked ? "contact.blocked" : "contact.unblocked", { type: "contact", id: contactId, name: c.name || null }, p.blocked ? { conversationsClosed: closed } : {});
    return { contactId, blocked: p.blocked, closed };
  });
}

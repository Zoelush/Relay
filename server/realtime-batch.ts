import { viewCounts } from "./inbox-views";
import { unreadNotificationCounts } from "./mentions";
import { tenant, type Connect, type Sql } from "./db";
import { isAgent, type RealtimeSession, type Session } from "./api";
import type { RealtimeClient } from "./realtime";
import { customerUnreadSnapshots } from "./unread";

export function sessionKey(s: RealtimeSession) {
  return (
    s.workspace +
    ":" +
    (isAgent(s)
      ? "agent:" + s.principal + ":" + s.expiresAt + ":" + !!s.inbox
      : "contact:" + s.sessionId)
  );
}
/**
 * The customers a change to these conversations can concern (phase 17 S3b, decision 22): each
 * conversation's own person and its participants, everyone whose unread count it holds, and every
 * device of the same contact (merges followed both ways). A superset is harmless; a customer left out
 * would miss an update, so a broadcast ("") still reaches every customer.
 */
export async function relatedIdentities(db: Sql, w: string, conversations: string[]) {
  return new Set(
    (
      await db.query<{ id: string }>(
        `WITH RECURSIVE recipients AS (
   SELECT primary_identity_id AS id FROM conversations WHERE workspace_id=$1 AND id=ANY($2::text[])
   UNION SELECT identity_id FROM conversation_participants WHERE workspace_id=$1 AND conversation_id=ANY($2::text[])
   UNION SELECT identity_id FROM customer_unread_threads WHERE workspace_id=$1 AND conversation_id=ANY($2::text[]) AND identity_id IS NOT NULL
  ), up AS (
   SELECT m.contact_id AS id,0 AS depth FROM identity_contact_mappings m WHERE m.workspace_id=$1 AND m.identity_id IN(SELECT id FROM recipients)
   UNION SELECT contact_id,0 FROM customer_unread_threads WHERE workspace_id=$1 AND conversation_id=ANY($2::text[]) AND contact_id IS NOT NULL
   UNION SELECT c.merged_into_contact_id,up.depth+1 FROM up JOIN contacts c ON c.workspace_id=$1 AND c.id=up.id WHERE c.merged_into_contact_id IS NOT NULL AND up.depth<32
  ), down AS (
   SELECT id,0 AS depth FROM up
   UNION SELECT c.id,down.depth+1 FROM down JOIN contacts c ON c.workspace_id=$1 AND c.merged_into_contact_id=down.id WHERE down.depth<32
  ) SELECT id FROM recipients UNION SELECT m.identity_id FROM identity_contact_mappings m WHERE m.workspace_id=$1 AND m.contact_id IN(SELECT id FROM down)`,
        [w, conversations],
      )
    ).rows.map((r) => r.id),
  );
}

/** One authorization/counter snapshot per workspace fanout, not one database round trip per socket. */
export async function notifyWorkspace(
  connect: Connect,
  w: string,
  clients: Iterable<RealtimeClient>,
  conversationId: string | string[],
) {
  let peers = [...clients].filter((c) => c.session?.workspace === w),
    sessions = peers.map((c) => c.session!);
  if (!peers.length) return;
  const agents = sessions.filter(isAgent);
  let customers = sessions.filter((s): s is Session => !isAgent(s));
  const snapshot = await tenant(connect, w, async (db) => {
    const hints =
      typeof conversationId === "string" ? [conversationId] : conversationId;
    const aliases = hints.includes("")
      ? [""]
      : (
          await db.query<{ id: string }>(
            `WITH RECURSIVE roots AS (
   SELECT id,merged_into_id FROM conversations WHERE workspace_id=$1 AND id=ANY($2::text[])
   UNION SELECT c.id,c.merged_into_id FROM conversations c JOIN roots r ON r.merged_into_id=c.id WHERE c.workspace_id=$1
  ), family AS (SELECT id FROM roots WHERE merged_into_id IS NULL UNION SELECT c.id FROM conversations c JOIN family f ON c.merged_into_id=f.id WHERE c.workspace_id=$1) SELECT id FROM family`,
            [w, hints],
          )
        ).rows.map((r) => r.id);
    // Decision 22: only the customers this change concerns are checked, counted and told; the rest
    // of a busy workspace's messenger sessions are left alone. A customer watching one of these
    // conversations is told whatever the query says.
    if (!aliases.includes("") && customers.length) {
      const related = await relatedIdentities(db, w, aliases);
      const watching = (c: RealtimeClient) => aliases.some((id) => c.subscriptions.has(id));
      const keep = peers.map((c, i) => isAgent(sessions[i]) || related.has((sessions[i] as Session).identityId) || watching(c));
      peers = peers.filter((_, i) => keep[i]);
      sessions = sessions.filter((_, i) => keep[i]);
      customers = sessions.filter((s): s is Session => !isAgent(s));
    }
    const inboxEnabled =
      !agents.some((s) => s.inbox) ||
      !!(
        await db.query(
          "SELECT name FROM workspace_features WHERE workspace_id=$1 AND name='agent_inbox_v1' AND enabled",
          [w],
        )
      ).rows.length;
    const roles = (
      await db.query<{ id: string; principal_id: string }>(
        "SELECT t.id,t.principal_id FROM teammates t JOIN role_capabilities c ON c.workspace_id=t.workspace_id AND c.role_id=t.role_id AND c.capability='conversations.read' JOIN workspace_features f ON f.workspace_id=t.workspace_id AND f.name='conversations_v1' AND f.enabled WHERE t.workspace_id=$1 AND t.id=ANY($2::text[])",
        [w, [...new Set(agents.map((s) => s.teammateId))]],
      )
    ).rows;
    const active = !customers.length ? [] : (
      await db.query<{ id: string }>(
        "SELECT s.id FROM messenger_sessions s JOIN workspace_features f ON f.workspace_id=s.workspace_id AND f.name='messenger_v2' AND f.enabled WHERE s.workspace_id=$1 AND s.id=ANY($2::text[]) AND s.revoked_at IS NULL AND s.expires_at>now()",
        [w, customers.map((s) => s.sessionId)],
      )
    ).rows;
    const agentCounts = (
      await db.query<{
        teammate_id: string;
        view: string;
        count: number;
        version: string;
      }>(
        "SELECT teammate_id,view,count::int,version FROM inbox_counters WHERE workspace_id=$1 AND teammate_id=ANY($2::text[]) ORDER BY teammate_id,view",
        [w, roles.map((r) => r.id)],
      )
    ).rows;
    const customerCounts = await customerUnreadSnapshots(db, w, [
      ...new Map(customers.map((s) => [s.sessionId, s])).values(),
    ]);
    return {
      roles,
      inboxEnabled,
      active: new Set(active.map((s) => s.id)),
      viewCounts: agents.some((s) => s.inbox)
        ? await viewCounts(
            db,
            w,
            roles.map((r) => r.id),
          )
        : [],
      notifications: agents.some((s) => s.inbox)
        ? await unreadNotificationCounts(
            db,
            w,
            roles.map((r) => r.id),
          )
        : new Map<string, number>(),
      agentCounts,
      customerCounts,
      aliases,
    };
  });
  const byAgent = new Map<
    string,
    { view: string; count: number; version: string }[]
  >();
  for (const c of snapshot.agentCounts) {
    const rows = byAgent.get(c.teammate_id) ?? [];
    rows.push({ view: c.view, count: c.count, version: c.version });
    byAgent.set(c.teammate_id, rows);
  }
  const byCustomer = new Map(
    snapshot.customerCounts.map((c) => [c.session_id, c]),
  );
  const roles = new Set(snapshot.roles.map((r) => r.id + ":" + r.principal_id));
  await Promise.all(
    peers.map((client, i) => {
      const s = sessions[i],
        key = sessionKey(s);
      if (isAgent(s)) {
        const allowed =
          (!s.inbox || snapshot.inboxEnabled) &&
          s.expiresAt > Date.now() / 1000 &&
          roles.has(s.teammateId + ":" + s.principal);
        if (!allowed) return client.rejectSession(key);
        return client.notify(snapshot.aliases, {
          sessionKey: key,
          unread: {
            views: byAgent.get(s.teammateId) ?? [],
            ...(s.inbox
              ? { notifications: snapshot.notifications.get(s.teammateId) ?? 0 }
              : {}),
            viewCounts: s.inbox
              ? snapshot.viewCounts.filter(
                  (v) => v.shared || v.owner_id === s.teammateId,
                )
              : [],
          },
        });
      }
      if (!snapshot.active.has(s.sessionId)) return client.rejectSession(key);
      const unread = byCustomer.get(s.sessionId);
      return client.notify(snapshot.aliases, {
        sessionKey: key,
        unread: {
          unread_count: unread?.unread_count ?? 0,
          version: unread?.version ?? "0",
        },
      });
    }),
  );
}

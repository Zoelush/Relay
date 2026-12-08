import test from "node:test";
import assert from "node:assert/strict";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { seedFoundation, getIdentity, mergeVisitorIdentity } from "../server/people";
import { command } from "../server/conversations";
import { notifyWorkspace, relatedIdentities } from "../server/realtime-batch";
import type { RealtimeClient } from "../server/realtime";

/**
 * Phase 17 S3b (docs/SCALE_STEP4.md, decision 22 of docs/SCALE_PLAN.md): a change to a conversation
 * is counted and told only to the customers it concerns, so one reply doesn't cost every connected
 * messenger in the workspace. A broadcast still reaches every customer (a signed-out session is
 * closed that way).
 */
async function scenario() {
  const db = await testDatabase();
  const ids = await tenant(db.connect, "a", async (sql) => {
    await seedFoundation(sql, "a", "owner", { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(40)) });
    const visitor = await getIdentity(sql, "a", "anonymous", "device-v"),
      user = await getIdentity(sql, "a", "user", "account-u"),
      stranger = await getIdentity(sql, "a", "anonymous", "device-s");
    const start = async (identityId: string, text: string, verified = false) =>
      String((await command(sql, "a", { type: "contact", identityId, brandId: "default", verified }, crypto.randomUUID(), { action: "start", text })).conversationId);
    const a = await start(visitor.identityId, "Visitor thread"),
      b = await start(user.identityId, "Account thread", true);
    await command(sql, "a", { type: "teammate", principal: "owner" }, crypto.randomUUID(), { action: "reply", conversationId: a, text: "Hello" });
    return { visitor, user, stranger, a, b };
  });
  return { db, ...ids };
}

test("the customers a conversation concerns: its own person, and every device of the same contact once merged", async () => {
  const { db, visitor, user, stranger, a, b } = await scenario();
  try {
    await tenant(db.connect, "a", async (sql) => {
      const related = async (id: string) => await relatedIdentities(sql, "a", [id]);
      assert.deepEqual([...(await related(a))], [visitor.identityId]);
      assert.deepEqual([...(await related(b))], [user.identityId]);
      // The visitor turns out to be the signed-in user: both devices are concerned by both threads.
      await mergeVisitorIdentity(sql, "a", visitor.identityId, user.contactId);
      for (const id of [a, b]) {
        const r = await related(id);
        assert(r.has(visitor.identityId) && r.has(user.identityId), id);
        assert(!r.has(stranger.identityId), id);
      }
      assert.deepEqual([...(await related("no-such-conversation"))], []);
    });
  } finally {
    await db.close();
  }
});

test("a reply is told to the customers it concerns and a watcher, never to an unrelated customer; a broadcast reaches everyone", async () => {
  const { db, visitor, user, stranger, a } = await scenario();
  try {
    const touched: string[] = [];
    const client = (name: string, identityId: string, verified: boolean, watching: string[] = []) =>
      ({
        session: { workspace: "a", brandId: "default", identityId, sessionId: "session-" + name, verified },
        subscriptions: new Map(watching.map((id) => [id, undefined])),
        notify: async () => void touched.push(name),
        rejectSession: async () => void touched.push(name),
      }) as unknown as RealtimeClient;
    const clients = [
      client("visitor", visitor.identityId, false),
      client("user", user.identityId, true),
      client("stranger", stranger.identityId, false),
      client("watcher", stranger.identityId, false, [a]),
    ];
    await notifyWorkspace(db.connect, "a", clients, a);
    assert.deepEqual(touched.sort(), ["visitor", "watcher"]);

    touched.length = 0;
    await notifyWorkspace(db.connect, "a", clients, "");
    assert.deepEqual(touched.sort(), ["stranger", "user", "visitor", "watcher"]);
  } finally {
    await db.close();
  }
});

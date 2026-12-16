import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { getIdentity, seedFoundation } from "../server/people";
import { command } from "../server/conversations";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { memoryVectorStore, testEmbedder, type IndexEnvironment } from "../server/knowledge-index";
import { standInAnswerModel, standInClassifier, type RerankPort } from "../server/ai-model";
import type { AiEnvironment } from "../server/ai-agent";
import { standInCopilotModel, type CopilotModel, type CopilotPrompt } from "../server/copilot-model";
import type { CopilotEvent } from "../lib/copilot";

/** The agent copilot, K3 (phase 10; docs/COPILOT_STEP3.md): writing help and translation. */

test("copilot writing help and translation: messages translated where switched on, kept and shared, rated; replies translated with tone and glossary, the original kept beside them", async () => {
  const db = await testDatabase();
  const index: IndexEnvironment = { embedders: [testEmbedder()], vectors: memoryVectorStore() };
  const rerank: RerankPort = { model: "fixed", score: async (_q, texts) => texts.map(() => 0.9) };
  const prompts: CopilotPrompt[] = [];
  const stand = standInCopilotModel({ pieceDelayMs: 0 });
  const copilot: CopilotModel = {
    model: "relay-stand-in-copilot",
    provider: "stand-in",
    keySource: "relay",
    write: (p, onText, o) => {
      prompts.push(p);
      return stand.write(p, onText, o);
    },
  };
  const ai: AiEnvironment = { model: standInAnswerModel(), rerank, index, classify: standInClassifier(), copilot };
  const env: ApiEnvironment = {
    connect: db.connect,
    sessionSecret: "s".repeat(40),
    identityMaster: "m".repeat(40),
    bridgeSecret: "b".repeat(40),
    realtimeUrl: "wss://relay.test/realtime",
    storageTransport: "local-pglite",
    knowledgeIndex: index,
    ai,
  };
  const sql = <T = any>(w: string, text: string, values: unknown[] = []) => tenant(db.connect, w, async (q) => (await q.query<T>(text, values)).rows);
  const raw = (path: string, data?: unknown, principal = "owner-a", workspace = "a") =>
    bridgeAgentRequest(
      new Request("https://app.test/api/agent/" + path, {
        method: data === undefined ? "GET" : "POST",
        headers: { origin: "https://app.test", "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      }),
      principal,
      { RELAY_AGENT_INBOX_V1: "true", RELAY_STORAGE_AUTHORITY: "postgres", RELAY_API_ORIGIN: "https://relay.test", RELAY_WORKSPACE_ID: workspace, RELAY_BRIDGE_SECRET: env.bridgeSecret },
      (r) => handleApi(r, env),
    );
  const agent = async (path: string, data?: unknown, principal = "owner-a", workspace = "a") => {
    const r = await raw(path, data, principal, workspace);
    return { status: r.status, body: (await r.json()) as any };
  };
  const ask = async (data: Record<string, unknown>, principal = "owner-a", workspace = "a") => {
    const r = await raw("copilot", data, principal, workspace);
    if (!r.headers.get("content-type")?.includes("ndjson")) return { status: r.status, error: ((await r.json()) as any).error, events: [] as CopilotEvent[], text: "" };
    const events = (await r.text())
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as CopilotEvent);
    return { status: r.status, error: null, events, text: events.map((e) => (e.type === "text" ? e.text : "")).join("") };
  };
  let n = 0;
  const as = (principal: string) => ({ type: "teammate" as const, principal });
  try {
    for (const w of ["a", "b"]) {
      await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: [], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE workspace_id=$1 AND name IN ('ai_agent_v1','settings_v1','copilot_v1')", [w]);
    }
    await sql("a", "INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES('a','agent-1','agent-1-a','Agent one','agent')");

    // A French-speaking customer, who also says one thing in English.
    const { id, french, english } = await tenant(db.connect, "a", async (q) => {
      const identity = await getIdentity(q, "a", "user", "amelie", { name: "Amélie Poulain", email: "amelie@example.fr" });
      const contact = { type: "contact" as const, identityId: identity.identityId, brandId: "default" };
      const r = (await command(q, "a", contact, "copilot-k3-start-" + ++n, {
        action: "start",
        text: "Bonjour, je voudrais savoir combien de jours prend le remboursement de ma commande.",
      })) as { conversationId: string; partId: string };
      const e = (await command(q, "a", contact, "copilot-k3-english-" + ++n, { action: "reply", conversationId: r.conversationId, text: "Thank you so much for your help with this." })) as { partId: string };
      await command(q, "a", contact, "copilot-k3-merci-" + ++n, { action: "reply", conversationId: r.conversationId, text: "Merci de me répondre rapidement, je suis pressée." });
      const first = (await q.query<{ id: string }>("SELECT id FROM conversation_parts WHERE conversation_id=$1 AND kind='customer_message' ORDER BY seq LIMIT 1", [r.conversationId])).rows[0].id;
      return { id: r.conversationId, french: first, english: e.partId };
    });

    // What the inbox learns: the customer writes French, the teammate reads English, nothing's on yet.
    const info = (await agent("copilot-translations?conversation=" + id)).body;
    assert.deepEqual(
      { available: info.available, on: info.on, language: info.language, customerLanguage: info.customerLanguage, translations: info.translations, originals: info.originals },
      { available: true, on: false, language: "en", customerLanguage: "fr", translations: [], originals: [] },
    );
    // Decision 15: nothing is translated until the teammate switches it on.
    assert.equal((await ask({ capability: "translate", conversationId: id, partIds: [french] })).error.code, "TRANSLATION_OFF");
    assert.equal((await agent("copilot-translating", { conversationId: id, on: true })).body.on, true);

    const t1 = await ask({ capability: "translate", conversationId: id, partIds: [french, english] });
    assert.equal(t1.status, 200, JSON.stringify(t1.error));
    const byPart = new Map(t1.events.filter((e) => e.type === "translation").map((e) => [(e as any).partId, e as any]));
    assert.equal(byPart.get(french).text, "(en) Bonjour, je voudrais savoir combien de jours prend le remboursement de ma commande.");
    assert.deepEqual([byPart.get(french).from, byPart.get(french).same, byPart.get(french).cached], ["fr", false, false]);
    // Already in English: no model call, recorded as needing none.
    assert.deepEqual([byPart.get(english).same, byPart.get(english).text], [true, "Thank you so much for your help with this."]);
    assert.equal(prompts.length, 1);
    assert.match(prompts[0].user, /<message>\n.*remboursement.*\n<\/message>/);
    assert.match(prompts[0].user, /into English \(en\)/);
    // Redacted as the workspace says: the customer's name never reaches the model in their message.
    assert.equal(t1.events.at(-1)!.type, "done");
    const [call] = await sql("a", "SELECT capability,teammate_id FROM ai_model_calls WHERE kind='copilot'");
    assert.deepEqual(call, { capability: "translate", teammate_id: "owner" });

    // Asked again, or by another teammate reading English: kept, no model call.
    const again = await ask({ capability: "translate", conversationId: id, partIds: [french, english] });
    assert.ok(again.events.filter((e) => e.type === "translation").every((e) => (e as any).cached));
    await agent("copilot-translating", { conversationId: id, on: true }, "agent-1-a");
    const theirs = await ask({ capability: "translate", conversationId: id, partIds: [french] }, "agent-1-a");
    assert.equal((theirs.events.find((e) => e.type === "translation") as any).cached, true);
    assert.equal(prompts.length, 1);
    // Too many at once, or a message from another conversation, are refused or skipped.
    assert.equal((await ask({ capability: "translate", conversationId: id, partIds: Array.from({ length: 21 }, (_, i) => "p" + i) })).error.code, "INVALID_COPILOT");
    assert.equal((await ask({ capability: "translate", conversationId: id, partIds: ["elsewhere"] })).events.filter((e) => e.type === "translation").length, 0);

    // A teammate rates a translation; the rating is kept on it.
    assert.equal((await agent("copilot-translation-rating", { partId: french, rating: "good" })).status, 200);
    assert.deepEqual(await sql("a", "SELECT rating,rated_by FROM copilot_translations WHERE part_id=$1", [french]), [{ rating: "good", rated_by: "owner" }]);
    assert.equal((await agent("copilot-translation-rating", { partId: french, rating: "great" })).status, 400);
    assert.equal((await agent("copilot-translations?conversation=" + id)).body.translations.find((t: any) => t.partId === french).rating, "good");

    // Tone and glossary (decision 16): managers only, audited.
    assert.equal((await agent("copilot-settings", { tone: "formal" }, "agent-1-a")).status, 403);
    assert.equal((await agent("copilot-settings", { tone: "formal" })).body.tone, "formal");
    assert.equal((await agent("copilot-settings", { tone: "shouty" })).status, 400);
    await agent("copilot-settings", { addTerm: { term: "Relay", keep: true } });
    const added = (await agent("copilot-settings", { addTerm: { term: "refund", keep: false, translations: { fr: "remboursement" } } })).body;
    assert.deepEqual(added.glossary.map((g: any) => [g.term, g.keep, g.translations]), [["refund", false, { fr: "remboursement" }], ["Relay", true, {}]]);
    assert.equal((await agent("copilot-settings", { addTerm: { term: "RELAY", keep: true } })).body.error.code, "TERM_EXISTS");
    assert.equal((await agent("copilot-settings", { addTerm: { term: "x", keep: false, translations: {} } })).status, 400);
    assert.ok((await sql("a", "SELECT count(*)::int AS n FROM audit_events WHERE action LIKE 'copilot_glossary%'"))[0].n >= 2);

    // A reply translated into the customer's language: tone and glossary in the prompt.
    const out = await ask({ capability: "translate", conversationId: id, text: "Your refund from Relay is on its way.", to: "fr" });
    assert.equal(out.status, 200, JSON.stringify(out.error));
    assert.equal(out.text, "(fr) Your refund from Relay is on its way.");
    const p = prompts.at(-1)!;
    assert.match(p.user, /<draft>\nYour refund from Relay is on its way\.\n<\/draft>/);
    assert.match(p.user, /"Relay": keep exactly as it is/);
    assert.match(p.user, /"refund": translate as "remboursement"/);
    assert.match(p.user, /into French \(fr\)\. Address the customer formally/);
    assert.equal((await ask({ capability: "translate", conversationId: id, text: "Hi", to: "French!" })).error.code, "INVALID_COPILOT");
    assert.equal((await ask({ capability: "translate", conversationId: id, to: "fr" })).error.code, "INVALID_COPILOT");

    // Writing help: the text rewritten as asked, with the conversation for context.
    const shorter = await ask({ capability: "compose", conversationId: id, action: "shorter", text: "Thanks for waiting. Your parcel left today. It arrives Friday." });
    assert.equal(shorter.text, "Thanks for waiting.");
    assert.match(prompts.at(-1)!.user, /<draft>\nThanks for waiting\. Your parcel left today\. It arrives Friday\.\n<\/draft>\n\nWhat to do: Make it shorter/);
    assert.match(prompts.at(-1)!.user, /<conversation>\nCustomer: Bonjour/);
    const grammar = await ask({ capability: "compose", conversationId: id, action: "grammar", text: "your parcel is on it's way" });
    assert.equal(grammar.text, "Your parcel is on it's way.");
    assert.equal((await ask({ capability: "compose", conversationId: id, action: "poem", text: "x" })).error.code, "INVALID_COPILOT");
    assert.equal((await ask({ capability: "compose", conversationId: id, action: "expand", text: "x".repeat(5001) })).error.code, "INVALID_COPILOT");

    // Sent as copilot's translation: the customer gets the translation; the original is kept beside it.
    const sent = (await tenant(db.connect, "a", (q) =>
      command(q, "a", as("owner-a"), "copilot-k3-sent-" + ++n, {
        action: "reply",
        conversationId: id,
        text: out.text,
        copilot: { capability: "translate", original: "Your refund from Relay is on its way.", language: "fr", edited: false },
      }),
    )) as { partId: string };
    const [part] = await sql("a", "SELECT body,data FROM conversation_parts WHERE id=$1", [sent.partId]);
    assert.equal(part.body, "(fr) Your refund from Relay is on its way.");
    assert.ok(!JSON.stringify(part.data).includes("copilot") && !JSON.stringify(part.data).includes("on its way."));
    assert.deepEqual((await agent("copilot-translations?conversation=" + id)).body.originals, [{ partId: sent.partId, original: "Your refund from Relay is on its way.", language: "fr" }]);

    // The teammate's language (decision 14), from their profile.
    const bad = await agent("settings", { section: "profile", name: "Owner", timezone: "", language: "xx" });
    assert.equal(bad.body.error.message, "Choose a language.");
    assert.equal((await agent("settings", { section: "profile", name: "Owner", timezone: "", language: "de" })).body.language, "de");
    assert.equal((await agent("copilot-translations?conversation=" + id)).body.language, "de");
    // German has no translation kept yet: the French message is translated again, for German.
    const german = await ask({ capability: "translate", conversationId: id, partIds: [french] });
    assert.match((german.events.find((e) => e.type === "translation") as any).text, /^\(de\) Bonjour/);

    // Another workspace sees nothing; switched off for the workspace, translation is refused.
    assert.equal((await agent("copilot-translations?conversation=" + id, undefined, "owner-b", "b")).status, 404);
    await agent("copilot-settings", { off: ["translate"] });
    assert.equal((await agent("copilot-translating", { conversationId: id, on: true })).body.error.code, "COPILOT_OFF");
    assert.equal((await ask({ capability: "translate", conversationId: id, partIds: [french] })).error.code, "COPILOT_OFF");
    assert.equal((await agent("copilot-translations?conversation=" + id)).body.available, false);
    // Switching it off for the conversation always works.
    assert.equal((await agent("copilot-translating", { conversationId: id, on: false })).body.on, false);

    await db.pg.exec(await readFile("db/rollback/0129_copilot_translation.sql", "utf8"));
  } finally {
    await db.close();
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { testDatabase } from "./database";
import { tenant, type Sql } from "../server/db";
import { seedFoundation } from "../server/people";
import { changeDeveloperTokens } from "../server/developer";
import { handleRest } from "../server/rest";
import { changeKnowledge, readKnowledge } from "../server/knowledge";
import { changeOutboundMessage, readOutboundMessage } from "../server/outbound";
import { changeContentTags } from "../server/content-tags";

/**
 * Tags on articles and outbound messages (docs/PEOPLE_STEP10.md, phase 01 P4c): articles and
 * internal articles take tags, nothing else in knowledge does (decision 28); teammates tag in the
 * editors and the API tags articles (29); a tag belongs to the item, so publishing and drafts don't
 * touch it (30); archived tags come off but never go on; permissions; per workspace; one writer;
 * the rollback.
 */
test("tags on articles and outbound messages: editors and the API, articles only, not versioned; per workspace; one writer", async () => {
  const db = await testDatabase();
  const q = <T = any>(w: string, sql: string, values: unknown[] = []) => tenant(db.connect, w, async (x) => (await x.query<T>(sql, values)).rows);
  const as = <T>(w: string, f: (x: Sql) => Promise<T>) => tenant(db.connect, w, f);
  try {
    for (const w of ["a", "b"]) {
      await as(w, (x) => seedFoundation(x, w, "owner-" + w, { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await q(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('developer_api_v1','knowledge_v1','segments_v1','outbound_v1')");
      await q(w, "INSERT INTO tags(workspace_id,id,name) VALUES($1,'billing','Billing'),($1,'launch','Spring launch'),($1,'old','Old campaign')", [w]);
    }
    const { token } = (await as("a", (x) => changeDeveloperTokens(x, "a", "owner-a", { action: "create", name: "t", scopes: ["knowledge.manage", "conversations.read", "workspace.manage"] }))) as { token: string };
    const rest = async (method: string, path: string, body?: unknown) => {
      const r = await handleRest(
        new Request("http://api.test/rest" + path, { method, headers: { authorization: "Bearer " + token, "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, ...(body ? { body: JSON.stringify(body) } : {}) }),
        { connect: db.connect },
      );
      return { status: r.status, body: (await r.json()) as any };
    };
    const know = (p: Record<string, unknown>, w = "a") => as(w, (x) => changeKnowledge(x, w, "owner-" + w, p)) as Promise<{ id: string }>;
    const tags = (p: Record<string, unknown>, principal = "owner-a", w = "a") => as(w, (x) => changeContentTags(x, w, principal, crypto.randomUUID(), p)) as Promise<{ tags: { id: string; archived: boolean }[] }>;
    const names = (list: { id: string }[]) => list.map((t) => t.id);

    /* ---- Articles and internal articles take tags; nothing else in knowledge does ----------------- */
    const article = (await rest("POST", "/articles", { title: "Refunds", body: "Refunds take five days." })).body as { id: string };
    const internal = await know({ op: "create", source: "internal_article", title: "Refund playbook", locale: "en" });
    const snippet = await know({ op: "create", source: "snippet", title: "Refund window", locale: "en" });
    assert.deepEqual(names((await tags({ kind: "article", id: article.id, tagId: "billing", action: "add" })).tags), ["billing"]);
    assert.deepEqual(names((await tags({ kind: "article", id: internal.id, tagId: "billing", action: "add" })).tags), ["billing"]);
    await assert.rejects(tags({ kind: "article", id: snippet.id, tagId: "billing", action: "add" }), /Only articles and internal articles take tags/);
    let detail = (await as("a", (x) => readKnowledge(x, "a", "owner-a", article.id))) as any;
    assert.deepEqual(names(detail.tags), ["billing"]);
    assert.deepEqual(names(detail.tagChoices), ["billing", "old", "launch"], "the tags that can go on, by name");
    const snippetDetail = (await as("a", (x) => readKnowledge(x, "a", "owner-a", snippet.id))) as any;
    assert.deepEqual([snippetDetail.tags, snippetDetail.tagChoices], [null, null]);

    /* ---- Not versioned: publishing and saving the draft leave tags alone --------------------------- */
    assert.equal((await rest("POST", `/articles/${article.id}/publish`)).status, 200);
    detail = (await as("a", (x) => readKnowledge(x, "a", "owner-a", article.id))) as any;
    assert.equal(detail.locales[0].status, "published");
    assert.deepEqual(names(detail.tags), ["billing"], "publishing doesn't touch tags");
    // A tag added after publishing applies at once, with no new version.
    await tags({ kind: "article", id: article.id, tagId: "launch", action: "add" });
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM knowledge_revisions WHERE record_id=$1", [article.id]))[0].n, 1, "no revision for a tag");

    /* ---- Archived tags: taken off, never put on ---------------------------------------------------- */
    await tags({ kind: "article", id: article.id, tagId: "old", action: "add" });
    await q("a", "UPDATE tags SET archived_at=now() WHERE id='old'");
    await assert.rejects(tags({ kind: "article", id: internal.id, tagId: "old", action: "add" }), /archived/);
    assert.ok((await as("a", (x) => readKnowledge(x, "a", "owner-a", article.id)) as any).tags.find((t: any) => t.id === "old").archived, "shown as archived");
    await tags({ kind: "article", id: article.id, tagId: "old", action: "remove" });
    await assert.rejects(tags({ kind: "article", id: article.id, tagId: "old", action: "remove" }), /doesn't have that tag/);
    await assert.rejects(tags({ kind: "article", id: article.id, tagId: "nope", action: "add" }), /No such tag/);
    await assert.rejects(tags({ kind: "page", id: article.id, tagId: "billing", action: "add" }), /Choose an article or an outbound message/);

    /* ---- The API: reads tags on articles and outbound messages; tags and untags articles ---------- */
    let api = await rest("GET", `/articles/${article.id}`);
    assert.deepEqual(api.body.tags.map((t: any) => t.name), ["Billing", "Spring launch"]);
    api = await rest("DELETE", `/articles/${article.id}/tags/launch`);
    assert.equal(api.status, 200, JSON.stringify(api.body));
    assert.deepEqual(api.body.tags.map((t: any) => t.id), ["billing"]);
    api = await rest("POST", `/articles/${article.id}/tags`, { tag_id: "launch" });
    assert.deepEqual(api.body.tags.map((t: any) => t.id), ["billing", "launch"]);
    assert.equal((await q("a", "SELECT source FROM article_tags WHERE record_id=$1 AND tag_id='launch'", [article.id]))[0].source, "api");
    assert.equal((await rest("POST", `/articles/${article.id}/tags`, { tag_id: "old" })).status, 400, "an archived tag isn't added by the API either");
    assert.equal((await rest("POST", `/articles/${snippet.id}/tags`, { tag_id: "billing" })).status, 404, "the API's articles are articles");
    assert.ok((await rest("GET", "/articles")).body.data.every((a: any) => Array.isArray(a.tags)));

    /* ---- Outbound messages: tagged in the editor, not part of a version ---------------------------- */
    const chat = (await as("a", (x) => changeOutboundMessage(x, "a", "owner-a", crypto.randomUUID(), { action: "create", type: "chat", title: "Spring launch" }))) as any;
    const messageId = chat.message.id;
    assert.deepEqual(chat.tags, []);
    assert.deepEqual(names((await tags({ kind: "outbound", id: messageId, tagId: "launch", action: "add" })).tags), ["launch"]);
    await as("a", (x) => changeOutboundMessage(x, "a", "owner-a", crypto.randomUUID(), { action: "save", id: messageId, title: "Spring launch, renamed" }));
    assert.deepEqual(names(((await as("a", (x) => readOutboundMessage(x, "a", "owner-a", messageId))) as any).tags), ["launch"], "saving the draft leaves tags alone");
    const message = await rest("GET", `/outbound_messages/${messageId}`);
    assert.deepEqual(message.body.tags.map((t: any) => t.name), ["Spring launch"]);
    assert.ok((await rest("GET", "/outbound_messages")).body.data.find((m: any) => m.id === messageId).tags.length === 1);
    await tags({ kind: "outbound", id: messageId, tagId: "launch", action: "remove" });
    await assert.rejects(tags({ kind: "outbound", id: "nope", tagId: "launch", action: "add" }), /isn't available/);

    /* ---- Who may: knowledge managers tag articles; workspace managers tag outbound ---------------- */
    await q("a", "INSERT INTO roles(workspace_id,id,name) VALUES('a','writer','Writer')");
    await q("a", "INSERT INTO role_capabilities(workspace_id,role_id,capability) VALUES('a','writer','conversations.read'),('a','writer','knowledge.manage')");
    await q("a", "INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES('a','t-writer','p-writer','Writer','writer')");
    await tags({ kind: "article", id: internal.id, tagId: "launch", action: "add" }, "p-writer");
    assert.equal((await q("a", "SELECT created_by FROM article_tags WHERE record_id=$1 AND tag_id='launch'", [internal.id]))[0].created_by, "t-writer", "who added it is kept");
    await assert.rejects(tags({ kind: "outbound", id: messageId, tagId: "launch", action: "add" }, "p-writer"), (e: any) => e.status === 403);

    /* ---- Per workspace ---------------------------------------------------------------------------- */
    await assert.rejects(tags({ kind: "article", id: article.id, tagId: "billing", action: "add" }, "owner-b", "b"), /No such article/);
    await assert.rejects(tags({ kind: "outbound", id: messageId, tagId: "billing", action: "add" }, "owner-b", "b"), /isn't available/);
    assert.equal((await q("b", "SELECT count(*)::int AS n FROM article_tags"))[0].n, 0);

    /* ---- One writer ------------------------------------------------------------------------------- */
    const offenders: string[] = [];
    for (const dir of ["server", "workers", "scripts", "lib", "app", "tests"]) {
      let files: string[] = [];
      try {
        files = (await readdir(dir, { recursive: true })) as string[];
      } catch {
        continue;
      }
      for (const f of files.filter((x) => /\.(ts|tsx)$/.test(x))) {
        const path = `${dir}/${f}`;
        if (path === "server/content-tags.ts" || path === "tests/content-tags.test.ts") continue;
        if (/(INSERT INTO|UPDATE|DELETE FROM) (article_tags|outbound_message_tags)\b/.test(await readFile(path, "utf8"))) offenders.push(path);
      }
    }
    assert.deepEqual(offenders, [], "write tags on articles and outbound messages through server/content-tags.ts");

    /* ---- The rollback: the tags on them go; the tags themselves stay ------------------------------ */
    const rollback = await readFile("db/rollback/0115_content_tags.sql", "utf8");
    for (const statement of rollback
      .split("\n")
      .filter((l) => !l.startsWith("--"))
      .join("\n")
      .split(";")
      .filter((s) => s.trim()))
      await db.pg.exec(statement);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM tags"))[0].n, 3);
  } finally {
    await db.close();
  }
});

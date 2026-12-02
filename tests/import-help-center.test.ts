import test from "node:test";
import assert from "node:assert/strict";
import { testDatabase } from "./database";
import { tenant, type Sql } from "../server/db";
import { seedFoundation } from "../server/people";
import { runJob } from "../server/jobs";
import { changeImport, readImport, runImport, type ImportEnvironment } from "../server/importer";
import { importArticle } from "../server/knowledge";
import { htmlToDoc } from "../server/import-html";
import { localAttachmentStorage } from "../scripts/local-storage";
import { seedStandIn, startIntercomStandIn } from "../scripts/local-intercom";

/**
 * Importing the help center and macros, I3a (docs/IMPORT_STEP4.md, phase 17; decisions 17 to 19):
 * help centers on their brands, switched off until the cutover; collections and sections, a deeper
 * one joining its section; articles in every language as they were, their images re-hosted, their
 * old links redirected, placed where Intercom had them; macros shared, their placeholders as
 * variables; what couldn't be kept reported; a second run writes nothing; macros Intercom won't
 * serve are reported, not a failure; per workspace.
 */
const TOKEN = "dG9rOmhlbHAtY2VudGVyLXRlc3QtdG9rZW4tMQ==";

test("htmlToDoc: Intercom's HTML as Relay's documents, what couldn't be kept named", () => {
  const { doc, dropped } = htmlToDoc(`<h1>Title</h1><p>A &amp; B <a href="javascript:alert(1)">bad</a> <a href="https://ok.test">good</a></p><table><tr><td>x</td></tr></table>`, { article: true });
  assert.deepEqual(doc!.content.map((b) => b.type), ["heading", "paragraph", "table"]);
  assert.equal(JSON.stringify(doc).includes("javascript:"), false, "an unsafe link is never kept");
  assert.deepEqual(dropped, ["a link Relay doesn't allow"]);
  const macro = htmlToDoc(`<p>Hi {{ first_name | fallback: "there" }}, from <attribute key="app.name"></attribute> {{ plan }}</p>`, { variables: true });
  assert.ok(JSON.stringify(macro.doc).includes('"contact.first_name"') && JSON.stringify(macro.doc).includes('"brand.name"'));
  assert.deepEqual(macro.dropped, ["the placeholder plan"]);
  assert.equal(htmlToDoc("  <p> </p> ").doc, null, "nothing to keep");
  // An image with no description (Intercom's usually have none) keeps the article's formatting, its file name standing in.
  const pictured = htmlToDoc(`<h2>Steps</h2><img src="https://cdn.test/a/settings-page.png">`, { article: true, images: new Map([["https://cdn.test/a/settings-page.png", "11111111-1111-4111-8111-111111111111"]]) });
  assert.deepEqual(pictured.doc!.content.map((b) => b.type), ["heading", "image"]);
  assert.equal((pictured.doc!.content[1] as { attrs: { alt: string } }).attrs.alt, "settings page");
  assert.deepEqual(pictured.dropped, ["an image's description (its file name stands in)"]);
});

test("imported help centers, collections, articles and macros: as they were, images re-hosted, old links redirected; per workspace", async () => {
  const db = await testDatabase();
  const files = localAttachmentStorage();
  const standIn = await startIntercomStandIn({ token: TOKEN, data: seedStandIn({ contacts: 2, companies: 0, helpCenter: true }) });
  const refusing = await startIntercomStandIn({ token: TOKEN, data: seedStandIn({ contacts: 1, companies: 0, helpCenter: true }), macrosForbidden: true });
  const envFor = (s: typeof standIn): ImportEnvironment => ({ key: "k".repeat(40), intercom: { baseUrl: s.baseUrl, policy: { allowHosts: [s.host] } }, storage: files.storage, downloads: { allowHosts: [s.host] } });
  const env: Record<string, ImportEnvironment> = { a: envFor(standIn), b: envFor(refusing) };
  const q = <T = any>(w: string, sql: string, values: unknown[] = []) => tenant(db.connect, w, async (x) => (await x.query<T>(sql, values)).rows);
  const as = <T>(w: string, f: (x: Sql) => Promise<T>) => tenant(db.connect, w, f);
  const act = (p: Record<string, unknown>, w = "a") => as(w, (x) => changeImport(x, w, "owner-" + w, crypto.randomUUID(), p, env[w])) as Promise<any>;
  const run = async (mode: "dry_run" | "import", w = "a") => {
    const { runId } = await act({ action: "start", mode }, w);
    for (let i = 0; i < 200; i++) {
      const [r] = await q<{ status: string; job_id: string }>(w, "SELECT status,job_id FROM import_runs WHERE id=$1", [runId]);
      if (r.status !== "running") break;
      await runJob(db.connect, w, r.job_id, { "import.run": (job) => runImport(db.connect, env[w], job) });
    }
    return (await as(w, (x) => readImport(x, w, "owner-" + w))).runs.find((r) => r.id === runId) as any;
  };
  const relayOf = async (kind: string, source: string) => (await q<{ relay_id: string }>("a", "SELECT relay_id FROM import_map WHERE object_type=$1 AND source_id=$2", [kind, source]))[0]?.relay_id;
  try {
    for (const w of ["a", "b"]) {
      await as(w, (x) => seedFoundation(x, w, "owner-" + w, { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await q(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('import_v1','knowledge_v1','help_center_v1')");
      await act({ action: "connect", token: TOKEN, region: "us" }, w);
    }
    await q("a", "INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) VALUES('a','owner','owner@example.test','x')");
    await q("a", "INSERT INTO brands(workspace_id,id,name) VALUES('a','partners','Partners')");

    /* ---- A dry run: judged, nothing written -------------------------------------------------------------- */
    const dry = await run("dry_run");
    assert.equal(dry.status, "succeeded", dry.error ?? "");
    assert.deepEqual([dry.counts.help_center.created, dry.counts.collection.created, dry.counts.collection.matched, dry.counts.article.created, dry.counts.macro.created], [2, 4, 1, 6, 3]);
    for (const table of ["help_centers", "help_nodes", "knowledge_records", "macros", "knowledge_files"]) assert.equal((await q("a", `SELECT count(*)::int AS n FROM ${table}`))[0].n, 0, table);

    /* ---- The import ---------------------------------------------------------------------------------------- */
    const done = await run("import");
    assert.equal(done.status, "succeeded", done.error ?? "");
    assert.deepEqual(done.report.discrepancies, []);

    // Help centers (decision 18): on the brand of their name, or the default; switched off until the cutover.
    const centers = await q<{ id: string; brand_id: string; name: string; locales: string[]; live: boolean }>("a", "SELECT id,brand_id,name,locales,live FROM help_centers ORDER BY name");
    assert.deepEqual(centers.map((c) => [c.name, c.brand_id, c.locales, c.live]), [
      ["Example Co", "default", ["en", "fr"], false],
      ["Partners", "partners", ["en"], false],
    ]);

    // Collections and sections; a deeper one joins its section, reported.
    const node = (source: string) => relayOf("collection", source);
    const nodes = await q<{ id: string; kind: string; parent_id: string | null; position: number }>("a", "SELECT id,kind,parent_id,position FROM help_nodes");
    assert.equal(nodes.length, 4);
    assert.equal(await node("100004"), await node("100003"), "Old invoices joins Invoices");
    assert.ok(done.report.examples.collection.conflicts.some((c: any) => c.id === "100004"));
    assert.equal((await q("a", "SELECT kind,parent_id FROM help_nodes WHERE id=$1", [await node("100003")]))[0].parent_id, await node("100002"));
    assert.deepEqual(
      (await q<{ locale: string; name: string }>("a", "SELECT locale,name FROM help_node_locales WHERE node_id=$1 ORDER BY locale", [await node("100001")])).map((l) => [l.locale, l.name]),
      [
        ["en", "Getting started"],
        ["fr", "Pour commencer"],
      ],
    );
    // Old collection and article addresses redirect (decision 17).
    assert.equal((await q("a", "SELECT target_id FROM help_redirects WHERE kind='collection' AND slug='100001-getting-started'"))[0]?.target_id, await node("100001"));

    // An article in two languages, published as it was, its image re-hosted and placed.
    const a1 = await relayOf("article", "200001");
    const locales = await q<{ locale: string; status: string; slug: string; published_title: string; published_body: any }>("a", "SELECT locale,status,slug,published_title,published_body FROM knowledge_locales WHERE record_id=$1 ORDER BY locale", [a1]);
    assert.deepEqual(locales.map((l) => [l.locale, l.status, l.published_title]), [
      ["en", "published", "Reset your password"],
      ["fr", "published", "Réinitialiser votre mot de passe"],
    ]);
    assert.equal(locales[0].slug, "reset-your-password");
    assert.equal((await q("a", "SELECT target_id FROM help_redirects WHERE kind='article' AND locale='en' AND slug='200001-reset-your-password'"))[0]?.target_id, a1);
    assert.equal((await q("a", "SELECT target_id FROM help_redirects WHERE kind='article' AND locale='fr' AND slug='200001-reinitialiser-votre-mot-de-passe'"))[0]?.target_id, a1);
    const image = locales[0].published_body.content.find((b: any) => b.type === "image");
    assert.ok(image, "the image is in the article");
    const [file] = await q("a", "SELECT purpose,status,record_id,clean_key FROM knowledge_files WHERE id=$1", [image.attrs.attachmentId]);
    assert.deepEqual([file.purpose, file.status, file.record_id], ["article_image", "ready", a1]);
    assert.equal(locales[0].published_body.content[0].type, "heading");
    const [rec] = await q("a", "SELECT owner_id,audience,for_help_center,for_ai FROM knowledge_records WHERE id=$1", [a1]);
    assert.deepEqual([rec.owner_id, rec.audience, rec.for_help_center, rec.for_ai], ["owner", "public", true, false], "Zoe uses it only once a manager says so");
    assert.ok((await q("a", "SELECT 1 FROM help_placements WHERE node_id=$1 AND record_id=$2", [await node("100001"), a1])).length);
    assert.ok((await q("a", "SELECT 1 FROM knowledge_search WHERE record_id=$1", [a1])).length, "searchable");
    // A draft stays a draft; an article in the deep collection is placed in its section, without what couldn't come.
    assert.equal((await q("a", "SELECT status FROM knowledge_locales WHERE record_id=$1", [await relayOf("article", "200002")]))[0].status, "draft");
    const a3 = await relayOf("article", "200003");
    assert.ok((await q("a", "SELECT 1 FROM help_placements WHERE node_id=$1 AND record_id=$2", [await node("100003"), a3])).length);
    assert.ok(done.report.examples.article.conflicts.some((c: any) => c.id === "200003" && c.why === "brought across without an image that couldn't be brought across, an embedded frame"));
    assert.ok(done.report.examples.attachment.skipped.some((s: any) => s.id === "200003" && s.why === "it isn't a PNG or JPEG"));
    // Audiences: signed-in customers only, and restricted (reported); empty but published stays a draft.
    const a4 = await relayOf("article", "200004");
    assert.deepEqual(Object.values((await q("a", "SELECT audience,for_help_center FROM knowledge_records WHERE id=$1", [a4]))[0]), ["signed_in", false]);
    const a6 = await relayOf("article", "200006");
    assert.equal((await q("a", "SELECT status FROM knowledge_locales WHERE record_id=$1", [a6]))[0].status, "draft");
    assert.ok(done.report.examples.article.conflicts.some((c: any) => c.id === "200006" && /restricted/.test(c.why)));

    // Macros (decision 19): shared, placeholders as variables, the rest reported.
    const macros = await q<{ name: string; shared: boolean; owner_id: string; body: any }>("a", "SELECT name,shared,owner_id,body FROM macros ORDER BY name");
    assert.deepEqual(macros.map((m) => [m.name, m.shared, m.owner_id]), [
      ["Company hello", true, "owner"],
      ["Escalate to billing", true, "owner"],
      ["Thanks for waiting", true, "owner"],
    ]);
    assert.ok(JSON.stringify(macros[2].body).includes('"contact.first_name"'));
    assert.ok(done.report.examples.macro.conflicts.some((c: any) => c.id === "m2" && /only to some teams/.test(c.why)));
    assert.ok(done.report.examples.macro.conflicts.some((c: any) => c.id === "m3" && c.why === "brought across without the placeholder company.name"));

    /* ---- Again: nothing twice --------------------------------------------------------------------------------- */
    const again = await run("import");
    assert.deepEqual([again.counts.article.already, again.counts.article.created, again.counts.macro.already, again.counts.help_center.already], [6, 0, 3, 2]);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM knowledge_records"))[0].n, 6);

    /* ---- Macros Intercom won't serve: reported, the rest stands; per workspace ---------------------------------- */
    const refused = await run("import", "b");
    assert.equal(refused.status, "succeeded", refused.error ?? "");
    assert.ok(refused.report.examples.macro.skipped.some((s: any) => s.why === "Intercom didn't let this token read macros (403)"));
    assert.equal((await q("b", "SELECT count(*)::int AS n FROM knowledge_records"))[0].n, 6);
    assert.equal((await q("b", "SELECT count(*)::int AS n FROM macros"))[0].n, 0);
    assert.equal((await q("a", "SELECT count(*)::int AS n FROM macros"))[0].n, 3, "a's are a's");

    /* ---- Only an import writes an imported article ----------------------------------------------------------------- */
    await assert.rejects(as("a", (x) => importArticle(x, "a", { id: crypto.randomUUID(), ownerId: "owner", audience: "public", forHelpCenter: false, locales: [], images: [] })), /Only an import writes imported articles/);
  } finally {
    await standIn.close();
    await refusing.close();
    await db.close();
  }
});

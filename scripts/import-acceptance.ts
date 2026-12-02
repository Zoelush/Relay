import { mkdirSync, writeFileSync } from "node:fs";
import { tenant } from "../server/db";
import { seedFoundation } from "../server/people";
import { runJob } from "../server/jobs";
import { changeImport, readImport, runImport, type ImportEnvironment } from "../server/importer";
import { localAttachmentStorage } from "./local-storage";
import { fileOf, seedStandIn, startIntercomStandIn, type StandInData, type StandInPart } from "./local-intercom";
import { server } from "../tests/postgres/server";

/**
 * Phase 17's acceptance run (docs/IMPORT_STEP5.md, I3b; decisions 21 and 22): a whole made-up
 * Intercom workspace imported into a throwaway PostgreSQL 17 through the importer's own job, as the
 * runtime role with row-level security on, then verified and timed.
 *
 * - 100,000 conversations (6 parts on average, one in a hundred with 200), 25,000 people, 2,500
 *   companies, 1,000 tickets, 300 articles in two languages, 50 macros, and small files on 1% of
 *   conversations.
 * - Each stage is timed; the run fails if anything doesn't add up, or if it takes over an hour.
 * - The report is printed and written to `test-results/import-acceptance.txt`.
 *
 * `npm run import:acceptance`. `IMPORT_SCALE=0.05` runs a twentieth of it (a trial, not the
 * acceptance). Never part of `npm test` or `npm run test:postgres` (decision 4).
 */
const SCALE = Number(process.env.IMPORT_SCALE ?? 1);
const N = {
  conversations: Math.round(100_000 * SCALE),
  contacts: Math.round(25_000 * SCALE),
  companies: Math.round(2_500 * SCALE),
  tickets: Math.round(1_000 * SCALE),
  articles: Math.round(300 * SCALE),
  macros: 50,
};
const LIMIT_MS = 60 * 60 * 1000;
const TOKEN = "YWNjZXB0YW5jZS1ydW4tdG9rZW4tMDAwMDAwMA==";

/** The made-up workspace, the same every time. */
function workspace(): StandInData {
  const data = seedStandIn({ contacts: N.contacts, companies: N.companies, conversations: 0, tickets: true, helpCenter: true });
  const contact = (i: number) => data.contacts[i % data.contacts.length].id;
  for (let i = 0; i < N.conversations; i++) {
    const start = 1_700_000_000 + i * 300;
    const c = contact(i * 7);
    const admin = i % 4 === 0 ? "a2" : "a1";
    const long = i % 100 === 99;
    const turns = long ? 100 : 1 + (i % 3);
    const parts: StandInPart[] = [{ id: `p${i}-a`, part_type: "assignment", body: null, created_at: start + 30, author: { type: "admin", id: "a1" }, assigned_to: { type: "admin", id: admin } }];
    for (let t = 0; t < turns; t++) {
      parts.push({ id: `p${i}-r${t}`, part_type: "comment", body: `Reply ${t + 1} about order ${i}.`, created_at: start + 60 + t * 120, author: { type: "admin", id: admin } });
      parts.push({ id: `p${i}-c${t}`, part_type: "comment", body: `Thanks, and one more question (${t + 1}).`, created_at: start + 120 + t * 120, author: { type: "user", id: c }, ...(i % 100 === 7 && t === 0 ? { attachments: [fileOf(i % 200 === 7 ? "photo.png" : "receipt.pdf")] } : {}) });
    }
    if (i % 5 === 0) parts.push({ id: `p${i}-n`, part_type: "note", body: "Checked the account.", created_at: start + 200, author: { type: "admin", id: "a1" } });
    const closed = i % 10 !== 1;
    if (closed) parts.push({ id: `p${i}-x`, part_type: "close", body: null, created_at: start + 60 + turns * 120 + 60, author: { type: "admin", id: admin } });
    data.conversations.push({
      id: `conv${i + 1}`,
      created_at: start,
      updated_at: start + turns * 120 + 120,
      title: null,
      state: closed ? "closed" : "open",
      snoozed_until: null,
      admin_assignee_id: admin,
      priority: i % 9 === 0 ? "priority" : "not_priority",
      source: { type: i % 4 === 3 ? "email" : "conversation", subject: i % 4 === 3 ? `Order ${i}` : null, body: `Where is order ${i}?`, author: { type: "user", id: c } },
      contact: c,
      tags: i % 3 === 0 ? [data.tags[i % data.tags.length].id] : [],
      rating: closed && i % 6 === 0 ? { rating: 3 + (i % 3), remark: null, created_at: start + 9_000 } : null,
      parts,
      custom_attributes: i % 2 === 0 ? { "Order number": `A-${i}`, Region: i % 4 === 0 ? "EMEA" : "US" } : {},
      ticket: null,
    });
  }
  // Tickets: most for customers, some trackers and back-office work linked to them.
  data.tickets = [];
  for (let i = 0; i < N.tickets; i++) {
    const category = i % 10 === 9 ? "Tracker" : i % 10 === 8 ? "Back-office" : "Customer";
    const type = category === "Tracker" ? "tt-track" : category === "Back-office" ? "tt-refund" : "tt-bug";
    const prefix = type === "tt-track" ? "track" : type === "tt-refund" ? "refund" : "bug";
    data.tickets.push({
      id: `tk${i + 1}`,
      category,
      type,
      state: `${prefix}-${["new", "doing", "wait", "done"][i % 4]}`,
      contact: category === "Customer" ? contact(i * 13) : null,
      title: `Ticket ${i + 1}`,
      description: `Something about ticket ${i + 1}.`,
      attributes: { _default_title_: `Ticket ${i + 1}`, ...(type === "tt-bug" ? { Severity: i % 2 ? "Low" : "High" } : {}) },
      created_at: 1_760_000_000 + i * 600,
      open: i % 4 !== 3,
      admin_assignee_id: "a1",
      links: category === "Customer" ? [] : [`tk${i}`],
      parts: [{ id: `tkp${i}`, part_type: "comment", body: "Looking into it.", created_at: 1_760_000_000 + i * 600 + 60, author: { type: "admin", id: "a1", name: "Owner Admin" } }],
    });
  }
  // Articles in English and French, in the stand-in's collections; one in fifty with an image.
  const collections = ["100001", "100002", "100003", "100005"];
  data.articles = Array.from({ length: N.articles }, (_, i) => ({
    id: `30${String(i).padStart(4, "0")}`,
    title: `How to do thing ${i + 1}`,
    body: `<h2>Thing ${i + 1}</h2><p>Open <b>Settings</b>, then choose <a href="https://example.com/${i}">this</a>.</p><ul><li>First</li><li>Second</li></ul>${i % 50 === 0 ? `<img src="{{host}}/downloads/photo.png">` : ""}`,
    state: i % 7 === 0 ? ("draft" as const) : ("published" as const),
    parent_ids: [collections[i % collections.length]],
    audience: "everyone",
    author_id: "a1",
    url: `https://intercom.help/example/en/articles/30${String(i).padStart(4, "0")}-how-to-do-thing-${i + 1}`,
    translations: { fr: { title: `Comment faire la chose ${i + 1}`, body: `<p>Ouvrez <b>Réglages</b>.</p>`, state: "published" as const, url: `https://intercom.help/example/fr/articles/30${String(i).padStart(4, "0")}-comment-faire-${i + 1}` } },
  }));
  data.macros = Array.from({ length: N.macros }, (_, i) => ({ id: `mac${i}`, name: `Macro ${i + 1}`, body: `<p>Hi <attribute key="user.first_name"></attribute>, about ${i + 1}.</p>`, body_text: "", visible_to: "everyone" as const }));
  return data;
}

async function main() {
  const lines: string[] = [];
  const say = (line: string) => {
    lines.push(line);
    console.log(line);
  };
  const generating = Date.now();
  const data = workspace();
  const parts = data.conversations.reduce((n, c) => n + c.parts.length + 1, 0);
  say(`Phase 17's acceptance run (I3b), scale ${SCALE}: ${data.conversations.length} conversations (${parts} parts), ${data.contacts.length} people, ${data.companies.length} companies, ${data.tickets.length} tickets, ${data.articles.length} articles, ${data.macros.length} macros.`);
  say(`Made-up workspace generated in ${((Date.now() - generating) / 1000).toFixed(1)} s.`);
  const { pg, connect } = await server();
  const standIn = await startIntercomStandIn({ token: TOKEN, data });
  const env: ImportEnvironment = { key: "k".repeat(40), intercom: { baseUrl: standIn.baseUrl, policy: { allowHosts: [standIn.host] } }, storage: localAttachmentStorage().storage, downloads: { allowHosts: [standIn.host] } };
  let failed = false;
  try {
    await tenant(connect, "a", (db) => seedFoundation(db, "a", "owner-a", { origins: [], master: "m".repeat(40), identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
    await tenant(connect, "a", async (db) => {
      await db.query("UPDATE workspace_features SET enabled=true WHERE name IN ('import_v1','knowledge_v1','help_center_v1','tickets_v1','channels_v1','channel_email_v1')");
      await db.query("INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) VALUES('a','owner','owner@example.test','x')");
    });
    const act = (p: Record<string, unknown>) => tenant(connect, "a", (db) => changeImport(db, "a", "owner-a", crypto.randomUUID(), p, env)) as Promise<{ runId?: string }>;
    await act({ action: "connect", token: TOKEN, region: "us" });
    const { runId } = await act({ action: "start", mode: "import" });
    const started = Date.now();
    const stages = new Map<string, number>();
    let steps = 0;
    for (;;) {
      const [run] = (await tenant(connect, "a", (db) => db.query<{ status: string; job_id: string; stage: string | null }>("SELECT status,job_id,checkpoint->>'stage' AS stage FROM import_runs WHERE id=$1", [runId]))).rows;
      if (run.status !== "running") break;
      const stage = run.stage ?? "admins";
      const t = Date.now();
      await runJob(connect, "a", run.job_id, { "import.run": (job) => runImport(connect, env, job) });
      stages.set(stage, (stages.get(stage) ?? 0) + Date.now() - t);
      if (++steps % 200 === 0) say(`  … ${steps} steps, ${stage}, ${((Date.now() - started) / 60000).toFixed(1)} min`);
    }
    const total = Date.now() - started;
    const done = (await tenant(connect, "a", (db) => readImport(db, "a", "owner-a"))).runs.find((r) => r.id === runId)!;
    say(`Run ${done.status} in ${(total / 60000).toFixed(1)} min over ${steps} steps (${standIn.requests()} requests to the stand-in).`);
    say("Time by stage:");
    for (const [stage, ms] of stages) say(`  ${stage.padEnd(14)} ${(ms / 1000).toFixed(1).padStart(8)} s`);
    say("Counts (read / added / matched / already / skipped / conflicts):");
    for (const [kind, c] of Object.entries(done.counts)) say(`  ${kind.padEnd(22)} ${[c.read, c.created, c.matched, c.already, c.skipped, c.conflicts].join(" / ")}`);
    // Verified against the database, not only the run's own counts.
    const count = async (sql: string) => Number((await tenant(connect, "a", (db) => db.query<{ n: number }>(sql))).rows[0].n);
    const checks: [string, number, number][] = [
      ["conversations (with tickets' own)", await count("SELECT count(*)::int AS n FROM conversations WHERE imported_from='intercom'"), data.conversations.length + data.tickets.length],
      ["conversations in the id map", await count("SELECT count(*)::int AS n FROM import_map WHERE object_type='conversation'"), data.conversations.length],
      ["people in the id map", await count("SELECT count(*)::int AS n FROM import_map WHERE object_type='contact'"), data.contacts.length],
      ["companies", await count("SELECT count(*)::int AS n FROM companies"), data.companies.length],
      ["tickets", await count("SELECT count(*)::int AS n FROM tickets"), data.tickets.length],
      ["articles", await count("SELECT count(*)::int AS n FROM knowledge_records WHERE source='article'"), data.articles.length],
      ["macros", await count("SELECT count(*)::int AS n FROM macros"), data.macros.length],
    ];
    say("Verified in the database (found / expected):");
    for (const [what, found, expected] of checks) {
      say(`  ${what.padEnd(34)} ${found} / ${expected}${found === expected ? "" : "  MISMATCH"}`);
      if (found !== expected) failed = true;
    }
    const customerParts = await count("SELECT count(*)::int AS n FROM conversation_parts p JOIN conversations c ON c.workspace_id=p.workspace_id AND c.id=p.conversation_id WHERE c.imported_from='intercom' AND p.kind IN ('customer_message','teammate_reply','internal_note')");
    say(`  messages, replies and notes stored: ${customerParts}`);
    say(`Discrepancies reported by the run: ${done.report.discrepancies?.length ? done.report.discrepancies.join("; ") : "none"}`);
    if (done.status !== "succeeded" || done.report.discrepancies?.length) failed = true;
    if (SCALE === 1 && total > LIMIT_MS) {
      say(`Over the hour (decision 22): ${(total / 60000).toFixed(1)} min.`);
      failed = true;
    }
    say(failed ? "FAILED" : SCALE === 1 ? "PASSED: the acceptance run." : `PASSED at scale ${SCALE} (a trial, not the acceptance).`);
  } finally {
    await standIn.close();
    await pg.stop();
    mkdirSync("test-results", { recursive: true });
    writeFileSync(`test-results/import-acceptance${SCALE === 1 ? "" : "-" + SCALE}.txt`, lines.join("\n") + "\n");
  }
  process.exit(failed ? 1 : 0);
}

void main();

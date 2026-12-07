import { fileOf, seedStandIn, type StandInData, type StandInPart } from "./local-intercom";

/**
 * The acceptance-size workspace (phase 17 I3b, decision 21 of docs/IMPORT_PLAN.md): the made-up
 * Intercom workspace that `npm run import:acceptance` imports, and that `npm run index:review`
 * (S3a, docs/SCALE_STEP3.md) builds through the same importer before exercising it.
 */
export const ACCEPTANCE_TOKEN = "YWNjZXB0YW5jZS1ydW4tdG9rZW4tMDAwMDAwMA==";
export const acceptanceSizes = (scale: number) => ({
  conversations: Math.round(100_000 * scale),
  contacts: Math.round(25_000 * scale),
  companies: Math.round(2_500 * scale),
  tickets: Math.round(1_000 * scale),
  articles: Math.round(300 * scale),
  macros: 50,
});

/** The made-up workspace, the same every time. */
export function acceptanceWorkspace(scale = 1): StandInData {
  const N = acceptanceSizes(scale);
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

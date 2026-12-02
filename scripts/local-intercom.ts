import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A stand-in for Intercom's REST API (docs/IMPORT_STEP1.md, phase 17 I1), on loopback, for tests
 * and the local relay. The importer never reaches a real Intercom workspace from either
 * (decision 2). It serves the endpoints the importer reads, in Intercom's shapes and paging, from
 * made-up data, and can refuse requests for rate limiting and fail on cue so resumption is tested.
 */
export type StandInAdmin = { id: string; name: string; email: string | null };
export type StandInTag = { id: string; name: string };
export type StandInAttribute = { model: "contact" | "company"; name: string; data_type: string; options?: string[]; custom: boolean; archived?: boolean };
export type StandInCompany = {
  id: string;
  company_id: string | null;
  name: string | null;
  plan?: string | null;
  monthly_spend?: number | null;
  website?: string | null;
  industry?: string | null;
  size?: number | null;
  custom_attributes?: Record<string, unknown>;
  tags?: string[];
};
export type StandInContact = {
  id: string;
  role: "user" | "lead";
  external_id: string | null;
  email: string | null;
  phone?: string | null;
  name: string | null;
  created_at?: number;
  signed_up_at?: number | null;
  last_seen_at?: number | null;
  custom_attributes?: Record<string, unknown>;
  tags?: string[];
  companies?: string[];
};
/** Phase 17 I2a: a conversation, as Intercom's retrieve sends it with `display_as=plaintext`. */
export type StandInPart = {
  id: string;
  part_type: string;
  body: string | null;
  created_at: number;
  author: { type: string; id: string; name?: string };
  assigned_to?: { type: string; id: string } | null;
  attachments?: { name: string; url: string; content_type: string; filesize: number }[];
};
export type StandInConversation = {
  id: string;
  created_at: number;
  updated_at: number;
  title: string | null;
  state: "open" | "closed" | "snoozed";
  snoozed_until: number | null;
  admin_assignee_id: string | null;
  priority: "priority" | "not_priority";
  source: { type: string; subject: string | null; body: string; author: { type: string; id: string; name?: string } };
  contact: string;
  tags: string[];
  rating: { rating: number; remark: string | null; created_at: number } | null;
  parts: StandInPart[];
  /** More parts than it sends (Intercom sends up to 500). */
  total?: number;
  /** I2b: its own attributes, and (converted) the ticket it became. */
  custom_attributes?: Record<string, unknown>;
  ticket?: { id: string } | null;
};
/** Phase 17 I2b: a ticket type, with its states and fields, as a ticket embeds it. */
export type StandInTicketType = {
  id: string;
  name: string;
  category: "Customer" | "Back-office" | "Tracker";
  description: string;
  states: { id: string; category: string; internal_label: string; external_label: string }[];
  attributes: { name: string; data_type: string; options?: string[] }[];
};
export type StandInTicket = {
  id: string;
  category: "Customer" | "Back-office" | "Tracker";
  type: string;
  state: string;
  contact: string | null;
  title: string;
  description: string;
  attributes: Record<string, unknown>;
  created_at: number;
  open: boolean;
  admin_assignee_id: string | null;
  links: string[];
  parts: StandInPart[];
};
/** The files the stand-in serves at /downloads/<name> (as Intercom's attachment addresses). */
const FILES: Record<string, { type: string; bytes: Uint8Array }> = {
  "receipt.pdf": { type: "application/pdf", bytes: new TextEncoder().encode("%PDF-1.4\n% a receipt\n%%EOF\n") },
  "photo.png": { type: "image/png", bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137]) },
  "notes.docx": { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes: new Uint8Array([80, 75, 3, 4, 20, 0]) },
  "virus.txt": { type: "text/plain", bytes: new TextEncoder().encode("X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*") },
  "fake.png": { type: "image/png", bytes: new TextEncoder().encode("not really a picture") },
  "huge.pdf": { type: "application/pdf", bytes: new TextEncoder().encode("%PDF-1.4\n") },
};
export const fileOf = (name: string, filesize?: number) => ({ name, url: `/downloads/${name}`, content_type: FILES[name].type, filesize: filesize ?? FILES[name].bytes.length });
export type StandInData = {
  app: { id_code: string; name: string };
  me: StandInAdmin;
  admins: StandInAdmin[];
  tags: StandInTag[];
  attributes: StandInAttribute[];
  companies: StandInCompany[];
  contacts: StandInContact[];
  conversations: StandInConversation[];
  /** I2b. */
  conversationAttributes: { name: string; data_type: string; options?: string[] }[];
  ticketTypes: StandInTicketType[];
  tickets: StandInTicket[];
  /** I3a: help centers, collections, articles (bodies may name `{{host}}`, the stand-in's own address) and macros. */
  helpCenters: { id: string; identifier: string; display_name: string; locales: string[]; default: boolean }[];
  collections: { id: string; name: string; description: string; order: number; parent_id: string | null; help_center_id: string | null; url: string; translated?: Record<string, { name: string; description: string }> }[];
  articles: {
    id: string;
    title: string;
    body: string;
    state: "published" | "draft";
    parent_ids: string[];
    audience: string;
    author_id: string;
    url: string;
    translations?: Record<string, { title: string; body: string; state: "published" | "draft"; url: string }>;
  }[];
  macros: { id: string; name: string; body: string; body_text: string; visible_to: "everyone" | "specific_teams" }[];
};
export type StandInOptions = {
  token: string;
  data: StandInData;
  /** Companies per scroll page (Intercom doesn't say; 50 here). */
  scrollPage?: number;
  /** I3a: refuse macros (403), as a token without access to them would be. */
  macrosForbidden?: boolean;
  /** Every nth request is refused with 429 and Retry-After (seconds). */
  rateLimit?: { every: number; retryAfter: number };
  /** Requests whose number (1-based) gets a 500, once each. */
  failOn?: number[];
};

/** Made-up data of a given size, the same every time. */
export function seedStandIn(n: { contacts: number; companies: number; tags?: number; conversations?: number; tickets?: boolean; helpCenter?: boolean }): StandInData {
  const tags = Array.from({ length: n.tags ?? 5 }, (_, i) => ({ id: `t${i + 1}`, name: ["VIP", "Churn risk", "Beta", "Enterprise", "Partner"][i] ?? `Tag ${i + 1}` }));
  const companies: StandInCompany[] = Array.from({ length: n.companies }, (_, i) => ({
    id: `co${i + 1}`,
    company_id: `acme-${i + 1}`,
    name: `Company ${i + 1}`,
    plan: ["Starter", "Pro", "Enterprise"][i % 3],
    monthly_spend: (i % 7) * 100,
    website: `https://company${i + 1}.example`,
    industry: ["Retail", "Software", "Finance"][i % 3],
    size: 10 + i,
    custom_attributes: { "Account tier": ["gold", "silver"][i % 2], renewal_date: 1767225600 + i * 86400 },
    tags: i % 4 === 0 ? [tags[3].id] : [],
  }));
  const contacts: StandInContact[] = Array.from({ length: n.contacts }, (_, i) => {
    const user = i % 5 !== 4;
    return {
      id: `c${i + 1}`,
      role: user ? "user" : "lead",
      external_id: user ? `user-${i + 1}` : null,
      email: `person${i + 1}@example.test`,
      phone: i % 3 === 0 ? `+4477009${String(i).padStart(5, "0")}` : null,
      name: `Person ${i + 1}`,
      created_at: 1700000000 + i * 3600,
      signed_up_at: user ? 1700000000 + i * 3600 : null,
      last_seen_at: 1760000000 + i * 60,
      custom_attributes: { plan_name: ["free", "pro"][i % 2], "Seats used": i % 20, beta_user: i % 2 === 0 },
      tags: [tags[i % tags.length].id, ...(i % 12 === 0 ? tags.slice(0, Math.min(tags.length, 12)).map((t) => t.id) : [])].filter((v, j, a) => a.indexOf(v) === j),
      companies: n.companies ? [companies[i % n.companies].id] : [],
    };
  });
  const conversations: StandInConversation[] = Array.from({ length: n.conversations ?? 0 }, (_, i) => {
    const start = 1750000000 + i * 7200;
    const contact = contacts[i % Math.max(1, contacts.length)]?.id ?? "c1";
    const source = i % 9 === 8 ? "twitter" : i % 4 === 3 ? "email" : "conversation";
    const state = i % 10 === 1 ? "open" : i % 10 === 2 ? "snoozed" : "closed";
    const parts: StandInPart[] = [
      { id: `p${i}-1`, part_type: "assignment", body: null, created_at: start + 60, author: { type: "admin", id: "a1", name: "Owner Admin" }, assigned_to: { type: "admin", id: i % 3 === 0 ? "a2" : "a1" } },
      { id: `p${i}-2`, part_type: "comment", body: `Thanks for writing in about order ${1000 + i}.`, created_at: start + 300, author: { type: "admin", id: i % 3 === 0 ? "a2" : "a1", name: i % 3 === 0 ? "Former Agent" : "Owner Admin" } },
      { id: `p${i}-3`, part_type: "note", body: `Checked the order: it shipped.`, created_at: start + 400, author: { type: "admin", id: "a1", name: "Owner Admin" } },
      { id: `p${i}-4`, part_type: "comment", body: `Great, thank you!`, created_at: start + 900, author: { type: "user", id: contact } },
      ...(i % 5 === 0 ? [{ id: `p${i}-5`, part_type: "comment", body: "Is there anything else I can help with?", created_at: start + 950, author: { type: "bot", id: "fin", name: "Fin" } }] : []),
      ...(i % 7 === 0 ? [{ id: `p${i}-6`, part_type: "comment", body: "", created_at: start + 960, author: { type: "user", id: contact }, attachments: [fileOf("receipt.pdf")] }] : []),
      ...(i === 0
        ? [{ id: `p${i}-6b`, part_type: "comment", body: "Here are the rest.", created_at: start + 965, author: { type: "user", id: contact }, attachments: [fileOf("photo.png"), fileOf("notes.docx"), fileOf("virus.txt"), fileOf("fake.png"), fileOf("huge.pdf", 20 * 1024 * 1024)] }]
        : []),
      { id: `p${i}-7`, part_type: "conversation_attribute_updated_by_admin", body: null, created_at: start + 970, author: { type: "admin", id: "a1" } },
      ...(state === "closed" ? [{ id: `p${i}-8`, part_type: "close", body: null, created_at: start + 1000, author: { type: "admin", id: "a1", name: "Owner Admin" } }] : []),
      ...(state === "snoozed" ? [{ id: `p${i}-8`, part_type: "snoozed", body: null, created_at: start + 1000, author: { type: "admin", id: "a1", name: "Owner Admin" } }] : []),
    ];
    return {
      id: `conv${i + 1}`,
      created_at: start,
      updated_at: start + 1000,
      title: null,
      state,
      snoozed_until: state === "snoozed" ? 1893456000 : null,
      admin_assignee_id: i % 3 === 0 ? "a2" : "a1",
      priority: i % 6 === 0 ? "priority" : "not_priority",
      source: { type: source, subject: source === "email" ? `Order ${1000 + i}` : null, body: `Where is my order ${1000 + i}?`, author: { type: "user", id: contact } },
      contact,
      tags: i % 2 === 0 ? [tags[0].id] : [],
      rating: state === "closed" && i % 3 === 0 ? { rating: 4 + (i % 2), remark: i % 2 ? "Quick and kind" : null, created_at: start + 1100 } : null,
      parts,
      ...(i === 0 ? { total: parts.length + 3 } : {}),
      // I2b: its attributes (one that doesn't fit its type), and conv5 became a ticket.
      custom_attributes: i % 2 === 0 ? { "Order number": `A-${1000 + i}`, "Refund amount": i === 2 ? "lots" : 12.5, Region: i % 4 === 0 ? "EMEA" : "US", "Linked record": "x" } : {},
      ticket: i === 4 && n.tickets ? { id: `conv${i + 1}` } : null,
    };
  });
  const states = (prefix: string) => [
    { id: `${prefix}-new`, category: "submitted", internal_label: "New", external_label: "Received" },
    { id: `${prefix}-doing`, category: "in_progress", internal_label: "Investigating", external_label: "In progress" },
    { id: `${prefix}-wait`, category: "waiting_on_customer", internal_label: "Waiting on you", external_label: "Waiting on you" },
    { id: `${prefix}-done`, category: "resolved", internal_label: "Fixed", external_label: "Resolved" },
  ];
  const ticketTypes: StandInTicketType[] = n.tickets
    ? [
        { id: "tt-bug", name: "Bug report", category: "Customer", description: "Something broken", states: states("bug"), attributes: [{ name: "_default_title_", data_type: "string" }, { name: "Severity", data_type: "list", options: ["Low", "High"] }, { name: "Order number", data_type: "string" }] },
        { id: "tt-track", name: "Engineering tracker", category: "Tracker", description: "", states: states("track"), attributes: [] },
        { id: "tt-refund", name: "Refund approval", category: "Back-office", description: "", states: states("refund"), attributes: [{ name: "Approved by finance", data_type: "boolean" }] },
      ]
    : [];
  const c = (i: number) => contacts[i % Math.max(1, contacts.length)]?.id ?? "c1";
  const tickets: StandInTicket[] = n.tickets
    ? [
        { id: "conv5", category: "Customer", type: "tt-bug", state: "bug-doing", contact: c(4), title: "Order 1004 never arrived", description: "", attributes: { _default_title_: "Order 1004 never arrived", Severity: "High" }, created_at: 1750000000 + 4 * 7200 + 1200, open: true, admin_assignee_id: "a1", links: ["tk-track"], parts: [] },
        {
          id: "tk-1",
          category: "Customer",
          type: "tt-bug",
          state: "bug-done",
          contact: c(1),
          title: "The app crashes on login",
          description: "It crashes every time I sign in.",
          attributes: { _default_title_: "The app crashes on login", Severity: "Low", "Order number": "A-77" },
          created_at: 1760000000,
          open: false,
          admin_assignee_id: "a1",
          links: ["tk-track", "tk-refund"],
          parts: [
            { id: "tk1-1", part_type: "comment", body: "A screenshot.", created_at: 1760000100, author: { type: "user", id: c(1) }, attachments: [fileOf("photo.png")] },
            { id: "tk1-2", part_type: "ticket_state_updated_by_admin", body: null, created_at: 1760000200, author: { type: "admin", id: "a1" } },
            { id: "tk1-3", part_type: "comment", body: "Fixed in today's release.", created_at: 1760000300, author: { type: "admin", id: "a1", name: "Owner Admin" } },
          ],
        },
        { id: "tk-track", category: "Tracker", type: "tt-track", state: "track-doing", contact: null, title: "Login crash", description: "Crash on sign-in in 4.2", attributes: { _default_title_: "Login crash" }, created_at: 1760000050, open: true, admin_assignee_id: "a2", links: ["conv5", "tk-1"], parts: [{ id: "tr-1", part_type: "note", body: "Reproduced on iOS.", created_at: 1760000060, author: { type: "admin", id: "a2", name: "Former Agent" } }] },
        { id: "tk-refund", category: "Back-office", type: "tt-refund", state: "refund-new", contact: null, title: "Refund for the crash", description: "", attributes: { _default_title_: "Refund for the crash", "Approved by finance": true }, created_at: 1760000400, open: true, admin_assignee_id: null, links: ["tk-1"], parts: [] },
      ]
    : [];
  const hc = !!n.helpCenter;
  const site = "https://intercom.help/example/en";
  return {
    helpCenters: hc
      ? [
          { id: "hc1", identifier: "example", display_name: "Example Co", locales: ["en", "fr"], default: true },
          { id: "hc2", identifier: "partners", display_name: "Partners", locales: ["en"], default: false },
        ]
      : [],
    collections: hc
      ? [
          { id: "100001", name: "Getting started", description: "The basics", order: 0, parent_id: null, help_center_id: "hc1", url: `${site}/collections/100001-getting-started`, translated: { fr: { name: "Pour commencer", description: "Les bases" } } },
          { id: "100002", name: "Billing", description: "", order: 1, parent_id: null, help_center_id: "hc1", url: `${site}/collections/100002-billing` },
          { id: "100003", name: "Invoices", description: "", order: 0, parent_id: "100002", help_center_id: null, url: `${site}/collections/100003-invoices` },
          { id: "100004", name: "Old invoices", description: "", order: 0, parent_id: "100003", help_center_id: null, url: `${site}/collections/100004-old-invoices` },
          { id: "100005", name: "Partner guides", description: "", order: 0, parent_id: null, help_center_id: "hc2", url: "https://intercom.help/partners/en/collections/100005-partner-guides" },
        ]
      : [],
    articles: hc
      ? [
          {
            id: "200001",
            title: "Reset your password",
            body: `<h1>Reset your password</h1><p>Open <b>Settings</b>, then <a href="https://example.com/account">Account</a>.</p><ul><li>Choose <i>Reset</i></li><li>Check your email</li></ul><p><img src="{{host}}/downloads/photo.png" alt="The settings page"></p>`,
            state: "published",
            parent_ids: ["100001"],
            audience: "everyone",
            author_id: "a1",
            url: `${site}/articles/200001-reset-your-password`,
            translations: { fr: { title: "Réinitialiser votre mot de passe", body: "<p>Ouvrez <b>Réglages</b>.</p>", state: "published", url: "https://intercom.help/example/fr/articles/200001-reinitialiser-votre-mot-de-passe" } },
          },
          { id: "200002", title: "Read an invoice", body: "<p>Each line is a seat.</p>", state: "draft", parent_ids: ["100003"], audience: "everyone", author_id: "a2", url: `${site}/articles/200002-read-an-invoice` },
          {
            id: "200003",
            title: "Invoices from 2019",
            body: `<p>Kept for seven years.</p><img src="{{host}}/downloads/fake.png"><iframe src="https://example.com/embed/1"></iframe>`,
            state: "published",
            parent_ids: ["100004"],
            audience: "everyone",
            author_id: "a1",
            url: `${site}/articles/200003-invoices-from-2019`,
          },
          { id: "200004", title: "Your account's limits", body: "<p>Ten projects on Pro.</p>", state: "published", parent_ids: [], audience: "all_users", author_id: "a1", url: `${site}/articles/200004-your-accounts-limits` },
          { id: "200005", title: "Partner FAQ", body: "<h2>Who can be a partner?</h2><p>Anyone.</p>", state: "published", parent_ids: ["100005"], audience: "everyone", author_id: "a1", url: "https://intercom.help/partners/en/articles/200005-partner-faq" },
          { id: "200006", title: "Refund rules", body: "", state: "published", parent_ids: ["100002"], audience: "restricted", author_id: "a1", url: `${site}/articles/200006-refund-rules` },
        ]
      : [],
    macros: hc
      ? [
          { id: "m1", name: "Thanks for waiting", body: `<p>Hi <attribute key="user.first_name"></attribute>, thanks for waiting!</p>`, body_text: "Hi {{first_name}}, thanks for waiting!", visible_to: "everyone" },
          { id: "m2", name: "Escalate to billing", body: "<p>I've passed this to our billing team.</p>", body_text: "I've passed this to our billing team.", visible_to: "specific_teams" },
          { id: "m3", name: "Company hello", body: "<p>Hello from {{ company.name }}!</p>", body_text: "Hello from {{ company.name }}!", visible_to: "everyone" },
        ]
      : [],
    conversations,
    conversationAttributes: [
      { name: "Order number", data_type: "string" },
      { name: "Refund amount", data_type: "decimal" },
      { name: "Region", data_type: "list", options: ["EMEA", "US"] },
      { name: "Linked record", data_type: "relationship" },
    ],
    ticketTypes,
    tickets,
    app: { id_code: "abc123", name: "Example Co (Intercom)" },
    me: { id: "a1", name: "Owner Admin", email: "owner@example.test" },
    admins: [
      { id: "a1", name: "Owner Admin", email: "owner@example.test" },
      { id: "a2", name: "Former Agent", email: "former@example.test" },
      { id: "a3", name: "Bot", email: null },
    ],
    tags,
    attributes: [
      { model: "contact", name: "plan_name", data_type: "string", options: ["free", "pro"], custom: true },
      { model: "contact", name: "Seats used", data_type: "integer", custom: true },
      { model: "contact", name: "beta_user", data_type: "boolean", custom: true },
      { model: "contact", name: "old_field", data_type: "string", custom: true, archived: true },
      { model: "contact", name: "email", data_type: "string", custom: false },
      { model: "company", name: "Account tier", data_type: "string", custom: true },
      { model: "company", name: "renewal_date", data_type: "date", custom: true },
    ],
    companies,
    contacts,
  };
}

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

/** Where an item is in its list, by id: built once per list, so a large workspace answers quickly (I3b). */
const INDEXES = new WeakMap<object, Map<string, number>>();
function indexOf<T extends { id: string }>(list: T[], id: string) {
  let m = INDEXES.get(list);
  if (!m || m.size !== list.length) INDEXES.set(list, (m = new Map(list.map((x, i) => [x.id, i]))));
  return m.get(id) ?? -1;
}

export async function startIntercomStandIn(options: StandInOptions) {
  const { data } = options;
  const scrollPage = options.scrollPage ?? 50;
  let requests = 0;
  const failed = new Set<number>();
  const scrolls = new Map<string, number>();
  const tagOf = (id: string) => data.tags.find((t) => t.id === id)!;
  const companyOut = (c: StandInCompany) => ({
    type: "company",
    id: c.id,
    company_id: c.company_id,
    name: c.name,
    plan: c.plan ? { type: "plan", id: "p-" + c.plan, name: c.plan } : null,
    monthly_spend: c.monthly_spend ?? null,
    website: c.website ?? null,
    industry: c.industry ?? null,
    size: c.size ?? null,
    custom_attributes: c.custom_attributes ?? {},
    tags: { type: "tag.list", tags: (c.tags ?? []).map((t) => ({ type: "tag", ...tagOf(t) })) },
  });
  const contactOut = (c: StandInContact) => {
    const ref = (ids: string[], kind: string) => ({ type: "list", data: ids.slice(0, 10).map((id) => ({ type: kind, id })), url: `/contacts/${c.id}/${kind === "tag" ? "tags" : "companies"}`, total_count: ids.length, has_more: ids.length > 10 });
    return {
      type: "contact",
      id: c.id,
      role: c.role,
      external_id: c.external_id,
      email: c.email,
      phone: c.phone ?? null,
      name: c.name,
      created_at: c.created_at ?? null,
      signed_up_at: c.signed_up_at ?? null,
      last_seen_at: c.last_seen_at ?? null,
      custom_attributes: c.custom_attributes ?? {},
      tags: ref(c.tags ?? [], "tag"),
      companies: ref(c.companies ?? [], "company"),
    };
  };
  const ticketOut = (t: StandInTicket) => {
    const type = data.ticketTypes.find((x) => x.id === t.type)!;
    const typeOut = {
      type: "ticket_type",
      id: type.id,
      name: type.name,
      description: type.description,
      category: type.category,
      archived: false,
      ticket_type_attributes: { type: "list", data: type.attributes.map((a) => ({ type: "ticket_type_attribute", name: a.name, data_type: a.data_type, input_options: a.options ? { list_options: a.options.map((label) => ({ label })) } : null, archived: false })) },
      ticket_states: { type: "list", data: type.states.map((s) => ({ type: "ticket_state", ...s })) },
    };
    return {
      type: "ticket",
      id: t.id,
      category: t.category,
      // Intercom keeps a ticket's title and description among its attributes.
      ticket_attributes: { ...t.attributes, ...(t.description ? { _default_description_: t.description } : {}) },
      ticket_state: { type: "ticket_state", ...type.states.find((s) => s.id === t.state)! },
      ticket_type: typeOut,
      contacts: { type: "contact.list", contacts: t.contact ? [{ type: "contact", id: t.contact }] : [] },
      admin_assignee_id: t.admin_assignee_id ?? 0,
      created_at: t.created_at,
      updated_at: t.created_at + 1000,
      open: t.open,
      snoozed_until: null,
      linked_objects: { type: "list", data: t.links.map((id) => ({ type: "ticket", id })), total_count: t.links.length, has_more: false },
      ticket_parts: { type: "ticket_part.list", ticket_parts: t.parts.map((p) => ({ type: "ticket_part", attachments: [], ...p })), total_count: t.parts.length },
    };
  };
  const absolute = <T extends { url: string }>(req: IncomingMessage, list: T[] | undefined): T[] => (list ?? []).map((a) => ({ type: "upload", ...a, url: a.url.startsWith("/") ? `http://${req.headers.host}${a.url}` : a.url }));
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    requests += 1;
    const n = requests;
    // I2b: attachment downloads are signed addresses in Intercom, needing no token.
    const download = /^\/downloads\/([^/]+)$/.exec(new URL(req.url ?? "/", "http://stand-in").pathname);
    if (download && FILES[download[1]]) {
      res.writeHead(200, { "content-type": FILES[download[1]].type });
      return res.end(Buffer.from(FILES[download[1]].bytes));
    }
    if (req.headers.authorization !== "Bearer " + options.token) return json(res, 401, { type: "error.list", errors: [{ code: "unauthorized", message: "Access Token Invalid" }] });
    if (options.failOn?.includes(n) && !failed.has(n)) {
      failed.add(n);
      return json(res, 500, { type: "error.list", errors: [{ code: "server_error" }] });
    }
    if (options.rateLimit && n % options.rateLimit.every === 0)
      return json(res, 429, { type: "error.list", errors: [{ code: "rate_limit_exceeded" }] }, { "retry-after": String(options.rateLimit.retryAfter) });
    const url = new URL(req.url ?? "/", "http://stand-in");
    const p = url.pathname;
    // I2b: the ticket search, Intercom's one read by POST.
    if (req.method === "POST" && p === "/tickets/search") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString() || "{}") as { pagination?: { per_page?: number; starting_after?: string } };
      const per = Math.min(150, Math.max(1, body.pagination?.per_page ?? 20));
      const after = body.pagination?.starting_after;
      const start = after ? indexOf(data.tickets, after) + 1 : 0;
      const page = data.tickets.slice(start, start + per);
      const more = start + per < data.tickets.length;
      return json(res, 200, { type: "ticket.list", tickets: page.map((t) => ({ type: "ticket", id: t.id })), total_count: data.tickets.length, pages: { type: "pages", ...(more ? { next: { starting_after: page.at(-1)!.id } } : {}) } });
    }
    if (req.method !== "GET") return json(res, 405, {});
    // I3a: help centers, collections and articles (paged by number), macros (by cursor).
    const numbered = <T,>(all: T[]) => {
      const n = Math.max(1, Number(url.searchParams.get("page") ?? 1));
      const per = Math.min(250, Math.max(1, Number(url.searchParams.get("per_page") ?? 20)));
      const total = Math.max(1, Math.ceil(all.length / per));
      return { type: "list", data: all.slice((n - 1) * per, n * per), total_count: all.length, pages: { type: "pages", page: n, per_page: per, total_pages: total, next: n < total ? `${p}?page=${n + 1}&per_page=${per}` : null } };
    };
    const hosted = (body: string) => body.replaceAll("{{host}}", `http://${req.headers.host}`);
    if (p === "/help_center/help_centers") return json(res, 200, { type: "list", data: data.helpCenters.map((h) => ({ type: "help_center", ...h, website_turned_on: true })) });
    if (p === "/help_center/collections")
      return json(
        res,
        200,
        numbered(
          data.collections.map((c) => ({
            type: "collection",
            id: c.id,
            name: c.name,
            description: c.description,
            order: c.order,
            parent_id: c.parent_id,
            help_center_id: c.help_center_id,
            url: c.url,
            default_locale: "en",
            translated_content: { type: "group_translated_content", ...Object.fromEntries(Object.entries(c.translated ?? {}).map(([l, t]) => [l, { type: "group_content", ...t }])) },
          })),
        ),
      );
    if (p === "/articles")
      return json(
        res,
        200,
        numbered(
          data.articles.map((a) => ({
            type: "article",
            id: a.id,
            title: a.title,
            body: hosted(a.body),
            state: a.state,
            parent_ids: a.parent_ids,
            help_center_audience: a.audience,
            author_id: a.author_id,
            url: a.url,
            default_locale: "en",
            translated_content: { type: "article_translated_content", ...Object.fromEntries(Object.entries(a.translations ?? {}).map(([l, t]) => [l, { type: "article_content", ...t, body: hosted(t.body) }])) },
          })),
        ),
      );
    if (p === "/macros") {
      if (options.macrosForbidden) return json(res, 403, { type: "error.list", errors: [{ code: "api_plan_restricted" }] });
      const per = Math.min(150, Math.max(1, Number(url.searchParams.get("per_page") ?? 50)));
      const after = url.searchParams.get("starting_after");
      const start = after ? indexOf(data.macros, after) + 1 : 0;
      const page = data.macros.slice(start, start + per);
      return json(res, 200, { type: "list", data: page.map((m) => ({ type: "macro", ...m })), pages: { type: "pages", per_page: per, next: start + per < data.macros.length ? { starting_after: page.at(-1)!.id } : null } });
    }
    if (p === "/conversations/attributes")
      return json(res, 200, { type: "list", data: data.conversationAttributes.map((a, i) => ({ type: "conversation_attribute", id: String(i + 1), name: a.name, data_type: a.data_type, archived: false, options: (a.options ?? []).map((label) => ({ id: label, label, archived: false })) })) });
    const ticket = /^\/tickets\/([^/]+)$/.exec(p);
    if (ticket) {
      const t = data.tickets[indexOf(data.tickets, ticket[1])];
      if (!t) return json(res, 404, { type: "error.list", errors: [{ code: "not_found" }] });
      const out = ticketOut(t);
      out.ticket_parts.ticket_parts = out.ticket_parts.ticket_parts.map((x) => ({ ...x, attachments: absolute(req, x.attachments) }));
      return json(res, 200, out);
    }
    if (p === "/me") return json(res, 200, { type: "admin", ...data.me, app: { type: "app", ...data.app } });
    if (p === "/admins") return json(res, 200, { type: "admin.list", admins: data.admins.map((a) => ({ type: "admin", ...a })) });
    if (p === "/tags") return json(res, 200, { type: "list", data: data.tags.map((t) => ({ type: "tag", ...t })) });
    if (p === "/data_attributes") {
      const model = url.searchParams.get("model");
      const archived = url.searchParams.get("include_archived") === "true";
      return json(res, 200, {
        type: "list",
        data: data.attributes
          .filter((a) => a.model === model && (archived || !a.archived))
          .map((a) => ({ type: "data_attribute", model: a.model, name: a.name, full_name: a.custom ? "custom_attributes." + a.name : a.name, data_type: a.data_type, options: a.options ?? [], custom: a.custom, archived: !!a.archived })),
      });
    }
    if (p === "/contacts") {
      const per = Math.min(150, Math.max(1, Number(url.searchParams.get("per_page") ?? 10)));
      const after = url.searchParams.get("starting_after");
      const start = after ? indexOf(data.contacts, after) + 1 : 0;
      const page = data.contacts.slice(start, start + per);
      const more = start + per < data.contacts.length;
      return json(res, 200, {
        type: "list",
        data: page.map(contactOut),
        total_count: data.contacts.length,
        pages: { type: "pages", per_page: per, ...(more ? { next: { starting_after: page.at(-1)!.id } } : {}) },
      });
    }
    const contactSub = /^\/contacts\/([^/]+)\/(tags|companies)$/.exec(p);
    if (contactSub) {
      const c = data.contacts[indexOf(data.contacts, contactSub[1])];
      if (!c) return json(res, 404, { type: "error.list", errors: [{ code: "not_found" }] });
      if (contactSub[2] === "tags") return json(res, 200, { type: "list", data: (c.tags ?? []).map((t) => ({ type: "tag", ...tagOf(t) })) });
      return json(res, 200, { type: "list", data: (c.companies ?? []).map((id) => companyOut(data.companies.find((x) => x.id === id)!)), pages: { type: "pages" } });
    }
    if (p === "/conversations") {
      const per = Math.min(150, Math.max(1, Number(url.searchParams.get("per_page") ?? 20)));
      const after = url.searchParams.get("starting_after");
      const start = after ? indexOf(data.conversations, after) + 1 : 0;
      const page = data.conversations.slice(start, start + per);
      const more = start + per < data.conversations.length;
      return json(res, 200, {
        type: "conversation.list",
        conversations: page.map((c) => ({ type: "conversation", id: c.id, created_at: c.created_at, updated_at: c.updated_at, state: c.state })),
        total_count: data.conversations.length,
        pages: { type: "pages", per_page: per, ...(more ? { next: { starting_after: page.at(-1)!.id } } : {}) },
      });
    }
    const conversation = /^\/conversations\/([^/]+)$/.exec(p);
    if (conversation) {
      const c = data.conversations[indexOf(data.conversations, conversation[1])];
      if (!c) return json(res, 404, { type: "error.list", errors: [{ code: "not_found" }] });
      return json(res, 200, {
        type: "conversation",
        id: c.id,
        created_at: c.created_at,
        updated_at: c.updated_at,
        title: c.title,
        state: c.state,
        open: c.state !== "closed",
        snoozed_until: c.snoozed_until,
        admin_assignee_id: c.admin_assignee_id,
        priority: c.priority,
        source: { type: c.source.type, subject: c.source.subject, body: c.source.body, author: c.source.author, attachments: [], delivered_as: "customer_initiated" },
        custom_attributes: c.custom_attributes ?? {},
        ticket: c.ticket ? { type: "ticket", id: c.ticket.id } : null,
        contacts: { type: "contact.list", contacts: [{ type: "contact", id: c.contact }] },
        tags: { type: "tag.list", tags: c.tags.map((t) => ({ type: "tag", ...tagOf(t) })) },
        conversation_rating: c.rating,
        conversation_parts: { type: "conversation_part.list", conversation_parts: c.parts.map((x) => ({ type: "conversation_part", ...x, attachments: absolute(req, x.attachments) })), total_count: c.total ?? c.parts.length },
      });
    }
    if (p === "/companies/scroll") {
      const param = url.searchParams.get("scroll_param");
      let at = 0;
      if (param) {
        if (!scrolls.has(param)) return json(res, 404, { type: "error.list", errors: [{ code: "not_found", message: "scroll expired" }] });
        at = scrolls.get(param)!;
      }
      const page = data.companies.slice(at, at + scrollPage);
      const next = crypto.randomUUID();
      scrolls.set(next, at + page.length);
      return json(res, 200, { type: "list", data: page.map(companyOut), pages: null, total_count: null, scroll_param: next });
    }
    return json(res, 404, { type: "error.list", errors: [{ code: "not_found" }] });
  };
  const server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    host: `127.0.0.1:${port}`,
    requests: () => requests,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

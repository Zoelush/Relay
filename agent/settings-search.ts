/**
 * Searching Settings' pages from the menu's search field. Every word typed must start a word in
 * the page's name, its other words (`KEYWORDS`), its group or its description; the page's name
 * counts most, so "sign" puts "Your sign-in" above pages that only mention signing in. Ties keep
 * the menu's own order. Nothing here reads the DOM or storage, so it is tested on its own.
 */
export type Searchable = { id: string; label: string; description: string; group: string };

/** Words people search for that a page's name and description don't use. */
export const KEYWORDS: Record<string, string[]> = {
  profile: ["name", "avatar", "photo", "signature", "timezone", "me", "account"],
  notifications: ["alerts", "sound", "chime", "mentions", "desktop", "email alerts"],
  appearance: ["dark mode", "light mode", "theme", "colours", "colors"],
  general: ["workspace name", "language", "timezone", "company"],
  teammates: ["invite", "users", "members", "agents", "people", "staff"],
  roles: ["permissions", "admin", "owner", "access rights"],
  import: ["intercom", "migrate", "migration", "move"],
  teams: ["assignment", "round robin", "routing", "workload", "balanced"],
  "office-hours": ["business hours", "working hours", "schedule", "holidays", "opening hours"],
  slas: ["targets", "response time", "first response", "resolution time", "deadline"],
  tags: ["labels"],
  attributes: ["fields", "custom fields", "conversation data"],
  "custom-objects": ["records", "orders", "data model"],
  "ticket-types": ["tickets", "states", "statuses"],
  messenger: ["chat", "widget", "launcher", "icon", "logo", "live chat", "install", "snippet"],
  portal: ["self-service", "requests", "custom domain"],
  email: ["mail", "forwarding", "inbox address", "domain", "dkim"],
  sms: ["text messages", "texts", "twilio", "phone"],
  whatsapp: ["templates", "phone"],
  meta: ["instagram", "facebook", "messenger"],
  community: ["slack", "discord"],
  voice: ["phone", "calls", "calling", "telephony", "voicemail", "twilio"],
  developers: ["api", "api keys", "keys", "tokens"],
  traces: ["debug", "reference", "delivery"],
  webhooks: ["events", "integrations", "callbacks"],
  apps: ["oauth", "integrations"],
  "app-directory": ["integrations", "marketplace", "install apps"],
  "sign-in": ["password", "change password", "devices", "log in", "login"],
  sessions: ["timeout", "log out", "logout", "signed in"],
  access: ["two-factor", "2fa", "mfa", "authenticator", "ip allowlist", "network", "security"],
  sso: ["saml", "oidc", "okta", "azure", "google workspace", "identity provider"],
  "data-requests": ["gdpr", "export customer", "delete customer", "erasure", "privacy"],
  retention: ["delete", "keep", "data retention", "purge"],
  "data-protection": ["redaction", "redact", "pii", "credit cards", "privacy"],
  links: ["urls", "domains", "safe links", "phishing"],
  "support-access": ["relay support", "help from relay"],
  "health-check": ["security score", "security review"],
  trust: ["subprocessors", "encryption", "gdpr", "security"],
  plan: ["billing", "subscription", "upgrade", "downgrade", "pricing", "trial"],
  seats: ["billing", "licenses", "licences"],
  usage: ["billing", "spend", "limits", "spend cap", "resolutions"],
  invoices: ["billing", "payment", "card", "receipts", "pay"],
  audit: ["logs", "history", "activity", "who changed"],
  reporting: ["reports", "metrics", "analytics"],
  outbound: ["quiet hours", "frequency", "message limits", "caps"],
  subscriptions: ["unsubscribe", "opt-out", "opt-in", "consent"],
  events: ["tracking", "product events"],
  suppressions: ["bounces", "unsubscribe", "blocked addresses"],
  macros: ["canned responses", "saved replies", "snippets", "templates"],
  views: ["team inboxes", "filters", "inbox views"],
  workflows: ["automation", "rules", "bots", "triggers"],
  "help-centers": ["articles", "knowledge base", "docs", "faq"],
  websites: ["sync", "crawl", "knowledge"],
  "ai-index": ["embeddings", "search", "knowledge"],
  "ai-providers": ["claude", "openai", "gemini", "deepseek", "own key", "model"],
  copilot: ["assist", "suggest", "suggested reply", "ai help", "budget", "tokens"],
  "ai-agent": ["zoe", "bot", "chatbot", "ai", "automation"],
  "content-health": ["stale", "duplicates", "review content"],
};

const words = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** The pages that match `query`, best first; every page when the query has no words. */
export function searchPages<P extends Searchable>(pages: P[], query: string): P[] {
  const terms = words(query);
  if (!terms.length) return pages;
  const scored: { page: P; score: number; order: number }[] = [];
  pages.forEach((page, order) => {
    const fields: [string[], number][] = [
      [words(page.label), 4],
      [words((KEYWORDS[page.id] ?? []).join(" ")), 3],
      [words(page.group), 2],
      [words(page.description), 1],
    ];
    let score = 0;
    for (const term of terms) {
      let best = 0;
      for (const [list, weight] of fields)
        for (const word of list)
          if (word.startsWith(term)) best = Math.max(best, word === term ? weight + 0.5 : weight);
      if (!best) return; // Every word must match somewhere.
      score += best;
    }
    if (page.label.toLowerCase().startsWith(query.trim().toLowerCase())) score += 2;
    scored.push({ page, score, order });
  });
  return scored.sort((a, b) => b.score - a.score || a.order - b.order).map((s) => s.page);
}

/**
 * Phase 17 L1a and L1b (docs/LAUNCH_STEP1.md, docs/LAUNCH_STEP2.md): what a workspace's address may
 * be. One definition, used by the server (making a workspace, sign-up) and the sign-up form as the
 * customer types. The database checks the same pattern.
 */
/** Names Relay keeps for itself (its own hosts, and words that would mislead a customer). */
export const RESERVED_ADDRESSES = new Set([
  "www", "app", "api", "admin", "status", "ops", "help", "docs", "support", "mail", "email", "smtp",
  "relay", "auth", "login", "signin", "signup", "account", "accounts", "billing", "static", "assets",
  "cdn", "files", "uploads", "messenger", "portal", "dev", "test", "staging", "demo-relay", "security",
  "abuse", "postmaster", "root", "system", "internal", "oauth", "webhooks", "developers",
]);

/** Why an address can't be used, in words for whoever chose it; null when it can. */
export function addressProblem(value: unknown): string | null {
  const a = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!/^[a-z][a-z0-9-]{1,38}[a-z0-9]$/.test(a) || a.includes("--"))
    return "Use 3 to 40 lowercase letters, numbers and single hyphens, starting with a letter and not ending with a hyphen.";
  // (Punycode, "xn--…", is refused above with every double hyphen.)
  if (RESERVED_ADDRESSES.has(a)) return "That address is kept by Relay. Choose another.";
  return null;
}

/**
 * An address made from a company's name, for the sign-up form to suggest: lowercase letters and
 * numbers, words joined by single hyphens, starting with a letter and at most 40 characters. It may
 * still be taken or kept by Relay; the form asks the server.
 */
export function suggestAddress(name: string): string {
  const words = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  let a = words.join("-").replace(/^[^a-z]+/, "");
  if (a.length > 40) a = a.slice(0, 40).replace(/-[^-]*$/, "") || a.slice(0, 40);
  a = a.replace(/-+$/, "");
  return a.length >= 3 ? a : "";
}

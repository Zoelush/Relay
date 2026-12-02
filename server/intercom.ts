import { FetchRefused, safeRequest, type FetchPolicy } from "./safe-fetch";

/**
 * Intercom's REST API, read by the importer (docs/IMPORT_STEP1.md, phase 17 I1; decision 2). The
 * only code that calls Intercom.
 *
 * - Every request goes through `safeRequest` (address checks, no redirects, a time limit and a size
 *   cap), with the workspace's token and a pinned `Intercom-Version`.
 * - Reads only: GET, except the listings Intercom serves by POST (I2b: the ticket search).
 * - A refusal for too many requests (429) waits as Intercom says (`Retry-After` or
 *   `X-RateLimit-Reset`), up to `maxWaitMs`, then tries once more; past that it's `RateLimited`, and
 *   the run picks up from its checkpoint later.
 * - Failures are told by their status, never Intercom's text (which can echo data back).
 *
 * Tests and the local relay point `baseUrl` at the stand-in (`scripts/local-intercom.ts`) and allow
 * its loopback host. Neither is ever set when deployed.
 */
export const INTERCOM_VERSION = "2.11";
export type Region = "us" | "eu" | "au";
const HOSTS: Record<Region, string> = { us: "https://api.intercom.io", eu: "https://api.eu.intercom.io", au: "https://api.au.intercom.io" };
export type IntercomPolicy = { policy?: FetchPolicy; baseUrl?: string; maxWaitMs?: number };

export class IntercomError extends Error {
  constructor(
    public code: "UNAUTHORIZED" | "FORBIDDEN" | "NOT_FOUND" | "RATE_LIMITED" | "UNAVAILABLE" | "UNEXPECTED",
    public status: number,
    public retryAt?: number,
  ) {
    super(code);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** When Intercom says to try again, as epoch milliseconds. */
function retryAt(headers: Headers, now = Date.now()) {
  const after = Number(headers.get("retry-after"));
  if (Number.isFinite(after) && after > 0) return now + after * 1000;
  const reset = Number(headers.get("x-ratelimit-reset"));
  if (Number.isFinite(reset) && reset > 0) return reset * 1000;
  return now + 10_000;
}

export type IntercomClient = {
  get: <T>(path: string, query?: Record<string, string | number | undefined>) => Promise<T>;
  /** A listing Intercom serves by POST (a search); it reads, never writes. */
  search: <T>(path: string, body: unknown) => Promise<T>;
};

export function intercomClient(token: string, region: Region, env: IntercomPolicy = {}): IntercomClient {
  const base = env.baseUrl ?? HOSTS[region];
  const maxWait = env.maxWaitMs ?? 15_000;
  const once = async (url: string, body?: string) => {
    try {
      return await safeRequest(
        url,
        env.policy ?? {},
        {
          method: body === undefined ? "GET" : "POST",
          headers: { authorization: "Bearer " + token, accept: "application/json", "intercom-version": INTERCOM_VERSION, ...(body === undefined ? {} : { "content-type": "application/json" }) },
          ...(body === undefined ? {} : { body }),
        },
        { maxBytes: 20 * 1024 * 1024, timeoutMs: 30_000 },
      );
    } catch (e) {
      if (e instanceof FetchRefused) throw new IntercomError("UNAVAILABLE", 0);
      throw e;
    }
  };
  const call = async <T>(url: string, body?: string): Promise<T> => {
      let r = await once(url, body);
      if (r.status === 429) {
        const at = retryAt(r.headers);
        if (at - Date.now() > maxWait) throw new IntercomError("RATE_LIMITED", 429, at);
        await sleep(Math.max(0, at - Date.now()));
        r = await once(url, body);
        if (r.status === 429) throw new IntercomError("RATE_LIMITED", 429, retryAt(r.headers));
      }
      if (r.status === 401) throw new IntercomError("UNAUTHORIZED", 401);
      if (r.status === 403) throw new IntercomError("FORBIDDEN", 403);
      if (r.status === 404) throw new IntercomError("NOT_FOUND", 404);
      if (r.status >= 500) throw new IntercomError("UNAVAILABLE", r.status);
      if (r.status !== 200) throw new IntercomError("UNEXPECTED", r.status);
      try {
        return JSON.parse(r.body) as T;
      } catch {
        throw new IntercomError("UNEXPECTED", r.status);
      }
  };
  return {
    get<T>(path: string, query: Record<string, string | number | undefined> = {}) {
      const url = new URL(base + path);
      for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
      return call<T>(url.toString());
    },
    search<T>(path: string, body: unknown) {
      return call<T>(new URL(base + path).toString(), JSON.stringify(body));
    },
  };
}

/* ---- What the importer reads (the fields it uses; Intercom sends more) ------------------------ */
export type IcList<T> = { type: string; data: T[] };
export type IcPaged<T> = IcList<T> & { pages?: { next?: { starting_after?: string } | null } | null };
export type IcScroll<T> = IcList<T> & { scroll_param?: string | null };
export type IcMe = { id: string; email: string; name: string; app: { id_code: string; name: string } };
export type IcAdmin = { id: string; type: string; name: string; email: string | null };
export type IcTag = { id: string; name: string };
export type IcDataAttribute = { name: string; full_name: string; data_type: string; options?: string[] | null; custom: boolean; archived?: boolean; model: string };
export type IcRefList<T> = { data?: T[]; url?: string; has_more?: boolean; total_count?: number };
export type IcContact = {
  id: string;
  role: string;
  external_id: string | null;
  email: string | null;
  phone: string | null;
  name: string | null;
  created_at: number | null;
  signed_up_at: number | null;
  last_seen_at: number | null;
  custom_attributes: Record<string, unknown> | null;
  tags?: IcRefList<{ id: string }>;
  companies?: IcRefList<{ id: string }>;
};
export type IcCompany = {
  id: string;
  company_id: string | null;
  name: string | null;
  plan?: { name?: string | null } | null;
  monthly_spend?: number | null;
  user_count?: number | null;
  website?: string | null;
  custom_attributes?: Record<string, unknown> | null;
  tags?: { tags?: { id: string; name: string }[] } | null;
};
/** Phase 17 I2a: a conversation, retrieved with `display_as=plaintext`. */
export type IcAuthor = { type: string; id: string | number | null; name?: string | null; email?: string | null };
export type IcAttachment = { name?: string | null; url?: string | null; content_type?: string | null; filesize?: number | null };
export type IcPart = {
  id: string;
  part_type: string;
  body: string | null;
  created_at: number;
  author: IcAuthor | null;
  assigned_to?: { type: string; id: string | number | null } | null;
  attachments?: IcAttachment[] | null;
};
export type IcConversation = {
  id: string;
  created_at: number;
  updated_at: number;
  title?: string | null;
  state: string;
  snoozed_until?: number | null;
  admin_assignee_id?: string | number | null;
  priority?: string | null;
  source: { type: string; subject?: string | null; body?: string | null; author: IcAuthor | null; attachments?: IcAttachment[] | null; delivered_as?: string | null };
  contacts?: { contacts?: { id: string }[] } | null;
  tags?: { tags?: { id: string }[] } | null;
  conversation_rating?: { rating?: number | null; remark?: string | null; created_at?: number | null } | null;
  conversation_parts?: { conversation_parts?: IcPart[]; total_count?: number } | null;
  /** I2b: its own attributes, and the ticket it became (its id is the conversation's). */
  custom_attributes?: Record<string, unknown> | null;
  ticket?: { id?: string | number | null } | null;
};
/** Phase 17 I2b: a conversation attribute's definition (`/conversations/attributes`). */
export type IcConversationAttribute = { id: string; name: string; data_type: string; archived?: boolean; options?: { label: string; archived?: boolean }[] | null };
export type IcTicketState = { id: string; category: string; internal_label?: string | null; external_label?: string | null };
export type IcTicketType = {
  id: string;
  name: string;
  description?: string | null;
  category: string;
  archived?: boolean;
  ticket_type_attributes?: { data?: { name: string; data_type: string; input_options?: { list_options?: { label: string }[] } | null; archived?: boolean }[] } | null;
  ticket_states?: { data?: IcTicketState[] } | null;
};
export type IcTicket = {
  id: string;
  category: string;
  ticket_attributes?: Record<string, unknown> | null;
  ticket_state?: IcTicketState | null;
  ticket_type?: IcTicketType | null;
  contacts?: { contacts?: { id: string }[] } | null;
  admin_assignee_id?: string | number | null;
  created_at: number;
  updated_at: number;
  open?: boolean | null;
  snoozed_until?: number | null;
  linked_objects?: { data?: { type: string; id: string | number; category?: string | null }[] } | null;
  ticket_parts?: { ticket_parts?: IcPart[]; total_count?: number } | null;
};

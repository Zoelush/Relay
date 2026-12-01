/**
 * Relay's public REST API, as an OpenAPI 3.1 document (phase 15; docs/DEVELOPER_PLATFORM_PLAN.md).
 * This is the source: each operation is written here before it's built. Request validation
 * (`lib/api-validate.ts`), the router (`server/rest.ts`), the reference (`docs/API.md` and
 * `/developers`, from `lib/api-reference.ts`) and the SDKs are derived from it; never the other way.
 *
 * Each operation carries `x-relay-scope`: the capability (`server/policy.ts`) a token needs for it,
 * checked against the token's scopes and its teammate's role. Operations a token can call without
 * a scope (who am I) have none.
 */
import { TOPIC_IDS } from "./webhook-topics";

export type Schema = {
  type?: string | string[];
  description?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  items?: Schema;
  enum?: readonly (string | number)[];
  format?: "date-time" | "email";
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  maxItems?: number;
  maxProperties?: number;
  default?: unknown;
  $ref?: string;
  example?: unknown;
};
export type Parameter = { name: string; in: "path" | "query" | "header"; required?: boolean; description: string; schema: Schema };
export type Operation = {
  operationId: string;
  summary: string;
  description: string;
  tags: string[];
  "x-relay-scope": string | null;
  parameters?: Parameter[];
  requestBody?: { required: boolean; content: { "application/json": { schema: Schema } } };
  responses: Record<string, { description: string; content?: { "application/json": { schema: Schema } } }>;
};
export type Spec = {
  openapi: "3.1.0";
  info: { title: string; version: string; description: string };
  servers: { url: string; description: string }[];
  security: { bearer: [] }[];
  paths: Record<string, Partial<Record<"get" | "post" | "patch" | "delete", Operation>>>;
  components: { schemas: Record<string, Schema>; securitySchemes: Record<string, unknown> };
};

/**
 * The versions, newest first. A version is a date; a request names one in `Relay-Version`, or gets
 * the token's own (fixed when it was made). The newest is what's built; each older one is a
 * transform onto it (`server/rest.ts`, `VERSION_CHANGES`). A version is supported for at least 12
 * months after its successor ships, so two are supported at any time once there are two.
 */
export const API_VERSIONS = ["2026-10-20"] as const;
export const LATEST_VERSION = API_VERSIONS[0];

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const id = (what: string): Schema => ({ type: "string", minLength: 1, maxLength: 100, description: `The ${what}'s id.` });
const time: Schema = { type: "string", format: "date-time" };
const maybe = (s: Schema): Schema => ({ ...s, type: [s.type as string, "null"] });
const text = (max: number, description: string): Schema => ({ type: "string", minLength: 1, maxLength: max, description });
const list = (item: string): Schema => ({
  type: "object",
  required: ["type", "data", "pages"],
  properties: { type: { type: "string", enum: ["list"] }, data: { type: "array", items: ref(item) }, pages: ref("Pages") },
});
const ok = (schema: Schema, description = "OK") => ({ description, content: { "application/json": { schema } } });
const errors = {
  "400": ok(ref("Error"), "The request isn't valid: the error names the field."),
  "401": ok(ref("Error"), "No token, or one that's been revoked."),
  "403": ok(ref("Error"), "The token's scopes, or its teammate's role, don't allow it."),
  "429": ok(ref("Error"), "Too many requests: wait `Retry-After` seconds."),
};
const notFound = { "404": ok(ref("Error"), "Not found in this workspace.") };
const body = (schema: Schema) => ({ required: true, content: { "application/json": { schema } } });
const pathId = (name: string, what: string): Parameter => ({ name, in: "path", required: true, description: `The ${what}'s id.`, schema: id(what) });
const page: Parameter[] = [
  { name: "per_page", in: "query", description: "How many to return, 1 to 100.", schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } },
  { name: "starting_after", in: "query", description: "The cursor from the previous page's `pages.next`.", schema: { type: "string", maxLength: 400 } },
];
const op = (o: Omit<Operation, "responses"> & { ok: ReturnType<typeof ok>; status?: string; missing?: boolean }): Operation => {
  const { ok: success, status = "200", missing = true, ...rest } = o;
  return { ...rest, responses: { [status]: success, ...errors, ...(missing ? notFound : {}) } };
};
const action = (operationId: string, summary: string, description: string, scope: string, schema?: Schema): Operation =>
  op({
    operationId,
    summary,
    description,
    tags: ["Conversations"],
    "x-relay-scope": scope,
    parameters: [pathId("id", "conversation")],
    ...(schema ? { requestBody: body(schema) } : {}),
    ok: ok(ref("Conversation")),
  });

export const SPEC: Spec = {
  openapi: "3.1.0",
  info: {
    title: "Relay API",
    version: LATEST_VERSION,
    description:
      "Relay's REST API: conversations, contacts, tickets, articles and knowledge, macros, workflows, outbound, events, attributes, segments, search, export and webhooks. Authenticate with a personal access token (Settings › Developers) as `Authorization: Bearer <token>`. Name a version with `Relay-Version`; without one, the token's own version is used.",
  },
  servers: [{ url: "/rest", description: "This Relay (deployed: https://api.<your domain>)." }],
  security: [{ bearer: [] }],
  paths: {
    "/me": {
      get: op({
        operationId: "getMe",
        summary: "Who the token is",
        description: "The workspace, the teammate the token acts as, its scopes and its version.",
        tags: ["Tokens"],
        "x-relay-scope": null,
        ok: ok(ref("Me")),
        missing: false,
      }),
    },
    "/conversations": {
      get: op({
        operationId: "listConversations",
        summary: "List conversations",
        description: "Customer-facing conversations, most recently updated first.",
        tags: ["Conversations"],
        "x-relay-scope": "conversations.read",
        parameters: [
          { name: "status", in: "query", description: "Only conversations in this state.", schema: { type: "string", enum: ["open", "snoozed", "closed"] } },
          { name: "assignee_id", in: "query", description: "Only those assigned to this teammate (`none` for unassigned).", schema: { type: "string", maxLength: 100 } },
          { name: "team_id", in: "query", description: "Only those with this team.", schema: { type: "string", maxLength: 100 } },
          ...page,
        ],
        ok: ok(list("Conversation")),
        missing: false,
      }),
      post: op({
        operationId: "createConversation",
        summary: "Start a conversation for a contact",
        description: "A new conversation, started by the contact with their message (as if they'd written in). Send `Idempotency-Key` to make retries safe.",
        tags: ["Conversations"],
        "x-relay-scope": "conversations.reply",
        requestBody: body({
          type: "object",
          additionalProperties: false,
          required: ["contact_id", "body"],
          properties: { contact_id: id("contact"), body: text(10_000, "The contact's first message, as plain text.") },
        }),
        ok: ok(ref("Conversation"), "Created."),
        status: "201",
      }),
    },
    "/conversations/{id}": {
      get: op({
        operationId: "getConversation",
        summary: "Retrieve a conversation",
        description: "One conversation. Its messages and notes are its parts.",
        tags: ["Conversations"],
        "x-relay-scope": "conversations.read",
        parameters: [pathId("id", "conversation")],
        ok: ok(ref("Conversation")),
      }),
    },
    "/conversations/{id}/parts": {
      get: op({
        operationId: "listConversationParts",
        summary: "List a conversation's parts",
        description: "Its messages, replies, notes and events, oldest first. Internal notes are marked `internal`; they're never shown to the customer.",
        tags: ["Conversations"],
        "x-relay-scope": "conversations.read",
        parameters: [pathId("id", "conversation"), ...page],
        ok: ok(list("Part")),
      }),
    },
    "/conversations/{id}/reply": {
      post: action("replyToConversation", "Reply", "A reply to the customer, as the token's teammate. Send `Idempotency-Key` to make retries safe.", "conversations.reply", {
        type: "object",
        additionalProperties: false,
        required: ["body"],
        properties: { body: text(10_000, "The reply, as plain text.") },
      }),
    },
    "/conversations/{id}/notes": {
      post: action("addConversationNote", "Add an internal note", "A note only teammates see.", "conversations.note", {
        type: "object",
        additionalProperties: false,
        required: ["body"],
        properties: { body: text(10_000, "The note, as plain text.") },
      }),
    },
    "/conversations/{id}/assign": {
      post: action("assignConversation", "Assign", "Assign to a teammate and/or a team; `null` clears either.", "conversations.assign", {
        type: "object",
        additionalProperties: false,
        properties: { assignee_id: maybe(id("teammate")), team_id: maybe(id("team")) },
      }),
    },
    "/conversations/{id}/snooze": {
      post: action("snoozeConversation", "Snooze", "Snooze until a time (with its offset).", "conversations.manage", {
        type: "object",
        additionalProperties: false,
        required: ["until"],
        properties: { until: { ...time, description: "When it wakes, with an offset (2026-10-21T09:00:00+01:00)." } },
      }),
    },
    "/conversations/{id}/close": { post: action("closeConversation", "Close", "Close the conversation.", "conversations.manage") },
    "/conversations/{id}/open": { post: action("openConversation", "Reopen", "Reopen a closed or snoozed conversation.", "conversations.manage") },
    "/conversations/{id}/tags": {
      post: action("tagConversation", "Tag", "Add a tag to the conversation.", "conversations.manage", {
        type: "object",
        additionalProperties: false,
        required: ["tag_id"],
        properties: { tag_id: id("tag") },
      }),
    },
    "/conversations/{id}/tags/{tag_id}": {
      delete: op({
        operationId: "untagConversation",
        summary: "Remove a tag",
        description: "Remove a tag from the conversation.",
        tags: ["Conversations"],
        "x-relay-scope": "conversations.manage",
        parameters: [pathId("id", "conversation"), pathId("tag_id", "tag")],
        ok: ok(ref("Conversation")),
      }),
    },
    "/contacts": {
      get: op({
        operationId: "listContacts",
        summary: "List contacts",
        description: "Contacts (not merged away), by id.",
        tags: ["Contacts"],
        "x-relay-scope": "contacts.personal_data",
        parameters: [
          { name: "email", in: "query", description: "Only the contact with this email.", schema: { type: "string", format: "email", maxLength: 320 } },
          { name: "external_id", in: "query", description: "Only the contact with your id for them.", schema: { type: "string", maxLength: 200 } },
          ...page,
        ],
        ok: ok(list("Contact")),
        missing: false,
      }),
      post: op({
        operationId: "createContact",
        summary: "Create a contact",
        description:
          "A user (with your `external_id` for them) or a lead (with an email). Creating one that exists (the same `external_id`) returns it, so retries are safe.",
        tags: ["Contacts"],
        "x-relay-scope": "contacts.personal_data",
        requestBody: body({
          type: "object",
          additionalProperties: false,
          properties: {
            external_id: { type: "string", minLength: 1, maxLength: 200, description: "Your id for them: makes them a user." },
            email: { type: "string", format: "email", maxLength: 320 },
            name: { type: "string", maxLength: 200 },
            custom_attributes: ref("CustomAttributes"),
          },
        }),
        ok: ok(ref("Contact"), "Created (or found)."),
        status: "201",
        missing: false,
      }),
    },
    "/contacts/{id}": {
      get: op({
        operationId: "getContact",
        summary: "Retrieve a contact",
        description: "One contact. A merged contact's id leads to the contact it joined.",
        tags: ["Contacts"],
        "x-relay-scope": "contacts.personal_data",
        parameters: [pathId("id", "contact")],
        ok: ok(ref("Contact")),
      }),
      patch: op({
        operationId: "updateContact",
        summary: "Update a contact",
        description: "Change the name, or set custom attributes (`null` removes one). Others are left as they are.",
        tags: ["Contacts"],
        "x-relay-scope": "contacts.personal_data",
        parameters: [pathId("id", "contact")],
        requestBody: body({
          type: "object",
          additionalProperties: false,
          properties: { name: { type: "string", maxLength: 200 }, custom_attributes: ref("CustomAttributes") },
        }),
        ok: ok(ref("Contact")),
      }),
    },
    "/tags": {
      get: op({ operationId: "listTags", summary: "List tags", description: "The workspace's tags (archived ones are left out).", tags: ["Tags"], "x-relay-scope": "conversations.read", ok: ok(list("Tag")), missing: false }),
      post: op({
        operationId: "createTag",
        summary: "Create a tag",
        description: "A new tag. A name that's taken returns the existing tag.",
        tags: ["Tags"],
        "x-relay-scope": "workspace.manage",
        requestBody: body({ type: "object", additionalProperties: false, required: ["name"], properties: { name: text(60, "The tag's name.") } }),
        ok: ok(ref("Tag"), "Created (or found)."),
        status: "201",
        missing: false,
      }),
    },
    "/teammates": {
      get: op({ operationId: "listTeammates", summary: "List teammates", description: "Everyone in the workspace.", tags: ["Teammates and teams"], "x-relay-scope": "conversations.read", ok: ok(list("Teammate")), missing: false }),
    },
    "/teammates/{id}": {
      get: op({
        operationId: "getTeammate",
        summary: "Retrieve a teammate",
        description: "One teammate.",
        tags: ["Teammates and teams"],
        "x-relay-scope": "conversations.read",
        parameters: [pathId("id", "teammate")],
        ok: ok(ref("Teammate")),
      }),
    },
    "/teams": {
      get: op({ operationId: "listTeams", summary: "List teams", description: "The workspace's teams and their members.", tags: ["Teammates and teams"], "x-relay-scope": "conversations.read", ok: ok(list("Team")), missing: false }),
    },
    "/teams/{id}": {
      get: op({
        operationId: "getTeam",
        summary: "Retrieve a team",
        description: "One team and its members.",
        tags: ["Teammates and teams"],
        "x-relay-scope": "conversations.read",
        parameters: [pathId("id", "team")],
        ok: ok(ref("Team")),
      }),
    },
  },
  components: {
    securitySchemes: { bearer: { type: "http", scheme: "bearer", description: "A personal access token from Settings › Developers." } },
    schemas: {
      Pages: { type: "object", required: ["next"], properties: { next: { type: ["string", "null"], description: "Pass as `starting_after` for the next page; null on the last." } } },
      Error: {
        type: "object",
        required: ["type", "request_id", "errors"],
        properties: {
          type: { type: "string", enum: ["error"] },
          request_id: { type: "string", description: "Quote it if you contact us." },
          errors: {
            type: "array",
            items: {
              type: "object",
              required: ["code", "message"],
              properties: {
                code: { type: "string", description: "Stable and machine-readable (`invalid_field`, `not_found`, `rate_limited`…)." },
                message: { type: "string", description: "For a person." },
                field: { type: "string", description: "The field at fault, when there is one (`body`, `contact_id`…)." },
              },
            },
          },
        },
      },
      CustomAttributes: {
        type: "object",
        maxProperties: 50,
        description: "Your own facts about them: up to 50, each a string (up to 255), a number, a boolean or null. A teammate attribute's value is a current teammate's id (phase 01 P4b2).",
        additionalProperties: { type: ["string", "number", "boolean", "null"], maxLength: 255 },
      },
      Me: {
        type: "object",
        required: ["type", "workspace_id", "teammate", "scopes", "version"],
        properties: {
          type: { type: "string", enum: ["token"] },
          workspace_id: { type: "string" },
          teammate: ref("Teammate"),
          scopes: { type: "array", items: { type: "string" } },
          version: { type: "string" },
        },
      },
      Conversation: {
        type: "object",
        required: ["type", "id", "status", "channel", "created_at", "updated_at"],
        properties: {
          type: { type: "string", enum: ["conversation"] },
          id: { type: "string" },
          title: { type: "string" },
          status: { type: "string", enum: ["open", "snoozed", "closed"] },
          channel: { type: "string", description: "messenger, email, whatsapp, sms, …" },
          brand_id: { type: ["string", "null"] },
          contact_id: { type: ["string", "null"] },
          assignee_id: { type: ["string", "null"] },
          team_id: { type: ["string", "null"] },
          priority: { type: "boolean" },
          tags: { type: "array", items: ref("Tag") },
          snoozed_until: { type: ["string", "null"], format: "date-time" },
          waiting_since: { type: ["string", "null"], format: "date-time", description: "When the customer's unanswered message came in; null when they aren't waiting." },
          created_at: time,
          updated_at: time,
        },
      },
      Part: {
        type: "object",
        required: ["type", "id", "seq", "kind", "audience", "created_at"],
        properties: {
          type: { type: "string", enum: ["conversation_part"] },
          id: { type: "string" },
          seq: { type: "integer" },
          kind: { type: "string", description: "customer_message, teammate_reply, internal_note, ai_reply, state_change, assignment_change, …" },
          audience: { type: "string", enum: ["public", "internal"] },
          author: { type: "object", properties: { type: { type: "string" }, id: { type: ["string", "null"] } } },
          body: { type: "string" },
          created_at: time,
        },
      },
      Contact: {
        type: "object",
        required: ["type", "id", "role"],
        properties: {
          type: { type: "string", enum: ["contact"] },
          id: { type: "string" },
          role: { type: "string", enum: ["visitor", "lead", "user"] },
          name: { type: "string" },
          email: { type: ["string", "null"] },
          external_id: { type: ["string", "null"] },
          custom_attributes: ref("CustomAttributes"),
          tags: { type: "array", items: ref("Tag"), description: "Their tags (phase 01 P1c)." },
          blocked: { type: "boolean", description: "Blocked by a teammate: they can't send through the messenger or the portal (phase 01 P4a)." },
          first_seen_at: time,
          last_seen_at: time,
          signed_up_at: { type: ["string", "null"], format: "date-time" },
        },
      },
      Tag: { type: "object", required: ["type", "id", "name"], properties: { type: { type: "string", enum: ["tag"] }, id: { type: "string" }, name: { type: "string" } } },
      Teammate: {
        type: "object",
        required: ["type", "id", "name"],
        properties: { type: { type: "string", enum: ["teammate"] }, id: { type: "string" }, name: { type: "string" }, presence: { type: "string", enum: ["active", "away", "away_reassigning"] } },
      },
      Team: {
        type: "object",
        required: ["type", "id", "name", "member_ids"],
        properties: { type: { type: "string", enum: ["team"] }, id: { type: "string" }, name: { type: "string" }, member_ids: { type: "array", items: { type: "string" } } },
      },
    },
  },
};


/* ------------------------------------------------------------------------------------------ */
/* Phase 15 D2: the rest of the coverage, search and export.                                    */
/* ------------------------------------------------------------------------------------------ */
const read = (operationId: string, summary: string, description: string, tag: string, scope: string, schema: string, params: Parameter[] = [], missing = true): Operation =>
  op({ operationId, summary, description, tags: [tag], "x-relay-scope": scope, parameters: params, ok: ok(ref(schema)), missing });
const listing = (operationId: string, summary: string, description: string, tag: string, scope: string, item: string, params: Parameter[] = [], paged = true): Operation =>
  op({ operationId, summary, description, tags: [tag], "x-relay-scope": scope, parameters: [...params, ...(paged ? page : [])], ok: ok(list(item)), missing: false });
const write = (operationId: string, summary: string, description: string, tag: string, scope: string, schema: string, request: Schema, params: Parameter[] = [], status = "200"): Operation =>
  op({ operationId, summary, description, tags: [tag], "x-relay-scope": scope, parameters: params, requestBody: body(request), ok: ok(ref(schema), status === "201" ? "Created." : "OK"), status, missing: params.length > 0 });
const object = (properties: Record<string, Schema>, required: string[] = []): Schema => ({ type: "object", additionalProperties: false, required, properties });
const typed = (name: string, properties: Record<string, Schema>, required: string[] = []): Schema => ({
  type: "object",
  required: ["type", "id", ...required],
  properties: { type: { type: "string", enum: [name] }, id: { type: "string" }, ...properties },
});
/** A search: a query (one condition, or AND/OR of up to 20, 3 deep), a sort, and a page. */
const search = (resource: string): Schema =>
  object(
    {
      query: { type: "object", description: `A condition \`{"field","operator","value"}\` or a group \`{"operator":"AND"|"OR","value":[…]}\`. See Search for the ${resource} fields and operators.` },
      sort: object({ field: { type: "string", maxLength: 60 }, order: { type: "string", enum: ["asc", "desc"] } }, ["field"]),
      per_page: { type: "integer", minimum: 1, maximum: 100, default: 20 },
      starting_after: { type: "string", maxLength: 400 },
    },
    ["query"],
  );

Object.assign(SPEC.paths, {
  "/conversations/search": {
    post: op({
      operationId: "searchConversations",
      summary: "Search conversations",
      description: "Conversations matching a query, sorted and cursor-paged. Fields: id, status, channel, brand_id, assignee_id, team_id, contact_id, tag_id, priority, created_at, updated_at, waiting_since.",
      tags: ["Search"],
      "x-relay-scope": "conversations.read",
      requestBody: body(search("conversation")),
      ok: ok(list("Conversation")),
      missing: false,
    }),
  },
  "/contacts/search": {
    post: op({
      operationId: "searchContacts",
      summary: "Search contacts",
      description: "Contacts matching a query, sorted and cursor-paged. Fields: id, role, name, email, external_id, first_seen_at, last_seen_at, signed_up_at, and custom_attributes.<name>.",
      tags: ["Search"],
      "x-relay-scope": "contacts.personal_data",
      requestBody: body(search("contact")),
      ok: ok(list("Contact")),
      missing: false,
    }),
  },
  "/contacts/{id}/events": {
    get: listing("listContactEvents", "List a contact's events", "What they did, newest first (from your server, or the messenger while they're signed in).", "Events", "contacts.personal_data", "Event", [pathId("id", "contact")]),
    post: write(
      "createContactEvent",
      "Record an event",
      "Something the contact did. `id` is yours: an event with an id that's been seen is ignored, so retries are safe.",
      "Events",
      "contacts.personal_data",
      "Event",
      object(
        {
          id: { type: "string", minLength: 1, maxLength: 200, description: "Your id for this event (dedupes)." },
          name: text(100, "What happened (`upgraded plan`)."),
          metadata: { type: "object", maxProperties: 10, additionalProperties: { type: ["string", "number", "boolean", "null"], maxLength: 255 }, description: "Up to 10 facts about it." },
          occurred_at: { ...time, description: "When it happened (now if left out)." },
        },
        ["id", "name"],
      ),
      [pathId("id", "contact")],
      "201",
    ),
  },
  "/tickets": {
    get: listing("listTickets", "List tickets", "Tickets, newest first, by type or state.", "Tickets", "conversations.read", "Ticket", [
      { name: "ticket_type_id", in: "query", description: "Only this type.", schema: { type: "string", maxLength: 100 } },
      { name: "state", in: "query", description: "Only tickets in a state of this kind.", schema: { type: "string", enum: ["submitted", "in_progress", "waiting_on_customer", "resolved"] } },
    ]),
    post: write(
      "createTicket",
      "Make a conversation a ticket",
      "Turn a conversation into a ticket of a type (in its first state, or the one given).",
      "Tickets",
      "conversations.manage",
      "Ticket",
      object({ conversation_id: id("conversation"), ticket_type_id: id("ticket type"), state_id: id("ticket state") }, ["conversation_id", "ticket_type_id"]),
      [],
      "201",
    ),
  },
  "/tickets/{id}": { get: read("getTicket", "Retrieve a ticket", "One ticket (its id is its conversation's).", "Tickets", "conversations.read", "Ticket", [pathId("id", "ticket")]) },
  "/tickets/{id}/state": {
    post: write("setTicketState", "Change a ticket's state", "Move a ticket to another of its type's states.", "Tickets", "conversations.manage", "Ticket", object({ state_id: id("ticket state") }, ["state_id"]), [pathId("id", "ticket")]),
  },
  "/ticket_types": { get: listing("listTicketTypes", "List ticket types", "The workspace's ticket types and their states (archived ones left out).", "Tickets", "conversations.read", "TicketType", [], false) },
  "/ticket_types/{id}": { get: read("getTicketType", "Retrieve a ticket type", "One ticket type and its states.", "Tickets", "conversations.read", "TicketType", [pathId("id", "ticket type")]) },
  "/help_centers": { get: listing("listHelpCenters", "List help centers", "Each brand's help center and its collections.", "Help centers and articles", "knowledge.manage", "HelpCenter", [], false) },
  "/help_centers/{id}": { get: read("getHelpCenter", "Retrieve a help center", "One help center and its collections.", "Help centers and articles", "knowledge.manage", "HelpCenter", [pathId("id", "help center")]) },
  "/articles": {
    get: listing("listArticles", "List articles", "Articles, most recently updated first.", "Help centers and articles", "conversations.read", "Article", [
      { name: "state", in: "query", description: "Only published ones, or drafts never published.", schema: { type: "string", enum: ["published", "draft"] } },
    ]),
    post: write(
      "createArticle",
      "Create an article",
      "A new article, as a draft. Paragraphs are separated by a blank line. Publish it to put it live.",
      "Help centers and articles",
      "knowledge.manage",
      "Article",
      object({ title: text(200, "Its title."), body: { type: "string", maxLength: 100_000, description: "Its text; a blank line starts a paragraph." }, locale: { type: "string", minLength: 2, maxLength: 35, default: "en" } }, ["title"]),
      [],
      "201",
    ),
  },
  "/articles/{id}": {
    get: read("getArticle", "Retrieve an article", "One article: its draft and, if published, what's live.", "Help centers and articles", "conversations.read", "Article", [pathId("id", "article")]),
    patch: write(
      "updateArticle",
      "Update an article's draft",
      "Change the draft's title or text. What's live doesn't change until it's published again.",
      "Help centers and articles",
      "knowledge.manage",
      "Article",
      object({ title: text(200, "Its title."), body: { type: "string", maxLength: 100_000 } }),
      [pathId("id", "article")],
    ),
  },
  "/articles/{id}/tags": {
    post: op({
      operationId: "tagArticle",
      summary: "Tag an article",
      description: "Add a tag to the article (phase 01 P4c). It applies at once: tags aren't drafted or published. An archived tag isn't added.",
      tags: ["Help centers and articles"],
      "x-relay-scope": "knowledge.manage",
      parameters: [pathId("id", "article")],
      requestBody: body({ type: "object", additionalProperties: false, required: ["tag_id"], properties: { tag_id: id("tag") } }),
      ok: ok(ref("Article")),
    }),
  },
  "/articles/{id}/tags/{tag_id}": {
    delete: op({
      operationId: "untagArticle",
      summary: "Remove a tag from an article",
      description: "Take a tag off the article (phase 01 P4c).",
      tags: ["Help centers and articles"],
      "x-relay-scope": "knowledge.manage",
      parameters: [pathId("id", "article"), pathId("tag_id", "tag")],
      ok: ok(ref("Article")),
    }),
  },
  "/articles/{id}/publish": {
    post: op({
      operationId: "publishArticle",
      summary: "Publish an article",
      description: "Put the draft live (wherever it's placed: help centers, Zoe, the inbox).",
      tags: ["Help centers and articles"],
      "x-relay-scope": "knowledge.manage",
      parameters: [pathId("id", "article")],
      ok: ok(ref("Article")),
    }),
  },
  "/knowledge_records": {
    get: listing("listKnowledgeRecords", "List knowledge", "Everything Zoe and the inbox may draw on: articles, internal articles, snippets, files and synced pages.", "Knowledge", "conversations.read", "KnowledgeRecord", [
      { name: "source", in: "query", description: "Only this kind.", schema: { type: "string", enum: ["article", "internal_article", "snippet", "file", "external_page"] } },
    ]),
  },
  "/knowledge_records/{id}": { get: read("getKnowledgeRecord", "Retrieve knowledge", "One knowledge record.", "Knowledge", "conversations.read", "KnowledgeRecord", [pathId("id", "knowledge record")]) },
  "/macros": { get: listing("listMacros", "List macros", "Shared macros, and the token's teammate's own.", "Macros", "macros.use", "Macro", [], false) },
  "/macros/{id}": { get: read("getMacro", "Retrieve a macro", "One macro: its text and its actions.", "Macros", "macros.use", "Macro", [pathId("id", "macro")]) },
  "/conversations/{id}/macros": {
    post: write("applyMacro", "Apply a macro", "Apply a macro to a conversation: its reply or note, and its actions. Send `Idempotency-Key` to make retries safe.", "Macros", "macros.use", "Conversation", object({ macro_id: id("macro") }, ["macro_id"]), [pathId("id", "conversation")]),
  },
  "/workflows": { get: listing("listWorkflows", "List workflows", "The workspace's workflows (archived ones left out).", "Workflows", "workspace.manage", "Workflow", [], false) },
  "/workflows/{id}": { get: read("getWorkflow", "Retrieve a workflow", "One workflow.", "Workflows", "workspace.manage", "Workflow", [pathId("id", "workflow")]) },
  "/workflows/{id}/runs": { get: listing("listWorkflowRuns", "List a workflow's runs", "Its runs, newest first.", "Workflows", "workspace.manage", "WorkflowRun", [pathId("id", "workflow")]) },
  "/workflows/{id}/trigger": {
    post: write("triggerWorkflow", "Run a workflow", "Run a live, manually triggered workflow on a conversation. It runs in the background.", "Workflows", "conversations.manage", "WorkflowRunQueued", object({ conversation_id: id("conversation") }, ["conversation_id"]), [pathId("id", "workflow")], "202"),
  },
  "/outbound_messages": { get: listing("listOutboundMessages", "List outbound messages", "Chats and banners, with what they reached.", "Outbound", "workspace.manage", "OutboundMessage", [], false) },
  "/outbound_messages/{id}": { get: read("getOutboundMessage", "Retrieve an outbound message", "One outbound message and its numbers.", "Outbound", "workspace.manage", "OutboundMessage", [pathId("id", "outbound message")]) },
  "/data_attributes": {
    get: listing("listDataAttributes", "List data attributes", "The workspace's attributes for conversations and contacts.", "Data attributes", "conversations.read", "DataAttribute", [
      { name: "model", in: "query", description: "Only conversation, contact or company attributes.", schema: { type: "string", enum: ["conversation", "contact", "company"] } },
    ], false),
    post: write(
      "createDataAttribute",
      "Create a conversation attribute",
      "A new attribute teammates fill in on conversations.",
      "Data attributes",
      "workspace.manage",
      "DataAttribute",
      object({ name: text(60, "Its name."), value_type: { type: "string", enum: ["string", "integer", "float", "boolean", "date", "options", "teammate"] }, options: { type: "array", maxItems: 100, items: { type: "string", minLength: 1, maxLength: 100 } } }, ["name", "value_type"]),
      [],
      "201",
    ),
  },
  "/segments": { get: listing("listSegments", "List segments", "Saved and built-in segments of contacts.", "Segments", "contacts.personal_data", "Segment", [], false) },
  "/segments/{id}/contacts": { get: listing("listSegmentContacts", "List a segment's contacts", "Who's in a segment of people now.", "Segments", "contacts.personal_data", "Contact", [pathId("id", "segment")]) },
  "/segments/{id}/companies": { get: listing("listSegmentCompanies", "List a segment's companies", "Which companies are in a segment of companies now (phase 01 P2a).", "Segments", "contacts.personal_data", "Company", [pathId("id", "segment")]) },
  "/exports": {
    post: write(
      "createExport",
      "Export data",
      "Start an export of conversations, contacts and/or tickets (as newline-delimited JSON). It runs in the background; fetch it to see when it's ready.",
      "Data export",
      "data.export",
      "Export",
      object(
        {
          resources: { type: "array", maxItems: 3, items: { type: "string", enum: ["conversations", "contacts", "tickets"] } },
          created_after: { ...time, description: "Only what was created at or after this." },
          created_before: { ...time, description: "Only what was created before this." },
        },
        ["resources"],
      ),
      [],
      "202",
    ),
  },
  "/exports/{id}": { get: read("getExport", "Retrieve an export", "Its progress, and when it's done, links to its files (each valid for an hour).", "Data export", "data.export", "Export", [pathId("id", "export")]) },
});

Object.assign(SPEC.components.schemas, {
  Event: typed("event", { contact_id: { type: "string" }, name: { type: "string" }, metadata: { type: "object" }, source: { type: "string", enum: ["api", "messenger"] }, occurred_at: time }, ["name", "occurred_at"]),
  Ticket: typed(
    "ticket",
    {
      number: { type: "integer", description: "Its number in this workspace (#123)." },
      title: { type: "string" },
      ticket_type_id: { type: "string" },
      state: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, kind: { type: "string" } } },
      conversation_id: { type: "string" },
      created_at: time,
      updated_at: time,
    },
    ["number", "ticket_type_id", "state"],
  ),
  TicketType: typed(
    "ticket_type",
    {
      name: { type: "string" },
      category: { type: "string", enum: ["customer", "back_office", "tracker"] },
      description: { type: "string" },
      states: { type: "array", items: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, customer_label: { type: "string" }, kind: { type: "string" } } } },
    },
    ["name", "category", "states"],
  ),
  HelpCenter: typed(
    "help_center",
    {
      name: { type: "string" },
      brand_id: { type: "string" },
      slug: { type: "string" },
      access: { type: "string", enum: ["public", "signed_in"] },
      default_locale: { type: "string" },
      locales: { type: "array", items: { type: "string" } },
      collections: { type: "array", items: { type: "object", properties: { id: { type: "string" }, name: { type: "string" }, description: { type: "string" } } } },
    },
    ["name", "collections"],
  ),
  Article: typed(
    "article",
    {
      title: { type: "string", description: "The draft's title." },
      body: { type: "string", description: "The draft's text." },
      state: { type: "string", enum: ["draft", "published"] },
      published_title: { type: ["string", "null"] },
      published_body: { type: ["string", "null"] },
      locale: { type: "string" },
      audience: { type: "string", enum: ["public", "signed_in", "internal"] },
      tags: { type: "array", items: ref("Tag"), description: "Its tags (phase 01 P4c): they organise it and apply at once, never drafted or published." },
      updated_at: time,
      published_at: { type: ["string", "null"], format: "date-time" },
    },
    ["title", "state"],
  ),
  KnowledgeRecord: typed(
    "knowledge_record",
    {
      source: { type: "string", enum: ["article", "internal_article", "snippet", "file", "external_page"] },
      title: { type: "string" },
      audience: { type: "string" },
      for_ai: { type: "boolean" },
      for_help_center: { type: "boolean" },
      for_inbox: { type: "boolean" },
      published: { type: "boolean" },
      updated_at: time,
    },
    ["source", "title"],
  ),
  Macro: typed(
    "macro",
    { name: { type: "string" }, mode: { type: "string", enum: ["reply", "note"] }, shared: { type: "boolean" }, body: { type: "string" }, actions: { type: "array", items: { type: "object" } } },
    ["name", "mode"],
  ),
  Workflow: typed("workflow", { name: { type: "string" }, trigger: { type: "string" }, state: { type: "string", enum: ["draft", "live", "paused"] }, updated_at: time }, ["name", "trigger", "state"]),
  WorkflowRun: typed("workflow_run", { workflow_id: { type: "string" }, conversation_id: { type: ["string", "null"] }, status: { type: "string" }, started_at: time, finished_at: { type: ["string", "null"], format: "date-time" } }, ["status"]),
  WorkflowRunQueued: { type: "object", required: ["type", "queued"], properties: { type: { type: "string", enum: ["workflow_run"] }, queued: { type: "boolean" } } },
  OutboundMessage: typed(
    "outbound_message",
    {
      title: { type: "string" },
      kind: { type: "string", enum: ["chat", "banner"] },
      state: { type: "string", enum: ["draft", "live", "paused", "archived"] },
      live_version: { type: ["integer", "null"] },
      tags: { type: "array", items: ref("Tag"), description: "Its tags (phase 01 P4c), added in the Outbound editor." },
      stats: { type: "object", properties: { sent: { type: "integer" }, seen: { type: "integer" }, replied: { type: "integer" }, clicked: { type: "integer" }, dismissed: { type: "integer" } } },
      updated_at: time,
    },
    ["title", "kind", "state"],
  ),
  DataAttribute: typed(
    "data_attribute",
    {
      name: { type: "string" },
      model: { type: "string", enum: ["conversation", "contact", "company"] },
      value_type: { type: "string", description: "string, integer, float, boolean, date, options or teammate (a teammate's id, phase 01 P4b2)." },
      options: { type: "array", items: { type: "string" } },
      archived: { type: "boolean" },
      writable_by: {
        type: "object",
        description: "Its protections (phase 01 P4b1): whether the API, a signed-in customer's messenger and teammates in the inbox may write it. Set in Settings › Attributes.",
        properties: { api: { type: "boolean" }, messenger: { type: "boolean" }, inbox: { type: "boolean" } },
      },
    },
    ["name", "model", "value_type"],
  ),
  Segment: typed("segment", { name: { type: "string" }, predefined: { type: "boolean" }, of: { type: "string", enum: ["contacts", "companies"], description: "What it's made of: people, or companies (phase 01 P2a)." } }, ["name"]),
  Export: typed(
    "export",
    {
      status: { type: "string", enum: ["queued", "running", "done", "failed"] },
      resources: { type: "array", items: { type: "string" } },
      rows: { type: "integer" },
      files: { type: "array", items: { type: "object", properties: { resource: { type: "string" }, url: { type: "string" }, expires_at: time, rows: { type: "integer" } } } },
      created_at: time,
    },
    ["status", "resources"],
  ),
});


/* ------------------------------------------------------------------------------------------ */
/* Phase 15 D3: webhooks.                                                                       */
/* ------------------------------------------------------------------------------------------ */
const hook = pathId("id", "webhook");
const delivery = pathId("delivery_id", "delivery");
Object.assign(SPEC.paths, {
  "/webhooks": {
    get: listing("listWebhooks", "List webhooks", "The workspace's webhook subscriptions.", "Webhooks", "workspace.manage", "Webhook", [], false),
    post: write(
      "createWebhook",
      "Create a webhook",
      "Subscribe a public https address to topics. The response carries its signing `secret`, this once.",
      "Webhooks",
      "workspace.manage",
      "Webhook",
      object(
        {
          url: { type: "string", minLength: 8, maxLength: 2000, description: "Where deliveries are POSTed (https)." },
          topics: { type: "array", maxItems: 50, items: { type: "string", enum: TOPIC_IDS } },
          alert_email: { type: ["string", "null"], format: "email", maxLength: 320, description: "Told if it's turned off after failing for 24 hours." },
        },
        ["url", "topics"],
      ),
      [],
      "201",
    ),
  },
  "/webhooks/{id}": {
    get: read("getWebhook", "Retrieve a webhook", "One webhook subscription and its state.", "Webhooks", "workspace.manage", "Webhook", [hook]),
    patch: write(
      "updateWebhook",
      "Update a webhook",
      "Change its address, topics or alert email, or turn it off or back on (back on forgives its failures).",
      "Webhooks",
      "workspace.manage",
      "Webhook",
      object({
        url: { type: "string", minLength: 8, maxLength: 2000 },
        topics: { type: "array", maxItems: 50, items: { type: "string", enum: TOPIC_IDS } },
        alert_email: { type: ["string", "null"], format: "email", maxLength: 320 },
        active: { type: "boolean" },
      }),
      [hook],
    ),
    delete: op({
      operationId: "deleteWebhook",
      summary: "Delete a webhook",
      description: "Stop sending to it; deliveries still waiting are abandoned.",
      tags: ["Webhooks"],
      "x-relay-scope": "workspace.manage",
      parameters: [hook],
      ok: ok({ type: "object", properties: { type: { type: "string" }, id: { type: "string" }, deleted: { type: "boolean" } } }),
    }),
  },
  "/webhooks/{id}/rotate_secret": {
    post: op({
      operationId: "rotateWebhookSecret",
      summary: "Rotate a webhook's secret",
      description: "A new signing secret (returned this once). For 24 hours, deliveries are signed with both, so you can switch without missing any.",
      tags: ["Webhooks"],
      "x-relay-scope": "workspace.manage",
      parameters: [hook],
      ok: ok(ref("Webhook")),
    }),
  },
  "/webhooks/{id}/test": {
    post: op({
      operationId: "testWebhook",
      summary: "Send a test delivery",
      description: "A `ping` delivery, to check the address and your signature check.",
      tags: ["Webhooks"],
      "x-relay-scope": "workspace.manage",
      parameters: [hook],
      ok: ok(ref("WebhookDelivery"), "Queued."),
      status: "202",
    }),
  },
  "/webhooks/{id}/deliveries": {
    get: listing("listWebhookDeliveries", "List deliveries", "What was sent to it, newest first (kept 30 days).", "Webhooks", "workspace.manage", "WebhookDelivery", [hook]),
  },
  "/webhooks/{id}/deliveries/{delivery_id}": {
    get: read("getWebhookDelivery", "Retrieve a delivery", "One delivery: its body, and every attempt with what came back.", "Webhooks", "workspace.manage", "WebhookDelivery", [hook, delivery]),
  },
  "/webhooks/{id}/deliveries/{delivery_id}/replay": {
    post: op({
      operationId: "replayWebhookDelivery",
      summary: "Replay a delivery",
      description: "Send the same event and body again, as a new delivery.",
      tags: ["Webhooks"],
      "x-relay-scope": "workspace.manage",
      parameters: [hook, delivery],
      ok: ok(ref("WebhookDelivery"), "Queued."),
      status: "202",
    }),
  },
});
Object.assign(SPEC.components.schemas, {
  Webhook: typed(
    "webhook",
    {
      url: { type: "string" },
      topics: { type: "array", items: { type: "string" } },
      version: { type: "string", description: "The API version its bodies follow." },
      status: { type: "string", enum: ["active", "failing", "disabled"] },
      failing_since: { type: ["string", "null"], format: "date-time" },
      disabled_at: { type: ["string", "null"], format: "date-time" },
      disabled_reason: { type: ["string", "null"] },
      alert_email: { type: ["string", "null"] },
      previous_secret_until: { type: ["string", "null"], format: "date-time", description: "While rotating: until when the previous secret also signs." },
      secret: { type: "string", description: "Only when it's created or its secret rotated." },
      created_at: time,
    },
    ["url", "topics", "status"],
  ),
  WebhookDelivery: typed(
    "webhook_delivery",
    {
      event_id: { type: "string", description: "The same across retries and replays: dedupe on it." },
      topic: { type: "string" },
      status: { type: "string", enum: ["pending", "delivered", "abandoned"] },
      attempts: { type: "integer" },
      next_attempt_at: { type: ["string", "null"], format: "date-time" },
      delivered_at: { type: ["string", "null"], format: "date-time" },
      last_status: { type: ["integer", "null"] },
      last_error: { type: ["string", "null"] },
      replay_of: { type: ["string", "null"] },
      payload: { type: "object", description: "The body sent (on a single delivery)." },
      attempt_log: { type: "array", items: { type: "object" }, description: "Each attempt (on a single delivery)." },
      created_at: time,
    },
    ["event_id", "topic", "status"],
  ),
});

/* ------------------------------------------------------------------------------------------ */
/* Phase 01 P1b (docs/PEOPLE_STEP2.md): companies, and the people in them.                      */
/* ------------------------------------------------------------------------------------------ */
const companyFields: Record<string, Schema> = {
  name: { type: "string", minLength: 1, maxLength: 255, description: "Its name (needed to create one)." },
  plan: { type: ["string", "null"], maxLength: 255 },
  seats: { type: ["integer", "null"], minimum: 0, description: "How many seats it pays for." },
  monthly_spend: { type: ["number", "null"], minimum: 0, description: "What it spends a month, to the cent." },
  website: { type: ["string", "null"], maxLength: 2000 },
  custom_attributes: ref("CustomAttributes"),
};
const companyId = { type: "string", minLength: 1, maxLength: 200, description: "Your id for the company." } as Schema;
Object.assign(SPEC.paths, {
  "/companies": {
    get: listing("listCompanies", "List companies", "Companies, by name.", "Companies", "contacts.personal_data", "Company", [
      { name: "company_id", in: "query", description: "Only the company with your id for it.", schema: { type: "string", maxLength: 200 } },
    ]),
    post: write(
      "createCompany",
      "Create or update a company",
      "A company, by your `company_id` for it: created (with a name) if there's none, or updated if there is, so retries and syncs are safe. Custom attributes are typed by their definitions; a name not yet defined is defined by its first value.",
      "Companies",
      "contacts.personal_data",
      "Company",
      object({ company_id: companyId, ...companyFields }, ["company_id"]),
      [],
      "200",
    ),
  },
  "/companies/{id}": {
    get: read("getCompany", "Retrieve a company", "One company.", "Companies", "contacts.personal_data", "Company", [pathId("id", "company")]),
    patch: write(
      "updateCompany",
      "Update a company",
      "Change what's given (`null` clears a field or a custom attribute); the rest is left as it is.",
      "Companies",
      "contacts.personal_data",
      "Company",
      object({ company_id: companyId, ...companyFields }),
      [pathId("id", "company")],
    ),
    delete: op({
      operationId: "deleteCompany",
      summary: "Delete a company",
      description: "The company goes, with its custom data; its people stay, no longer in it. Recorded in the audit log.",
      tags: ["Companies"],
      "x-relay-scope": "contacts.personal_data",
      parameters: [pathId("id", "company")],
      ok: ok({ type: "object", properties: { id: { type: "string" }, deleted: { type: "boolean" } } }),
    }),
  },
  "/companies/{id}/contacts": {
    get: listing("listCompanyContacts", "List a company's contacts", "The people in the company, by id.", "Companies", "contacts.personal_data", "Contact", [pathId("id", "company")]),
  },
  "/contacts/{id}/companies": {
    get: listing("listContactCompanies", "List a contact's companies", "The companies they're in, with their role in each.", "Companies", "contacts.personal_data", "Membership", [pathId("id", "contact")], false),
    post: write(
      "attachContactToCompany",
      "Add a contact to a company",
      "They join the company (or, if they're in it, their role changes when one is given).",
      "Companies",
      "contacts.personal_data",
      "Membership",
      object({ company_id: { ...id("company"), description: "The company's id (Relay's, not yours)." }, role: { type: "string", maxLength: 100, description: "What they are there (`Admin`, `Billing contact`)." } }, ["company_id"]),
      [pathId("id", "contact")],
    ),
  },
  "/contacts/{id}/companies/{company_id}": {
    delete: op({
      operationId: "detachContactFromCompany",
      summary: "Take a contact out of a company",
      description: "They're no longer in it; the company stays.",
      tags: ["Companies"],
      "x-relay-scope": "contacts.personal_data",
      parameters: [pathId("id", "contact"), pathId("company_id", "company")],
      ok: ok({ type: "object", properties: { id: { type: "string" }, company_id: { type: "string" }, detached: { type: "boolean" } } }),
    }),
  },
});
const companyShape = {
  company_id: { type: "string", description: "Your id for it." },
  name: { type: "string" },
  plan: { type: ["string", "null"] },
  seats: { type: ["integer", "null"] },
  monthly_spend: { type: ["number", "null"] },
  website: { type: ["string", "null"] },
  custom_attributes: ref("CustomAttributes"),
  tags: { type: "array", items: ref("Tag"), description: "Its tags." },
  contact_count: { type: "integer", description: "How many people are in it." },
  created_at: time,
  updated_at: time,
} as Record<string, Schema>;
Object.assign(SPEC.components.schemas, {
  Company: typed("company", companyShape, ["company_id", "name"]),
  Membership: typed(
    "company",
    { ...companyShape, role: { type: "string", description: "The contact's role there (may be empty)." }, source: { type: "string", enum: ["api", "inbox", "messenger", "merge"], description: "Who added them to it." } },
    ["company_id", "name", "role"],
  ),
});

/* ------------------------------------------------------------------------------------------ */
/* Phase 01 P1c (docs/PEOPLE_STEP3.md): tags on contacts and companies.                         */
/* ------------------------------------------------------------------------------------------ */
const tagOn = (what: "contact" | "company", schema: "Contact" | "Company") => ({
  [`/${what === "contact" ? "contacts" : "companies"}/{id}/tags`]: {
    post: write(
      `tag${schema}`,
      `Tag a ${what}`,
      `Put a tag on the ${what} (the same tags conversations have). An archived tag isn't put on again.`,
      "Tags",
      "contacts.personal_data",
      schema,
      object({ tag_id: id("tag") }, ["tag_id"]),
      [pathId("id", what)],
    ),
  },
  [`/${what === "contact" ? "contacts" : "companies"}/{id}/tags/{tag_id}`]: {
    delete: op({
      operationId: `untag${schema}`,
      summary: `Remove a tag from a ${what}`,
      description: `Take a tag off the ${what} (an archived one too).`,
      tags: ["Tags"],
      "x-relay-scope": "contacts.personal_data",
      parameters: [pathId("id", what), pathId("tag_id", "tag")],
      ok: ok(ref(schema)),
    }),
  },
});
Object.assign(SPEC.paths, tagOn("contact", "Contact"), tagOn("company", "Company"));

/* ------------------------------------------------------------------------------------------ */
/* Phase 01 P3 (docs/PEOPLE_STEP6.md): custom objects. Types are defined in Settings; records are  */
/* written here.                                                                                */
/* ------------------------------------------------------------------------------------------ */
const objectType: Parameter = { name: "type", in: "path", required: true, description: "The object type's key (`order`).", schema: { type: "string", minLength: 1, maxLength: 40 } };
Object.assign(SPEC.paths, {
  "/custom_objects": {
    get: listing("listCustomObjectTypes", "List object types", "Your object types (defined in Settings › Custom objects), with their fields and reference fields.", "Custom objects", "contacts.personal_data", "CustomObjectType", [], false),
  },
  "/custom_objects/{type}/records": {
    get: listing("listCustomObjectRecords", "List records", "A type's records, by id: all, the one with your id for it, or those referring to a contact (or one merged into it), a company or a conversation.", "Custom objects", "contacts.personal_data", "CustomObjectRecord", [
      objectType,
      { name: "external_id", in: "query", description: "Only the record with your id for it.", schema: { type: "string", maxLength: 200 } },
      { name: "contact_id", in: "query", description: "Only records referring to this contact.", schema: { type: "string", maxLength: 100 } },
      { name: "company_id", in: "query", description: "Only records referring to this company.", schema: { type: "string", maxLength: 100 } },
      { name: "conversation_id", in: "query", description: "Only records referring to this conversation.", schema: { type: "string", maxLength: 100 } },
    ]),
    post: write(
      "upsertCustomObjectRecord",
      "Create or update a record",
      "A record, by your `external_id` for it: created if its type has none, or updated if it has, so retries and syncs are safe. `attributes` are typed by the type's fields (`null` clears one). `references` set reference fields by name: a contact, company or conversation by Relay's id, another type's record by your id for it; a \"one\" field takes an id or null, a \"many\" field a list (replacing what it held). What isn't named is left as it is.",
      "Custom objects",
      "contacts.personal_data",
      "CustomObjectRecord",
      object(
        {
          external_id: { type: "string", minLength: 1, maxLength: 200, description: "Your id for the record." },
          attributes: { type: "object", maxProperties: 50, additionalProperties: { type: ["string", "number", "boolean", "null"], maxLength: 255 }, description: "Field values by name." },
          references: { type: "object", maxProperties: 20, additionalProperties: { type: ["string", "array", "null"], maxLength: 200, maxItems: 100, items: { type: "string", maxLength: 200 } }, description: "Reference field values by name." },
        },
        ["external_id"],
      ),
      [objectType],
    ),
  },
  "/custom_objects/{type}/records/{id}": {
    get: read("getCustomObjectRecord", "Retrieve a record", "One record, with its fields and references.", "Custom objects", "contacts.personal_data", "CustomObjectRecord", [objectType, pathId("id", "record")]),
    delete: op({
      operationId: "deleteCustomObjectRecord",
      summary: "Delete a record",
      description: "The record goes, with its values and every reference to or from it. Recorded in the audit log (its type and your id for it, never its values).",
      tags: ["Custom objects"],
      "x-relay-scope": "contacts.personal_data",
      parameters: [objectType, pathId("id", "record")],
      ok: ok({ type: "object", properties: { id: { type: "string" }, deleted: { type: "boolean" } } }),
    }),
  },
});
Object.assign(SPEC.components.schemas, {
  CustomObjectType: {
    type: "object",
    required: ["type", "key", "name"],
    properties: {
      type: { type: "string", enum: ["custom_object_type"] },
      key: { type: "string", description: "Names the type in paths (`order`)." },
      name: { type: "string" },
      description: { type: "string" },
      archived: { type: "boolean", description: "An archived type's records are read, never written." },
      fields: { type: "array", items: { type: "object", properties: { name: { type: "string" }, value_type: { type: "string", enum: ["string", "integer", "float", "boolean", "date", "options"] }, options: { type: "array", items: { type: "string" } }, archived: { type: "boolean" } } } },
      references: {
        type: "array",
        items: { type: "object", properties: { name: { type: "string" }, target: { type: "string", enum: ["contact", "company", "conversation", "object"] }, target_type: { type: ["string", "null"], description: "For an object target, its type's key." }, cardinality: { type: "string", enum: ["one", "many"] }, archived: { type: "boolean" } } },
      },
    },
  },
  CustomObjectRecord: typed(
    "custom_object",
    {
      object_type: { type: "string", description: "Its type's key." },
      external_id: { type: "string", description: "Your id for it." },
      attributes: ref("CustomAttributes"),
      references: { type: "object", description: "Each reference field by name: `{type, id}` (and `external_id` for another type's record), a list of them for a \"many\" field, or null." },
      created_at: time,
      updated_at: time,
    },
    ["object_type", "external_id"],
  ),
});

/** Every operation with its method and path, in the document's order. */
export function operations(spec: Spec = SPEC) {
  return Object.entries(spec.paths).flatMap(([path, methods]) =>
    (Object.entries(methods) as [string, Operation][]).map(([method, operation]) => ({ path, method: method.toUpperCase(), operation })),
  );
}

import { TracePanel } from "./trace";
import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { api } from "./api";
import { CanvasCards } from "./canvas";
import { TicketPanel, type TicketContext } from "./tickets";
import { SlaSection, type SlaContext } from "./sla";
import { initials } from "./card";
import { hueOf } from "./colour";
import { CustomerCompanies, type CustomerCompany } from "./sidebar-companies";
import { PersonTags, type PersonTag } from "./sidebar-tags";
import { CustomerObjects, type ObjectRecords } from "./sidebar-objects";
import { InlineAttributes, teammateName, type AttributeField } from "./sidebar-attributes";

export type Attribute = {
  id: string;
  name: string;
  valueType: "string" | "integer" | "float" | "boolean" | "date" | "options" | "teammate";
  options: string[];
  value: unknown;
  /** P4b2: for a teammate attribute, the teammates it may be set to. */
  teammates?: { id: string; name: string }[];
};
type Recognition = { entryId: string; state: "suggested" | "confirmed"; name: string; email: string; message: string; at: string; by: string | null; canDecide: boolean };
export type Context = {
  personalData: boolean;
  customer: null | {
    id: string;
    role: string;
    firstSeenAt: string;
    lastSeenAt: string;
    signedUpAt: string | null;
    timezone: string | null;
    unsubscribed: boolean;
    /** P4a: blocked, and whether this teammate may block or unblock. */
    blocked?: boolean;
    canBlock?: boolean;
    name?: string;
    externalId?: string | null;
    /** O4d: whom the campaign email this visitor came from was sent to (shown to who may see personal data). */
    recognition?: Recognition | null;
    /** P1a: their custom data, by attribute name (shown to who may see personal data). */
    customAttributes?: Record<string, string | number | boolean>;
    /** P4b1: every customer attribute, with whether the inbox may edit it. */
    attributeFields?: AttributeField[];
    /** P1b: the companies they're in, with their role in each (shown to who may see personal data). */
    companies?: CustomerCompany[];
    /** P1c: their tags. */
    tags?: PersonTag[];
    emails?: { value: string; verified: boolean }[];
    phones?: { value: string; verified: boolean }[];
  };
  participants: { role: string; name?: string }[];
  recent: { id: string; title: string; status: string; updatedAt: string }[];
  attributes: Attribute[];
  /** P3: custom object records referring to the customer, their companies or this conversation. */
  customObjects?: ObjectRecords[];
  canEditAttributes: boolean;
  tickets: TicketContext;
  sla?: SlaContext;
};

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
const ROLE = { visitor: "Visitor", lead: "Lead", user: "User" } as Record<
  string,
  string
>;

/** The customer's local time, refreshed every minute. */
function LocalTime({ timezone }: { timezone: string }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(timer);
  }, []);
  let text: string;
  try {
    text = now.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: timezone,
    });
  } catch {
    return null;
  }
  return (
    <dd data-testid="customer-local-time">
      {text} local · {timezone}
    </dd>
  );
}

/**
 * One conversation attribute, edited inline. Changes apply at once and are saved through the
 * attribute command; a rejected value is put back, with the server's reason shown.
 */
export function AttributeField({
  attribute,
  conversationId,
  editable,
  required,
  missing,
}: {
  attribute: Attribute;
  conversationId: string;
  editable: boolean;
  /** A ticket field that must be filled before the ticket is closed. */
  required?: boolean;
  /** Highlighted after a closure was refused for want of this field. */
  missing?: boolean;
}) {
  const [value, setValue] = useState<unknown>(attribute.value);
  const [draft, setDraft] = useState(
    attribute.value == null ? "" : String(attribute.value),
  );
  const [error, setError] = useState("");
  const save = async (next: unknown) => {
    const previous = value;
    setValue(next);
    setError("");
    try {
      await api("command", {
        action: "attribute_set",
        conversationId,
        attributeId: attribute.id,
        value: next,
      });
    } catch (e) {
      setValue(previous);
      setDraft(previous == null ? "" : String(previous));
      setError(
        e instanceof Error ? e.message : "The value could not be saved.",
      );
    }
  };
  const commitText = () => {
    const text = draft.trim();
    const next =
      text === ""
        ? null
        : attribute.valueType === "integer" || attribute.valueType === "float"
          ? Number(text)
          : text;
    if (next !== value && !(next === null && value == null)) void save(next);
  };
  const id = "attr-" + attribute.id;
  let field: React.ReactNode;
  // P4b2: a teammate, chosen by name; one who has left stays shown until it's changed.
  if (attribute.valueType === "teammate")
    field = (
      <select
        id={id}
        value={typeof value === "string" ? value : ""}
        disabled={!editable}
        onChange={(e) => void save(e.target.value || null)}
      >
        <option value="">Empty</option>
        {typeof value === "string" &&
          value &&
          !attribute.teammates?.some((t) => t.id === value) && (
            <option value={value} disabled>
              {teammateName(attribute.teammates, value)}
            </option>
          )}
        {(attribute.teammates ?? []).map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </select>
    );
  else if (attribute.valueType === "boolean")
    field = (
      <input
        id={id}
        type="checkbox"
        checked={value === true}
        disabled={!editable}
        onChange={(e) => void save(e.target.checked)}
      />
    );
  else if (attribute.valueType === "options")
    field = (
      <span
        className="pg-attr-options"
        role="group"
        aria-labelledby={id + "-label"}
      >
        {attribute.options.map((option) => {
          const chosen = Array.isArray(value) && value.includes(option);
          return (
            <label key={option}>
              <input
                type="checkbox"
                checked={chosen}
                disabled={!editable}
                onChange={() => {
                  const list = Array.isArray(value) ? (value as string[]) : [];
                  void save(
                    chosen
                      ? list.filter((x) => x !== option)
                      : [...list, option],
                  );
                }}
              />
              {option}
            </label>
          );
        })}
      </span>
    );
  else
    field = (
      <input
        id={id}
        type={attribute.valueType === "date" ? "date" : "text"}
        inputMode={
          attribute.valueType === "integer"
            ? "numeric"
            : attribute.valueType === "float"
              ? "decimal"
              : undefined
        }
        value={draft}
        disabled={!editable}
        placeholder="Empty"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commitText}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitText();
          }
        }}
      />
    );
  return (
    <div className={missing ? "pg-attr pg-attr-missing" : "pg-attr"}>
      <label id={id + "-label"} htmlFor={id}>
        {attribute.name}
        {required && (
          <small className="pg-attr-required"> · Required to close</small>
        )}
      </label>
      {field}
      {error && (
        <span className="pg-attr-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}

/** The conversation's context: customer, attributes, recent conversations, participants, apps' cards. */
export function ContextSidebar({
  conversationId,
  refresh,
  onOpen,
  onError,
  onClose,
}: {
  conversationId: string;
  /** Changes when the conversation's attributes change elsewhere, to reload. */
  refresh: number;
  onOpen: (id: string) => void;
  onError: (e: unknown) => void;
  /**
   * Given, the panel lies over the conversation (it has no room beside it, agent/resize.tsx): it
   * takes the focus, and its close button or Escape puts it away.
   */
  onClose?: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const over = !!onClose;
  useEffect(() => {
    if (over) panel.current?.focus();
  }, [over]);
  const frame = {
    ref: panel,
    className: "pg-context",
    "aria-label": "Conversation details",
    ...(onClose && {
      "data-over": "",
      tabIndex: -1,
      onKeyDown: (e: { key: string; stopPropagation(): void }) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
      },
    }),
  };
  const close = onClose && (
    <button
      type="button"
      className="pg-icon-action"
      aria-label="Hide conversation details"
      title="Hide conversation details"
      onClick={onClose}
    >
      <X size={15} aria-hidden="true" />
    </button>
  );
  // Loaded again after something here changed who the customer is.
  const [again, setAgain] = useState(0);
  const [data, setData] = useState<{
    id: string;
    context: Context;
    receivedAt: number;
  } | null>(null);
  useEffect(() => {
    let live = true;
    api<Context>(
      "context?" + new URLSearchParams({ conversation: conversationId }),
    )
      .then((context) => {
        if (live)
          setData({ id: conversationId, context, receivedAt: Date.now() });
      })
      .catch((e) => live && onError(e));
    return () => {
      live = false;
    };
  }, [conversationId, refresh, onError, again]);
  const c = data?.id === conversationId ? data.context : null;
  if (!c)
    return (
      <aside {...frame} aria-busy="true">
        {close}
        <p className="pg-empty">Loading details…</p>
      </aside>
    );
  const customer = c.customer;
  return (
    <aside {...frame}>
      {close}
      <section aria-labelledby="ctx-customer">
        <h3 id="ctx-customer">Customer</h3>
        {!customer ? (
          <p className="pg-empty">No customer record.</p>
        ) : (
          <>
            <div className="pg-ctx-card">
              <span
                className="pg-avatar"
                data-hue={hueOf((c.personalData && customer.name) || "?")}
                aria-hidden="true"
              >
                {initials((c.personalData && customer.name) || "?")}
              </span>
              <strong>
                {c.personalData ? customer.name || "Unknown" : "Customer"}
              </strong>
              <span className="pg-ctx-role">
                <span className="pg-visually-hidden">Type: </span>
                {ROLE[customer.role] ?? customer.role}
              </span>
            </div>
            {c.personalData && customer.recognition && (
              <RecognitionNote key={customer.recognition.entryId + customer.recognition.state} conversationId={conversationId} recognition={customer.recognition} onChanged={() => setAgain((n) => n + 1)} />
            )}
            <dl>
              {c.personalData ? (
                <>
                  {customer.emails?.map((e) => (
                    <div key={e.value} className="pg-ctx-row">
                      <dt>Email</dt>
                      <dd>
                        {e.value}
                        {e.verified ? " · verified" : ""}
                      </dd>
                    </div>
                  ))}
                  {customer.phones?.map((p) => (
                    <div key={p.value} className="pg-ctx-row">
                      <dt>Phone</dt>
                      <dd>{p.value}</dd>
                    </div>
                  ))}
                  {/* P4b1: every customer attribute; editable in place where the inbox may write it. */}
                  {customer.attributeFields ? (
                    <InlineAttributes key={customer.id} target={{ contactId: customer.id }} fields={customer.attributeFields} />
                  ) : (
                    Object.entries(customer.customAttributes ?? {}).map(([name, value]) => (
                      <div key={name} className="pg-ctx-row">
                        <dt>{name}</dt>
                        <dd>{value === true ? "Yes" : value === false ? "No" : String(value)}</dd>
                      </div>
                    ))
                  )}
                  {customer.externalId && (
                    <>
                      <dt>External ID</dt>
                      <dd>{customer.externalId}</dd>
                    </>
                  )}
                </>
              ) : (
                <p className="pg-empty">
                  Your role cannot see personal details.
                </p>
              )}
              {customer.timezone && (
                <>
                  <dt>Local time</dt>
                  <LocalTime timezone={customer.timezone} />
                </>
              )}
              <dt>First seen</dt>
              <dd>{when(customer.firstSeenAt)}</dd>
              <dt>Last seen</dt>
              <dd>{when(customer.lastSeenAt)}</dd>
              {customer.signedUpAt && (
                <>
                  <dt>Signed up</dt>
                  <dd>{when(customer.signedUpAt)}</dd>
                </>
              )}
              {customer.unsubscribed && <dd>Unsubscribed from messages</dd>}
            </dl>
            <BlockControl key={customer.id + ":" + String(customer.blocked)} contactId={customer.id} name={(c.personalData && customer.name) || "this customer"} blocked={customer.blocked === true} canBlock={customer.canBlock === true} />
            {c.personalData && customer.tags && (
              <PersonTags key={customer.id} target={{ contactId: customer.id }} name={customer.name || "this customer"} tags={customer.tags} />
            )}
          </>
        )}
      </section>
      {/* Keyed on the customer only: each takes reloaded data in (`useSynced`) and keeps an edit in progress. */}
      {customer && c.personalData && customer.companies && (
        <CustomerCompanies key={customer.id} contactId={customer.id} customerName={customer.name ?? ""} companies={customer.companies} onError={onError} />
      )}
      {c.customObjects && <CustomerObjects types={c.customObjects} />}
      {c.sla && data && <SlaSection sla={c.sla} receivedAt={data.receivedAt} />}
      <TicketPanel
        conversationId={conversationId}
        tickets={c.tickets ?? { enabled: false, ticket: null }}
        editable={c.canEditAttributes}
        onError={onError}
        onOpen={onOpen}
      />
      {c.attributes.length > 0 && (
        <section aria-labelledby="ctx-attributes">
          <h3 id="ctx-attributes">Conversation attributes</h3>
          {c.attributes.map((a) => (
            <AttributeField
              key={conversationId + ":" + a.id + ":" + JSON.stringify(a.value)}
              attribute={a}
              conversationId={conversationId}
              editable={c.canEditAttributes}
            />
          ))}
        </section>
      )}
      <section aria-labelledby="ctx-recent">
        <h3 id="ctx-recent">Recent conversations</h3>
        {c.recent.length ? (
          <ul className="pg-ctx-recent">
            {c.recent.map((r) => (
              <li key={r.id}>
                <button onClick={() => onOpen(r.id)}>
                  <span>{r.title || "Conversation"}</span>
                  <small>
                    {r.status} · {when(r.updatedAt)}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="pg-empty">No other conversations.</p>
        )}
      </section>
      <AiAudit conversationId={conversationId} refresh={refresh} />
      {/* Phase 17 O1: how its messages travelled, for who manages the workspace. */}
      <TracePanel conversationId={conversationId} refresh={refresh} />
      {c.participants.length > 0 && (
        <section aria-labelledby="ctx-participants">
          <h3 id="ctx-participants">Participants</h3>
          <ul>
            {c.participants.map((p, i) => (
              <li key={i}>
                {p.name || "Participant"} · {ROLE[p.role] ?? p.role}
              </li>
            ))}
          </ul>
        </section>
      )}
      {/* Phase 15 D5: installed Canvas apps' cards. */}
      <CanvasCards placement="conversation.sidebar" conversationId={conversationId} />
    </aside>
  );
}

/* ------------------------------------------------------------------------------------------ */
/* Phase 09 D4: Zoe's actions in this conversation                                              */

type AuditEntry =
  | { kind: "procedure"; at: string; procedure: string; version: number; status: string; reason: string; endedAt: string | null }
  | {
      kind: "call";
      at: string;
      connector: string;
      version: number | null;
      access: string;
      by: string;
      method: string;
      url: string | null;
      inputs: Record<string, unknown> | null;
      outputs: Record<string, unknown> | null;
      status: number | null;
      attempts: number;
      durationMs: number;
      result: string;
      error: string;
      approvalId: string | null;
      idempotencyKey: string | null;
    }
  | { kind: "approval"; at: string; id: string; connector: string; status: string; decidedBy: string | null; decidedAt: string | null; note: string };
const RESULT_WORDS: Record<string, string> = {
  ok: "worked",
  http_error: "the service returned an error",
  timeout: "timed out",
  refused: "refused",
  invalid_input: "input not valid",
  invalid_response: "unexpected response",
  rate_limited: "over its rate limit",
  auth_failed: "credentials refused",
  unreachable: "couldn't reach it",
};
const clock = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });

/**
 * The audit of Zoe's procedures, connector calls and approvals here, in time order, for teammates
 * who can read the conversation (what was sent and returned only with permission to see personal
 * data). Shown only when there's something; "Copy log" copies it as text.
 */
function AiAudit({ conversationId, refresh }: { conversationId: string; refresh: number }) {
  const [audit, setAudit] = useState<{ id: string; entries: AuditEntry[]; details: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    api<{ entries: AuditEntry[]; details: boolean; text: string }>("ai-audit?" + new URLSearchParams({ conversation: conversationId }))
      .then((a) => live && setAudit({ id: conversationId, ...a }))
      .catch(() => live && setAudit(null));
    return () => {
      live = false;
    };
  }, [conversationId, refresh]);
  if (!audit || audit.id !== conversationId || !audit.entries.length) return null;
  return (
    <section aria-labelledby="ctx-ai-audit" className="pg-ai-audit">
      <h3 id="ctx-ai-audit">Zoe&apos;s actions</h3>
      <ol aria-label="Zoe's actions">
        {audit.entries.map((e, i) => (
          <li key={i} data-kind={e.kind}>
            <time dateTime={e.at}>{clock(e.at)}</time>
            {e.kind === "procedure" ? (
              <span>
                <strong>Procedure “{e.procedure}”</strong> (version {e.version}):{" "}
                {e.status === "waiting" ? "running" : e.status}. <small>{e.reason}</small>
              </span>
            ) : e.kind === "approval" ? (
              <span>
                <strong>Approval</strong> to run {e.connector}: {e.status}
                {e.decidedBy ? ` by ${e.decidedBy}` : ""}
                {e.note ? ` (“${e.note}”)` : ""}.
              </span>
            ) : (
              <span>
                <strong>
                  {e.by} {e.access === "write" ? "ran" : "looked up"} {e.connector}
                </strong>{" "}
                {e.version ? `(version ${e.version})` : "(draft)"}: {RESULT_WORDS[e.result] ?? e.result}
                {e.status !== null ? ` (${e.status})` : ""}, {e.durationMs} ms
                {e.attempts > 1 ? `, ${e.attempts} attempts` : ""}.{e.error ? <small> {e.error}</small> : null}
                {(e.inputs || e.outputs || e.idempotencyKey) && (
                  <details>
                    <summary>What was sent and returned</summary>
                    {e.url && (
                      <code>
                        {e.method} {e.url}
                      </code>
                    )}
                    {e.inputs && <code>Sent: {JSON.stringify(e.inputs)}</code>}
                    {e.outputs && e.result === "ok" && <code>Got: {JSON.stringify(e.outputs)}</code>}
                    {e.idempotencyKey && <code>Idempotency key: {e.idempotencyKey}</code>}
                  </details>
                )}
              </span>
            )}
          </li>
        ))}
      </ol>
      {!audit.details && <p className="pg-empty">What was sent and returned needs permission to see personal data.</p>}
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard
            ?.writeText(audit.text)
            .then(() => setCopied(true))
            .catch(() => setCopied(false));
        }}
      >
        {copied ? "Copied" : "Copy log"}
      </button>
    </section>
  );
}

/**
 * O4d: a visitor who came from a campaign email. Nothing about them changes until a teammate says
 * it's the person it was sent to; joined, they can be separated again.
 */
function RecognitionNote({ conversationId, recognition: r, onChanged }: { conversationId: string; recognition: Recognition; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const person = r.name || r.email || "someone";
  const short = r.name.trim().split(/\s+/)[0] || "them";
  const answer = async (action: "confirm" | "decline" | "separate") => {
    setBusy(true);
    setError("");
    try {
      await api("recognition", { action, conversationId, entryId: r.entryId });
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That couldn't be saved.");
      setBusy(false);
    }
  };
  return (
    <div className="pg-recognition" role="group" aria-label="Who this may be">
      {r.state === "suggested" ? (
        <>
          <p>
            Came from an email sent to <strong>{person}</strong>
            {r.name && r.email ? ` (${r.email})` : ""}.
          </p>
          <p className="pg-muted">
            {r.message ? `“${r.message}”, ` : ""}
            {when(r.at)}. Emails get forwarded, so check it&apos;s them first.
          </p>
          {r.canDecide && (
            <div className="pg-recognition-actions">
              <button type="button" className="pg-recognition-yes" disabled={busy} onClick={() => void answer("confirm")}>
                Yes, it&apos;s {short}
              </button>
              <button type="button" className="pg-link-button" aria-label={`No, it isn't ${short}`} disabled={busy} onClick={() => void answer("decline")}>
                No
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="pg-muted">
            Recognised from an email{r.message ? ` (“${r.message}”)` : ""}
            {r.by ? `, confirmed by ${r.by}` : ""}. They haven&apos;t signed in.
          </p>
          {r.canDecide && (
            <button type="button" className="pg-link-button" disabled={busy} onClick={() => void answer("separate")}>
              Not {short}? Separate them
            </button>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="pg-attr-error">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * P4a: blocking a person. A blocked person is marked; who works on conversations blocks (after
 * confirming, since it closes their open conversations) or unblocks them.
 */
function BlockControl({ contactId, name, blocked: initial, canBlock }: { contactId: string; name: string; blocked: boolean; canBlock: boolean }) {
  const [blocked, setBlocked] = useState(initial);
  const [confirming, setConfirming] = useState(false);
  const [state, setState] = useState("");
  const [busy, setBusy] = useState(false);
  const change = async (next: boolean) => {
    setBusy(true);
    setState("");
    try {
      const r = await api<{ blocked: boolean; closed: number }>("contact-block", { contactId, blocked: next });
      setBlocked(r.blocked);
      setConfirming(false);
      setState(next ? `Blocked ${name}${r.closed ? `; closed ${r.closed} ${r.closed === 1 ? "conversation" : "conversations"}` : ""}.` : `Unblocked ${name}.`);
    } catch (e) {
      setState(e instanceof Error ? e.message : "That couldn't be saved.");
    } finally {
      setBusy(false);
    }
  };
  if (!blocked && !canBlock) return null;
  return (
    <div className="pg-block">
      {blocked && (
        <p className="pg-block-badge" role="note">
          Blocked: they can&apos;t message you in the messenger, and anything they send elsewhere is filed away.
        </p>
      )}
      {canBlock &&
        (blocked ? (
          <button type="button" className="pg-link-button" aria-label={`Unblock ${name}`} disabled={busy} onClick={() => void change(false)}>
            Unblock
          </button>
        ) : confirming ? (
          <div className="pg-block-confirm" role="group" aria-label={`Block ${name}?`}>
            <p>Block them? They won&apos;t be able to message you in the messenger, what they send elsewhere is filed away, and their open conversations are closed.</p>
            <button type="button" className="pg-block-danger" disabled={busy} onClick={() => void change(true)}>
              Block
            </button>
            <button type="button" className="pg-link-button" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <button type="button" className="pg-link-button pg-block-start" aria-label={`Block ${name}`} onClick={() => setConfirming(true)}>
            Block this person
          </button>
        ))}
      {state && (
        <p role="status" className="pg-muted">
          {state}
        </p>
      )}
    </div>
  );
}

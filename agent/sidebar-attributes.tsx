import { useState } from "react";
import { useSynced } from "./use-synced";
import { api } from "./api";

/** A customer's or company's attribute, as the conversation context gives it (phase 01 P4b1). */
export type AttributeField = {
  id: string;
  name: string;
  valueType: "string" | "integer" | "float" | "boolean" | "date" | "options" | "teammate";
  options: string[];
  value: string | number | boolean | null;
  /** Whether the inbox may write it (its protections). */
  editable: boolean;
  /** P4b2: for a teammate attribute, the teammates it may be set to. */
  teammates?: { id: string; name: string }[];
};

/** P4b2: a teammate attribute's value by name; one who has left stays, said as no longer here. */
export const teammateName = (teammates: { id: string; name: string }[] | undefined, id: unknown) =>
  teammates?.find((t) => t.id === id)?.name ?? "A teammate no longer here";

const shown = (f: AttributeField, v: AttributeField["value"]) =>
  v === null || v === ""
    ? "—"
    : v === true
      ? "Yes"
      : v === false
        ? "No"
        : f.valueType === "teammate"
          ? teammateName(f.teammates, v)
          : f.valueType === "date"
            ? new Date(String(v)).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
            : String(v);

/**
 * A customer's or company's attributes in the details panel (P4b1): each a row; one the inbox may
 * write is edited in place (its value becomes a field; Enter or leaving it saves, Escape cancels),
 * and a refusal is said beside it. Rows with nothing set are shown only where they can be filled in.
 */
export function InlineAttributes({ target, fields }: { target: { contactId: string } | { companyId: string }; fields: AttributeField[] }) {
  const [values, setValues] = useSynced<Record<string, AttributeField["value"]>>(Object.fromEntries(fields.map((f) => [f.name, f.value])));
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<{ name: string; text: string } | null>(null);
  const save = async (f: AttributeField, raw: string) => {
    setEditing(null);
    const value =
      raw.trim() === "" ? null : f.valueType === "integer" || f.valueType === "float" ? Number(raw) : f.valueType === "boolean" ? raw === "true" : f.valueType === "date" ? new Date(raw + "T00:00:00Z").toISOString() : raw.trim();
    if (value === values[f.name]) return;
    const before = values[f.name];
    setValues({ ...values, [f.name]: value });
    setError(null);
    try {
      await api("attribute-edit", { ...target, name: f.name, value });
    } catch (e) {
      setValues((v) => ({ ...v, [f.name]: before }));
      setError({ name: f.name, text: e instanceof Error ? e.message : "That couldn't be saved." });
    }
  };
  const rows = fields.filter((f) => f.editable || (values[f.name] !== null && values[f.name] !== undefined));
  return (
    <>
      {rows.map((f) => {
        const v = values[f.name] ?? null;
        const input = "attr-" + ("contactId" in target ? target.contactId : target.companyId) + "-" + f.id;
        return (
          <div key={f.id} className="pg-ctx-row">
            <dt>
              <label htmlFor={editing === f.name ? input : undefined}>{f.name}</label>
            </dt>
            <dd>
              {editing === f.name ? (
                <span className="pg-inline-edit">
                  {f.valueType === "teammate" ? (
                    <select id={input} autoFocus value={draft} onChange={(e) => void save(f, e.target.value)} onBlur={() => setEditing(null)}>
                      <option value="">—</option>
                      {draft && !f.teammates?.some((t) => t.id === draft) && (
                        <option value={draft} disabled>
                          {teammateName(f.teammates, draft)}
                        </option>
                      )}
                      {(f.teammates ?? []).map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  ) : f.valueType === "options" || f.valueType === "boolean" ? (
                    <select id={input} autoFocus value={draft} onChange={(e) => void save(f, e.target.value)} onBlur={() => setEditing(null)}>
                      <option value="">—</option>
                      {(f.valueType === "boolean" ? ["true", "false"] : f.options).map((o) => (
                        <option key={o} value={o}>
                          {f.valueType === "boolean" ? (o === "true" ? "Yes" : "No") : o}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id={input}
                      autoFocus
                      type={f.valueType === "integer" || f.valueType === "float" ? "number" : f.valueType === "date" ? "date" : "text"}
                      step={f.valueType === "float" ? "any" : undefined}
                      value={draft}
                      maxLength={255}
                      onChange={(e) => setDraft(e.target.value)}
                      onBlur={() => void save(f, draft)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void save(f, draft);
                        if (e.key === "Escape") setEditing(null);
                      }}
                    />
                  )}
                </span>
              ) : f.editable ? (
                <button
                  type="button"
                  className={v === null ? "pg-inline-value empty" : "pg-inline-value"}
                  aria-label={`Edit ${f.name}: ${shown(f, v)}`}
                  onClick={() => {
                    setDraft(v === null ? "" : f.valueType === "date" ? String(v).slice(0, 10) : String(v));
                    setEditing(f.name);
                  }}
                >
                  {shown(f, v)}
                </button>
              ) : (
                shown(f, v)
              )}
              {error?.name === f.name && (
                <small className="pg-attr-error" role="alert">
                  {error.text}
                </small>
              )}
            </dd>
          </div>
        );
      })}
    </>
  );
}

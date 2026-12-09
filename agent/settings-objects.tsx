import { EmptyState } from "./empty";
import { Boxes } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { Card, Frame, message, type MenuState, type Page } from "./settings-ui";

/**
 * Settings › Custom objects (phase 01 P3; docs/PEOPLE_STEP6.md): the workspace's own kinds of record —
 * orders, subscriptions, shipments — each a type with typed fields and reference fields. Records
 * come from your systems through the API and show in the inbox's details panel. Types and fields
 * are archived, never deleted; a type's key and a field's type are fixed once made.
 */
type ValueType = "string" | "integer" | "float" | "boolean" | "date" | "options";
type ObjectType = {
  id: string;
  key: string;
  name: string;
  description: string;
  archived: boolean;
  records: number;
  fields: { id: string; name: string; valueType: ValueType; options: string[]; archived: boolean }[];
  references: { id: string; name: string; target: "contact" | "company" | "conversation" | "object"; targetType: string | null; cardinality: "one" | "many"; archived: boolean }[];
};
type Data = { types: ObjectType[]; limits: { types: number; fields: number; references: number } };

const TYPES: Record<ValueType, string> = { string: "Text", integer: "Whole number", float: "Number", boolean: "Yes or no", date: "Date", options: "List of options" };
const TARGETS: Record<string, string> = { contact: "a contact", company: "a company", conversation: "a conversation" };

export function CustomObjectsPage({ menu, page }: { menu: MenuState; page: Page }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ key: "", name: "", description: "" });
  const load = useCallback(
    () =>
      api<Data>("object-types")
        .then(setData)
        .catch((e) => setError(message(e, "Custom objects couldn't be loaded."))),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const change = async (body: Record<string, unknown>, done: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setData(await api<Data>("object-types", body));
      setNotice(done);
      return true;
    } catch (e) {
      setError(message(e, "That couldn't be saved."));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const live = (data?.types ?? []).filter((t) => !t.archived);
  const archived = (data?.types ?? []).filter((t) => t.archived);
  return (
    <Frame
      menu={menu}
      page={page}
      load={{
        error,
        ready: !!data,
        retry: () => {
          setError("");
          void load();
        },
      }}
    >
      {error && (
        <p role="alert" className="pg-attr-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="pg-settings-notice">
          {notice}
        </p>
      )}
      <Card title="New object type" description="A kind of record your systems keep about customers, such as an order or a subscription. Its key names it in the API and can't change.">
        <form
          className="pg-objects-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await change({ action: "create_type", ...draft }, `Made ${draft.name}. Add its fields below.`)) setDraft({ key: "", name: "", description: "" });
          }}
        >
          <label>
            <span>Name</span>
            <input value={draft.name} maxLength={80} placeholder="Order" onChange={(e) => setDraft({ ...draft, name: e.target.value, key: draft.key || "" })} />
          </label>
          <label>
            <span>Key</span>
            <input value={draft.key} maxLength={40} placeholder="order" onChange={(e) => setDraft({ ...draft, key: e.target.value.toLowerCase() })} />
          </label>
          <label className="pg-objects-wide">
            <span>Description</span>
            <input value={draft.description} maxLength={500} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
          </label>
          <button type="submit" className="pg-primary" disabled={busy || !draft.name.trim() || !draft.key.trim()}>
            Make type
          </button>
        </form>
      </Card>
      {data && !live.length && (
        <EmptyState compact icon={Boxes} title="No object types yet">
          An object type is a kind of record your systems keep about customers, such as an order. Make one above; records arrive through the API.
        </EmptyState>
      )}
      {live.map((t) => (
        <TypeCard key={t.id} type={t} types={live} busy={busy} change={change} />
      ))}
      {archived.length > 0 && (
        <Card title="Archived types" description="Their records stay readable through the API; nothing writes them, and the inbox doesn't show them.">
          <ul className="pg-settings-list" aria-label="Archived types">
            {archived.map((t) => (
              <li key={t.id}>
                <span>
                  <strong>{t.name}</strong>
                  <small className="pg-muted">
                    {t.key} · {t.records} {t.records === 1 ? "record" : "records"}
                  </small>
                </span>
                <button type="button" disabled={busy} aria-label={`Restore ${t.name}`} onClick={() => void change({ action: "restore_type", id: t.id }, `Restored ${t.name}.`)}>
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </Frame>
  );
}

function TypeCard({
  type: t,
  types,
  busy,
  change,
}: {
  type: ObjectType;
  types: ObjectType[];
  busy: boolean;
  change: (body: Record<string, unknown>, done: string) => Promise<boolean>;
}) {
  const [field, setField] = useState({ name: "", valueType: "string" as ValueType, options: "" });
  const [ref, setRef] = useState({ name: "", target: "contact", cardinality: "one" });
  const fields = t.fields.filter((f) => !f.archived);
  const refs = t.references.filter((r) => !r.archived);
  const id = (s: string) => `obj-${t.id}-${s}`;
  return (
    <Card title={t.name} description={`${t.description ? t.description + " · " : ""}Key ${t.key} · ${t.records} ${t.records === 1 ? "record" : "records"}`}>
      <ul className="pg-settings-list" aria-label={`${t.name} fields`}>
        {fields.map((f) => (
          <li key={f.id}>
            <span>
              <strong>{f.name}</strong>
              <small className="pg-muted">
                {TYPES[f.valueType]}
                {f.valueType === "options" && `: ${f.options.join(", ")}`}
              </small>
            </span>
            <button type="button" disabled={busy} aria-label={`Archive ${t.name} field ${f.name}`} onClick={() => void change({ action: "archive_field", id: f.id }, `Archived ${f.name}.`)}>
              Archive
            </button>
          </li>
        ))}
        {refs.map((r) => (
          <li key={r.id}>
            <span>
              <strong>{r.name}</strong>
              <small className="pg-muted">
                Refers to {r.cardinality === "many" ? "many: " : ""}
                {r.target === "object" ? (types.find((x) => x.key === r.targetType)?.name ?? r.targetType) : TARGETS[r.target]}
              </small>
            </span>
            <button type="button" disabled={busy} aria-label={`Archive ${t.name} field ${r.name}`} onClick={() => void change({ action: "archive_field", id: r.id }, `Archived ${r.name}.`)}>
              Archive
            </button>
          </li>
        ))}
        {!fields.length && !refs.length && <li className="pg-muted">No fields yet.</li>}
      </ul>
      <form
        className="pg-objects-form"
        aria-label={`Add a field to ${t.name}`}
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await change(
            { action: "add_field", typeId: t.id, name: field.name, valueType: field.valueType, options: field.options.split(",").map((o) => o.trim()).filter(Boolean) },
            `Added ${field.name} to ${t.name}.`,
          );
          if (ok) setField({ name: "", valueType: "string", options: "" });
        }}
      >
        <label htmlFor={id("field-name")}>
          <span>Field</span>
          <input id={id("field-name")} value={field.name} maxLength={64} placeholder="status" onChange={(e) => setField({ ...field, name: e.target.value })} />
        </label>
        <label htmlFor={id("field-type")}>
          <span>Type</span>
          <select id={id("field-type")} value={field.valueType} onChange={(e) => setField({ ...field, valueType: e.target.value as ValueType })}>
            {Object.entries(TYPES).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        {field.valueType === "options" && (
          <label htmlFor={id("field-options")} className="pg-objects-wide">
            <span>Options, separated by commas</span>
            <input id={id("field-options")} value={field.options} onChange={(e) => setField({ ...field, options: e.target.value })} />
          </label>
        )}
        <button type="submit" disabled={busy || !field.name.trim()}>
          Add field
        </button>
      </form>
      <form
        className="pg-objects-form"
        aria-label={`Add a reference to ${t.name}`}
        onSubmit={async (e) => {
          e.preventDefault();
          const [target, targetTypeId] = ref.target.startsWith("type:") ? ["object", ref.target.slice(5)] : [ref.target, undefined];
          const ok = await change({ action: "add_reference", typeId: t.id, name: ref.name, target, targetTypeId, cardinality: ref.cardinality }, `Added ${ref.name} to ${t.name}.`);
          if (ok) setRef({ name: "", target: "contact", cardinality: "one" });
        }}
      >
        <label htmlFor={id("ref-name")}>
          <span>Reference</span>
          <input id={id("ref-name")} value={ref.name} maxLength={64} placeholder="customer" onChange={(e) => setRef({ ...ref, name: e.target.value })} />
        </label>
        <label htmlFor={id("ref-target")}>
          <span>Refers to</span>
          <select id={id("ref-target")} value={ref.target} onChange={(e) => setRef({ ...ref, target: e.target.value })}>
            <option value="contact">A contact</option>
            <option value="company">A company</option>
            <option value="conversation">A conversation</option>
            {types.map((x) => (
              <option key={x.id} value={"type:" + x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor={id("ref-cardinality")}>
          <span>How many</span>
          <select id={id("ref-cardinality")} value={ref.cardinality} onChange={(e) => setRef({ ...ref, cardinality: e.target.value })}>
            <option value="one">One</option>
            <option value="many">Many</option>
          </select>
        </label>
        <button type="submit" disabled={busy || !ref.name.trim()}>
          Add reference
        </button>
      </form>
      <div className="pg-settings-row">
        <button type="button" disabled={busy} aria-label={`Archive ${t.name}`} onClick={() => void change({ action: "archive_type", id: t.id }, `Archived ${t.name}. Its records stay readable through the API.`)}>
          Archive type
        </button>
      </div>
    </Card>
  );
}

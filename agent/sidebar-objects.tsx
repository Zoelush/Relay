/** A type's records in the details sidebar (phase 01 P3), as the conversation context gives them. */
export type ObjectRecords = {
  key: string;
  name: string;
  /** How many records of this type refer here (up to 10 are shown). */
  total: number;
  records: { id: string; externalId: string; attributes: Record<string, string | number | boolean>; via: string; updatedAt: string }[];
};

const show = (v: string | number | boolean) => (v === true ? "Yes" : v === false ? "No" : /^\d{4}-\d{2}-\d{2}T/.test(String(v)) ? new Date(String(v)).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : String(v));

/**
 * The custom object records that refer to this customer, their companies or this conversation,
 * by type: each record by your id for it, with its fields and the reference it was found through.
 * Read-only: records come from your systems through the API.
 */
export function CustomerObjects({ types }: { types: ObjectRecords[] }) {
  if (!types.length) return null;
  return (
    <section aria-labelledby="ctx-objects">
      <h3 id="ctx-objects">Records</h3>
      {types.map((t) => (
        <div key={t.key} className="pg-object-type" role="group" aria-label={t.name}>
          <h4>
            <span>{t.name}</span>
            <small>{t.total > t.records.length ? `${t.records.length} of ${t.total}` : t.total}</small>
          </h4>
          {t.records.map((r) => (
            <article key={r.id} className="pg-object-record" aria-label={`${t.name} ${r.externalId}`}>
              <strong>{r.externalId}</strong>
              {r.via && <small>Through {r.via}</small>}
              <dl>
                {Object.entries(r.attributes).map(([name, value]) => (
                  <div key={name} className="pg-ctx-row">
                    <dt>{name}</dt>
                    <dd>{show(value)}</dd>
                  </div>
                ))}
              </dl>
            </article>
          ))}
        </div>
      ))}
    </section>
  );
}

import { useEffect, useState } from "react";
import { api } from "./api";
import { Card, Frame, message, type MenuState, type Page } from "./settings-ui";
import { TEAMMATE_LANGUAGES, TRANSLATION_TONES, type CopilotCapability, type TranslationTone } from "../lib/copilot";
import { languageName } from "../lib/zoe-voice";

/**
 * Settings › Knowledge & AI › Copilot (phase 10 K1; docs/COPILOT_STEP1.md), for
 * `workspace.manage`: each capability on or off for the workspace and for each teammate, and the
 * month's budget, which is the copilot tokens limit on Usage. Copilot comes with full seats at no
 * charge; limited seats never have it. Each change saves at once.
 */
type Data = {
  capabilities: { id: CopilotCapability; label: string; description: string }[];
  off: CopilotCapability[];
  teammates: { id: string; name: string; limited: boolean; off: CopilotCapability[] }[];
  budget: number | null;
  used: number;
  paused: string | null;
  /** K3 (decision 16): how translations address customers, and the glossary. */
  tone: TranslationTone;
  glossary: { id: string; term: string; keep: boolean; translations: Record<string, string> }[];
};

const toggled = (off: CopilotCapability[], c: CopilotCapability, on: boolean) => (on ? off.filter((x) => x !== c) : [...off, c]);

export function CopilotPage({ menu, page }: { menu: MenuState; page: Page }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => {
    api<Data>("copilot-settings")
      .then(setData)
      .catch((e) => setError(message(e, "Copilot's settings couldn't be loaded.")));
  }, [round]);
  const [term, setTerm] = useState({ term: "", keep: true, language: "fr", translation: "" });
  async function save(change: Record<string, unknown>, said: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setData(await api<Data>("copilot-settings", change));
      setNotice(said);
      return true;
    } catch (e) {
      setError(message(e, "The change couldn't be saved."));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const tokens = (n: number) => n.toLocaleString("en");
  return (
    <Frame
      menu={menu}
      page={page}
      load={{
        error,
        ready: !!data,
        retry: () => {
          setError("");
          setRound((r) => r + 1);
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
      {data && (
        <>
          <Card
            title="What copilot does"
            description="Copilot helps teammates in the inbox, from your knowledge. It writes only to the teammate: nothing reaches a customer unless a teammate sends it. It comes with full seats at no charge."
          >
            {data.capabilities.map((c) => (
              <label key={c.id} className="pg-settings-toggle">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={!data.off.includes(c.id)}
                  onChange={(e) => void save({ off: toggled(data.off, c.id, e.target.checked) }, `${c.label} ${e.target.checked ? "on" : "off"} for the workspace.`)}
                />
                <span>
                  <strong>{c.label}</strong>
                  <small className="pg-muted">{c.description}</small>
                </span>
              </label>
            ))}
          </Card>
          <Card title="This month's budget" description="Copilot's use is counted in tokens: what's sent to the model and what it writes. At the budget, copilot pauses for everyone until the next period.">
            <p className="pg-copilot-budget">
              {data.budget === null ? (
                <>
                  <strong>{tokens(data.used)}</strong> tokens used this period. No budget is set.
                </>
              ) : (
                <>
                  <strong>{tokens(data.used)}</strong> of {tokens(data.budget)} tokens used this period.
                </>
              )}{" "}
              <a href="#settings/usage">Set the budget on Usage</a>
            </p>
            {data.paused && (
              <p role="alert" className="pg-attr-error">
                Copilot is paused. {data.paused}
              </p>
            )}
          </Card>
          <Card
            title="Translation"
            description="How copilot translates replies into the customer's language, and terms it always keeps or translates one way. Each teammate chooses their own language in their profile."
          >
            <label className="pg-copilot-tone">
              <span>Tone</span>
              <select
                disabled={busy}
                value={data.tone}
                onChange={(e) => void save({ tone: e.target.value }, `Translations now use: ${TRANSLATION_TONES[e.target.value as TranslationTone]}.`)}
              >
                {(Object.keys(TRANSLATION_TONES) as TranslationTone[]).map((t) => (
                  <option key={t} value={t}>
                    {TRANSLATION_TONES[t]}
                  </option>
                ))}
              </select>
            </label>
            <h4 className="pg-copilot-glossary-title">Glossary</h4>
            {data.glossary.length === 0 ? (
              <p className="pg-muted">No terms yet. Add product names to keep as they are, or the translation your team always uses.</p>
            ) : (
              <ul className="pg-copilot-glossary" aria-label="Glossary">
                {data.glossary.map((g) => (
                  <li key={g.id}>
                    <strong>{g.term}</strong>{" "}
                    <span className="pg-muted">
                      {g.keep
                        ? "kept as it is"
                        : Object.entries(g.translations)
                            .map(([l, t]) => `${languageName(l) || l}: ${t}`)
                            .join(", ")}
                    </span>
                    <button type="button" className="pg-wf-link" disabled={busy} aria-label={`Remove ${g.term}`} onClick={() => void save({ removeTerm: g.id }, `${g.term} removed from the glossary.`)}>
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="pg-copilot-term" role="group" aria-label="Add a term">
              <input aria-label="Term" placeholder="Term" maxLength={100} value={term.term} onChange={(e) => setTerm({ ...term, term: e.target.value })} />
              <select aria-label="How it's translated" value={term.keep ? "keep" : "translate"} onChange={(e) => setTerm({ ...term, keep: e.target.value === "keep" })}>
                <option value="keep">Keep as it is</option>
                <option value="translate">Translate as…</option>
              </select>
              {!term.keep && (
                <>
                  <select aria-label="Language" value={term.language} onChange={(e) => setTerm({ ...term, language: e.target.value })}>
                    {TEAMMATE_LANGUAGES.map((l) => (
                      <option key={l} value={l}>
                        {languageName(l) || l}
                      </option>
                    ))}
                  </select>
                  <input aria-label="Translation" placeholder="Translation" maxLength={100} value={term.translation} onChange={(e) => setTerm({ ...term, translation: e.target.value })} />
                </>
              )}
              <button
                type="button"
                className="pg-primary"
                disabled={busy || !term.term.trim() || (!term.keep && !term.translation.trim())}
                onClick={() =>
                  void save(
                    { addTerm: { term: term.term, keep: term.keep, translations: term.keep ? {} : { [term.language]: term.translation } } },
                    `${term.term.trim()} added to the glossary.`,
                  ).then((ok) => ok && setTerm({ ...term, term: "", translation: "" }))
                }
              >
                Add term
              </button>
            </div>
          </Card>
          <Card title="Teammates" description="Switch a capability off for one teammate. Teammates on limited seats don't have copilot.">
            <table className="pg-people-table pg-copilot-teammates">
              <thead>
                <tr>
                  <th scope="col">Teammate</th>
                  {data.capabilities.map((c) => (
                    <th key={c.id} scope="col">
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.teammates.map((t) => (
                  <tr key={t.id}>
                    <th scope="row">{t.name}</th>
                    {t.limited ? (
                      <td colSpan={data.capabilities.length} className="pg-muted">
                        Limited seat: no copilot
                      </td>
                    ) : (
                      data.capabilities.map((c) => (
                        <td key={c.id}>
                          <input
                            type="checkbox"
                            aria-label={`${c.label} for ${t.name}`}
                            disabled={busy || data.off.includes(c.id)}
                            title={data.off.includes(c.id) ? "Off for the whole workspace" : undefined}
                            checked={!data.off.includes(c.id) && !t.off.includes(c.id)}
                            onChange={(e) => void save({ teammateId: t.id, off: toggled(t.off, c.id, e.target.checked) }, `${c.label} ${e.target.checked ? "on" : "off"} for ${t.name}.`)}
                          />
                        </td>
                      ))
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </Frame>
  );
}

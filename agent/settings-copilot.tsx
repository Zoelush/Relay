import { useEffect, useState } from "react";
import { api } from "./api";
import { Card, Frame, message, type MenuState, type Page } from "./settings-ui";
import type { CopilotCapability } from "../lib/copilot";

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
  async function save(change: { off: CopilotCapability[]; teammateId?: string }, said: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setData(await api<Data>("copilot-settings", change));
      setNotice(said);
    } catch (e) {
      setError(message(e, "The change couldn't be saved."));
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

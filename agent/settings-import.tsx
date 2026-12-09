import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { Card, Frame, message, type MenuState, type Page } from "./settings-ui";

/**
 * Settings › Workspace › Import from Intercom (phase 17 I1; docs/IMPORT_STEP1.md), for
 * `workspace.manage`. Connect with an access token (it goes to the server once and never comes back;
 * the page shows only its last 4 characters), then start a dry run (nothing is written; it says
 * what would be) or an import. A run shows its stage and counts as it goes, can be paused, resumed
 * or cancelled, and ends with its conflicts and anything that didn't add up.
 */
type Count = { read: number; created: number; matched: number; already: number; skipped: number; conflicts: number };
type Run = {
  id: string;
  mode: "dry_run" | "import";
  status: "running" | "paused" | "cancelled" | "failed" | "succeeded";
  stage: string;
  counts: Record<string, Count>;
  report: {
    examples?: Record<string, { conflicts?: { id: string; why: string }[]; skipped?: { id: string; why: string }[] }>;
    renamed?: { model: string; from: string; to: string }[];
    discrepancies?: string[];
  };
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
};
type Data = {
  connection: null | { region: "us" | "eu" | "au"; tokenHint: string; appIdCode: string; appName: string; adminEmail: string; connectedAt: string };
  runs: Run[];
};
const KINDS: [string, string][] = [
  ["admin", "Teammates"],
  ["tag", "Tags"],
  ["contact_attribute", "Customer attributes"],
  ["company_attribute", "Company attributes"],
  // Phase 17 I2b.
  ["conversation_attribute", "Conversation attributes"],
  ["company", "Companies"],
  ["contact", "People"],
  // Phase 17 I2a.
  ["conversation", "Conversations"],
  ["part", "Messages, notes and changes"],
  ["attachment", "Files"],
  ["ticket_type", "Ticket types"],
  ["ticket", "Tickets"],
  // Phase 17 I3a.
  ["help_center", "Help centers"],
  ["collection", "Collections"],
  ["article", "Articles"],
  ["macro", "Macros"],
];
const STAGES: Record<string, string> = { admins: "teammates", tags: "tags", attributes: "attributes", companies: "companies", contacts: "people", conversations: "conversations", tickets: "tickets", help_centers: "the help center", articles: "articles", macros: "macros", done: "finishing" };
const STATUS: Record<Run["status"], string> = { running: "Running", paused: "Paused", cancelled: "Cancelled", failed: "Failed", succeeded: "Finished" };
const REGIONS = { us: "United States", eu: "Europe", au: "Australia" } as const;
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function RunCard({ run, busy, act }: { run: Run; busy: boolean; act: (p: Record<string, unknown>, done: string) => void }) {
  const title = `${run.mode === "dry_run" ? "Dry run" : "Import"} · ${STATUS[run.status]}`;
  const conflicts = KINDS.flatMap(([k, label]) => (run.report.examples?.[k]?.conflicts ?? []).map((c) => `${label}: ${c.id}: ${c.why}`));
  const skipped = KINDS.flatMap(([k, label]) => (run.report.examples?.[k]?.skipped ?? []).map((c) => `${label}: ${c.id}: ${c.why}`));
  return (
    <section className="pg-import-run" aria-label={title}>
      <h3>{title}</h3>
      <p className="pg-muted">
        Started {when(run.createdAt)}
        {run.status === "running" && ` · reading ${STAGES[run.stage] ?? run.stage}`}
        {run.finishedAt && ` · ended ${when(run.finishedAt)}`}
      </p>
      {run.error && (
        <p className="pg-attr-error" role="alert">
          {run.error}
        </p>
      )}
      <table className="pg-import-counts">
        <caption className="pg-visually-hidden">{`Counts for this ${run.mode === "dry_run" ? "dry run" : "import"}`}</caption>
        <thead>
          <tr>
            <th scope="col">What</th>
            <th scope="col">Read</th>
            <th scope="col">{run.mode === "dry_run" ? "Would add" : "Added"}</th>
            <th scope="col">Matched</th>
            <th scope="col">Already imported</th>
            <th scope="col">Skipped</th>
            <th scope="col">Conflicts</th>
          </tr>
        </thead>
        <tbody>
          {KINDS.filter(([k]) => run.counts[k]).map(([k, label]) => {
            const c = run.counts[k];
            return (
              <tr key={k}>
                <th scope="row">{label}</th>
                <td>{c.read}</td>
                <td>{c.created}</td>
                <td>{c.matched}</td>
                <td>{c.already}</td>
                <td>{c.skipped}</td>
                <td>{c.conflicts}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {run.status === "succeeded" && run.report.discrepancies && (
        <p role="status" className={run.report.discrepancies.length ? "pg-attr-error" : "pg-muted"}>
          {run.report.discrepancies.length ? `Didn't add up: ${run.report.discrepancies.join("; ")}.` : "Everything read is accounted for."}
        </p>
      )}
      {(conflicts.length > 0 || skipped.length > 0 || (run.report.renamed?.length ?? 0) > 0) && (
        <details>
          <summary>Conflicts, skips and renamed attributes (examples, by Intercom id)</summary>
          <ul>
            {conflicts.map((c) => (
              <li key={"c" + c}>{c}</li>
            ))}
            {skipped.map((c) => (
              <li key={"s" + c}>{c}</li>
            ))}
            {(run.report.renamed ?? []).map((r) => (
              <li key={"r" + r.model + r.from}>
                {r.model === "contact" ? "Customer" : "Company"} attribute “{r.from}” is called {r.to} in Relay.
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="pg-settings-buttons">
        {run.status === "running" && (
          <button type="button" disabled={busy} onClick={() => act({ action: "pause", runId: run.id }, "Paused. Resume to carry on where it stopped.")}>
            Pause
          </button>
        )}
        {run.status === "paused" && (
          <button type="button" disabled={busy} onClick={() => act({ action: "resume", runId: run.id }, "Resumed.")}>
            Resume
          </button>
        )}
        {(run.status === "running" || run.status === "paused") && (
          <button type="button" disabled={busy} onClick={() => act({ action: "cancel", runId: run.id }, "Cancelled. What was imported stays, and a new import skips it.")}>
            Cancel
          </button>
        )}
      </div>
    </section>
  );
}

export function ImportPage({ menu, page }: { menu: MenuState; page: Page }) {
  const [data, setData] = useState<Data | null>(null);
  const [region, setRegion] = useState<"us" | "eu" | "au">("us");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const load = useCallback(async () => {
    try {
      setData(await api<Data>("import"));
    } catch (e) {
      setError(message(e, "The import page couldn't be loaded."));
    }
  }, []);
  useEffect(() => {
    api<Data>("import")
      .then(setData)
      .catch((e) => setError(message(e, "The import page couldn't be loaded.")));
  }, []);
  // While a run is going, its counts are read every two seconds.
  const going = data?.runs.some((r) => r.status === "running") ?? false;
  useEffect(() => {
    if (!going) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [going, load]);
  const act = async (p: Record<string, unknown>, done: string) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api("import", p);
      if (p.action === "connect") setToken("");
      setNotice(done);
      await load();
    } catch (e) {
      setError(message(e, "That couldn't be done."));
    } finally {
      setBusy(false);
    }
  };
  const c = data?.connection;
  const active = data?.runs.some((r) => r.status === "running" || r.status === "paused") ?? false;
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
        <p className="pg-attr-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="pg-muted" role="status">
          {notice}
        </p>
      )}
      <Card
        title="Intercom"
        description="Bring your people, companies, tags, attributes, conversations, tickets, help center and macros from Intercom, each conversation with its replies, notes and files at their original times. An imported help center stays switched off until you turn it on. Nothing imported sends a message or sets off a workflow, and a second import skips what's already here."
      >
        {data && !c && (
          <form
            className="pg-objects-form"
            aria-label="Connect Intercom"
            onSubmit={(e) => {
              e.preventDefault();
              void act({ action: "connect", token, region }, "Connected.");
            }}
          >
            <label>
              <span>Where your Intercom workspace is hosted</span>
              <select value={region} onChange={(e) => setRegion(e.target.value as "us" | "eu" | "au")}>
                {Object.entries(REGIONS).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
            <label className="pg-objects-wide">
              <span>Access token</span>
              <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="From your Intercom app's Authentication page" />
            </label>
            <button type="submit" disabled={busy || !token.trim()}>
              Connect
            </button>
          </form>
        )}
        {c && (
          <div className="pg-import-connection">
            <p>
              Connected to <strong>{c.appName || c.appIdCode}</strong> ({REGIONS[c.region]}) as {c.adminEmail}, with the token ending {c.tokenHint.replace("…", "")}, on {when(c.connectedAt)}.
            </p>
            <div className="pg-settings-buttons">
              <button type="button" disabled={busy || active} onClick={() => void act({ action: "start", mode: "dry_run" }, "Dry run started: nothing will be written.")}>
                Start a dry run
              </button>
              <button type="button" className="pg-primary" disabled={busy || active} onClick={() => void act({ action: "start", mode: "import" }, "Import started.")}>
                Import
              </button>
              <button type="button" disabled={busy || active} onClick={() => void act({ action: "disconnect" }, "Disconnected: the token is gone.")}>
                Disconnect
              </button>
            </div>
          </div>
        )}
      </Card>
      {(data?.runs.length ?? 0) > 0 && (
        <Card title="Runs" description="The latest ten, newest first. Counts and examples are by Intercom id.">
          {data!.runs.map((r) => (
            <RunCard key={r.id} run={r} busy={busy} act={(p, done) => void act(p, done)} />
          ))}
        </Card>
      )}
    </Frame>
  );
}

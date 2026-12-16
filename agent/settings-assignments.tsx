/**
 * Settings › Inbox › Assignments › General (docs/SETTINGS_STEP6.md): the default assignee,
 * self-assign by replying and teammate presence, saved together. Shown while
 * `assignments_general_v1` is on.
 */
import { useState, type FormEvent } from "react";
import { api } from "./api";
import { UsersRound } from "lucide-react";
import { EmptyState } from "./empty";
import { Card, Field, message } from "./settings-ui";

export type AssignmentSettings = {
  defaultAssignee: { type: "team" | "teammate"; id: string } | null;
  assignOnReply: boolean;
  showPresence: boolean;
};
type Named = { id: string; name: string };

const choiceOf = (d: AssignmentSettings["defaultAssignee"]) => (d ? `${d.type}:${d.id}` : "");
const assigneeOf = (choice: string): AssignmentSettings["defaultAssignee"] => {
  if (!choice) return null;
  const [type, ...id] = choice.split(":");
  return { type: type as "team" | "teammate", id: id.join(":") };
};

export function AssignmentsGeneral({
  settings,
  teams,
  teammates,
  onSaved,
}: {
  settings: AssignmentSettings;
  teams: Named[];
  teammates: Named[];
  onSaved: (settings: AssignmentSettings) => void;
}) {
  const [form, setForm] = useState(settings);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dirty = JSON.stringify(form) !== JSON.stringify(settings);
  const set = (patch: Partial<AssignmentSettings>) => setForm((f) => ({ ...f, ...patch }));
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await api<{ settings: AssignmentSettings }>("assignment-settings", form);
      setForm(r.settings);
      onSaved(r.settings);
    } catch (err) {
      setError(message(err, "Assignment settings could not be saved."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="pg-settings-tabpanel" onSubmit={submit} aria-label="General assignment settings">
      <Card
        title="Default assignee"
        description="Where a new conversation goes when nothing else takes it. Workflows go first, and Zoe answers first when she's on: if she hands over without a team of her own, it goes here."
      >
        <Field label="Assign new conversations to" hint="A team inbox shares them out by its own assignment method.">
          {(id, hint) => (
            <select
              id={id}
              aria-describedby={hint}
              value={choiceOf(form.defaultAssignee)}
              onChange={(e) => set({ defaultAssignee: assigneeOf(e.target.value) })}
            >
              <option value="">Nobody: leave them unassigned</option>
              {teams.length > 0 && (
                <optgroup label="Team inboxes">
                  {teams.map((t) => (
                    <option key={t.id} value={`team:${t.id}`}>
                      {t.name}
                    </option>
                  ))}
                </optgroup>
              )}
              {teammates.length > 0 && (
                <optgroup label="Teammates">
                  {teammates.map((t) => (
                    <option key={t.id} value={`teammate:${t.id}`}>
                      {t.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          )}
        </Field>
        {teams.length === 0 && (
          <EmptyState compact icon={UsersRound} title="No team inboxes yet">
            Create one in Team inboxes to send new conversations there, or choose a teammate.
          </EmptyState>
        )}
      </Card>
      <Card
        title="Self-assign by replying"
        description="What happens when you reply to a conversation that's unassigned or only with a team inbox."
      >
        <div role="radiogroup" aria-label="Self-assign by replying">
          {(
            [
              [true, "Assign it to me", "The conversation becomes yours; its team inbox stays."],
              [false, "Keep it unassigned or with its team inbox", "Replying changes nothing about who has it."],
            ] as const
          ).map(([v, label, help]) => (
            <label key={String(v)} className="pg-settings-toggle">
              <input
                type="radio"
                name="assign-on-reply"
                checked={form.assignOnReply === v}
                onChange={() => set({ assignOnReply: v })}
              />
              <span>
                <strong>{label}</strong>
                <small className="pg-muted">{help}</small>
              </span>
            </label>
          ))}
        </div>
      </Card>
      <Card
        title="Teammate presence"
        description="See when another teammate is viewing or replying to the same conversation, so two people don't answer it at once."
      >
        <label className="pg-settings-check">
          <input
            type="checkbox"
            checked={form.showPresence}
            onChange={(e) => set({ showPresence: e.target.checked })}
          />
          Show teammate presence
        </label>
      </Card>
      {error && (
        <p role="alert" className="pg-attr-error">
          {error}
        </p>
      )}
      <footer className="pg-settings-actions">
        <button type="button" disabled={!dirty || busy} onClick={() => setForm(settings)}>
          Cancel
        </button>
        <button type="submit" className="pg-primary" disabled={!dirty || busy}>
          Save
        </button>
      </footer>
    </form>
  );
}

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Download, Plus, Trash2 } from "lucide-react";
import { api } from "./api";
import { message } from "./settings-ui";
import { SurveyForm } from "../messenger/survey";
import { language } from "../messenger/strings";
import { blankQuestion, checkAnswer, END, MAX_QUESTIONS, progress, questionProblems, SCALE, testsFor, type QuestionKind, type RuleTest, type SurveyAnswer, type SurveyQuestion, type SurveyRule } from "../lib/survey";
import type { OutboundDefinition } from "../lib/outbound";
import type { QuestionResult, SurveyResults } from "../server/outbound-surveys";

/**
 * Surveys in the outbound editor (phase 13 O6b; docs/OUTBOUND_STEP9.md): writing the questions and
 * where each answer goes, trying them, then the results on the survey's own page. "Try it" is the
 * messenger's own form with the server's own rules (`lib/survey.ts`), so it goes where a customer
 * would; nothing is kept. O6c (docs/OUTBOUND_STEP10.md): where it's asked, the messenger or email,
 * and then the email's own fields (`email`).
 */
const KINDS: Record<QuestionKind, string> = { rating: "Rating, 1 to 5", nps: "NPS, 0 to 10", choice: "Multiple choice", dropdown: "Dropdown", text: "Free text" };
const TESTS: Record<RuleTest, string> = { at_most: "is at most", at_least: "is at least", is: "is", answered: "is written", skipped: "is skipped" };
const newId = () => crypto.randomUUID().slice(0, 8);
const said = (q: SurveyQuestion, i: number) => `${i + 1}. ${q.text.trim() || "Untitled question"}`;

export function SurveyContent({
  def,
  teammates,
  byEmail,
  set,
  onChannel,
  email,
}: {
  def: OutboundDefinition;
  teammates: { id: string; name: string }[];
  /** Whether it can be asked by email here. */
  byEmail: boolean;
  set: (x: Partial<OutboundDefinition>) => void;
  onChannel: (channel: "messenger" | "email") => void;
  email: ReactNode;
}) {
  const c = def.content;
  const asEmail = c.channel === "email";
  const questions = c.questions ?? [];
  const content = (x: Partial<OutboundDefinition["content"]>) => set({ content: { ...c, ...x } });
  const put = (next: SurveyQuestion[]) => content({ questions: next });
  const change = (i: number, x: Partial<SurveyQuestion>) => put(questions.map((q, j) => (j === i ? { ...q, ...x } : q)));
  const move = (i: number, by: number) => {
    const next = [...questions];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    put(next);
  };
  return (
    <>
      {(byEmail || asEmail) && (
        <label className="pg-settings-field">
          <span className="pg-settings-label">Ask in</span>
          <select value={asEmail ? "email" : "messenger"} onChange={(e) => onChannel(e.target.value as "messenger" | "email")}>
            <option value="messenger">The messenger</option>
            <option value="email">An email</option>
          </select>
        </label>
      )}
      <label className="pg-settings-field">
        <span className="pg-settings-label">Survey title</span>
        <input maxLength={120} value={c.title ?? ""} onChange={(e) => content({ title: e.target.value })} />
      </label>
      <label className="pg-settings-field">
        <span className="pg-settings-label">From</span>
        <select value={c.senderId ?? ""} onChange={(e) => content({ senderId: e.target.value })}>
          {teammates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      {asEmail && email}
      {questions.map((q, i) => (
        <QuestionEditor key={q.id} q={q} i={i} questions={questions} onChange={(x) => change(i, x)} onMove={(by) => move(i, by)} onRemove={() => put(questions.filter((_, j) => j !== i))} />
      ))}
      {questions.length < MAX_QUESTIONS ? (
        <div className="pg-settings-row" role="group" aria-label="Add a question">
          {(Object.keys(KINDS) as QuestionKind[]).map((k) => (
            <button key={k} type="button" className="pg-zoe-secondary" onClick={() => put([...questions, blankQuestion(k, newId())])}>
              <Plus size={14} aria-hidden="true" /> {KINDS[k]}
            </button>
          ))}
        </div>
      ) : (
        <p className="pg-muted">{MAX_QUESTIONS} questions is the most a survey can ask.</p>
      )}
      <label className="pg-settings-field">
        <span className="pg-settings-label">At the end</span>
        <input maxLength={300} value={c.thanks ?? ""} onChange={(e) => content({ thanks: e.target.value })} />
      </label>
      <TryIt def={def} sender={teammates.find((t) => t.id === c.senderId)?.name ?? ""} />
      <p className="pg-muted">
        {asEmail
          ? def.delivery.mode === "close"
            ? "Sent an hour after a conversation by email with this brand closes, if it's still closed. The first answer becomes the conversation's rating, which the CSAT report counts. A reply goes back to that conversation and opens it again."
            : "Replies come to the inbox as a conversation."
          : def.delivery.mode === "close"
          ? "Shown in the messenger inside the conversation once it closes, for 7 days. The first answer becomes the conversation's rating, which the CSAT report counts."
          : "A small card above the launcher, one question at a time. It stays from page to page until they finish it or close it."}{" "}
        Each answer is kept as it&apos;s given, so unfinished surveys count too. Surveys can&apos;t be A/B tested yet.
      </p>
    </>
  );
}

function QuestionEditor({ q, i, questions, onChange, onMove, onRemove }: { q: SurveyQuestion; i: number; questions: SurveyQuestion[]; onChange: (x: Partial<SurveyQuestion>) => void; onMove: (by: number) => void; onRemove: () => void }) {
  const name = `Question ${i + 1}`;
  const later = questions.slice(i + 1);
  const tests = testsFor(q);
  const rule = (j: number, x: Partial<SurveyRule>) => onChange({ rules: q.rules.map((r, k) => (k === j ? { ...r, ...x } : r)) });
  /** A value the test can start with. */
  const start = (when: RuleTest): Pick<SurveyRule, "when" | "value"> => ({ when, value: when === "is" ? q.options?.[0]?.id : when === "at_most" ? (q.kind === "nps" ? 6 : 3) : when === "at_least" ? (q.kind === "nps" ? 9 : 4) : undefined });
  const required = (on: boolean) => onChange({ required: on, rules: on ? q.rules.filter((r) => r.when !== "skipped") : q.rules });
  return (
    <fieldset className="pg-survey-question" aria-label={name}>
      <div className="pg-survey-question-head">
        <strong>{name}</strong>
        <span className="pg-muted">{KINDS[q.kind]}</span>
        <button type="button" className="pg-wf-link" aria-label={`Move ${name.toLowerCase()} up`} disabled={!i} onClick={() => onMove(-1)}>
          <ArrowUp size={14} aria-hidden="true" />
        </button>
        <button type="button" className="pg-wf-link" aria-label={`Move ${name.toLowerCase()} down`} disabled={!later.length} onClick={() => onMove(1)}>
          <ArrowDown size={14} aria-hidden="true" />
        </button>
        <button type="button" className="pg-wf-link" aria-label={`Remove ${name.toLowerCase()}`} onClick={onRemove}>
          <Trash2 size={14} aria-hidden="true" />
        </button>
      </div>
      <input aria-label={`${name}: text`} placeholder="What do you want to ask?" maxLength={300} value={q.text} onChange={(e) => onChange({ text: e.target.value })} />
      {(q.kind === "rating" || q.kind === "nps") && (
        <div className="pg-settings-row">
          {(["low", "high"] as const).map((end) => (
            <label key={end} className="pg-settings-field">
              <span className="pg-settings-label">{SCALE[q.kind as "rating" | "nps"][end === "low" ? 0 : 1]} means (optional)</span>
              <input aria-label={`${name}: ${end} end`} maxLength={40} value={q[end] ?? ""} onChange={(e) => onChange({ [end]: e.target.value })} />
            </label>
          ))}
        </div>
      )}
      {q.options && (
        <div className="pg-survey-options" role="group" aria-label={`${name}: options`}>
          {q.options.map((o, j) => (
            <div key={o.id}>
              <input
                aria-label={`${name}: option ${j + 1}`}
                placeholder={`Option ${j + 1}`}
                maxLength={100}
                value={o.label}
                onChange={(e) => onChange({ options: q.options!.map((x) => (x.id === o.id ? { ...x, label: e.target.value } : x)) })}
              />
              <button
                type="button"
                className="pg-wf-link"
                aria-label={`${name}: remove option ${j + 1}`}
                disabled={q.options!.length <= 2}
                onClick={() => onChange({ options: q.options!.filter((x) => x.id !== o.id), rules: q.rules.filter((r) => r.when !== "is" || r.value !== o.id) })}
              >
                <Trash2 size={14} aria-hidden="true" />
              </button>
            </div>
          ))}
          <button type="button" className="pg-wf-link" disabled={q.options.length >= (q.kind === "choice" ? 10 : 50)} onClick={() => onChange({ options: [...q.options!, { id: newId(), label: "" }] })}>
            <Plus size={13} aria-hidden="true" /> Add an option
          </button>
        </div>
      )}
      <div className="pg-settings-row">
        <label className="pg-settings-toggle">
          <input type="checkbox" checked={!q.required} onChange={(e) => required(!e.target.checked)} /> Can be skipped
        </label>
        {q.kind === "choice" && (
          <label className="pg-settings-toggle">
            <input type="checkbox" checked={q.multiple === true} onChange={(e) => onChange({ multiple: e.target.checked })} /> Several can be chosen
          </label>
        )}
      </div>
      {q.rules.map((r, j) => {
        const label = `${name}, rule ${j + 1}`;
        const scale = r.when === "at_most" || r.when === "at_least" ? SCALE[q.kind as "rating" | "nps"] : null;
        return (
          <div key={j} className="pg-people-rule" role="group" aria-label={label}>
            <span>If the answer</span>
            <select aria-label={`${label}: when`} value={r.when} onChange={(e) => rule(j, start(e.target.value as RuleTest))}>
              {tests.map((t) => (
                <option key={t} value={t}>
                  {TESTS[t]}
                </option>
              ))}
            </select>
            {scale && (
              <select aria-label={`${label}: value`} value={String(r.value)} onChange={(e) => rule(j, { value: Number(e.target.value) })}>
                {Array.from({ length: scale[1] - scale[0] + 1 }, (_, n) => scale[0] + n).map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            )}
            {r.when === "is" && (
              <select aria-label={`${label}: value`} value={String(r.value)} onChange={(e) => rule(j, { value: e.target.value })}>
                {q.options!.map((o, n) => (
                  <option key={o.id} value={o.id}>
                    {o.label || `Option ${n + 1}`}
                  </option>
                ))}
              </select>
            )}
            <span>go to</span>
            {/* Its question was moved before this one, or removed: the rule stays, to be pointed somewhere again. */}
            <select aria-label={`${label}: go to`} value={r.goTo === END || later.some((x) => x.id === r.goTo) ? r.goTo : ""} onChange={(e) => rule(j, { goTo: e.target.value })}>
              {r.goTo !== END && !later.some((x) => x.id === r.goTo) && (
                <option value="" disabled>
                  Choose a later question…
                </option>
              )}
              {later.map((x, n) => (
                <option key={x.id} value={x.id}>
                  {said(x, i + 1 + n)}
                </option>
              ))}
              <option value={END}>The end</option>
            </select>
            <button type="button" className="pg-wf-link" aria-label={`Remove ${label.toLowerCase()}`} onClick={() => onChange({ rules: q.rules.filter((_, k) => k !== j) })}>
              <Trash2 size={14} aria-hidden="true" />
            </button>
          </div>
        );
      })}
      {(later.length > 0 || q.rules.length > 0) && (
        <p className="pg-muted">
          {q.rules.length ? "The first rule that fits decides. " : ""}Otherwise: {later.length ? "the next question" : "the end"}.{" "}
          {q.rules.length < 10 && (
            <button type="button" className="pg-wf-link" onClick={() => onChange({ rules: [...q.rules, { ...start(tests[0]), goTo: END }] })}>
              Add a rule
            </button>
          )}
        </p>
      )}
    </fieldset>
  );
}

/** The survey as a customer sees it, answered here and kept nowhere. */
function TryIt({ def, sender }: { def: OutboundDefinition; sender: string }) {
  const [answers, setAnswers] = useState<Map<string, SurveyAnswer> | null>(null);
  const questions = def.content.questions ?? [];
  const ready = !questionProblems(questions).length;
  const { strings: t } = language("en");
  if (!answers || !ready)
    return (
      <p>
        <button type="button" className="pg-zoe-secondary" disabled={!ready} onClick={() => setAnswers(new Map())}>
          Try it
        </button>{" "}
        {!ready && <span className="pg-muted">Finish writing the questions to try them.</span>}
      </p>
    );
  const { path, at } = progress(questions, answers);
  return (
    <section className="pg-survey-try" aria-label="Try it">
      <p className="pg-muted">
        <strong>{def.content.title || "Untitled"}</strong> · {sender}
      </p>
      <SurveyForm
        heading="h3"
        t={t}
        survey={{ entryId: "try", title: "", sender, thanks: def.content.thanks ?? "", conversationId: null, answered: path.length, question: at }}
        answer={async (id, value) => {
          const r = checkAnswer(questions.find((q) => q.id === id)!, value);
          if (!r.ok) throw new Error(r.problem);
          setAnswers(new Map(answers).set(id, r.answer));
        }}
      />
      <p>
        <button type="button" className="pg-wf-link" onClick={() => setAnswers(new Map())}>
          Start again
        </button>{" "}
        <button type="button" className="pg-wf-link" onClick={() => setAnswers(null)}>
          Close
        </button>
      </p>
    </section>
  );
}

const share = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);

/** Each question's answers, over every version, and the responses as CSV. */
export function SurveyResultsView({ id, results }: { id: string; results: SurveyResults }) {
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const r = await api<{ fileName: string; csv: string; rows: number; total: number }>("survey-export", { id });
      const a = document.createElement("a");
      // The mark at the start tells spreadsheets it's UTF-8.
      a.href = URL.createObjectURL(new Blob(["\ufeff" + r.csv], { type: "text/csv" }));
      a.download = r.fileName;
      a.click();
      URL.revokeObjectURL(a.href);
      setNotice(r.rows < r.total ? `The newest ${r.rows.toLocaleString("en")} of ${r.total.toLocaleString("en")} responses downloaded.` : `${r.rows} ${r.rows === 1 ? "response" : "responses"} downloaded.`);
    } catch (e) {
      setError(message(e, "The responses couldn't be exported."));
    } finally {
      setBusy(false);
    }
  };
  if (!results.started) return <p className="pg-muted">No answers yet.</p>;
  return (
    <>
      <div className="pg-settings-row">
        <button type="button" className="pg-zoe-secondary" disabled={busy} onClick={() => void download()}>
          <Download size={14} aria-hidden="true" /> {busy ? "Exporting…" : "Export CSV"}
        </button>
        {notice && (
          <span role="status" className="pg-muted">
            {notice}
          </span>
        )}
      </div>
      {error && (
        <p role="alert" className="pg-attr-error">
          {error}
        </p>
      )}
      <div className="pg-survey-results">
        {results.questions.map((q) => (
          <Result key={q.id} surveyId={id} q={q} />
        ))}
      </div>
    </>
  );
}

function Result({ surveyId, q }: { surveyId: string; q: QuestionResult }) {
  return (
    <section className="pg-survey-result" aria-label={q.text}>
      <h4>{q.text}</h4>
      <p className="pg-muted">
        {q.answered} {q.answered === 1 ? "answer" : "answers"}
        {q.skipped ? ` · ${q.skipped} skipped` : ""}
        {q.average !== null ? ` · ${q.average} on average` : ""}
        {q.removed ? " · no longer asked" : ""}
      </p>
      {q.nps !== null && (
        <p>
          <strong aria-label="NPS score">
            {q.nps > 0 ? "+" : ""}
            {q.nps}
          </strong>{" "}
          <span className="pg-muted">NPS: the share giving 9 or 10, less the share giving 0 to 6</span>
        </p>
      )}
      {q.counts.length > 0 && (
        <table>
          <tbody>
            {q.counts.map((c) => (
              <tr key={c.value}>
                <th scope="row">{c.label}</th>
                <td className="pg-survey-bar" aria-hidden="true">
                  {c.n > 0 && <span style={{ "--share": `${share(c.n, q.answered)}%` } as CSSProperties} />}
                </td>
                <td>
                  {c.n} ({share(c.n, q.answered)}%)
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {q.kind === "text" && q.answered > 0 && <Words surveyId={surveyId} questionId={q.id} total={q.answered} />}
    </section>
  );
}

type Word = { id: string; text: string; at: string; name: string; conversationId: string | null };
/** What people wrote, newest first; one about a conversation links to it. */
function Words({ surveyId, questionId, total }: { surveyId: string; questionId: string; total: number }) {
  const [list, setList] = useState<Word[]>([]);
  const [more, setMore] = useState<string | null>(null);
  const [error, setError] = useState("");
  const read = (before?: string) => api<{ answers: Word[]; more: string | null }>(`survey-words?${new URLSearchParams({ id: surveyId, question: questionId, ...(before ? { before } : {}) })}`);
  useEffect(() => {
    let active = true;
    read()
      .then((r) => {
        if (!active) return;
        setList(r.answers);
        setMore(r.more);
        setError("");
      })
      .catch((e) => active && setError(message(e, "The answers couldn't be loaded.")));
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surveyId, questionId, total]);
  return (
    <>
      <ul className="pg-survey-words">
        {list.map((w) => (
          <li key={w.id}>
            <p>{w.text}</p>
            <small className="pg-muted">
              {w.name || "Unnamed"} · {new Date(w.at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}
              {w.conversationId && (
                <>
                  {" · "}
                  <a href={`#conversation/${w.conversationId}`}>Conversation</a>
                </>
              )}
            </small>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="pg-attr-error">
          {error}
        </p>
      )}
      {more && (
        <button
          type="button"
          className="pg-wf-link"
          onClick={() =>
            void read(more)
              .then((r) => {
                setList((l) => [...l, ...r.answers]);
                setMore(r.more);
              })
              .catch((e) => setError(message(e, "The answers couldn't be loaded.")))
          }
        >
          Show more
        </button>
      )}
    </>
  );
}

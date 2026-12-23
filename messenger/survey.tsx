import { useEffect, useRef, useState, type FormEvent } from "react";
import type { SurveyAnswer } from "../lib/survey";
import { SCALE } from "../lib/survey";
import type { ShownSurvey } from "../server/outbound-surveys";
import type { Dictionary as Strings } from "./strings";
import "./survey.css";

/**
 * One question of a survey at a time (phase 13 O6b; docs/OUTBOUND_STEP9.md), for the card above the
 * launcher, a closed conversation, and the editor's "Try it". A rating, a score or a single choice
 * is answered by choosing it; the rest have Next. `answer` keeps it and says where they are now.
 *
 * It never takes focus by itself: only after an answer, when what was focused has gone, does focus
 * move to the next question (or the thank-you), so a keyboard or screen reader carries on there.
 */
export function SurveyForm({ survey, t, answer, heading = "h2" }: { survey: ShownSurvey; t: Strings; answer: (questionId: string, value: SurveyAnswer) => Promise<unknown>; heading?: "h2" | "h3" }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; reference: string } | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [words, setWords] = useState("");
  const q = survey.question;
  const at = q?.id ?? "";
  const [shown, setShown] = useState(at);
  if (shown !== at) {
    setShown(at);
    setChosen([]);
    setWords("");
    setError(null);
  }
  const title = useRef<HTMLHeadingElement>(null);
  const answered = useRef(false);
  useEffect(() => {
    if (!answered.current) return;
    answered.current = false;
    title.current?.focus();
  }, [at]);
  const send = async (value: SurveyAnswer) => {
    if (busy || !q) return;
    setBusy(true);
    setError(null);
    answered.current = true;
    try {
      await answer(q.id, value);
    } catch (e) {
      // What they chose stays, to try again.
      answered.current = false;
      setError({ message: (e as Error).message || t.error, reference: (e as { reference?: string }).reference ?? "" });
    } finally {
      setBusy(false);
    }
  };
  const Heading = heading;
  if (!q)
    return (
      <div className="survey" data-testid="survey-done">
        <Heading ref={title} tabIndex={-1} className="survey-thanks">
          {survey.thanks || t.surveyThanks}
        </Heading>
      </div>
    );
  const scale = q.kind === "rating" || q.kind === "nps" ? SCALE[q.kind] : null;
  const next = (e: FormEvent) => {
    e.preventDefault();
    if (q.kind === "text") void send(words.trim() || null);
    else if (q.kind === "dropdown") void send(chosen[0] ?? null);
    else void send(chosen.length ? chosen : null);
  };
  const empty = q.kind === "text" ? !words.trim() : !chosen.length;
  const byNext = q.kind === "text" || q.kind === "dropdown" || (q.kind === "choice" && q.multiple);
  return (
    <form className="survey" onSubmit={next} aria-busy={busy}>
      <Heading ref={title} tabIndex={-1} id={`survey-${survey.entryId}`} className="survey-question">
        {q.text}
      </Heading>
      {scale && (
        <>
          <div className="survey-scale" data-kind={q.kind} role="group" aria-labelledby={`survey-${survey.entryId}`}>
            {Array.from({ length: scale[1] - scale[0] + 1 }, (_, i) => scale[0] + i).map((n) => (
              <button
                key={n}
                type="button"
                disabled={busy}
                aria-label={[t.surveyOf.replace("{n}", String(n)).replace("{max}", String(scale[1])), n === scale[0] ? q.low : n === scale[1] ? q.high : ""].filter(Boolean).join(", ")}
                onClick={() => void send(n)}
              >
                {n}
              </button>
            ))}
          </div>
          {(q.low || q.high) && (
            <p className="survey-ends" aria-hidden="true">
              <span>{q.low}</span>
              <span>{q.high}</span>
            </p>
          )}
        </>
      )}
      {q.kind === "choice" && (
        <div className="survey-options" role="group" aria-labelledby={`survey-${survey.entryId}`}>
          {q.multiple && <p className="survey-hint">{t.surveyMany}</p>}
          {q.options!.map((o) =>
            q.multiple ? (
              <label key={o.id}>
                <input type="checkbox" checked={chosen.includes(o.id)} disabled={busy} onChange={(e) => setChosen((c) => (e.target.checked ? [...c, o.id] : c.filter((x) => x !== o.id)))} />
                <span>{o.label}</span>
              </label>
            ) : (
              <button key={o.id} type="button" disabled={busy} onClick={() => void send([o.id])}>
                {o.label}
              </button>
            ),
          )}
        </div>
      )}
      {q.kind === "dropdown" && (
        <select aria-labelledby={`survey-${survey.entryId}`} value={chosen[0] ?? ""} disabled={busy} onChange={(e) => setChosen(e.target.value ? [e.target.value] : [])}>
          <option value="">{t.surveyChoose}</option>
          {q.options!.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      )}
      {q.kind === "text" && <textarea aria-labelledby={`survey-${survey.entryId}`} rows={3} maxLength={2000} value={words} disabled={busy} onChange={(e) => setWords(e.target.value)} />}
      {error && (
        <p role="alert" className="survey-error">
          {error.message}
          {error.reference && <small>{` ${t.reference}: ${error.reference}`}</small>}
        </p>
      )}
      {(byNext || !q.required) && (
        <div className="survey-actions">
          {!q.required && (
            <button type="button" className="survey-skip" disabled={busy} onClick={() => void send(null)}>
              {t.surveySkip}
            </button>
          )}
          {byNext && (
            <button type="submit" className="survey-next" disabled={busy || empty}>
              {t.surveyNext}
            </button>
          )}
        </div>
      )}
    </form>
  );
}

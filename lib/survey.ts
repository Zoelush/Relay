/**
 * Surveys (phase 13, step O6b; docs/OUTBOUND_STEP9.md): what a question is, which answers it takes,
 * and which question comes next. The server, the messenger's preview and the editor share it.
 *
 * - **Five kinds:** `rating` (1 to 5), `nps` (0 to 10), `choice` (one or several options),
 *   `dropdown` (one option) and `text`.
 * - **Ids don't change:** answers are kept by the question's and the option's id, so results
 *   survive a reworded question.
 * - **Branching goes forward only:** a rule sends an answer to a LATER question or to the end, so a
 *   survey always finishes. The first rule that holds decides; with none, the next question.
 */
export const QUESTION_KINDS = ["rating", "nps", "choice", "dropdown", "text"] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];
export type SurveyOption = { id: string; label: string };
export type RuleTest = "at_most" | "at_least" | "is" | "answered" | "skipped";
/** `goTo` is a later question's id, or `end`. */
export type SurveyRule = { when: RuleTest; value?: number | string; goTo: string };
export type SurveyQuestion = {
  id: string;
  kind: QuestionKind;
  text: string;
  required: boolean;
  options?: SurveyOption[];
  /** `choice` only: several options can be chosen. */
  multiple?: boolean;
  /** `rating` and `nps`: what the two ends mean ("Very poor", "Excellent"). */
  low?: string;
  high?: string;
  rules: SurveyRule[];
};
/** A number, an option's id (dropdown), options' ids (choice), words, or null when it's skipped. */
export type SurveyAnswer = number | string | string[] | null;
export const END = "end";
export const MAX_QUESTIONS = 10;
export const MAX_TEXT = 2000;
export const SCALE: Record<"rating" | "nps", [number, number]> = { rating: [1, 5], nps: [0, 10] };
const ID = /^[a-z0-9-]{1,40}$/;
const OPTIONS = { choice: [2, 10], dropdown: [2, 50] } as const;

/** The tests a question's rules can use. "Skipped" is only for a question that can be. */
export function testsFor(q: Pick<SurveyQuestion, "kind" | "required">): RuleTest[] {
  const own: RuleTest[] = q.kind === "rating" || q.kind === "nps" ? ["at_most", "at_least"] : q.kind === "text" ? ["answered"] : ["is"];
  return q.required ? own : [...own, "skipped"];
}

export function blankQuestion(kind: QuestionKind, id: string): SurveyQuestion {
  const q: SurveyQuestion = { id, kind, text: "", required: kind !== "text", rules: [] };
  if (kind === "choice" || kind === "dropdown")
    q.options = [
      { id: "a", label: "" },
      { id: "b", label: "" },
    ];
  if (kind === "choice") q.multiple = false;
  if (kind === "rating" || kind === "nps") Object.assign(q, { low: "", high: "" });
  return q;
}

/** What's wrong with a survey's questions, in words (empty: nothing). */
export function questionProblems(raw: unknown): string[] {
  if (!Array.isArray(raw) || !raw.length) return ["Add a question."];
  if (raw.length > MAX_QUESTIONS) return [`Ask ${MAX_QUESTIONS} questions at most.`];
  const out: string[] = [];
  const questions = raw as SurveyQuestion[];
  const ids = questions.map((q) => q?.id);
  if (ids.some((id) => typeof id !== "string" || !ID.test(id) || id === END) || new Set(ids).size !== ids.length) return ["Each question needs its own id."];
  questions.forEach((q, i) => {
    const where = `Question ${i + 1}`;
    if (!(QUESTION_KINDS as readonly unknown[]).includes(q.kind)) return void out.push(`${where}: choose its type.`);
    if (typeof q.text !== "string" || !q.text.trim() || q.text.length > 300) out.push(`${where}: write it (300 characters at most).`);
    if (typeof q.required !== "boolean") out.push(`${where}: say whether it can be skipped.`);
    if (q.kind === "choice" || q.kind === "dropdown") {
      const [min, max] = OPTIONS[q.kind];
      if (!Array.isArray(q.options) || q.options.length < min || q.options.length > max) out.push(`${where}: give it ${min} to ${max} options.`);
      else {
        const labels = q.options.map((o) => (typeof o?.label === "string" ? o.label.trim() : ""));
        if (labels.some((l) => !l || l.length > 100)) out.push(`${where}: write each option (100 characters at most).`);
        else if (new Set(labels.map((l) => l.toLowerCase())).size !== labels.length) out.push(`${where}: two options are the same.`);
        if (q.options.some((o) => typeof o?.id !== "string" || !ID.test(o.id)) || new Set(q.options.map((o) => o.id)).size !== q.options.length) out.push(`${where}: each option needs its own id.`);
      }
    }
    if (q.kind === "rating" || q.kind === "nps")
      for (const x of [q.low, q.high]) if (x !== undefined && (typeof x !== "string" || x.length > 40)) out.push(`${where}: keep the scale's labels to 40 characters.`);
    if (!Array.isArray(q.rules) || q.rules.length > 10) return void out.push(`${where}: use 10 rules at most.`);
    q.rules.forEach((r, j) => {
      const rule = `${where}, rule ${j + 1}`;
      if (!r || !testsFor(q).includes(r.when)) return void out.push(`${rule}: choose when it applies.`);
      if (r.when === "at_most" || r.when === "at_least") {
        const [lo, hi] = SCALE[q.kind as "rating" | "nps"];
        if (!Number.isInteger(r.value) || Number(r.value) < lo || Number(r.value) > hi) out.push(`${rule}: a number from ${lo} to ${hi}.`);
      }
      if (r.when === "is" && !q.options?.some((o) => o.id === r.value)) out.push(`${rule}: choose an option.`);
      // Forward only: a survey can't loop.
      if (r.goTo !== END && ids.indexOf(r.goTo) <= i) out.push(`${rule}: go to a later question, or to the end.`);
    });
  });
  return out;
}

/** An answer as it's kept, or why it isn't one. An empty answer is a skip. */
export function checkAnswer(q: SurveyQuestion, raw: unknown): { ok: true; answer: SurveyAnswer } | { ok: false; problem: string } {
  const skip = raw === null || raw === undefined || (typeof raw === "string" && !raw.trim()) || (Array.isArray(raw) && !raw.length);
  if (skip) return q.required ? { ok: false, problem: "This question needs an answer." } : { ok: true, answer: null };
  const no = (problem: string) => ({ ok: false as const, problem });
  if (q.kind === "rating" || q.kind === "nps") {
    const [lo, hi] = SCALE[q.kind];
    return Number.isInteger(raw) && Number(raw) >= lo && Number(raw) <= hi ? { ok: true, answer: Number(raw) } : no(`Choose a number from ${lo} to ${hi}.`);
  }
  if (q.kind === "text") return typeof raw !== "string" ? no("Write your answer.") : raw.length > MAX_TEXT ? no(`Keep it to ${MAX_TEXT.toLocaleString("en")} characters.`) : { ok: true, answer: raw.trim() };
  const known = new Set((q.options ?? []).map((o) => o.id));
  if (q.kind === "dropdown") return typeof raw === "string" && known.has(raw) ? { ok: true, answer: raw } : no("Choose one of the options.");
  const chosen = Array.isArray(raw) ? [...new Set(raw)] : [raw];
  if (chosen.some((x) => typeof x !== "string" || !known.has(x))) return no("Choose from the options.");
  if (!q.multiple && chosen.length > 1) return no("Choose one of the options.");
  // Kept in the options' own order, whatever order they were ticked in.
  return { ok: true, answer: (q.options ?? []).map((o) => o.id).filter((id) => chosen.includes(id)) };
}

function holds(r: SurveyRule, answer: SurveyAnswer) {
  if (r.when === "skipped") return answer === null;
  if (answer === null) return false;
  if (r.when === "answered") return true;
  if (r.when === "is") return Array.isArray(answer) ? answer.includes(String(r.value)) : answer === r.value;
  return typeof answer === "number" && (r.when === "at_most" ? answer <= Number(r.value) : answer >= Number(r.value));
}

/** The question after this one for this answer, or null at the end. */
export function nextQuestion(questions: SurveyQuestion[], id: string, answer: SurveyAnswer): SurveyQuestion | null {
  const i = questions.findIndex((q) => q.id === id);
  if (i < 0) return null;
  const rule = questions[i].rules.find((r) => holds(r, answer));
  if (!rule) return questions[i + 1] ?? null;
  // Never backwards, whatever a stored version says.
  return rule.goTo === END ? null : (questions.find((q, j) => j > i && q.id === rule.goTo) ?? null);
}

/** Where someone is: the path their answers took, and the question they're on (null: finished). */
export function progress(questions: SurveyQuestion[], answers: Map<string, SurveyAnswer>): { path: string[]; at: SurveyQuestion | null } {
  const path: string[] = [];
  let at: SurveyQuestion | null = questions[0] ?? null;
  while (at && answers.has(at.id)) {
    path.push(at.id);
    at = nextQuestion(questions, at.id, answers.get(at.id)!);
  }
  return { path, at };
}

/** The NPS score, -100 to 100: the share of 9s and 10s less the share of 0s to 6s. Null with no answers. */
export function npsScore(counts: Record<string, number>): number | null {
  let n = 0,
    promoters = 0,
    detractors = 0;
  for (const [k, c] of Object.entries(counts)) {
    n += c;
    if (Number(k) >= 9) promoters += c;
    else if (Number(k) <= 6) detractors += c;
  }
  return n ? Math.round(((promoters - detractors) / n) * 100) : null;
}

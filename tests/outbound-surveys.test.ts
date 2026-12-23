import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { getIdentity, mergeVisitorIdentity, seedFoundation } from "../server/people";
import { command } from "../server/conversations";
import { exportDocument } from "../server/data-requests";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { erase, findSubject } from "../server/erasure";
import { setSubscription } from "../server/subscriptions";
import { answerSurvey, dismissSurvey, dueSurvey, surveyAfterClose, type ShownSurvey } from "../server/outbound-surveys";
import { blankDefinition, outboundProblems, type OutboundDefinition } from "../lib/outbound";
import { blankQuestion, checkAnswer, END, nextQuestion, npsScore, progress, questionProblems, testsFor, type SurveyAnswer, type SurveyQuestion } from "../lib/survey";
import { csvText, parseCsv } from "../lib/csv";

/**
 * Outbound surveys (phase 13, O6b; docs/OUTBOUND_STEP9.md): the questions' checks, the answers each
 * kind takes, every branch rule and that a survey only goes forward; then through the API and the
 * messenger's routes: off by default, the card through `admit`, one answer at a time, repeats and
 * strangers changing nothing, versions, dismissing, the results and the CSV; a survey after a close
 * and the rating it gives; a visitor who signs in, the data export, erasure and the rollback.
 */
const options = (...labels: string[]) => labels.map((label) => ({ id: label.toLowerCase(), label }));
const NPS: SurveyQuestion = { id: "nps", kind: "nps", text: "Would you recommend us?", required: true, low: "No", high: "Yes", rules: [{ when: "at_least", value: 9, goTo: "words" }] };
const WHY: SurveyQuestion = { id: "why", kind: "choice", text: "What should we improve?", required: true, multiple: true, options: options("Speed", "Price", "Support"), rules: [{ when: "is", value: "support", goTo: END }] };
const PLAN: SurveyQuestion = { id: "plan", kind: "dropdown", text: "Which plan are you on?", required: false, options: options("Free", "Pro"), rules: [{ when: "skipped", goTo: END }] };
const WORDS: SurveyQuestion = { id: "words", kind: "text", text: "Anything else?", required: false, rules: [] };
const FOUR = [NPS, WHY, PLAN, WORDS];
const RATE: SurveyQuestion = { id: "rate", kind: "rating", text: "How did we do?", required: true, rules: [{ when: "at_least", value: 4, goTo: END }] };

test("a survey's checks: its questions, its rules (forward only), and what doesn't apply", () => {
  const base = blankDefinition("survey", "owner");
  assert.deepEqual(outboundProblems(base), ["Write the survey's title (120 characters at most).", "Add a question.", "Choose its subscription type: every message has one."]);
  const ok: OutboundDefinition = { ...base, subscriptionTypeId: "tips", content: { ...base.content, title: "How are we doing?", questions: FOUR } };
  assert.deepEqual(outboundProblems(ok), []);
  const q = (x: Partial<SurveyQuestion>, from = NPS) => questionProblems([{ ...from, ...x }, WORDS]);
  assert.deepEqual(q({ text: " " }), ["Question 1: write it (300 characters at most)."]);
  assert.deepEqual(q({ kind: "stars" as never }), ["Question 1: choose its type."]);
  assert.deepEqual(q({ low: "x".repeat(41) }), ["Question 1: keep the scale's labels to 40 characters."]);
  assert.deepEqual(q({ options: options("One"), rules: [] }, WHY), ["Question 1: give it 2 to 10 options."]);
  assert.deepEqual(q({ options: options("One", "one "), rules: [] }, WHY).slice(0, 1), ["Question 1: two options are the same."]);
  assert.deepEqual(questionProblems(Array.from({ length: 11 }, (_, i) => ({ ...WORDS, id: "q" + i }))), ["Ask 10 questions at most."]);
  assert.deepEqual(questionProblems([WORDS, WORDS]), ["Each question needs its own id."]);
  // Rules: a test the question has, a value it can be, and always forward.
  assert.deepEqual(q({ rules: [{ when: "is", value: 9, goTo: END }] }), ["Question 1, rule 1: choose when it applies."]);
  assert.deepEqual(q({ rules: [{ when: "at_most", value: 11, goTo: END }] }), ["Question 1, rule 1: a number from 0 to 10."]);
  assert.deepEqual(q({ rules: [{ when: "is", value: "gone", goTo: END }] }, WHY), ["Question 1, rule 1: choose an option."]);
  assert.deepEqual(q({ rules: [{ when: "at_most", value: 6, goTo: "nps" }] }), ["Question 1, rule 1: go to a later question, or to the end."]);
  assert.deepEqual(questionProblems([WORDS, { ...NPS, rules: [{ when: "at_most", value: 6, goTo: "words" }] }]), ["Question 2, rule 1: go to a later question, or to the end."]);
  assert.deepEqual([testsFor(NPS), testsFor(WORDS), testsFor(PLAN)], [["at_most", "at_least"], ["answered", "skipped"], ["is", "skipped"]]);
  for (const kind of ["rating", "nps", "choice", "dropdown", "text"] as const) assert.equal(blankQuestion(kind, "x").kind, kind);
  // After a close: a rating first, no page rules, each conversation without a cap.
  const close: OutboundDefinition = { ...ok, delivery: { mode: "close" }, reentry: { mode: "every" }, content: { ...ok.content, questions: [RATE, WORDS] } };
  assert.deepEqual(outboundProblems(close), []);
  const first = "A survey after a conversation closes starts with a rating (1 to 5) that can't be skipped: it becomes the conversation's rating.";
  assert.deepEqual(outboundProblems({ ...close, content: { ...close.content, questions: FOUR } }), [first]);
  assert.deepEqual(outboundProblems({ ...close, content: { ...close.content, questions: [{ ...RATE, required: false }] } }), [first]);
  assert.deepEqual(outboundProblems({ ...close, audience: { ...close.audience, sendTime: [{ field: "device", op: "is", value: "mobile" }] } }), ["A survey after a conversation closes is shown in that conversation: page rules don't apply."]);
  assert.deepEqual(outboundProblems({ ...blankDefinition("banner", "owner"), content: { text: "Hi", position: "top", dismissible: true }, subscriptionTypeId: "tips", delivery: { mode: "close" } }), ["Choose how it's delivered."], "only surveys follow a close");
  assert.ok(outboundProblems({ ...ok, goal: { event: "paid", days: 7 }, test: { content: { ...ok.content, title: "B" }, expectedPercent: 10, minPoints: 5 } }).includes("Surveys can't be A/B tested yet."));
});

test("answers, branches, where someone is, the NPS score, and safe CSV cells", () => {
  const take = (q: SurveyQuestion, x: unknown) => {
    const r = checkAnswer(q, x);
    return r.ok ? r.answer : r.problem;
  };
  assert.deepEqual([0, 10].map((x) => take(NPS, x)), [0, 10]);
  for (const x of [-1, 11, 4.5, "7", [7]]) assert.equal(take(NPS, x), "Choose a number from 0 to 10.");
  assert.equal(take(RATE, 0), "Choose a number from 1 to 5.");
  assert.equal(take(NPS, null), "This question needs an answer.");
  assert.equal(take(WORDS, "  "), null);
  assert.equal(take(WORDS, " Great "), "Great");
  assert.equal(take(WORDS, "x".repeat(2001)), "Keep it to 2,000 characters.");
  assert.deepEqual(take(WHY, ["price", "speed", "price"]), ["speed", "price"], "in the options' order, once each");
  assert.equal(take(WHY, ["speed", "gone"]), "Choose from the options.");
  assert.equal(take({ ...WHY, multiple: false }, ["speed", "price"]), "Choose one of the options.");
  assert.equal(take(PLAN, "pro"), "pro");
  assert.equal(take(PLAN, "Pro"), "Choose one of the options.");

  const next = (id: string, a: SurveyAnswer) => nextQuestion(FOUR, id, a)?.id ?? END;
  assert.deepEqual([next("nps", 8), next("nps", 9)], ["why", "words"]);
  assert.deepEqual([next("why", ["speed"]), next("why", ["speed", "support"])], ["plan", END]);
  assert.deepEqual([next("plan", "pro"), next("plan", null)], ["words", END]);
  assert.equal(next("words", null), END);
  // The first rule that holds decides; a rule pointing back (an old version) never loops.
  const two = [{ ...NPS, rules: [{ when: "at_most" as const, value: 6, goTo: END }, { when: "at_most" as const, value: 8, goTo: "words" }] }, WHY, WORDS];
  assert.deepEqual([3, 7, 9].map((a) => nextQuestion(two, "nps", a)?.id ?? END), [END, "words", "why"]);
  assert.equal(nextQuestion([WORDS, { ...NPS, rules: [{ when: "at_least", value: 0, goTo: "words" }] }], "nps", 5), null);
  assert.deepEqual(progress(FOUR, new Map<string, SurveyAnswer>([["nps", 10], ["why", ["speed"]]])).path, ["nps"], "an answer off the path doesn't count");

  assert.equal(npsScore({ "10": 5, "8": 3, "2": 2 }), 30);
  assert.equal(npsScore({ "0": 1 }), -100);
  assert.equal(npsScore({}), null);
  assert.deepEqual(["=1+1", "@x", " +cmd", "-5", "7", "Fine"].map(csvText), ["'=1+1", "'@x", "' +cmd", "-5", "7", "Fine"]);
});

test("surveys: off by default, the card, answers one at a time, versions, results and CSV, after a close, one person, erasure, the rollback", async () => {
  const db = await testDatabase();
  const env: ApiEnvironment = {
    connect: db.connect,
    sessionSecret: "s".repeat(40),
    identityMaster: "m".repeat(40),
    bridgeSecret: "b".repeat(40),
    realtimeUrl: "wss://relay.test/realtime",
    storageTransport: "local-pglite",
  };
  const sql = <T = any>(w: string, q: string, values: unknown[] = []) => tenant(db.connect, w, async (x) => (await x.query<T>(q, values)).rows);
  const agent = async (path: string, data?: unknown, principal = "owner-a", workspace = "a") => {
    const response = await bridgeAgentRequest(
      new Request("https://app.test/api/agent/" + path, {
        method: data === undefined ? "GET" : "POST",
        headers: { origin: "https://app.test", "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }),
      }),
      principal,
      { RELAY_AGENT_INBOX_V1: "true", RELAY_STORAGE_AUTHORITY: "postgres", RELAY_API_ORIGIN: "https://relay.test", RELAY_WORKSPACE_ID: workspace, RELAY_BRIDGE_SECRET: env.bridgeSecret },
      (r) => handleApi(r, env),
    );
    return { status: response.status, body: (await response.json()) as any };
  };
  const page = { pageUrl: "https://shop.test/home", device: "desktop" as const, locale: "en" };
  const session = (identityId: string) => ({ identityId, brandId: "default" });
  const due = async (identityId: string, w = "a", offer = true) => (await tenant(db.connect, w, (q) => dueSurvey(q, w, session(identityId), page, offer)))[0] as ShownSurvey | undefined;
  const answer = (identityId: string, entryId: string, questionId: string, value: unknown, w = "a") => tenant(db.connect, w, (q) => answerSurvey(q, w, session(identityId), { entryId, questionId, answer: value }));
  const refused = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return { code: (e as { code?: string }).code, message: (e as Error).message };
    }
    assert.fail("expected a refusal");
  };
  // The messenger's own routes, as a visitor on the shop's site.
  const visitor = async (w: string) => {
    const boot = (await handleApi(
      new Request("https://relay.test/v1/messenger/boot", {
        method: "POST",
        headers: { origin: "https://shop.test", "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({ workspaceId: w, brandId: "default", deviceToken: crypto.randomUUID().replace(/-/g, ""), pageUrl: "https://shop.test" }),
      }),
      env,
    ).then((r) => r.json())) as any;
    return async (path: string, body?: unknown) => {
      const r = await handleApi(
        new Request("https://relay.test/v1/messenger/" + path, {
          method: body === undefined ? "GET" : "POST",
          headers: { origin: "https://shop.test", authorization: "Bearer " + boot.token, "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        env,
      );
      return { status: r.status, body: (await r.json()) as any };
    };
  };
  try {
    for (const w of ["a", "b"]) {
      await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: ["https://shop.test"], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('settings_v1','segments_v1','outbound_v1')");
    }
    await sql("a", "UPDATE teammates SET name='Owner Ann' WHERE id='owner'");
    await agent("subscription-settings", { action: "create", name: "Feedback", consent: "opt_out", channel: "in_app" });
    const TYPE = ((await agent("subscription-settings")).body.types as { id: string; name: string }[]).find((t) => t.name === "Feedback")!.id;
    await agent("outbound-settings", { capCount: 50, capDays: 1, quietStart: "00:00", quietEnd: "00:00", timezone: "UTC" });

    // Off by default.
    assert.equal((await sql("a", "SELECT enabled FROM workspace_features WHERE name='outbound_survey_v1'"))[0].enabled, false);
    assert.equal((await agent("outbound-message", { action: "create", type: "survey", title: "S" })).body.error.message, "Surveys are not enabled for this workspace.");
    await sql("a", "UPDATE workspace_features SET enabled=true WHERE name='outbound_survey_v1'");
    assert.equal((await agent("outbound")).body.choices.surveys, true);

    const person = (id: string, name: string) =>
      tenant(db.connect, "a", async (q) => {
        const i = await getIdentity(q, "a", "user", id, { name, email: id + "@example.com" });
        return { identityId: i.identityId, contactId: (await q.query<{ contact_id: string }>("SELECT contact_id FROM identity_contact_mappings WHERE workspace_id='a' AND identity_id=$1", [i.identityId])).rows[0].contact_id };
      });
    const ada = await person("ada", "Ada");
    const sam = await person("sam", "Sam");
    const lin = await person("lin", "=Lin");
    await tenant(db.connect, "a", (q) => setSubscription(q, "a", sam.contactId, TYPE, "opted_out", "preference_page", null));

    // Made and set live.
    const make = async (title: string, content: Partial<OutboundDefinition["content"]>, more: Partial<OutboundDefinition> = {}) => {
      const made = await agent("outbound-message", { action: "create", type: "survey", title });
      const id = made.body.message.id as string;
      const definition = { ...made.body.draft, subscriptionTypeId: TYPE, quietHours: false, delivery: { mode: "ongoing" }, ...more, content: { ...made.body.draft.content, title: "How are we doing?", ...content } };
      await agent("outbound-message", { action: "save", id, definition });
      const live = await agent("outbound-message", { action: "publish", id });
      assert.equal(live.status, 200, JSON.stringify(live.body));
      return { id, definition };
    };
    const s = await make("NPS", { questions: FOUR, thanks: "Thank you." });

    // The card: without its rules; nothing new while something else is opening; the opted-out aren't asked.
    assert.equal(await due(ada.identityId, "a", false), undefined);
    const card = (await due(ada.identityId))!;
    const bare: Partial<SurveyQuestion> = { ...NPS };
    delete bare.rules;
    assert.deepEqual(card, { entryId: card.entryId, title: "How are we doing?", sender: "Owner Ann", thanks: "Thank you.", conversationId: null, answered: 0, question: bare });
    assert.equal((await due(ada.identityId, "a", false))!.entryId, card.entryId, "already showing, it stays");
    assert.equal(await due(sam.identityId), undefined);

    // One answer at a time, along the path; a wrong one is refused in words and keeps nothing.
    assert.deepEqual(await refused(answer(ada.identityId, card.entryId, "nps", 11)), { code: "INVALID_ANSWER", message: "Choose a number from 0 to 10." });
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM survey_responses"))[0].n, 0);
    const one = (await answer(ada.identityId, card.entryId, "nps", 6)).survey;
    assert.deepEqual([one.answered, one.question!.id], [1, "why"]);
    // A repeat (its reply was lost) and an answer to another question change nothing.
    assert.equal((await answer(ada.identityId, card.entryId, "nps", 10)).survey.question!.id, "why");
    assert.equal((await answer(ada.identityId, card.entryId, "words", "Hi")).survey.question!.id, "why");
    assert.deepEqual(await sql("a", "SELECT number FROM survey_answers"), [{ number: 6 }]);
    // Two at once: one is kept.
    await Promise.all([answer(ada.identityId, card.entryId, "why", ["price", "speed"]), answer(ada.identityId, card.entryId, "why", ["speed"])]);
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM survey_answers WHERE question_id='why'"))[0].n, 1);
    // Somebody else's survey, or one that isn't, is a 404.
    assert.equal((await refused(answer(lin.identityId, card.entryId, "plan", "pro"))).code, "SURVEY_NOT_FOUND");
    assert.equal((await refused(tenant(db.connect, "a", (q) => dismissSurvey(q, "a", session(lin.identityId), card.entryId)))).code, "SURVEY_NOT_FOUND");
    assert.equal((await due(ada.identityId))!.question!.id, "plan", "it carries on where she was, on any page");

    // An edit while she's part-way: she stays on her version; a live question keeps its type.
    const edited = [{ ...NPS, text: "Would you tell a friend?" }, { ...WHY, options: options("Price", "Support") }, WORDS];
    await agent("outbound-message", { action: "save", id: s.id, definition: { ...s.definition, content: { ...s.definition.content, questions: [{ ...WORDS, id: "nps" }] } } });
    assert.deepEqual((await agent("outbound-message", { action: "publish", id: s.id })).body.error.message, "Question 1: its type can't change once it's been live. Remove it and add a new one.");
    await agent("outbound-message", { action: "save", id: s.id, definition: { ...s.definition, content: { ...s.definition.content, questions: edited } } });
    assert.equal((await agent("outbound-message", { action: "publish", id: s.id })).status, 200);
    assert.equal((await due(ada.identityId))!.question!.id, "plan");
    assert.equal((await answer(ada.identityId, card.entryId, "plan", null)).survey.question, null, "skipped: the end");
    assert.equal(await due(ada.identityId), undefined, "finished: not shown again");
    assert.ok((await sql("a", "SELECT completed_at FROM survey_responses"))[0].completed_at);

    // Lin, on the new version, says something a spreadsheet would run, then finishes.
    const linCard = (await due(lin.identityId))!;
    assert.equal(linCard.question!.text, "Would you tell a friend?");
    await answer(lin.identityId, linCard.entryId, "nps", 9);
    await answer(lin.identityId, linCard.entryId, "words", '=HYPERLINK("x"), "ok"');
    // A visitor, over the messenger's own routes: shown, one answer, then dismissed for good.
    const v = await visitor("a");
    const shownTo = (await v("due", { pageUrl: "https://shop.test/" })).body.surveys;
    assert.equal(shownTo.length, 0, "a visitor isn't in All users");
    await agent("outbound-message", { action: "save", id: s.id, definition: { ...s.definition, content: { ...s.definition.content, questions: edited }, audience: { ...s.definition.audience, segmentId: null } } });
    await agent("outbound-message", { action: "publish", id: s.id });
    const theirs = (await v("due", { pageUrl: "https://shop.test/" })).body.surveys[0];
    assert.equal((await v("survey-answer", { entryId: theirs.entryId, questionId: "nps" })).body.error.message, "This question needs an answer.");
    assert.equal((await v("survey-answer", { entryId: theirs.entryId, questionId: "nps", answer: 7 })).body.survey.question.id, "why");
    assert.equal((await (await visitor("b"))("survey-answer", { entryId: theirs.entryId, questionId: "why", answer: ["price"] })).status, 404, "another workspace");
    assert.equal((await v("survey-dismiss", { entryId: theirs.entryId })).status, 200);
    assert.deepEqual((await v("due", { pageUrl: "https://shop.test/" })).body.surveys, []);
    await v("survey-answer", { entryId: theirs.entryId, questionId: "why", answer: ["price"] });
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM survey_answers WHERE question_id='why'"))[0].n, 1, "nothing is kept after it's dismissed");

    // The results: every version's answers, in the latest words; a dropped question and option keep theirs.
    const results = (await agent("outbound-message?id=" + s.id)).body.stats.survey;
    assert.deepEqual([results.shown, results.started, results.completed, results.dismissed], [3, 3, 2, 1]);
    const by = Object.fromEntries(results.questions.map((x: any) => [x.id, x]));
    assert.deepEqual(results.questions.map((x: any) => [x.id, x.removed]), [["nps", false], ["why", false], ["words", false], ["plan", true]]);
    assert.deepEqual([by.nps.text, by.nps.answered, by.nps.nps], ["Would you tell a friend?", 3, 0], "one 9, one 7, one 6");
    const why = (await sql("a", "SELECT options FROM survey_answers WHERE question_id='why'"))[0].options as string[];
    assert.deepEqual(by.why.counts.filter((c: any) => c.n).map((c: any) => c.value).sort(), [...why].sort());
    assert.ok(by.why.counts.some((c: any) => c.label === "Speed"), "an option taken away keeps its name");
    assert.deepEqual([by.plan.answered, by.plan.skipped], [0, 1]);
    const words = (await agent(`survey-words?id=${s.id}&question=words`)).body;
    assert.ok(words.answers, JSON.stringify(words));
    assert.deepEqual([words.answers.map((x: any) => [x.name, x.text]), words.more], [[["=Lin", '=HYPERLINK("x"), "ok"']], null]);

    // The CSV: a row each, formulas made safe, audited; managers only, this workspace only.
    const file = (await agent("survey-export", { id: s.id })).body;
    const table = parseCsv(file.csv);
    assert.equal(file.fileName, "nps-responses.csv");
    assert.deepEqual(table[0], ["Started", "Finished", "Name", "Email", "Conversation", "Version", "Would you tell a friend?", "What should we improve?", "Anything else?", "Which plan are you on?"]);
    const linRow = table.find((r) => r[2] === "'=Lin")!;
    assert.deepEqual([linRow[3], linRow[5], linRow[6], linRow[8]], ["lin@example.com", "2", "9", `'=HYPERLINK("x"), "ok"`]);
    assert.deepEqual([file.rows, file.total], [3, 3]);
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM audit_events WHERE action='survey.exported'"))[0].n, 1);
    assert.equal((await agent("survey-export", { id: s.id }, "owner-b", "b")).status, 404);
    assert.equal((await agent(`survey-words?id=${s.id}&question=words`, undefined, "owner-b", "b")).status, 404);

    // Without personal data: the answers, but not whose.
    await sql("a", "DELETE FROM role_capabilities WHERE role_id='owner' AND capability='contacts.personal_data'");
    assert.deepEqual(parseCsv((await agent("survey-export", { id: s.id })).body.csv)[0].slice(0, 4), ["Started", "Finished", "Conversation", "Version"]);
    assert.equal((await agent(`survey-words?id=${s.id}&question=words`)).body.answers[0].name, "");
    await sql("a", "INSERT INTO role_capabilities(workspace_id,role_id,capability) VALUES('a','owner','contacts.personal_data')");

    // After a conversation closes. Not one nobody wrote in, nor an internal note's; not while it's open.
    const csat = await make("CSAT", { questions: [RATE, WORDS] }, { delivery: { mode: "close" }, reentry: { mode: "every" } });
    const ask = async (identityId: string, words: string) => ((await tenant(db.connect, "a", (q) => command(q, "a", { type: "contact", ...session(identityId) }, crypto.randomUUID(), { action: "start", text: words } as never))) as { conversationId: string }).conversationId;
    const act = async (conversationId: string, action: string) => assert.equal((await agent("command", { action, conversationId })).status, 200);
    const status = async (id: string) => (await sql("a", "SELECT status FROM conversations WHERE id=$1", [id]))[0].status as string;
    const after = async (identityId: string, id: string, now?: Date) => {
      const c = { id, status: await status(id) };
      return tenant(db.connect, "a", (q) => surveyAfterClose(q, "a", session(identityId), c, now));
    };
    const talk = await ask(ada.identityId, "My invoice is wrong");
    assert.equal(await after(ada.identityId, talk), null);
    await act(talk, "close");
    assert.equal((await sql("a", "SELECT status FROM outbound_entries WHERE occurrence=$1", ["close:" + talk]))[0].status, "pending", "asked when she opens it");
    assert.equal(await due(ada.identityId), undefined, "never the card");
    assert.equal(await after(lin.identityId, talk), null, "only whoever wrote in");
    assert.equal(await after(ada.identityId, talk, new Date(Date.now() + 8 * 86_400_000)), null, "for a week");
    const waiting = async () => (await agent("outbound-message?id=" + csat.id)).body.stats.survey.waiting;
    assert.equal(await waiting(), 1);
    await sql("a", "UPDATE outbound_entries SET due_at=due_at-interval '8 days' WHERE occurrence=$1", ["close:" + talk]);
    assert.equal(await waiting(), 0, "past its week, it isn't waiting any more");
    await sql("a", "UPDATE outbound_entries SET due_at=due_at+interval '8 days' WHERE occurrence=$1", ["close:" + talk]);
    const mine = (await after(ada.identityId, talk))!;
    assert.deepEqual([mine.conversationId, mine.question!.id], [talk, "rate"]);
    // Over the messenger's route, a stranger is refused, in this workspace or another.
    for (const w of ["a", "b"]) assert.equal((await (await visitor(w))("survey?conversation=" + talk)).status, 404, w);
    // Reopened, it waits; closed again, it's the same one.
    await act(talk, "reopen");
    assert.equal(await after(ada.identityId, talk), null);
    await act(talk, "close");
    assert.equal((await after(ada.identityId, talk))!.entryId, mine.entryId);
    // The first answer is the conversation's rating, once, from her; the rest stays with the survey.
    const rated = await answer(ada.identityId, mine.entryId, "rate", 2);
    assert.deepEqual([rated.rated, rated.survey.question!.id], [talk, "words"]);
    await answer(ada.identityId, mine.entryId, "rate", 5);
    assert.equal((await sql("a", "SELECT rating FROM conversations WHERE id=$1", [talk]))[0].rating, 2);
    assert.deepEqual((await sql("a", "SELECT author_type,data->>'value' AS value FROM conversation_parts WHERE conversation_id=$1 AND kind='rating'", [talk])).map((x: any) => x.value), ["2"]);
    assert.equal(await status(talk), "closed", "rating doesn't reopen it");
    await answer(ada.identityId, mine.entryId, "words", "Faster replies");
    assert.equal(await after(ada.identityId, talk), null);
    assert.equal((await agent(`survey-words?id=${csat.id}&question=words`)).body.answers[0].conversationId, talk);
    // Another conversation is asked about too; the opted-out aren't, and it says why.
    const again = await ask(ada.identityId, "Another thing");
    await act(again, "close");
    assert.equal((await after(ada.identityId, again))!.conversationId, again);
    const quiet = await ask(sam.identityId, "Hello");
    await act(quiet, "close");
    assert.equal(await after(sam.identityId, quiet), null);
    assert.equal((await sql("a", "SELECT reason FROM outbound_entries WHERE occurrence=$1", ["close:" + quiet]))[0].reason, "Not subscribed to Feedback.");

    // "Once": the latest conversation to close is the one asked about.
    await agent("outbound-message", { action: "archive", id: csat.id });
    await make("CSAT once", { questions: [RATE] }, { delivery: { mode: "close" }, reentry: { mode: "once" } });
    const first = await ask(lin.identityId, "One");
    await act(first, "close");
    const second = await ask(lin.identityId, "Two");
    await act(second, "close");
    assert.equal(await after(lin.identityId, first), null);
    const latest = (await after(lin.identityId, second))!;
    assert.equal(latest.conversationId, second);
    assert.equal((await answer(lin.identityId, latest.entryId, "rate", 5)).survey.question, null);
    const third = await ask(lin.identityId, "Three");
    await act(third, "close");
    assert.equal(await after(lin.identityId, third), null, "once is once");

    // Someone who answered as a visitor isn't asked again once they sign in, and it's in their export.
    const guest = await tenant(db.connect, "a", async (q) => (await getIdentity(q, "a", "anonymous", "device-1")).identityId);
    const guestCard = (await due(guest))!;
    await answer(guest, guestCard.entryId, "nps", 10);
    const mia = await person("mia", "Mia");
    await tenant(db.connect, "a", (q) => mergeVisitorIdentity(q, "a", guest, mia.contactId));
    assert.equal((await due(mia.identityId))!.entryId, guestCard.entryId, "she carries on with it");
    await answer(mia.identityId, guestCard.entryId, "words", "Lovely");
    assert.equal(await due(mia.identityId), undefined);
    const subject = async (contactId: string) => (await tenant(db.connect, "a", (q) => findSubject(q, "a", { contactId })))!;
    const who = await subject(mia.contactId);
    const mias = (await tenant(db.connect, "a", (q) => exportDocument(q, "a", who))).document.surveys;
    assert.deepEqual(mias.map((r) => [r.title, r.answers.map((x) => [x.question, x.answer])]), [["How are we doing?", [["Would you tell a friend?", 10], ["Anything else?", "Lovely"]]]]);

    // Erased: her answers go, and those about her conversations.
    const count = async (contactId: string) => (await sql("a", "SELECT count(*)::int AS n FROM survey_responses WHERE contact_id=$1", [contactId]))[0].n;
    assert.equal(await count(ada.contactId), 2);
    const adas = await subject(ada.contactId);
    await tenant(db.connect, "a", (q) => erase(q, "a", adas));
    assert.equal(await count(ada.contactId), 0);
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM survey_answers a WHERE NOT EXISTS (SELECT 1 FROM survey_responses r WHERE r.id=a.response_id)"))[0].n, 0);

    // The rollback: live surveys paused, waiting entries suppressed; responses and ratings stay.
    await act(await ask(mia.identityId, "Last"), "close");
    const kept = (await sql("a", "SELECT count(*)::int AS n FROM survey_responses"))[0].n;
    const rollback = readFileSync("db/rollback/0136_outbound_surveys.sql", "utf8");
    for (const statement of rollback.split(";").map((x) => x.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await sql("a", statement);
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM outbound_messages WHERE type='survey' AND state='live'"))[0].n, 0);
    assert.deepEqual(await sql("a", "SELECT DISTINCT e.reason FROM outbound_entries e JOIN outbound_messages m ON m.id=e.message_id WHERE m.type='survey' AND e.reason LIKE 'Surveys%'"), [{ reason: "Surveys were rolled back." }]);
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM survey_responses"))[0].n, kept);
    assert.equal((await sql("a", "SELECT rating FROM conversations WHERE id=$1", [second]))[0].rating, 5);
  } finally {
    await db.close();
  }
});

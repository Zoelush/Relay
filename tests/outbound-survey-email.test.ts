import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { getIdentity, seedFoundation } from "../server/people";
import { command } from "../server/conversations";
import { runJob, type Job } from "../server/jobs";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { runDelivery } from "../server/channels";
import { acceptEmail, receiveEmailJob, type EmailEnvironment } from "../server/email-in";
import { checkDomainJob, type EmailOutEnvironment } from "../server/email-out";
import { launchJob, outboundSweep } from "../server/outbound";
import { askedInEmail } from "../server/email-campaign";
import { composeCampaign } from "../server/email-compose";
import { dueSurvey } from "../server/outbound-surveys";
import { surveyPage } from "../server/survey-page";
import { blankDefinition, outboundProblems, sentBy, surveyEmailContent, type OutboundDefinition } from "../lib/outbound";
import { END, type SurveyQuestion } from "../lib/survey";
import type { RichDoc } from "../lib/rich-doc";
import { localAttachmentStorage } from "../scripts/local-storage";
import { localEmailProvider } from "../scripts/local-email";

/**
 * Surveys by email (phase 13, O6c; docs/OUTBOUND_STEP10.md): the checks, and each kind of first
 * question as its email shows it; then through the API: off by default, refused until the brand can
 * send, a test, the email, its links opened without keeping anything, answers one page at a time
 * without scripts, a repeat and a missing answer, languages, another workspace's and an old link;
 * one after a conversation by email closes, an hour later and only while it's closed, its rating
 * and its reply; a messenger conversation left alone; where it's asked fixed; the rollback.
 */
const DOMAIN = "inbound.relay.test";
const API = "https://api.relay.test";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const doc = (...paragraphs: unknown[][]): RichDoc => ({ type: "doc", content: paragraphs.map((content) => ({ type: "paragraph", content })) }) as RichDoc;
const text = (t: string) => ({ type: "text", text: t });
const variable = (name: string, fallback = "") => ({ type: "variable", attrs: { name, fallback } });
const options = (...labels: string[]) => labels.map((label) => ({ id: label.toLowerCase(), label }));
const NPS: SurveyQuestion = { id: "nps", kind: "nps", text: "Would you recommend us?", required: true, low: "No", high: "Yes", rules: [{ when: "at_least", value: 9, goTo: "words" }] };
const WHY: SurveyQuestion = { id: "why", kind: "choice", text: "What should we <improve>?", required: true, multiple: true, options: options("Speed", "Price"), rules: [] };
const PLAN: SurveyQuestion = { id: "plan", kind: "dropdown", text: "Which plan are you on?", required: false, options: options("Free", "Pro"), rules: [] };
const WORDS: SurveyQuestion = { id: "words", kind: "text", text: "Anything else?", required: false, rules: [] };
const RATE: SurveyQuestion = { id: "rate", kind: "rating", text: "How did we do?", required: true, low: "Poor", high: "Great", rules: [{ when: "at_least", value: 4, goTo: END }] };

test("a survey by email: its checks, and its first question in the email", () => {
  const base = blankDefinition("survey", "owner");
  assert.equal(sentBy(base), null);
  const ok: OutboundDefinition = { ...base, subscriptionTypeId: "news", content: { ...surveyEmailContent(base.content), title: "How are we doing?", subject: "One question", questions: [NPS, WORDS] } };
  assert.equal(sentBy(ok), "email");
  assert.deepEqual(outboundProblems(ok), [], "an introduction can be left out");
  const content = (c: Partial<OutboundDefinition["content"]>) => outboundProblems({ ...ok, content: { ...ok.content, ...c } });
  assert.deepEqual(content({ subject: " " }), ["Write the subject (200 characters at most)."]);
  assert.deepEqual(content({ brandId: "" }), ["Choose the brand it's sent for."]);
  assert.deepEqual(content({ senderId: "" }), ["Choose who it's from."], "said once");
  assert.deepEqual(content({ doc: doc([text("Hi "), variable("contact.first_name")]) }), ["Give “First name” a fallback, for people it isn't known for."]);
  assert.deepEqual(content({ channel: "sms" as never }), ["Choose where it's asked: the messenger or email."]);
  const page = { ...ok.audience, sendTime: [{ field: "device" as const, op: "is" as const, value: "mobile" as const }] };
  assert.deepEqual(outboundProblems({ ...ok, audience: page }), ["Page rules are for in-app messages: an email has none."]);
  const close: OutboundDefinition = { ...ok, delivery: { mode: "close" }, reentry: { mode: "every" }, content: { ...ok.content, questions: [RATE] } };
  assert.deepEqual(outboundProblems(close), []);
  assert.deepEqual(outboundProblems({ ...close, audience: page }), ["Page rules are for in-app messages: an email has none."]);
  assert.match(outboundProblems({ ...ok, delivery: { mode: "ongoing" }, reentry: { mode: "every" }, cap: { count: 1, days: 1 } }).join(), /goes once, or once a period/);

  const asked = (q: SurveyQuestion) => askedInEmail({ ...ok, content: { ...ok.content, questions: [q] } }, "https://r.test/s")!;
  assert.deepEqual([asked(NPS).kind, asked(NPS).choices.length, asked(NPS).choices[0], asked(NPS).choices[10].url], ["scale", 11, { label: "0", url: "https://r.test/s/0" }, "https://r.test/s/10"]);
  assert.deepEqual(asked(RATE).choices.map((c) => c.url.split("/").at(-1)), ["1", "2", "3", "4", "5"]);
  assert.deepEqual([asked(PLAN).kind, asked(PLAN).choices], ["options", [{ label: "Free", url: "https://r.test/s/0" }, { label: "Pro", url: "https://r.test/s/1" }]]);
  assert.deepEqual([asked({ ...WHY, multiple: false }).kind, asked(WHY).kind, asked(WORDS).kind], ["options", "page", "page"]);
  assert.equal(asked({ ...PLAN, options: Array.from({ length: 11 }, (_, i) => ({ id: "o" + i, label: "O" + i })) }).kind, "page", "a long list is answered on the page");
  const look = { template: "plain" as const, brand: "Acme", sender: "Ann", color: "#1d4ed8", logo: null };
  const footer = { postal: "1 Main St", reason: "Because.", unsubscribe: "https://r.test/u" };
  const mail = composeCampaign({ look, preheader: "", doc: { type: "doc", content: [] }, text: "", question: asked(NPS), footer, openUrl: null });
  assert.match(mail.text, /^Would you recommend us\?\n\n0 \(No\): https:\/\/r\.test\/s\/0\n1: /);
  assert.match(mail.text, /10 \(Yes\): https:\/\/r\.test\/s\/10\n\n--\nBecause\./);
  assert.equal(mail.html.match(/href="https:\/\/r\.test\/s\/\d+"/g)!.length, 11);
  assert.match(composeCampaign({ look, preheader: "", doc: doc([text("Hi")]), text: "Hi", question: asked(WHY), footer, openUrl: null }).html, /What should we &lt;improve&gt;\?/);
});

test("surveys by email: off by default, sent, opened, answered page by page; after a close; replies; the rollback", async () => {
  const db = await testDatabase();
  const storage = localAttachmentStorage().storage;
  const provider = localEmailProvider();
  const env: ApiEnvironment = {
    connect: db.connect,
    sessionSecret: "s".repeat(40),
    identityMaster: "m".repeat(40),
    bridgeSecret: "b".repeat(40),
    realtimeUrl: "wss://relay.test/realtime",
    storageTransport: "local-pglite",
    attachments: storage,
    emailDomain: DOMAIN,
    emailSending: { sendingDomain: DOMAIN, region: "eu-west-2" },
  };
  const emailIn: EmailEnvironment = { storage, domain: DOMAIN, trustedAuthServ: ["mx.cloudflare.net"] };
  const emailOut: EmailOutEnvironment = { sender: provider.sender, dns: provider.dns, storage, inboundDomain: DOMAIN, sendingDomain: DOMAIN, region: "eu-west-2", apiOrigin: API };
  const sql = <T = any>(w: string, q: string, values: unknown[] = []) => tenant(db.connect, w, async (x) => (await x.query<T>(q, values)).rows);
  const handlers = {
    "email.receive": (j: Job) => receiveEmailJob(db.connect, emailIn, j),
    "channel.deliver": (j: Job) => runDelivery(db.connect, { providers: { email: emailOut } }, j),
    "email.domain.check": (j: Job) => checkDomainJob(db.connect, emailOut, j),
    "outbound.launch": (j: Job) => launchJob(db.connect, j),
  };
  const drain = async (w = "a") => {
    for (let i = 0; i < 100; i++) {
      const job = (await sql<{ id: string }>(w, "SELECT id FROM jobs WHERE kind=ANY($1::text[]) AND state IN ('queued','running') ORDER BY created_at LIMIT 1", [Object.keys(handlers)]))[0];
      if (!job) return;
      await runJob(db.connect, w, job.id, handlers);
    }
  };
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
  const call = (path: string, method = "GET", body?: string) => handleApi(new Request(API + path, { method, ...(body === undefined ? {} : { body, headers: { "content-type": "application/x-www-form-urlencoded" } }) }), env);
  try {
    for (const w of ["a", "b"]) {
      await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: [], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('settings_v1','segments_v1','outbound_v1','outbound_survey_v1','outbound_email_v1','channels_v1','channel_email_v1')");
      assert.equal((await agent("email-settings", undefined, "owner-" + w, w)).status, 200);
      await sql(w, "UPDATE email_settings SET token='hello' WHERE brand_id='default'");
    }
    await sql("a", "UPDATE teammates SET name='Ann Owner' WHERE id='owner'");
    await agent("subscription-settings", { action: "create", name: "Feedback", consent: "opt_out", channel: "email" });
    await agent("subscription-settings", { action: "create", name: "Tips", consent: "opt_out", channel: "in_app" });
    const types = (await agent("subscription-settings")).body.types as { id: string; name: string }[];
    const FEEDBACK = types.find((t) => t.name === "Feedback")!.id;
    const TIPS = types.find((t) => t.name === "Tips")!.id;
    await agent("outbound-settings", { capCount: 50, capDays: 7, quietStart: "21:00", quietEnd: "08:00", timezone: "UTC" });
    const person = (id: string, name: string) => tenant(db.connect, "a", (q) => getIdentity(q, "a", "user", id, { name, email: id + "@example.com" }));
    const ada = await person("ada", "Ada Lovelace");
    await person("bea", "Bea");

    const make = async (title: string, content: Partial<OutboundDefinition["content"]>, more: Partial<OutboundDefinition> = {}) => {
      const made = (await agent("outbound-message", { action: "create", type: "survey", title })).body;
      const definition: OutboundDefinition = {
        ...made.draft,
        subscriptionTypeId: FEEDBACK,
        quietHours: false,
        audience: { segmentId: "all-users", rules: { match: "all", rules: [] }, sendTime: [] },
        ...more,
        content: { ...surveyEmailContent(made.draft.content), title: "How are we doing?", subject: "Would you recommend us?", ...content },
      };
      await agent("outbound-message", { action: "save", id: made.message.id, definition });
      return { id: made.message.id as string, definition };
    };
    const publish = async (id: string) => {
      const r = await agent("outbound-message", { action: "publish", id });
      return r.status === 200 ? "live" : (r.body.error.message as string);
    };

    // Off by default; then what stops it going live.
    assert.equal((await sql("a", "SELECT enabled FROM workspace_features WHERE name='outbound_survey_email_v1'"))[0].enabled, false);
    assert.equal((await agent("outbound")).body.choices.surveyEmail, false);
    const s = await make("NPS", { questions: [NPS, WHY, WORDS], doc: doc([text("Hi "), variable("contact.first_name", "there"), text(".")]), thanks: "Thank you, truly." });
    assert.equal(await publish(s.id), "Surveys by email are not enabled for this workspace.");
    await sql("a", "UPDATE workspace_features SET enabled=true WHERE name='outbound_survey_email_v1'");
    assert.equal((await agent("outbound")).body.choices.surveyEmail, true);
    assert.equal(await publish(s.id), "Relay has no support address to send from: add one in Settings › Email.");
    await agent("email-settings", { action: "save", brandId: "default", supportAddress: "help@acme.example" });
    await drain();
    provider.publishAll((await agent("email-settings")).body.brands[0].sending.domain.records);
    await agent("email-settings", { action: "check_domain", brandId: "default" });
    await drain();
    await agent("outbound-email", { action: "brand", brandId: "default", postalAddress: "1 Main St, Springfield", defaultTemplate: "plain" });
    await agent("outbound-message", { action: "save", id: s.id, definition: { ...s.definition, subscriptionTypeId: TIPS } });
    assert.equal(await publish(s.id), "A survey by email needs an email subscription type.");
    await agent("outbound-message", { action: "save", id: s.id, definition: { ...s.definition, content: { ...s.definition.content, doc: doc([variable("attribute.tier", "x")]) } } });
    assert.equal(await publish(s.id), "“tier” isn't an attribute any more: remove it from the introduction.");
    await agent("outbound-message", { action: "save", id: s.id, definition: s.definition });

    // A test, to the teammate: its links open a page that says it's one.
    await sql("a", "INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) VALUES('a','owner','owner@acme.example','x')");
    assert.deepEqual((await agent("outbound-message", { action: "test", id: s.id })).body, { sentTo: "owner@acme.example" });
    await drain();
    const testMail = await provider.read(provider.outbox.at(-1)!);
    assert.equal(testMail.subject, "[Test] Would you recommend us?");
    assert.match(testMail.html, /\/v1\/email\/s\/a\/test\/7"/);
    assert.match(await (await call("/v1/email/s/a/test/7")).text(), /This is a test email/);

    // Live, and sent as an email is; it isn't also shown in the messenger.
    const mailTo = async (address: string, subject: string) => {
      for (const m of [...provider.outbox].reverse()) {
        const read = await provider.read(m);
        if (read.to === address && read.subject === subject) return read;
      }
      return null;
    };
    // `ms` from now.
    const sweep = async (ms = 0) => {
      for (let i = 0; i < 2; i++) {
        await outboundSweep(db.connect, "a", new Date(Date.now() + ms));
        await drain();
      }
    };
    assert.equal(await publish(s.id), "live");
    await sweep();
    const mail = (await mailTo("ada@example.com", "Would you recommend us?"))!;
    assert.match(mail.text, new RegExp(`^Hi Ada\\.\\n\\nWould you recommend us\\?\\n\\n0 \\(No\\): ${API}/v1/email/s/a/[a-z0-9]{24}/0`));
    assert.match(mail.headers["list-unsubscribe"], /\/v1\/email\/u\/a\//);
    const tokenOf = (m: { replyTo: string }) => /\+c-([a-z0-9]{24})@/.exec(m.replyTo)![1];
    const token = tokenOf(mail);
    const link = `/v1/email/s/a/${token}`;
    const shownInApp = await tenant(db.connect, "a", (q) => dueSurvey(q, "a", { identityId: ada.identityId, brandId: "default" }, { pageUrl: "https://shop.test/", device: "desktop", locale: "en" }));
    assert.deepEqual(shownInApp, []);

    // A mail scanner opens every link: nothing is answered.
    const answers = async () => (await sql("a", "SELECT question_id,number,options,body FROM survey_answers ORDER BY answered_at,question_id")).map((r: any) => [r.question_id, r.number ?? r.options ?? r.body]);
    for (let n = 0; n <= 10; n++) assert.equal((await call(`${link}/${n}`)).status, 200);
    assert.deepEqual(await answers(), []);
    // Pressing 7 opens the page with 7 chosen; nothing on it runs, and nothing can frame it.
    const seven = await call(`${link}/7`);
    const page = await seven.text();
    assert.match(page, /name="a" value="7" aria-label="7 out of 10" checked required/);
    assert.equal(page.match(/ checked/g)!.length, 1);
    assert.match(page, /aria-label="0 out of 10, No"/);
    assert.doesNotMatch(page, /<script|name="skip"/);
    assert.match(seven.headers.get("content-security-policy")!, /default-src 'none'.*form-action 'self'; frame-ancestors 'none'/);
    assert.equal(seven.headers.get("cache-control"), "no-store");
    assert.doesNotMatch(await (await call(`${link}/99`)).text(), / checked/);

    // Next keeps it and goes on; a wrong or missing answer says so and keeps nothing.
    const send = (body: string) => call(link, "POST", body);
    const bad = await send("q=nps&a=11");
    assert.equal(bad.status, 400);
    assert.match(await bad.text(), /role="alert">Choose a number from 0 to 10\./);
    assert.match(await (await send("q=nps")).text(), /Please answer this question\./);
    const kept = await send("q=nps&a=7");
    assert.deepEqual([kept.status, kept.headers.get("location")], [303, link]);
    const second = await (await call(`${link}/3`)).text();
    assert.match(second, /What should we &#60;improve&#62;\?/);
    assert.match(second, /Choose all that apply/);
    assert.doesNotMatch(second, / checked/, "the email's choice was for the first question");
    // The back button, then Next again: the first answer stays.
    assert.equal((await send("q=nps&a=10")).status, 303);
    assert.match(await (await send("q=why")).text(), /Please answer this question\./);
    await send("q=why&a=price&a=speed");
    const last = await call(link);
    assert.match(await last.text(), /name="skip"[^>]*formnovalidate>Skip/);
    await send("q=words&a=Good%0D%0Awork&skip=");
    assert.deepEqual(await answers(), [["nps", 7], ["why", ["speed", "price"]], ["words", "Good\nwork"]]);
    assert.match(await (await call(`${link}/2`)).text(), /<h1>Thank you, truly\.<\/h1>/);
    assert.equal((await send("q=words&a=More")).status, 303);
    assert.equal((await answers()).length, 3);

    // The numbers, and who answered.
    const detail = (await agent(`outbound-message?id=${s.id}`)).body;
    assert.deepEqual([detail.stats.sent, detail.stats.seen, detail.stats.survey.started, detail.stats.survey.completed], [2, 1, 1, 1]);
    assert.ok(detail.entries.find((e: any) => e.name === "Ada Lovelace").repliedAt);

    // Another workspace's address, a made-up token, a reader in French, a link past its 30 days, an archived survey.
    const beas = tokenOf((await mailTo("bea@example.com", "Would you recommend us?"))!);
    assert.equal((await call(`/v1/email/s/b/${beas}/7`)).status, 404);
    assert.equal((await call(`/v1/email/s/b/${beas}`, "POST", "q=nps&a=7")).status, 404);
    assert.equal((await call(`/v1/email/s/a/${"x".repeat(24)}`)).status, 404);
    const open = async (n: number | null, at = new Date(), language = "") => {
      const { response } = await surveyPage(db.connect, "a", beas, n, new Request(API, { headers: { "accept-language": language } }), API, at);
      return { status: response.status, body: await response.text() };
    };
    const french = (await open(null, new Date(), "fr-CA,fr;q=0.9,en;q=0.5")).body;
    assert.match(french, /<html lang="fr" dir="ltr"/);
    assert.match(french, />Suivant<\/button>/);
    assert.match((await open(null, new Date(), "ar")).body, /<html lang="ar" dir="rtl"/);
    assert.match((await open(null, new Date(), '"><script>')).body, /<html lang="en" dir="ltr"/);
    assert.equal((await open(7, new Date(Date.now() + 29 * DAY))).status, 200);
    const old = await open(7, new Date(Date.now() + 31 * DAY));
    assert.equal(old.status, 410);
    assert.match(old.body, /This survey has closed\./);
    // Where it's asked is fixed once it's been live.
    const moved = { ...s.definition, subscriptionTypeId: TIPS, content: { ...s.definition.content, channel: "messenger" } };
    await agent("outbound-message", { action: "save", id: s.id, definition: moved });
    assert.equal(await publish(s.id), "Where it's asked can't change once it's been live. Make a new survey for the other.");
    await agent("outbound-message", { action: "archive", id: s.id });
    assert.equal((await open(7)).status, 410);
    assert.equal((await call(`/v1/email/s/a/${beas}`, "POST", "q=nps&a=7")).status, 410);
    assert.equal((await answers()).length, 3);
    assert.match(await (await call(link)).text(), /Thank you, truly/, "whoever finished still sees so");

    // After a conversation by email closes.
    const csat = await make("CSAT", { title: "How did we do?", subject: "How did we do?", questions: [RATE, WORDS] }, { delivery: { mode: "close" }, reentry: { mode: "every" }, audience: { segmentId: null, rules: { match: "all", rules: [] }, sendTime: [] } });
    assert.equal(await publish(csat.id), "live");
    const receive = async (id: string, from: string, words: string, to = `a+hello@${DOMAIN}`, ...headers: string[]) => {
      const raw = new TextEncoder().encode([`From: ${from}`, `To: ${to}`, `Subject: ${id}`, `Message-ID: <${id}@example.com>`, ...headers, "Date: Fri, 18 Dec 2026 10:00:00 +0000", "Content-Type: text/plain; charset=utf-8", "", words, ""].join("\r\n"));
      assert.equal((await acceptEmail(db.connect, emailIn, { raw, to, from })).accepted, true);
      await drain();
      return (await sql("a", "SELECT conversation_id FROM conversation_parts WHERE kind='customer_message' AND body=$1", [words]))[0].conversation_id as string;
    };
    const act = (conversationId: string, action: string) => tenant(db.connect, "a", (q) => command(q, "a", { type: "teammate", principal: "owner-a" }, crypto.randomUUID(), { action, conversationId } as never));
    // Cleo writes from an address Relay hasn't seen: that's where it goes.
    const c1 = await receive("one", "cleo@else.example", "My export fails");
    await act(c1, "close");
    const waiting = async (conversationId: string) => (await sql("a", "SELECT status,due_at FROM outbound_entries WHERE occurrence=$1", ["close:" + conversationId]))[0];
    assert.equal((await waiting(c1)).status, "pending");
    await sweep(HOUR - 60_000);
    assert.equal(await mailTo("cleo@else.example", "How did we do?"), null, "not within the hour");
    // Reopened: not asked, however long it stays open. Closed again: an hour from then.
    await act(c1, "reopen");
    await sweep(3 * HOUR);
    assert.equal((await waiting(c1)).status, "pending");
    await act(c1, "close");
    await sweep(HOUR + 60_000);
    const ask = (await mailTo("cleo@else.example", "How did we do?"))!;
    assert.match(ask.text, /How did we do\?\n\n1 \(Poor\): /);
    // Her rating is the conversation's, as hers.
    const theirs = `/v1/email/s/a/${tokenOf(ask)}`;
    assert.equal((await call(theirs, "POST", "q=rate&a=2")).status, 303);
    assert.deepEqual(await sql("a", "SELECT rating,status FROM conversations WHERE id=$1", [c1]), [{ rating: 2, status: "closed" }]);
    assert.deepEqual(await sql("a", "SELECT author_type,data->>'value' AS value FROM conversation_parts WHERE conversation_id=$1 AND kind='rating'", [c1]), [{ author_type: "contact", value: "2" }]);
    assert.deepEqual(await sql("a", "SELECT conversation_id FROM survey_responses WHERE message_id=$1", [csat.id]), [{ conversation_id: c1 }]);
    // A reply goes back to that conversation and opens it; no new one is made.
    const before = (await sql("a", "SELECT count(*)::int AS n FROM conversations"))[0].n;
    assert.equal(await receive("re-one", "cleo@else.example", "It still fails", ask.replyTo), c1);
    assert.deepEqual([(await sql("a", "SELECT status FROM conversations WHERE id=$1", [c1]))[0].status, (await sql("a", "SELECT count(*)::int AS n FROM conversations"))[0].n], ["open", before]);
    // Closed again: this conversation was asked about already.
    const sentNow = provider.outbox.length;
    await act(c1, "close");
    await sweep(2 * HOUR);
    assert.equal(provider.outbox.length, sentNow);
    // Waited too long to ask (over a cap for a week, say): it isn't sent.
    const c2 = await receive("two", "dan@else.example", "A question");
    await act(c2, "close");
    await sweep(8 * DAY);
    assert.equal((await waiting(c2)).status, "pending");
    assert.equal(await mailTo("dan@else.example", "How did we do?"), null);
    // A newsletter that became a conversation isn't asked about.
    const list = await receive("news", "news@list.example", "This week in exports", undefined, "List-Id: <weekly.list.example>");
    await act(list, "close");
    assert.equal(await waiting(list), undefined);
    // A messenger conversation isn't asked about by email.
    const chat = (await tenant(db.connect, "a", (q) => command(q, "a", { type: "contact", identityId: ada.identityId, brandId: "default" }, crypto.randomUUID(), { action: "start", text: "Hello" } as never))) as { conversationId: string };
    await act(chat.conversationId, "close");
    assert.equal(await waiting(chat.conversationId), undefined);

    // A reply to a survey that isn't about a conversation starts one, with what was asked.
    const intro = await make("Again", { questions: [WORDS], subject: "A word?", doc: null });
    assert.equal(await publish(intro.id), "live");
    await sweep();
    const word = (await mailTo("ada@example.com", "A word?"))!;
    assert.match(word.text, new RegExp(`^Anything else\\?\\n\\nAnswer: ${API}/v1/email/s/a/`));
    const c3 = await receive("re-word", "Ada Lovelace <ada@example.com>", "I'd rather write", word.replyTo);
    assert.deepEqual((await sql("a", "SELECT kind,body FROM conversation_parts WHERE conversation_id=$1 AND kind IN ('teammate_reply','customer_message') ORDER BY seq", [c3])).map((p: any) => [p.kind, p.body]), [["teammate_reply", "Anything else?"], ["customer_message", "I'd rather write"]]);
    assert.equal((await agent(`outbound-message?id=${intro.id}`)).body.stats.survey.started, 0, "a reply isn't an answer");

    // The rollback: live ones paused, what's waiting suppressed or failed; answers and ratings stay.
    await sql("a", "UPDATE channel_deliveries SET status='queued' WHERE id=(SELECT d.id FROM channel_deliveries d JOIN outbound_entries e ON e.id=d.outbound_entry_id WHERE e.message_id=$1 LIMIT 1)", [intro.id]);
    const rollback = readFileSync("db/rollback/0137_outbound_survey_email.sql", "utf8").replace(/^\s*--.*$/gm, "");
    for (const statement of rollback.split(";").map((x) => x.trim()).filter(Boolean)) await sql("a", statement);
    assert.deepEqual(await sql("a", "SELECT DISTINCT state FROM outbound_messages WHERE id=ANY($1)", [[csat.id, intro.id]]), [{ state: "paused" }]);
    assert.deepEqual(await sql("a", "SELECT status,reason FROM outbound_entries WHERE occurrence=$1", ["close:" + c2]), [{ status: "suppressed", reason: "Surveys by email were rolled back." }]);
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM channel_deliveries WHERE error='Surveys by email were rolled back.'"))[0].n, 1);
    assert.equal((await sql("a", "SELECT rating FROM conversations WHERE id=$1", [c1]))[0].rating, 2);
  } finally {
    await db.close();
  }
});

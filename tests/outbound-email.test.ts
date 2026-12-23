import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { setContactAttributes } from "../server/contact-attributes";
import { getIdentity, seedFoundation } from "../server/people";
import { runJob, type Job } from "../server/jobs";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { deliveryReport, runDelivery } from "../server/channels";
import { acceptEmail, receiveEmailJob, type EmailEnvironment } from "../server/email-in";
import { checkDomainJob, type EmailOutEnvironment } from "../server/email-out";
import { launchJob, outboundSweep } from "../server/outbound";
import { campaignText, personalise, prepareCampaign, untracked } from "../server/email-campaign";
import { composeCampaign } from "../server/email-compose";
import { effectiveSubscriptions, setSubscription } from "../server/subscriptions";
import { blankDefinition, emailLinksOf, outboundProblems, type OutboundDefinition } from "../lib/outbound";
import { normalizeDoc, type RichDoc } from "../lib/rich-doc";
import { localAttachmentStorage } from "../scripts/local-storage";
import { localEmailProvider } from "../scripts/local-email";

/**
 * Outbound email campaigns (phase 13, O4a; docs/OUTBOUND_STEP4.md): an email's checks, its
 * placeholders, links and plain text, the templates; then through the API: off by default, refused
 * until its brand can send (a proven domain and a postal address), a test send to the teammate,
 * the launch through `admit` and `mayDeliver` (an opted-out person gets nothing), the one-click
 * unsubscribe headers, opens, clicks, unsubscribing, a reply that becomes a conversation starting
 * with the email, a bounce, the numbers, another workspace refused, and the rollback.
 */
const DOMAIN = "inbound.relay.test";
const API = "https://api.relay.test";
const doc = (...paragraphs: unknown[][]): RichDoc => ({ type: "doc", content: paragraphs.map((content) => ({ type: "paragraph", content })) }) as RichDoc;
const text = (t: string, href?: string) => ({ type: "text", text: t, ...(href ? { marks: [{ type: "link", attrs: { href } }] } : {}) });
const variable = (name: string, fallback = "") => ({ type: "variable", attrs: { name, fallback } });

test("an email's checks, placeholders, links, plain text and templates", () => {
  const base = blankDefinition("email", "owner");
  const body = doc([text("Hi "), variable("contact.first_name", "there"), text(", your "), variable("attribute.plan", "free"), text(" plan.")], [text("Read the guide", "https://acme.example/guide"), text(" or "), text("our blog", "https://blog.partner.example/post")]);
  const ok: OutboundDefinition = { ...base, subscriptionTypeId: "news", content: { ...base.content, subject: "What's new", doc: body, text: "" } };
  assert.deepEqual(outboundProblems(ok), []);
  const content = (c: Partial<OutboundDefinition["content"]>) => outboundProblems({ ...ok, content: { ...ok.content, ...c } });
  assert.deepEqual(content({ subject: "" }), ["Write the subject (200 characters at most)."]);
  assert.deepEqual(content({ doc: null }), ["Write the email."]);
  assert.deepEqual(content({ doc: doc([text("Hi "), variable("contact.first_name")]) }), ["Give “First name” a fallback, for people it isn't known for."]);
  assert.deepEqual(content({ doc: doc([text("From "), variable("teammate.name")]) }), [], "the sender and brand are always known");
  assert.deepEqual(content({ doc: doc([variable("conversation.title", "x")]) }), ["The email's text: Use a supported variable."]);
  const image = { type: "image", attrs: { attachmentId: "00000000-0000-4000-8000-000000000000" } } as RichDoc["content"][number];
  assert.deepEqual(content({ doc: { type: "doc", content: [...doc([text("See:")]).content, image] } }), ["Emails can't hold images yet: link to them instead."]);
  assert.deepEqual(content({ template: "fancy" as "plain" }), ["Choose its template."]);
  assert.deepEqual(outboundProblems({ ...ok, audience: { ...ok.audience, sendTime: [{ field: "device", op: "is", value: "mobile" }] } }), ["Page rules are for in-app messages: an email has none."]);
  assert.deepEqual(outboundProblems({ ...ok, delivery: { mode: "ongoing" }, reentry: { mode: "every" }, cap: { count: 1, days: 1 } }), ["An ongoing email goes once, or once a period."]);

  // Filled as plain text (never formatting); an attribute's value, or the fallback; links given in order.
  const filled = personalise(normalizeDoc(body, { variables: "email" }), { "contact.first_name": "Ada", "attribute.plan": "<b>pro</b>" }, (href, i) =>
    untracked(href, ["partner.example"]) ? href : `${API}/c/${i}`,
  );
  assert.equal(campaignText(filled), `Hi Ada, your <b>pro</b> plan.\n\nRead the guide (${API}/c/0) or our blog (https://blog.partner.example/post)`);
  assert.deepEqual(emailLinksOf(filled), [`${API}/c/0`, "https://blog.partner.example/post"]);
  assert.equal(untracked("mailto:help@acme.example", []), true);
  assert.equal(untracked("https://notpartner.example", ["partner.example"]), false, "a subdomain, not a suffix");

  const look = { brand: "Acme", sender: "Grace Hopper", color: "#1d4ed8", logo: null };
  const footer = { postal: "1 Main St, Springfield", reason: "You get this because you're subscribed to News from Acme.", unsubscribe: `${API}/u` };
  const company = composeCampaign({ look: { ...look, template: "company" }, preheader: "A look ahead", doc: filled, text: "x", footer, openUrl: `${API}/o` });
  assert.match(company.html, /background:#1d4ed8/);
  assert.match(company.html, /<strong[^>]*>Acme<\/strong>/);
  assert.match(company.html, /display:none[^"]*"[^>]*>A look ahead</, "the preheader, hidden");
  assert.match(company.html, /&lt;b&gt;pro&lt;\/b&gt;/, "a value is text, never HTML");
  assert.match(company.html, new RegExp(`src="${API}/o"`));
  assert.match(company.html, /Acme, 1 Main St, Springfield/);
  assert.match(company.text, /Unsubscribe or choose what you get: https:\/\/api\.relay\.test\/u\nAcme, 1 Main St, Springfield$/);
  const personal = composeCampaign({ look: { ...look, template: "personal" }, preheader: "", doc: filled, text: "x", footer, openUrl: null });
  assert.match(personal.html, /<strong>Grace Hopper<\/strong>/);
  assert.doesNotMatch(personal.html, /width="1"/, "a test send has no open image");
  const plain = composeCampaign({ look: { ...look, template: "plain" }, preheader: "", doc: filled, text: "x", footer, openUrl: null });
  assert.doesNotMatch(plain.html, /Grace Hopper|background:#1d4ed8/);
});

test("email campaigns: refused until the brand can send, a test send, the launch through the gate, opens, clicks, one-click unsubscribing, a reply that becomes a conversation, a bounce, per workspace, the rollback", async () => {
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
  const sweep = async () => {
    await outboundSweep(db.connect, "a");
    await drain();
    await outboundSweep(db.connect, "a");
    await drain();
  };
  try {
    for (const w of ["a", "b"]) {
      await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: [], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('settings_v1','segments_v1','outbound_v1','channels_v1','channel_email_v1')");
      assert.equal((await agent("email-settings", undefined, "owner-" + w, w)).status, 200);
      await sql(w, "UPDATE email_settings SET token='hello' WHERE brand_id='default'");
    }
    await agent("subscription-settings", { action: "create", name: "News", consent: "opt_out", channel: "email" });
    await agent("subscription-settings", { action: "create", name: "Tips", consent: "opt_out", channel: "in_app" });
    const types = (await agent("subscription-settings")).body.types as { id: string; name: string }[];
    const NEWS = types.find((t) => t.name === "News")!.id;
    const TIPS = types.find((t) => t.name === "Tips")!.id;
    await agent("outbound-settings", { capCount: 50, capDays: 7, quietStart: "21:00", quietEnd: "08:00", timezone: "UTC" });

    // Off by default: no email type, no settings.
    assert.match((await agent("outbound-message", { action: "create", type: "email", title: "Launch news" })).body.error.message, /not enabled/);
    assert.equal((await agent("outbound-email", { action: "untracked", domains: "x.example" })).status, 404);
    await sql("a", "UPDATE workspace_features SET enabled=true WHERE name='outbound_email_v1'");
    assert.equal((await agent("outbound")).body.choices.email, true);

    // People: Ada (a pro user), Grace (opted out of News), Hal (whose address will bounce), Lin (no email).
    const ada = await tenant(db.connect, "a", (q) => getIdentity(q, "a", "user", "u-ada", { name: "Ada Lovelace", email: "ada@example.com" }));
    const grace = await tenant(db.connect, "a", (q) => getIdentity(q, "a", "user", "u-grace", { name: "Grace", email: "grace@example.com" }));
    await tenant(db.connect, "a", (q) => getIdentity(q, "a", "user", "u-hal", { name: "Hal", email: "hal@example.com" }));
    await tenant(db.connect, "a", (q) => getIdentity(q, "a", "user", "u-lin", { name: "Lin" }));
    await tenant(db.connect, "a", (q) => setContactAttributes(q, "a", ada.contactId, { plan: "pro" }, { define: true }));
    await tenant(db.connect, "a", (q) => setSubscription(q, "a", grace.contactId, NEWS, "opted_out", "teammate", "owner"));

    // A draft, and what stops it: the brand has no sending domain or postal address yet.
    const made = (await agent("outbound-message", { action: "create", type: "email", title: "Launch news" })).body;
    const ID = made.message.id as string;
    const def: OutboundDefinition = {
      ...made.draft,
      subscriptionTypeId: NEWS,
      quietHours: false,
      audience: { segmentId: "all-users", rules: { match: "all", rules: [] }, sendTime: [] },
      content: {
        ...made.draft.content,
        subject: "Our spring launch",
        preheader: "Three new things",
        template: "company",
        doc: doc(
          [text("Hi "), variable("contact.first_name", "there"), text(", you're on "), variable("attribute.plan", "the free plan"), text(" at "), variable("company.name", "your team"), text(".")],
          [text("See what's new", "https://acme.example/launch"), text(" · "), text("the docs", "https://docs.partner.example/x")],
        ),
      },
    };
    await agent("outbound-message", { action: "save", id: ID, definition: { ...def, subscriptionTypeId: TIPS } });
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).body.error.message, "An email needs an email subscription type.");
    await agent("outbound-message", { action: "save", id: ID, definition: def });
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).body.error.message, "Relay has no support address to send from: add one in Settings › Email.");
    await agent("email-settings", { action: "save", brandId: "default", supportAddress: "news@acme.example" });
    await drain();
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).body.error.message, "Relay's sending domain (acme.example) isn't verified yet: finish it in Settings › Email.");
    provider.publishAll((await agent("email-settings")).body.brands[0].sending.domain.records);
    await agent("email-settings", { action: "check_domain", brandId: "default" });
    await drain();
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).body.error.message, "Relay has no postal address for the footer: add it in Settings › Outbound.");
    assert.equal((await agent("outbound-email", { action: "brand", brandId: "default", postalAddress: "1 Main St,\n Springfield", defaultTemplate: "plain" })).status, 200);
    assert.equal((await agent("outbound-email", { action: "untracked", domains: "partner.example, not a domain" })).body.error.message, "“not” isn't a domain (example.com).");
    const settings = (await agent("outbound-email", { action: "untracked", domains: "https://partner.example/ partner.example" })).body;
    assert.deepEqual([settings.untrackedDomains, settings.brands[0].postalAddress, settings.brands[0].verified], [["partner.example"], "1 Main St, Springfield", true]);
    // A placeholder must name an attribute that exists.
    await agent("outbound-message", { action: "save", id: ID, definition: { ...def, content: { ...def.content, doc: doc([variable("attribute.tier", "x")]) } } });
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).body.error.message, "“tier” isn't an attribute any more: remove it from the email.");
    // Its links keep to the workspace's link policy, checked at save.
    await sql("a", "INSERT INTO link_policies(workspace_id,domain,kind) VALUES('a','evil.example','blocked')");
    const blocked = await agent("outbound-message", { action: "save", id: ID, definition: { ...def, content: { ...def.content, doc: doc([text("Prizes", "https://win.evil.example/now")]) } } });
    assert.deepEqual([blocked.status, blocked.body.error.message], [400, "Links to win.evil.example are blocked in this workspace. Remove the link to send."]);
    await agent("outbound-message", { action: "save", id: ID, definition: def });

    // A test send: to the teammate's own sign-in address, marked, from their name; nobody entered.
    assert.equal((await agent("outbound-message", { action: "test", id: ID })).body.error.message, "Your sign-in has no email address to send the test to.");
    await sql("a", "INSERT INTO teammate_credentials(workspace_id,teammate_id,email,password_hash) VALUES('a','owner','owner@acme.example','x')");
    assert.deepEqual((await agent("outbound-message", { action: "test", id: ID })).body, { sentTo: "owner@acme.example" });
    await drain();
    const testMail = await provider.read(provider.outbox.at(-1)!);
    assert.deepEqual([testMail.to, testMail.subject, testMail.from], ["owner@acme.example", "[Test] Our spring launch", "news@acme.example"]);
    assert.match(testMail.text, /^Hi Support, you're on the free plan at your team\./);
    assert.equal(testMail.headers["list-unsubscribe"], undefined, "a test can't unsubscribe anyone");
    assert.match(testMail.html, /https:\/\/acme\.example\/launch/, "a test's links aren't tracked");
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM outbound_entries"))[0].n, 0);

    // Live: entered at launch, admitted by the sweep, sent through the gate. Grace said no to News;
    // Lin has no address.
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).status, 200);
    await sweep();
    const entries = async () => (await agent(`outbound-message?id=${ID}`)).body.entries as { name: string; status: string; reason: string }[];
    assert.deepEqual((await entries()).map((e) => [e.name, e.status, e.reason]).sort(), [
      ["Ada Lovelace", "sent", ""],
      ["Grace", "suppressed", "Not subscribed to News."],
      ["Hal", "sent", ""],
      ["Lin", "suppressed", "They have no email address."],
    ]);
    const sent = await Promise.all(provider.outbox.filter((m) => m.to !== "owner@acme.example").map((m) => provider.read(m)));
    assert.deepEqual(sent.map((m) => m.to).sort(), ["ada@example.com", "hal@example.com"]);
    const toAda = sent.find((m) => m.to === "ada@example.com")!;
    const token = /^a\+c-([a-z0-9]{24})@inbound\.relay\.test$/.exec(toAda.replyTo)?.[1];
    assert.ok(token, toAda.replyTo);
    assert.deepEqual([toAda.from, toAda.fromName, toAda.subject], ["news@acme.example", "Support from Relay", "Our spring launch"]);
    assert.equal(toAda.headers["list-unsubscribe"], `<${API}/v1/email/u/a/${token}>`);
    assert.equal(toAda.headers["list-unsubscribe-post"], "List-Unsubscribe=One-Click");
    assert.match(toAda.text, new RegExp(`^Hi Ada, you're on pro at your team\\.\\n\\nSee what's new \\(${API}/v1/email/c/a/${token}/0\\) · the docs \\(https://docs\\.partner\\.example/x\\)`));
    assert.match(toAda.html, new RegExp(`<img src="${API}/v1/email/o/a/${token}"`));
    assert.match(toAda.html, /Relay, 1 Main St, Springfield/);
    assert.match(toAda.html, /Three new things/);
    const delivery = (await sql("a", "SELECT d.id,d.provider_id,d.status,d.purpose,e.status AS entry FROM channel_deliveries d JOIN outbound_entries e ON e.id=d.outbound_entry_id WHERE d.address='ada@example.com'"))[0];
    assert.deepEqual([delivery.status, delivery.purpose, delivery.entry], ["sent", "campaign", "sent"]);

    // Opens and clicks are the person's own entry's; another workspace's token finds nothing.
    assert.equal((await call(`/v1/email/o/a/${token}`)).headers.get("content-type"), "image/gif");
    assert.equal((await call(`/v1/email/o/b/${token}`)).headers.get("content-type"), "image/gif");
    const click = await call(`/v1/email/c/a/${token}/0`);
    assert.deepEqual([click.status, click.headers.get("location")], [302, "https://acme.example/launch"]);
    assert.equal((await call(`/v1/email/c/a/${token}/7`)).status, 404, "only the email's own links: never an open redirect");
    assert.equal((await call(`/v1/email/c/b/${token}/0`)).status, 404);
    assert.equal((await call(`/v1/email/c/a/${"x".repeat(24)}/0`)).status, 404);

    // Unsubscribing: the footer's link opens the preference page and changes nothing; the one-click POST opts out of News.
    const footerLink = await call(`/v1/email/u/a/${token}`);
    assert.equal(footerLink.status, 302);
    assert.match(footerLink.headers.get("location")!, new RegExp(`^${API}/v1/preferences/[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$`));
    assert.equal((await tenant(db.connect, "a", (q) => effectiveSubscriptions(q, "a", ada.contactId, [NEWS])))[NEWS], "opted_in");
    assert.equal((await call(`/v1/email/u/a/${token}`, "POST", "List-Unsubscribe=One-Click")).status, 200);
    assert.equal((await tenant(db.connect, "a", (q) => effectiveSubscriptions(q, "a", ada.contactId, [NEWS])))[NEWS], "opted_out");
    assert.deepEqual(await sql("a", "SELECT source,actor FROM contact_subscription_changes WHERE contact_id=$1 AND subscription_type_id=$2", [ada.contactId, NEWS]), [
      { source: "one_click", actor: `entry:${(await sql("a", "SELECT id FROM outbound_entries WHERE email_token=$1", [token]))[0].id}` },
    ]);
    assert.equal((await call(`/v1/email/u/b/${token}`, "POST", "List-Unsubscribe=One-Click")).status, 404);

    // Her reply opens a conversation starting with the email, as its sender's; a second reply joins it.
    const reply = (id: string, words: string) =>
      new TextEncoder().encode(
        [`From: Ada Lovelace <ada@example.com>`, `To: ${toAda.replyTo}`, "Subject: Re: Our spring launch", `Message-ID: <${id}>`, `In-Reply-To: ${toAda.messageId}`, "Date: Fri, 18 Dec 2026 10:00:00 +0000", "Content-Type: text/plain; charset=utf-8", "", words, ""].join(
          "\r\n",
        ),
      );
    assert.equal((await acceptEmail(db.connect, emailIn, { raw: reply("r-1@example.com", "Can I try it?"), to: toAda.replyTo, from: "ada@example.com" })).accepted, true);
    await drain();
    const conversation = (await sql("a", "SELECT id,title,status,outbound_message_id,current_channel FROM conversations WHERE outbound_message_id=$1", [ID]))[0];
    assert.deepEqual([conversation.title, conversation.status, conversation.current_channel], ["Our spring launch", "open", "email"]);
    const parts = async () =>
      (await sql("a", "SELECT kind,author_type,body FROM conversation_parts WHERE conversation_id=$1 AND kind IN ('teammate_reply','customer_message') ORDER BY seq", [conversation.id])).map(
        (x: any) => [x.kind, x.author_type, x.body.split("\n")[0]],
      );
    assert.deepEqual(await parts(), [
      ["teammate_reply", "teammate", "Hi Ada, you're on pro at your team."],
      ["customer_message", "contact", "Can I try it?"],
    ]);
    await acceptEmail(db.connect, emailIn, { raw: reply("r-2@example.com", "Also, pricing?"), to: toAda.replyTo, from: "ada@example.com" });
    await drain();
    assert.equal((await parts()).length, 3);
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM conversations WHERE outbound_message_id=$1", [ID]))[0].n, 1);
    assert.equal((await sql("a", "SELECT count(*)::int AS n FROM channel_deliveries WHERE conversation_id=$1", [conversation.id]))[0].n, 0, "the email isn't sent again");

    // The provider's reports: Ada's delivered; Hal's bounced (his address suppressed, his entry too).
    await tenant(db.connect, "a", (q) => deliveryReport(q, "a", "email", delivery.provider_id, { status: "delivered" }));
    const hal = (await sql("a", "SELECT provider_id FROM channel_deliveries WHERE address='hal@example.com'"))[0];
    await tenant(db.connect, "a", (q) => deliveryReport(q, "a", "email", hal.provider_id, { status: "failed", error: "Mailbox does not exist.", suppress: "hard_bounce" }));
    const detail = (await agent(`outbound-message?id=${ID}`)).body;
    const { sent: n, seen, clicked, replied, delivered, bounced, unsubscribed, suppressed } = detail.stats;
    assert.deepEqual({ n, seen, clicked, replied, delivered, bounced, unsubscribed, suppressed }, { n: 1, seen: 1, clicked: 1, replied: 1, delivered: 1, bounced: 1, unsubscribed: 1, suppressed: 3 });
    assert.equal(detail.entries.find((e: any) => e.name === "Hal").reason, "Mailbox does not exist.");

    // O5: an entry in version B of a test gets B's subject, preview text and body. (Versions are
    // append-only: one with the test is added, not made live, and Ada's entry moved to it.)
    const adaEntry = (await sql<{ id: string; version: number }>("a", "SELECT id,version FROM outbound_entries WHERE message_id=$1 AND contact_id=$2", [ID, ada.contactId]))[0];
    const prepared = () => tenant(db.connect, "a", (q) => prepareCampaign(q, "a", { entryId: adaEntry.id, testId: null }, { apiOrigin: API, inboundDomain: DOMAIN }));
    const asA = await prepared();
    await sql(
      "a",
      "INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) SELECT workspace_id,message_id,version+100,jsonb_set(definition,'{test}',$3::jsonb),'owner' FROM outbound_versions WHERE message_id=$1 AND version=$2",
      [ID, adaEntry.version, JSON.stringify({ content: { ...def.content, subject: "Spring is here", preheader: "Two new things", doc: doc([text("Version B for "), variable("contact.first_name", "you"), text(".")]) }, expectedPercent: 10, minPoints: 5 })],
    );
    await sql("a", "UPDATE outbound_entries SET version=version+100,variant='b' WHERE id=$1", [adaEntry.id]);
    const asB = await prepared();
    assert.ok("subject" in asA && "subject" in asB);
    assert.deepEqual([asA.subject, asB.subject], ["Our spring launch", "Spring is here"]);
    assert.match(asB.text, /^Version B for Ada\./);
    assert.match(asB.html, /Two new things/);
    await sql("a", "UPDATE outbound_entries SET version=$2,variant='message' WHERE id=$1", [adaEntry.id, adaEntry.version]);

    // Another workspace can't read or change it.
    assert.equal((await agent(`outbound-message?id=${ID}`, undefined, "owner-b", "b")).status, 404);
    assert.equal((await agent("outbound-email", undefined, "owner-b", "b")).body.brands[0].postalAddress, "");

    // The rollback: live emails paused, anything queued failed rather than left waiting.
    await sql("a", "INSERT INTO channel_deliveries(workspace_id,id,outbound_test_id,channel,identity_id,address,purpose,status) VALUES('a','queued-test','t-1','email','teammate:owner','owner@acme.example','campaign_test','queued')");
    const rollback = readFileSync("db/rollback/0131_outbound_email.sql", "utf8");
    for (const statement of rollback.split(";").map((x) => x.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await sql("a", statement);
    assert.equal((await sql("a", "SELECT state FROM outbound_messages WHERE id=$1", [ID]))[0].state, "paused");
    assert.equal((await sql("a", "SELECT status FROM channel_deliveries WHERE id='queued-test'"))[0].status, "failed");
  } finally {
    await db.close();
  }
});

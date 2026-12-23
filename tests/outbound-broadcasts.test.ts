import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { getIdentity, seedFoundation } from "../server/people";
import { runJob, type Job } from "../server/jobs";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { runDelivery } from "../server/channels";
import { launchJob, outboundSweep } from "../server/outbound";
import { broadcastFor } from "../server/outbound-broadcasts";
import { setSubscription } from "../server/subscriptions";
import { checkSmsAccountJob, connectSmsNumberJob, receiveSmsJob, type SmsEnvironment } from "../server/sms";
import { checkWhatsAppNumberJob, receiveWhatsAppJob, type WhatsAppEnvironment } from "../server/whatsapp";
import { blankDefinition, outboundProblems, smsBody, STOP_LINE, templateValues, type OutboundDefinition } from "../lib/outbound";
import type { RichDoc } from "../lib/rich-doc";
import { localAttachmentStorage } from "../scripts/local-storage";
import { LOCAL_TWILIO, localSms } from "../scripts/local-sms";
import { LOCAL_WHATSAPP, localWhatsApp } from "../scripts/local-whatsapp";

/**
 * Outbound broadcasts over SMS and WhatsApp (phase 13, O4c; docs/OUTBOUND_STEP6.md): a text's and
 * a WhatsApp broadcast's checks, the opt-out line and template values; then through the API and
 * the stand-ins: off by default, an opt-in SMS type required, the estimate, the launch through
 * `admit` and the gate (not subscribed, STOP, not opted in, no number), statuses, a reply that
 * becomes a conversation starting with the broadcast, STOP as its unsubscribe, per workspace, and
 * the rollback.
 */
const doc = (...paragraphs: unknown[][]): RichDoc => ({ type: "doc", content: paragraphs.map((content) => ({ type: "paragraph", content })) }) as RichDoc;
const text = (t: string) => ({ type: "text", text: t });
const variable = (name: string, fallback = "") => ({ type: "variable", attrs: { name, fallback } });

test("a text's and a WhatsApp broadcast's checks, the opt-out line and template values", () => {
  const sms = blankDefinition("sms", "owner");
  const ok: OutboundDefinition = { ...sms, subscriptionTypeId: "offers", content: { ...sms.content, doc: doc([text("Hi "), variable("contact.first_name", "there"), text(", 20% off.")]) } };
  assert.deepEqual(outboundProblems(ok), []);
  assert.deepEqual(outboundProblems({ ...ok, content: { ...ok.content, doc: doc([text("Hi "), variable("contact.first_name")]) } }), ["Give “First name” a fallback, for people it isn't known for."]);
  assert.deepEqual(outboundProblems({ ...ok, content: { ...ok.content, brandId: "" } }), ["Choose the brand it's sent for."]);
  assert.deepEqual(outboundProblems({ ...ok, audience: { ...ok.audience, sendTime: [{ field: "device", op: "is", value: "mobile" }] } }), ["Page rules are for in-app messages: a text has none."]);
  const image = { type: "image", attrs: { attachmentId: "00000000-0000-4000-8000-000000000000" } } as RichDoc["content"][number];
  assert.deepEqual(outboundProblems({ ...ok, content: { ...ok.content, doc: { type: "doc", content: [...doc([text("See:")]).content, image] } } }), ["Texts can't hold images: link to them instead."]);

  // The opt-out line: added once, not when the text already says how.
  assert.equal(smsBody(ok.content.doc!, { "contact.first_name": "Ada" }), `Hi Ada, 20% off.\n\n${STOP_LINE}`);
  assert.equal(smsBody(ok.content.doc!, {}), `Hi there, 20% off.\n\n${STOP_LINE}`);
  assert.equal(smsBody(doc([text("Sale today. Text STOP to end.")]), {}), "Sale today. Text STOP to end.");

  const wa = blankDefinition("whatsapp", "owner");
  const good: OutboundDefinition = { ...wa, subscriptionTypeId: "news", content: { ...wa.content, templateId: "t", params: [{ variable: "contact.first_name", text: "there" }, { variable: null, text: "#4411" }] } };
  assert.deepEqual(outboundProblems(good), []);
  assert.deepEqual(outboundProblems({ ...good, content: { ...good.content, templateId: "" } }), ["Choose one of the brand's approved templates."]);
  assert.deepEqual(outboundProblems({ ...good, content: { ...good.content, params: [{ variable: null, text: "" }] } }), ["Value 1: write it, or choose a placeholder."]);
  assert.deepEqual(outboundProblems({ ...good, content: { ...good.content, params: [{ variable: "contact.first_name", text: "" }] } }), ["Value 1: give “First name” a fallback, for people it isn't known for."]);
  assert.deepEqual(outboundProblems({ ...good, content: { ...good.content, params: [{ variable: null, text: "two\nlines" }] } }), ["Value 1: one line, without tabs or runs of spaces."]);
  assert.deepEqual(outboundProblems({ ...good, content: { ...good.content, params: [{ variable: "contact.password", text: "x" }] } }), ["Value 1: choose a placeholder."]);
  assert.deepEqual(templateValues(good.content.params!, { "contact.first_name": "Ada\nLovelace" }), ["Ada Lovelace", "#4411"]);
  assert.deepEqual(templateValues(good.content.params!, { "contact.first_name": " " }), ["there", "#4411"]);
});

test("broadcasts: off by default, an opt-in SMS type, the estimate, texts and WhatsApp through the gate, statuses, replies that become conversations, STOP, per workspace, the rollback", async () => {
  const db = await testDatabase();
  const storage = localAttachmentStorage().storage;
  const twilio = localSms();
  const meta = localWhatsApp();
  const key = "k".repeat(40);
  const ORIGIN = "https://relay.test";
  const env: ApiEnvironment = {
    connect: db.connect,
    sessionSecret: "s".repeat(40),
    identityMaster: "m".repeat(40),
    bridgeSecret: "b".repeat(40),
    realtimeUrl: "wss://relay.test/realtime",
    storageTransport: "local-pglite",
    attachments: storage,
    connectors: { key },
    whatsapp: { api: meta.api },
  };
  const smsEnv: SmsEnvironment = { api: twilio.api, key, storage, hookOrigin: ORIGIN };
  const wa: WhatsAppEnvironment = { api: meta.api, key, storage };
  const sql = <T = any>(w: string, q: string, values: unknown[] = []) => tenant(db.connect, w, async (x) => (await x.query<T>(q, values)).rows);
  const handlers = {
    "sms.receive": (j: Job) => receiveSmsJob(db.connect, smsEnv, j),
    "sms.check": (j: Job) => checkSmsAccountJob(db.connect, smsEnv, j),
    "sms.number": (j: Job) => connectSmsNumberJob(db.connect, smsEnv, j),
    "whatsapp.receive": (j: Job) => receiveWhatsAppJob(db.connect, wa, j),
    "whatsapp.check": (j: Job) => checkWhatsAppNumberJob(db.connect, wa, j),
    "channel.deliver": (j: Job) => runDelivery(db.connect, { providers: { sms: smsEnv, whatsapp: wa } }, j),
    "outbound.launch": (j: Job) => launchJob(db.connect, j),
  };
  const drain = async (w = "a", kinds = Object.keys(handlers)) => {
    for (let i = 0; i < 200; i++) {
      const job = (await sql<{ id: string }>(w, "SELECT id FROM jobs WHERE kind=ANY($1::text[]) AND state IN ('queued','running') ORDER BY created_at LIMIT 1", [kinds]))[0];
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
      { RELAY_AGENT_INBOX_V1: "true", RELAY_STORAGE_AUTHORITY: "postgres", RELAY_API_ORIGIN: ORIGIN, RELAY_WORKSPACE_ID: workspace, RELAY_BRIDGE_SECRET: env.bridgeSecret },
      (r) => handleApi(r, env),
    );
    return { status: response.status, body: (await response.json()) as any };
  };
  const sweep = async () => {
    await outboundSweep(db.connect, "a");
    await drain();
    await outboundSweep(db.connect, "a");
    await drain();
  };
  const UK = LOCAL_TWILIO.numbers[0];
  const smsHook = async (kind: "message" | "status", params: Record<string, string>) => {
    const url = `${ORIGIN}/v1/hooks/sms/a/${kind}`;
    const call = await twilio.signed(url, params, LOCAL_TWILIO.token);
    await handleApi(new Request(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": call.signature }, body: call.body }), env);
    await drain();
  };
  const waHook = async (payload: unknown) => {
    const call = await meta.signed(payload, LOCAL_WHATSAPP.appSecret);
    await handleApi(new Request(`${ORIGIN}/v1/hooks/whatsapp/a`, { method: "POST", headers: { "x-hub-signature-256": call.signature }, body: call.body }), env);
    await drain();
  };
  const ADA = "+447700900456";
  try {
    for (const w of ["a", "b"]) {
      await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: [], master: env.identityMaster, identitySecret: new TextEncoder().encode("i".repeat(32)), enable: true }));
      await sql(w, "UPDATE workspace_features SET enabled=true WHERE name IN ('settings_v1','segments_v1','outbound_v1','channels_v1','channel_sms_v1','channel_whatsapp_v1')");
    }
    await agent("outbound-settings", { capCount: 50, capDays: 7, quietStart: "21:00", quietEnd: "08:00", timezone: "UTC" });

    // Off by default: neither type can be made.
    assert.equal((await agent("outbound-message", { action: "create", type: "sms", title: "Offer" })).body.error.message, "Texts are not enabled for this workspace.");
    assert.equal((await agent("outbound-message", { action: "create", type: "whatsapp", title: "Offer" })).body.error.message, "WhatsApp broadcasts are not enabled for this workspace.");
    assert.equal((await agent("outbound")).body.choices.broadcasts.sms, false);
    await sql("a", "UPDATE workspace_features SET enabled=true WHERE name='outbound_broadcast_v1'");

    // The brand's Twilio account and UK number, its WhatsApp number and an approved template.
    await agent("sms-settings", { action: "connect", sid: LOCAL_TWILIO.sid, token: LOCAL_TWILIO.token });
    await drain();
    await agent("sms-settings", { action: "number", phone: UK, brandId: "default" });
    await drain();
    await agent("whatsapp-settings", { action: "connect", brandId: "default", phoneNumberId: LOCAL_WHATSAPP.phoneNumberId, wabaId: LOCAL_WHATSAPP.wabaId, token: LOCAL_WHATSAPP.token, appSecret: LOCAL_WHATSAPP.appSecret });
    await drain();
    const numberId = (await sql<{ id: string }>("a", "SELECT id FROM whatsapp_numbers WHERE status='connected'"))[0].id;
    await sql(
      "a",
      "INSERT INTO whatsapp_templates(workspace_id,id,number_id,name,language,category,body,params,status,provider_id,created_by) VALUES('a','tpl-1',$1,'order_update','en','utility','Hi {{1}}, your order {{2}} has shipped.',2,'approved','tpl-x','owner')",
      [numberId],
    );
    for (const [name, consent, channel] of [["Offers", "opt_in", "sms"], ["Alerts", "opt_out", "sms"], ["News", "opt_out", "whatsapp"], ["Tips", "opt_out", "in_app"]])
      await agent("subscription-settings", { action: "create", name, consent, channel });
    const types = Object.fromEntries(((await agent("subscription-settings")).body.types as { id: string; name: string }[]).map((t) => [t.name, t.id]));
    const choices = (await agent("outbound")).body.choices.broadcasts;
    assert.deepEqual(
      [choices.sms, choices.whatsapp, choices.smsSubscriptions.map((s: { name: string }) => s.name), choices.whatsappSubscriptions.map((s: { name: string }) => s.name), choices.smsBrands, choices.templates.map((t: { name: string }) => t.name)],
      [true, true, ["Offers"], ["News"], ["default"], ["order_update"]],
      "only opt-in SMS types are offered",
    );

    // People: Ada (a UK mobile, agreed to Offers, opted in to WhatsApp), Grace (a number, said
    // nothing), Hal (agreed to Offers, then texted STOP), Lin (agreed, no number).
    const person = async (id: string, name: string, phone?: string) => {
      const p = await tenant(db.connect, "a", (q) => getIdentity(q, "a", "user", id, { name }));
      if (phone) await sql("a", "INSERT INTO contact_phones(workspace_id,contact_id,phone,verified) VALUES('a',$1,$2,true)", [p.contactId, phone]);
      return p;
    };
    const ada = await person("u-ada", "Ada Lovelace", ADA);
    await person("u-grace", "Grace", "+447700900457");
    const hal = await person("u-hal", "Hal", "+447700900458");
    const lin = await person("u-lin", "Lin");
    for (const p of [ada, hal, lin]) await tenant(db.connect, "a", (q) => setSubscription(q, "a", p.contactId, types.Offers, "opted_in", "teammate", "owner"));
    await sql("a", "INSERT INTO suppressions(workspace_id,id,channel,address,reason,source) VALUES('a','s-hal','sms','+447700900458','opt_out','keyword:x')");
    await sql("a", "INSERT INTO whatsapp_opt_ins(workspace_id,id,phone,source) VALUES('a','o-ada',$1,'recorded')", [ADA]);

    // A text: its checks here (an opt-in SMS type, the length with fallbacks).
    const made = (await agent("outbound-message", { action: "create", type: "sms", title: "Spring offer" })).body;
    const ID = made.message.id as string;
    const def: OutboundDefinition = {
      ...made.draft,
      subscriptionTypeId: types.Offers,
      quietHours: false,
      audience: { segmentId: "all-users", rules: { match: "all", rules: [] }, sendTime: [] },
      content: { ...made.draft.content, doc: doc([text("Hi "), variable("contact.first_name", "there"), text(", 20% off this week with code SPRING.")]) },
    };
    const refusal = async (d: OutboundDefinition) => {
      await agent("outbound-message", { action: "save", id: ID, definition: d });
      return (await agent("outbound-message", { action: "publish", id: ID })).body.error?.message;
    };
    assert.equal(await refusal({ ...def, subscriptionTypeId: types.Tips }), "A text needs an SMS subscription type.");
    assert.equal(await refusal({ ...def, subscriptionTypeId: types.Alerts }), "A text needs an opt-in subscription type: people must agree to texts first.");
    assert.equal(await refusal({ ...def, content: { ...def.content, doc: doc([text("x".repeat(1600))]) } }), "Too long for a text: 11 segments (10 at most).");
    await agent("outbound-message", { action: "save", id: ID, definition: def });

    // The estimate: four people, three with a number, one segment each, at Relay's rough UK price.
    const size = (await agent("outbound-message", { action: "audience", definition: def })).body;
    assert.deepEqual([size.count, size.estimate.people, size.estimate.withNumber, size.estimate.segments, size.estimate.totals, size.estimate.estimated], [4, 4, 3, 1, [{ currency: "USD", amount: 0.16 }], true]);

    // Live: entered, admitted by the sweep, through the gate. Only Ada is texted.
    assert.equal((await agent("outbound-message", { action: "publish", id: ID })).status, 200);
    await sweep();
    const entries = async (id: string) => ((await agent(`outbound-message?id=${id}`)).body.entries as { name: string; status: string; reason: string }[]).map((e) => [e.name, e.status, e.reason]).sort();
    assert.deepEqual(await entries(ID), [
      ["Ada Lovelace", "sent", ""],
      ["Grace", "suppressed", "Not subscribed to Offers."],
      ["Hal", "suppressed", "The address is suppressed (opt out)."],
      ["Lin", "suppressed", "They have no phone number."],
    ]);
    assert.deepEqual(twilio.sent.map((m) => [m.from, m.to, m.body]), [[UK, ADA, `Hi Ada, 20% off this week with code SPRING.\n\n${STOP_LINE}`]]);
    const delivery = (await sql("a", "SELECT d.status,d.purpose,d.channel FROM channel_deliveries d WHERE d.outbound_entry_id IS NOT NULL AND d.address=$1", [ADA]))[0];
    assert.deepEqual([delivery.status, delivery.purpose, delivery.channel], ["sent", "campaign", "sms"]);
    await smsHook("status", twilio.status(twilio.sent[0].sid, "delivered"));

    // Her reply opens a conversation that starts with the text, as its sender's; the next joins it.
    await smsHook("message", twilio.text({ from: ADA, to: UK, body: "Does it work on annual plans?" }));
    const conversation = (await sql("a", "SELECT id,title,status,current_channel FROM conversations WHERE outbound_message_id=$1", [ID]))[0];
    assert.deepEqual([conversation.title, conversation.status, conversation.current_channel], ["Spring offer", "open", "sms"]);
    const parts = async (c: string) =>
      (await sql("a", "SELECT kind,body FROM conversation_parts WHERE conversation_id=$1 AND kind IN ('teammate_reply','customer_message') ORDER BY seq", [c])).map((x: any) => [x.kind, x.body]);
    assert.deepEqual(await parts(conversation.id), [
      ["teammate_reply", `Hi Ada, 20% off this week with code SPRING.\n\n${STOP_LINE}`],
      ["customer_message", "Does it work on annual plans?"],
    ]);
    await smsHook("message", twilio.text({ from: ADA, to: UK, body: "And monthly?" }));
    assert.equal((await parts(conversation.id)).length, 3);
    assert.equal(twilio.sent.length, 1, "the broadcast isn't sent again");
    // STOP: her number is suppressed, and the entry says she unsubscribed.
    await smsHook("message", twilio.text({ from: ADA, to: UK, body: "STOP" }));
    let stats = (await agent(`outbound-message?id=${ID}`)).body.stats;
    assert.deepEqual([stats.sent, stats.delivered, stats.replied, stats.unsubscribed, stats.suppressed], [1, 1, 1, 1, 3]);

    // A WhatsApp broadcast: the template's values for each person, only to numbers that opted in.
    const wmade = (await agent("outbound-message", { action: "create", type: "whatsapp", title: "Shipping news" })).body;
    const WID = wmade.message.id as string;
    const wdef: OutboundDefinition = {
      ...wmade.draft,
      subscriptionTypeId: types.News,
      quietHours: false,
      audience: { segmentId: "all-users", rules: { match: "all", rules: [] }, sendTime: [] },
      content: { ...wmade.draft.content, templateId: "tpl-1", params: [{ variable: "contact.first_name", text: "there" }] },
    };
    await agent("outbound-message", { action: "save", id: WID, definition: wdef });
    assert.equal((await agent("outbound-message", { action: "publish", id: WID })).body.error.message, "Fill in the template's 2 values.");
    wdef.content.params = [{ variable: "contact.first_name", text: "there" }, { variable: null, text: "#4411" }];
    await agent("outbound-message", { action: "save", id: WID, definition: wdef });
    assert.equal((await agent("outbound-message", { action: "test", id: WID })).body.error.message, "Only an email can be sent as a test.");
    // Grace opts in, then a teammate withdraws it before her send: refused at send time.
    await sql("a", "INSERT INTO whatsapp_opt_ins(workspace_id,id,phone,source) VALUES('a','o-grace','+447700900457','recorded')");
    assert.equal((await agent("outbound-message", { action: "publish", id: WID })).status, 200);
    await outboundSweep(db.connect, "a");
    await drain("a", ["outbound.launch"]);
    await outboundSweep(db.connect, "a");
    await sql("a", "UPDATE whatsapp_opt_ins SET revoked_at=now() WHERE id='o-grace'");
    await drain();
    await sweep();
    assert.deepEqual(
      (await sql("a", "SELECT status,error FROM channel_deliveries WHERE channel='whatsapp' AND address='+447700900457'"))[0],
      { status: "failed", error: "Their number hasn't opted in to WhatsApp messages." },
      "admitted while opted in, refused at send time",
    );
    assert.deepEqual(await entries(WID), [
      ["Ada Lovelace", "sent", ""],
      ["Grace", "suppressed", "Their number hasn't opted in to WhatsApp messages."],
      ["Hal", "suppressed", "Their number hasn't opted in to WhatsApp messages."],
      ["Lin", "suppressed", "They have no phone number."],
    ]);
    assert.equal(meta.sent.length, 1);
    assert.deepEqual(meta.sent[0].message, {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: "447700900456",
      type: "template",
      template: { name: "order_update", language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: "Ada" }, { type: "text", text: "#4411" }] }] },
    });
    await waHook(meta.status(meta.sent[0].messageId, "delivered"));
    await waHook(meta.status(meta.sent[0].messageId, "read"));
    await waHook(meta.message({ from: "447700900456", name: "Ada", message: { type: "text", text: { body: "Where is it now?" } } }));
    const wconversation = (await sql("a", "SELECT id,current_channel FROM conversations WHERE outbound_message_id=$1", [WID]))[0];
    assert.equal(wconversation.current_channel, "whatsapp");
    assert.deepEqual(await parts(wconversation.id), [
      ["teammate_reply", "Hi Ada, your order #4411 has shipped."],
      ["customer_message", "Where is it now?"],
    ]);
    stats = (await agent(`outbound-message?id=${WID}`)).body.stats;
    assert.deepEqual([stats.sent, stats.delivered, stats.seen, stats.replied], [1, 1, 1, 1]);

    // Another workspace can't read or change them, and has neither type until it's on.
    assert.equal((await agent(`outbound-message?id=${ID}`, undefined, "owner-b", "b")).status, 404);
    assert.equal((await agent("outbound-message", { action: "pause", id: WID }, "owner-b", "b")).status, 404);
    assert.equal((await agent("outbound-message", { action: "create", type: "sms", title: "x" }, "owner-b", "b")).body.error.message, "Texts are not enabled for this workspace.");

    // O5: an entry in version B of a test is sent B's text, and B's template values.
    // (Versions are append-only: one with the test is added, not made live, and her entry moved to it.)
    const inB = async (id: string, content: unknown) => {
      const entry = (await sql<{ id: string; version: number }>("a", "SELECT e.id,e.version FROM outbound_entries e JOIN contacts c ON c.id=e.contact_id WHERE e.message_id=$1 AND c.name='Ada Lovelace'", [id]))[0];
      const before = await tenant(db.connect, "a", (q) => broadcastFor(q, "a", entry.id));
      await sql(
        "a",
        "INSERT INTO outbound_versions(workspace_id,message_id,version,definition,published_by) SELECT workspace_id,message_id,version+100,jsonb_set(definition,'{test}',$3::jsonb),'owner' FROM outbound_versions WHERE message_id=$1 AND version=$2",
        [id, entry.version, JSON.stringify({ content, expectedPercent: 10, minPoints: 5 })],
      );
      await sql("a", "UPDATE outbound_entries SET version=version+100,variant='b' WHERE id=$1", [entry.id]);
      return [before, await tenant(db.connect, "a", (q) => broadcastFor(q, "a", entry.id))] as const;
    };
    const [smsA, smsB] = await inB(ID, { ...def.content, doc: doc([text("Hi "), variable("contact.first_name", "there"), text(", spring is here: SPRING for 20% off.")]) });
    assert.deepEqual(["text" in smsA && smsA.text, "text" in smsB && smsB.text], [`Hi Ada, 20% off this week with code SPRING.\n\n${STOP_LINE}`, `Hi Ada, spring is here: SPRING for 20% off.\n\n${STOP_LINE}`]);
    const [waA, waB] = await inB(WID, { ...wdef.content, params: [{ variable: "contact.first_name", text: "there" }, { variable: null, text: "#5522" }] });
    assert.deepEqual(["params" in waA && waA.params, "params" in waB && waB.params], [["Ada", "#4411"], ["Ada", "#5522"]]);

    // The rollback: live broadcasts paused, pending entries suppressed, nothing queued left to send.
    await sql("a", "INSERT INTO outbound_entries(workspace_id,id,message_id,version,contact_id,entry_key,status,due_at) VALUES('a','pending-1',$1,1,$2,'c:x','pending',now())", [ID, lin.contactId]);
    const rollback = readFileSync("db/rollback/0133_outbound_broadcasts.sql", "utf8");
    for (const statement of rollback.split(";").map((x) => x.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) await sql("a", statement);
    assert.deepEqual((await sql("a", "SELECT state FROM outbound_messages WHERE id IN ($1,$2)", [ID, WID])).map((r: any) => r.state), ["paused", "paused"]);
    assert.deepEqual((await sql("a", "SELECT status,reason FROM outbound_entries WHERE id='pending-1'"))[0], { status: "suppressed", reason: "Texts and WhatsApp broadcasts were rolled back." });
  } finally {
    await db.close();
  }
});

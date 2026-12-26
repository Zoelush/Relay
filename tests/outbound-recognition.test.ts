import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SignJWT } from "jose";
import { testDatabase } from "./database";
import { tenant } from "../server/db";
import { getIdentity, seedFoundation, separateMerge } from "../server/people";
import { runJob, type Job } from "../server/jobs";
import { bridgeAgentRequest } from "../server/agent-bridge";
import { handleApi, type ApiEnvironment } from "../server/api";
import { runDelivery } from "../server/channels";
import { checkDomainJob, type EmailOutEnvironment } from "../server/email-out";
import { launchJob, outboundSweep } from "../server/outbound";
import { arrived, recognisable } from "../server/recognition";
import { setContactAttributes, readContactAttributes } from "../server/contact-attributes";
import { identityIssuer } from "../server/identity";
import { erase, findSubject } from "../server/erasure";
import type { OutboundDefinition } from "../lib/outbound";
import type { RichDoc } from "../lib/rich-doc";
import { localAttachmentStorage } from "../scripts/local-storage";
import { localEmailProvider } from "../scripts/local-email";

/**
 * Recognising someone who comes from a campaign email (phase 13, O4d; docs/OUTBOUND_STEP17.md),
 * through the API: off by default; the link's token only on the brand's own websites; the first
 * device from an email, on which nobody is known; a suggestion that changes nothing until a teammate
 * answers; joined, the device still sees only its own conversations; separated, by a teammate or
 * because somebody else signs in, whatever has changed since; per workspace, erased, and rolled back.
 */
const API = "https://api.relay.test";
const SITE = "https://shop.example";
const SECRET = "s".repeat(40);
const IDENTITY = new TextEncoder().encode("i".repeat(32));
const link = (t: string, href: string) => ({ type: "text", text: t, marks: [{ type: "link", attrs: { href } }] });

test("someone who comes from a campaign email is suggested to teammates, joined only when one says so, and separated from a stranger", async () => {
  const db = await testDatabase();
  const provider = localEmailProvider();
  const storage = localAttachmentStorage().storage;
  const env: ApiEnvironment = {
    connect: db.connect,
    sessionSecret: SECRET,
    identityMaster: "m".repeat(40),
    bridgeSecret: "b".repeat(40),
    realtimeUrl: "wss://relay.test/realtime",
    storageTransport: "local-pglite",
    attachments: storage,
    emailDomain: "inbound.relay.test",
    emailSending: { sendingDomain: "inbound.relay.test", region: "eu-west-2" },
  };
  const emailOut: EmailOutEnvironment = { sender: provider.sender, dns: provider.dns, storage, inboundDomain: "inbound.relay.test", sendingDomain: "inbound.relay.test", region: "eu-west-2", apiOrigin: API };
  const sql = <T = any>(q: string, values: unknown[] = [], w = "a") => tenant(db.connect, w, async (x) => (await x.query<T>(q, values)).rows);
  const handlers = {
    "channel.deliver": (j: Job) => runDelivery(db.connect, { providers: { email: emailOut } }, j),
    "email.domain.check": (j: Job) => checkDomainJob(db.connect, emailOut, j),
    "outbound.launch": (j: Job) => launchJob(db.connect, j),
  };
  const drain = async () => {
    for (let i = 0; i < 100; i++) {
      const job = (await sql<{ id: string }>("SELECT id FROM jobs WHERE kind=ANY($1::text[]) AND state IN ('queued','running') ORDER BY created_at LIMIT 1", [Object.keys(handlers)]))[0];
      if (!job) return;
      await runJob(db.connect, "a", job.id, handlers);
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
  const messenger = async (path: string, body: unknown, token?: string) => {
    const r = await handleApi(
      new Request(API + "/v1/messenger/" + path, { method: "POST", headers: { origin: SITE, "content-type": "application/json", "idempotency-key": crypto.randomUUID(), ...(token ? { authorization: "Bearer " + token } : {}) }, body: JSON.stringify(body) }),
      env,
    );
    return { status: r.status, body: (await r.json()) as any };
  };
  const user = async (id: string, email: string, name: string) => {
    const kid = (await sql<{ kid: string }>("SELECT kid FROM identity_keys LIMIT 1"))[0].kid;
    const jwt = await new SignJWT({ email, workspace_id: "a", name }).setProtectedHeader({ alg: "HS256", kid }).setSubject(id).setIssuer(identityIssuer("a")).setAudience("relay-messenger").setIssuedAt().setExpirationTime("10m").sign(IDENTITY);
    return { userId: id, email, name, jwt };
  };
  let devices = 0;
  const device = () => `device-${++devices}`.padEnd(40, "0");
  const boot = async (deviceToken: string, more: Record<string, unknown> = {}) => {
    const r = await messenger("boot", { workspaceId: "a", brandId: "default", deviceToken, pageUrl: SITE + "/", ...more });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as { token: string; session: { identityId: string } };
  };
  const write = async (token: string, text: string) => {
    const r = await messenger("command", { action: "start", text }, token);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.conversationId as string;
  };
  const note = async (conversationId: string, principal = "owner-a") => (await agent("context?" + new URLSearchParams({ conversation: conversationId }), undefined, principal)).body.customer;
  const contactOf = async (identityId: string) => (await sql<{ contact_id: string }>("SELECT contact_id FROM identity_contact_mappings WHERE identity_id=$1", [identityId]))[0].contact_id;
  const answer = (action: string, conversationId: string, entryId: string, principal = "owner-a", w = "a") => agent("recognition", { action, conversationId, entryId }, principal, w);
  const answered = async (action: string, conversationId: string, entryId: string) => {
    const r = await answer(action, conversationId, entryId);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.state as string;
  };

  let campaigns = 0;
  /** A campaign sent to everyone it can reach; the click links and entries, by address. */
  const campaign = async () => {
    const made = (await agent("outbound-message", { action: "create", type: "email", title: `Launch ${++campaigns}` })).body;
    const def: OutboundDefinition = {
      ...made.draft,
      subscriptionTypeId: NEWS,
      quietHours: false,
      cap: null,
      audience: { segmentId: null, rules: { match: "all", rules: [{ field: "role", op: "is_not", value: "visitor" }] }, sendTime: [] },
      content: {
        ...made.draft.content,
        subject: "Our spring launch",
        doc: { type: "doc", content: [{ type: "paragraph", content: [link("shop", SITE + "/spring?ref=mail"), link("prices", SITE + "/prices#plans"), link("press", "https://press.example/x")] }] } as RichDoc,
      },
    };
    assert.equal((await agent("outbound-message", { action: "save", id: made.message.id, definition: def })).status, 200);
    const live = await agent("outbound-message", { action: "publish", id: made.message.id });
    assert.equal(live.status, 200, JSON.stringify(live.body));
    for (let i = 0; i < 2; i++) {
      await outboundSweep(db.connect, "a");
      await drain();
    }
    const rows = await sql<{ id: string; email_token: string; email: string }>(
      "SELECT e.id,e.email_token,d.address AS email FROM outbound_entries e JOIN channel_deliveries d ON d.outbound_entry_id=e.id WHERE e.message_id=$1 AND e.status='sent'",
      [made.message.id],
    );
    return Object.fromEntries(rows.map((r) => [r.email, { entry: r.id, token: r.email_token }]));
  };
  const click = async (token: string, n = 0) => (await handleApi(new Request(`${API}/v1/email/c/a/${token}/${n}`), env)).headers.get("location")!;
  const tokenIn = (href: string) => /#relay-from=(.+)$/.exec(href)?.[1];
  let NEWS = "";
  const flag = (on: boolean) => sql("UPDATE workspace_features SET enabled=$1 WHERE name='outbound_recognise_v1'", [on]);

  try {
    for (const w of ["a", "b"]) await tenant(db.connect, w, (q) => seedFoundation(q, w, "owner-" + w, { origins: [SITE], master: env.identityMaster, identitySecret: IDENTITY, enable: true }));
    await sql("UPDATE workspace_features SET enabled=true WHERE name IN ('settings_v1','segments_v1','outbound_v1','channels_v1','channel_email_v1','outbound_email_v1')");
    assert.equal((await agent("email-settings")).status, 200);
    await sql("UPDATE email_settings SET token='hello' WHERE brand_id='default'");
    await agent("subscription-settings", { action: "create", name: "News", consent: "opt_out", channel: "email" });
    NEWS = (await agent("subscription-settings")).body.types.find((t: any) => t.name === "News").id;
    await agent("outbound-settings", { capCount: 50, capDays: 7, quietStart: "21:00", quietEnd: "08:00", timezone: "UTC" });
    await agent("email-settings", { action: "save", brandId: "default", supportAddress: "news@shop.example" });
    await drain();
    provider.publishAll((await agent("email-settings")).body.brands[0].sending.domain.records);
    await agent("email-settings", { action: "check_domain", brandId: "default" });
    await drain();
    await agent("outbound-email", { action: "brand", brandId: "default", postalAddress: "1 Main St", defaultTemplate: "plain" });

    // Dana is a lead the workspace has written with; Uma is a signed-up user.
    const dana = await tenant(db.connect, "a", (q) => getIdentity(q, "a", "anonymous", "dana-old-laptop".padEnd(40, "0"), { name: "Dana Lee", email: "dana@example.com" }));
    const uma = await tenant(db.connect, "a", (q) => getIdentity(q, "a", "user", "u-uma", { name: "Uma", email: "uma@example.com" }));
    await tenant(db.connect, "a", (q) => setContactAttributes(q, "a", dana.contactId, { plan: "trial" }, { define: true }));
    const old = await write((await boot("dana-old-laptop".padEnd(40, "0"))).token, "Dana's private question");

    // Off by default: the link is only the link, and a made-up token changes nothing.
    const first = await campaign();
    assert.deepEqual(Object.keys(first).sort(), ["dana@example.com", "uma@example.com"]);
    assert.equal(await click(first["dana@example.com"].token), SITE + "/spring?ref=mail");
    await flag(true);

    // On: only the brand's own website, and never an address with its own `#` part.
    const clicked = await click(first["dana@example.com"].token);
    assert.match(clicked, /^https:\/\/shop\.example\/spring\?ref=mail#relay-from=[\w.-]{20,1000}$/);
    assert.equal(await click(first["dana@example.com"].token, 1), SITE + "/prices#plans");
    assert.equal(await click(first["dana@example.com"].token, 2), "https://press.example/x");

    // Forged, out of date, another audience's or another workspace's: the messenger just starts.
    const entry = first["dana@example.com"].entry;
    const signed = (claims: object, exp: string | number, secret = SECRET, audience = "relay-recognise") =>
      new SignJWT({ ...claims }).setProtectedHeader({ alg: "HS256" }).setIssuer("relay").setAudience(audience).setExpirationTime(exp).sign(new TextEncoder().encode(secret));
    const good = { w: "a", e: entry, b: "default" };
    for (const bad of [
      "nonsense", 7, "x".repeat(5000),
      await signed(good, "10m", "z".repeat(40)),
      await signed(good, Math.floor(Date.now() / 1000) - 5),
      await signed(good, "10m", SECRET, "messenger"),
      await signed({ ...good, w: "b" }, "10m"),
      await signed({ ...good, b: "other" }, "10m"),
      await signed({ ...good, e: "nobody" }, "10m"),
    ])
      await boot(device(), { from: bad });
    assert.equal((await sql("SELECT 1 FROM email_recognitions")).length, 0);
    // Never on a device somebody is known on: a lead's own, or a signed-in user's.
    await boot(device(), { from: tokenIn(clicked), user: { userId: "x", email: "someone@example.com", name: "Someone" } }).catch(() => null);
    await boot(device(), { from: tokenIn(clicked), user: await user("u-uma", "uma@example.com", "Uma") });
    await boot("dana-old-laptop".padEnd(40, "0"), { from: tokenIn(clicked) });
    assert.equal((await sql("SELECT 1 FROM email_recognitions")).length, 0);

    // Someone arrives. Nothing about them changes; the inbox says whose email it was.
    const phone = device();
    const arrival = await boot(phone, { from: tokenIn(clicked) });
    const visitor = await contactOf(arrival.session.identityId);
    assert.ok(!JSON.stringify(arrival).includes("Dana"), "the visitor is told nothing");
    const chat = await write(arrival.token, "Is the spring offer still on?");
    let c = await note(chat);
    assert.deepEqual([c.id, c.role, c.name], [visitor, "visitor", ""]);
    assert.deepEqual({ ...c.recognition, at: "" }, { entryId: entry, state: "suggested", name: "Dana Lee", email: "dana@example.com", message: "Launch 1", at: "", by: null, canDecide: true });
    assert.equal((await sql("SELECT 1 FROM contact_merges WHERE loser_id=$1", [visitor])).length, 0);
    // The first device only: the same email, forwarded, suggests nobody, and its link says nothing.
    const forwarded = await boot(device(), { from: tokenIn(clicked) });
    assert.equal((await note(await write(forwarded.token, "Hello"))).recognition, null);
    assert.equal(await click(first["dana@example.com"].token), SITE + "/spring?ref=mail");
    assert.equal((await sql("SELECT 1 FROM email_recognitions")).length, 1);

    // Another workspace can't answer, nor can someone who may not see personal data, who isn't shown it.
    assert.equal((await answer("confirm", chat, entry, "owner-b", "b")).status, 404);
    await sql("INSERT INTO roles(workspace_id,id,name) VALUES('a','reader','Reader')");
    await sql("INSERT INTO role_capabilities(workspace_id,role_id,capability) VALUES('a','reader','conversations.read'),('a','reader','conversations.manage')");
    await sql("INSERT INTO teammates(workspace_id,id,principal_id,name,role_id) VALUES('a','ned','ned-a','Ned','reader')");
    assert.equal((await answer("confirm", chat, entry, "ned-a")).status, 403);
    assert.equal("recognition" in (await note(chat, "ned-a")), false);
    assert.equal((await answer("confirm", chat, "nobody")).status, 404);
    assert.equal((await answer("separate", chat, entry)).status, 409);
    assert.equal((await answer("destroy", chat, entry)).status, 400);
    assert.equal((await answer("confirm", old, entry)).status, 404, "only from the device's own conversation");

    // Yes: joined to Dana, and audited. The device still sees only its own conversations.
    await tenant(db.connect, "a", (q) => setContactAttributes(q, "a", visitor, { source: "newsletter", plan: "none" }, { define: true }));
    assert.equal(await answered("confirm", chat, entry), "confirmed");
    c = await note(chat);
    assert.deepEqual([c.id, c.name, c.recognition.state, c.recognition.by !== null], [dana.contactId, "Dana Lee", "confirmed", true]);
    assert.deepEqual((await tenant(db.connect, "a", (q) => readContactAttributes(q, "a", [dana.contactId])))[dana.contactId], { plan: "trial", source: "newsletter" });
    assert.ok((await agent("context?conversation=" + chat)).body.recent.some((r: any) => r.id === old), "teammates see Dana's other conversations");
    const again = await boot(phone);
    const seen = await handleApi(new Request(`${API}/v1/messenger/conversations`, { headers: { origin: SITE, authorization: "Bearer " + again.token } }), env);
    const list = JSON.stringify(await seen.json());
    assert.ok(seen.status === 200 && list.includes(chat) && !list.includes(old), list);
    assert.equal((await messenger("command", { action: "reply", conversationId: old, text: "Let me in" }, again.token)).status, 404);
    assert.equal((await sql("SELECT 1 FROM audit_events WHERE action='contact.recognised_from_email' AND target_id=$1", [dana.contactId])).length, 1);

    // Not them after all, though Dana's record has changed since: what the merge gave goes, the rest stays.
    await tenant(db.connect, "a", (q) => setContactAttributes(q, "a", dana.contactId, { plan: "pro", city: "Leeds" }, { define: true }));
    assert.equal(await answered("separate", chat, entry), "separated");
    assert.deepEqual((await tenant(db.connect, "a", (q) => readContactAttributes(q, "a", [dana.contactId])))[dana.contactId], { plan: "pro", city: "Leeds" });
    c = await note(chat);
    assert.deepEqual([c.id, c.role, c.recognition], [visitor, "visitor", null]);
    const merge = (await sql<{ id: string }>("SELECT id FROM contact_merges WHERE reversed_at IS NOT NULL"))[0].id;
    assert.equal(await tenant(db.connect, "a", (q) => separateMerge(q, "a", merge)), visitor, "asked again, nothing changes");
    // And that device isn't suggested to be Dana again, by her next email either.
    const second = await campaign();
    await boot(phone, { from: tokenIn(await click(second["dana@example.com"].token)) });
    assert.equal((await note(chat)).recognition, null);

    // "No" is kept the same way, and a second answer to the same suggestion is refused.
    const third = await campaign();
    const tablet = await boot(device(), { from: tokenIn(await click(third["uma@example.com"].token)) });
    const asked = await write(tablet.token, "Do you ship abroad?");
    assert.equal((await note(asked)).recognition.name, "Uma", "a signed-up user is suggested the same way");
    assert.equal(await answered("decline", asked, third["uma@example.com"].entry), "declined");
    assert.equal((await answer("confirm", asked, third["uma@example.com"].entry)).status, 409);
    assert.equal((await note(asked)).recognition, null);

    // Somebody else signs in on a device joined to Dana, having typed their own address into its chat:
    // the device leaves Dana first, and only the visitor becomes theirs.
    const shared = device();
    const bobs = await boot(shared, { from: tokenIn(await click(third["dana@example.com"].token)) });
    const bobsChat = await write(bobs.token, "Hi, Bob here");
    await answered("confirm", bobsChat, third["dana@example.com"].entry);
    await sql("INSERT INTO contact_emails(workspace_id,contact_id,email,verified) VALUES('a',$1,'bob@example.com',false)", [dana.contactId]);
    await flag(false);
    await boot(shared, { user: await user("u-bob", "bob@example.com", "Bob") });
    const bob = (await sql<{ id: string }>("SELECT id FROM contacts WHERE external_id='u-bob'"))[0].id;
    assert.equal((await note(bobsChat)).id, bob);
    assert.deepEqual(await sql("SELECT role,merged_into_contact_id FROM contacts WHERE id=$1", [dana.contactId]), [{ role: "lead", merged_into_contact_id: null }]);
    assert.equal((await note(old)).id, dana.contactId);
    assert.equal((await sql("SELECT 1 FROM email_recognitions WHERE identity_id=$1 AND status='separated'", [bobs.session.identityId])).length, 1);
    await sql("DELETE FROM contact_emails WHERE email='bob@example.com' AND contact_id=$1", [dana.contactId]);
    await flag(true);

    // Dana herself signs up on a device joined to her: it's proved, and her record becomes her account.
    const fourth = await campaign();
    const hers = device();
    const laptop = await boot(hers, { from: tokenIn(await click(fourth["dana@example.com"].token)) });
    const herChat = await write(laptop.token, "It's me again");
    await answered("confirm", herChat, fourth["dana@example.com"].entry);
    await boot(hers, { user: await user("u-dana", "Dana@example.com", "Dana Lee") });
    const account = (await sql<{ id: string }>("SELECT id FROM contacts WHERE external_id='u-dana'"))[0].id;
    assert.deepEqual([(await note(herChat)).id, (await note(old)).id, (await note(herChat)).recognition], [account, account, null]);
    assert.equal((await sql("SELECT 1 FROM email_recognitions WHERE identity_id=$1 AND status='proved'", [laptop.session.identityId])).length, 1);

    // Two devices from one email at the same moment: one of them.
    const fifth = await campaign();
    const token = tokenIn(await click(fifth["uma@example.com"].token));
    const both = await Promise.all([boot(device(), { from: token }), boot(device(), { from: token })]);
    assert.equal((await sql("SELECT 1 FROM email_recognitions WHERE entry_id=$1 AND identity_id=ANY($2)", [fifth["uma@example.com"].entry, both.map((b) => b.session.identityId)])).length, 1);
    // Once an email has been used, or in another workspace, nothing is signed or kept.
    assert.equal(await tenant(db.connect, "a", (q) => recognisable(q, "a", SECRET, fifth["uma@example.com"].entry, "default", SITE + "/x")), SITE + "/x");
    await sql("UPDATE workspace_features SET enabled=true WHERE name IN ('outbound_email_v1','outbound_recognise_v1')", [], "b");
    const stranger = await tenant(db.connect, "b", (q) => getIdentity(q, "b", "anonymous", device()));
    await tenant(db.connect, "b", (q) => arrived(q, "b", SECRET, token, "default", stranger));
    assert.equal((await sql("SELECT 1 FROM email_recognitions", [], "b")).length, 0);

    // Erased with the person, whichever side of it they were.
    await tenant(db.connect, "a", async (q) => erase(q, "a", (await findSubject(q, "a", { contactId: uma.contactId }))!));
    assert.equal((await sql("SELECT 1 FROM email_recognitions WHERE contact_id=$1", [uma.contactId])).length, 0);

    // The rollback: off, with nothing left waiting for an answer.
    const sixth = await campaign();
    const last = await boot(device(), { from: tokenIn(await click(sixth["dana@example.com"].token)) });
    assert.equal((await sql("SELECT status FROM email_recognitions WHERE identity_id=$1", [last.session.identityId]))[0].status, "suggested");
    for (const s of readFileSync("db/rollback/0144_email_recognition.sql", "utf8").replace(/^\s*--.*$/gm, "").split(";").map((x) => x.trim()).filter(Boolean)) await sql(s);
    assert.equal((await sql("SELECT 1 FROM email_recognitions WHERE status='suggested'")).length, 0);
    assert.equal((await sql<{ enabled: boolean }>("SELECT enabled FROM workspace_features WHERE name='outbound_recognise_v1'"))[0].enabled, false);
  } finally {
    await db.close();
  }
});

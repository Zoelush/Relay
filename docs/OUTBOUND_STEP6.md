# Phase 13, step O4c: Broadcasts by text and WhatsApp

Branch `phase-13/o4c-broadcasts`. Plan: `docs/OUTBOUND_PLAN.md` (O4c, decisions of 21 December 2026). Behind `outbound_broadcast_v1`, with `outbound_v1`, `segments_v1`, `channels_v1` and the channel's own flag (`channel_sms_v1` or `channel_whatsapp_v1`). It is off by default, and on for the local relay. Migration `0133_outbound_broadcasts`.

## What it does

**Two more types of message** (`#outbound`, "New message", type Text (SMS) or WhatsApp). Each can be made only while its channel is on. Audiences, delivery modes, re-entry, caps, quiet hours, the control group and the goal work as for emails; page rules don't apply.

**A text:**
- **Content:** the body in the composer, with the same placeholders and fallbacks as an email, sent as plain text (a link is written out after its words). It holds no images. "Replies come to" names the teammate a reply's conversation starts from, and the brand chooses the number.
- **Its length** is shown as it's written: characters and segments, with each placeholder's fallback and the brand's and sender's names. More than 10 segments can't go live.
- **"Reply STOP to opt out."** is added to every text, and counted, unless the text already says STOP. Carriers expect it on marketing texts.
- **It needs an opt-in SMS subscription type,** so nobody is texted until they've agreed. Only opt-in SMS types are offered.
- **Where it goes from:** the brand's number in the person's country (calling code), else its default. A brand with no connected number can't send one.
- **The estimate** (decided: shown, with no extra step): under Audience, beside the live size, "Estimated cost: N with a number × S segments, about X". It is priced by each number's calling code from Settings › SMS, else Relay's rough prices, and says so. Numbers in countries with no price are counted apart. The spend limit still pauses automated sending, texts included (metered as SMS segments).
- Links keep to the workspace's link policy, checked at save.

**A WhatsApp broadcast:**
- **Content:** one of the brand's approved templates (Meta allows nothing else outside the 24-hour window) and its values. Each value is fixed text, or a placeholder with a fallback, filled per person on one line as Meta requires. The editor shows the template's category, the number it goes from and a preview.
- **It goes only to numbers that opted in** (`whatsapp_opt_ins`, checked again at send time) and are subscribed to the message's WhatsApp subscription type. Metered as WhatsApp messages.
- A template that is no longer approved, or whose number isn't connected, stops it going live, and refuses any send still waiting.

**Sending:**
- **As for email campaigns:** a launch enters the audience as pending, and the sweep admits them at the workspace's pace. Each is a `channel_deliveries` row (purpose `campaign`), sent by `channel.deliver` through `mayDeliver`.
- **The number:** for WhatsApp, a number they've written from first; then the person's phones, a verified one first.
- **Refused, with the reason on the entry:**
  - no phone number;
  - the number opted out (STOP), said before anything else;
  - for WhatsApp, the number hasn't opted in;
  - the number belongs to another person in Relay;
  - not subscribed.
- **Rendered at send time** by the adapter's `prepare`. A test workspace records what it would have sent and sends nothing.
- **Delivered, read (WhatsApp) and failed** come back on the entry. A hard failure suppresses as before: Twilio's 21610 and Meta's 131050 are opt-outs.

**Replies:**
- **The first reply** from that number to the same brand, within 7 days of the broadcast, opens a conversation in the inbox. It starts with the broadcast as its sender's message, personalised (a WhatsApp broadcast's template with its values). The entry is marked replied, and later replies join the conversation.
- A WhatsApp reply opens the 24-hour window, as any customer message does.
- **STOP** after a broadcast suppresses the number, as before, and marks that broadcast's entry unsubscribed. STOP and START never open a broadcast's conversation.

**Numbers:**
- **For both:** sent, delivered, replied, and unsubscribed (STOP); then the control group, not sent (not subscribed, opted out or not opted in, no number, failed) and waiting; and the goal against the holdout.
- **For WhatsApp only:** read.

## How it works

**Migration `0133_outbound_broadcasts`** (additive):
- `outbound_messages`: the type check allows `sms` and `whatsapp`.
- An index finds a broadcast's delivery by channel and number, for replies.
- The flag `outbound_broadcast_v1` is off.
- **The rollback** (`db/rollback/0133_outbound_broadcasts.sql`) is needed because the earlier code has no such types. It:
  - pauses live texts and WhatsApp broadcasts;
  - suppresses their pending entries, with the reason "Texts and WhatsApp broadcasts were rolled back.";
  - fails their queued deliveries.
  - Messages, entries, deliveries and the index stay.

**Code:**
- **`server/outbound-broadcasts.ts`** (new):
  - `broadcastsOn` and `broadcastChoices` (the editor's types, brands that can text, approved templates).
  - `broadcastProblemsHere`: an opt-in type, the brand's number, the length, the template and its values, attributes.
  - `broadcastDelivery`: the number, suppression, the opt-in, the identity, the delivery row.
  - `broadcastFor`: what's sent, for the adapters.
  - `broadcastThread` and `broadcastStopped`: replies and STOP.
  - `smsEstimate` and `segmentPrice`.
  - `campaignIdentity`: the contact's channel identity, now shared with email's.
- **`server/outbound.ts`:**
  - Both types in `create` (refused while off).
  - The subscription channel in `problemsHere`.
  - The meter in `admit`.
  - The link check at save for texts.
  - The choices (`broadcasts`).
  - The estimate in the `audience` action.
- **`server/email-campaign.ts`:**
  - The sweep admits texts and WhatsApp broadcasts with emails, each while its kind is on.
  - A read receipt marks the entry seen.
  - `placeholderProblems` also takes `text`.
- **`server/sms.ts` and `server/whatsapp.ts`:**
  - `prepare` renders a broadcast: the brand's number by country; the template with values from its number.
  - The inbound hook threads a reply into a broadcast's conversation and marks STOP.
- **`server/channels.ts`:** a test workspace records a broadcast as what it would have said.
- **`lib/outbound.ts`:**
  - The types, `TemplateParam`, and `SENT_TYPES`/`isSent`.
  - The checks (`smsProblems`, `whatsappProblems`).
  - `STOP_LINE`, `fillVariables`, `smsBody` and `templateValues`, shared by the server and the editor.
- **UI** (`agent/outbound.tsx`):
  - The text's content in `EmailContent` (`kind="text"`, with `TextLength`).
  - `WhatsAppContent` (template, values, preview).
  - The estimate in the Audience description.
  - The numbers, the type filter and the icons.
  - `.pg-template-preview` in `agent/inbox.css`.
- **No new tables or routes:** the catalogs and the route policy are unchanged.
- **Local relay seed:**
  - Drafts:
    - "Pro offer by text" to pro users ("Offers by SMS", opt-in).
    - "Order update on WhatsApp", with the demo's approved template and a new "Updates on WhatsApp" type.
  - Both have quiet hours off.
  - Ada has a UK mobile, agreed to offers by text, and opted in to WhatsApp.

## Trying it locally

Run `npm run dev:relay`, then:
1. Open Outbound, filter to Texts, and open "Pro offer by text". The length and the estimate are shown. Choose "Set live": the stand-in records the text to Ada (`+447700900456`) from the UK number.
2. Filter to WhatsApp, open "Order update on WhatsApp" and set it live: the template goes to Ada with her name and `#4411`.
3. A reply from her number (through the stand-in's signed webhook, as the specs do) opens a conversation that starts with the broadcast.

## Checks

- **`tests/outbound-broadcasts.test.ts`:**
  - **The checks:**
    - a text's fallbacks, brand, page rules and images;
    - the opt-out line, added once;
    - a WhatsApp broadcast's template and each value (empty, no fallback, two lines, an unknown placeholder);
    - template values on one line with fallbacks.
  - **Through the API and the stand-ins:**
    - Off by default for both.
    - The choices, offering only opt-in SMS types.
    - Refusals in words: an in-app type, an opt-out SMS type, 11 segments.
    - The estimate.
    - **The launch through the gate:**
      - Ada texted from the UK number, with the opt-out line.
      - Grace not subscribed.
      - Hal opted out.
      - Lin with no number.
    - Delivered.
    - A reply that makes the conversation: the text first, then the reply, and a second reply joins it.
    - STOP marks the entry unsubscribed.
    - **WhatsApp:**
      - the value count refused, and a test send refused (emails only);
      - an opt-in withdrawn after the launch, refused at send time;
      - the template sent with Ada's values;
      - the others not opted in, or with no number;
      - delivered and read;
      - a reply's conversation starting with the filled template.
    - Another workspace refused.
    - The rollback.
- **`tests/browser/outbound-broadcasts.spec.ts`** (ports 9344 and 9345):
  - **Happy path:**
    1. The seeded text shows its length and estimate, is set live and sent from the UK number. Ada's reply is a conversation in the inbox that starts with the text, and the numbers show it.
    2. The seeded WhatsApp broadcast shows its template and preview, is set live, and sends the template with Ada's values. Her reply's conversation starts with it.
  - **Failure path:**
    - A new text of 12 segments can't go live, and says why.
    - After Ada texts STOP, a new text reaches nobody through her number, and her entry says the address is suppressed.

## Not included

- **Discord** (decided: it waits until a customer asks).
- **Test sends** (teammates have no phone number in Relay).
- **Media in WhatsApp templates** (headers and buttons), MMS, and writing templates from the editor (they stay in Settings › WhatsApp, with Meta's review).
- **A number shared by two people:** someone who texted in before, as an unknown number, is a separate person in Relay until merged. A broadcast to the known person with that number is refused with the reason, as an email is.
- **Point 8, the lead token** (`docs/OUTBOUND_STEP4.md`): now O4d, `docs/OUTBOUND_STEP17.md`.

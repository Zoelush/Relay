# Phase 13, step O4a: Email campaigns

Branch `phase-13/o4a-email`. Plan: `docs/OUTBOUND_PLAN.md` (O4a, decisions of 18 December 2026). Behind `outbound_email_v1`, with `outbound_v1`, `segments_v1`, `channels_v1` and `channel_email_v1`; off by default, and on for the local relay. Migration `0131_outbound_email`.

**Point 8 of the plan (a lead identified on the site by a token in a campaign link) isn't built.** It changes how the messenger ties a device to a person, which has its own merge and audit rules: merging a visitor needs the survivor to be a user, remapping a device outside the merge machinery would break the merge's invariants, and a forwarded link would show a lead's conversations to whoever opens it. It was decided again on 26 December 2026 and is step O4d, `docs/OUTBOUND_STEP17.md`: Relay suggests who it may be, and a teammate confirms.

## What it does

**A third type of message, the email** (`#outbound`, "New message", type Email):
- **Content:** a subject (200 characters), preview text (shown after the subject in most inboxes), who it's from (a teammate), the brand, the template, and the body in the composer.
- **Placeholders,** inserted from the bar above the body: first name, name, email, company name, brand name, the sender's name, and any contact attribute. Each needs a fallback for people it isn't known for (the brand's and sender's names are always known). An attribute that no longer exists is refused at publish.
- **Templates:** Plain (reads as a person's email), Personal (the sender's name above, beside their initial) and Company (the brand's logo or name on its colour). Each brand has a default (Settings › Outbound); a message can choose another. One fixed renderer builds the HTML from the document; teammates never write HTML. The plain-text part comes from the same document, with each link's address after its text.
- **Every email ends with** why they get it ("You get this because you're subscribed to …"), "Unsubscribe or choose what you get", and the brand's name and postal address.
- **What stops it going live** is listed from the start, the brand's included: no support address, its domain not verified (Settings › Email), or no postal address. Page rules don't apply to an email, and an ongoing email goes once or once a period.
- **Links** keep to the workspace's link policy (Settings › Links), checked at save.
- **Send a test** sends the email as the editor has it to your own sign-in address, with "[Test]" before the subject and your own facts in the placeholders. Its links aren't tracked and it has no unsubscribe headers. It is never an entry, so it isn't counted in the message's numbers. 20 an hour per teammate.
- **Numbers:** sent, delivered, opened (approximate), clicked, replied, unsubscribed and bounced, then the control group, not sent (not subscribed, no address, bounced) and waiting, and the goal against the holdout. **Who it reached** shows replied and clicked.

**Sending.** A launch enters everyone in the audience as pending (as before); the sweep admits up to the launch pace a minute (500 at most per pass), each in its own transaction, through `admit`: the contact's lock, re-entry, holdout, subscription, quiet hours and both caps. An admitted email is a `channel_deliveries` row (purpose `campaign`) sent by `channel.deliver` after `mayDeliver`, so suppressions, subscriptions, the spend pause, test workspaces and SES's reports apply unchanged. Someone without an email address, or whose address belongs to another contact, isn't sent anything, and the entry says why.

**From and replies.** From is the brand's proven address, named "<sender's first name> from <brand>", or Relay's address for the brand. Reply-To is `<workspace>+c-<token>@<inbound domain>`, one token per entry. The first reply opens a conversation in the inbox whose first part is the email as its sender sent it, personalised, then the reply; later replies join it. The entry is marked replied. Auto-replies and bounces don't count.

**Unsubscribing.** Every email carries `List-Unsubscribe` and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` (RFC 8058, which Gmail and Yahoo require of bulk senders):
- **The one-click POST** opts the person out of the message's subscription type, recorded with source `one_click` and the entry (`entry:<id>`), and needs no page.
- **The footer link** (a GET) opens the signed preference page and changes nothing by itself, so a mail scanner following links can't unsubscribe anyone.

**Clicks and opens.** Each link becomes `/v1/email/c/<workspace>/<token>/<n>`, which records the click (and an open) on the person's entry and redirects to the email's own nth link: there's no open redirect, and another workspace's token finds nothing. Links to the untracked domains (Settings › Outbound, and their subdomains) and `mailto:` links are left alone. Opens are a 1×1 image (`/v1/email/o/…`) and are shown as approximate.

**Bounces.** A hard bounce (SES's report) fails the delivery, suppresses the address (as before), and marks the entry suppressed with its reason and `bounced_at`. A delivery report sets `delivered_at`. Bounces, deliveries and unsubscribes also refresh the entry in the reports projection.

**Settings › Outbound** gains an "Email campaigns" card (each brand's postal address and default template, with whether its domain is verified) and "Links that aren't tracked" (50 domains at most). Both show only when email campaigns are on.

## How it works

**Migration `0131_outbound_email`** (additive; every check widens so existing rows pass):
- `outbound_messages`: the type check allows `email`.
- `outbound_entries`: `email_token` (random, unique per workspace), `delivered_at`, `bounced_at`, `unsubscribed_at`.
- `channel_deliveries`: `part_id` and `conversation_id` are no longer required; `outbound_entry_id` and `outbound_test_id` added; `channel_deliveries_one_source` checks a row names exactly one of a part, an entry or a test; purposes `campaign` and `campaign_test`. Every reply, away email and side message still writes both earlier columns.
- `outbound_test_sends` (a teammate's test, with the definition sent) and `outbound_email_brands` (postal address, default template), both under row-level security.
- `outbound_settings.untracked_domains`; `contact_subscription_changes` source `one_click`; the flag `outbound_email_v1`, off.
- **The rollback** (`db/rollback/0131_outbound_email.sql`): live emails are paused, queued or held campaign and test deliveries are failed (the earlier `channel.deliver` reads only a part's), and pending email entries are suppressed with the reason. Rows and the wider checks stay.

**Code:**
- **`server/email-campaign.ts`** (new): the checks (`campaignsOn`, `brandProblems`, `emailProblemsHere`), the delivery `admit` calls (`emailDelivery`: the contact's email identity, the token, the delivery row), `emailSweep`, rendering (`prepareCampaign`, `personalise`, `campaignText`, `untracked`), the public handlers (`trackOpen`, `trackClick`, `unsubscribe`), replies (`replyBrand`, `campaignThread`), `testSend`, and the settings (`readEmailSettings`, `changeOutboundEmail`).
- **`server/email-compose.tsx`:** `composeCampaign`, the one renderer for the three templates, the footer and the open image.
- **`server/channels.ts`:** `runDelivery` reads entry and test deliveries (no part), counts a campaign as automated for the spend pause, and mirrors a delivery's outcome to its entry (`campaignDeliveryChanged`).
- **`server/email-out.ts`:** `prepareEmail` hands a campaign to `prepareCampaign`; extra headers (the unsubscribe pair) go through `buildEmail`, still the only writer of headers. `apiOrigin` (`RELAY_API_ORIGIN`) builds the links.
- **`server/email-in.ts`:** `+c-<token>` addresses accepted; the first reply's thread key is the campaign's conversation.
- **`server/outbound.ts`:** the email type in `create`, `problemsHere`, stats and entries; `outboundSweep` runs `emailSweep` after its launches; the `test` action; `readOutboundEmail`. An email is metered as an email.
- **`lib/outbound.ts`, `lib/rich-doc.ts`:** the email's content and checks (`emailProblems`), templates, and variables in email mode (`normalizeDoc(doc, { variables: "email" })`).
- **Routes:** `GET`/`POST /v1/agent/outbound-email` (managers); public `GET /v1/email/o|c/<workspace>/<token>[/<n>]` and `GET`/`POST /v1/email/u/<workspace>/<token>`.
- **UI:** `agent/outbound.tsx` (`EmailContent`, the test button, the numbers), `agent/settings-outbound.tsx` (`OutboundEmailSettings`), the composer's `variables="email"` mode.
- **Catalogs:** `outbound_email_brands` is copied to a test workspace (configuration); `outbound_test_sends` isn't (what happened). For erasure, `outbound_email_brands` is configuration and `outbound_test_sends` holds teammates' addresses; a person's campaign deliveries are erased by their identity and address, as before.
- **Local relay seed:** the demo brand's postal address, and a "Pro news" email draft to Pro users with placeholders and a link. It can go live at once (the example email seed proves the domain).

## Trying it locally

Run `npm run dev:relay`, then:
1. Open Outbound, filter to Emails, open "Pro news" and choose "Send a test": it's in the stand-in outbox (`/dev/outbox`).
2. Choose "Set live". Ada (the demo's pro user) gets it within a few seconds. Its click link and Reply-To are in the outbox.
3. Reply as Ada by posting to `/dev/email` with `X-Envelope-To` set to the Reply-To: the conversation in the inbox starts with the email.

## Checks

- **`tests/outbound-email.test.ts`:**
  - **Checks and rendering:** subject, body, fallbacks, unknown and email-only placeholders, images, templates, page rules, ongoing re-entry; placeholders filled as text (never HTML); plain text with link addresses; untracked domains; the three templates, the hidden preview text, the footer and the open image.
  - **Through the API:** off by default; refused for an in-app subscription type, then without a support address, an unverified domain, a postal address, or with an attribute that doesn't exist; a blocked link refused at save; the settings checked.
  - **A test send:** none without a sign-in address; marked, the teammate's facts, no unsubscribe headers, untracked links, no entry.
  - **Live:** entered at launch and admitted by the sweep; an opted-out person and one without an address get nothing, with the reason; the sent email's From, Reply-To, headers, text, links and footer.
  - **Opens, clicks and unsubscribing:** only the email's own links (no open redirect); the footer link changes nothing; the one-click POST opts out with its history; another workspace's tokens find nothing.
  - **Replies:** the first opens a conversation starting with the email; the second joins it; nothing is sent again.
  - **Reports:** delivered and bounced (the address's entry suppressed with the reason), and every number.
  - **Per workspace,** and **the rollback.**
- **`tests/browser/outbound-email.spec.ts`** (ports 9340 and 9341):
  - **Happy path:** a manager opens the seeded draft, sends a test (the outbox has it), and sets it live. Ada's email arrives through the stand-in with her facts and the unsubscribe headers; her click redirects; her reply is a conversation in the inbox that starts with the email; the numbers show it clicked and replied.
  - **Failure path:** with the brand's postal address removed, a new email lists it among what stops it going live and can't be set live. Ada unsubscribes in one click; with the address back, the next campaign to Pro users goes live but isn't sent to her ("Not subscribed to Product updates.").
- **Elsewhere:** the route policy fixture, the test-copy and erasure catalogs, and `tests/email-out.test.ts` (the provider is still called only by the adapter's `send` from `runDelivery`).

## Not included

- **Point 8, the lead token:** built differently in O4d (`docs/OUTBOUND_STEP17.md`).
- **The sender's photo** in the Personal template: teammates have no photo yet, so their initial stands in.
- **Delivered, bounced and unsubscribed in Reports:** they're in the message's numbers; the projection carries the entry's status (a bounce shows as suppressed) but not those three times.
- **Custom HTML templates, a visual designer, A/B subject lines (O5), and sending from outside the brand's verified domain,** as planned.

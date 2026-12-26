# Phase 13: Outbound and proactive messaging (plan)

Brief: `docs/BUILD_PHASES.md` phase 13. It needs phases 01, 03 and 11. Drafted on 15 October 2026. O1 was approved that day ("go ahead with O1 and also look at intercom on the live account"), with the recommendations below. On 15 October the scope was set to the brief's cut, O1 to O3 ("go ahead with O2", after the cut was offered as the default); O4 to O9 wait for customers to ask.

The brief's order is the plan's order: the shared engine first, then message types one at a time. Every message type goes through the same audience, caps, subscriptions, ledger and goals, so the acceptance criteria (opted-out contacts receive nothing; caps hold under a burst) are properties of the engine, not of each type.

## Where Relay is today

**Already there:**
- **Contacts:** visitor, lead and user, with emails and phones, `first_seen_at`, `last_seen_at`, `signed_up_at`, `origin_timezone`, and attributes in `contacts.profile`.
- **A single unsubscribe:** `contacts.global_unsubscribe`.
- **The messenger:** it knows the visitor's page URL and locale (`messenger_sessions`), and has Home, spaces and news-like cards (M1 to M5).
- **Channels (phase 12):** every non-messenger send goes through `channel.deliver` and `mayDeliver`, which has a `TODO(phase 13)` for subscription types.
- **Workflows (phase 11):**
  - conditions evaluated in code, with a live SQL estimate sharing one definition
  - versions, with runs finishing on their own version
  - the `@xyflow/react` canvas
  - `TODO(phase 13)`s for segment entry and exit, "a page visit starts a conversation", and "start a series"
- **Settings, Zoe and email sending,** as the types need them.

**Missing, though phase 13 needs it** (STATUS: phase 01 is partial):
- **Events:** nothing records "the contact did X", and nothing can be asked "in the last N days".
- **Segments:** saved audiences don't exist.
- **Subscription types:** there is one global unsubscribe, with no per-type opt-in or opt-out and no preference page.
- **Companies:** missing. Outbound doesn't strictly need them, so they stay in phase 01.

## Steps

| Step | Scope |
|---|---|
| **O1: Events, subscriptions and segments** | The phase 01 pieces outbound stands on. **Events:** `POST /v1/events` (server-side, signed) and `Relay('track', …)` from the messenger (signed-in users only), with metadata and an index for "in the last N days". **Subscription types:** email, SMS and in-app, each opt-in or opt-out. Each has a per-contact state with its history, and is checked by `mayDeliver` (the phase 12 TODO); a signed preference page is reached from every unsubscribe link. **Segments:** rules over role, attributes, emails, last seen, signed up, events and tags. Contacts are counted live (compiled to SQL), and segments are listed in a People area. |
| **O2: The engine, and in-app chat messages** | Outbound messages as data: a draft and immutable versions, with contacts kept on the version they entered.<br>**Audience:** a segment plus send-time rules (page URL, device, locale, time since signup, event in the last N days, conversation state), with a live size preview.<br>**Delivery modes:** one-off (a fixed audience), ongoing (a dynamic one), event-triggered with a delay, and recurring.<br>**Rules:** re-entry; frequency caps per contact across all outbound and per message; quiet hours in the contact's timezone; subscription enforcement with no bypass.<br>**Measuring:** the per-contact ledger (sent, seen, clicked, dismissed, converted); a goal measured within a window, against a holdout control group.<br>**First type:** the in-app chat message, which arrives in the messenger as a conversation and continues into the inbox on reply.<br>**Acceptance:** the burst of ten, under real concurrency (`test:postgres`). |
| **O3: The Outbound area, and banners** | `#outbound`: the message list with filters and saved views; an editor (content, audience builder with live size, schedule, goal, preview); per-message stats (sent, seen, goal, against control). Then the second type, banners: top or bottom of the host page, dismissible, with an optional action. |
| **O4: Posts and email** | Posts are full announcements in the messenger. Email reuses E3's sending: templates, a plain-text version, the unsubscribe link and the preference page. A lead who clicks through from an email is identified on the site (a signed, short-lived token in the link). Also: audiences from a CSV upload, and broadcasts over WhatsApp (approved templates only), SMS and Discord. |
| **O5: A/B tests and goals' readout** | Variants with a traffic split. The readout states significance honestly: a sample size is fixed up front, and no winner is declared before it's reached. Lift is measured against the holdout. |
| **O6: News items and surveys** | **News:** a news space in the messenger, permanent and browsable, optionally pushed to a segment. **Surveys:** rating, NPS, multiple choice, dropdown and free text, with branching between questions. They're delivered in the messenger, by email, or after a conversation closes (CSAT). Results are kept for phase 14. |
| **O7: Tooltips and checklists** | **Tooltips:** anchored to an element by several selector strategies. If none matches, the tooltip isn't shown and that's reported; it never floats over nothing. **Checklists:** ordered tasks completed by events, with progress kept across sessions. |
| **O8: Product tours** | Multi-step walkthroughs: anchored steps, waiting for the user's action, and branching. A no-code builder runs on the customer's own site (the messenger loader in a signed builder mode). **Acceptance:** a tour whose anchor disappears ends quietly, is reported, and never breaks the host page. |
| **O9: Series** | A campaign graph on the workflow canvas (messages, waits, conditions, splits and exits). Exit criteria remove a contact as soon as the goal is met or they stop matching. A per-contact view shows where they are and why each branch was taken. The workflow TODOs become real: segment entry and exit triggers, "start a series", and a page visit starting a conversation. |

**Not in this phase:**
- **Push notifications and mobile carousels** wait for mobile SDKs, which no phase builds yet (`TODO(phase 15)`).
- **Telegram** isn't a Relay channel.

Each step ships the usual: migration and rollback, seed, unit tests, an end-to-end happy path and failure path, a CHANGELOG entry and a handoff (`docs/OUTBOUND_STEP<n>.md`). The flags are `outbound_v1` for the engine and area, `segments_v1` for O1, and each type's own (`outbound_banner_v1` and so on), all off by default.

## Decisions (proposed)

1. **O1 builds what phase 13 needs from phase 01, and no more.** That means events, subscription types and segments. Companies and custom objects stay in phase 01, and a rule that names them is refused, naming phase 01 (the workflows' rule).
2. **One definition of a rule.** Audience rules are evaluated in code against a contact's facts, so the ledger can say why someone matched. The same definitions compile to SQL for the live size and fixed audiences, as workflows' estimate shares `evaluate`.
3. **Subscription is the gate, with no bypass.** Every message declares a subscription type.
   - **Two checks:** it's checked when a contact is chosen and again in `mayDeliver` right before sending (one gate, as in phase 12).
   - **Scope:** a teammate's reply in a conversation the customer started isn't outbound, and isn't subject to subscriptions. A suppression (bounce, STOP) still applies.
4. **Caps hold by locking the contact.** Choosing to send takes the contact's outbound counter row (`FOR UPDATE`), checks the caps, quiet hours and re-entry, and writes the ledger row, all in one transaction. Ten messages matching at once therefore send at most the cap, proven on real PostgreSQL.
5. **Holdout and variants are assigned deterministically**, by hashing the contact and the message, so a contact never switches groups. The holdout defaults to 10% (0 to 50).
6. **An honest readout:** a two-proportion test at a sample size fixed when the test starts (80% power, 5% significance, for the minimum lift the author sets). Until it's reached, the readout says "not enough data yet", with no early winner.
7. **Versions:** editing a live message makes a new version, now or at a scheduled time. Contacts already in it stay on theirs.
8. **In-app delivery comes from the messenger,** which asks for what's due when it boots and on each page view. Send-time rules (page URL, device) are evaluated then, and caps and quiet hours still go through decision 4. Seen, clicked and dismissed are reported back to the ledger.
9. **On the host page** (banners, tooltips, tours), content is drawn by the loader in a shadow root, with neutral styles and the brand's palette (`palette()`), never the host's CSS. A missing anchor is reported, never thrown.
10. **Large sends are jobs.** A one-off to a big audience is batched (500 contacts a job), and ongoing audiences are checked by the sweep and when a contact changes or an event arrives.

## Needs you

- **Scope.** This is the largest phase, and the brief says to add types "in the order your customers ask for them".
  - **The full plan:** O1 to O9.
  - **The brief's cut list** ("What to cut if you are building alone": "Phase 13 beyond banners and simple in-app messages" is safe to defer): O1 to O3, then stop and move on.
  - **Something in between,** for example O1 to O4 for email campaigns. Say which.
- **Intercom's Outbound:** I can look at the live account's Outbound pages (read-only, as before: nothing changed, sent or published) to match its shapes, as I did for workflows. Say if you want that before O2.
- **Nothing else is needed to build.** Email, SMS and WhatsApp sends use phase 12's stand-ins locally.

11. **O1 decisions** (15 October 2026):
    - **Events need proof of who:** from the messenger, only a signed-in user's. From the server, a JWT signed with the workspace's identity key, for one user and audience `relay-events`; there are no API keys until phase 15.
    - **One meaning for a segment rule,** evaluated in code and compiled to SQL, held together by a corpus test.
    - **Subscriptions are one function** (`effectiveSubscriptions`) used by segments and by `mayDeliver`. A delivery carries its type; a reply in the customer's own conversation carries none.
    - **The preference page** is a signed link and a plain form, with no script.
    - **Merges carry opt-outs, not opt-ins.**
    - **People sees the details `contacts.personal_data` allows** (agents included, as in Intercom). Events and subscription types are for managers.
    - **Seen in Intercom** (read-only, nothing changed): its predefined segments (All users, All leads, Active, New), events with a tracked limit and archiving, and subscription types with consent and channel, which Relay matches. The Outbound list and a banner's summary (versions, rules, frequency and scheduling) are noted in `docs/OUTBOUND_STEP1.md` for O2.

12. **O2 decisions** (16 October 2026):
    - **Scope:** O1 to O3 (the brief's cut), unless asked for more.
    - **In-app messages are delivered when the messenger asks** (`/v1/messenger/due`, after boot and on each page change), at most one chat a page view. The subscription check for in-app is in `admit`, right before delivering; channel messages (from O4) are also checked by `mayDeliver`.
    - **An outbound chat is a conversation created closed,** from its sender, so it's nobody's work until they reply. Its first reply is exempt from "no replies once closed".
    - **The holdout is decided when a person first qualifies:** at a snapshot or event for fixed audiences, at the visit for ongoing ones. It needs a goal, and a re-entry of once or once a period.
    - **Goals are events.** Attribute-change goals wait for attribute history (phase 01).
    - **The lift is said only with 100 people in each group,** with its 95% interval. Full A/B testing (O5) is out of the current scope.

13. **O3 decisions** (20 October 2026):
    - **The Outbound area is for managers** (`workspace.manage`), in the strip after People, with built-in views (All, Live, Drafts, Paused) and a type filter. Saved views wait.
    - **Once shown, a banner stays** on every page its rules allow until closed (or it stops being live), and is counted once.
    - **Banners are drawn by the loader** in an open shadow root, in the brand's colours. Clicks and closes are recorded on the person's own entry only.
    - **The scope (O1 to O3) is complete.**

14. **O4 decisions** (18 December 2026, after "Outbound O4 to O9"):
    - **O4 is split in three,** one step and one PR each: **O4a**, email campaigns; **O4b**, posts in the
      messenger and audiences from a CSV upload; **O4c**, broadcasts over WhatsApp (approved templates
      only), SMS and Discord. O5 to O9 follow in order, each planned before it starts.
    - **An email campaign makes a conversation only when someone replies,** as Intercom does: the send is
      the person's ledger entry, and a reply opens a conversation that starts with the campaign email.
    - **Emails use built-in templates,** with no custom HTML.
    - **Seen in Intercom** (read-only, 18 December 2026; nothing changed, sent or published): Settings ›
      Outbound has Subscriptions, Newsfeeds, News labels, Customization and Email templates. Email
      templates are four built-in ones (Plain, Personal, Company, and a legacy Personal), one chosen as the
      workspace's default, plus custom templates from a visual designer or HTML. Customization lists
      domains excluded from click tracking ("universal links"). This account has only banners, so no email
      or post editor was opened (opening "New message" makes a draft).

## O4a: email campaigns (decided 18 December 2026; done locally, `docs/OUTBOUND_STEP4.md`; point 8 is O4d, below)

**What's there:** the engine (`admit`, caps, quiet hours, holdout, goals, versions), subscription types with
the signed preference page (`/v1/preferences/<token>`), and E3's sending: `channel_deliveries`, sent only by
`runDelivery` after `mayDeliver`, through the email adapter's `send`, with SES bounces and complaints becoming
suppressions, and test workspaces recording instead of sending. **What's missing:** a delivery isn't tied to a
conversation part yet; there's no unsubscribe header or link, no click or open tracking, no template, and no
postal address to put in a footer.

**Scope:**
1. **A third type, `email`** (flag `outbound_email_v1`, off by default): a subject, a preheader, the body in
   the composer's document format, a sender (a teammate) and a brand; one-off, ongoing, event-triggered and
   recurring as the engine allows. Publishing is refused, with the reason, while the brand's sending domain
   isn't verified (E3) or the brand has no postal address.
2. **Templates:** Plain (reads as a person's email), Personal (the sender's name and photo above), and
   Company (the brand's logo and colour as a header). Each brand picks its default; a message may pick
   another. The HTML is built by one fixed renderer from the document (no HTML from teammates), and the
   plain-text part is generated from the same document.
3. **Personalisation:** `{{first_name}}`, `{{name}}`, `{{company.name}}` and contact attributes, each with a
   required fallback, filled at send time from the contact's facts; an unknown placeholder is refused at
   publish.
4. **Delivery through the one path:** `channel_deliveries` gains `outbound_entry_id`; a row names either a
   part or an entry (a check enforces exactly one). `runDelivery` renders an entry's version and sends it
   through the email adapter's `send` after `mayDeliver`, so suppressions, subscriptions, the spend pause,
   test workspaces and SES feedback all apply unchanged. Large sends are the existing batched launch jobs
   at `max_per_minute`.
5. **Unsubscribing:** every email carries a signed link to the preference page in its footer and the
   one-click `List-Unsubscribe` and `List-Unsubscribe-Post` headers (RFC 8058, which Gmail and Yahoo
   require of bulk senders). The one-click POST opts the person out of that message's subscription type,
   is recorded with its history, and needs no page.
6. **Replies:** the Reply-To is the brand's inbound address with a token for the entry. A reply opens a
   conversation (open, on the team's normal routing) whose first part is the campaign email as the sender's
   outbound message, then the customer's reply; the entry is marked replied. Auto-replies and bounces never
   count (E2's rules).
7. **Clicks and opens:** links are rewritten to a signed Relay redirect that records the click on the
   person's entry and sends them on; domains listed in Settings › Outbound are left alone. Opens are an
   image request and are shown as approximate (mail apps fetch images on their own). Links pass the link
   policy (`assertLinksAllowed`) at save, as teammates' links do.
8. **A lead identified on the site:** a click to one of the brand's allowed websites carries a single-use
   token valid for 10 minutes. The messenger exchanges it at boot and continues as that lead. It never
   signs anyone in as a user: a user still needs their signed JWT, and the device stays unverified.
9. **A test send** to the teammate's own address, marked as a test, never counted or recorded on anyone.
10. **Numbers:** sent, delivered, opened (approximate), clicked, replied, unsubscribed, bounced and the
    goal against the holdout, in the message's stats and the reporting projection.
11. **Settings:** the brand's postal address (email footers) and default template, and the domains that
    skip click tracking, in Settings › Outbound.

**Not in O4a:** custom HTML templates, a visual template designer, A/B subject lines (O5), and sending from
addresses outside the brand's verified domain.

**Ships with:** migration 0131 and its rollback, seed (one draft campaign in the demo), unit tests (rendering,
plain text, placeholders, the one-click unsubscribe, the reply threading, the click token), an end-to-end
happy path (write, test-send, publish, the stand-in outbox gets it, a click and a reply land) and failure
path (publish refused without a verified domain; an opted-out contact gets nothing), a CHANGELOG entry and
`docs/OUTBOUND_STEP4.md`.

## O4b: posts in the messenger, and audiences from a CSV (done locally, 21 December 2026: `docs/OUTBOUND_STEP5.md`)

**Decided 21 December 2026:** a post opens as a full post; people can reply, as with chats; a CSV
matches existing people only; posts are text and links (no images) in this step.

**What's there:** in-app delivery when the messenger asks (`/v1/messenger/due`, after boot and on each
page change) through `admit`; chats as conversations made closed; banners kept until closed; O4a's
document with placeholders and fallbacks, and its "reply opens a conversation that starts with the
message" (`campaignThread`). **What's missing:** a long-form message type in the messenger, and any way
to aim a message at a list of people who share no attribute or tag.

**Scope:**
1. **A fourth type, `post`** (flag `outbound_post_v1`, off by default): a title (120 characters), a
   sender (a teammate), and a body in the same document as an email (formatting, links, placeholders
   with fallbacks; no images). In-app subscription types, send-time rules and every delivery mode, as
   for chats.
2. **Shown as a full post:** when it's due (at most one post a page view, and not while a chat opens),
   the messenger opens on the post: the sender's name, the title and the body, personalised. Closing
   it keeps it as a card at the top of Home until it's dismissed there (or stops being live); it's
   counted once. Seen when it's first shown, dismissed when they dismiss it. Links are recorded as
   clicks on their entry.
3. **Replies:** a reply box under the post. The first reply opens a conversation (open, normal
   routing) whose first part is the post as its sender's message, then the reply; the entry is
   marked replied, and the post's card in Home goes to that conversation from then on.
4. **Audiences from a CSV** (for every type): in the editor, "Upload a list" takes a CSV (2 MB and
   20,000 rows at most, a header row, an `email` or `user_id` column). Rows are matched to people
   already in Relay, by verified email first, then any email, then user id; nobody is created. The
   upload says how many matched and lists the unmatched rows to download, which aren't kept. The
   list becomes part of the audience (in the list AND the segment AND the rules); a list can be
   replaced, not edited. Lists are kept per message, and a person erased is gone from them.
5. **Numbers:** sent, seen, clicked, replied and dismissed, then the control group, not subscribed
   and waiting, and the goal against the holdout.

**How:** posts are a third in-app kind beside chats and banners in `/v1/messenger/due` (`duePost`, its
own `prepare` and `tries`, through `admit`), with the shown post's document rendered by the
messenger's existing `RichText` (no HTML). `campaignThread`'s "reply opens a conversation that starts
with the message" is shared with posts. The CSV is parsed by one RFC 4180 parser (`lib/csv.ts`) in
the API, under its own body limit; matched contact ids go in `outbound_list_members`, and
`audienceWhere` and `inAudience` both check membership, so the live size and the send agree.

**Not in O4b:** images in posts, reactions, a "news" space (O6), creating contacts from a CSV, and
lists shared between messages.

**Ships with:** migration 0132 and its rollback, seed (a post draft, and a small list on a draft),
unit tests (the post's checks, due and shown once, dismissing, replies opening a conversation, the
CSV parser and matching, membership in both the live size and the send, per workspace, the
rollback), an end-to-end happy path (a post set live, opened in the messenger, a link clicked and a
reply landing in the inbox; a CSV uploaded and its people counted) and failure path (an opted-out
person never sees it; a CSV with no email or user_id column is refused with the reason, and unmatched
rows are reported, not created), a CHANGELOG entry and `docs/OUTBOUND_STEP5.md`.

## O4c: broadcasts over WhatsApp and SMS (done locally, 21 December 2026: `docs/OUTBOUND_STEP6.md`)

**Decided 21 December 2026:** Discord is left out (it waits until a customer asks); an SMS broadcast
shows its estimated cost before it goes live, with the spend pause as the only stop; one step and one
PR.

1. **Two types, `whatsapp` and `sms`,** behind `outbound_broadcast_v1`, each also needing its channel's
   own flag (`channel_whatsapp_v1`, `channel_sms_v1`). Every audience, delivery mode, re-entry, cap,
   quiet-hours and holdout rule applies, through `admit`, as for email. Page rules don't apply.
2. **A WhatsApp broadcast is an approved template** of the brand's connected number, and nothing else
   (Meta allows no free text outside the 24-hour window). Each of its values is fixed text or a
   placeholder (first name, name, company, an attribute) with a fallback, filled per person and on one
   line, as Meta requires. It goes only to a number that opted in (`whatsapp_opt_ins`) and is subscribed
   to the message's WhatsApp subscription type. The editor shows the template's category, since Meta
   prices and reviews marketing and utility templates differently.
3. **An SMS broadcast is text** with the same placeholders (10 segments at most, counted after filling
   the longest fallbacks), sent from the brand's number for the person's calling code, else its default.
   It needs an SMS subscription type. "Reply STOP to opt out." is added to every broadcast text (carriers
   expect it of marketing texts) and counted in its segments. STOP and Twilio's 21610 already suppress
   the number.
4. **Who has a number:** the contact's phone (`contact_phones`; for WhatsApp, a WhatsApp identity's
   number too). Someone without one isn't sent anything, and the entry says why.
5. **The cost estimate** (decided): before Set live the editor shows the audience, segments per text
   and the estimated total, by calling code from Settings › SMS prices (labelled an estimate where none
   is set). Nothing else stops it: the spend pause holds automated sending at the limit, as now.
6. **Sending,** as email campaigns: a launch enters the audience as pending; the sweep admits them at
   the workspace's pace, each as a `channel_deliveries` row (purpose `campaign`) sent by
   `channel.deliver` after `mayDeliver`. The adapters' `prepare` takes the brand's number from the
   campaign instead of a conversation. Test workspaces record and send nothing, as for every channel.
   Delivered, read (WhatsApp) and failed come back on the entry, and a hard failure suppresses as now.
7. **Replies:** the first reply on that number within 7 days opens a conversation that starts with the
   broadcast as its sender's message, personalised, and marks the entry replied (shared with
   `campaignThread`). A WhatsApp reply opens the 24-hour window, as any customer message does.
8. **Numbers:** sent, delivered, read (WhatsApp), replied, unsubscribed, failed, then the control
   group, not sent (not subscribed, not opted in, no number) and waiting, and the goal.

**Not in O4c:** Discord; test sends (teammates have no phone number in Relay); media in WhatsApp
templates (headers and buttons); MMS; writing a new template from the editor (templates stay in
Settings › WhatsApp, with Meta's review).

**Ships with:** migration 0133 and its rollback, seed (an SMS draft to "Offers by SMS", a WhatsApp
draft with the demo's approved template), unit tests (the checks, placeholders in values, opt-in and
subscription, segments and the STOP line, the estimate, delivery through the gate with the stand-ins,
statuses, replies opening a conversation, per workspace, the rollback), an end-to-end happy path (each
broadcast set live, sent through the stand-in, replied to, the conversation in the inbox) and failure
path (a number that didn't opt in, or texted STOP, gets nothing, with the reason; an SMS over 10
segments can't go live), a CHANGELOG entry and `docs/OUTBOUND_STEP6.md`.

## O5: A/B tests and the goal's readout (done locally, 22 December 2026: `docs/OUTBOUND_STEP7.md`)

Decided on 22 December 2026: variants differ in **content only**; **two** of them, A and B; at the
sample size the readout **reports, and a manager chooses**; the **message's goal** decides.

1. **A test is part of a message's definition** (`test`: B's content, the expected goal rate and the
   smallest difference worth finding). A's content is the message's own. Every type can be tested:
   - a chat's text;
   - a banner's text and button;
   - a post;
   - an email's subject, preheader and body;
   - a text's wording;
   - a WhatsApp broadcast's template and values.

   Audience, sender, brand, schedule, rules, caps and the control group are shared. A test needs a
   goal, as a control group does, and a re-entry of once or once a period.
2. **The split:**
   - People outside the control group are split 50/50 into A and B.
   - It's a second stable hash of the person and the message, so nobody switches, as with the holdout.
   - Their entries carry `variant` `a` or `b`; the control group stays `control`.
   - Each consumer of the content (the chat, the banner, the post, the email, the text, the WhatsApp
     template, the test workspace's record) takes it from the entry's variant.
3. **The sample size is fixed when the test goes live:**
   - It's the two-proportion size for 80% power at 5% significance (two-sided). It comes from the
     expected rate and the smallest difference, in percentage points (defaults 10% and 5 points).
   - It's stored in the live version. The editor shows it as the numbers are typed.
4. **The readout is honest:**
   - Only people whose goal window has closed count towards the sample; a later conversion can
     still come.
   - Until both A and B have the sample, it says "Not enough data yet: N of M in each". There's no
     early winner, and no percentages that look like one.
   - At the sample, a two-proportion test says "B reached the goal more often: X points (between
     L and H)" (or A), or "No clear difference between A and B".
   - Each variant's lift against the control group is said as today (100 in each group, its 95%
     interval).
5. **A manager chooses** ("Send only A", "Send only B", at any point; the readout shows whether
   that's backed):
   - It makes a new version with the chosen content as the message's own, and no test.
   - People already in keep their variant (decision 7). The test's readout stays on the message.
6. **A running test's content is locked:** while the live version has a test, A's and B's content
   (and its size and goal, which decide it) can't change. Choose a winner ("Send only A" ends it on
   A) to edit again. This stops a mid-test edit from mixing two tests into one result.
7. **Not in O5:**
   - more than two variants;
   - testing anything but content;
   - switching to the winner automatically;
   - "test on a share, then send the winner";
   - engagement numbers (opens, clicks, reads) as the measure;
   - sequential testing that can stop early.

**Ships with:** migration 0134 (the variant check allows `a` and `b`; the flag `outbound_ab_v1`, off)
and its rollback (A/B entries become `message`, live tests end on A), seed (a banner with a test),
unit tests (the split is stable and about even, the sample size, the readout before and at the
sample, each type's content by variant, choosing a winner, the lock, cross-workspace, the
rollback), an end-to-end happy path (a test set live, both variants delivered, the readout, a winner
chosen) and failure path (no goal, a locked edit, too small a difference, each refused in words), a
CHANGELOG entry and `docs/OUTBOUND_STEP7.md`.

## O6a: news items in the messenger (done locally, 23 December 2026: `docs/OUTBOUND_STEP8.md`)

Decided on 23 December 2026: O6 is split in two, **O6a news** then **O6b surveys** (planned when O6a
is merged), one PR each. News lives in **its own News space**; a pushed item shows as an **unread
badge and a card at the top of Home**, and the messenger doesn't open by itself; an item is **text
and links, with emoji reactions** (no images).

1. **A seventh type, `news`** (flag `outbound_news_v1`, off by default): a title (120 characters), a
   sender (a teammate) and a body in the posts' document (formatting, links, placeholders with
   fallbacks; no images), and `push` (whether to notify the audience).
2. **Browsing:** while it's live, an item is in the News space of everyone its audience matches (the
   segment AND the rules AND a list), newest first, each opening as the full item, personalised. It
   stays there until it's paused, archived or past its stop time. Reading an item is what the
   person asks for, not a message sent, so it needs no subscription and counts against no cap; it's
   recorded once per person (read). Editing a live item makes a new version, and the News space
   always shows the live one.
3. **Pushing** (`push`): for people its audience matches, the item goes through `admit` when the
   messenger asks what's due (subscription type, caps, quiet hours and re-entry once, as posts).
   Admitted, it's unread: the News tab shows how many unread items they have, and those items sit
   at the top of Home until opened. Opening one marks the entry seen. Without `push`, Home shows the
   newest item as a card.
4. **Reactions:** one of five emoji (👍 ❤️ 🎉 😄 😮) per person per item, changed or taken back at
   any time. The item shows each emoji's count; the editor shows them too.
5. **What doesn't apply to news:** delivery modes (an item is shown while it's live), page rules,
   A/B tests and a control group (both need people kept from the item, and browsing can't). Each is
   refused in words. A goal is allowed and is measured on the people it was pushed to.
6. **The News space** is a tab after Home, shown while `outbound_news_v1` is on and the person has
   at least one item to read (an empty News tab helps nobody). Settings › Messenger doesn't list it
   in this step: placing or hiding it per audience waits until someone asks.
7. **Numbers:** read, reactions by emoji, pushed (sent, seen, not subscribed, capped) and the goal,
   with the audience's live size in the editor as for every type.

**How:** `news` is an in-app kind beside chats, banners and posts. `dueNews` pushes through `admit`;
`newsFor` lists the live items a person's audience matches (`inAudience`, the one rule); reads and
reactions are one row per person and item in `outbound_news_views`, which is in `server/test-copy.ts`
and `server/erasure.ts`. The messenger's routes (`/v1/messenger/news`, an item, read, react) only
reach the session's own person and workspace.

**Not in O6a:** images and video, news labels and several newsfeeds, comments, pushing by email,
surveys (O6b).

**Ships with:** migration 0135 (the type check allows `news`, `outbound_news_views`, the flag off)
and its rollback (live news paused and their pending entries suppressed, views kept), seed (a
live news item for signed-in users, pushed, and a draft), unit tests (the checks and refusals,
browsing by audience, push through `admit` with the subscription, read and unread, reactions,
cross-workspace, erasure, the rollback), an end-to-end happy path (an item set live and pushed:
the badge, the Home card, reading it, reacting, the editor's numbers) and failure path (someone
outside the audience has no News tab; an opted-out person can read it but gets no badge; an item
without a title can't go live, and the editor offers no control group or A/B test, which the API
refuses in words), a CHANGELOG entry and `docs/OUTBOUND_STEP8.md`.

## O6b: surveys in the messenger, and after a conversation closes (done locally, 23 December 2026: `docs/OUTBOUND_STEP9.md`)

Decided on 23 December 2026: surveys are split in two. **O6b** (this step) is the survey itself, in
the messenger and after a conversation closes; **O6c** adds surveys by email. The after-close
survey's 1 to 5 answer **is the conversation's rating**. In the messenger a survey is **a small card
above the launcher**; after a close it's **inside the conversation**. Results are **on the survey
itself, with a CSV export**; the Reports dataset comes later.

Why now: the server accepts a rating and the CSAT report reads it, but nothing in the messenger asks
for one, so live CSAT counts only imported ratings.

1. **An eighth type, `survey`** (flag `outbound_survey_v1`, off by default): a title, a sender, 1 to
   10 questions and a thank-you line, in plain text.
2. **Questions:** rating (1 to 5), NPS (0 to 10), multiple choice (one or several of 2 to 10),
   dropdown (one of 2 to 50), free text (2,000 characters). Each can be required or skippable, and
   has an id that never changes, so results survive an edit.
3. **Branching:** each question can have rules ("at most 3", "is Billing", "answered") that go to a
   LATER question or to the end; otherwise the next one. Only forward, so a survey always ends. One
   function in `lib/survey.ts` decides the next question, for the server, the messenger and the editor.
4. **In the messenger:** the existing deliveries (once, ongoing, on an event, recurring), page rules,
   caps, quiet hours and subscription, through `admit`. The card stays across pages until it's
   finished or dismissed. It never takes focus or opens the messenger, and waits while a chat or post
   is opening. It's in Relay's own frame, so the host page can't read the answers.
5. **After a conversation closes** (a new delivery, `close`, for surveys only): the first question is
   the 1 to 5 rating. Closing enters the customer, at most once per conversation; it shows inside the
   conversation while it's closed, and for 7 days. Only messenger conversations the customer wrote
   in: not internal tickets, merged conversations or blocked people. Also through `admit`.
6. **Answers** are saved as each is given, so an unfinished survey still counts what was answered. A
   response stays on the version it started. The server checks every answer against its question and
   the path taken.
7. **Results on the survey:** shown, started, completed and dismissed; each question's answers; the
   NPS score (9 to 10 less 0 to 6) with its count; free text, newest first; a link to the
   conversation. The CSV export is recorded in the audit log, and cells that could run as formulas
   are made safe.
8. **Not in O6b:** email (O6c), the Reports dataset, A/B tests of surveys (refused in words), images,
   going back to an earlier question.

**How:** migration 0136 widens the type check and adds `survey_responses` (one per entry) and
`survey_answers`, both with row-level security, in `server/test-copy.ts`, `server/erasure.ts` and the
person's data export. `server/outbound-surveys.ts` holds the logic. The rollback pauses live surveys
and suppresses waiting entries; responses and ratings stay.

**Ships with:** seeds (a live NPS survey and an after-close one), unit tests (questions, every branch
rule, forward-only, versions, merges, another workspace refused, erasure, rollback, CSV), an e2e
happy path (a branch taken on the card; an after-close rating reaching the CSAT report) and failure
path (a refused survey, a lost connection mid-answer, a dismissal), a CHANGELOG entry and
`docs/OUTBOUND_STEP9.md`.

## O6c: surveys by email (done locally, 24 December 2026: `docs/OUTBOUND_STEP10.md`)

Decided on 24 December 2026:
- Where a survey is asked, the messenger or an email, is **a choice on the survey**, not a block in
  an email campaign.
- Pressing an answer in the email opens a page with it chosen, **kept only with Next**, since mail
  scanners open every link.
- After a close, a survey by email is **only for conversations that are by email**; the messenger's
  are asked in the messenger.
- It's sent **an hour after the close, if the conversation is still closed**.

Smaller choices: links work for 30 days; the first answer after a close is the conversation's
rating; a reply to that email goes back to its conversation, and any other starts one; the page
needs no JavaScript and is in the brand's colour. Flag `outbound_survey_email_v1`, migration 0137.
Not in O6c: surveys by text or WhatsApp, A/B tests, and emailing people who ignored a messenger survey.

## O7: tooltips and checklists (decided 24 December 2026)

Two steps, each behind its own flag, off by default: **O7a**, tooltips, and **O7b**, checklists.

1. **An element is found by** a tag its developer adds (`data-relay-target`), a CSS selector, or the
   text on a button or link. Pointing and clicking on the site itself comes with product tours (O8).
2. **Tooltips don't count towards the limits:** people open them themselves. Someone who has opted
   out doesn't get them.
3. **A checklist is on the messenger's Home,** with its progress, and opens to the whole list. It
   never opens by itself.
4. **A task is done by an event,** including one that has already happened. One with no event has
   "Mark as done". Once done, it stays done.

**O7a, tooltips** (done locally, 24 December 2026: `docs/OUTBOUND_STEP11.md`): a title, text and link on
an element of the customer's page. It follows its element, goes when the element does, and says on
the message when people's pages don't have it. Flag `outbound_tooltip_v1`, migration 0138.

**O7b, checklists** (done locally, 24 December 2026: `docs/OUTBOUND_STEP12.md`): up to 10 tasks in
order, each with a link or a help article; progress kept between visits and after signing in; who
started, who finished, and where people stop. Flag `outbound_checklist_v1`, migration 0139.

Not in O7: images or video in tooltips, A/B tests of either, tasks that start a product tour (O8).

## O8: product tours (decided 24 December 2026)

Two steps, each behind its own flag, off by default: **O8a**, tours, and **O8b**, building them by
pointing and clicking on the customer's own site.

1. **Starting a tour.** By itself, once a person, on chosen pages, within the message limits and quiet
   hours; from a checklist's task; or from a button on the site, as often as people like. Tours people
   start themselves don't count towards limits.
2. **Moving on, chosen for each step.** A button, pressing the highlighted element, or an event from
   the site.
3. **Branching.** Up to three buttons on a step, each going to a chosen step or ending the tour.
4. **Across pages.** It goes on where they left off in the same tab, and ends if they close the tab or
   leave it for 30 minutes.

From the plan above: when a step's element isn't on the page, the tour ends quietly, says which step it
was, and never disturbs the site.

**O8a, tours** (done locally, 24 December 2026: `docs/OUTBOUND_STEP13.md`): up to 20 steps written in
Relay, their elements found as tooltips' are, and results: who started, who finished, and where people
stop. Flag `outbound_tour_v1`, migration 0140.

**O8b, the builder** (decided 25 December 2026; done locally, 25 December 2026:
`docs/OUTBOUND_STEP14.md`): "Build on your site", from a tour or a tooltip, opens a page of the site in
a new tab with Relay's panel at its side. Elements are chosen by pressing them, which the page never
hears of; up to three ways to find each again are worked out, with a warning when one finds several
things or looks likely to break. Steps are written in the panel, the page can be used as usual in
between, and "Try it" plays the tour or tooltip on the real page. Flag `outbound_builder_v1`, migration
0141. Decided:

1. **Drafts only.** Setting live happens in Relay.
2. **Safe access.** The link works once, for one teammate and one message, only on the brand's allowed
   websites, and ends after two hours. The panel is Relay's own page in a frame, so the site's code
   can't read the Relay sign-in.
3. **No lost edits.** If the draft changed meanwhile, it's said, and nothing is saved over unasked.
4. **The visit doesn't count.** No Relay messages show in that tab, and the teammate isn't recorded as a
   visitor.

Not in O8b: building on a phone, and elements inside embedded frames.

Not in O8: images or video in steps, A/B tests of tours, mobile apps.

## O9: series (decided 25 December 2026)

A series is a planned path of messages that each person goes through, drawn on the same kind of canvas as
workflows: messages, waits (a set time, or until something happens), conditions, splits by percentage, and
exits. It shows how many people are at each step; for each person, where they are and why they took each
path; and the goal against a control group who get nothing from it. Unsubscribes, quiet hours and message
limits apply as ever: a message that hits a limit waits, and someone unsubscribed skips that message and
carries on. People already in a series finish the version they started, and pausing holds everyone where
they are. Decided:

1. **Two parts, merged separately.** **O9a** is the series itself. **O9b** is the links to workflows: a
   workflow action that starts a series, triggers for someone joining or leaving a segment, and a page
   visit starting a conversation. Each has its own flag, off by default.
2. **Messages are written inside the series,** with the existing editors: chats, banners, posts, emails,
   texts, WhatsApp messages, surveys and tours. Not news, tooltips or checklists.
3. **Leaving.** People leave as soon as they reach the goal or stop matching who it's for, and go through
   once unless repeats are allowed.
4. **Never seen.** A message in the messenger or on the site waits 7 days to be seen (changeable), then
   they go on by a "not seen" path.

**O9a** (done locally, 25 December 2026: `docs/OUTBOUND_STEP15.md`): flag `outbound_series_v1`, migration
0142.

**O9b** (done locally, 25 December 2026: `docs/OUTBOUND_STEP16.md`): flag `outbound_workflows_v1`,
migration 0143. Decided on 25 December 2026:

1. **Someone has no open conversation.** Relay starts one only if the workflow sends them a message, and it
   stays closed until they reply, as with outbound chats. A workflow that only does internal things doesn't
   run for them.
2. **Starting a conversation counts as an outbound message.** A subscription type is chosen on the trigger.
   Unsubscribes, quiet hours and message limits apply, and the workflow doesn't start if they block it. Each
   person gets it once per workflow, unless repeats are allowed after a number of days.
3. **Only real changes to a segment count.** People already in it when the workflow goes live don't set it
   off, and neither does editing its rules. Joining or leaving is noticed within about five minutes.
4. **The series keeps its own rules.** "Start a series" works only if it's live, the person matches and they
   haven't been through it (unless it allows repeats). Otherwise the workflow carries on and its log says
   why. A series gets a new way in: "Only when a workflow starts it".

## O4d: recognising someone who comes from an email (decided 26 December 2026; done locally, `docs/OUTBOUND_STEP17.md`)

O4a's point 8, changed. Agreed:
1. **Relay suggests and a teammate confirms.** The visitor sees nothing, and nothing changes until then.
2. **The link is limited:** 10 minutes, the brand's allowed websites, the first device from each email, and
   never a device already tied to a known person.
3. **"Yes" can be undone,** the device still counts as not signed in, and if someone else signs in there it's
   separated from the person first.
4. **It covers signed-up users too,** not only leads.

Handoffs: `docs/OUTBOUND_STEP1.md` (O1), `docs/OUTBOUND_STEP2.md` (O2), `docs/OUTBOUND_STEP3.md` (O3), `docs/OUTBOUND_STEP4.md` (O4a), `docs/OUTBOUND_STEP5.md` (O4b), `docs/OUTBOUND_STEP6.md` (O4c), `docs/OUTBOUND_STEP7.md` (O5), `docs/OUTBOUND_STEP8.md` (O6a), `docs/OUTBOUND_STEP9.md` (O6b), `docs/OUTBOUND_STEP10.md` (O6c), `docs/OUTBOUND_STEP11.md` (O7a), `docs/OUTBOUND_STEP12.md` (O7b), `docs/OUTBOUND_STEP13.md` (O8a), `docs/OUTBOUND_STEP14.md` (O8b), `docs/OUTBOUND_STEP15.md` (O9a), `docs/OUTBOUND_STEP16.md` (O9b), `docs/OUTBOUND_STEP17.md` (O4d).

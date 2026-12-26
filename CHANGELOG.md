# Changelog

## Unreleased: Ready for Relay's own hosting

- **Relay can move off ChatGPT Sites,** onto its own Cloudflare account with its database in London. Nothing
  is deployed yet (`docs/HOSTING_PLAN.md`).
- **One command prepares a deployment:** its keys, its database, its settings, and a check that says what
  isn't ready (`npm run deploy`).
- **A rehearsal on your own computer** of a new customer's first day, on Cloudflare's runtime
  (`npm run hosted:rehearsal`). It found seven faults, all fixed.
- **Fixed:** a message or webhook that failed to send is now tried again after a pause each time, not five
  times at once.
- **Fixed:** the conversation list keeps up in a busy workspace.
- **Fixed:** without AI set up, a customer waiting for Zoe is handed to your team.

## Unreleased: See who came from an email

- **Know whose email brought a visitor,** behind `outbound_recognise_v1` (off by default). When someone clicks
  a campaign email and writes to you on your website, the conversation says who the email was sent to.
- **You decide.** Choose "Yes, it's Dana" to join them to Dana's record, or "No". The visitor isn't told, and
  nothing changes until you answer.
- **Safe with forwarded emails.** Only the first device from each email is suggested, it never sees Dana's
  other conversations, and it's separated from her if somebody else signs in there.
- **Changed your mind?** Separate them again at any time.

## Unreleased: Workflows that start conversations

- **Run a workflow when someone joins or leaves a segment,** behind `outbound_workflows_v1` (off by
  default). It's noticed within about five minutes, and only real changes count.
- **Let a workflow start the conversation** when someone opens a page, or joins or leaves a segment, and has
  none open. The messenger opens on it, and it stays closed for your team until they reply.
- **It counts as an outbound message,** so unsubscribes, quiet hours and message limits apply. Each person
  gets it once, or again after the days you choose.
- **Start a series from a workflow,** with a new step, and make series that only a workflow can start.
- **The run log says why not:** who a workflow didn't start for, and what stopped it.

## Unreleased: Series

- **Plan a path of messages once, and each person goes through it by themselves,** behind
  `outbound_series_v1` (off by default). It's in Outbound › Series, on a canvas like the workflow
  builder's.
- **Join messages with waits and choices:** wait a set time or until something happens, send people
  different ways by what you know about them or what they did, or split them by percentage.
- **Write each message where it's used:** chats, banners, posts, emails, texts, WhatsApp messages,
  surveys and tours. Unsubscribes, quiet hours and message limits apply as they do everywhere.
- **People leave at the right moment:** as soon as they reach the goal, or stop matching who it's for.
- **See what happens and why:** how many people are at each step, one person's whole path with the reason
  for each turn, and the goal against a control group who get nothing.
- **Change it safely.** People already in a series finish the version they started, and pausing holds
  everyone where they are.

## Unreleased: Build on your site

- **Build tours and tooltips on your real pages,** behind `outbound_builder_v1` (off by default). "Build
  on your site" opens a page of your website in a new tab, with Relay's panel at its side.
- **Choose an element by pressing it.** It's outlined, and nothing on your page is pressed. Relay works
  out up to three ways to find it again, and warns you when one is likely to break.
- **Write the steps where they'll be seen,** use your site as usual in between, even on another page, and
  press "Try it" to see it as customers will. Nothing there is counted, and you aren't recorded as a
  visitor.
- **Safe to use:** the link works once, only on your own websites, and ends after two hours. It changes
  only the draft: you set it live in Relay.
- **Nobody's work is lost.** If someone changed the draft meanwhile, Relay says so and asks which to keep,
  in the panel and in the message editor.
- **Fixed:** "Set live" no longer goes ahead when your last changes couldn't be saved.

## Unreleased: Product tours

- **Show people round your site, step by step,** behind `outbound_tour_v1` (off by default). A tour has
  up to 20 steps, each beside an element of a page or in the middle of the window.
- **It moves on as they do:** when they press a button on the step, press the element it points at, or
  do something your site tracks. A step can offer up to three choices.
- **It goes on across pages** in the same tab, and takes people to the page a step is on.
- **Start it your way:** by itself, once a person; from a checklist's task; or from a button on your
  site, as often as people like. Tours people start themselves don't count towards message limits.
- **It never gets in the way.** Your page isn't changed or blocked. If a step's element isn't there, the
  tour ends quietly and Relay tells you which step it was.
- **See where people stop:** who started, finished, closed or left it, step by step.

## Unreleased: Choose the launcher's icon

- **The launcher has an icon of its own.** The ✦ gives way to a smiling R in your brand's colour. It
  smiles wider when people point at it, hops when a message arrives, and turns into an arrow while the
  messenger is open.
- **Choose another in Settings › Messenger › Widget › Appearance › Launcher icon** (behind
  `messenger_v3`): Split smile, Open line, or Peek, whose eyes follow the pointer.
- **Your logo can smile.** An uploaded logo becomes a face in a speech bubble, and its smile opens into
  a laugh at a new message. Or show it in a plain speech bubble, or on its own as before.
- **A logo you already had stays exactly as it was** until you choose otherwise.
- **There is always an icon.** If a site can't load your logo, the smiling R stands in.
- **The messenger's window matches its launcher.** Without a Home logo, the header shows your launcher's
  icon or logo. Zoe has a smiling face of her own when you haven't given her a picture.
- **The messenger's tabs have a matching set of icons:** Home, Messages, Tickets, News and Help.
- **The preview is the launcher itself,** at rest, with a new message and open.
- People who ask their device for less motion get still icons.

## Unreleased: Checklists

- **Show people what to do first,** behind `outbound_checklist_v1` (off by default). A checklist has up
  to 10 tasks in order, each with an explanation and a button to a page of your site, another
  address, or a help article that opens inside the messenger.
- **It's on the messenger's Home,** with its progress. It never opens by itself.
- **Tasks are ticked off by what people do on your site,** including what they did before. A task
  with no event has "Mark as done". Once done, a task stays done.
- **Progress is kept** between visits, and after a visitor signs in.
- **See how far people get:** who got it, opened it, started and finished, and for each task how many
  have done it and how many stopped there.
- **Checklists don't count towards message limits.** Anyone who has opted out of the subscription type
  doesn't get them.

## Unreleased: The inbox's status count stays

- **Pressing the view you're already in** no longer turns the count beside its status, such as "3 Open",
  into "…".

## Unreleased: A/B-tested messages in Reports

- **Reports' outbound numbers now count messages with an A/B test.** Everyone sent version A or B was
  left out of messages sent, seen, replied to, clicked and closed. Past periods are corrected too,
  because each report is worked out from the messages themselves. The control group still isn't counted.

## Unreleased: Tooltips

- **Put a hint on any button or part of your site,** behind `outbound_tooltip_v1` (off by default). A
  tooltip has text, and an optional title and link, in your brand's colour.
- **It opens as people point at the element** or reach it by keyboard, or from a small "?" beside it.
  On phones people always get the "?".
- **Say which element in up to three ways:** a tag your developer adds (`data-relay-target`), a CSS
  selector, or the text on a button or link. The first that's there is used.
- **A tooltip never floats over nothing.** If its element is gone, covered or scrolled away, so is the
  tooltip. If people's pages don't have the element, the message says so, and since when.
- **Tooltips don't count towards message limits** or wait for quiet hours, because people open them
  themselves. Anyone who has opted out of the subscription type doesn't get them.
- **Pages without a tooltip load nothing more:** the code for them is fetched only when there is one.

## Unreleased: Surveys by email

- **Ask a survey by email,** behind `outbound_survey_email_v1` (off by default). A survey has a new
  choice, "Ask in": the messenger or an email. By email it also has a subject, a brand, a template
  and an introduction, and "Send a test".
- **The first question is in the email.** Pressing an answer opens a page with it chosen, and the
  rest follow one at a time. An answer is kept when they press Next, because mail scanners open
  every link in an email. The page works without JavaScript, in light and dark and in eight languages.
- **After a conversation by email closes,** its customer can be asked how it went, an hour later and
  only if it's still closed. The first answer becomes the conversation's rating, as in the messenger.
  Mailing lists aren't asked.
- **A reply to that email goes back to the conversation** and opens it again. A reply to any other
  survey starts a new one.
- **Links work for 30 days,** for that person's survey only. Subscription types, unsubscribing, caps
  and quiet hours apply as for any email.

## Unreleased: Surveys

- **Ask customers questions in the messenger,** behind `outbound_survey_v1` (off by default): up to
  ten of a 1 to 5 rating, NPS, multiple choice, a dropdown or free text, one at a time.
- **Answers choose the next question.** A rule sends an answer to a later question or to the end.
  "Try it" in the editor goes where a customer would, and keeps nothing.
- **A small card above the launcher.** It never opens the messenger or takes the focus, and stays from
  page to page until it's finished or closed. Your site can't read the answers.
- **Or after a conversation closes,** inside that conversation, for 7 days. The first answer, 1 to 5,
  becomes the conversation's rating, so the CSAT report now counts what customers say in Relay.
- **Results on the survey's page:** how many were shown it, started and finished, each question's
  answers, and the NPS score. Export every response as a CSV; the audit log records each export.
- **Each answer is kept as it's given,** so unfinished surveys count too. Subscription types, caps
  and quiet hours apply. Surveys can't be A/B tested yet.

## Unreleased: News items

- **Post news to the messenger,** behind `outbound_news_v1` (off by default). Everyone in an item's
  audience finds it in a new News tab, newest first, for as long as it's live.
- **Reading never needs a subscription** and never counts against a cap: people open News
  themselves.
- **Notify the audience if you want to.** A notified item counts as unread on the News tab and the
  launcher, and stays at the top of Home until it's opened. Notifying goes through the item's
  subscription type and the caps, like any message. Without it, Home shows the newest item.
- **People react** with 👍 ❤️ 🎉 😄 or 😮, one each, and can change or take it back. The editor
  shows who read the item, its reactions, and how many were notified.
- **News items have no control group or A/B test,** since anyone in the audience can open News.
  They can have a goal.
- **One person, one reader.** What someone read and reacted to as a visitor stays theirs once they
  sign in: they aren't notified again or counted twice. Their data export lists both.

## Unreleased: Fixes

- **A renamed workspace shows at once** in the account menu, for you and for every teammate with
  Relay open. It used to keep the old name until something else changed in the inbox.
- **A conversation opened from outside the list shows its title and details:** a tracker you've just
  made, or one from a notification or a link. It could say only "Conversation".
- **Your workload count keeps up on a busy workspace.** It could stay out of date while other
  conversations kept changing.
- **A report's details show in full.** Point at a number's ⓘ and what it counts floats over the page,
  where it used to be cut off by its own card. A click or tap keeps it open; Escape closes it.
- **The screen stays still while you scroll a conversation.** Long details beside it made the whole
  page scroll, leaving the inbox half off the screen.

## Unreleased: A/B tests

- **Any outbound message can test two versions of its content,** behind `outbound_ab_v1` (off by
  default): a chat, banner, post, email, text or WhatsApp broadcast. Everything else is shared.
- **Half the people get A and half get B,** each always the same one. The control group still gets
  nothing. The message's goal decides the test.
- **The editor says how many people each version needs** to find the difference you care about, from
  the goal rate you expect. While the test runs, its versions and goal can't change.
- **The readout waits for enough people.** Until both versions have them (people whose goal window
  has closed), it says how far along they are, with no early winner. Then it says which reached the
  goal more often, by how much, or that there's no clear difference.
- **You choose the winner** with "Send only A" or "Send only B". People already in keep their version.

## Unreleased: Broadcasts by text and WhatsApp

- **Outbound can send texts and WhatsApp messages** to the people you choose, behind
  `outbound_broadcast_v1` (off by default), while the channel is on.
- **A text** is written in the composer with the same placeholders as emails. The editor shows its length
  in characters and segments, up to 10. It goes from the brand's number in each person's country, else its
  default. "Reply STOP to opt out." is added unless it already says STOP. It needs an opt-in subscription
  type, so nobody is texted until they've agreed.
- **See what a text will cost before it goes live:** beside the audience's size, the editor estimates the
  total from each number's country and your prices in Settings › SMS (or Relay's rough ones, and says
  so). The spend limit still pauses sending.
- **A WhatsApp broadcast** is one of your approved templates, with each value fixed text or a placeholder.
  It goes only to numbers that opted in.
- **A reply within 7 days comes to the inbox** as a conversation that starts with the broadcast. STOP opts
  the number out and counts as unsubscribing.
- **Its numbers:** sent, delivered, read (WhatsApp), replied and unsubscribed. Anyone not sent it is listed
  with the reason: not subscribed, opted out, not opted in, or no number.

## Unreleased: Posts in the messenger, and audiences from a CSV

- **Outbound can show posts in the messenger,** behind `outbound_post_v1` (off by default). A post has a
  title, a sender and a body written in the composer, with the same placeholders as emails. It holds text
  and links, but no images yet.
- **The messenger opens on a new post** for the people it reaches, personalised, with a reply box. Once
  closed, it stays as a card at the top of Home until they dismiss it. It's counted once.
- **A reply comes to the inbox** as a conversation that starts with the post they read.
- **Its numbers:** sent, seen, clicked, replied and dismissed.
- **Any message can be aimed at a list:** upload a CSV (2 MB and 20,000 rows at most) with an email or
  user_id column. Only people already in Relay are matched, and nobody is added. Rows that matched nobody
  can be downloaded straight after the upload; they aren't kept. The audience is the list and the
  segment and the rules. Uploading again replaces the list from the next publish.

## Unreleased: Email campaigns in Outbound

- **Outbound can send emails** to the people you choose, behind `outbound_email_v1` (off by default). Write
  a subject, preview text and the body in the composer, with placeholders such as first name, company
  name or any attribute, each with a fallback for people it isn't known for. Choose who it's from, the
  brand, and a template: Plain, Personal (the sender's name above) or Company (the brand's logo and
  colour). Send yourself a test first; it goes to your sign-in address, marked "[Test]".
- **It can't go live until the brand can send:** its domain proven in Settings › Email and its postal
  address set in Settings › Outbound. The editor lists what's missing from the start.
- **Every email lets people leave in one click,** from their mail app (the List-Unsubscribe headers Gmail
  and Yahoo ask bulk senders for) or from the footer's link to their preferences. Nothing is sent to
  anyone who said no to the message's subscription type, has no email address, or whose address bounced.
- **A reply comes to the inbox** as a conversation that starts with the email they got.
- **Its numbers:** sent, delivered, opened (approximate), clicked, replied, unsubscribed and bounced. Links
  to the domains you list in Settings › Outbound aren't tracked.

## Unreleased: Copilot in one menu in the composer

- **Copilot's actions are in one Copilot menu** above your reply, after Macros: Suggest reply, Ask
  copilot, Summarize, Similar conversations, Translate to (the customer's language) and Writing help.
  Before, each had its own button, and in a narrow conversation they took four lines above the
  message. Now the row stays on one line: in a narrow composer the Copilot menu, like Side
  conversation and Macros, shows just its icon, with its name in the tooltip.
- **Catch up (3 new)** still appears as its own button, beside the menu, when there's something new.
- While copilot is paused, the menu says why when you point at it, and its actions can't be chosen.
- The help article "The agent copilot" and the inbox's pictures show the new menu.

## Unreleased: The inbox on a laptop screen: room for the conversation, and Send beside the formatting

- **The conversation keeps its room** (440 pixels) with the inbox menu, the list and the details panel
  all open. At 1280 pixels wide it had about 350. Now, when the list is already at its narrowest, the
  inbox menu is put away for the time being. "Show menu" and the menu's edge still bring it back over
  the page. Your choice to keep it open isn't changed, and the menu returns when the window is wider or
  the details panel closes.
- **In a smaller window** (about 1,000 to 1,110 pixels) that still isn't enough, so the details panel is
  put away too. **Details** (or I) then shows it over the conversation; its close button or Escape puts
  it away. It's back beside the conversation as soon as there's room. Below 1,000 pixels the details
  panel used to be hidden with no way to see it; now Details shows it there too.
- **Send no longer covers the formatting buttons.** In a narrow composer, the quote, code block and image
  buttons were drawn under Send. Send now sits beside them when both fit, and on its own line below
  them when they don't.

## Unreleased: The composer's buttons stay on one row

- **Macros is back beside Reply.** With the details panel open, the conversation is at its 440 px
  least and the composer's top row can't fit four labelled buttons. Since the resizable list, Macros
  dropped alone onto a second row; before that it ran past the composer's edge and was cut off. Now,
  in a narrow composer, Side conversation and Macros show just their icons (their names stay in the
  tooltip and for screen readers), and the "Visible to the customer" hint shortens before any button
  moves. A wider conversation shows the full labels as before.

## Unreleased: The agent copilot: suggested replies, Ask copilot, summaries, catch-up, writing help, translation, titles and topics, and similar conversations

- **Suggest reply** drafts a reply to the customer from your knowledge, written into a panel above the
  reply as it's generated, with its sources. **Insert into reply** adds it to your draft without the
  citations, marked "Written by copilot" until you edit it. What you send is your own reply.
- **Ask copilot** answers your questions about the conversation from everything teammates may read,
  internal articles included. Only you see it.
- **When your knowledge has nothing,** copilot says so and gives only general help. A text that fails
  its safety checks is withdrawn, with the reason.
- **Settings › Copilot:** each capability on or off for the workspace or for one teammate, and the
  month's tokens. Copilot comes with full seats at no charge; limited seats don't have it.
- **A monthly budget:** set a limit on the new "Copilot tokens" meter on Usage. At the limit (or the
  spend cap, or with an invoice unpaid) copilot pauses and says why. Copilot's tokens are never invoiced.
- Copilot uses your own AI provider when you've connected one. What it sends is redacted when your
  workspace redacts what goes to model providers, and recorded with its tokens.
- **Summarize** writes a short summary of the conversation, internal notes included, for you only. Add it
  as an internal note if the team should keep it. Asked again before anything new is said, you get the
  same summary at once, at no cost.
- **Catch up** appears when at least three messages or notes are new since you last looked, and says what
  changed.
- **When a conversation is reassigned** to someone else, or Zoe hands it over, copilot adds its summary as
  an internal note (not for short conversations, and never twice for the same messages). Zoe's own
  handover note is unchanged.
- Settings › Copilot has switches for **Summaries** and **Catch-up**.
- Relay now records which sent replies started as a copilot suggestion, and whether they were edited,
  beside the reply and never in what the customer receives.
- **Writing help** expands, shortens, makes friendlier or more formal, or fixes the grammar of the text you
  select (or your whole draft), and replaces it in place when you choose.
- **Translate this conversation** shows each of the customer's messages in your language, new ones
  included, with a good or poor rating on each. It's off until you turn it on, per conversation.
- **Translate to <language>** translates your reply into the customer's language as a draft you can edit.
  The customer gets the translation; your original stays beside it for the team.
- **Your language** is a new setting in your profile. Settings › Copilot sets the **tone** of translated
  replies and a **glossary** of terms to keep or translate one way.
- **Titles and topics:** when a conversation reaches your team, copilot gives it a short title and, if one
  fits, one of Zoe's topics, both marked "by copilot" in the header. Rename it or choose another topic and
  your choice stays; copilot never replaces a title or topic a teammate chose. Your corrections are recorded.
- **Similar conversations** lists resolved conversations like the one you have open, with what was asked
  and the last reply, from those you're allowed to see. Select one to open it.
- **Settings › Teammates** shows each teammate's copilot (all on, what's off, or not on a limited seat),
  linked to Settings › Copilot, which has switches for **Titles and topics** and **Similar conversations**.
- A new help article, **The agent copilot**, explains all of it.
- **Fixed:** something new in a conversation (a message, an event, copilot's title) no longer throws away a
  company, tag or attribute you're in the middle of editing in the conversation's details.
- Behind the `copilot_v1` flag, off by default.

## Unreleased: Help articles on channels, people, reports and the API

- **Eight new illustrated articles** in Relay's help center, with 18 pictures recorded from Relay itself:
  - email: your inbound address, sending domain and suppressions;
  - WhatsApp, SMS, Instagram, Facebook, Slack and Discord;
  - phone calls;
  - websites, the AI index and content health;
  - people, companies and their data;
  - outbound messages, events and subscriptions;
  - reports and the live dashboard;
  - the API, webhooks and apps.
- **Three new collections:** "Channels", "People, outbound and reports" and "Developers". The
  knowledge sources article joins "Knowledge and channels".
- **Documentation is complete:** every area and Settings page now has a written article, and a new one
  can't be added without its article.
- **Fixed:** Knowledge's Websites, AI index and Content health pages showed as a narrow panel at the
  right of an empty page. They fill the page again.
- **Fixed:** Outbound's message list and some Settings tables spread their rows over the whole page.

## Unreleased: Help articles on running a workspace

- **Eight new illustrated articles** in Relay's help center, with 18 pictures recorded from Relay itself:
  - signing in, two-factor and your devices;
  - teammates, roles and permissions;
  - your workspace and its brands;
  - moving from Intercom;
  - security: two-factor, single sign-on, sessions and the audit log;
  - privacy: data requests, retention and redaction;
  - your plan, seats, usage and invoices;
  - using your own AI provider.
- **A new collection,** "Your workspace and security". The AI provider article joins "Automation and AI".
- **Documentation completeness:** 22 Settings pages that pointed at a planned article now point at a
  written one. 8 articles are still owed, for L4c2b.

## Unreleased: Ready to launch: incidents, on-call, and documentation that's checked

- **An incident process,** in the runbook:
  - S1 (an outage or a data exposure) acknowledged within 15 minutes at any hour; S2 and S3 in
    business hours;
  - a rota with a backup;
  - the steps from acknowledging to a blameless review, status page updates, and what to do about a
    data exposure.
- **Urgent alerts ring a phone.** Set `RELAY_PAGER_EMAIL` to a paging service's email integration,
  and an urgent operations alert pages the on-call person once. Warnings stay email only.
- **The penetration test's scope,** `docs/PENTEST_SCOPE.md`, for an outside firm to test staging.
- **Documentation that's checked:**
  - every area and Settings page maps to a help article, or to one of 16 planned;
  - every setting the Workers read is in `docs/CONFIGURATION.md`, with its secrets marked;
  - a test fails when either falls behind.
- **`docs/LAUNCH.md`:** the launch checklist, item by item, and what's left to do before launch.

## Unreleased: The security review, and what it fixed

- **A written security review,** `docs/SECURITY_REVIEW.md`: sign-in, tenancy, inputs, secrets,
  headers and dependencies, read against OWASP ASVS level 2, each claim pointing at its code. It
  found no critical findings, one high and two medium, all fixed. The low findings are listed with
  their reasons for the penetration test.
- **A password reset is only emailed.** The manager who sends it no longer sees the link, a reset is
  refused where Relay can't send email, and only an owner resets an owner's password. Before, an admin
  could choose the owner's password.
- **A first single sign-on never links an owner.** Owners keep their password, so whoever sets up the
  identity provider can't sign in as the owner through it.
- **Rate limits every server shares.** Sign-in, sign-up and the public API also count with
  Cloudflare's rate limiting, not only in each server's memory.

## Unreleased: Security checks, and patched dependencies

- **Patched dependencies.** React's server runtime, which the app's build bundles in, had a critical
  remote code execution advisory, and seven production dependencies had advisories (`next` critical;
  `zod`, `postal-mime`, `sharp` and `source-map-js` high). All are upgraded.
- **Security headers on every response:** `Strict-Transport-Security`, `nosniff`, a referrer policy
  and a permissions policy everywhere. Pages that don't say who may frame them can be framed only by
  their own site. A page's own stricter header still wins.
- **Checks that keep it that way:**
  - `npm run security:audit` fails on a high or critical advisory in anything deployed, with dated
    exceptions;
  - `npm run security:bundles` fails on a secret in any file served to browsers;
  - tests hold every write that a cookie signs in to refusing other sites.
- **Details:** `docs/LAUNCH_STEP8.md`.

## Unreleased: Assignments › General

- **Settings › Inbox › Assignments** opens on a new **General** tab (behind `assignments_general_v1`,
  off by default; on in the local relay). Details: `docs/SETTINGS_STEP6.md`.
- **Default assignee:** a new conversation that nothing else takes goes to a chosen team inbox (whose
  routing assigns it) or teammate. Workflows go first, and so does Zoe. If she hands over without a
  team of her own, the conversation goes to the default.
- **Self-assign by replying:** when it's on, replying to a conversation nobody is assigned makes it
  yours, and its team inbox stays. Notes never assign.
- **Teammate presence:** turn off showing who else is viewing or replying.
- **Data:** migration 0126 adds `assignment_settings`, which is audited, copied to a test workspace
  and covered by erasure. It comes with its rollback.

## Unreleased: Settings › Inbox, laid out like Intercom's

- **Settings › Inbox** now holds six pages, in Intercom's order: Team inboxes, Assignments,
  Macros, Customizations, Tickets and SLAs.
- **Team inboxes:** opening a team expands it in place.
- **Assignments:** a new page with two tabs. One shows every team inbox's assignment method, limits
  and away rules side by side. The other sets each teammate's own limits.
- **Customizations:** a new page with the inbox's keyboard shortcuts, grouped into cards.
- **Tickets:** ticket types are grouped into a card for each kind (customer, back-office and tracker).
- **Elsewhere in Settings:** Office hours moved to Workspace; Tags, Attributes and Custom objects to
  a new Data group; Workflows to Knowledge & AI; and Saved views to Personal.

## Unreleased: Help from Relay, inside the app

- **Help** in the account menu opens Relay's own messenger beside the inbox, already signed in. Ask
  Relay's team anything and see the answers there, without leaving the app.
- **Relay's team knows who's asking:** your name, sign-in email, workspace and role. Never anything
  from your conversations.
- **Support access from the same place:** if Relay's team asks to look, teammates who manage security
  can let them, read-only, for 1, 7 or 14 days, or revoke it. It's the same grant as Settings.
- **Details:** `docs/LAUNCH_STEP7.md`.

## Unreleased: Search Settings

- **A "Search settings" field** at the top of the Settings menu finds any of its pages as you type.
  It understands the words people use as well as the pages' own names, so "password" finds Your
  sign-in and "2fa" finds Access. Enter opens the best match, and the arrow keys and Escape work too.
- **With the menu hidden,** the field sits at the top of the Settings overview instead, and the
  overview's tiles narrow to the matches.
- It only offers pages the teammate is allowed to open.

## Unreleased: A status page that stays up when Relay doesn't

- **A public status page** shows whether the messenger, the inbox, live updates and Zoe are working,
  with 90 days of history for each. It runs separately from Relay, on its own host, so it stays up
  when Relay is down.
- **It updates itself** from Relay's service objectives every minute. If Relay stops reporting, the
  page says it can't see Relay's state, instead of showing old news as current.
- **Staff post incidents** from the Operations page. What they say about each part shows until the
  incident is resolved. When Relay itself is down, `npm run status:post` posts straight to the status
  page.
- **Follow incidents** with the page's Atom feed. The status page keeps no email addresses.
- **Details:** `docs/LAUNCH_STEP6.md`.

## Unreleased: What customers see when there's nothing yet, or it can't load

- **The messenger says what goes there.** An empty conversation list says what will appear there.
  If the list can't load, it says so with "Try again", rather than claiming there are no
  conversations. The home leaves out "Recent" until there's something in it.
- **Help appears only once the help center is live.** A new workspace's messenger no longer offers a
  Help tab that says help isn't available. It appears by itself when the brand's help center goes
  live, and Settings › Messenger says why it's hidden until then. A switched-off help center is no
  longer shown in the messenger.
- **The help space** says when it has no articles yet, when a collection is empty and when a search
  finds nothing. If something can't load, it says so with "Try again".
- **The portal** says what will appear in an empty list and links to the help center when there's a
  live one. If the page, the list or a request can't load, it says so with "Try again". Someone
  else's request, or an expired link, is still said plainly, with no button.
- **The help center** says "No articles yet" on an empty home or collection. If something fails, it
  shows its own page in the visitor's language with "Try again", instead of a bare server error.
- Every new word is in every language each part already speaks.
- **Details:** `docs/LAUNCH_STEP5.md`.

## Unreleased: Settings say what goes there, and when they can't load

- **Every Settings page that can't load says so plainly,** with "Try again", instead of a red line
  over a half-drawn page. When Settings itself can't load, it says that too.
- **Settings' lists say what goes there** when they're empty: teams, SLAs, tags, attributes, macros,
  numbers, webhooks, tokens, apps and the rest. Searches and filters that match nothing say so, and
  clear.
- **Fixes:**
  - Ticket types no longer says there are none when it couldn't read them.
  - The messenger page no longer falls back to the earlier editor when its draft couldn't be loaded.
  - Inviting teammates stays available when the open invitations can't be read.
- **Details:** `docs/LAUNCH_STEP4.md`.

## Unreleased: Rounded inbox panels, a conversation list you can resize, and glass buttons

- **The inbox's panels are rounded cards,** like Intercom's: the views menu, the list, the
  conversation and its details float side by side with a small gap between them.

- **Drag the edge between the conversation list and the conversation** to make the list wider or
  narrower. Drag it past its narrowest and the list folds away, leaving the whole width to the
  conversation. Drag it back out to bring it back. It works from the keyboard too: arrows resize,
  Enter folds and unfolds. Double-click the edge to put it back. The width is remembered in this browser.
- **The conversation always keeps room to be read.** When the details panel opens or the window is
  narrower, a wide list gives way, and comes back when there's room.
- **Glass buttons:** the list's Workload, Next conversation, status and sort buttons, the
  conversation's Assign and Close, the composer's chosen mode and Send have a frosted look.
- **Fixed:** in a narrow list, the "Zoe · waiting on customer" label no longer pushes the cards
  sideways.
- **Details:** `docs/AGENT_APP_SHELL.md`.

## Unreleased: Every screen says what goes there

- **A new workspace's screens say what goes there,** not just nothing. The inbox, Zoe, Knowledge,
  People, Reports, Outbound, Workflows and notifications each explain what will appear and offer the
  one action that fills them. Only people allowed to take that action see it.
- **A search that finds nothing says so,** with a way to clear it.
- **When something can't be loaded, the screen says so plainly** and offers "Try again". It no longer
  stays blank or loading. Relay says whether it couldn't be reached, was too slow, or was unavailable.
- **Knowledge's tabs have their own addresses,** so "Get set up" now opens Knowledge.
- **Details:** `docs/LAUNCH_STEP3.md`.

## Unreleased: Sign up, and get set up

- **Anyone can start a Relay workspace,** once Relay turns sign-up on.
  - They give their email, company name and the address they'd like (suggested and checked as they
    type), and confirm a link sent by email.
  - Then they choose a password and start a fortnight of Pro.
- **New workspaces start with a short welcome**: the workspace's name and website. Then a "Get set
  up" checklist covers installing the messenger, inviting a teammate, connecting email, adding help
  content and turning on Zoe.
  - Each step ticks itself when it's really done.
  - It shows only to those who can do something on it. Each person can hide it from their inbox, and
    it stays in the account menu.
- **Details:** `docs/LAUNCH_STEP2.md`.

## Unreleased: A workspace of your own, at its own address

- **Each workspace has its own address,** such as `acme.<Relay's domain>`, where its team signs in.
  Signing in at one workspace's address never signs you in at another's.
- **Relay can set up a workspace for a new customer.** The owner gets an email invitation to the
  workspace's address, chooses a password, and starts in an empty workspace of their own.
- **Details:** `docs/LAUNCH_STEP1.md`.

## Unreleased: Backups that have been restored

- **Restores rehearsed on a full-size workspace** (100,000 conversations), with each one timed:
  - the whole database back to just before a bad change;
  - one workspace back while every other carries on;
  - a lost server rebuilt from its backup and archive.

  The slowest, putting a workspace back exactly as it was, took 4 minutes, against a target of an hour.
  When the server was lost, half a second of writes was lost, against a target of 5 minutes.
- **One workspace can be put back on its own,** in either of two ways:
  - only what was deleted comes back;
  - or the whole workspace goes back to a moment, with everything since kept aside for review.

  Signed-out sessions, revoked keys and old passwords never come back with it, and nothing is sent
  twice. Before anything is kept, the restore checks itself and undoes everything if a check fails.
- **A runbook for restoring,** on Neon and on a self-managed server.
- **Details:** `docs/OBSERVABILITY_STEP3.md`.

## Unreleased: Relay watches its own health

- **An Operations page for Relay's staff** at `/ops`, signed in with Relay's staff accounts. It shows:
  - each service objective, with how much of its monthly error budget is left;
  - delivery and webhook failures;
  - Zoe's handover rate against her usual;
  - outbound sending against its usual.

  It never shows a conversation, a person or what anyone wrote.
- **Alerts by email:** when an objective's budget burns too fast, deliveries or a workspace's webhooks
  fail, Zoe hands over far more than usual, or outbound sending surges or stalls, the on-call address
  gets an email. It gets another when things are back to normal.
- **Details:** `docs/OBSERVABILITY_STEP2.md`.

## Unreleased: One customer's message, followed end to end

- **Every message leaves a trace:** what happened after a customer wrote in, in order, with how long
  each part took and whether it worked. That covers Zoe's work and the model she asked (and how long
  it took), deliveries by email or other channels, the live update to the inbox, and webhooks.
- **A Trace panel on each conversation,** for those who manage the workspace and for Relay support
  with access. It shows how things ran, never what anyone wrote.
- **Customers can quote a reference:** when something goes wrong in the messenger, the error shows a
  short reference. Settings › Traces finds the conversation from it.
- **Details:** `docs/OBSERVABILITY_STEP1.md`.

## Unreleased: Ready for a busy workspace

- **One reply no longer costs every connected customer:** a live update now counts unread messages
  only for the customers of the conversation that changed, so a busy workspace's hub does the same
  work for a reply at 10,000 connected customers as at 1,000.
- **Live updates have a limit per workspace:** past it, a customer's messenger keeps working by
  checking every few seconds, says so, and tries live updates again after five minutes. Teammates
  always get live updates.
- **A conversation opens at once while live updates are paused:** the messenger fetches it straight
  away instead of on its next check.
- **The outbox keeps a week:** delivered live-update records older than seven days are removed, for
  every workspace.
- **Ready to split the biggest table:** a rehearsed, timed procedure turns conversation parts into
  16 partitions by workspace, with a way back. Not applied: it waits until a table needs it.
- **How to run Relay hosted:** `docs/RUNBOOK.md` covers deploys and migrations, capacity, each
  degradation, the job lanes, the live limit and splitting a hub, the partition switch and the error
  budget.
- **Details:** `docs/SCALE_STEP4.md`.

## Unreleased: Quick on a large workspace

- **Searching an inbox view stays quick:** search now starts from the words, then finds their
  conversations. On a workspace of 100,000 conversations it answers in tens of milliseconds; before,
  it timed out after 15 seconds once a workspace reached about 5,000.
- **A customer's conversations open at once in the messenger:** the list no longer scans the whole
  workspace to find someone's few conversations.
- **Fixed:** after a search the server refused, the error stayed on screen once the search was changed.
- **How big Relay is built for:** `docs/SCALE.md` sets the first year's load (1,000 workspaces,
  300,000 conversations a day, 55,000 people online at once, 10× headroom) and the service
  objectives (99.9% available; a message accepted in 300 ms, the inbox in 1 s).
- **Details:** `docs/SCALE_STEP3.md`.

## Unreleased: Help articles about Relay, for demos

- **Thirteen illustrated how-to articles** in the local demo's Relay Help center, in five
  collections: getting started, the inbox, tickets and service levels, automation and AI, and
  knowledge and channels. They show the help center, Knowledge and Zoe working on real content,
  with nothing hosted.
- **Moving pictures:** clips with a cursor, clicks and captions, and stills with numbered callouts,
  recorded from Relay itself (`npm run help:capture`).
- **Kept across restarts:** added once, so a teammate's edits stay, and the pictures load again
  after every start. `RELAY_LOCAL_HELP_ARTICLES=false` leaves them out.
- **Fixed:** the New view dialog opened behind the inbox menu.
- **Details:** `docs/HELP_ARTICLES.md`.

## Unreleased: Customers come first when Relay is busy

- **No waiting behind bulk work:** imports, large outbound launches and report updates now give way
  to the work a customer is waiting on. In a test with all three running, Zoe's replies started
  within half a second; before, customers waited about a minute.
- **Launches at a steady pace:** a launch reaches at most 6,000 people a minute. It slows down while
  your inbox is busy and speeds back up once that clears. You can lower the pace in Settings ›
  Outbound.
- **Fair between workspaces:** one workspace's large import no longer holds up another's.
- **Details:** `docs/SCALE_STEP2.md`.

## Unreleased: Relay keeps working when a part of it doesn't

- **The AI provider down:** Zoe hands the customer to your team at once, with her usual handover
  message, and a note tells the teammate why. After repeated failures she stops trying for a few
  minutes and new conversations go straight to the team, then she tries again by herself.
- **Live updates down:** the inbox and the messenger say *"Live updates paused, refreshing every few
  seconds"* and fetch new messages every 5 seconds until the connection is back.
- **Zoe's search down:** she answers from a keyword search of the same content, and each answer
  records it.
- **Reports down:** reports say they're unavailable; the inbox isn't affected.
- **Details:** `docs/SCALE_STEP1.md`.

## Unreleased: The Intercom import, proven at scale, and the cutover runbook

- **Tested on a whole workspace:** 100,000 conversations (908,000 parts), 25,000 people, 2,500
  companies, 1,000 tickets, 300 articles and 50 macros imported in 34 minutes, every count verified.
- **A step-by-step move:** `docs/CUTOVER.md` covers setting Relay up, a dry run, running both side
  by side, the switch (messenger, email, help center) and rolling back, each step with how to check
  it.
- **Articles keep their formatting** when Intercom's images have no description: the file name
  stands in, and the report says so.
- **Details:** `docs/IMPORT_STEP5.md`.

## Unreleased: Import your help center and macros from Intercom

- **Your help center, as it was:** collections and sections, and articles in every language,
  published or draft as they were in Intercom, with their images.
- **Old links keep working:** Intercom's article and collection addresses redirect to the new ones.
- **Off until you switch:** an imported help center stays switched off until you turn it on at the
  cutover.
- **Macros come too,** shared with the team, their placeholders turned into Relay's variables.
- **Details:** `docs/IMPORT_STEP4.md`.

## Unreleased: Import tickets and files from Intercom

- **Files come too:** images, PDFs and text files are brought across, checked and virus-scanned,
  and shown where they were sent. Anything Relay doesn't take keeps its name in the message and is
  listed in the report.
- **Tickets, as they were:**
  - Each ticket keeps its type, state, fields and history; missing ticket types are created with
    their states.
  - A conversation that became a ticket stays one conversation.
  - Back-office and tracker tickets are internal, linked to the tickets they serve.
- **Conversation attributes** are defined from Intercom's, and filled in.
- **Details:** `docs/IMPORT_STEP3.md`.

## Unreleased: Import conversations from Intercom

- **Your history, as it happened:** each conversation comes with every message, reply and note, at
  its original time and by its original author. Teammates who've left and Intercom's bots show by
  name.
- **Ready to carry on:**
  - Open and snoozed conversations stay that way, with the same teammate where they're in Relay.
  - Email conversations stay email.
  - Each is marked *Imported from Intercom*.
- **Quiet and counted:** nothing imported sends a message, starts Zoe, a workflow or an SLA clock.
  Reports include your history.
- **Details:** `docs/IMPORT_STEP2.md`.

## Unreleased: Import from Intercom (people and companies)

- **Connect Intercom** in Settings › Import from Intercom with an access token. It's checked,
  sealed, and never shown again.
- **Try it first:** a dry run reads everything and says what it would add, match, skip or flag,
  without writing anything.
- **Then import** teammates (matched by email), tags, customer and company attributes, companies
  and people.
  - Where you already have someone, Relay keeps your values and fills in what's missing.
  - Every difference is listed.
- **Safe to repeat:** nothing imported sends a message, starts a workflow or fires a webhook. A
  second import skips what's already here, and a run can be paused, resumed or cancelled.
- Off by default (`import_v1`). Conversations, tickets and the help center follow.
  **Details:** `docs/IMPORT_STEP1.md`.

## Unreleased: Tags on articles and outbound messages

- **One set of tags, more places:** tag articles, internal articles, chats and banners with the
  same tags as conversations and people, from the article editor and the Outbound editor.
- **Instant, never drafted:** a tag applies at once and doesn't need publishing; it's for
  organising, and customers never see it.
- **In the API:** articles and outbound messages show their tags, and articles can be tagged and
  untagged.
- **Details:** `docs/PEOPLE_STEP10.md`.

## Unreleased: Teammate attributes

- **A teammate as an attribute:** give customers an account owner, companies a success manager, or
  conversations a reviewer. Make it in Settings › Attributes with the new *Teammate* type.
- **Set by your API and your team:** the API sets it by the teammate's id, and teammates pick a
  name in the details panel. Only someone who's a teammate in your workspace can be chosen, and
  anyone else is refused by name. The messenger never sets one.
- **Kept when someone leaves:** the value stays until it's changed, shown as a teammate no longer
  here.
- **Details:** `docs/PEOPLE_STEP9.md`.

## Unreleased: Protected attributes, and editing them in the inbox

- **Choose who may change each attribute:** your API, a signed-in customer's messenger, and
  teammates in the inbox, in Settings › Attributes, which now lists customer and company
  attributes too. A protected attribute is refused with its name.
- **Edit customer and company details in place** in the inbox's details panel, wherever teammates
  may change them.
- **From the messenger, only if you allow it:** your server can set an attribute through the signed
  identity token, attribute by attribute, and never through the older HMAC signature.
- **Details:** `docs/PEOPLE_STEP8.md`.

## Unreleased: Blocking people

- **Block a person** from a conversation's details: they can't message you in the messenger or the
  portal, and their open conversations are closed.
- **Nothing is lost:** what they send by email or another channel is kept, filed away, without
  notifying anyone or starting Zoe, workflows or SLAs. Unblock them and the next message is ordinary.
- **On the record:** every block and unblock is in the audit log.
- **Merges keep events too:** when a visitor signs in, the events they did as a visitor are now
  theirs, in their history, People and segments.
- **Details:** `docs/PEOPLE_STEP7.md`.

## Unreleased: Custom objects

- **Your own kinds of record:** define orders, subscriptions, shipments or anything else in
  Settings › Custom objects, with typed fields and references to people, companies, conversations
  or each other.
- **Sent by your systems:** the API creates or updates a record by your own id, checks every value
  against its field, and names the field when something doesn't fit.
- **Beside the conversation:** the details panel lists the records that refer to the customer,
  their companies or the conversation, so a teammate sees the order without leaving the inbox.
- **Deleting:** a record can be deleted (and it's in the audit log); erasing a person takes the
  records about them.
- Off by default (`custom_objects_v1`). **Details:** `docs/PEOPLE_STEP6.md`.

## Unreleased: Segments proven at scale

- **Tested on a large workspace:** 50,000 people, 5,000 companies, 20 attributes and 2 million
  events. A segment combining an attribute, a tag and an event count in the last 30 days answers in
  under 100 ms, and checking one person takes under a millisecond.
- **Kept that way:** the run is part of the PostgreSQL test suite and fails if that segment ever
  takes more than 500 ms.
- **Details:** `docs/PEOPLE_STEP5.md`.

## Unreleased: Segments with groups, tags and companies

- **Group your rules:** match all of some and any of others, three levels deep, and see the count
  change as you build.
- **Filter on tags** and on the companies people are in (plan, seats, spend, their data, their
  tags): someone matches when any one of their companies does.
- **Segments of companies:** People now has a People / Companies switch, with saved company
  segments and their counts. Outbound messages still go to people.
- **Through the API:** each segment says whether it's of people or companies, and a company
  segment lists its companies.
- **Details:** `docs/PEOPLE_STEP4.md`.

## Unreleased: Tags on people and companies

- **Tag customers and their companies** with the same tags your conversations use, so "VIP" means
  the same everywhere.
- **From the inbox:** the details panel shows a customer's tags and each company's, with a picker
  to add one and a button to take one off.
- **Through the API:** tag and untag contacts and companies; both now carry their tags. Webhooks
  tell you when a contact or company is tagged or untagged.
- **Archived tags** stay where they are and can be taken off, but aren't added again.
- **Details:** `docs/PEOPLE_STEP3.md`.

## Unreleased: Companies

- **Your customers' companies, with their plan, seats and monthly spend** and any data of your own,
  typed like customer data. A person can be in several companies, with a role in each.
- **Set them through the API** (create or update by your own id for a company, so syncs are safe),
  **or from the inbox:** the details panel shows each company and lets a teammate add the customer
  to one, change their role or take them out.
- **From the messenger too, if you choose:** turn on Settings › Messenger › Security › Companies
  from the messenger, and your server can name a signed-in customer's companies in the signed
  identity token. Off by default, and never from the older HMAC signature.
- **The portal's "everyone at their company" works:** customers see their colleagues' requests,
  marked with whose they are, and can read them but not reply.
- **Webhooks** for companies created, changed, deleted, and people joining or leaving them.
  Deleting a company is in the audit log.
- **Details:** `docs/PEOPLE_STEP2.md`.

## Unreleased: Typed customer data, shown in the inbox

- **A customer's own data is typed now.** Plan, seats, renewal date, a yes-or-no — each attribute
  has a type, and a value that doesn't fit is refused with the attribute named, through the API and
  workflows alike. An attribute your API names for the first time is defined by its first value.
- **What you already had came across:** every attribute became a defined one, its type worked out
  from the values it held (mixed values became text).
- **See it while you reply.** The inbox's details panel now lists each customer's attributes for
  teammates who may see personal data.
- **Details:** `docs/PEOPLE_STEP1.md`.

## Unreleased: The App directory

- **Find apps Relay has reviewed** in Settings › App directory: what each does, who built it, what
  it may do and where it shows. Install sends you to the app's own page, then the same consent
  screen as always.
- **For developers:** give your app an install address and submit a version from Settings › Apps.
  Relay's reviewers approve it or tell you what to change. Once listed, a release that asks for
  more, shows somewhere new or sends people to a new address is reviewed again; anything else goes
  out at once.
- **If Relay suspends an app,** it stops everywhere straight away — its tokens, its cards and its
  consent screen — and every workspace that installed it sees why. A delisted app leaves the
  directory but keeps working where it's installed.
- **Uninstalling is clean:** the app's open cards and saved settings go with it, and the app is
  told, so it can delete what it holds about your workspace.
- **Details:** `docs/TEST_WORKSPACE_STEP6.md`.

## Unreleased: Versions for the apps you build, and a sandbox to try them in

- **What you edit is a draft.** Publish it as a numbered version when it's ready; a version is kept
  exactly as it was published, so what a workspace installed never changes under it.
- **Try it first.** Until you release a version, only your workspace and its test workspace can
  install your app — against made-up customers, where nothing reaches a real person. Other
  workspaces are told the app is still in development.
- **Upgrades that ask for nothing new arrive by themselves.** A version that asks for more waits
  on each installation, with the new permissions named, until someone who manages that workspace
  approves it — the app keeps working on its version meanwhile.
- **A version that asks for less gets less straight away:** its tokens carry only what it asks for.
- Apps that existed before this became version 1, released, so nothing that worked stops working.
- **Details:** `docs/TEST_WORKSPACE_STEP5.md`.

## Unreleased: Depth and light across the agent app

- **Nothing sits flat any more.** Every card and panel rests on layered shadows — lit from above
  in the dark theme — and each area's page carries a faint glow in its own colour: the workspace's
  green, Zoe's teal, Reports' violet.
- **Actions feel like actions:** primary buttons glow, intensify towards the light and press down
  a pixel; tiles that go somewhere rise to meet the pointer with their own colour on the edge.
- **Dialogs and menus arrive** instead of appearing, and the page behind a dialog falls out of
  focus. Everything honours reduced-motion.
- **Empty states have a face:** the icon sits on a lit tile instead of floating in a void.
- **One language for forms:** rounded fields with the same focus ring everywhere, and scrollbars
  in the theme's own quiet.
- **The conversation's side panel reads like a panel,** not a form: plain-word section titles with
  a hairline between sections, attributes as label-and-value rows whose editor appears only when
  touched, the ticket's actions as rows of one width, and the header's icon cluster without its
  boxes.
- **Glass where a layer floats over work:** menus, popovers and the workflow canvas's toolbar sit
  on a frosted, translucent surface.
- **Switching themes swaps every surface in the same frame** — nothing tweens from the old
  theme's colours, so there is no flash of light text on a light background.
- Every colour is still a token or a mix of tokens, in both themes, held to WCAG AA by the same
  test as before.

## Unreleased: Promote your messenger and your help centre's look

- **The messenger goes back too:** the version you published in your test workspace becomes your
  real workspace's next published version, so everything you had there is still a version to
  restore.
- **A help centre's look as well.** A look keeps no versions of its own, so the one it replaced is
  kept with the record of the promotion — **Put the previous look back** is right there, and it is
  refused if somebody has styled the help centre since.
- **The images come with it.** An image you uploaded in the test workspace is copied into your real
  workspace as an upload of its own, and what the promotion writes points at it. An image that came
  from production in the first place is left exactly as it was.
- **Your test workspace looks like the real one.** Making the pair now brings every image your
  settings name — the messenger's logos and Home background, Zoe's avatars, your help centre's logo,
  favicon, hero and collection images, and the images in your articles.
- **Still refused rather than guessed:** a brand or a help centre only the test workspace has, and a
  homepage featuring an article your real workspace hasn't got, are each named.
- **Details:** `docs/TEST_WORKSPACE_STEP4.md`.

## Unreleased: Promote what you tried in your test workspace

- **Try it there, then promote it:** a workflow or Zoe's guidance you changed in your test workspace
  becomes a new published version in your real one, from Settings › General.
- **It never overwrites your colleagues.** If the same thing changed in the production workspace
  since the two were last in step, the promotion is refused and says so — and what production had
  stays live.
- **It never lands half-made.** A workflow that needs a team, tag, attribute, SLA or ticket type
  your production workspace hasn't got is refused with each missing thing named, and guidance
  written for a specialist that only exists in the test workspace likewise.
- **You can always go back:** what was live before is still a version of its own.
- **A record either way round:** what can be promoted, on one side, and what has been promoted —
  from where, by whom and as which version — on the other, with every promotion in the audit log.
- **Details:** `docs/TEST_WORKSPACE_STEP3.md`.

## Unreleased: Your test workspace comes with your setup

- **It starts as your workspace is:** teams, calendars and office hours, SLAs, ticket types, attributes, tags, macros, workflows, segments, Zoe's guidance and connectors, your knowledge and help centre, and your messenger, portal, security and retention settings.
- **Made-up customers are already in its inbox** — three people whose names say so, at an address that can never be delivered to — each with a conversation to work on.
- **Nothing that could reach anyone comes with it:** no keys, tokens, phone numbers, email domains, custom domains, sign-in or invoices.
- **Details:** `docs/TEST_WORKSPACE_STEP2.md`.

## Unreleased: A test workspace of your own

- **Make one from Settings › General:** a workspace beside your real one, with your brands, roles and teammates, and the same plan.
- **One sign-in:** switch to it from the card or the account menu — no second password, no second two-factor.
- **You always know where you are:** a band sits above the strip while you're in the test workspace.
- **Nothing reaches a real person.** Every message it would have sent is recorded and listed instead, with a link back to the conversation, and it never emails anyone — not even your teammates.
- **It is never billed.**
- **Details:** `docs/TEST_WORKSPACE_PLAN.md` and `docs/TEST_WORKSPACE_STEP1.md`. Your configuration and made-up customers come next.

## Unreleased: When a payment fails (phase 16, C10c)

- **Relay tries again** on day 1, 3 and 7 after a card is declined, and the invoice says when the next try is.
- **You're told three times:** when the payment first fails, when the last try is coming, and if it runs out — in the app and by email, to whoever manages billing.
- **If it runs out, automated sending pauses:** Zoe's replies, outbound messages and automated emails and texts. Your team's own replies and calls keep working, and nothing is hidden or deleted.
- **Paying lifts it at once** — "Pay now" on the invoice, or a new card.
- **Trying by hand is free:** paying now never spends one of the scheduled tries.
- **Details:** `docs/SECURITY_STEP22.md`.

## Unreleased: Trials, upgrades and downgrades (phase 16, C10b)

- **Try Pro for 14 days:** any workspace on Starter that hasn't had a trial can start one from Settings › Billing › Plan, with no card. The page shows how long it has left.
- **Upgrade and it's yours at once** — the difference for the rest of this period is prorated by the day on your next invoice.
- **Move to a smaller plan when the period you've paid for ends,** and change your mind until then with "Keep Pro".
- **Your data stays.** A smaller plan refuses new brands, help centers and features it doesn't include; it never deletes what you already have.
- **What has happened to your plan** is listed on the page: every trial, upgrade and change, with who made it.
- **Details:** `docs/SECURITY_STEP21.md`.

## Unreleased: Invoices (phase 16, C10a)

- **Settings › Billing › Invoices:** every invoice Relay issues, line by line, with what each line counted — each unit traced back to its conversation — and a PDF of each.
- **This period:** what the next invoice is building towards, before it is issued.
- **One invoice per billing period:** your plan's full seats in advance, last period's prorated seat additions, last period's metered usage, and a line for tax (zero for now).
- **A card on file:** added on the payment provider's own page, so card numbers never reach Relay. Relay keeps only the brand, last four digits and expiry.
- **Charged once:** an invoice is charged when it's issued, and "Pay now" retries a failed one. A decline says why.
- **Billing details:** the name, address, country and tax id your invoices are made out to.
- **Prices aren't set yet,** so invoices are issued unpriced: they record what they counted and are never charged.
- **Details:** `docs/SECURITY_STEP20.md`. Behind `billing_v1`, off by default.

## Unreleased: The help center, rebuilt

- **Style your help center properly:** Knowledge › Help centers now opens the collections manager beside a live preview of the real pages, with **Configure and style** for everything else.
- **Two templates:** Classic, and Modern, which keeps your collections beside every page like documentation.
- **Shared elements:** your page background, action colour, card or floating design, corner radius, and a primary and secondary font from 15 families Relay serves itself.
- **The hero:** your welcome message per language, a colour, a gradient or an image behind it, its height, and the search box's length, alignment, position and corners.
- **The homepage, in sections:** collection cards in one to three columns (classic, visual or compact; icons, images or text), a chosen-articles section, a content section with its own button, and the customer portal block — in the order you drag them into.
- **Collections get icons and images,** picked or uploaded on the collection itself, and names and descriptions edited in place.
- **Article pages:** a table of contents from your headings, related articles, the author's name when you want it, and an article offered as Markdown for readers who paste it into another tool.
- **Three footers** — simple, classic or multi level — with your logo, text, grouped links, up to 16 social links, and the powered-by line you can switch off.
- **Import your brand:** give us your website and Relay reads its colours into the draft.
- **Live, or not:** a help center that isn't live serves nothing, and every save from "Save and set live" publishes it.
- **"Did this answer your question?"** with three reactions replaces Yes and No, and collections keep the icons from the first redesign.
- **Details:** `docs/HELP_CENTER_DESIGN.md`.

## Unreleased: A shorter Settings menu

- **Settings' menu groups fold open and closed:** they start folded, except the one holding the page you're on.
- **Your choice is kept** in this browser, and opening a page from Settings home opens its group.

## Unreleased: AI providers (phase 16, C9d)

- **Choose the AI behind Zoe:** connect Claude, OpenAI, Gemini, DeepSeek or any OpenAI-compatible endpoint with your own API key and model, in Settings › Knowledge & AI › AI providers.
- **Save and test:** checks the key and model with one fixed question, and tells you plainly if the provider refuses it.
- **A primary and a fallback:** the fallback answers only when the primary fails or doesn't answer in time. Relay's AI stays the default until you choose your own.
- **See who answered:** "Why this reply" names the provider, model and key that answered each message.
- **Billing:** resolutions on your own key are their own line, at their own price.
- **Keys are encrypted on the server** and never shown again: the page shows only their last 4 characters.
- **Zoe's Claude requests** now use Anthropic's SDK and work with current Claude models.
- **Every page uses the full width** beside its menu. Before, Settings and other areas stopped in a column with empty space beside it.
- **A Settings shortcut opened by its address** (such as `#settings/websites`) now opens where that thing is managed, instead of an empty page.
- **Migration:** 0097, with rollback.
- **Details:** `docs/SECURITY_STEP19.md`.

## Unreleased: Usage alerts (phase 16, C9c)

- **Get told before a limit is reached:** when usage passes a percentage of a limit or of the spend cap (80% and 100% by default), everyone who manages billing gets a notification in Relay and an email, once per period.
- **Choose the thresholds** in Settings › Billing › Usage, or turn alerts off.
- **Migration:** 0096, with rollback.
- **Details:** `docs/SECURITY_STEP18.md`.

## Unreleased: Usage limits and a spend cap (phase 16, C9b)

- **Set a limit for each kind of usage,** and a spend cap per period, in Settings › Billing › Usage.
- **Reaching a limit pauses automated sending only, never Relay itself:**
  - **Zoe** hands conversations to your team, with a note saying why.
  - **Outbound messages** wait.
  - **Automated emails, WhatsApp and SMS** are held until the period ends, or until you raise the limit.
  - **Zoe's and workflows' connector calls** stop.
  - **Your team's own replies and calls** always go through.
- **The spend cap** applies once prices are set.
- **Migration:** 0095, with rollback.
- **Details:** `docs/SECURITY_STEP17.md`.

## Unreleased: Usage (phase 16, C9a)

- **Settings › Billing › Usage:** this period's (or last period's) AI resolutions, emails, WhatsApp messages, SMS segments, phone minutes, outbound chats and banners, and connector calls.
- **Every unit traces to its conversation:** list a meter's units and open the conversation each came from.
- **Only real use counts:** failed and suppressed messages, unanswered calls and test calls are free. A reversed AI resolution counts −1.
- **Unit prices aren't set yet.**
- **Migration:** 0094 (indexes), with rollback.
- **Details:** `docs/SECURITY_STEP16.md`.

## Unreleased: Full and limited seats (phase 16, C8b)

- **Limited seats are free:** teammates who only need to read and leave notes can have a limited seat. They open conversations from links, mentions and notifications, add internal notes and see reports, but don't reply, search or assign.
- **Settings › Billing › Seats:** who has which seat, and this period's seats. A full seat added mid-period is charged for the rest of the period. One removed stays paid until the period ends.
- **Links to conversations:** `/agent#conversation/<id>` opens a conversation in the inbox.
- **Migration:** 0093, with rollback.
- **Details:** `docs/SECURITY_STEP15.md`.

## Unreleased: Plans: Starter, Pro and Enterprise (phase 16, C8a)

- **Three plans,** each with the features and limits it includes. Every workspace starts on Enterprise, so nothing changes for anyone today.
- **Settings › Billing › Plan:** your plan, what each plan includes, and how many brands and help centers you use of your plan's limit. Prices aren't set yet.
- **Beyond your plan:**
  - **Features** are switched off.
  - **Security settings** can't be changed, but what's already set keeps protecting you.
  - **Brands and help centers** past your limit are refused, with the count.
- **Migration:** 0092, with rollback.
- **Details:** `docs/SECURITY_STEP14.md`.

## Unreleased: Security health check, subprocessors and encryption (phase 16, C7c)

- **Settings › Security › Health check:** your security settings at a glance. What needs attention comes first, marked critical, recommended or optional, each with a link to the setting that fixes it.
- **Settings › Security › Subprocessors and encryption:** every outside service that receives customer data, how Relay encrypts and protects data in transit and at rest, and the keys it uses and how they're rotated. The same is in `docs/TRUST.md`.
- **No migration.**
- **Details:** `docs/SECURITY_STEP13.md`.

## Unreleased: Relay support access (phase 16, C7b)

- **Let Relay's support team look at your workspace** from Settings › Security › Support access: grant read-only access for 1, 7 or 14 days, and revoke it at any time.
- **Read-only, for real:** support staff see what an owner sees but can't change, send or delete anything, and they work under a banner that says so.
- **Recorded:** every grant, sign-in and page they open is in the audit log, and the page keeps the history of who signed in.
- **Staff sign in with Relay's own identity provider,** and only staff on the deployment's list, only while access is granted.
- **Migration:** 0091, with rollback.
- **Details:** `docs/SECURITY_STEP12.md`.

## Unreleased: Link safety and risky merges (phase 16, C7a)

- **Links customers send are checked before they open.**
  - **Trusted links** open at once.
  - **Untrusted ones** show their full address first.
  - **Dangerous ones** need the risk confirmed. They're links on a phishing or malware list, or ones that use tricks like lookalike addresses, bare IP addresses or misleading link text.
  - **Blocked ones** don't open.
  - This covers links in emails too.
- **Settings › Security › Links:** choose trusted and blocked domains. Your own websites are trusted by default. Teammates can't send links to blocked domains.
- **Risky merges,** both off by default, in Settings › Security › Data protection:
  - **Different people:** allow merging conversations of different people, with a warning that each will see the other's messages.
  - **Leads by email:** merge a messenger lead into the user with the same email.
  - **Recorded:** both kinds of merge are in the audit log.
- **Migration:** 0090, with rollback.
- **Details:** `docs/SECURITY_STEP11.md`.

## Unreleased: Content redaction and model-provider controls (phase 16, C6b)

- **Redact card numbers, IBANs, US Social Security numbers and UK National Insurance numbers** in Settings › Security › Data protection. Each is off until turned on, and numbers are checked (Luhn, mod 97) so order numbers aren't caught.
- **Add your own patterns,** try them on sample text first. Patterns that could run slowly are refused, with the reason.
- **Matches become asterisks as text is stored:** messages, emails, drafts and the raw payloads channels send. Search, previews, exports and Zoe only ever see the redacted text. Messages already stored aren't changed.
- **Choose what Zoe sends to the model:** remove personal data, memory, and how many earlier messages go with each question (none, 5 or 10). Each model call records the settings that applied.
- **Logs no longer include raw errors** from sign-in or the REST API, and a test keeps it that way.
- **Migration:** 0089, with rollback.
- **Details:** `docs/SECURITY_STEP10.md`.

## Unreleased: Retention policies (phase 16, C6a)

- **Choose how long Relay keeps each kind of data** in Settings › Security › Retention: conversations, attachments, call recordings, events and logs. Each can be kept, or deleted after 30 days to 7 years.
- **Old closed conversations can be deleted automatically,** with their messages and files. Reports keep their numbers, and the customer's record stays. Open conversations are never touched.
- **See what a change would delete before saving it,** run the policies now, and see what the last run deleted. Every run is in the audit log.
- **Migration:** 0088, with rollback.
- **Details:** `docs/SECURITY_STEP9.md`.

## Unreleased: Deleting a person everywhere: reports, Twilio, backups (phase 16, C5b)

- **Reports keep their numbers, without the person:** a deleted person's conversations stay counted in past reports, under new IDs, with nothing that leads back to them.
- **Twilio:** their call recordings and text message records are deleted at Twilio too.
- **Where customer data goes:** Settings › Security › Data requests lists every outside service that receives customer data, what it keeps, and what a deletion does there.
- **The deletion certificate now covers every store** (the database, files, reports, embeddings, Twilio), lists those services, and gives the date by which backups no longer hold the person.
- **Details:** `docs/SECURITY_STEP8.md`.

## Unreleased: Data subject requests: export and delete a person (phase 16, C5a)

- **Settings › Security › Data requests:** find a customer by email, phone, external ID or contact ID.
- **Export their data:** a zip of everything about them (their profile, conversations, messages, tickets, events and files) to download for seven days. Internal notes are left out.
- **Delete everything about them,** after typing their email to confirm: their records, conversations, messages, files, and every copy kept elsewhere in Relay. Records others rely on, such as Zoe's billing ledger and the audit log, keep their counts with nothing that identifies them.
- **A signed deletion certificate** to keep, listing what was removed without naming the person.
- **Tested:** after a deletion, every column of every table is searched for the person and nothing is found.
- **Not yet covered:** the analytical store, embeddings and third-party providers come in the next step.
- **Migration:** 0087, with rollback.
- **Details:** `docs/SECURITY_STEP7.md`.

## Unreleased: Settings › Attributes and Ticket types no longer show a stale "Saved" notice

- **Opening an attribute or ticket type to edit clears the last "Saved …" notice,** so it can't read as if the edit was already saved.
- **A flaky browser test fixed:** `tests/browser/settings-data.spec.ts` could read the database before an edit was saved, because the earlier save's notice already matched. It now waits for the saved result, and checks that no stale notice shows while editing.

## Unreleased: Single sign-on with SAML 2.0 (phase 16, C4b)

- **SAML 2.0 as well as OpenID Connect:** choose it in Settings › Security › Single sign-on, paste your identity provider's SSO URL, entity ID and signing certificate, and give it Relay's entity ID, sign-in address or metadata link, all shown there.
- **The same rules as OpenID Connect:** verified domains, roles from groups, and requiring single sign-on with owners as break-glass.
- **Checked strictly:** only a signed sign-in from your provider, in answer to Relay's own request, gets in. Refusals say why and are recorded.
- **Migration:** 0086, with rollback.
- **Details:** `docs/SECURITY_STEP6.md`.

## Unreleased: Single sign-on with OpenID Connect (phase 16, C4a)

- **Sign in with your identity provider** (Okta, Microsoft Entra ID, Google Workspace and others) from Settings › Security › Single sign-on.
- **Verified domains:** only people with an email at a domain you've verified with a DNS record can sign in this way.
- **Roles from groups:** map groups to roles. People are added the first time they sign in, and their role follows their groups each time. Someone in no mapped group isn't let in.
- **Require single sign-on:** passwords, invitations and other sign-in methods stop for everyone but owners, who keep a password for emergencies (each use is recorded).
- **In the audit log:** sign-ins and refusals, role changes from groups, and every change to the settings.
- **Migration:** 0085, with rollback.
- **Details:** `docs/SECURITY_STEP5.md`.

## Unreleased: Two-factor and IP allowlists (phase 16, C3b)

- **Two-factor sign-in:** turn it on in Settings › Your sign-in by scanning a QR code with any authenticator app. Sign-in then asks for a six-digit code after your password.
- **Recovery codes:** ten, shown once, each good for one sign-in if you lose your phone.
- **Require two-factor** for everyone who signs in with a password (Settings › Security › Access). Teammates without it set it up the next time they sign in, as do new teammates.
- **A lost phone:** a manager can turn off a teammate's two-factor so they can set it up again.
- **IP allowlists:** limit the app and the REST API, separately, to your office or VPN addresses. Relay won't let you save a list that would lock you out.
- **In the audit log:** two-factor turned on and off, recovery codes used, wrong codes, sign-ins refused by address, and changes to the settings.
- **Migration:** 0084, with rollback.
- **Details:** `docs/SECURITY_STEP4.md`.

## Unreleased: Sign-in, sessions and invitations (phase 16, C3a)

- **Sign in to Relay with an email and password,** at `/signin`. Passwords are stored as scrypt hashes, and repeated wrong guesses lock the account for a while.
- **Invite teammates** from Settings › Teammates: they get a link by email (shown to you once too), choose their name and password, and land in the inbox with the role you picked.
- **Password resets:** a manager sends a single-use link from Settings › Teammates; using it sets a new password and signs out every old session.
- **See your devices** in Settings › Your sign-in, and sign any of them out. Changing your password signs out the others.
- **Session length:** choose how long teammates stay signed in, without use and in all, and end anyone's session at once (Settings › Security › Sessions).
- **In the audit log:** every sign-in, failed attempt, sign-out and ended session.
- **Migration:** 0083, with rollback.
- **Details:** `docs/SECURITY_STEP3.md`.

## Unreleased: Roles and permissions (phase 16, C2)

- **Restricted roles for outsourced teams:** they see only conversations assigned to them or their teams, everywhere: the inbox, search, notifications, a customer's other conversations, and the API. They never see customers' personal details, reports or settings.
- **A clearer permission editor:** every permission says what it lets someone do, and the editor shows what a role can't do before you save it.
- **Manage security** is a permission of its own (the audit log). Everyone who managed the workspace keeps it.
- **Tested from every side:** every page and API call against every kind of role.
- **Migration:** 0082, with rollback.
- **Details:** `docs/SECURITY_STEP2.md`.

## Unreleased: The audit log (phase 16, C1)

- **Every administrative and sensitive change is recorded,** with who made it and when, by the database itself, so nothing can skip it. That covers roles and permissions, teammates and teams, settings, channels, Zoe, connectors, workflow publishes, outbound messages, API tokens, apps, webhooks, data definitions, data exports and deleted replies.
- **Who opened which customer record,** in the inbox, People or the API, with whether they could see personal data.
- **Settings › Security › Audit log:** search and filter by time, area, teammate or name, open any event's details, and export as CSV or JSON.
- **Can't be edited or deleted,** even by an owner. Events are removed only after the retention you choose (a year by default, from 90 days to 7 years).
- **Never records a secret:** a replaced secret is recorded only as replaced.
- **Migration:** 0081, with rollback.
- **Details:** `docs/SECURITY_STEP1.md`.

## Unreleased: Canvas apps (phase 15, D5)

- **Apps can draw in Relay:** an installed app shows its own card beside each conversation, in the composer, and as a set-up step in Settings. It's built from Relay's own components (text, images, buttons, links, fields, dropdowns, checkboxes, lists, tables), so no outside code runs in your inbox.
- **Safe by design:** every request to an app is signed, has a short time limit and is checked before it's shown. Apps see customers only through the API, within what you allowed. Text an app suggests goes into your reply for you to read and send.
- **Clear when something's wrong:** a slow or broken app is a plain failure card with Try again, and Settings shows each app's error rate, to you and to the app's developer.
- **An example to copy:** an order-lookup app (`npm run example:orders`) shows a customer's orders beside their conversation and puts an order's status into your reply. It's the example in the API reference.
- **Migration:** 0080, with rollback.
- **Details:** `docs/DEVELOPER_PLATFORM_STEP5.md`.

## Unreleased: OAuth apps (phase 15, D4)

- **Build apps on Relay:** register an app (Settings › Developers › Apps) and other workspaces can install it with OAuth 2.
- **A clear consent screen** says exactly what an app may do, in plain words. Only someone who manages the workspace can allow it, and an app never gets more than they have.
- **Tokens that stay safe:** short-lived access tokens, refresh tokens that rotate, and a reused one revokes the app. Remove an app any time and its tokens stop at once.
- **Migration:** 0079, with rollback.
- **Details:** `docs/DEVELOPER_PLATFORM_STEP4.md`.

## Unreleased: Webhooks (phase 15, D3)

- **Send Relay's events to your servers:** new and replied conversations, assignments, closes, ratings, tags, tickets, contacts, events, Zoe's resolutions and handovers, SLA breaches and published articles.
- **Signed and dependable:** every delivery is signed, retried for 24 hours, and identical on a retry or replay. The SDKs verify signatures for you, and secrets rotate without missing a delivery.
- **See everything:** Settings › Developers › Webhooks shows every delivery and attempt with the receiver's answer, and lets you replay any of them. A webhook that keeps failing is turned off, and you're told.
- **Also in the API** (`/webhooks`).
- **Migration:** 0078, with rollback.
- **Details:** `docs/DEVELOPER_PLATFORM_STEP3.md`.

## Unreleased: More of Relay's API, search, export and SDKs (phase 15, D2)

- **The API now covers** tickets and ticket types, help centers, articles (draft, edit, publish), knowledge, macros (apply one, and its reply is sent), workflows (and their runs, or run one), outbound messages, contacts' events, data attributes and segments.
- **Search** conversations and contacts with nested AND/OR conditions, operators by field type, sorting and cursor paging. A bad query says exactly which part is wrong.
- **Data export:** conversations, contacts and tickets as newline-delimited JSON, prepared in the background, with download links.
- **SDKs for JavaScript (with TypeScript types) and Python,** generated from the spec, with retries on rate limits and automatic paging.
- **Details:** `docs/DEVELOPER_PLATFORM_STEP2.md`.

## Unreleased: Relay's API (phase 15, D1)

- **A public REST API** at `/rest`: conversations (list, read, start, reply, note, assign, snooze, reopen, close, tag), contacts, tags, teammates and teams.
- **Personal access tokens** in Settings › Developers: each acts as you, with the scopes you choose (never more than your role). Shown once, revocable, with last use and the last hour's calls.
- **Built to be relied on:** versions by header with a written deprecation policy, errors that name the field, cursor paging, rate limits in every response (429 with Retry-After), and `Idempotency-Key` for safe retries.
- **The reference is generated from the spec** (`docs/API.md`, `/developers`, `/rest/openapi.json`).
- **Behind `developer_api_v1`,** off by default.
- **Migration:** 0077, with rollback.
- **Details:** `docs/DEVELOPER_PLATFORM_STEP1.md`.

## Unreleased: The live dashboard (phase 14, R4)

- **See what's happening now:** open and unassigned conversations, who's waiting and for how long, SLAs missed or due within the hour, each teammate's presence and load, and the queue by team.
- **Reached from the inbox** (Live dashboard in its menu) and from Reports, with a team filter. Clicking a waiting conversation opens it.
- **Fresh while you watch:** refreshed every 15 seconds while the tab is open, and waits keep ticking between refreshes.
- **Cheap by design:** it reads only the conversations still in play, never the history.
- **Behind `reports_v1`,** for who may view reports, off by default.
- **Migration:** 0076, with rollback.
- **Details:** `docs/REPORTING_STEP4.md`.

## Unreleased: The Reports area (phase 14, R3)

- **Reports in the app:** its own place in the strip, just before Outbound, with an overview and 14 pre-built reports (conversations, responsiveness, SLAs, team and teammate performance, CSAT, effectiveness, tickets, calls, email deliverability, the AI agent, human in the loop, outbound, and help center and search).
- **How conversations were handled:** the overview's flow shows where the period's conversations went: Zoe, the team, closed without a reply, or waiting, and how each ended.
- **Every number explained:** each tile shows its change against the previous period, coloured by whether that's better, and its definition is one click away.
- **Choose the view:** the period, channel, team, timezone, and office hours or wall-clock.
- **Behind `reports_v1`,** for who may view reports, off by default.
- **Details:** `docs/REPORTING_STEP3.md`.

## Unreleased: Reporting's datasets and query layer (phase 14, R2)

- **Every metric can be asked for:** 52 metrics across 11 datasets (conversations, ratings, SLAs, tickets, the AI agent, teammates, outbound, search, articles, calls and deliveries), each with the previous period alongside.
- **Break down and filter** by brand, channel, team, teammate, item, day, week or month in the report's timezone, or a customer attribute as it was when the conversation started.
- **Settings › Reporting data** lists each dataset: its metrics, breakdowns and size.
- **Measured at scale:** every pre-built report timed on 10 million conversation parts across 5,000 workspaces (`docs/REPORTING_BENCHMARK.md`).
- **Behind `reports_v1`,** off by default.
- **Migration:** 0075 (and the store's 0002), with rollbacks.
- **Details:** `docs/REPORTING_STEP2.md`.

## Unreleased: Reporting's foundation (phase 14, R1)

- **Reports get their own store:** a separate database kept up to date from the inbox's data in the background, so reports never slow the inbox.
- **History holds:** a customer's details are recorded as they were when each conversation started. Editing a contact today doesn't change last month's reports.
- **Every metric is defined in writing** (`docs/METRICS.md`), generated from the same code that computes it. Durations are given in wall-clock and office hours, right across daylight saving changes.
- **Settings › Reporting data** shows how current reporting is and what each number means.
- **Behind `reports_v1`,** off by default.
- **Migration:** 0074 (and the store's 0001), with rollbacks.
- **Details:** `docs/REPORTING_STEP1.md`.

## Unreleased: Fix: the messenger on a shared browser

- **Switching signed-in customers on one browser now works.** When a second customer signed in on a browser where another had been signed in (without logging out), the messenger failed to start ("Only anonymous/lead identity can merge into a verified user."). It now starts for the new customer with their own history. Nothing of the first customer's is merged into it or shown to them.

## Unreleased: The Outbound area and banners (phase 13, O3)

- **Outbound in the app:** a list of messages by state and type, and an editor for content, audience (with a live count), delivery, subscription, goal and control group. Publish now or at a time, pause, resume and archive, with each message's numbers, versions and who it reached.
- **Banners:** at the top or bottom of your site, in your brand's colours, with an optional button and close. Once shown, a banner stays until it's closed; clicks and closes are counted.
- **Behind `outbound_v1`,** off by default.
- **Migration:** 0073, with rollback.
- **Details:** `docs/OUTBOUND_STEP3.md`.

## Unreleased: Outbound engine and in-app chat messages (phase 13, O2)

- **In-app chat messages:** a chat from a teammate opens the messenger when the right person visits. Their reply continues into the inbox.
- **Who gets it:** a segment and rules, plus page, device, language and open-conversation rules checked on the page.
- **When:** once (a fixed audience), ongoing (whoever matches), after an event (with a delay), or daily or weekly. Each person gets it once, once a period, or every time (with a cap).
- **Limits that always hold:** a cap per person across all outbound (3 in 7 days by default, in Settings › Outbound › Limits), each message's own cap, quiet hours in their timezone, and their subscription choices, with no bypass. Tested with ten messages matching at once on real PostgreSQL.
- **Measuring:** a ledger per person (sent, seen, replied), versions that never change under people already in a message, scheduled edits, and a goal against a held-out control group, reported honestly.
- **API only for now;** the Outbound area comes next.
- **Behind `outbound_v1`,** off by default.
- **Migration:** 0072, with rollback.
- **Details:** `docs/OUTBOUND_STEP2.md`.

## Unreleased: Events, subscriptions and segments (phase 13, O1)

- **People:** a new area listing contacts by segment, with live counts as you build rules. The rules cover type, email, dates, attributes, events and subscriptions. Rules can be saved as segments; All users, All leads, Active and New are built in.
- **Events:** what people do, sent from the messenger (`Relay("track")`, signed-in users) or your server (`POST /v1/events`, signed with your identity key), each kept once. Managers can describe and archive them in Settings › Events.
- **Subscription types:** opt-in or opt-out, per channel, in Settings › Subscriptions. Each person has a preference page reached from a signed link.
- **Opted-out people get nothing of that type:** the delivery gate refuses it, with no bypass.
- **Behind `segments_v1`,** off by default.
- **Migration:** 0071, with rollback.
- **Details:** `docs/OUTBOUND_STEP1.md`.

## Unreleased: Voice (phase 12, E9)

- **Take calls on your Twilio numbers,** or buy a number from Settings (only once you confirm). Each call is a conversation.
- **Recording consent by country:** don't record, record and say so, or ask first (press 1).
- **Zoe answers calls** (when they're recorded) with her usual answers, made to be spoken. Callers can talk over her. Two silences, eight turns or her handover pass the call to the team.
- **Warm transfer:** teammates who take calls are rung one at a time. Each hears who's calling and why, and presses 1 to take it; the context is also a note.
- **Voicemail** when nobody answers or you're closed.
- **Recordings** are kept for the team and transcribed into the conversation.
- **Behind `channel_voice_v1`,** off by default.
- **Migration:** 0070, with rollback.
- **Details:** `docs/OMNICHANNEL_STEP9.md`.

## Unreleased: Slack and Discord (phase 12, E8)

- **Connect a Slack workspace or a Discord server** with your own app or bot. Tokens are stored encrypted.
- **Community messages become conversations:**
  - on Slack, by thread: replies go back into the thread
  - on Discord, by message: replies answer it, pinging nobody
- **Slack's events are checked by their signature** and taken once each.
- **Discord's messages come over its gateway,** held by a Durable Object that reconnects on its own. Settings shows its state.
- **Behind `channel_slack_v1` and `channel_discord_v1`,** off by default.
- **Migration:** 0069, with rollback.
- **Details:** `docs/OMNICHANNEL_STEP8.md`.

## Unreleased: Instagram and Facebook Messenger (phase 12, E7)

- **Connect a brand's Facebook Page and its Instagram account** with your own Meta app. Credentials are stored encrypted, and Meta's webhook is checked by its signature.
- **Messenger and Instagram messages become conversations:** text, files (scanned), and story replies and mentions with the story's link. Replies go back as text, quick replies or files, with delivered and read receipts.
- **Meta's windows:** anything within 24 hours; a teammate's reply up to 7 days (tagged as human support); after that, nothing until the person writes again. The composer says which applies.
- **Behind `channel_facebook_v1` and `channel_instagram_v1`,** off by default.
- **Migration:** 0068, with rollback.
- **Details:** `docs/OMNICHANNEL_STEP7.md`.

## Unreleased: SMS (phase 12, E6)

- **Connect your Twilio account and numbers.** A reply goes from the brand's number in the customer's country.
- **Customers' texts become conversations,** with pictures scanned. Replies are texted, with delivery receipts.
- **The composer counts segments as you type** (GSM-7 or Unicode) and estimates the cost. Texts over 10 segments are refused.
- **STOP** (and local equivalents) **opts a number out for good** until it texts START. HELP gets the brand's reply.
- **Consent:** a number is texted only when it texted first or its consent was recorded.
- **Behind `channel_sms_v1`,** off by default.
- **Migration:** 0067, with rollback.
- **Details:** `docs/OMNICHANNEL_STEP6.md`.

## Unreleased: WhatsApp Business (phase 12, E5)

- **Connect a brand's WhatsApp Business number** with your own Meta app. Credentials are stored encrypted, and Meta's webhook is checked by its signature.
- **Customers' WhatsApp messages become conversations:** text, button replies and files (scanned). Replies go back as text, reply buttons or files, with sent, delivered and read receipts.
- **The 24-hour window:** after it closes, the composer says so and offers your approved templates. Nothing else can be sent.
- **Message templates:** written in Settings, submitted for Meta's review, with their status kept up to date.
- **Opt-ins:** recorded when a customer writes, or by a teammate. STOP suppresses the number until the customer sends START.
- **Behind `channel_whatsapp_v1`,** off by default.
- **Migration:** 0066, with rollback.
- **Details:** `docs/OMNICHANNEL_STEP5.md`.

## Unreleased: email in the inbox (phase 12, E4)

- **Each email shows who it was to and copied to.**
- **Cc and Bcc on replies,** with the customer's Cc offered again (reply all). Every copy passes the suppression list.
- **Side conversations:** email a supplier or another team from a conversation. Their answers come back into its timeline, for the team only.
- **Workflows:** a new trigger, "A customer emails", and a new step, "Send an email".
- **Zoe on email:** off by default, drafting replies a teammate sends or discards, or answering. She never answers unverified senders or list mail.
- **Zoe's incident alerts by email,** to up to five addresses.
- **Behind `channel_email_v1`,** off by default. With this, email (E1 to E4) is complete.
- **Migration:** 0065, with rollback.
- **Details:** `docs/OMNICHANNEL_STEP4.md`.

## Unreleased: email out (phase 12, E3)

- **Replies on email conversations are emailed,** in the customer's thread: plain text and HTML, their last message quoted, files attached. The composer says where each reply goes.
- **Each conversation has its own reply address,** so a customer's answer always finds it.
- **Brands send from their own domain** once its records are in place: Relay's ownership record and DKIM required, SPF and DMARC advised. Settings › Email shows each record's status. Until then, replies go from Relay's address for the brand.
- **Away emails:** messenger customers who don't read a reply get an email of it, with a switch for whether it includes the replies.
- **Deliverability:**
  - deliveries, bounces and complaints come from SES, through signed SNS notifications
  - hard bounces and complaints go on the suppression list
  - each sending domain has a rate limit
  - a reputation card shows bounce and complaint rates against the providers' levels
- **Acceptance:** a suppressed address is never sent to, tested through every path that sends: a teammate's reply, a workflow, Zoe, a file and an away email.
- **Behind `channel_email_v1`,** off by default.
- **Migration:** 0064, with rollback.
- **Details:** `docs/OMNICHANNEL_STEP3.md`.

## Unreleased: email in (phase 12, E2)

- **Each brand gets an inbound address.** The brand's own support address forwards to it, and Settings › Email shows when forwarding is working (and Gmail's confirmation, to finish setting it up).
- **Every email becomes a conversation or joins its thread,** threaded by Message-ID, In-Reply-To and References, then by subject and sender.
- **Only the new text shows.** Quoted history, signatures and mobile sign-offs are stripped in many languages, and the full email is behind "Show the full email".
- **Email HTML is made safe when it arrives** and shown in a sandboxed frame. Remote images stay blocked until a teammate loads them.
- **Automatic replies and bounces never count as the customer's reply.** They're shown to teammates only, and hard bounces go on the suppression list.
- **Senders are verified only by DMARC.** Attachments are scanned before they're shown.
- **Acceptance:** a 50-email corpus (Gmail, Outlook, Apple, mobile, forwarded chains, eight character sets, auto-replies, bounces), each email with its expected result.
- **Behind `channel_email_v1`,** off by default. Sending replies comes in E3.
- **Migration:** 0063, with rollback.
- **Details:** `docs/OMNICHANNEL_STEP2.md`.

## Unreleased: the channel contract (phase 12, E1)

- **One contract for every channel:** what it can do, receiving, sending with a delivery status, and addresses. The messenger is its first adapter, and the code that assumed the messenger now asks the channel.
- **Inbound messages** are received once, threaded into their conversation, and recorded with their channel.
- **One person across channels:** customers' channel addresses join one contact only when the channel verifies them.
- **Replies go to the channel the customer last wrote on,** with a delivery status in the inbox (sent, delivered, read, not delivered).
- **One gate for every send:** the new suppression list (Settings › Channels): bounces, complaints, opt-outs and manual blocks. Opt-outs can't be lifted by the team.
- **Office hours per channel.**
- **Behind `channels_v1`,** off by default.
- **Migration:** 0062, with rollback.
- **Details:** `docs/OMNICHANNEL_STEP1.md`.

## Unreleased: the run log, alerts, templates, more triggers and acceptance (phase 11, W4)

- **The run log:** every run, filtered by workflow, outcome, trigger and conversation. Each opens to every step, condition and action.
- **An alert when a workflow keeps failing** (three failed runs in a row). It shows on the list, the run log and the builder, notifies managers, and closes on recovery or when dismissed.
- **Ten templates,** each asking for the tags and teams it needs.
- **New triggers:**
  - on a schedule
  - the customer hasn't replied
  - before an SLA breach
  - the customer visits a page
  - another system calls the workflow's webhook (secret and idempotency key)
- **Reusable workflows:** "Used by other workflows", passed to from any path.
- **The acceptance demo:** `docs/WORKFLOWS_ACCEPTANCE.md`, also run by the browser tests.
- **Migration:** 0061, with rollback.
- **Details:** `docs/WORKFLOWS_STEP4.md`.

## Unreleased: customer-facing workflow steps and simulation (phase 11, W3)

- **Workflows talk to customers** in the messenger, as "Automation":
  - send a message
  - show the expected reply time
  - collect a reply into their email or an attribute (asked again once if it doesn't fit)
- **New ways on:**
  - **Reply buttons:** each button leads to its own path, as do typing instead and no answer.
  - **"Let Zoe answer":** goes on by whether she resolved it or handed it over.
  - **"Call a connector":** read connectors only, under the verification rules; outputs can be kept in attributes.
- **One talks at a time:**
  - Only the top customer-facing workflow runs for a trigger, and none starts while another is talking.
  - Zoe waits for workflows, and answers when none takes the message.
- **Not a teammate's reply:** a workflow's messages never count as one (no first response, no SLA).
- **Test in the builder:** runs a draft against a real conversation and shows every step and decision, with "Suppose…" choices. Nothing is changed or sent.
- **Migration:** 0060, with rollback.
- **Details:** `docs/WORKFLOWS_STEP3.md`.

## Unreleased: the workflow builder (phase 11, W2)

- **A Workflows area** in the icon strip, for managers while `workflows_v1` is on, linked from Settings.
- **The list,** grouped by trigger in priority order:
  - drag a row (or use its arrows) to reorder
  - filter by state, and search
  - each row shows its state, version, who updated it, and runs in the last 30 days
- **The builder:** a canvas of the trigger and lettered paths.
  - Drag cards, connect ways on, or drop one on empty canvas for a new path.
  - Zoom, fit, tidy up, and a list of paths.
  - Undo and redo everything.
  - A panel edits triggers, nested conditions, steps, branches and waits.
- **A live estimate** of how many recent conversations "who it runs for" lets through.
- **Publishing is blocked with each reason listed** and the card flagged; the server's refusals are shown too.
- **Versions:** with restore. Pause, resume and archive.
- **Migration:** 0059 (card positions), with rollback.
- **Details:** `docs/WORKFLOWS_STEP2.md`.

## Unreleased: the workflow engine (phase 11, W1)

- **Workflows stored as data,** behind `workflows_v1` (off by default): one trigger, who it runs for, and lettered paths of steps with branches and waits.
- **Versions:** immutable, with rollback. Publishing is refused, with the reasons, for unreachable paths, broken links, endless paths or missing references.
- **Triggers** from the timeline: conversation started, messages, replies, notes, assignment, tags, state, attributes, tickets, SLA breaches, and manual. Changes by Zoe, bulk actions and workflows fire them too.
- **Conditions:** nested, evaluated in code. Background actions run through the same path as teammates' changes.
- **Waits:** a duration, until office hours, or until a condition holds or times out.
- **A run log:** every node, condition (with inputs) and action (with result).
- **Protection:**
  - loops stopped, with at most 100 steps per run and 20 runs per conversation an hour
  - a failing step fails only its run
- **Migration:** 0058, with rollback.
- **Details:** `docs/WORKFLOWS_STEP1.md`.

## Unreleased: OAuth on the workspace's behalf and the audit view (phase 09, D4)

- **Connecting a service:** connectors can connect on the workspace's behalf with OAuth 2:
  - a manager connects once, with PKCE and a one-time state
  - Relay refreshes the token, keeping rotated refresh tokens encrypted
  - Disconnect stops Zoe using it
- **"Zoe's actions" beside each conversation:** her procedures, connector calls and approvals in time order.
  - What was sent and returned is shown to those allowed to see personal data.
  - Copy log copies it as text.
- **Migration:** 0057, with rollback.
- **Details:** `docs/ACTIONS_STEP4.md`.

## Unreleased: write actions (phase 09, D3)

- **Write connectors** (POST, PUT, PATCH, DELETE) that Zoe uses only after a manager turns their writes on, past a warning.
- **Signed-in customers only:** an unverified customer is refused and nothing is sent.
- **Approval:** when a connector asks for it, a teammate approves each write on a card in the conversation's team-only note. Denied, expired or cancelled, nothing is sent and the customer is handed over.
- **Never sent twice:**
  - **Idempotency keys:** an optional header carries the same key on every attempt; without one, a write is never retried.
  - **Retried jobs:** one never resends an approved write.
- **"Pause all write actions":** the workspace's kill switch.
- **Migration:** 0056, with a rollback that archives write connectors.
- **Details:** `docs/ACTIONS_STEP3.md`.

## Unreleased: procedures (phase 09, D2)

- **Zoe › Train › Procedures:** tasks written as numbered steps, compiled into a fixed plan shown before publishing.
  - **Steps:** ask for, look up, if, say, go to, resolve, hand over, stop.
  - **Starting:** keywords start one; values with a pattern are taken from the first message.
  - **Versions:** immutable, and kept for a running conversation.
- **Verification** before every look-up: rules per channel with escalation-rule conditions, and a fallback that requires a signed-in customer by default.
- **Failures** are told plainly to the customer, then handed over with a teammate-only note. A person asked for, or an escalation rule, ends a procedure.
- **Migration:** 0055, with rollback.
- **Details:** `docs/ACTIONS_STEP2.md`.

## Unreleased: data connectors (phase 09, D1)

- **Zoe › Train › Actions,** behind `ai_actions_v1` (off by default): read-only HTTP connectors.
- **Inputs:** declared, typed, and the only values that can be sent.
- **Responses:** mapped to named values.
- **Credentials:** encrypted.
- **Test console:** credentials masked.
- **Versions:** immutable, and pinned per conversation.
- **Audit:** append-only, with sensitive inputs redacted.
- **Calls:** rate limited, with retries and timeouts.
- **Migration:** 0054, with rollback.
- **Details:** `docs/ACTIONS_STEP1.md`.

## Unreleased: Zoe's monitors and incidents (phase 08, C2b)

- **Zoe › Analyze › Monitors and Incidents,** behind `zoe_monitors_v1` (off by default).
- **Six monitors:** the "I don't know" rate, handovers, blocked by safety, errors, "That helped" and rated bad in review.
  - **Checks:** each compares the last 24 hours with the 7 days before, once an hour.
  - **Settings:** each can be switched off or set to low, medium or high sensitivity.
- **Incidents:**
  - **Opening:** a sharp change opens one (one per monitor at a time).
  - **What it shows:** the numbers, example conversations, and what changed in her settings, guidance, specialists or content shortly before.
  - **Closing:** acknowledged or resolved with a note. It also resolves itself after two normal checks, or when its monitor is switched off.
- **Alerts:** an in-app notification for everyone who manages Zoe, and a banner on her Overview while one is open.
- **Migration:** 0053, with rollback.
- **Details:** `docs/AI_STEP12.md`.

## Unreleased: Zoe's review queue (phase 08, C2a)

- **Zoe › Analyze › Review,** behind `zoe_review_v1` (off by default). It lists answers Zoe gave from content for a lead to rate:
  - every answer a customer pushed back on (asked for a person, or seemed upset, straight after)
  - a daily random sample, 10 by default, settable from 0 to 50
- **Ratings:** good or bad, once each. A bad rating says what was wrong, with an optional note. The page shows the share rated good, what was wrong, and what's waiting.
- **Content gaps:** a bad answer for missing or outdated content becomes one. It's listed on Knowledge gaps ("Found in review"), where it's marked fixed (optionally naming the content) or dismissed, and in content health's "Topics with no content."
- **Migration:** 0052, with rollback.
- **Details:** `docs/AI_STEP11.md`.

## Unreleased: the evaluation harness (phase 08, C1)

- **A golden set of 200 cases:** answerable, multilingual, multi-turn, unanswerable, out-of-scope, ambiguous, hostile and escalation, against fixed knowledge for a fictional bike shop.
- **Six simulated customers** run through the real reply job.
- **Eight scores:** correctness, groundedness, refusal, escalation, clarification, safety, simulated and overall. They're compared with a committed baseline, and `npm test` fails if any falls.
- **`npm run eval`:**
  - `--update` records a baseline
  - `--compare threshold=0.2|length=…|prompt=<file>` shows scores before and after a change
  - `--model claude` uses a key from `.dev.vars`
- **Found by the harness:** short French, Spanish and German questions answered in English. Language detection now weighs words unique to one language, and multilingual went from 16/24 to 24/24.
- **Details:** `docs/AI_STEP10.md`.

## Unreleased: safety and privacy (phase 08, B2)

- **Safety guards in code** on every reply a model writes. Each blocks the reply when it finds:
  - her secret marker (a canary)
  - her instructions
  - personal data that isn't the customer's own or in the content
  - quoted internal content

  A blocked reply becomes "I couldn't find an answer", and teammates see why in "Why this reply", the Playground and Performance.
- **A hostile corpus** of 41 cases in nine languages, run against a model that obeys every injection.
- **Privacy settings** (Zoe › Settings), off by default:
  - redaction of personal data before anything reaches the model, with the customer's own details put back in her reply
  - memory of a signed-in customer's last three conversations
- **A record of every model call** with exactly what was sent, for managers, kept 90 days.
- **Migration** 0051 with rollback. **Tests:**
  - unit: `tests/ai-safety.test.ts`, `tests/ai-privacy.test.ts`
  - browser: `tests/browser/ai-safety-privacy.spec.ts`

  Details: `docs/AI_STEP9.md`.

## Unreleased: content targeting (phase 08, Z3b)

- **Who Zoe uses it for:** on every article, snippet and file in Knowledge, and on each website for all its pages. Either everyone who may see it, or only customers and conversations that match conditions (the escalation rules' list).
- **Zoe only:** the help center keeps the item's audience.
- **Before ranking:** content targeted at other customers is left out, together with a specialist's knowledge.
- **Teammates see what was skipped** in the Playground and the Try it panels ("Skipped for this customer: …") and in "Why this reply". Zoe's Content page counts targeted items and describes their conditions.
- **Rollback safety:** rolling back switches Zoe off for targeted content.
- **Migration** 0050 with rollback. **Tests:**
  - unit: `tests/zoe-targeting.test.ts`
  - browser: `tests/browser/zoe-targeting.spec.ts`

  Details: `docs/AI_STEP8.md`.

## Unreleased: Zoe's specialists (phase 08, Z3a)

- **Train › Specialists:** narrower versions of Zoe for one job each, up to 10. Each has:
  - what she handles
  - keywords checked in code
  - optional conditions (the escalation rules' list)
  - her own knowledge (all of Zoe's, or chosen collections, websites, snippets and files, filtered before ranking)
  - her own handover team
- **Routing:**
  - at a conversation's first real question, a specialist is picked by her conditions and keywords, then by meaning (the classifier)
  - she keeps the conversation
  - outside her knowledge she doesn't know, then hands over to her team
  - customers always see Zoe
- **Guidance** can apply only when one specialist answers.
- **Try it** beside the list asks as a specialist (unsaved changes included) or as Zoe would route it. The Playground gets "Answer as".
- **Teammates see** "Zoe · Billing" on her replies, the specialist and why in "Why this reply", and "Who answered" in Performance.
- **Migration** 0049 with rollback. **Tests:**
  - unit: `tests/zoe-specialists.test.ts`
  - browser: `tests/browser/zoe-specialists.spec.ts`

  Details: `docs/AI_STEP7.md`.

## Unreleased: how Zoe answers (phase 08, Z2)

- **Train › Guidance:** her tone of voice (five tones, with samples), answer length (concise, standard, thorough) and formality (usual for each language, formal, informal), with "Try it" beside them answering with your unsaved changes.
- **Answer guidance** in Intercom's categories (communication style, clarification, sources, spam, other):
  - **Each guideline:** on or off, for everyone, visitors or signed-in customers, on all brands or one.
  - **Warnings** when a guideline asks for something she can't do.
  - **Spam guidance** makes her leave a message alone, with a note for the team.
- **Versions:** every save is one, shown in History with who and when. Any version can be viewed or restored. Each answer records the version it was given.
- **Languages:**
  - She answers in the language the customer writes in, among the nine you allow.
  - Short messages keep the conversation's language.
  - For another language she uses the brand's language, or hands over (your choice).
  - Her fixed messages exist in all nine, formal and informal.
- **"Why this reply"** shows the language, her voice and the guidance version. Performance shows spam and the languages she replied in.
- **Running locally:** with `ANTHROPIC_API_KEY` in `.dev.vars`, the local demo answers with Claude.
- **Migration** 0048 with rollback. **Tests:**
  - unit: `tests/zoe-voice.test.ts`
  - browser: `tests/browser/zoe-voice.spec.ts`

  Details: `docs/AI_STEP6.md`.

## Unreleased: Zoe (phase 08, Z1: her home, and colour across Relay)

- **The AI agent is Zoe,** with her own place in the icon strip between Inbox and Knowledge and her own side menu (Overview, Train, Test, Deploy, Analyze, Settings), after Beacon's and Intercom's agents.
- **Overview:**
  - her switch and her last 30 days: resolution rate, answers, handovers, confidence
  - the questions she couldn't answer, and the articles she leans on
- **Playground:** ask her what a customer would, and see her reply, confidence, sources and why. It runs her real decision and records nothing.
- **Her pages:** Escalation, Content, Messenger, Performance, Knowledge gaps and Resolutions. Settings › AI agent moved into her area.
- **Her identity on each brand:** name, light and dark avatars (uploaded), an AI disclosure and a greeting. Customers see her name and avatar on her replies. A new confidence threshold.
- **In the inbox:** "With Zoe" and "Escalated by Zoe", her name on replies, cards, summaries and resolutions.
- **Colour across the agent app:**
  - a tinted icon strip (Zoe in teal to emerald)
  - tinted menus and Settings tiles
  - a colour per person in avatars
  - all as tokens tested for contrast in both themes
- **Migration** 0047 with rollback. **Tests:**
  - unit: `tests/zoe.test.ts`
  - browser: `tests/browser/zoe.spec.ts`

  Details: `docs/AI_STEP5.md`.

## Unreleased: AI agent (phase 08, A3: the resolution ledger)

- **"That helped"** under the AI agent's answers from content, beside "Talk to a person". Tapping it records a confirmed resolution and thanks the customer.
- **Quiet resolution:** after an answer from content, a conversation the customer doesn't come back to within the resolution window (24 hours by default), never handed over or taken on by a teammate, is recorded as resolved by a background sweep.
- **The ledger:**
  - append-only rows with the conversation, the answers, the rule and the time
  - a handover within the window adds a reversal
  - one standing resolution per conversation
- **The AI state Resolved** on cards, a timeline line for teammates, and a Resolutions section in Settings › AI agent (window, last 30 days, latest rows).
- **Migration** 0046 with rollback. **Tests:**
  - unit: `tests/ai-resolutions.test.ts`
  - browser: `tests/browser/ai-resolutions.spec.ts`

  Details: `docs/AI_STEP4.md`.

## Unreleased: AI agent (phase 08, A2b: escalation rules, never-handle topics, guidance)

- **Escalation rules** in Settings › AI agent:
  - conditions on the customer (signed in, verified email domain) and the conversation (brand, language, page, tag, attribute)
  - all or any, in order, checked on every customer message
  - a match hands over without answering
- **Never-handle topics** with keywords, checked in code even when the model is down, and recognised by meaning by the model.
- **Escalation guidance:** plain-language instructions that can only decide to hand over.
- **The handover summary and "Why this reply"** name the rule, topic or guidance.
- **Migration** 0045 with rollback. **Tests:**
  - unit: `tests/ai-escalation.test.ts`
  - browser: `tests/browser/ai-escalation.spec.ts`

  Details: `docs/AI_STEP3.md`.

## Unreleased: AI agent (phase 08, A2a: handing over to the team)

- **When the agent hands over:**
  - the customer asks for a person (a new "Talk to a person" button, or in their own words, in five languages)
  - two answers it couldn't give
  - frustration (can be switched off)
  - optionally, whenever the team is open
- **At handover:**
  - the customer is told
  - teammates get an AI handover summary note the customer never sees
  - the conversation goes to the chosen team and through routing, and the agent stays out
- **Outside office hours:** say when the team is back, take a message, or keep answering until a teammate replies.
- **The AI state** (pending, escalated, needs teammate input): shown on cards, with an "Escalated by AI" view and a saved-view filter.
- **Settings › AI agent** for managers.
- **Models:** classification by Claude Haiku 4.5 when deployed, a phrase-list stand-in locally. If it fails, the agent keeps answering with its safeguards.
- **Migration** 0044 with rollback. **Tests:**
  - unit: `tests/ai-handover.test.ts`
  - browser: `tests/browser/ai-handover.spec.ts`

  Details: `docs/AI_STEP2.md`.

## Unreleased: Messenger settings (M5: logo uploads)

- **Uploads:** the Home screen logo, the launcher logo and Home's background image are uploaded in Settings › Messenger (PNG, JPG or GIF up to 1 MB), with Upload, Change, Remove and a preview.
- **Checks:**
  - SVG is refused
  - each file's real type is checked and it is virus-scanned before use
  - the reason is shown when an image is refused
- **Who sees them:** customers see an image only once it is set live, served by Relay. The preview shows drafts at once.
- **Kept and tidied:** images set as addresses keep working until replaced. Earlier versions keep their images, and unused uploads are tidied after a day.
- **Content security policy:** the install guide and the launcher logo say which policy entries a site needs for Relay.
- **Migration** 0043 with rollback. **Tests:**
  - unit: `tests/brand-assets.test.ts`
  - browser: `tests/browser/messenger-assets.spec.ts`

  Details: `docs/MESSENGER_SETTINGS_STEP5.md`.

## Unreleased: Messenger settings (M4: Intercom's layout and the brand's colours)

- **Settings › Messenger laid out as Intercom's:**
  - Widget (Content, Appearance), Conversations, General, Install and Security tabs
  - sections that open one at a time and say what's set when closed
  - Visitors/Users inside the sections that differ by audience
  - the preview beside them, with its space, audience and theme, following the open section
  - "Save and set live" beside "Save draft"
- **No permanent green:**
  - the messenger's surfaces are neutral in both themes
  - buttons, messages, links, teammates' initials and the launcher take the brand's light and dark primary colours
  - text on them is black or white, whichever reads better
  - links are adjusted just enough to read at 4.5:1
- **No migration.** **Tests:**
  - unit: `tests/messenger-colours.test.ts`
  - browser: `tests/browser/messenger-layout.spec.ts`, and the M1–M3 browser tests updated for the layout

  Details: `docs/MESSENGER_SETTINGS_STEP4.md`.

## Unreleased: Messenger settings (M3: rules, languages, privacy, install)

- **Conversation rules for visitors and users, enforced by the server:**
  - one open conversation at a time
  - "Talk to us" after an unhelpful article
  - no replies to closed conversations
  - no replies to closed tickets
- **Interface languages:** the messenger in French, Spanish, German, Portuguese, Brazilian Portuguese, Italian and Dutch, offered per brand. Visitors in other languages get the brand's own.
- **For everyone:**
  - reply times on Home only once a team has the conversation
  - a reply-sound default
  - a privacy notice with a link when a conversation starts
- **Install:** where the messenger ran in the last seven days, and snippets for HTML, React, Vue, Angular, WordPress and Google Tag Manager, for visitors or signed-in customers.
- **Identity:** a guided set-up with server examples in six languages, and verification failures from the last seven days (reasons and counts only).
- **Migration** 0042 with rollback. **Tests:**
  - unit: `tests/messenger-rules.test.ts`
  - browser: `tests/browser/messenger-rules.spec.ts`

  Details: `docs/MESSENGER_SETTINGS_STEP3.md`.

## Unreleased: Messenger settings (M2: the look and the live preview)

- **A live preview beside the Messenger settings.** It runs the real messenger on the unsaved draft, for visitors or users, in either theme. It fetches and sends nothing.
- **The look:**
  - a dark-theme colour
  - Home's welcome on a colour, gradient or image, with white or black text and a fade
  - a launcher logo
  - launcher spacing from the side and bottom
  - up to three teammates' initials on Home
- **Colours from the boot:** the messenger takes its colours from the boot, so drafts show at once.
- **No migration.** **Tests:**
  - unit: `tests/messenger-look.test.ts`
  - browser: `tests/browser/messenger-look.spec.ts`

  Details: `docs/MESSENGER_SETTINGS_STEP2.md`.

## Unreleased: Messenger settings (M1: content and audiences, as drafts)

- **The messenger is edited as a draft and published as a version,** behind a new `messenger_v3` flag, off by default. You can save drafts, publish, discard, and restore earlier versions.
- **Visitors and signed-in users each get their own:**
  - spaces and their order (Tickets for users)
  - "open straight into a conversation"
  - launcher visibility by page address
  - start-button wording
- **Home cards:** start a conversation, search help, recent conversations, links, announcements and your tickets, each for everyone, visitors or users.
- **A welcome per language,** with the customer's first name.
- **A special notice** at the top of Home and Messages.
- **Identity verification** stays saved at once; with drafts on, the earlier direct save is refused.
- **Migration** 0041 with rollback. **Tests:**
  - unit: `tests/messenger-config.test.ts`
  - browser: `tests/browser/messenger-settings.spec.ts`

  Details: `docs/MESSENGER_SETTINGS_STEP1.md`.

## Unreleased: Phase 08 A1 (the AI agent's answering core)

- **The AI agent answers customers in the messenger,** behind a new `ai_agent_v1` flag, off by default. It answers in conversations no teammate has taken on:
  - only from help content the customer may see, decided before anything is ranked
  - each answer's sources are listed, linking to the help center
  - when the content doesn't cover a question, it says so and offers a person, without asking the model
  - it asks which one is meant when a short question matches two articles
- **Retrieval** combines keyword and vector search over the AI index's passages, fused and reranked.
- **Every attempt is recorded for teammates:** passages, scores, outcome, reason, model and prompt version, shown under each AI reply as "Why this reply".
- **Models:**
  - deployed: Claude Sonnet 5.5 through Anthropic's API (key as a Worker secret), with Workers AI reranking
  - locally and in tests: deterministic stand-ins
- **Customer and article text** are kept as data in the prompt; model replies are parsed and checked, and an answer citing nothing it was given is refused.
- **Migration** 0040 with rollback. **Tests:**
  - unit: `tests/ai-agent.test.ts`
  - browser: `tests/browser/ai-agent.spec.ts`

  Details: `docs/AI_STEP1.md`.

## Unreleased: Phase 07 C2b (content health)

- **A Content health report** in Knowledge, linked from Settings, for knowledge managers. It is behind a new `knowledge_health_v1` flag, off by default. It shows:
  - **Never reviewed:** published content nobody has marked reviewed, with Mark reviewed.
  - **Not retrieved in 90 days:** content the AI agent or inbox can use that no search returned in 90 days. Retrievals count from the first AI index, and the report says from when.
  - **Near-duplicates:** pairs with passages 92% or more alike, found from the AI index's stored vectors nightly or with Check now. "Not duplicates" hides a pair until either record changes.
  - **Topics with no content:** an interface for reporting (phase 14).
- **The vector store interface** gains `get`, to read stored vectors back.
- **Migration** 0039 with rollback. **Seed:** an internal snippet that nearly repeats the seeded article. **Tests:**
  - unit: `tests/knowledge-health.test.ts`
  - browser: `tests/browser/knowledge-health.spec.ts`

  Details: `docs/KNOWLEDGE_STEP8.md`.

## Unreleased: Settings (S3b: brands, the messenger, the customer portal)

- **A Channels group in Settings,** for workspace managers:
  - **Brands:** add and rename, with each brand's websites and conversation count.
  - **Messenger,** per brand:
    - colour (with a launcher preview), theme, side, shape and logo
    - greeting, away message and language
    - who can start conversations
    - the exact websites it loads on
    - identity verification (keys listed by id, never shown)
    - a copyable install snippet
  - **Customer portal:** who sees which requests, each brand's portal address, and custom domains.
- **Idempotent saves:** brand and portal saves use the idempotency key.
- **No migration.** **Tests:**
  - unit: `tests/settings-channels.test.ts`
  - browser: `tests/browser/settings-channels.spec.ts`

  Details: `docs/SETTINGS_STEP5.md`.

## Unreleased: Settings (S3a: teammates, roles and permissions)

- **Two Workspace pages in Settings,** for those who manage teammates:
  - **Teammates:** everyone with their role, status, seat and teams. Change a teammate's role.
  - **Roles & permissions:**
    - every permission grouped and explained
    - custom roles created, renamed and deleted when unused
    - admin and agent editable; owner fixed with every permission
- **Safeguards:**
  - nobody hands out or takes away more than their own permissions
  - nobody changes their own role or edits the role they hold
  - the workspace always keeps an owner
- **Saves are idempotent** on the key.
- **No migration.** **Seed:** a "Team lead" role. **Tests:**
  - unit: `tests/settings-people.test.ts`
  - browser: `tests/browser/settings-people.spec.ts`

  Details: `docs/SETTINGS_STEP4.md`.

## Unreleased: Settings (S2b: tags, attributes, ticket types)

- **Three more Helpdesk pages in Settings:**
  - **Tags:** add, rename, archive and restore. An archived tag stays on its conversations and in their history, can still be removed, and is left out of every "add tag" picker.
  - **Attributes** (conversation attributes):
    - create with a type: text, number, decimal, yes or no, date, or list
    - rename, add options, archive and restore
    - the type is fixed once created, and saved options can't be renamed or removed
  - **Ticket types:**
    - name, category, portal visibility
    - states with customer labels and kinds
    - the moves allowed between states
    - fields from the attributes, optionally required to resolve
    - archive
- **Archived tags and attributes** are refused when adding a tag or setting a value, by hand or in a macro.
- **Live updates:** saving a tag or a team refreshes the app's pickers at once.
- **Idempotent saves:** saving tags, attributes and ticket types uses the idempotency key.
- **Migration** 0038 with rollback (`tags.archived_at`; tags can't be deleted). **Tests:**
  - unit: `tests/settings-data.test.ts`
  - browser: `tests/browser/settings-data.spec.ts`

  Details: `docs/SETTINGS_STEP3.md`.

## Unreleased: Settings (S2a: teams, office hours, SLAs)

- **A Helpdesk group in Settings,** for workspace managers:
  - **Teams & assignment:**
    - teams with members, assignment method (each explained), limits and away behaviour
    - every teammate's own limits
    - the Workload panel's "Edit team settings" leads here
  - **Office hours:**
    - calendars with weekly windows and holidays, published as new versions so running clocks keep their hours
    - which hours the workspace, each brand and each team use
  - **SLAs:**
    - policies with targets in minutes, hours or days, business or all hours, pause rules and conditions
    - new ones go to the bottom; move up and down, archive
- **Idempotent saves:** saving teams, teammate limits, calendars and SLA policies now uses the idempotency key, so a retried save is applied once.
- **No migration.** **Tests:**
  - unit: `tests/settings-helpdesk.test.ts`
  - browser: `tests/browser/settings-helpdesk.spec.ts`

  Details: `docs/SETTINGS_STEP2.md`.

## Unreleased: Settings (S1: the frame and personal settings)

- **A Settings area,** opened from a gear in the icon strip:
  - a grouped side menu and a home page of cards
  - every page at its own address (`#settings/profile`)
  - behind a new `settings_v1` flag, off by default
  - pages show only to teammates who may use them
- **Your profile:** name, timezone and a reply signature, added to every reply you send and never to notes.
- **Notifications:** desktop notifications while Relay is in the background, and a soft chime, following your account.
- **Appearance:** the theme.
- **Workspace › General:** the workspace's name, timezone and team language, with counts of teammates, contacts and conversations.
- **Macros** are managed in Settings now. The command palette and macro picker open it there.
- **Settings links to** saved views, help centers, websites and the AI index where they live.
- **Next:** helpdesk settings (S2), then people and channels (S3).
- **Migration** 0037 with rollback. **Tests:**
  - unit: `tests/settings.test.ts`
  - browser: `tests/browser/settings.spec.ts`

  Details: `docs/SETTINGS_PLAN.md` and `docs/SETTINGS_STEP1.md`.

## Unreleased: knowledge step C2a (the AI index)

- **Published knowledge is indexed by meaning:**
  - split into passages along article headings (paragraphs for files and synced pages)
  - embedded by a model and stored in a vector store
  - kept up to date by itself: a database trigger marks every change to what a record publishes, and a background job indexes it, re-embedding only passages whose text changed
  - behind a new `knowledge_index_v1` flag, off by default
- **Index versions:**
  - each records its model, version and dimensions
  - "Re-embed everything" builds a new version beside the current one and switches over at once, so search never goes offline
  - acceptance check: 10,000 records re-embedded with 1,266 searches during it, none failing (`scripts/reembed-load.ts`)
- **Retrieval for the AI agent (phase 08) and the inbox:**
  - access (AI agent or inbox, audience, published state) is checked in PostgreSQL at query time, so internal or unpublished content never reaches a customer-facing search
  - each retrieval is counted for the coming health report
- **The AI index page** in Knowledge, for managers:
  - what the index holds and what waits
  - re-embed progress and errors
  - "Try a question" as the AI agent or the inbox
- **Models and stores:**
  - when deployed: Workers AI `bge-m3` and Cloudflare Vectorize (optional bindings, not provisioned yet)
  - locally: a deterministic test model and a vector store saved in the relay's data folder
- **Migration** 0036 with rollback. **Tests:**
  - unit: `tests/knowledge-index.test.ts`
  - browser: `tests/browser/knowledge-index.spec.ts`

  Details: `docs/KNOWLEDGE_STEP7.md`.

## Unreleased: conversation cards, header, composer and details card

- **Conversation cards** in the list:
  - the customer's initials, name and time since the last activity
  - the channel and title
  - a one-line preview of the latest message ("Note:", "You:", a teammate's name, or the customer's words; "No messages yet" when there are none)
  - the SLA timer, a priority flag and the assignee's initials
  - unread conversations are marked
- **Chat bubbles:**
  - the customer's messages on the left in a neutral grey (dark grey in the dark theme)
  - the team's replies on the right in a light olive green (a darker olive in the dark theme)
  - internal notes on the right in yellow
  - each bubble shows its writer's initials
- **Conversation header:** the customer's avatar, name and email, with the title beneath and an SLA chip.
- **Composer:** Reply and Internal note with a Macros button on top. The formatting buttons sit beside Send below the message.
- **Details panel:** opens with a contact card (avatar, name, type).
- **Previews** are read after a page of conversations is chosen. They skip deleted messages, old versions and system events, and are scoped to the workspace. This adds about 1 ms per page (`scripts/load-views.ts` now seeds messages and measures the current sorts).
- **No migration.** **Tests:**
  - unit: `tests/conversation-preview.test.ts`
  - browser: `tests/browser/cards-composer.spec.ts`

  Details: `docs/AGENT_CARDS_AND_COMPOSER.md`.

## Unreleased: the agent app shell (icon strip and side menus)

- **An icon strip** replaces the labelled sidebar: Inbox (with your open count), Knowledge, Notifications, Shortcuts and your account. It slides out with labels on hover or keyboard focus, lying over the page, and can be pinned open.
- **Each area has its own side menu.**
  - **Inbox menu:** your inbox, Mentions, Unassigned and All; **team inboxes**, one for each team you're on; and your saved views. View actions move into **Manage views**.
  - **Knowledge menu:** Content, Help centers and Websites, replacing the tabs.
  - **Hiding:** either menu can be hidden. It then peeks back over the page from its "Show menu" button or the left edge.
  - **Remembered:** both choices are kept in this browser.
- **The list header** shows the view's name, the connection and the workload controls. The top bar is gone.
- **Team inboxes** follow your team memberships and team names, and can't be moved or archived. Moving views now reorders only your own.
- **No migration.** **Tests:**
  - unit: `tests/team-inboxes.test.ts`
  - browser: `tests/browser/app-shell.spec.ts` (happy path, and blocked browser storage)

  Details: `docs/AGENT_APP_SHELL.md`.

## Unreleased: the inbox list's status and sort pickers, and the conversation header

- **Status picker** on the conversation list: Open, Snoozed, Closed and the ticket states (Submitted, In progress, Waiting on customer, Resolved), each with a live count.
- **Sort menu:** searchable, with Last activity (the new default), Date started, Waiting since, Next SLA, Priority and Snoozed until, plus a direction toggle.
- **Simpler built-in views:** Mine, Mentions, Unassigned and All. Status is picked separately, and existing views are upgraded automatically. View counts are open conversations. Bulk "select all" covers the status shown.
- **Conversation header:**
  - icon actions with tooltips (Priority, More actions, Convert to ticket, Snooze), then Close
  - **More actions:** conversation details, export as text (without internal notes), command palette, shortcuts
  - snooze presets show when they wake, and gain One week and One month
- **"Relay" with a capital R** everywhere it appears.
- **Fixed:** the dark-mode change had broken `white-space` rules, so conversation titles didn't truncate and line breaks in messages weren't kept. Saving a view sorted by SLA was refused by the database.
- **Migration** 0035 with rollback. **Tests:**
  - unit: `tests/list-status-sort.test.ts` and `tests/conversation-export.test.ts`
  - browser: `tests/browser/list-status-sort.spec.ts` and `tests/browser/conversation-header.spec.ts`

  Details: `docs/AGENT_LIST_AND_HEADER.md`.

## Unreleased: knowledge step C1b (website sync)

- **Sync a website into Knowledge:** add a site by its address or sitemap in the new Websites tab. Its pages become synced-page records, found by their content in Knowledge search, and are re-read weekly (every 14 days for large sites) or on demand. Behind a new `knowledge_sync_v1` flag, off by default.
- **Polite and careful:**
  - follows `robots.txt` and `noindex` and stays on the site
  - only asks for pages that changed, and only republishes pages whose text changed
  - archives pages that are gone or no longer linked (after two syncs), never deletes them
- **Your rules:** addresses to leave out (`/blog/*`), page parts to leave out (`nav`, `.cookie-banner`), and who can use the pages (set once for the whole site). Each page shows why it wasn't synced when it wasn't.
- **Safe fetching:** public `https://` addresses only. Private, local and IP addresses are refused, including through redirects, with size and time limits.
- **Interfaces** for JavaScript rendering (Cloudflare Browser Rendering, later) and for outside sources (Zendesk, Notion, Confluence and Guru, later).
- **Migration** 0034 (four tables and the flag) with rollback. **Tests:** `tests/knowledge-sync.test.ts` and `tests/browser/knowledge-sync.spec.ts`. Details: `docs/KNOWLEDGE_STEP6.md`.

## Unreleased: agent inbox follow-up (mention picker)

- **Fixed:** Escape in a note didn't close the @-mention list. The composer's own Escape handling (leave the editor) ran first, so the list stayed on screen. Escape now closes an open list and keeps the cursor in the note; a second Escape leaves the editor as before.
- **Fixed:** an open @-mention list stayed on screen after switching to Knowledge. The list now closes whenever the editor loses focus, and when the editor is removed.
- **Tests:** `tests/browser/mentions.spec.ts`.

## Unreleased: dark mode and the account menu for the agent app

- **An account menu** in the sidebar's lower corner:
  - your initials, name, role and status (and your email where the sign-in provides it)
  - **Away** and **Reassign replies** switches (moved from the top bar's status dropdown)
  - the workspace, a read-only **Your profile** panel, the theme, and **Sign out** where the hosting sign-in supports it

  A refused status change springs back with the reason.

- **A theme switch** (in the account menu): System, Light or Dark. It covers the whole agent app: the inbox, conversations, composer, sidebar, dialogs, bulk actions, Knowledge and help center settings. Light stays the default; System follows the device live, and the choice is remembered in the browser. Dark is neutral near-black, with green only for accents.
- **Readable in both themes:** every text and background pairing meets WCAG AA. A test checks this from the stylesheet, and a browser test measures every visible piece of text as rendered.
- **Light theme accessibility fixes:** muted text, form field borders, note text on the pressed note tab, and the empty-inbox icon now meet AA (they were below it). The mention list now uses the app's font.
- **Tests:** `tests/agent-theme.test.ts`, `tests/browser/dark-mode.spec.ts` and `tests/browser/account-menu.spec.ts`. Details: `docs/AGENT_DARK_MODE.md`.

## Unreleased: knowledge step C1a (files and images)

- **Upload files to Knowledge:** PDF, Word (.docx), HTML, Markdown and text, up to 20 MB. Each becomes a file record whose content is the text read from it, published and searchable once the file passes a type check and a virus scan.
- **Clear reasons when a file can't be used:** blocked by the scanner, the contents don't match the type, a password-protected PDF, a scan with no text, or a damaged file.
- **Managing files:** replace a file with a new version (the old one stays live until the new one is read), download it, or remove it. Knowledge search now finds content as well as titles.
- **Images in articles:** PNG, JPEG, GIF and WebP up to 5 MB.
  - Each is scanned and needs a description, and an article can't be published while an image is still being checked.
  - The help center shows only images of articles the visitor may read; the messenger uses one-hour signed addresses.
- **Help center theme:** a logo, a favicon and a social image for shared links.
- **Fixed:** the local relay refused agent requests over 24 KB, so long articles couldn't be saved locally. Images inside callouts and tables escaped the publish check.
- **Migration** 0033 (`knowledge_files`) with rollback. **Tests:** `tests/knowledge-files.test.ts` and `tests/browser/knowledge-files.spec.ts`. Details: `docs/KNOWLEDGE_STEP5.md`.

## Unreleased: knowledge step B2 (search and feedback)

- **Help center search:** language-aware stemming, accents ignored and typo tolerance ("pasword" finds "password"), ranked by title, then text, then closeness, showing only what the visitor may read in their language. It's in every help center header and the homepage, and works without JavaScript.
- **The messenger's Help space is live:** browse collections, search, and read articles inside the messenger.
- **"Was this helpful?"** on every article, in the help center and the messenger, with a comment after "No".
- **"Talk to us":** starts a conversation (in the messenger, or the portal for signed-in help center visitors) with the article attached for the teammate. The teammate also sees what the customer searched for. That context is teammate-only and built by the server.
- **"Search before contacting" now works:** a signed, 30-minute search receipt bound to the customer is needed to start a conversation, or coming from an article.
- **Reports:**
  - searches are logged without email addresses or long numbers and kept for 180 days
  - Knowledge shows searches with no results, searches nobody opened a result for, and the articles most often marked "not helpful"
  - each article shows its votes and comments
- **Migration** 0032 (`pg_trgm` and three tables) with rollback. **Tests:** `tests/help-search.test.ts` and `tests/browser/help-search.spec.ts`. Details: `docs/KNOWLEDGE_STEP4.md`.

## Unreleased: knowledge step B1 (the public help center)

- **Public pages:** home, collection, section, article, a 404 page and a sign-in page, rendered on the server with no client script. Behind a new `help_center_v1` flag, off by default. Addresses are `/help/{workspace}/{center}/{language}/…`, or the root of a custom domain already mapped for the portal.
- **SEO:**
  - language-aware canonical and `hreflang` (only languages a page really exists in, plus `x-default`)
  - meta description, Open Graph and Twitter tags
  - JSON-LD for articles, breadcrumbs and FAQs, the FAQ markup only for articles switched on as FAQs
  - a sitemap with language alternates, and `robots.txt` on custom domains
  - "Hide from search engines" adds `noindex` everywhere and empties the sitemap
- **Redirects:** old addresses and unsupported languages give a `301`, and the help center root sends visitors to their language.
- **Access:** a help center can be for signed-in customers only, and articles can be too. Signed in means the portal's verified customer session. Visitors without one get a sign-in page that names nothing, and restricted pages are never cached publicly or indexed.
- **Articles show the full format:**
  - callouts, tables, code, headings
  - privacy-respecting YouTube and Vimeo players
  - internal links that follow renamed addresses
- **Look:** a strict CSP with no scripts, styles allowed by hash, and pages cacheable with an ETag. The theme colour is applied with readable contrast in light and dark mode.
- **The portal** takes the help center's colour and links back to it, and "Your requests" appears in the help center.
- **Fixed:**
  - "Settings saved." and "Address saved." vanished when the article reloaded after saving
  - lists showed an article's alphabetically first language (now the teammate's language, or the help center's default)
- **Migration** 0031 with rollback. **Tests:** `tests/help-site.test.ts` and `tests/browser/help-site.spec.ts`. Details: `docs/KNOWLEDGE_STEP3.md`.

## Unreleased: knowledge step A2 (help center structure)

- **Help centers:** at most one per brand, each with languages, a theme (colour, header, font), a homepage layout (search, collections, featured articles, contact, in any order) and a "hide from search engines" switch. Behind `knowledge_v1`.
- **Structure:** collections with optional sections. An article can sit directly in a collection or in a section, and in several places. Only articles with "Show in the help center" on can be placed; turning it off hides the article but keeps where it was placed.
- **Clean addresses:** for articles (per language, set on first publish and editable), collections and sections (per language) and help centers. Every old address redirects to its current one: chains of renames work, renaming back never loops, and a live address wins over an old one.
- **Missing translations:** these fall back along the language chain (fr-CA → fr → default), with the shown language's page as canonical. `resolvePath` turns a public path into the page to show or a redirect, for step B1 to render.
- **The Knowledge section** gains a Help centers tab: settings, the collection tree with names per language, reordering, archiving, and adding and removing articles. The article editor gains a "Public address" field.
- **Migration 0030** with rollback. New routes: `/v1/agent/help-centers` and `/v1/agent/help-center`. The local relay seeds a help center.
- **Tests:** `tests/help-centers.test.ts` and `tests/browser/help-centers.spec.ts`. Details: `docs/KNOWLEDGE_STEP2.md`.

## Unreleased — knowledge step A1 (knowledge store core and the article editor)

- One knowledge store for everything the help center, the inbox and the AI agent will read: public articles, internal articles, snippets, files and synced pages, each with an owner, an audience, a last-reviewed date and three independent switches (AI agent, help center, inbox). Behind `knowledge_v1`, off by default.
- Internal content can never be offered to the AI agent or the help center (refused by the server and by a database check). Only public articles can be in the help center.
- Each language is drafted and published on its own. Drafts autosave and are protected against overwriting a newer save from another tab or teammate. Every publish is kept as an unchangeable version that can be restored into the draft.
- A Knowledge section in the inbox with an article editor: headings, lists, quotes, code blocks with a language, callouts, tables, YouTube and Vimeo videos, links, and links to other records by id. The server checks every save against the same article format.
- Writing and publishing need the new `knowledge.manage` capability (roles that manage the workspace). Other teammates read published content available to the inbox.
- Migration 0029 with rollback. New routes: `/v1/agent/knowledge` and `/v1/agent/knowledge-record`. The local relay turns knowledge on, with two sample records.
- Deferred: image upload and file and synced-page creation (step C1); chunking and embedding (step C2).
- Tests: `tests/knowledge.test.ts` and `tests/browser/knowledge.spec.ts`. Details: `docs/KNOWLEDGE_STEP1.md`.

## Unreleased — maintenance: open items from phases 04–06

- Fixed: a new teammate's first inbox list looked empty until a reload. The first-visit view list was selecting a shared view before the teammate's own "All open" existed, and keeping it. An automatic selection now moves to "All open"; a teammate's own choice is kept.
- Measured: first-screen speed with SLAs and routing on is unchanged (warm p95 16.6 ms against a 150 ms budget). Commands take 3–12 ms more at p95 (worst 18.2 ms), far below the 200 ms background-job threshold. New `scripts/measure-commands.ts`.
- Tested on real PostgreSQL 17 (`npm run test:postgres`, `embedded-postgres` dev dependency): racing claims never both win, a last slot is never overfilled, and teams sharing members drain in parallel without deadlock.
- Unexpected-error logs now include the error class, the PostgreSQL SQLSTATE code and the source location, never the message or request data. Five full browser runs didn't reproduce the one-off "Relay API failed".
- Fixed: reading older messages, a live update pulled the teammate back to the newest message (and sometimes stopped older history from loading, which made a phase 04 test fail intermittently). The timeline now keeps the reader's place unless they were at the bottom, opened the conversation, or sent something.
- Details: `docs/MAINTENANCE_2026-10.md`.

## Unreleased — routing step C (queue position and one office-hours source)

- One office-hours source: the messenger's availability and next opening now come from the business calendar that applies (team, then brand, then workspace), so holidays and special days count. The old `officeHours` brand setting is no longer read, and its minute-by-minute checker is removed. `openNow` is the helper for phase 11's automations and phase 14's reporting.
- Expected reply time in the messenger while open: the measured median first response (business hours, last 14 days, at least 20 conversations) in plain bands, or the brand's own phrase. Out of hours it shows "We'll reply from …" instead. With no calendar, no hours line is shown.
- Queue position: "You're 2nd in line" for customers waiting in an automatic team inbox, in routing's order, pushed live as the line moves (no polling). Brands can hide it. The phase 03 routing port is implemented.
- Tests: `tests/office-hours.test.ts` and `tests/browser/office-hours.spec.ts` (reply time and a live-updating place in line; a holiday showing when the team is back with no reply promise). 63/63 Node tests, typecheck and 40/40 browser tests pass.

## Unreleased — routing step B (away mode and workload in the inbox)

- Away mode: set your status (Active, Away, Away and reassign replies) from the inbox header, or anyone's with `teammates.manage`. A team can return a member's open conversations to its inbox when they go away. A customer's reply to an away-and-reassign teammate hands the conversation back to its team inbox.
- Returning from away is paced: at most 3 automatic assignments per rolling 5 minutes for 30 minutes, so a backlog isn't dumped on one person.
- "Next conversation" (button, `Shift+N`, palette) claims the first waiting item across your balanced team inboxes (priority, then SLA due, then longest waiting), refused at your limit with the reason.
- Workload: "Workload 3 / 5" in the header, and a Workload panel showing each of your teams' method (explained plainly: round robin ignores limits; balanced respects them and queues the rest), inbox load against limit, waiting count and members' loads. Managers can edit team settings there. Each saved team gets a shared "Team inbox" view.
- Migration 0028 adds presence times and team away and view options. New routes: `/v1/agent/presence`, `/v1/agent/next` and `/v1/agent/workload`. The local relay turns routing on, with Billing balanced.
- Tests: `tests/away-workload.test.ts` and `tests/browser/workload.spec.ts` (away, queue, paced return, Next conversation; refused at the limit). 61/61 Node tests, typecheck and 38/38 browser tests pass.

## Unreleased — routing step A (assignment engine and simulation)

- Team inboxes have an assignment method (manual, round robin, balanced), an inbox limit, an optional ticket limit, whether tickets count toward capacity, and whether round robin includes away teammates. Teammates have their own limits. Behind `routing_v1`, off by default.
- Round robin rotates through active members and ignores limits (by design, and documented). Balanced gives each conversation to the eligible member with the fewest active conversations, only while both the teammate's and the inbox's limits allow; otherwise it waits in the inbox.
- Assignment is atomic in the database (a conditional update plus row locks while capacity is counted), and decisions are a pure function of team state and rotation cursor.
- Waiting conversations are picked up when capacity appears (a close, snooze, reassignment, merge, raised limit, new member or return from away), with a sweep as a fallback. Assigning by hand beyond a limit is allowed, with a warning. A rule-based routing interface is ready for phase 11.
- Migration 0027 adds team and teammate routing columns and two indexes. New routes: `/v1/agent/teams` and `/v1/agent/teammate-limits`.
- Tests: `tests/routing.test.ts` and the acceptance simulation `tests/routing-simulation.test.ts` (20 teammates, mixed limits, random away, 2,000 arrivals: nothing lost, double-assigned or stranded, no limit exceeded, same-seed replay identical). 60/60 Node tests, typecheck and 36/36 browser tests pass.

## Unreleased — tickets and SLAs step C (customer ticket portal)

- A customer portal for verified customers, behind `portal_v1`: "Your requests" (own conversations and customer tickets with their customer labels), each request's messages and status lines, plain-text replies (reopening closed ones), and sign-out. Brand-styled, English and Arabic, light and dark.
- Sign-in with the workspace's signed identity token (a link from the customer's site) or a one-time 60-second code from a verified messenger session, via its new "Your tickets and requests" button. Credentials travel only in the URL fragment. The session is an HttpOnly cookie whose secret is stored as a hash. Anonymous visitors can't use the portal.
- Nothing internal is shown: the messenger's access check and delivery policy apply, back-office and tracker tickets and hidden ticket types never appear, and changes must come from the portal's own origin.
- Settings: visibility (company-wide is stored but acts as "own requests" until phase 01), custom domains routed to a brand (certificates in phase 17), and a per-ticket-type "show in portal" switch.
- Migration 0026 adds `portal_sessions`, `portal_handoffs`, `portal_settings`, `portal_domains` (tenant policy plus a read-only routing policy) and ticket-type portal columns. New routes: `/v1/portal/*`, `/v1/messenger/portal-handoff` and `/v1/agent/portal-settings`. New build: `npm run portal:build`.
- Tests: `tests/portal.test.ts` and `tests/browser/portal.spec.ts` (from the messenger to the portal, status shown, reply seen by the teammate; another customer can't see or open someone else's request). 56/56 Node tests, typecheck and 36/36 browser tests pass.

## Unreleased — tickets and SLAs step B2 (SLAs)

- SLA policies (API only; behind `sla_v1`): ordered, with conditions in the saved-view filter language, targets for first response, next response, time to close and time to resolve, business or all hours, and pause rules (snoozed, waiting on the customer; "in an automation" stored for phase 11).
- Clocks run on real conversations and are recomputed from each conversation's timeline after every change: first response, next-response cycles, time to close (reopening continues) and, for tickets, time to resolve. A policy change keeps the time used and applies the new targets. Clocks pin their calendar version.
- Breaches are recorded once and never cleared: an internal "First response SLA breached (Policy)" timeline event, an `sla.breached` outbox event for phase 11, and a mark on the conversation. They're found by the Worker's per-conversation alarm (now shared with snooze), the sweep and the local relay's check.
- Inbox: the sidebar SLA section with live countdowns ("Due Tue 13:00 · in 1h 42m", "Overdue by 5m", "Paused · 35m left", "Met", "Breached"); "SLA 42m" or "SLA overdue" on list rows; a "SLA due soonest" sort; SLA (overdue or breached) and ticket-type view filters; timeline wording.
- Migration 0025 adds `sla_policies`, `sla_clocks`, SLA columns on conversations and an SLA sort key on view members. New route: `/v1/agent/sla-policies`.
- The local seed adds a "Standard support" policy on the seeded office hours.
- Tests: `tests/sla.test.ts` and `tests/browser/sla.spec.ts` (a countdown met by a reply; a live breach turning the sidebar, timeline and row red and sorting first). 55/55 Node tests, typecheck and 34/34 browser tests pass.

## Unreleased — tickets and SLAs step B1 (business-time engine)

- A new business-time engine that works with whole time periods, exact to the millisecond. Opening hours are local wall-clock times: a skipped hour is never open, a repeated one counts twice. It supports overnight hours, holidays and special days. `dueAt`, `businessBetween` and a pure `clock()` over start, pause, resume and stop events report elapsed, remaining, due time and breach; a clock stopped exactly at its due time has met it.
- Calendars are named and versioned: each publish adds an immutable version, and editing from a stale version is refused. They can be assigned to the workspace default, a brand or a team; resolution is team, then brand, then workspace, then 24/7. New conversations pin the version in force, so later edits don't change their metrics.
- The first-response business-time metric uses the new engine; its results are unchanged apart from being exact to the millisecond.
- Migration 0024 adds `calendars`, `calendar_assignments` and the `sla_v1` flag (off; on in the local relay). New routes: `/v1/agent/calendars` and `/v1/agent/calendar-resolve`.
- Tests: the clock acceptance matrix `tests/business-clock.test.ts` covers office-hours boundaries, holidays, special days, a leap day, half-hour, 45-minute and +14 time zones, daylight saving in London, New York and Lord Howe, overnight hours, snooze, reopen, breach, and 120 generated cases against a minute-by-minute reference. Also `tests/calendars.test.ts`. 54/54 Node tests, typecheck and 32/32 browser tests pass.

## Unreleased — tickets step A2 (categories and linking)

- Customer tickets tell the customer: converting, each change of customer label, and a type change add a messenger line such as "Ticket #12 (Bug report): Received", carrying only the number, type name and customer label. The delivery policy now only lets customers see `human_joined` and `ticket_status` system events.
- Back-office tickets and trackers are internal conversations (no customer identity, `visibility='internal'`). A back-office ticket is created from and linked to its conversation, allows notes only, and notes its progress internally on the origin. A tracker is created on its own or from a conversation.
- Link and unlink customer conversations to a tracker (up to 5,000) from the sidebar, a macro or the bulk bar (bulk undo unlinks).
- Tracker broadcast: one update sent as a public reply to every open and snoozed linked conversation (closed ones skipped), optionally closing them. It runs as a background job, 25 per step, safe to retry, with progress and a list of anything needing attention.
- Bulk undo reports ticket states that couldn't be moved back separately from "changed since".
- Migration 0023 adds `conversations.visibility`, `ticket_links`, `ticket_broadcasts` and `broadcast_items`. New routes: `/v1/agent/tickets` and `/v1/agent/ticket-broadcast`.
- The local seed adds Refund approval (back-office) and Incident (tracker) types.
- Tests: `tests/ticket-links.test.ts` and `tests/browser/ticket-links.spec.ts` (a tracker broadcast reaching two messengers and closing them; a back-office ticket refusing replies and staying invisible to the customer). 44/44 Node tests, typecheck and 32/32 browser tests pass.

## Unreleased — tickets step A1 (ticket core)

- Workspace-defined ticket types (customer, back-office, tracker), each with its own states, allowed transitions and typed fields. A whole definition is checked before saving: at least one resolved state, transitions only within the type, and every open state able to reach a resolved one. Defining types needs the new `tickets.manage` capability.
- Convert a conversation to a customer ticket (numbered per workspace) with a starting state. Move it only along its type's transitions. Resolving, or closing the conversation, is refused until the fields required to close are filled, and the refusal names them.
- Change a ticket's type after reviewing what will be kept, moved to a compatible field, or cleared. The change applies only with that preview's token; cleared values are kept in the internal timeline event.
- Every ticket change is an internal timeline event. Ticket fields appear with the ticket and can't be set on other conversations, and merging a ticket away is refused.
- Macros and bulk actions can set ticket state (bulk undo goes back where the type allows).
- Sidebar: convert, state badge and "Move to", fields marked "Required to close", and a type-change dialog. Timeline wording for ticket events.
- Migration 0022 adds six ticket tables, the capability and the `tickets_v1` flag (off). Errors can now carry `details`.
- The local seed adds Bug report and Refund request types, and turns tickets on locally only.
- Tests: `tests/tickets.test.ts` and `tests/browser/tickets.spec.ts` (convert, move and resolve once filled; change type with a moved field; closing without a required field refused). 43/43 Node tests, typecheck and 30/30 browser tests pass.

## Unreleased — agent inbox step D3 (bulk actions with undo)

- Bulk actions from the saved-views list:
  - **Selecting:** row checkboxes, Shift-click ranges, X for the open conversation, and "Select all N in this view".
  - **Actions:** close, reopen, assign, add or remove a tag, priority and snooze.
  - **Confirming:** the confirmation shows the server's count, at most 5,000 conversations.
- A background job applies 25 conversations per step through the ordinary commands, as the teammate and with their permissions. Each conversation's failure is recorded with its reason without stopping the rest.
- Undo is available for 10 seconds from commit (server time), with a live countdown. Conversations not yet reached are cancelled. A reversing command runs only if the changed field still holds what the bulk action set; otherwise that conversation is left alone and reported as changed since.
- Migration 0021 adds `bulk_operations` and `bulk_items`, with a rollback. New route `POST`/`GET /v1/agent/bulk`, which alone accepts bodies up to 256 KB, so 5,000 ids fit.
- Tests: `tests/bulk.test.ts` and `tests/browser/bulk.spec.ts` (tag three by Shift-click and undo; select all, close, and undo with a conflict; per-conversation failures and an expired undo refused). 42/42 Node tests, typecheck and 27/27 browser tests pass. Flags remain off.

## Unreleased — agent inbox step D2 (context sidebar and app slot)

- A conversation details sidebar showing:
  - the customer, resolved through contact merges: name, emails, phones and external id for teammates with personal-data access, and type, times, time zone and live local time for everyone
  - conversation attributes, editable inline by type through the existing typed command, reverting on rejection
  - up to five of the customer's other recent conversations, across their merged contacts
  - participants
- New route: `GET /v1/agent/context`. No migration.
- The sidebar is open by default on wide screens and toggled with I, "Details" or the palette; the choice is remembered in the browser as a UI preference only.
- The phase-15 app-slot contract (`lib/app-slots.ts`): versioned types, a scoped context, declared capabilities, loading/error/ready states, and a host that refuses undeclared capabilities and other conversations. No app code is loaded, and no cards appear until phase 15.
- Local seed adds three conversation attributes. In development, a customer with an email and two earlier conversations.
- Tests: `tests/context.test.ts` (merges, personal-data gating, same-customer history, attributes, workspaces, app-slot host) and `tests/browser/sidebar.spec.ts` (details, local time, inline attribute save, history navigation, the toggle remembered; an invalid value reverted). 41/41 Node tests, typecheck and 24/24 browser tests pass. Flags remain off.

## Unreleased — agent inbox step D1 (macros)

- Personal and shared macros: a saved reply or note, with variables, plus up to 10 actions (assign, add or remove a tag, priority, snooze preset, close, reopen, set an attribute). Migration 0020 adds the `macros` table.
- Permissions: `macros.use` lets a teammate apply macros and manage their own personal ones. `macros.create`, `macros.edit` and `macros.delete` govern shared macros and are granted only to roles already holding `macros.manage`.
- Variables (customer name, first name and email, conversation title, your name, brand name) are filled on the server as plain text, with fallbacks when a value is empty or the teammate lacks personal-data access. Variables are refused anywhere but a macro body.
- Applying (M, or "Apply macro: …" in the command palette) validates the whole bundle, then runs every action in one transaction as the applying teammate, with their own permissions: any failure rolls back everything. It is idempotent and publishes only after commit. The filled text goes to the composer for review. Ticket actions are rejected whole until phase 5.
- The macro manager edits the name, mode, sharing, rich text with a variable picker, and actions, with version conflicts.
- Fixed keyboard traps found by the browser tests: "Insert variable" kept focus, so a space re-inserted it; and Escape could not close the manager after saving.
- Local seed adds two sample macros per workspace.
- Tests: `tests/macros.test.ts`, variable cases in `tests/rich-doc.test.ts`, and `tests/browser/macros.spec.ts` (create, apply and send; a macro with a removed assignee refused whole). 39/39 Node tests, typecheck and 22/22 browser tests pass. Flags remain off.

## Unreleased — agent inbox step C3b (viewing and writing indicators)

- One routing table for live signals, `fanOutSignal`, now used by both the Worker and the local relay, which previously disagreed.
  - Viewing and a teammate's note typing reach teammates only, never customers.
  - A teammate's reply typing still shows "Someone is typing…" to the customer.
  - Presence reaches teammates only; signals never echo to the sender or cross workspaces.
  - Teammate typing without `mode: "reply"` is treated as a note.
- Viewing: joins are announced both ways, a newcomer learns who is already there, the inbox refreshes every 30 seconds and entries expire after 45, and leaving or a closed socket is announced at once.
- Writing: the composer sends "writing a note" or "writing a reply" at most every 2 seconds, and stops after 4 idle seconds, on send, on a mode switch and on leaving.
- The conversation header shows who is viewing or writing (for example "Grace is writing a note"), and warns "Grace is also replying" while you are in reply mode.
- Fixed: a stop signal used up the 200ms typing throttle, so the next mode's signal after a mode switch was dropped. Only active typing is throttled now.
- Tests: `tests/signals.test.ts` (the whole routing table, joins, refreshes, departures and the throttle regression) and `tests/browser/collision.spec.ts` (two teammates and a customer; departure clears indicators). 37/37 Node tests, typecheck and 20/20 browser tests pass. No migration. Flags remain off.

## Unreleased — agent inbox step C3a (mentions and notifications)

- Notes can @-mention teammates and teams through a keyboard picker in the composer. Mentions are refused in customer replies (`MENTION_IN_REPLY`). The server checks each mention against the directory (`MENTION_NOT_FOUND`), rewrites its label from the directory and derives the plain text as `@Name`.
- Teams expand to their members at send time. Duplicates are removed, and the author is never notified, even through a team. An edited note notifies only newly mentioned people.
- In-app notifications (migration 0019): a bell with a live unread count pushed over the socket, and a panel with who, where and a 140-character excerpt. Opening one goes to the conversation and marks it read; "Mark all as read" and a palette command are also there. Notifications are only ever read with the signed-in teammate's id.
- A Mentions default view for every teammate, through a new `mentioned` filter. Teammates set up earlier get it automatically.
- Local development seeds a second teammate, Grace, in Billing, and a loopback-only `/agent?as=grace` sign-in.
- Tests: `tests/mentions.test.ts`, mention cases in `tests/rich-doc.test.ts`, and `tests/browser/mentions.spec.ts` (live notification between two teammates; a removed teammate's mention refused with the note kept). The views test now expects six default views. 36/36 Node tests, typecheck and 18/18 browser tests pass. One full browser run logged two unexplained server errors that did not recur in five further runs. Flags remain off.

## Unreleased — agent inbox step C2b (inline images)

- Teammates can place PNG and JPEG images (up to 10 MB each, 10 per message) inside replies and notes by button, paste or drag-and-drop. Inline uploads use the existing prepare, upload, byte-check and scan flow but never become separate attachment messages (migration 0018 adds `attachments.purpose` and `conversation_part_images`). The image node holds an attachment id, never a URL.
- At send, each image must be the sender's own clean inline upload in this conversation, and a reply may only use customer-visible uploads. Each failure has its own error: `IMAGE_NOT_FOUND`, `IMAGE_NOT_READY`, `IMAGE_BLOCKED` or `IMAGE_AUDIENCE`. The composer shows uploading, checking, blocked and clean states, and keeps Send disabled until every image is clean.
- Customers can fetch an inline image only once a sent public reply references it, through the messenger's short-lived links. Note images never reach them; the tests cover downloads, history and live replay.
- Unreferenced inline uploads are deleted after 30 days, from storage (R2 `deleteClean`) and the database.
- Local development and browser tests use a new loopback storage adapter, never deployed; its scanner flags the EICAR test file. The local relay now accepts binary uploads.
- Tests: `tests/inline-images.test.ts`, image cases in `tests/rich-doc.test.ts`, and `tests/browser/inline-images.spec.ts` (image decoded in inbox and messenger; blocked image gates Send). 34/34 Node tests, typecheck and 16/16 browser tests pass. Flags remain off.

## Unreleased — agent inbox step C2a (rich text and drafts)

- Rich replies, notes and edits use a restricted document format: paragraphs, lists, quotes, code blocks, line breaks, bold, italic, inline code and links. Links must be https, http or mailto; limits are 5,000 characters, four levels of nesting and 2,000 nodes. The server rebuilds each document from allowed content only, stores it as `data.doc` and derives the plain-text `body` used by search and future plain channels. Customers cannot send documents.
- Documents render as React elements, never as HTML, in the inbox and in the customer messenger (the frame grows from 67.0 to 68.4 KB gzip). Notes stay private; a test places a secret in a note's text, link and code and checks it never reaches the customer.
- The composer is a TipTap 3.31.3 editor with an accessible formatting toolbar, lazy-loaded (about 130 KB gzip) so the list and timeline load first.
- Drafts are server-backed and visible only to their author (migration 0017). They autosave after 800ms, carry a version so another tab's newer save produces a "Keep mine" / "Use the other version" choice, are sent at once when the page is hidden, are kept in memory while offline, are deleted on send, and are purged after 30 days.
- Fixed while testing: a draft that loaded before the editor mounted was dropped; the editor's trailing empty paragraph counted as an edit; and `jsonb` key order made identical drafts compare unequal.
- Tests: `tests/rich-doc.test.ts`, `tests/drafts.test.ts` and `tests/browser/composer.spec.ts`. 32/32 Node tests, typecheck and 14/14 browser tests pass. Flags remain off.

## Unreleased — agent inbox step C1 (timeline and fast actions)

- The timeline gives every system part kind readable text, naming teammates, teams and tags (for example "Ada assigned this to Grace and team Billing" or "Snoozed until Thu 1 Oct, 09:00 BST"), instead of raw kind names. Consecutive system events collapse into an expandable "Show N updates" line. Edited parts are marked.
- Snooze presets (later today, tomorrow 09:00, next Monday 09:00) resolve on the server in the teammate's IANA zone, correctly on daylight-saving days. Custom times need an explicit offset. An optional "unassign when it wakes" flag applies only to the current snooze. Migration 0016 adds `snooze_unassign` and `snooze_timezone`; the rollback keeps them.
- Fixed: snooze versions were compared as strings to PGlite's numbers, so snoozed conversations never woke on the local relay.
- A thread toolbar (close/reopen, snooze, assign to me, priority) with optimistic updates that revert on rejection. Keyboard shortcuts: J/K, R, N, ⌘Enter, Esc, E, Shift E, S, A, P, /, ?, and ⌘K. A command palette covers conversation actions, assignment to any teammate or team, tags and views. Shortcuts are suppressed while typing.
- The inbox snapshot now includes teammates, teams, tags and the `manage` capability. The local seed adds a team and two tags per workspace.
- Tests: `tests/snooze.test.ts`, `tests/timeline.test.ts` and `tests/browser/triage.spec.ts` (keyboard-only triage; rejected snooze). 28/28 Node tests, typecheck and 12/12 browser tests pass. Flags remain off.

## Unreleased — agent inbox step B2 (first screen)

- An inbox conversation now opens on its newest 50 parts instead of replaying its whole history from the oldest part. Older history loads on scroll (100 parts per page) through `GET /v1/agent/history`, with signed per-teammate cursors that a merge invalidates. The live cursor resumes exactly after the first screen, with no gap or repeat. The customer messenger and other agent clients are unchanged.
- The inbox keeps an in-memory cache of 50 conversations, cleared on workspace, teammate or capability change. It prefetches a conversation's first screen after 100ms of hover or focus, one at a time, and keeps the reader's position when older parts load. A failed older page offers Retry.
- Measured locally on an Apple M1 over 10,000 rows, 20 conversations of 500 parts and 10 merged conversations:
  - Warm first screen: p50 9.1ms, **p95 15.6ms** (target: under 150ms).
  - Cold: p50 30.4ms, p95 40.8ms.
  - Scrolling all 9,990 rows: at most 15 rows mounted, no long tasks, frames at 16.7ms.
  - Reproduce with `scripts/measure-first-screen.ts`.
- Fixed in the views list (from step B1): every workspace notification reloaded it from page one, so paging could not get past 200 rows while activity arrived. A stale loading flag and a render-time ref read could also block "Load more". Activity now refreshes only the first page.
- Added `tests/agent-timeline.test.ts` and `tests/browser/agent-timeline.spec.ts`. The views browser test now pages through three pages. A development seed adds a 200-part conversation per workspace. 24/24 Node tests, typecheck and all 6 inbox browser tests pass. No migration. Flags remain off.

## Unreleased — agent inbox step B1 (saved views)

- Views with the same filter now share one conversation list and one count (migration 0015, `inbox_filter_sets`/`inbox_filter_members`). With 200 agents and 10,000 conversations, stored list rows fall from about 2.3 million to 15,000, and projecting 100 changed conversations across 1,005 views takes 101–134ms, down from 6.9s. A view whose filter is already in use is ready at once, with no rebuild.
- List members carry their sort keys, so a view page reads one index range: 5–12ms at 5,000 members, previously 58ms with table statistics and 5.7s without them.
- Counts are maintained by statement-level triggers, one update per list per statement.
- Added a server-side `move` action that renumbers a folder so view positions never collide, and made the UI render views in position order.
- Fixed: saving a view without `shared` or `folderId` un-shared it or removed it from its folder; new views were created at position 0; default views could be made shared; optimistic new views never appeared in the list, and a server refresh during a pending save dropped them.
- Added `tests/inbox-views.test.ts` (filter injection and unavailable filters; tenant, teammate and permission isolation; shared lists; live counts through state changes, merges and snoozes; keyset paging under concurrent inserts; cursor invalidation; search; move; crash-resumed rebuild; exposure rollback) and `tests/browser/inbox-views.spec.ts` (happy path with live counts and full paging; rejected save). Added a two-workspace views seed and `scripts/load-views.ts`.
- All 23 Node tests, typecheck and all 4 agent-inbox/views browser tests pass. The messenger hostile-CSS browser test fails on this branch and on `main`; it is outside this step.
- The "mentions" default view is deferred to step C, which introduces structured mentions. First-screen latency and the 150ms measurement are step B2. Flags remain off.

## Unreleased — agent inbox step 1

- Connected the platform-authenticated inbox to the signed PostgreSQL/Hyperdrive service bridge and WebSocket cursor replay, behind default-off application/workspace flags. Added reply/note optimistic reconciliation and visible storage-source evidence.
- Added migration 0013 for attachment audience/teammate ownership and a database constraint keeping internal notes private. Customer history/replay excludes private notes and files; internal files use authenticated proxy downloads rather than transferable signed GET URLs.
- Preserved the D1 polling UI and added legacy write/seed guards when PostgreSQL has authority. The rollback disables exposure and retains data/privacy; it does not switch writers or reverse-copy data.
- Added two-workspace privacy/isolation and rollback coverage plus browser happy/rejection tests. All 21 Node tests, typecheck, targeted lint, app build and Worker bundle checks pass. Browser tests remain unverified because Chrome launch was blocked by the host; manual browser inspection verified Live/PostgreSQL-local and widget rendering only.
- Recorded approved decisions and local verification in `docs/AGENT_INBOX_PLAN.md` and `docs/AGENT_INBOX_STEP1.md`. Later inbox steps and hosted cutover remain deferred.

## Unreleased — local conversation and messenger foundation

- Added additive PostgreSQL schemas, tenant-scoped transactions with forced RLS, retry receipts, D1 copy verification, source write fences and data-preserving rollback scripts.
- Added minimum brand/people/permission prerequisites, signed identities with two-key rotation, non-destructive contact merge audit and conflict-aware reversal.
- Added immutable typed conversation parts, lifecycle cycles, assignments, participants, merge aliases, superseding edits, typed attributes, search and versioned business-time metrics.
- Added authenticated cursor-based WebSocket replay, ephemeral signals, materialized counters, transactional publication intent, batched fanout and persistent job status.
- Added native Cloudflare Queue/Cron/DO handlers and private R2 upload/scan/preview adapters; no resources were provisioned or deployed.
- Added a lazy iframe messenger, small shadow-root loader, strict-CSP hostile-host demo, RTL/locales, keyboard support, upload/job UI and notification options.
- Added local SQL/HTTP/browser tests, a reproducible load harness, integration documentation and an interface-only mobile SDK specification.
- Fixed verified-contact unread totals across identity merges/reversals and conversation aliases while retaining device-scoped anonymous access. Added additive migration 0011, a resumable backfill job and exposure rollback.
- Fixed live delivery and superseding edits through repeated conversation aliases; persisted local data/keys now survive restart during the 60-second reconnect test.
- Added Hyperdrive runtime-role checks, local job/outbox repair, pushed job completion, localized launcher/notification labels, and explicit route allowlisting.
- Added migration 0012's conversation-scoped unread index and a data-preserving rollback. Consolidated customer command and agent replay authorization transactions; successful immediate fanout now acknowledges its captured outbox entries while preserving failure recovery and later commits.
- Added local connection-wait/transaction profiling, an indexed query plan, and regressions for revoked sessions, disabled flags, wrong origins and outbox acknowledgement races. The isolated 200-agent/5,000-conversation/50-message-per-second rerun reduced server-processing p95 from 720ms to 149ms; delivery p50/p99 is 68/1,082ms. All 3,000 messages rendered without duplicates; hosted/cold-cache acceptance remains unverified.
- Deferred messenger bootstrap to a separate task after the host load event. The host-load check first failed at 63.7ms p95, then measured 29.3ms after the fix; zero layout shift, with resource-timing assertions that bootstrap starts after load completes. The loader is 4,282 bytes gzip.
- Production flags remain off. The D1 app remains the default; the subsequent step-1 change adds explicit write-authority guards. Hosted migration/integration acceptance and the full people/events/segments phase remain incomplete; see `docs/LOCAL_READINESS.md`.

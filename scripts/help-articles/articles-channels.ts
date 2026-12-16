/**
 * Phase 17 L4c2b (docs/LAUNCH_PLAN.md, decisions 47 to 50): the help articles about channels,
 * knowledge sources, people, outbound, reports and the developer platform, appended to `ARTICLES`
 * in `articles.ts` after L4c2a's so every earlier article keeps its id. Each picture is a scene in
 * `scenes-channels.ts`; pages that need an outside provider are shown connected to the local
 * relay's stand-ins, and nothing in a scene reaches a provider.
 */
import { bullets, h2, image, note, p, steps, table, tip, warn } from "./doc";
import type { HelpArticle } from "./articles";

export const CHANNEL_ARTICLES: HelpArticle[] = [
  // ─── Channels ───────────────────────────────────────────────────────────────────────────────
  {
    key: "email-as-a-channel",
    title: "Email: your inbound address, sending domain and suppressions",
    collection: "channels",
    body: [
      p(
        "With email set up, customers write to your own support address, such as help@yourcompany.com, and each email becomes a conversation in Relay, or joins its thread. Your team replies from the inbox, and the customer gets an ordinary email from your address. Set it up in **Settings › Email**.",
      ),
      h2("Receiving: forward your support address"),
      p(
        "Relay gives each brand an **inbound address**. You keep your own support address and forward its mail there, so nothing changes for customers.",
      ),
      steps(
        "Open **Settings › Email** and select **Copy** beside Relay's inbound address (1).",
        "Type **Your support address** (2) and select **Save**.",
        "In your email provider (Google Workspace, Microsoft 365 or another), forward your support address to the inbound address. **How to forward your support address here** has the steps for the common providers.",
        "Send a test email to your support address. When it arrives, it's a conversation in your inbox and listed under **Latest mail**.",
      ),
      image(
        "email-inbound",
        "Settings › Email: Relay's inbound address to forward to (1), your own support address (2), and the DNS records that let replies go from your domain (3).",
      ),
      p(
        "**Latest mail** lists the last 20 emails received and what became of each, which helps when one seems to be missing. Automatic replies and bounces never count as the customer's reply.",
      ),
      h2("Sending: replies from your own domain"),
      p(
        "Until your domain is proven, replies go from Relay's address for your workspace. To send from your own domain, add the records under **Sending** at your DNS provider:",
      ),
      table(
        ["Record", "Why"],
        ["**Relay ownership** (TXT)", "Proves the domain is yours. Required."],
        ["**DKIM** (CNAME)", "Signs your emails so providers trust them. They appear after the first check. Required."],
        ["**Bounces**, **SPF** and **DMARC**", "Advised: they help your emails reach inboxes rather than spam."],
      ),
      p(
        "Select **Check now** after adding them. DNS changes can take a few hours to show. Once ownership and DKIM are found, replies go from your address.",
      ),
      h2("Away emails"),
      p(
        "If a messenger customer has left your site, Relay can email them the replies they haven't read. Turn on **Email messenger customers the replies they haven't read**, choose after how many minutes, and whether the email includes the replies or only says there's one.",
      ),
      h2("Reputation and the suppression list"),
      p(
        "**Sending reputation** shows bounces and spam complaints for each domain you send from. At 5% bounces or 0.1% complaints a domain is at risk; at 10% or 0.5%, email providers may stop it sending.",
      ),
      p(
        "**Settings › Suppression list** holds addresses nothing is sent to, on every channel: bounces, complaints, opt-outs and blocks. To block one yourself, choose the channel, type the address and select **Block**. Nothing is then sent to it: not replies, workflows, Zoe or notifications.",
      ),
      image(
        "email-suppress",
        "Blocking an email address in Settings › Suppression list; it joins the suppressed addresses with when and why.",
      ),
      note(
        "Opt-outs and complaints stay until the customer opts back in. A manual block or a hard bounce can be lifted with **Lift**.",
      ),
      h2("Related"),
      bullets(
        "[WhatsApp, SMS, Instagram, Facebook, Slack and Discord](#messaging-apps)",
        "[Replying, internal notes and @mentions](#replying-notes-and-mentions)",
      ),
    ],
  },
  {
    key: "messaging-apps",
    title: "WhatsApp, SMS, Instagram, Facebook, Slack and Discord",
    collection: "channels",
    body: [
      p(
        "Customers can reach you on the messaging apps they already use. Each channel you connect brings its messages into the same inbox as a conversation, with the customer's details beside it, and your team replies from Relay. Each is connected under **Settings › Channels** with your own account at that provider.",
      ),
      h2("WhatsApp"),
      steps(
        "In your Meta app, under **WhatsApp › API setup**, find the phone number ID, the WhatsApp Business account ID, a system user's access token and the app secret.",
        "In **Settings › WhatsApp**, choose the brand, paste them under **Connect another number** and select **Connect**.",
        "In Meta, set the webhook's **Callback URL** and **Verify token** to the ones Relay shows, and subscribe to the fields it lists.",
      ),
      image(
        "whatsapp-connected",
        "A connected WhatsApp number (1), with its callback address and verify token for Meta, and its approved message templates (2).",
      ),
      p(
        "WhatsApp's rules: you can reply freely for 24 hours after a customer last wrote. After that, only an **approved template** can be sent, and only to a number that opted in. Make templates with **New template**; Meta reviews each one. Writing to you counts as opting in, and consent given elsewhere can be recorded under **Opt-ins**. Anyone who sends STOP gets nothing more until they send START.",
      ),
      h2("SMS"),
      p(
        "Texts go through your own **Twilio** account. In **Settings › SMS**, paste its Account SID and auth token, then add your numbers, one per country for each brand. A reply goes from the number in the customer's country, or the brand's default.",
      ),
      image(
        "sms-numbers",
        "Settings › SMS: the connected Twilio account (1), and each brand's numbers with the country they serve (2).",
      ),
      bullets(
        "**Cost:** long texts are split into segments, each billed by Twilio. The composer counts them and estimates the cost from **What a text costs**. A text is at most 10 segments.",
        "**Consent:** a number is texted only when it texted you first, or its consent was recorded under **Consent**. STOP opts it out until it texts START, and a reply to HELP says how to opt out.",
      ),
      h2("Instagram and Facebook Messenger"),
      p(
        "In **Settings › Instagram & Facebook**, connect a Facebook Page with its Page ID, a Page access token and your Meta app's secret. Link your Instagram business account to the Page in Meta first, and Relay finds it from the Page. Meta's rules apply: automated messages only within 24 hours of the customer's last message; a teammate can reply for up to 7 days.",
      ),
      h2("Slack and Discord"),
      p(
        "For a community you run, connect a Slack workspace or a Discord server in **Settings › Slack & Discord**. Messages in the channels the bot is invited to become conversations, and replies go back to the thread.",
      ),
      bullets(
        "**Slack:** your Slack app's bot token and signing secret. Point Event Subscriptions at the address shown and invite the bot to the channels to watch.",
        "**Discord:** your bot's token, with the Message Content intent on and the bot added to your server.",
      ),
      warn(
        "Tokens and secrets are encrypted when saved and never shown again. **Disconnect** stops a channel at once; its conversations stay in the inbox.",
      ),
      h2("Related"),
      bullets(
        "[Email: your inbound address, sending domain and suppressions](#email-as-a-channel)",
        "[Phone calls](#phone-calls)",
        "[Outbound messages, events and subscriptions](#outbound-messages)",
      ),
    ],
  },
  {
    key: "phone-calls",
    title: "Phone calls",
    collection: "channels",
    body: [
      p(
        "Relay can take calls on your Twilio numbers. Each call becomes a conversation in the inbox, with its recording and transcript when it was recorded. Zoe can answer first and hand over to the team, and transfers ring teammates who take calls. Set it up in **Settings › Voice**, after connecting Twilio in **Settings › SMS**.",
      ),
      h2("Numbers that take calls"),
      p(
        "Your SMS numbers can take calls too. Switch on **Takes calls** beside a number and its calls come to Relay. To get a new number, type a country and select **Find numbers**; buying one adds it to your Twilio account and to **Settings › SMS**.",
      ),
      image(
        "voice-settings",
        "Settings › Voice: the numbers taking calls (1), recording by the caller's country (2), and Zoe answering calls (3).",
      ),
      h2("Recording, by the caller's country"),
      p(
        "Where the law asks for consent, ask first. Choose what happens for each calling code, and for every other country:",
      ),
      table(
        ["Choice", "What the caller hears"],
        ["**Don't record**", "Nothing about recording. Zoe doesn't answer and nothing is transcribed."],
        ["**Record, and say so**", "A message that the call is recorded."],
        ["**Ask first (press 1)**", "A question; the call is recorded only if they press 1."],
      ),
      note(
        "Zoe answers, and calls are transcribed, only when the call is recorded. Recordings and transcripts are for the team only; they're never sent to the customer.",
      ),
      h2("Zoe on the phone"),
      p(
        "With **Zoe answers calls** on, she answers from the same knowledge and guidance as in writing. She hands over to the team when the caller asks, after two silences, or after eight turns.",
      ),
      h2("Transfers and voicemail"),
      p(
        "Under **Teammates who take calls**, add each teammate's phone and switch on **Takes calls**. A transfer rings each one who takes calls and is active, in turn. They hear who's calling and why, and press 1 to take it. If nobody does, the caller leaves a voicemail after your **Voicemail greeting**.",
      ),
      image(
        "voice-teammates",
        "Teammates who take calls, each with their phone number and whether they take calls.",
      ),
      tip(
        "**Recent calls** lists the latest 20 with their outcome. Recordings follow your workspace's retention (**Settings › Retention**), here and at Twilio.",
      ),
      h2("Related"),
      bullets(
        "[WhatsApp, SMS, Instagram, Facebook, Slack and Discord](#messaging-apps)",
        "[Zoe, your AI agent](#zoe-your-ai-agent)",
      ),
    ],
  },

  // ─── Knowledge ──────────────────────────────────────────────────────────────────────────────
  {
    key: "knowledge-sources",
    title: "Websites, the AI index and content health",
    collection: "knowledge",
    body: [
      p(
        "Besides the articles you write, Relay can read your public website so your team and Zoe find answers there too. **Knowledge › AI index** shows what Zoe can find for a question, and **Knowledge › Content health** points out content that needs a look.",
      ),
      h2("Syncing a website"),
      steps(
        "Open **Knowledge › Websites** and select **Add a website**.",
        "Type the site's address or its sitemap (1), a name, and its language.",
        "Leave out addresses or page parts you don't want, such as a blog or the site's menus.",
        "Choose who can use its pages (2): everyone, signed-in customers or teammates only, and whether Zoe can use them.",
        "Select **Add and sync**.",
      ),
      image(
        "websites-add",
        "Adding a website: its address or sitemap (1), and who can use its pages, with whether Zoe and the inbox can use them (2).",
      ),
      p(
        "Relay reads the site's public pages straight away and every week after that. Only public https:// sites can be synced. Pages for teammates only are never used by Zoe, because she answers customers.",
      ),
      h2("Trying a question"),
      p(
        "**Knowledge › AI index** shows how much is indexed and whether it's up to date with what's published. Under **Try a question**, type something a customer might ask and choose **AI agent** or **Inbox** to see which passages would be found, best first. Use it to check that Zoe finds the right article before you rely on her.",
      ),
      image(
        "ai-index-try",
        "Trying the question How do I start a conversation? in Knowledge › AI index: the passages Zoe would find, best first, with how well each matches.",
      ),
      note(
        "The AI agent sees only content switched on for it with a customer audience. The inbox also sees internal content.",
      ),
      h2("Content health"),
      p("**Knowledge › Content health** counts three things that need attention:"),
      table(
        ["", "What it means", "What to do"],
        ["**Never reviewed**", "Published content nobody has checked since it was written.", "Read it through, then select **Mark reviewed**."],
        ["**Not retrieved in 90 days**", "Content no question has found lately.", "Check it's still needed, or improve its title and wording."],
        ["**Near-duplicate pairs**", "Two pieces that say nearly the same thing.", "Merge them, so Zoe and customers find one answer."],
      ),
      image(
        "content-health",
        "Knowledge › Content health: the counts (1), and published content never reviewed, each with Mark reviewed (2).",
      ),
      h2("Related"),
      bullets(
        "[Writing articles and running your help center](#writing-articles-and-your-help-center)",
        "[Zoe, your AI agent](#zoe-your-ai-agent)",
      ),
    ],
  },

  // ─── People, outbound and reports ───────────────────────────────────────────────────────────
  {
    key: "people-and-their-data",
    title: "People, companies and their data",
    collection: "people",
    body: [
      p(
        "**People** in the strip lists everyone who has been in touch or uses your product, and the companies they belong to. Filter them with rules and save the result as a segment, for views, outbound messages and reports.",
      ),
      h2("Users, leads and visitors"),
      table(
        ["Type", "Who they are"],
        ["**User**", "Someone signed in to your product, known by your user ID. Your site tells the messenger who they are, signed with your identity key."],
        ["**Lead**", "Someone who gave an email or phone number but isn't signed in."],
        ["**Visitor**", "Someone anonymous who opened the messenger."],
      ),
      p(
        "Select anyone to see their details: email, phone, when they were first and last seen, their companies, tags and attributes, which subscriptions they chose, and their latest events.",
      ),
      image(
        "people-person",
        "Selecting Ada Lovelace in People opens her details: when she was last seen and signed up, her attributes, her subscriptions and her latest events.",
      ),
      h2("Segments"),
      steps(
        "Pick a segment on the left, such as **All users**, or start from it.",
        "Under **People who match**, choose **all** or **any**, then **Add rule**: a field, attribute, event, subscription, tag or company, and what it should be.",
        "Use **Add group** for rules like *plan is Pro and (country is UK or country is Ireland)*.",
        "Select **Save as new segment** and name it.",
      ),
      image(
        "people-segment",
        "The Pro users segment: its rules (1) and the people who match them now (2).",
      ),
      p(
        "A segment is always up to date: anyone who matches the rules is in it. Switch to **Companies** to filter companies the same way, by plan, seats, monthly spend or your own company attributes.",
      ),
      h2("Your own data: attributes, tags and objects"),
      bullets(
        "**Attributes** (**Settings › Attributes**) are typed details: on conversations, filled in by teammates, such as an order number; and on people and companies, set by your systems through the messenger or the API. Each can be protected from changes by teammates or the messenger.",
        "**Tags** (**Settings › Tags**) group people, companies and conversations. Renaming a tag renames it everywhere; archiving keeps it where it is but stops it being added.",
        "**Custom objects** (**Settings › Custom objects**) are your own kinds of record, such as orders, with typed fields and references to people or companies. Your systems add records through the API, and teammates see them beside the conversation.",
      ),
      image(
        "custom-objects",
        "Settings › Custom objects: making a type (1), the Order type with its key and how many records it holds (2), and its fields, with a reference to a contact added the same way (3).",
      ),
      note(
        "A customer's own data is theirs to ask for or have deleted: see [Privacy: data requests, retention and redaction](#privacy-and-data-protection).",
      ),
      h2("Related"),
      bullets(
        "[Outbound messages, events and subscriptions](#outbound-messages)",
        "[Views, team inboxes and bulk actions](#views-team-inboxes-and-bulk-actions)",
      ),
    ],
  },
  {
    key: "outbound-messages",
    title: "Outbound messages, events and subscriptions",
    collection: "people",
    body: [
      p(
        "Outbound reaches people before they contact you: a chat in the messenger welcoming new customers, or a banner on your site about tonight's maintenance. You choose who gets it, when, and what counts as success. Find it under **Outbound** in the strip.",
      ),
      h2("Your messages"),
      p(
        "**Outbound** lists every message with its type, state, how many it was sent to, how many engaged, and its goal. Filter by **Live**, **Drafts** or **Paused**, or by chats and banners.",
      ),
      image(
        "outbound-list",
        "The Outbound area: every message with its type, state, sends and engagement (1), and New message (2).",
      ),
      table(
        ["Type", "What the person sees"],
        ["**Chat**", "A message in the messenger, from a teammate. They can reply, and it becomes a conversation."],
        ["**Banner**", "A strip across the top or bottom of your site, with a button or link. Clicks and closes are counted."],
      ),
      h2("Making one"),
      steps(
        "Select **New message**, give it a title, choose **Chat** or **Banner** and select **Create**.",
        "Write the content and choose who it's from.",
        "Under **Audience**, choose a segment and add rules. Relay shows how many people match now.",
        "Under **Delivery**, choose when it goes: once to who matches when it goes live, to whoever matches when they do, after an event, or daily or weekly.",
        "Choose a **subscription type** and, if you like, a **goal**, then select **Set live**, now or at a time you choose.",
      ),
      image(
        "outbound-audience",
        "A chat's audience: a segment and rules, with how many people match now (1), and when it's sent (2).",
      ),
      p(
        "A live message can be paused, and changes are published as a new version. People who already got it stay on the version they got.",
      ),
      h2("Limits and quiet hours"),
      p(
        "**Settings › Outbound** holds every message to the same limits, whatever its own settings: nobody gets more than the cap (for example 3 messages in 7 days), and messages that respect quiet hours wait until they're over in the person's timezone.",
      ),
      h2("Subscriptions"),
      p(
        "Every outbound message declares a **subscription type**, set up in **Settings › Subscriptions**: **opt-out** types are sent until someone says no, **opt-in** types only once they agree. People choose on the page every unsubscribe link opens. Nothing is ever sent to someone who said no, and replies in conversations they start aren't affected.",
      ),
      h2("Events"),
      p(
        "Events are what people do in your product, such as *upgraded plan*. Your site sends them through the messenger for signed-in users, or your server sends them signed with your identity key. **Settings › Events** lists each with how often it happened. Use events in segments and to send a message after one happens.",
      ),
      tip(
        "A **goal** with a **holdout** keeps a few matching people from getting the message, so you can see whether it changed what people did.",
      ),
      h2("Related"),
      bullets(
        "[People, companies and their data](#people-and-their-data)",
        "[Reports and the live dashboard](#reports)",
      ),
    ],
  },
  {
    key: "reports",
    title: "Reports and the live dashboard",
    collection: "people",
    body: [
      p(
        "**Reports** in the strip shows how your team and Zoe are doing: volumes, response times, SLAs, satisfaction and more, against the period before. The **live dashboard** shows what's happening now.",
      ),
      h2("The overview"),
      p(
        "The overview shows how conversations were handled, from new to resolved, then the headline numbers: Zoe's involvement and resolution rate, first response time, time to close, CSAT and deflection, and new conversations by day.",
      ),
      image(
        "reports-overview",
        "The Reports overview: the period (1), with the channel, team and timezone beside it, how conversations were handled (2), and the headline numbers (3).",
      ),
      p("The filters at the top apply to every chart:"),
      bullets(
        "**Period:** today, 7, 30 or 90 days, 12 months or custom dates.",
        "**Channel** and **team**.",
        "**Timezone**, and whether times count only **office hours**, so a customer who wrote on Friday night isn't counted as waiting all weekend.",
      ),
      h2("All reports"),
      table(
        ["Group", "Reports"],
        ["**Human support**", "Conversations, Responsiveness, SLAs, Team performance, Teammate performance, CSAT, Effectiveness, Tickets, Calls and Email deliverability."],
        ["**AI & automation**", "The AI agent, and Human in the loop: how often teammates step in."],
        ["**Proactive**", "Outbound messages: sent, seen, replied to and clicked."],
        ["**Self-serve**", "The help center and search: what people searched for, and what found nothing."],
      ),
      h2("The live dashboard"),
      p(
        "Select **Live** at the top of Reports, or **Live dashboard** in the inbox menu. It shows the queue now: open and unassigned conversations, who's waiting and for how long, SLAs missed or due within the hour, and the queue by team. It refreshes every 15 seconds while it's open.",
      ),
      image(
        "reports-live",
        "The live dashboard: what's open, unassigned and waiting now, the longest wait, and SLAs missed or due soon.",
      ),
      h2("What each number means"),
      p(
        "**Settings › Reporting data** defines every metric: its formula, when it's counted, what's in and out, and how Zoe, workflows and outbound are treated. It also says how up to date reports are. Reports read their own copy of your data, kept current in the background, so they never slow the inbox.",
      ),
      note(
        "A customer's details in reports are as they were when each conversation started, so last year's numbers don't change when someone changes plan. Only names and emails show as they are now.",
      ),
      h2("Related"),
      bullets(
        "[Office hours and SLAs](#office-hours-and-slas)",
        "[Teams, assignment and workload](#teams-assignment-and-workload)",
      ),
    ],
  },

  // ─── Developers ─────────────────────────────────────────────────────────────────────────────
  {
    key: "api-webhooks-and-apps",
    title: "The API, webhooks and apps",
    collection: "developers",
    body: [
      p(
        "Relay's REST API lets your own systems read and change what's in Relay: conversations, people, companies, tickets, articles and more. Webhooks tell your systems when something happens, and apps let others build on Relay with OAuth. Everything is under **Settings › Developers**.",
      ),
      h2("API tokens"),
      steps(
        "Open **Settings › API tokens**.",
        "Under **New token**, give it a name, such as the system that will use it.",
        "Tick the **scopes** it needs. They're the same permissions as roles, and you can give only those your own role has.",
        "Select **Make token** and copy it somewhere safe. It's shown once and can't be read back.",
      ),
      image(
        "api-token",
        "Making a token called Order sync with the conversations.read scope; Relay shows the token once, to copy.",
      ),
      p(
        "A token acts as you, within its scopes, so everything it does is in the audit log under your name. Each token may burst to 100 requests and make 600 a minute; the workspace, 1,500. **Tokens** lists every token with when it was last used, and **Revoke** stops one at once. The page links to the API reference.",
      ),
      h2("Webhooks"),
      p(
        "A webhook sends Relay's events to your server as they happen, such as a new conversation, a customer's reply or a closed ticket. In **Settings › Webhooks**, type an https address, tick the topics to send and select **Create webhook**. Copy the **signing secret**: every delivery is signed with it, so your server can check it came from Relay.",
      ),
      image(
        "webhooks-new",
        "A new webhook: the address to send to (1) and the topics, grouped by conversations, tickets and contacts (2).",
      ),
      bullets(
        "**At least once:** a failed delivery is retried for 24 hours, so your server should ignore an event it has already handled.",
        "**Turned off** if it fails for 24 hours with no success. Every delivery, with its status, attempts and last answer, is listed under the webhook. **Turn off** pauses one by hand.",
        "**Never internal notes:** a webhook never carries a teammate's note.",
      ),
      h2("Apps"),
      p(
        "An app uses Relay's API with OAuth: a workspace's teammate allows it on a consent screen that says what it may do, and it acts as them within those scopes. In **Settings › Apps**, register yours with its name, redirect addresses and scopes. What you edit is a draft. Publish it as a version, try it in your workspace and its test workspace, then release it for others to install.",
      ),
      bullets(
        "**Canvas:** an app can show its own panel beside a conversation, such as an order lookup.",
        "**Installed here** lists the apps someone allowed in. Removing one stops its tokens at once.",
        "**The App directory** lists apps Relay has reviewed, to install in a few clicks. Submit yours for review from **Settings › Apps**.",
      ),
      h2("Traces"),
      p(
        "When something goes wrong in the messenger, the customer sees a short reference. Paste it into **Settings › Traces** to open their conversation, where the **Trace** panel shows how its messages travelled through Relay.",
      ),
      warn(
        "Treat tokens and signing secrets like passwords. If one may have leaked, revoke the token, or select **Rotate secret** on the webhook, straight away.",
      ),
      h2("Related"),
      bullets(
        "[Teammates, roles and permissions](#teammates-and-roles)",
        "[Security: two-factor, single sign-on, sessions and the audit log](#security-settings)",
      ),
    ],
  },
];

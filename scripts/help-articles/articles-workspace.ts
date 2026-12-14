/**
 * Phase 17 L4c2a (docs/LAUNCH_PLAN.md, decisions 47 to 50): the help articles about running a
 * workspace, appended to `ARTICLES` in `articles.ts` so the earlier articles keep their ids.
 * Each picture is a scene in `scenes-workspace.ts`; pages that need an outside provider are shown
 * as they look locally, and nothing in a scene reaches a provider.
 */
import { bullets, h2, image, note, p, steps, table, tip, warn } from "./doc";
import type { HelpArticle } from "./articles";

export const WORKSPACE_ARTICLES: HelpArticle[] = [
  {
    key: "signing-in-and-your-devices",
    title: "Signing in, two-factor and your devices",
    collection: "workspace",
    body: [
      p(
        "You sign in to Relay with your email address and a password, or through your company's identity provider if your workspace uses single sign-on. This article covers your own password, two-factor and the devices you're signed in on, all from **Settings › Your sign-in**. Everything here changes only your account.",
      ),
      h2("Your password"),
      p(
        "When you accept an invitation you choose a password. If you joined another way, you can set one later. A password is at least 12 characters and can't be your email address.",
      ),
      steps(
        "Select **Settings** at the bottom of the strip, then **Your sign-in** under **Personal**.",
        "Under **Password**, check the email you'll sign in with.",
        "Type the new password twice and select **Set password**.",
      ),
      image(
        "signin-password",
        "Settings › Your sign-in: typing a new password twice and selecting Set password. Relay confirms you can now sign in with your email and password.",
      ),
      p(
        "To change it later, type your **Current password** and the new one twice, then select **Change password**. Changing your password signs out every other device, so anyone using an old password is shut out at once.",
      ),
      note(
        "Forgot your password? Ask someone who manages your teammates to send you a reset from **Settings › Teammates**. The link goes only to your email address, never to the person who asked for it. Only an owner can reset an owner's password.",
      ),
      h2("Two-factor"),
      p(
        "Two-factor asks for a six-digit code from an authenticator app each time you sign in with your password. A stolen password alone is then not enough to get into your account. Your workspace may require it, in which case Relay asks you to set it up the next time you sign in.",
      ),
      steps(
        "Under **Two-factor**, select **Set up two-factor**.",
        "Open an authenticator app, such as 1Password, Google Authenticator or Microsoft Authenticator, and scan the code (1). If you can't scan it, type the key shown under it instead.",
        "Type the six-digit code your app shows (2) and select **Turn on** (3).",
        "Save the **recovery codes** Relay shows you somewhere safe, such as your password manager. They're shown only once.",
      ),
      image(
        "signin-two-factor",
        "Setting up two-factor: the code to scan with an authenticator app (1), the field for the six-digit code (2) and Turn on (3).",
      ),
      p(
        "You get 10 recovery codes. Each works once, in place of a code from your app, if you lose your phone. The page tells you how many are left. To make a new set, type a code and select **New recovery codes**; the old ones stop working.",
      ),
      warn(
        "If you lose both your authenticator and your recovery codes, an owner or admin can turn off your two-factor from **Settings › Access** once they're sure it's you. You then set it up again.",
      ),
      h2("Wrong passwords and lockouts"),
      p(
        "After 10 wrong attempts in a row, signing in to your account is paused for 15 minutes and Relay says when you can try again. Relay answers the same way for an unknown email and a wrong password, so nobody can use the sign-in page to find out who has an account.",
      ),
      h2("Your devices"),
      p(
        "**Your devices** lists every browser where you're signed in with your password, with when each signed in; the one you're using is marked **This device**. Sign out of any you don't recognise and it's signed out at once. Your workspace decides how long a sign-in lasts: see [Security: two-factor, single sign-on, sessions and the audit log](#security-settings).",
      ),
      tip(
        "Signed in through single sign-on? Your password and two-factor are managed by your identity provider, not here.",
      ),
      h2("Related"),
      bullets(
        "[Teammates, roles and permissions](#teammates-and-roles)",
        "[Your profile, notifications and theme](#your-profile-notifications-and-theme)",
      ),
    ],
  },
  {
    key: "teammates-and-roles",
    title: "Teammates, roles and permissions",
    collection: "workspace",
    body: [
      p(
        "Everyone who works in Relay is a teammate with a role. The role decides what they can do: reply to customers, see their personal details, change settings, manage billing and so on. Invite teammates and change their roles in **Settings › Teammates**; decide what each role allows in **Settings › Roles & permissions**.",
      ),
      h2("Inviting a teammate"),
      steps(
        "Open **Settings › Teammates**.",
        "Under **Invitations**, type their **Email**, and their name if you like.",
        "Choose their **Role** and select **Invite**.",
      ),
      image(
        "teammates-invite",
        "Inviting sam@shop.test as an Agent: the invitation appears in the list with who sent it and when it runs out.",
      ),
      p(
        "Relay emails them a link. It works once, for a week. Until they use it, the invitation is listed with **Withdraw** beside it. When they open the link they choose their name and password, and they're in.",
      ),
      note(
        "You can hand out only roles within your own permissions, and you can't change your own role. There's always at least one owner.",
      ),
      h2("Changing a role, and password resets"),
      p(
        "Each teammate's role is a menu beside their name. Choose another role and select **Save**; it applies at once. **Reset password** emails the teammate a link to choose a new password. The link goes only to them. Only an owner can reset an owner's password.",
      ),
      h2("The built-in roles"),
      table(
        ["Role", "What it's for"],
        ["**Owner**", "Every permission, always. Owners look after the workspace, its security and its billing. There's always at least one."],
        ["**Admin**", "Runs the workspace day to day: settings, teammates, channels and automation. Only an owner can reset an owner's password."],
        ["**Agent**", "Works in the inbox: reading and replying to conversations and writing notes. Select **Edit** to see exactly what it includes."],
      ),
      h2("Roles of your own"),
      p(
        "Select **New role**, or **Edit** beside a role, to choose exactly what it allows. Permissions are grouped: **Conversations**, **Customers**, **Macros**, settings, reports, billing and more. Each says in plain words what it lets a teammate do. Built-in roles keep their names, but you can change what Admin and Agent allow.",
      ),
      image(
        "roles-edit",
        "Editing the Agent role: which conversations it can see (1) and its permissions, grouped, each with what it allows (2).",
      ),
      p(
        "**Which conversations** decides how far a role sees. **Every conversation** is the usual choice. **Only conversations assigned to them or their teams** is for outsourced teams: they see no customers' personal details, no reports and no other conversations, anywhere, the API included.",
      ),
      h2("Seats"),
      p(
        "Each teammate has a full or a limited seat. A full seat can do everything their role allows. A limited seat is free: it reads conversations opened from a link, mention or notification, adds notes and sees reports. Seats are managed in **Settings › Seats**: see [Your plan, seats, usage and invoices](#plan-and-billing).",
      ),
      tip(
        "Someone leaving? Move them to a limited seat to free their full seat, and end their sessions in **Settings › Sessions**.",
      ),
      h2("Related"),
      bullets(
        "[Teams, assignment and workload](#teams-assignment-and-workload)",
        "[Security: two-factor, single sign-on, sessions and the audit log](#security-settings)",
      ),
    ],
  },
  {
    key: "your-workspace-and-brands",
    title: "Your workspace and its brands",
    collection: "workspace",
    body: [
      p(
        "A workspace is your team's copy of Relay: your teammates, customers, conversations and settings. **Settings › General** holds its name, timezone and language, and a test workspace of its own. **Settings › Brands** is for when you support more than one product or company from the same team.",
      ),
      h2("Name, timezone and language"),
      image(
        "workspace-general",
        "Settings › General: the workspace's name (1), its timezone (2) and the team language (3). The test workspace is below them.",
      ),
      table(
        ["", "Setting", "What it does"],
        ["1", "**Workspace name**", "Shown to teammates in the account menu. The workspace ID under it is fixed once the workspace is made."],
        ["2", "**Timezone**", "The clock your team works to. Office hours, SLAs and reports all use it."],
        ["3", "**Team language**", "The language your team works in. Help centers and the messenger choose their own languages for customers."],
        ["", "**Test workspace**", "Further down: a copy of your setup where nothing reaches a real person. See below."],
      ),
      p("Change what you need and select **Save** at the top of the page."),
      h2("A test workspace"),
      p(
        "A test workspace is a workspace of your own, with your configuration and made-up customers. Nothing it does reaches a real person: every message it would send is recorded instead, and it's never billed. Use it to try a new workflow, change Zoe's guidance or restyle the messenger before your customers see it.",
      ),
      p(
        "Select **Create a test workspace**. It starts with your brands, teams, roles, teammates, ticket types, SLAs, macros, tags, attributes, workflows, Zoe's guidance and help center, and it keeps your plan, so what you prove there holds here. When a workflow, Zoe's guidance, the messenger or a help center's look works there, publish it back to this workspace. Relay checks it as it would any change made here, and refuses rather than overwrite something changed here in the meantime.",
      ),
      h2("Brands"),
      p(
        "Each brand has its own messenger, look, websites and customer portal address. Conversations remember the brand they came from, so your team always knows which company a customer is writing to. Every workspace starts with one brand.",
      ),
      steps(
        "Open **Settings › Brands**.",
        "Under **New brand**, type its name and select **Add brand**.",
        "Select **Messenger** beside it to set its look and add its websites.",
      ),
      image(
        "brands-new",
        "Adding a brand called Acme Garden in Settings › Brands; it joins the list with its own Messenger button.",
      ),
      note(
        "Brands are renamed rather than deleted, because conversations keep the brand they came from. How many brands you can have depends on your plan.",
      ),
      h2("Your workspace's address"),
      p(
        "Your workspace has its own web address, chosen when it was made. Teammates sign in there, and invitations and password resets link to it.",
      ),
      h2("Related"),
      bullets(
        "[Setting up the messenger](#setting-up-the-messenger)",
        "[Office hours and SLAs](#office-hours-and-slas)",
        "[Moving from Intercom](#moving-from-intercom)",
      ),
    ],
  },
  {
    key: "moving-from-intercom",
    title: "Moving from Intercom",
    collection: "workspace",
    body: [
      p(
        "Relay can bring your Intercom workspace across: people, companies, tags, attributes, conversations with their replies, notes and files, tickets, your help center and macros. Each conversation keeps its original times. Start with a dry run, which reads everything and writes nothing, so you see exactly what an import would do.",
      ),
      h2("What you need"),
      bullets(
        "An owner or admin in Relay.",
        "An Intercom **access token** from an app in your Intercom Developer Hub, with read permissions. Relay only ever reads from Intercom; it never changes anything there.",
        "To know where your Intercom workspace is hosted: the United States, Europe or Australia.",
      ),
      h2("Connecting"),
      steps(
        "Open **Settings › Import from Intercom**.",
        "Choose where your Intercom workspace is hosted.",
        "Paste the **Access token** and select **Connect**.",
      ),
      image(
        "import-connect",
        "Choosing where Intercom is hosted, pasting an access token and selecting Connect. Relay shows which Intercom workspace it's connected to.",
      ),
      p(
        "Relay shows the Intercom workspace it reached, the account the token belongs to and the token's last four characters. The token is encrypted and never shown again. **Disconnect** removes it.",
      ),
      h2("A dry run first"),
      p(
        "Select **Start a dry run**. Relay reads your Intercom workspace page by page and counts, for each kind of record, what it read, what it would add, what it matched to something already here, and what it would skip or couldn't place.",
      ),
      image(
        "import-dry-run",
        "A finished dry run's counts (1): for each kind of record, what was read, would be added, matched, already imported, skipped or in conflict.",
      ),
      table(
        ["Column", "What it means"],
        ["**Would add**", "New in Relay."],
        ["**Matched**", "Already here, such as a tag with the same name, so it's joined rather than copied."],
        ["**Already imported**", "Brought across by an earlier import. A second import never copies anything twice."],
        ["**Skipped**", "Not brought across, such as a message type Relay doesn't keep or a file over 10 MB. Examples say why."],
        ["**Conflicts**", "Needs a decision, such as an attribute whose type differs. Examples show which."],
      ),
      h2("Importing"),
      p(
        "When the dry run looks right, select **Import**. It runs in the background, one page at a time, and you can **Pause** or **Cancel** it. Leave the page and come back: the counts carry on. Large workspaces take a while; 100,000 conversations take under an hour.",
      ),
      bullets(
        "**Nothing imported sends a message or sets off a workflow.** Customers aren't told anything, and webhooks don't fire.",
        "**Files are checked** like any upload: allowed types, at most 10 MB, and scanned for malware.",
        "**An imported help center stays switched off** until you turn it on in **Knowledge › Help centers**.",
        "**Intercom teammates are matched by email.** One whose email is a Relay teammate's becomes them; the rest are kept by name, so conversations still show who replied.",
      ),
      tip(
        "Moving for good? Import once to try Relay, then again just before you switch: the second import brings only what's new.",
      ),
      h2("Related"),
      bullets(
        "[Writing articles and running your help center](#writing-articles-and-your-help-center)",
        "[Your workspace and its brands](#your-workspace-and-brands)",
      ),
    ],
  },
  {
    key: "security-settings",
    title: "Security: two-factor, single sign-on, sessions and the audit log",
    collection: "workspace",
    body: [
      p(
        "Relay's security settings live under **Settings › Security**. Start with the **Health check**, which shows what needs attention, most important first. Owners and admins can change these settings; some depend on your plan.",
      ),
      h2("The health check"),
      image(
        "security-health-check",
        "Settings › Health check: what needs attention, most important first (1), each with Change to go to its setting (2).",
      ),
      p(
        "Each check is **Critical**, **Recommended**, **Optional** or **Fine**, with a sentence on why, and **Change** takes you to the setting. The page reflects your settings as they are now, so a fix shows at once.",
      ),
      h2("Requiring two-factor, and IP allowlists"),
      p(
        "In **Settings › Access**, turn on **Require two-factor for everyone who signs in with a password**. You need it on for yourself first. Teammates without it set it up the next time they sign in.",
      ),
      p(
        "**IP allowlists** limit where the app and the REST API can be used from. Type addresses or ranges, such as `203.0.113.0/24`, one per line. Leave a list empty to allow anywhere. The page shows your own address, so you can check it's allowed before saving.",
      ),
      image(
        "security-access",
        "Settings › Access: requiring two-factor (1), and the allowlists for the app and the REST API (2).",
      ),
      h2("Single sign-on"),
      p(
        "Single sign-on lets teammates sign in with your identity provider, such as Okta, Microsoft Entra ID or Google Workspace, using OpenID Connect or SAML 2.0. In **Settings › Single sign-on**:",
      ),
      steps(
        "Choose **OpenID Connect** or **SAML 2.0**, and give your identity provider the address the page shows.",
        "Fill in the details from your provider and select **Save connection**.",
        "Under **Domains**, add your company's email domain and add the TXT record Relay shows to your domain's DNS. Only people at a verified domain sign in this way.",
        "Map your provider's groups to roles if you like. A teammate's role then follows their first mapped group; owners are never changed by groups.",
      ),
      p(
        "When it works, turn on **Require single sign-on for everyone but owners**. Owners keep their password as a way in, in case the identity provider is ever down.",
      ),
      h2("Sessions"),
      p(
        "**Settings › Sessions** decides how long a password sign-in lasts: signed out after a time without use (from 1 hour to 30 days) and after a time in all (from 1 day to 90 days). **Signed in now** lists every teammate's open sessions; ending one signs that device out at once.",
      ),
      h2("The audit log"),
      p(
        "**Settings › Audit log** records every administrative and sensitive action: who did it, when and to what. That covers changes to settings, roles and channels, exports, and opening customer records. Filter by dates, area and person, search, and select **Export CSV** or **Export JSON** for your own records. Events can't be changed or removed; only retention removes them.",
      ),
      image(
        "security-audit",
        "The audit log: filters by date, area and person (1), and each event with when, who, what and on what (2).",
      ),
      h2("Links, and Relay's support team"),
      bullets(
        "**Settings › Links** checks links customers send before a teammate opens them. Trusted domains open at once, others show their full address first, and blocked domains never open.",
        "**Settings › Support access** lets Relay's support team see your workspace, read-only, for 1, 7 or 14 days when you ask for help. They can't change, send or delete anything, and every page they open is in the audit log.",
      ),
      h2("Related"),
      bullets(
        "[Signing in, two-factor and your devices](#signing-in-and-your-devices)",
        "[Privacy: data requests, retention and redaction](#privacy-and-data-protection)",
      ),
    ],
  },
  {
    key: "privacy-and-data-protection",
    title: "Privacy: data requests, retention and redaction",
    collection: "workspace",
    body: [
      p(
        "Your customers trust you with their conversations. Relay's data settings help you keep that trust and meet laws such as the GDPR: answer a customer who asks for their data or its deletion, keep data only as long as you need it, and stop sensitive details such as card numbers from being stored at all. These pages are in the **Security** group of Settings.",
      ),
      h2("When a customer asks for their data, or its deletion"),
      steps(
        "Open **Settings › Data requests**.",
        "Search for the person by email, phone number, external ID or contact ID, and select **Find**.",
        "Select **Export their data** for a download of everything about them, or **Delete everything about them…** to erase it.",
      ),
      image(
        "privacy-data-request",
        "Finding Ada Lovelace by email in Settings › Data requests, with Export their data and Delete everything about them.",
      ),
      p(
        "An export can be downloaded for seven days. A deletion removes the person, their conversations, files, events and attributes, and deletes what Relay put at services such as Twilio. When it's done, the request keeps only a certificate, which never names the person. The certificate lists where their data went and the date by which Relay's backups no longer hold them.",
      ),
      warn("A deletion can't be undone. Relay asks you to confirm it first."),
      p(
        "**Where customer data goes**, at the bottom of the page, lists every outside service that receives customer data, what it receives and what a deletion does there. **Settings › Subprocessors and encryption** has the same list with how Relay encrypts and protects data.",
      ),
      h2("How long Relay keeps things"),
      p(
        "In **Settings › Retention**, choose how long to keep each kind of data, from 30 days to 7 years, or **Keep**:",
      ),
      table(
        ["Data", "What's deleted when it's older"],
        ["**Conversations**", "Closed conversations not touched for that long, with their messages, files and tickets. Reports keep their counts."],
        ["**Attachments**", "Files. The message stays and says the file has expired."],
        ["**Call recordings**", "Call and voicemail recordings, here and at Twilio. Transcripts stay."],
        ["**Events**", "Events recorded about contacts, from the messenger or the API."],
        ["**Logs**", "Records of model calls, connector calls, webhook deliveries and other background work. The audit log has its own period."],
      ),
      p("Data older than its period is deleted permanently, about once an hour."),
      h2("Redacting sensitive details"),
      p(
        "In **Settings › Data protection**, turn on redaction for card numbers, IBANs, US Social Security numbers and UK National Insurance numbers. Matches become asterisks as messages, emails and drafts are stored, so teammates, search, exports and Zoe never see them. Rules apply from when they're turned on; text already stored isn't changed.",
      ),
      p(
        "For anything else, such as your own account numbers, add a **custom pattern**. Type a name and the pattern, try it on a sample, then select **Add pattern**.",
      ),
      image(
        "privacy-redaction",
        "Adding a custom pattern for account numbers: ACC- followed by eight digits, tried on a sample sentence, which shows the number as asterisks.",
      ),
      h2("What Zoe sends to the model"),
      p(
        "Under **What Zoe sends to the model**, choose whether personal data (emails, phone numbers, cards) is removed before a customer's message reaches the model, whether a signed-in customer's earlier conversations are sent, and how many earlier messages go with each question. Each call is recorded for 90 days with these settings.",
      ),
      h2("Related"),
      bullets(
        "[Security: two-factor, single sign-on, sessions and the audit log](#security-settings)",
        "[Using your own AI provider](#your-own-ai-provider)",
      ),
    ],
  },
  {
    key: "plan-and-billing",
    title: "Your plan, seats, usage and invoices",
    collection: "workspace",
    body: [
      p(
        "Everything about what you pay is under **Settings › Billing**: your plan, who has a full seat, what you've used this period, and your invoices with the card they're charged to. Teammates whose role includes managing billing can see and change these pages.",
      ),
      h2("Your plan"),
      p(
        "**Settings › Plan** shows the plan you're on and how much of its limits you use, such as brands and help centers. **Compare plans** lists what each plan includes. Every plan has the inbox, the messenger, email, a help center, tickets, macros, reports, Zoe, the API, data requests, two-factor, the audit log and the health check.",
      ),
      image(
        "billing-plan",
        "Settings › Plan: the plan you're on with its limits (1), the plans you can move to (2) and the comparison of what each includes (3).",
      ),
      bullets(
        "**Moving up** applies at once. The difference for the rest of the period is on your next invoice.",
        "**Moving down** waits until the period you've paid for ends. Nothing is deleted: Relay stops you adding more than the smaller plan allows, and features it doesn't include switch off. Security settings you've made keep applying.",
      ),
      h2("Seats"),
      p(
        "A **full seat** can do everything their role allows, and is what you pay for. A **limited seat** is free on every plan: it reads conversations opened from a link, mention or notification, adds notes and sees reports. In **Settings › Seats**, choose **Full** or **Limited** for each teammate.",
      ),
      p(
        "A full seat added during a period is charged for the rest of it. One removed stays paid until the period ends. The page shows the seats at the start of the period, now and next period, and each change with its share of the period.",
      ),
      h2("Usage, limits and the spend cap"),
      p(
        "Some things are billed by use: AI resolutions, emails, WhatsApp messages, SMS segments, phone minutes, outbound messages and connector calls. **Settings › Usage** counts each this period. **See units** lists every unit with its conversation, so you can check any line.",
      ),
      image(
        "billing-usage",
        "Settings › Usage: each meter this period with its units, price and amount (1), and the limits, spend cap and alert thresholds (2).",
      ),
      p(
        "Set a **limit** on any meter, or a **spend cap** for the whole period. Reaching one pauses automated sends only: Zoe hands conversations to the team, and outbound messages and automated emails wait. Teammates' replies, calls and the inbox always keep working. Billing managers get a notification and an email at each threshold you choose, such as 80% and 100%.",
      ),
      h2("Invoices and your card"),
      p(
        "**Settings › Invoices** shows what the next invoice is building towards, line by line, and every invoice issued, each with a PDF. Under **Billing details**, set the billing email, the name and address invoices are made out to, and a tax ID such as a VAT number.",
      ),
      p(
        "Select **Add a card** to add one on the payment provider's own page. Your card number never reaches Relay; Relay keeps only its brand, last four digits and expiry.",
      ),
      image(
        "billing-invoices",
        "Settings › Invoices: the card invoices are charged to (1) and the details they're made out to (2). Every invoice issued is listed further down.",
      ),
      note(
        "If a payment fails, Relay tries again on days 1, 3 and 7 and tells billing managers each time. **Pay now** on the invoice tries at once. If every try fails, automated sends pause until the invoice is paid; nothing is deleted and teammates keep working.",
      ),
      h2("Related"),
      bullets(
        "[Teammates, roles and permissions](#teammates-and-roles)",
        "[Using your own AI provider](#your-own-ai-provider)",
      ),
    ],
  },
  {
    key: "your-own-ai-provider",
    title: "Using your own AI provider",
    collection: "automation",
    body: [
      p(
        "Zoe writes her answers with Relay's AI unless you choose a provider of your own. With your own key you choose the model, pay the provider directly for what Zoe uses, and keep the data under your own agreement with them. AI resolutions are then billed at the lower own-key price. Set it up in **Settings › AI providers**.",
      ),
      h2("The providers"),
      table(
        ["Provider", "What it connects to"],
        ["**Claude**", "Anthropic's Claude models, through the Messages API."],
        ["**OpenAI**", "OpenAI's GPT models, through the Chat Completions API."],
        ["**Gemini**", "Google's Gemini models, through the Gemini API."],
        ["**DeepSeek**", "DeepSeek's models, through its OpenAI-compatible API."],
        ["**OpenAI-compatible**", "Any endpoint that speaks OpenAI's Chat Completions API, such as a model gateway or another provider."],
      ),
      h2("Connecting a provider"),
      steps(
        "Open **Settings › AI providers** and select **Connect** beside the provider.",
        "Paste your **API key** (1). It's encrypted on the server and never sent back to the browser.",
        "Type the **Model** exactly as the provider lists it (2).",
        "Optionally, choose a smaller **Model for classifying messages** (3). Zoe reads each customer message for a request for a person, sentiment and topic, and a smaller model is cheaper for that.",
        "Select **Save and test**. Relay sends the provider a short test request with no customer data and shows whether it answered. **Save** keeps the connection without testing it.",
      ),
      image(
        "ai-provider-connect",
        "Connecting Claude: the API key (1), the model (2) and an optional smaller model for classifying messages (3).",
      ),
      h2("Choosing who answers"),
      p(
        "Under **Zoe answers with**, choose your **Primary** provider and, if you like, a **Fallback**, then select **Save choice**.",
      ),
      image(
        "ai-provider-choice",
        "Zoe answers with: the primary provider (1) and an optional fallback (2), above the list of providers and whether each is connected (3).",
      ),
      bullets(
        "**The fallback** is used only when the primary fails or doesn't answer in time.",
        "**Relay's AI is never used** while a primary is set. If both your providers fail, Zoe hands the conversation to your team, as she would at any other time she can't answer.",
        "**Switching back** to Relay's AI is choosing it as the primary again.",
      ),
      h2("What stays the same"),
      p(
        "Zoe's rules, redaction and safety checks are the same whichever model answers. Personal data is removed before sending when that setting is on (**Settings › Data protection**), every reply is checked before a customer sees it, and every call is recorded for 90 days.",
      ),
      warn(
        "With your own provider, customer messages Zoe answers go to that provider under your own terms with them. Check your agreement with them covers this before you switch.",
      ),
      h2("Related"),
      bullets(
        "[Zoe, your AI agent](#zoe-your-ai-agent)",
        "[Privacy: data requests, retention and redaction](#privacy-and-data-protection)",
        "[Your plan, seats, usage and invoices](#plan-and-billing)",
      ),
    ],
  },
];

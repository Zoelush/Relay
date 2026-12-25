/**
 * The help articles about Relay itself (docs/HELP_ARTICLES.md), seeded into the local demo
 * workspace's "Relay Help" center. Each image names a recorded scene in `media/`; each
 * `[words](#key)` links to another article here.
 */
import { bullets, callout, h2, h3, image, note, p, steps, table, tip, warn, type Block } from "./doc";
import { WORKSPACE_ARTICLES } from "./articles-workspace";
import { CHANNEL_ARTICLES } from "./articles-channels";
import { COPILOT_ARTICLES } from "./articles-copilot";

export type HelpArticle = {
  key: string;
  title: string;
  collection: CollectionKey;
  body: Block[];
};
export type CollectionKey =
  | "start"
  | "inbox"
  | "tickets"
  | "automation"
  | "knowledge"
  | "workspace"
  | "channels"
  | "people"
  | "developers";
export type HelpCollection = {
  key: CollectionKey;
  name: string;
  description: string;
  icon: string;
};

/**
 * "Getting started" already exists in the demo center (the dev command's own sample article sits
 * in it), so its articles join it; the other four collections are new.
 */
export const COLLECTIONS: HelpCollection[] = [
  { key: "start", name: "Getting started", description: "", icon: "rocket" },
  {
    key: "inbox",
    name: "The inbox",
    description: "Reply, note, assign, snooze and organise every conversation.",
    icon: "message-circle",
  },
  {
    key: "tickets",
    name: "Tickets and service levels",
    description: "Tickets, teams, office hours and the targets you promise customers.",
    icon: "clock",
  },
  {
    key: "automation",
    name: "Automation and AI",
    description: "Zoe, your AI agent, and workflows that do the routine work.",
    icon: "sparkles",
  },
  {
    key: "knowledge",
    name: "Knowledge and channels",
    description: "Articles, your help center and the messenger on your site.",
    icon: "book-open",
  },
  // Phase 17 L4c2a (decision 49): appended, so the earlier collections keep their ids.
  {
    key: "workspace",
    name: "Your workspace and security",
    description: "Teammates, roles, signing in, security, privacy, billing and moving from Intercom.",
    icon: "shield",
  },
  // Phase 17 L4c2b (decision 49), appended after L4c2a's.
  {
    key: "channels",
    name: "Channels",
    description: "Email, WhatsApp, SMS, Instagram, Facebook, Slack, Discord and phone calls.",
    icon: "mail",
  },
  {
    key: "people",
    name: "People, outbound and reports",
    description: "Your customers and their data, messages you start, and how your team is doing.",
    icon: "users",
  },
  {
    key: "developers",
    name: "Developers",
    description: "The API, webhooks and apps built on Relay.",
    icon: "code",
  },
];

export const ARTICLES: HelpArticle[] = [
  // ─── Getting started ───────────────────────────────────────────────────────────────────────
  {
    key: "a-tour-of-relay",
    title: "A tour of Relay",
    collection: "start",
    body: [
      p(
        "Relay keeps every customer conversation in one place: messages from the messenger on your site, email, WhatsApp, SMS and more all arrive in the same inbox, with the customer's details beside them. This tour shows you around the screen so you know where to find things.",
      ),
      image(
        "tour-overview",
        "The Relay inbox with five numbered areas: the strip, the inbox menu, the conversation list, the open conversation and the details panel.",
      ),
      h2("The five parts of the screen"),
      table(
        ["", "Area", "What it's for"],
        ["1", "**The strip**", "The narrow bar on the far left. It takes you to each area of Relay: Inbox, Zoe, Workflows, Knowledge, People, Reports, Outbound, Notifications, Shortcuts and Settings."],
        ["2", "**The inbox menu**", "Your inbox, Mentions, Unassigned and All, then team inboxes, Zoe's conversations and your saved views. Each shows how many open conversations it holds."],
        ["3", "**The conversation list**", "The conversations in the view you picked. Each card shows the customer, the latest message, the channel, and any SLA clock or priority flag."],
        ["4", "**The conversation**", "The full history, oldest at the top, with the composer underneath for replies and internal notes."],
        ["5", "**Details**", "Who the customer is, their attributes, tags, companies, past conversations and the SLA. Open and close it with the **Details** button or the `I` key."],
      ),
      h2("Finding your way with the strip"),
      p(
        "The strip shows icons to save room. Point at it and it opens to show every area by name. If you prefer the names on screen all the time, select **Pin navigation** at the top; select **Unpin navigation** to fold it away again.",
      ),
      image(
        "tour-strip",
        "Pointing at the strip opens it to show each area's name; Pin navigation keeps it open.",
      ),
      h2("Opening a conversation"),
      p(
        "Select any card in the list to open it. The history appears in the middle, and the details panel on the right fills in with what Relay knows about the customer. The list stays where it was, so you can work down it one conversation at a time. `J` and `K` move to the next and previous conversation.",
      ),
      image(
        "tour-open-conversation",
        "Selecting a conversation card opens its history in the middle and the customer's details on the right.",
      ),
      h2("The other areas, in a sentence each"),
      bullets(
        "**Zoe** is your AI agent: how she sounds, what she knows, when she hands over, and how she's doing. See [Zoe, your AI agent](#zoe-your-ai-agent).",
        "**Workflows** run steps for you when something happens, such as tagging and routing refund requests. See [Building a workflow](#building-a-workflow).",
        "**Knowledge** holds articles, internal articles, snippets and files, and runs your help center. See [Writing articles and running your help center](#writing-articles-and-your-help-center).",
        "**People** lists your customers and companies, with segments you can filter and save.",
        "**Reports** shows volumes, response times, SLA performance and Zoe's results.",
        "**Outbound** sends messages you start yourself, such as announcements in the messenger.",
        "**Settings** is where admins set up teams, channels, office hours, SLAs, macros and the rest, and where everyone can change their own profile.",
      ),
      tip(
        "Press `?` anywhere in the inbox to see every keyboard shortcut, or `⌘ K` (Ctrl K on Windows) to open the command palette and jump straight to an action.",
      ),
      h2("Next steps"),
      bullets(
        "[Your profile, notifications and theme](#your-profile-notifications-and-theme): set your name, signature and look before you start replying.",
        "[Replying, internal notes and @mentions](#replying-notes-and-mentions): your first reply.",
      ),
    ],
  },
  {
    key: "your-profile-notifications-and-theme",
    title: "Your profile, notifications and theme",
    collection: "start",
    body: [
      p(
        "A few minutes in your own settings make Relay feel like yours: how customers see your name, the signature added to your email replies, and whether Relay is light or dark. Everything here changes only your account.",
      ),
      h2("Set up your profile"),
      steps(
        "Select **Settings** at the bottom of the strip.",
        "Under **Personal**, open **Your profile**.",
        "Check your name. Customers see it beside your replies.",
        "Write a **Signature**. Relay adds it to the end of your email replies; it isn't added to chat messages.",
        "Select **Save**.",
      ),
      image(
        "settings-profile",
        "Opening Settings, then Your profile, typing a two-line signature and saving it.",
      ),
      note(
        "A signature belongs to you, not the workspace. If your team wants a shared sign-off, put it in a macro instead: see [Saving replies as macros](#saving-replies-as-macros).",
      ),
      h2("Light, dark or match your computer"),
      p(
        "Open **Settings › Appearance** and pick **Light**, **Dark** or **System**. System follows your computer's setting and switches when it does. The change is immediate and only affects your browser.",
      ),
      image("settings-theme", "Choosing Dark, then System, then Light in Settings › Appearance."),
      h2("Away, and your workload"),
      p(
        "Your initials at the bottom of the strip open your **Account** menu. Turn on **Away** when you step out: Relay stops assigning new conversations to you, and your teammates can see you're away. Turn it off when you're back.",
      ),
      p(
        "At the top of the conversation list, **Your workload** shows how many open conversations are assigned to you against your limit (for example *2 of 5*). Select it to see the breakdown.",
      ),
      image(
        "workload-away",
        "Opening Your workload, then the Account menu, and turning Away on and off.",
      ),
      h2("Notifications"),
      p(
        "The bell in the strip collects mentions and other updates meant for you, with the number unread beside it. Select a notification to go straight to the conversation. **Settings › Personal › Notifications** decides how Relay gets your attention when someone mentions you.",
      ),
      h2("Related"),
      bullets(
        "[Teams, assignment and workload](#teams-assignment-and-workload): how limits and Away affect who gets new conversations.",
        "[A tour of Relay](#a-tour-of-relay)",
      ),
    ],
  },

  // ─── The inbox ─────────────────────────────────────────────────────────────────────────────
  {
    key: "replying-notes-and-mentions",
    title: "Replying, internal notes and @mentions",
    collection: "inbox",
    body: [
      p(
        "Everything you write in a conversation goes through the composer at the bottom. It has two modes that look alike but behave very differently: a **reply** goes to the customer, and an **internal note** stays inside your team.",
      ),
      image(
        "inbox-composer",
        "The composer with six numbered parts: Reply, Internal note, Side conversation, Macros, the formatting toolbar and Send.",
      ),
      table(
        ["", "Part", "What it does"],
        ["1", "**Reply**", "Writes to the customer, on the channel they used. Email replies get your signature."],
        ["2", "**Internal note**", "Writes to your team only. The customer never sees it, on any channel."],
        ["3", "**Side conversation**", "Starts a separate email thread with someone outside the conversation, such as a supplier, without the customer in it."],
        ["4", "**Macros**", "Inserts a saved reply. See [Saving replies as macros](#saving-replies-as-macros)."],
        ["5", "**Formatting**", "Bold, italics, lists, links, code, images and files."],
        ["6", "**Send**", "Sends the reply or adds the note. `⌘ Enter` (Ctrl Enter) does the same."],
      ),
      h2("Reply to a customer"),
      steps(
        "Open the conversation. The composer starts on **Reply**; press `R` to jump to it.",
        "Write your answer. Use the toolbar for formatting, or paste an image straight in.",
        "Select **Send reply**, or press `⌘ Enter`.",
      ),
      image(
        "inbox-reply",
        "Typing a reply about a delayed order and sending it; the reply appears at the bottom of the conversation.",
      ),
      p(
        "Your reply appears at the end of the history with your name, and the customer gets it on the channel they wrote in on: the messenger, email, WhatsApp, SMS and so on.",
      ),
      h2("Leave an internal note"),
      p(
        "Use a note for anything the customer shouldn't see: what you've checked, a question for a colleague, a reminder for whoever picks this up next. Notes are shown on a yellow background with a lock, so nobody mistakes one for a reply.",
      ),
      steps(
        "Select **Internal note** in the composer, or press `N`.",
        "Write the note.",
        "Select **Add internal note**.",
      ),
      warn(
        "Check which mode you're in before you send. The composer's colour and the button's name change with it: **Send reply** goes to the customer, **Add internal note** doesn't.",
      ),
      h2("@mention a teammate or team"),
      p(
        "Type `@` in an internal note and start typing a name. Pick the teammate or team from the list and press `Enter`. They get a notification and the conversation appears under **Mentions** in their inbox menu, so they can find it without being assigned.",
      ),
      image(
        "inbox-note-mention",
        "Writing an internal note, typing @Gra to mention Grace, picking her from the list and adding the note.",
      ),
      tip(
        "Mention a whole team, such as `@Billing`, when you don't mind who answers. Everyone in it is notified.",
      ),
      h2("Related"),
      bullets(
        "[Assign, snooze, close and prioritise](#assign-snooze-close-and-prioritise): what to do once you've replied.",
        "[Saving replies as macros](#saving-replies-as-macros): stop typing the same answer twice.",
      ),
    ],
  },
  {
    key: "assign-snooze-close-and-prioritise",
    title: "Assign, snooze, close and prioritise",
    collection: "inbox",
    body: [
      p(
        "Every open conversation needs an owner and a next step. The buttons along the top of a conversation handle that: take it, flag it, park it until later, or close it.",
      ),
      h2("Assign it"),
      p(
        "Select **Assign to me** (or press `A`) to take a conversation yourself. To give it to someone else or to a team, use the assignee menu in the details panel. Unassigned conversations wait under **Unassigned** in the inbox menu; team conversations wait in that team's inbox.",
      ),
      h2("Flag it as priority"),
      p(
        "Select the flag (**Priority**, or press `P`) for anything urgent. Priority conversations show a flag on their card, and you can sort or filter a view by priority so they're dealt with first. Press it again to remove the flag.",
      ),
      image(
        "inbox-assign-priority",
        "Selecting Assign to me, then Priority, on an open conversation.",
      ),
      h2("Snooze it"),
      p(
        "Snooze hides a conversation until it needs you again, for example while you wait for another team. Select **Snooze** (or press `S`) and pick a time: **Later today**, **Tomorrow**, **Next week**, **One week**, **One month**, or a date and time of your own.",
      ),
      p(
        "When the time comes the conversation reopens in the same inbox. If the customer replies first, it reopens straight away. You can also choose to unassign it when it wakes, so whoever is free picks it up.",
      ),
      h2("Close it"),
      p(
        "When there's nothing left to do, select **Close** (or press `E`). If the customer writes again, the conversation reopens with its history. To reopen one yourself, select **Reopen** (`Shift E`).",
      ),
      image(
        "inbox-snooze-close",
        "Snoozing a conversation until tomorrow, then closing it.",
      ),
      note(
        "Snoozing pauses SLA clocks if your SLA policy says so; closing stops them. See [Office hours and SLAs](#office-hours-and-slas).",
      ),
      h2("Keyboard shortcuts"),
      p(
        "Most of the inbox works from the keyboard. Press `?` to see this list at any time. Shortcuts don't fire while you're typing in a field.",
      ),
      image("inbox-shortcuts", "The keyboard shortcuts sheet."),
      table(
        ["Keys", "What it does"],
        ["`J` / `K`", "Next / previous conversation"],
        ["`R`", "Reply"],
        ["`N`", "Internal note"],
        ["`⌘ Enter`", "Send (while writing)"],
        ["`E`", "Close conversation"],
        ["`Shift E`", "Reopen conversation"],
        ["`S`", "Snooze"],
        ["`M`", "Apply a macro"],
        ["`I`", "Conversation details"],
        ["`A`", "Assign to me"],
        ["`P`", "Toggle priority"],
        ["`X` / Shift-click", "Select for bulk actions"],
        ["`Shift N`", "Next conversation from your team inboxes"],
        ["`/`", "Search this view"],
        ["`⌘ K`", "Command palette"],
        ["`?`", "The shortcut sheet"],
        ["`Esc`", "Close a dialog"],
      ),
      h2("Related"),
      bullets(
        "[Views, team inboxes and bulk actions](#views-team-inboxes-and-bulk-actions)",
        "[Teams, assignment and workload](#teams-assignment-and-workload)",
      ),
    ],
  },
  {
    key: "views-team-inboxes-and-bulk-actions",
    title: "Views, team inboxes and bulk actions",
    collection: "inbox",
    body: [
      p(
        "The inbox menu decides which conversations you see. Start with the built-in inboxes, narrow them with status and sort, and save the combinations you use every day as views.",
      ),
      h2("The built-in inboxes"),
      table(
        ["Inbox", "Shows"],
        ["**Your inbox**", "Conversations assigned to you."],
        ["**Mentions**", "Conversations where someone @mentioned you."],
        ["**Unassigned**", "Conversations nobody owns yet."],
        ["**All**", "Every conversation you're allowed to see."],
        ["**Team inboxes**", "One for each team you're in, holding the conversations assigned to that team."],
        ["**With Zoe** / **Escalated by Zoe**", "Conversations Zoe is handling, and the ones she has handed to your team."],
      ),
      h2("Status and sort"),
      p(
        "Above the list, **Status** switches between open, snoozed and closed conversations, and **Sort** orders them, for example by **Last activity** or **Waiting since** (longest wait first). The arrow beside it flips the order.",
      ),
      image(
        "inbox-status-sort",
        "Switching the status to Snoozed and back to Open, then sorting by Waiting since.",
      ),
      h2("Save a view"),
      p(
        "A view is a saved set of filters: for example, every priority conversation nobody has taken yet.",
      ),
      steps(
        "Select **Create view** (the + beside Inbox at the top of the menu).",
        "Give it a **Name**.",
        "Add filters: pick a field such as priority, assignee, channel, tag or team, then the value.",
        "Tick **Shared with workspace** if your teammates should see it too; otherwise it's just yours.",
        "Select **Save view**. It appears under **Views** in the menu with its count.",
      ),
      image(
        "inbox-new-view",
        "Creating a view called Priority, unassigned with a priority filter, and saving it.",
      ),
      tip(
        "**Manage views** at the bottom of the menu lets you reorder, edit and hide views. **Live dashboard** shows how many conversations each inbox holds right now, and who is online.",
      ),
      h2("Act on many conversations at once"),
      p(
        "Tick the box on each card you want (or press `X`; Shift-click selects a range). A bar appears with actions for all of them together: **Close** or **Reopen**, **Assign** (to a teammate or team), **Add tag** and **Remove tag**, **Priority**, **Snooze**, and **Ticket state**. **Clear selection** starts again.",
      ),
      image(
        "inbox-bulk",
        "Ticking two conversation cards; the bulk action bar appears above the list.",
      ),
      note(
        "Bulk actions only change the conversations you ticked, and Relay tells you if any couldn't be changed (for example, one a teammate closed a moment earlier).",
      ),
      h2("Related"),
      bullets(
        "[Assign, snooze, close and prioritise](#assign-snooze-close-and-prioritise)",
        "[Teams, assignment and workload](#teams-assignment-and-workload)",
      ),
    ],
  },
  {
    key: "saving-replies-as-macros",
    title: "Saving replies as macros",
    collection: "inbox",
    body: [
      p(
        "A macro is a saved reply. When a question comes up again and again (where's my parcel, how do I change my plan) write the answer once as a macro and drop it into any conversation, then adjust it before you send.",
      ),
      h2("Create a macro"),
      steps(
        "Open **Settings › Inbox › Macros**.",
        "Select **New macro**.",
        "Give it a **Name** your team will recognise, such as *Delivery delayed*.",
        "Write the **Macro text**. You can format it like any reply.",
        "Tick **Shared with the workspace** if the whole team should have it; otherwise it's personal to you.",
        "Select **Save macro**.",
      ),
      image(
        "macro-create",
        "Creating a macro called Delivery delayed with a short apology and saving it.",
      ),
      h3("Add actions"),
      p(
        "Select **Add action** to make a macro do more than write: assign the conversation to a teammate or team, add a tag, set priority, snooze it, or change a ticket's state. One macro can handle a whole routine, such as *reply, tag Refund, assign to Billing*.",
      ),
      h3("Personalise with placeholders"),
      p(
        "Select **Insert variable** to add a placeholder that Relay fills in when you use the macro: the customer's name or first name, their email, the conversation's title, your name, and the brand's name. Give each one a fallback, such as *there*, for when the value is missing: *Hi {first name, or there}*.",
      ),
      h2("Use a macro"),
      steps(
        "In the composer, select **Macros** or press `M`.",
        "Start typing to search by name.",
        "Press `Enter` to insert it. The text lands in the composer, placeholders filled in.",
        "Read it, change anything that doesn't fit, and send.",
      ),
      image(
        "macro-apply",
        "Opening Macros in the composer, searching for order, and inserting the macro's text.",
      ),
      tip(
        "A macro never sends by itself: it fills the composer and waits for you. That keeps the human check in every reply.",
      ),
      h2("Good macros"),
      bullets(
        "Write them the way you'd say it in a reply, not as a policy statement.",
        "Keep one macro to one question. Two short macros are easier to combine than one long one is to trim.",
        "Name them by the customer's problem (*Refund not received*), not your internal process.",
        "Review them when a policy changes: a stale macro is worse than none.",
      ),
      h2("Related"),
      bullets("[Replying, internal notes and @mentions](#replying-notes-and-mentions)"),
    ],
  },

  // ─── Tickets and service levels ────────────────────────────────────────────────────────────
  {
    key: "tickets-and-ticket-types",
    title: "Tickets and ticket types",
    collection: "tickets",
    body: [
      p(
        "Some requests can't be answered on the spot: a bug to fix, a refund to approve, an order to replace. Convert the conversation into a **ticket** so the work is tracked with its own status, fields and owner, while the customer can still follow along.",
      ),
      h2("Convert a conversation"),
      steps(
        "Open the conversation and select **Convert to ticket** at the top.",
        "Choose a **Ticket type**, such as *Bug report*.",
        "Fill in the type's fields. Required ones are marked.",
        "Select **Convert**.",
      ),
      image(
        "ticket-convert",
        "Selecting Convert to ticket, choosing Bug report as the ticket type, and converting.",
      ),
      p(
        "The conversation keeps its history and gains a ticket number and status, shown at the top and on its card. Change the status as the work moves along; customer-facing statuses are shared with the customer, so they always know where things stand.",
      ),
      h2("Ticket types"),
      p(
        "Admins design the forms in **Settings › Inbox › Tickets**. Each type has a name, a category (below), its states, and the fields teammates fill in, including which are required and which the customer can see.",
      ),
      image("ticket-types", "The Ticket types page in Settings with the workspace's ticket types."),
      table(
        ["Kind of type", "Use it for"],
        ["**Customer**", "Raised for a customer, who sees its state and is told when it changes."],
        ["**Back-office**", "Internal work for a customer's conversation, such as a refund approval. The customer never sees it."],
        ["**Tracker**", "One issue linked to many conversations, such as an outage, updated for all of them at once. Internal."],
      ),
      h2("The customer portal"),
      p(
        "Customers who sign in to your help center can see their tickets under **Your requests**, with the status and the updates you've shared. Admins switch it on and style it in **Settings › Channels › Customer portal**.",
      ),
      note(
        "Internal notes and back-office fields never appear in the portal. Only what you mark as customer-visible does.",
      ),
      h2("Related"),
      bullets(
        "[Teams, assignment and workload](#teams-assignment-and-workload): ticket limits count toward a teammate's workload.",
        "[Office hours and SLAs](#office-hours-and-slas): *Time to resolve* targets apply to tickets.",
      ),
    ],
  },
  {
    key: "teams-assignment-and-workload",
    title: "Teams, assignment and workload",
    collection: "tickets",
    body: [
      p(
        "A team is a group of teammates with its own inbox, such as Billing or Technical support. Each team's **assignment method** decides who gets the conversations sent to it, and **limits** stop anyone from being swamped.",
      ),
      h2("Create or edit a team"),
      steps(
        "Open **Settings › Inbox › Team inboxes**.",
        "Select **New team**, or **Edit** beside an existing one.",
        "Name the team and tick its **Members**.",
        "Choose an **Assignment method** (below).",
        "Set limits if you want them, then select **Save team**.",
      ),
      image(
        "team-edit",
        "Editing the Billing team: switching the assignment method to Round robin, then Balanced, setting the inbox limit to 25 and saving.",
      ),
      h2("Assignment methods"),
      table(
        ["Method", "How it works", "Good for"],
        ["**Manual**", "Nothing is assigned automatically. Teammates take conversations from the team inbox themselves.", "Small teams, or work people choose."],
        ["**Round robin**", "Takes turns in order. It ignores how busy anyone is and doesn't respect limits.", "Even spread when conversations are similar."],
        ["**Balanced**", "Gives each conversation to whoever has the fewest open, only within the teammate's and the inbox's limits. The rest waits in the team inbox until someone has room.", "Most support teams."],
      ),
      h2("Limits"),
      bullets(
        "**Inbox limit**: the most open conversations a teammate can hold from this team. Leave it blank for none.",
        "**Ticket limit**: the same, for open tickets.",
        "**Tickets count toward conversation limits**: tick it if a ticket should take up a slot like a conversation does.",
      ),
      p(
        "Each teammate sees their load in **Your workload** above the conversation list, for example *3 of 5*.",
      ),
      p(
        "**Settings › Inbox › Assignments** shows every team inbox's method, limits and away rules side by side, and on its **Teammate assignment** tab sets each teammate's own limits.",
      ),
      h2("Away"),
      p(
        "A teammate who turns on **Away** in their Account menu stops receiving new conversations; the ones they already have stay with them. Round robin can include away teammates if you tick **Round robin includes away teammates**.",
      ),
      image(
        "workload-away",
        "Opening Your workload, then the Account menu, and turning Away on and off.",
      ),
      tip(
        "Combine teams with a workflow: route refund requests to Billing, everything else to General. See [Building a workflow](#building-a-workflow).",
      ),
      h2("Related"),
      bullets(
        "[Views, team inboxes and bulk actions](#views-team-inboxes-and-bulk-actions)",
        "[Your profile, notifications and theme](#your-profile-notifications-and-theme)",
      ),
    ],
  },
  {
    key: "office-hours-and-slas",
    title: "Office hours and SLAs",
    collection: "tickets",
    body: [
      p(
        "**Office hours** say when your team works. **SLAs** (service level agreements) are the response and resolution times you promise. Together they let Relay show customers realistic reply times and warn your team before a target slips.",
      ),
      h2("Set your office hours"),
      p(
        "Office hours live in calendars, so different teams or brands can keep different hours, such as a weekday team and weekend cover.",
      ),
      steps(
        "Open **Settings › Workspace › Office hours**.",
        "Select **New calendar** (or **Edit** on an existing one).",
        "Name it and choose its **Timezone**.",
        "Tick each working day and set its opening and closing times. **Add hours** gives a day a second block, such as after lunch.",
        "Select **Publish**.",
      ),
      image(
        "office-hours",
        "Creating a calendar called Weekend cover, ticking Saturday and setting its hours, then publishing.",
      ),
      note(
        "A closing time is exclusive: 17:00 means open until five. Hours past midnight, like 22:00 to 06:00, run into the next day. Changing a calendar publishes a new version; clocks already running keep the hours they started with.",
      ),
      h2("Create an SLA policy"),
      steps(
        "Open **Settings › Inbox › SLAs** and select **New SLA**.",
        "Name the policy, such as *VIP customers*.",
        "Set the targets you want to measure. Leave a target blank to skip it; at least one is needed.",
        "Choose the **Time counted**: business hours (only time inside office hours counts) or all hours.",
        "Choose when to **pause the clocks**: while snoozed, and while waiting on the customer.",
        "Choose what it **applies to**: every conversation, or only those that match conditions such as a tag, channel or company.",
        "Select **Create SLA**.",
      ),
      image(
        "sla-policy",
        "Creating an SLA policy called VIP customers with a 15-minute first response target.",
      ),
      table(
        ["Target", "Measures"],
        ["**First response**", "From the customer's first message to your first reply."],
        ["**Next response**", "From each later customer message to your next reply."],
        ["**Time to close**", "From the start of the conversation until it's closed."],
        ["**Time to resolve**", "Tickets only: from creation to a resolved state."],
      ),
      h2("Watching the clock"),
      p(
        "A conversation with a running target shows a chip on its card with the time left (**1**), and the details panel lists each target and when it's due (**2**). The chip changes colour as the deadline nears and once it's missed.",
      ),
      image(
        "sla-on-card",
        "A conversation card with its SLA chip marked 1, and the SLA section of the details panel marked 2.",
      ),
      tip(
        "Sort a view by **Waiting since**, or filter it by SLA, to work on whatever is closest to breaching first. **Reports** shows how often each target was hit.",
      ),
      h2("Related"),
      bullets(
        "[Assign, snooze, close and prioritise](#assign-snooze-close-and-prioritise)",
        "[Teams, assignment and workload](#teams-assignment-and-workload)",
      ),
    ],
  },

  // ─── Automation and AI ─────────────────────────────────────────────────────────────────────
  {
    key: "zoe-your-ai-agent",
    title: "Zoe, your AI agent",
    collection: "automation",
    body: [
      p(
        "Zoe answers customers in the messenger and other channels using only your published knowledge. When she can't answer, or the customer asks for a person, she hands the conversation to your team with a summary. Everything about her lives in the **Zoe** area of the strip.",
      ),
      image(
        "zoe-overview",
        "Zoe's overview: the Answering customers switch (1), her resolution rate (2), and the Guidance (3) and Playground (4) pages in the menu.",
      ),
      table(
        ["", "What it is"],
        ["**1**", "**Answering customers**: Zoe's on/off switch. Off, every conversation goes straight to your team."],
        ["**2**", "Her results: resolution rate, answers, handovers and average confidence."],
        ["**3**", "**Guidance**: how she sounds and the instructions she follows."],
        ["**4**", "**Playground**: ask her anything and see exactly what she'd say, without a customer."],
      ),
      h2("Where her answers come from"),
      p(
        "Zoe only uses content marked **AI agent can use it**: public articles, snippets and files in Knowledge, and pages synced from your websites. She never makes up a policy. If the best passage she finds isn't a good enough match, she says she doesn't know and offers a person.",
      ),
      note(
        "Internal articles are never used for customer answers. To give Zoe something only she should know, write a snippet and mark it for the AI agent. See [Writing articles and running your help center](#writing-articles-and-your-help-center).",
      ),
      h2("Shape how she sounds"),
      steps(
        "Open **Zoe › Guidance**.",
        "Under **How she sounds**, pick a **Tone of voice** (such as Friendly or Professional), an **Answer length** (Concise, Standard or Thorough) and a **Formality**.",
        "Add written guidance for anything else: words to use or avoid, how to handle a topic, what to do with spam. Each guideline can apply to everyone or a brand.",
        "Try it in the **Try it** panel beside the page: ask a question and see the answer with your unsaved changes.",
        "Select **Save**. Every save is kept in **History**.",
      ),
      image(
        "zoe-guidance",
        "Choosing Concise and Informal, adding a guideline called Plain words, trying a question in the Try it panel, and saving.",
      ),
      h2("Test her in the Playground"),
      p(
        "The Playground asks Zoe a question as a customer would and shows her full reasoning: the answer, the outcome, her confidence, the passages she weighed, and what she was told. Nothing is sent to a customer or recorded.",
      ),
      steps(
        "Open **Zoe › Playground**.",
        "Optionally pick a **Brand**, a **Customer** type, a browser language, and the page they're on.",
        "Type a **Question**, or choose one of the samples, and select **Ask**.",
        "Read the outcome and the passages. If the answer is wrong, fix the article, not the question.",
      ),
      image(
        "zoe-playground",
        "Asking Zoe what office hours are for; her answer, its outcome and the passages she weighed appear on the right.",
      ),
      h2("Handovers"),
      p(
        "Zoe hands over when she can't answer, when the customer asks for a person, or when one of your **Escalation** rules matches, for example a topic she should never handle or a page address such as checkout. The conversation moves to **Escalated by Zoe** with her summary, and your assignment rules take it from there.",
      ),
      tip(
        "Check **Knowledge gaps** weekly. It lists the questions Zoe couldn't answer, so you know which article to write next.",
      ),
      callout(
        "info",
        "On a local copy of Relay without an AI key, Zoe runs offline: she picks the best-matching passage from your articles instead of calling an AI model, so her answers are short extracts. With an AI provider set up, she writes full answers in your voice from the same content.",
      ),
      h2("Related"),
      bullets(
        "[Building a workflow](#building-a-workflow)",
        "[Setting up the messenger](#setting-up-the-messenger)",
      ),
    ],
  },
  {
    key: "building-a-workflow",
    title: "Building a workflow",
    collection: "automation",
    body: [
      p(
        "A workflow does routine work for you the moment something happens: tag a refund request, assign it to Billing and flag it, or ask a new visitor what they need. You build it on a canvas, test it on a real conversation, and publish it when it's right.",
      ),
      h2("The workflows list"),
      image(
        "workflow-list",
        "The Workflows area: filters (1), the run log (2), New workflow (3), and the arrows that set the order (4).",
      ),
      bullets(
        "**1** Filter by **Live**, **Drafts** or **Paused**.",
        "**2** The **Run log** shows every time a workflow ran, which path it took, and why.",
        "**3** **New workflow** starts one from scratch.",
        "**4** Workflows with the same trigger run in priority order: use the arrows to move one up or down.",
      ),
      h2("The parts of a workflow"),
      table(
        ["Part", "What it decides"],
        ["**Trigger**", "When it runs, for example *A customer sends their first message*."],
        ["**Who it runs for**", "Conditions on the customer or conversation. With no conditions it runs for everyone."],
        ["**Paths**", "Branches. Each path has a condition (*Asks for a refund*) and an *Else* path for everything else."],
        ["**Steps**", "What happens on a path, in order: add a tag, assign, set priority, leave a note, send a message, wait, and more."],
        ["**Then**", "What happens after the last step: end, or continue to another path."],
      ),
      h2("Build one"),
      steps(
        "In **Workflows**, select **New workflow** and give it a name.",
        "Pick the **Trigger** in the panel on the right.",
        "Add conditions under **Who it runs for** if it shouldn't run for everyone.",
        "Select a path on the canvas to edit it: add steps with **Add a step**, and drag the arrows to reorder them.",
        "Add more paths with **Path**. **Tidy up** lays the canvas out neatly; **List of paths** shows them as a list.",
        "Select **Save draft** as you go.",
      ),
      image(
        "workflow-builder",
        "Opening the Example: route refund requests workflow, selecting the Refunds path to see its three steps, then running a test.",
      ),
      h2("Test before you publish"),
      p(
        "Select **Test**, pick a real conversation, and select **Run test**. Relay shows the path the workflow would take and each step it would perform, without changing or sending anything. Try a conversation that should match and one that shouldn't.",
      ),
      h2("Publish"),
      p(
        "Select **Publish** to set it live. Each publish is kept in **Versions**, so you can see what changed and go back. Pause a workflow to stop it without losing it, or **Archive** it when it's no longer needed.",
      ),
      warn(
        "For the *first message* trigger, only the highest-priority customer-facing workflow that matches runs; background workflows all run. Check the order in the list when two could match.",
      ),
      h2("Ideas to start with"),
      bullets(
        "Route by topic: refund requests to Billing, bug reports to Technical support.",
        "Flag and prioritise conversations from VIP companies.",
        "Ask new visitors what they need with buttons, then route by their choice.",
        "Leave an internal note with context for the team when a conversation arrives from a particular page.",
      ),
      h2("Related"),
      bullets(
        "[Teams, assignment and workload](#teams-assignment-and-workload)",
        "[Zoe, your AI agent](#zoe-your-ai-agent)",
      ),
    ],
  },

  // ─── Knowledge and channels ────────────────────────────────────────────────────────────────
  {
    key: "writing-articles-and-your-help-center",
    title: "Writing articles and running your help center",
    collection: "knowledge",
    body: [
      p(
        "Everything your customers and Zoe can read starts in **Knowledge**. You write an article once, and it can appear in your help center, power Zoe's answers, and be shared by teammates in the inbox. This article is itself one of them.",
      ),
      h2("The kinds of content"),
      table(
        ["Kind", "Who sees it", "Use it for"],
        ["**Article**", "Customers (in the help center), Zoe and teammates", "How-tos, policies, FAQs."],
        ["**Internal article**", "Teammates only", "Processes, approvals, things customers shouldn't see."],
        ["**Snippet**", "Zoe and teammates", "Short facts for answers that don't need a whole article."],
        ["**File**", "Zoe and teammates", "A PDF, Word or Markdown file you already have; Relay reads the text."],
      ),
      h2("Write an article"),
      steps(
        "Select **Knowledge** in the strip, then **New article**.",
        "Give it a **Title**.",
        "Write the body. The toolbar adds headings, bold and italics, lists, quotes, code, **Callout** boxes, tables, links, links to other articles, videos and images.",
        "Relay saves as you go: the editor shows *All changes saved*.",
        "Select **Publish** when it's ready. Until then it's a draft only teammates can see.",
      ),
      image(
        "knowledge-write",
        "Creating a new article called Returning an item, adding a sentence and a callout, and publishing it.",
      ),
      tip(
        "Use **Link to article** rather than pasting an address. The link keeps working even if you rename the other article.",
      ),
      h3("Images and animations"),
      p(
        "Select **Image** to upload a PNG, JPEG, GIF or WebP (up to 5 MB). Every image needs a description for screen readers. Animated GIFs and WebPs play in the article, which is how the moving illustrations in these articles work.",
      ),
      h2("Choose who sees it"),
      p(
        "Each article has **Settings** below the editor:",
      ),
      image(
        "knowledge-settings",
        "An article's settings: Audience (1), AI agent can use it (2), Show in the help center (3), and Teammates can use it in the inbox (4).",
      ),
      bullets(
        "**1 Audience**: everyone, signed-in customers only, or teammates only (internal).",
        "**2 AI agent can use it**: Zoe may answer from it. You can narrow this to some customers.",
        "**3 Show in the help center**: it's listed in your public help center.",
        "**4 Teammates can use it in the inbox**: teammates can find and share it while replying.",
      ),
      p(
        "Below that, **Public address** sets the article's web address, **Tags** group it, and **Published versions** keeps every version you've published. You can also add other languages with **Add language**.",
      ),
      h2("Organise your help center"),
      p(
        "Open **Knowledge › Help centers** to arrange what customers see. Articles live in **collections**, which can hold **sections**.",
      ),
      image(
        "help-center-editor",
        "The help center editor: New collection (1), a collection's contents (2), the preview's page choice (3), Configure and style (4), and Visit (5).",
      ),
      bullets(
        "**1 New collection** adds a collection; name it and give it a short description and an icon.",
        "**2** Expand a collection to add sections and articles and drag them into order.",
        "**3** The preview shows the **Homepage**, a **Collection** or an **Article**, at desktop, tablet or mobile size.",
        "**4 Configure and style** opens the design settings.",
        "**5 Visit** opens the live help center in a new tab.",
      ),
      h2("Style it to match your brand"),
      p(
        "In **Configure and style**, the **Styling** tab sets the background and **Action colour**, card or floating design, corner radius, fonts, header, hero block, layout and footer. The preview updates as you change things. Select **Save and set live** to publish, or **Cancel** to throw the changes away.",
      ),
      image(
        "help-center-style",
        "Changing the help center's action colour to blue and its design style, previewing an article page, then cancelling.",
      ),
      h2("What customers see"),
      p(
        "Your help center has a search box, your collections and a way to contact you. Customers search in their own words; results come from the articles you've published to the help center.",
      ),
      image("help-center-public", "The public Relay Help center with its search box and collections."),
      image(
        "help-center-search",
        "Searching the help center for snooze and opening the article that comes up.",
      ),
      note(
        "On this demo copy, the help center runs on your own computer at a local address. Once Relay is deployed, it gets a public address, and you can put it on your own domain.",
      ),
      h2("Related"),
      bullets(
        "[Zoe, your AI agent](#zoe-your-ai-agent): Zoe answers from these articles.",
        "[Setting up the messenger](#setting-up-the-messenger): the messenger's Help space shows them too.",
      ),
    ],
  },
  {
    key: "setting-up-the-messenger",
    title: "Setting up the messenger",
    collection: "knowledge",
    body: [
      p(
        "The messenger is the chat window in the corner of your website. Customers open it to start a conversation, check earlier ones, or search your help articles, and Zoe can answer them straight away. Everything about it is in **Settings › Channels › Messenger**.",
      ),
      h2("The settings, tab by tab"),
      table(
        ["Tab", "What you set"],
        ["**Widget**", "**Content**: the spaces (Home, Messages, Help), the welcome message, Home cards and where the launcher shows. **Appearance**: colours, logo, the launcher's icon (one of Relay's, or your own logo) and position, and light or dark."],
        ["**Conversations**", "The start button's wording, reply times and office hours shown on Home, and conversation rules."],
        ["**General**", "Interface languages and the websites the messenger runs on."],
        ["**Install**", "The code to add to your site."],
        ["**Security**", "Identity verification for signed-in customers."],
      ),
      h2("Write your welcome message"),
      steps(
        "Open **Settings › Channels › Messenger**, on **Widget › Content**.",
        "Open **Set your welcome message**.",
        "Write the **Greeting**. **Insert first name** adds the customer's first name when Relay knows it, and leaves it out when it doesn't.",
        "Write the **Introduction**, the line under the greeting.",
        "Watch the preview below update as you type. Switch it between **Visitors** and **Users**, or **Light** and **Dark**, to check each.",
        "Select **Save draft**. Nothing changes on your site yet.",
      ),
      image(
        "messenger-settings",
        "Editing the messenger's greeting and introduction, checking the live preview, and saving a draft.",
      ),
      callout(
        "info",
        "Changes are saved as a draft first. When you're happy, **Save and set live** publishes them to every page with the messenger, and keeps the previous version so you can compare.",
      ),
      h2("Install it on your site"),
      p(
        "Open the **Install** tab. Pick how your site is built (**HTML**, **React**, **Vue**, **Angular**, **WordPress** or **Google Tag Manager**) and whether visitors are anonymous or signed in, then **Copy** the snippet into every page, just before the closing body tag.",
      ),
      image(
        "messenger-install",
        "The Install tab: choose your platform (1), anonymous visitors or signed-in customers (2), and Copy the snippet (3).",
      ),
      warn(
        "For signed-in customers, turn on identity verification in the **Security** tab, so nobody can pretend to be someone else by changing the page's code.",
      ),
      h2("What your customers see"),
      p(
        "A launcher appears in the corner of every page. Customers open it, start a conversation and write in. Zoe answers first from your articles, with buttons to say it helped or to talk to a person. Their conversation lands in your inbox, and they can come back to it later under **Messages**.",
      ),
      image(
        "messenger-customer",
        "On a website, a customer opens the messenger, starts a conversation, asks how to snooze a conversation, and Zoe replies from the help articles.",
      ),
      note(
        "On this demo copy, the local site at the address Relay prints when it starts already has the messenger installed, so you can try it without any setup. Conversations you start there appear in the inbox straight away.",
      ),
      h2("Related"),
      bullets(
        "[Zoe, your AI agent](#zoe-your-ai-agent)",
        "[Writing articles and running your help center](#writing-articles-and-your-help-center)",
        "[Replying, internal notes and @mentions](#replying-notes-and-mentions)",
      ),
    ],
  },
  // Phase 17 L4c2a: appended, so the earlier articles keep their ids.
  ...WORKSPACE_ARTICLES,
  // Phase 17 L4c2b.
  ...CHANNEL_ARTICLES,
  // Phase 10 K4.
  ...COPILOT_ARTICLES,
];

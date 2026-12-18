/**
 * Phase 10 K4 (docs/COPILOT_STEP4.md): the help article about the agent copilot, appended to
 * `ARTICLES` after L4c2b's so every earlier article keeps its id. Its pictures are the scenes in
 * `scenes-copilot.ts`, recorded with the local relay's stand-in copilot (no model provider is called).
 */
import { bullets, h2, image, note, p, steps, table, tip } from "./doc";
import type { HelpArticle } from "./articles";

export const COPILOT_ARTICLES: HelpArticle[] = [
  {
    key: "the-agent-copilot",
    title: "The agent copilot",
    collection: "automation",
    body: [
      p(
        "Copilot helps you with the conversation you have open: it drafts replies from your knowledge, answers your questions, sums up long conversations, improves and translates what you write, and finds conversations like this one that your team has already resolved. Only you see what it writes. Nothing reaches a customer unless you put it in your reply and send it yourself.",
      ),
      p("Copilot comes with full seats at no extra charge. Teammates on limited seats don't have it."),
      h2("Suggested replies"),
      steps(
        "Open a conversation and select **Copilot** (1) beside Macros, above your reply, then **Suggest reply**. Copilot's actions are all in that menu. Copilot writes a reply to the customer's latest message, in their language, as you watch.",
        "Check the **Sources** under it: the articles and snippets it used, numbered as in the text.",
        "Select **Insert into reply**. The reply is added to your draft without the numbers, marked **Written by copilot** until you change it. Edit it as you like, then send it as your own.",
      ),
      p(
        "When nothing in your knowledge covers the question, copilot says so and gives only general help: it never makes up a policy, a price or a promise.",
      ),
      h2("Ask copilot"),
      p(
        "Select **Copilot › Ask copilot** and type a question (2), such as \"How do I turn on two-factor sign-in for the team?\". It answers from everything teammates may read, internal articles included, with its **Sources** (3). The answer is for you only, so there's nothing to insert.",
      ),
      image("copilot-ask", "The Copilot menu (1) holds Suggest reply, Ask copilot and the rest. Ask copilot answers your own question (2), with the sources it used (3)."),
      h2("Summaries and catch-up"),
      p(
        "**Copilot › Summarize** sums up the conversation in a few lines: what the customer wants, what's been tried or promised, and what's still open. It reads internal notes too, and says when something came from one. Select **Add as internal note** (2) to keep it for the team. Asked again before anything new is said, you get the same summary at once, at no cost.",
      ),
      image("copilot-summary", "Summarize, in the Copilot menu (1), sums up the conversation for you. Add as internal note (2) keeps it for the team."),
      bullets(
        "**Catch up (3 new)** appears beside the Copilot menu when at least three messages or notes are new since you last looked, and tells you what changed.",
        "**When a conversation is reassigned** to someone else, or Zoe hands it over, copilot adds its summary as an internal note headed \"Summary by copilot\", for whoever picks it up. Short conversations don't get one.",
      ),
      h2("Writing help"),
      p(
        "Select some text in your reply or note (or nothing, for the whole draft), then choose from **Writing help** in the **Copilot** menu: **Expand**, **Make shorter**, **Make friendlier**, **Make more formal** or **Fix grammar**. Select **Replace** to put the new text where yours was.",
      ),
      h2("Translation"),
      p(
        "Set the language you read and write in under **Your profile › Language**. When a customer writes in another language, a bar above the messages offers **Translate this conversation**:",
      ),
      bullets(
        "Each of the customer's messages then shows copilot's translation underneath, new ones included. Rate a translation with the thumbs to tell your team how good it was. **Stop translating** hides them again.",
        "Write your reply in your own language and select **Copilot › Translate to French** (or the customer's language). **Use translation** replaces your draft with it, as a draft you can still edit. The customer receives the translation; under your sent reply, teammates can show your original.",
      ),
      h2("Titles, topics and similar conversations"),
      bullets(
        "**Titles and topics:** when a conversation reaches your team, copilot gives it a short title and, if one fits, one of Zoe's topics (set in **Zoe › Escalation**). Both are marked **by copilot** in the conversation's header. Rename it with the pencil, or choose another topic: your changes are kept, and copilot never replaces a title or topic a teammate chose.",
        "**Similar conversations**, in the Copilot menu, lists resolved conversations like the one you have open, with what was asked and the last reply. Select one to open it. It only looks through conversations you're allowed to see.",
      ),
      h2("Settings › Copilot"),
      p("Admins choose what copilot does and who has it, on **Settings › Copilot**:"),
      image(
        "copilot-settings",
        "Settings › Copilot: what copilot does for the workspace (1) and this month's budget (2). Translation and Teammates follow below them.",
      ),
      table(
        ["Setting", "What it does"],
        ["**What copilot does** (1)", "Each capability on or off for the whole workspace."],
        ["**This month's budget** (2)", "Copilot's use, in tokens. Set a limit on **Settings › Usage**; at the limit copilot pauses for everyone until the next period, and says why. Copilot's tokens are never invoiced."],
        ["**Translation**", "The tone of translated replies (as the customer writes, formal or informal), and a glossary of terms to keep as they are, or always translate one way."],
        ["**Teammates**", "Switch a capability off for one teammate. **Settings › Teammates** shows each teammate's copilot too."],
      ),
      note(
        "What copilot sends to the AI model is redacted when your workspace redacts what goes to model providers (**Settings › Data protection**), and it uses your own AI provider when you've connected one.",
      ),
      tip("Copilot is only as good as your knowledge. Articles and snippets in **Knowledge** make its suggested replies and answers better for everyone."),
    ],
  },
];

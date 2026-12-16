/**
 * The agent copilot (phase 10; docs/COPILOT_PLAN.md): what it can do, and what a request streams
 * back. Shared by the server (`server/copilot.ts`) and the agent app (`agent/copilot.tsx`).
 * Imports nothing.
 *
 * Copilot helps the teammate and never the customer directly: everything it writes is shown to
 * the teammate, and reaches a customer only when the teammate sends it themselves.
 */

/** Each capability, switched on or off for the workspace and for each teammate. */
export const COPILOT_CAPABILITIES = {
  suggest: {
    label: "Suggested replies",
    description: "A reply drafted from your knowledge, with its sources, inserted into the composer only when the teammate chooses.",
  },
  ask: {
    label: "Ask copilot",
    description: "Questions answered from your knowledge, with sources, beside the conversation. Nothing reaches the customer.",
  },
  // Phase 10 K2 (docs/COPILOT_STEP2.md).
  summarize: {
    label: "Summaries",
    description: "A conversation summarized on request, and as an internal note when it's reassigned or handed over. Teammates only.",
  },
  catchup: {
    label: "Catch-up",
    description: "What changed since a teammate last looked, offered when there are several new messages. Teammates only.",
  },
  // Phase 10 K3 (docs/COPILOT_STEP3.md).
  compose: {
    label: "Writing help",
    description: "Selected text in a reply or note expanded, shortened, made friendlier or more formal, or its grammar fixed.",
  },
  translate: {
    label: "Translation",
    description: "A customer's messages shown in the teammate's language, and replies translated into the customer's as an editable draft.",
  },
  // Phase 10 K4 (docs/COPILOT_STEP4.md).
  triage: {
    label: "Titles and topics",
    description: "A conversation's title, and one of Zoe's topics, set when it reaches the team. Teammates can correct either.",
  },
  similar: {
    label: "Similar conversations",
    description: "Resolved conversations like the open one, found by meaning, for the teammate.",
  },
} as const satisfies Record<string, { label: string; description: string }>;
export type CopilotCapability = keyof typeof COPILOT_CAPABILITIES;
export const CAPABILITY_IDS = Object.keys(COPILOT_CAPABILITIES) as CopilotCapability[];
export const isCapability = (v: unknown): v is CopilotCapability =>
  typeof v === "string" && Object.hasOwn(COPILOT_CAPABILITIES, v);

/** What writing help can do to the selected text. */
export const COMPOSE_ACTIONS = {
  expand: "Expand",
  shorter: "Make shorter",
  friendlier: "Make friendlier",
  formal: "Make more formal",
  grammar: "Fix grammar",
} as const;
export type ComposeAction = keyof typeof COMPOSE_ACTIONS;
export const isComposeAction = (v: unknown): v is ComposeAction => typeof v === "string" && Object.hasOwn(COMPOSE_ACTIONS, v);
/** The longest text writing help or a reply's translation takes (a message's own limit). */
export const MAX_COMPOSE = 5000;
/** At most this many messages are translated in one request. */
export const MAX_TRANSLATE_PARTS = 20;

/** Decision 16: how translations address the customer. */
export const TRANSLATION_TONES = {
  match: "As the customer writes",
  formal: "Formal",
  informal: "Informal",
} as const;
export type TranslationTone = keyof typeof TRANSLATION_TONES;

/** The languages a teammate may read and write in (decision 14); any tag `languageName` can name. */
export const TEAMMATE_LANGUAGES = ["en", "fr", "es", "de", "it", "pt", "pt-BR", "nl", "sv", "da", "nb", "fi", "pl", "cs", "tr", "ru", "uk", "el", "ar", "he", "hi", "th", "ja", "ko", "zh"] as const;
/** Two tags name the same language when their first part does ("pt" and "pt-BR"). */
export const sameLanguage = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.split("-")[0].toLowerCase() === b.split("-")[0].toLowerCase();

/** K4: the longest title copilot gives a conversation, and how many similar conversations it shows. */
export const TITLE_MAX = 80;
export const SIMILAR_LIMIT = 5;
/** A similar conversation is shown only when the reranker scores it at least this (0 to 1). */
export const SIMILAR_MIN = 0.2;
export type SimilarConversation = { id: string; title: string; resolvedAt: string | null; asked: string; answered: string; score: number };

/** The brief's latency budget: time from request to the first streamed text. */
export const FIRST_TEXT_BUDGET_MS = 800;
/** The longest question a teammate may ask. */
export const MAX_QUESTION = 1000;
/** Catch-up is offered when at least this many messages or notes are new since the teammate last looked. */
export const CATCH_UP_FROM = 3;
/**
 * How a summary or catch-up the teammate adds as an internal note begins. Copilot doesn't read
 * such notes back (a summary of its own summary would be noise, and asking again with nothing
 * new would never find the summary it kept).
 */
export const NOTE_PREFIX = { summarize: "Summary by copilot:", catchup: "Catch-up by copilot:" } as const;
/** A conversation is summarized automatically only once it has at least this many messages. */
export const AUTO_SUMMARY_FROM = 4;

/** A source the text drew on: a knowledge record, as the teammate can open it. */
export type CopilotSource = { n: number; recordId: string; title: string; internal: boolean };

/**
 * One line of a copilot response (newline-delimited JSON):
 * - `text`: more of the answer, in order;
 * - `sources`: what it drew on (sent once, before the text, so citations can be shown at once);
 * - `done`: the end, with a caution to show the teammate, if any, and whether the text is a summary
 *   kept from before (nothing new since; it cost nothing);
 * - `withdrawn`: the text failed a check after it was written; the teammate is told why and
 *   can't insert it;
 * - `error`: it stopped; the reason, in Relay's words.
 */
export type CopilotEvent =
  | { type: "sources"; sources: CopilotSource[]; general: boolean }
  | { type: "text"; text: string }
  | { type: "done"; caution: string | null; cached?: boolean }
  | { type: "withdrawn"; reason: string }
  /** A customer's message in the teammate's language (K3); `same` when it needed no translation. */
  | { type: "translation"; partId: string; text: string; from: string | null; same: boolean; cached: boolean }
  | { type: "error"; code: string; message: string };

/** Why copilot can't be used, in the teammate's words; null when it can. */
export type CopilotAccess = {
  capabilities: Record<CopilotCapability, { on: boolean; why: string | null }>;
  /** A pause for the whole workspace (its budget reached, or an unpaid invoice). */
  paused: string | null;
};

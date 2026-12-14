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
} as const satisfies Record<string, { label: string; description: string }>;
export type CopilotCapability = keyof typeof COPILOT_CAPABILITIES;
export const CAPABILITY_IDS = Object.keys(COPILOT_CAPABILITIES) as CopilotCapability[];
export const isCapability = (v: unknown): v is CopilotCapability =>
  typeof v === "string" && Object.hasOwn(COPILOT_CAPABILITIES, v);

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
  | { type: "error"; code: string; message: string };

/** Why copilot can't be used, in the teammate's words; null when it can. */
export type CopilotAccess = {
  capabilities: Record<CopilotCapability, { on: boolean; why: string | null }>;
  /** A pause for the whole workspace (its budget reached, or an unpaid invoice). */
  paused: string | null;
};

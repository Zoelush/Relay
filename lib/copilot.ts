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
} as const satisfies Record<string, { label: string; description: string }>;
export type CopilotCapability = keyof typeof COPILOT_CAPABILITIES;
export const CAPABILITY_IDS = Object.keys(COPILOT_CAPABILITIES) as CopilotCapability[];
export const isCapability = (v: unknown): v is CopilotCapability =>
  typeof v === "string" && Object.hasOwn(COPILOT_CAPABILITIES, v);

/** The brief's latency budget: time from request to the first streamed text. */
export const FIRST_TEXT_BUDGET_MS = 800;
/** The longest question a teammate may ask. */
export const MAX_QUESTION = 1000;

/** A source the text drew on: a knowledge record, as the teammate can open it. */
export type CopilotSource = { n: number; recordId: string; title: string; internal: boolean };

/**
 * One line of a copilot response (newline-delimited JSON):
 * - `text`: more of the answer, in order;
 * - `sources`: what it drew on (sent once, before the text, so citations can be shown at once);
 * - `done`: the end, with whether nothing matched in the knowledge store (general help, said
 *   so), and a caution to show the teammate, if any;
 * - `withdrawn`: the text failed a check after it was written; the teammate is told why and
 *   can't insert it;
 * - `error`: it stopped; the reason, in Relay's words.
 */
export type CopilotEvent =
  | { type: "sources"; sources: CopilotSource[]; general: boolean }
  | { type: "text"; text: string }
  | { type: "done"; caution: string | null }
  | { type: "withdrawn"; reason: string }
  | { type: "error"; code: string; message: string };

/** Why copilot can't be used, in the teammate's words; null when it can. */
export type CopilotAccess = {
  capabilities: Record<CopilotCapability, { on: boolean; why: string | null }>;
  /** A pause for the whole workspace (its budget reached, or an unpaid invoice). */
  paused: string | null;
};

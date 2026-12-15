import Anthropic from "@anthropic-ai/sdk";
import { DomainError } from "./db";
import { claudeError, claudeFeatures, type ClaudeOptions, type Served } from "./ai-model";
import { ANSWER_TIMEOUT_MS, RELAY_AI, type KeySource } from "../lib/ai-providers";

/**
 * Copilot's model (phase 10 K1; docs/COPILOT_STEP1.md): free text for a teammate, streamed as it's
 * written. Zoe's `AnswerModel` returns one checked, structured reply for a customer; copilot's
 * writes prose the teammate reads and edits, so the first words arrive quickly (the brief's 800 ms)
 * and the composer never waits for them.
 *
 * - Claude streams, through Anthropic's SDK (no prefill, no temperature).
 * - A workspace's other providers (`server/ai-adapters.ts`) answer in one piece, through
 *   `safeRequest`: the text arrives as one chunk.
 * - The stand-in is deterministic and offline, for tests and the local relay without a key.
 *
 * What goes in is already redacted and is recorded by the caller (`server/copilot.ts`).
 */
export type CopilotPrompt = {
  system: string;
  user: string;
  maxTokens: number;
  /** For the stand-in only: what it writes from (never sent to a provider). */
  hint: StandInHint;
};
export type StandInHint = {
  capability: string;
  question: string;
  customer: string;
  passages: { n: number; title: string; text: string }[];
  /** Summaries and catch-up: the messages and notes read, oldest first. */
  turns?: { from: string; text: string }[];
  /** Writing help and translation (K3): the text, what to do to it, and the language to translate into. */
  text?: string;
  action?: string;
  to?: string;
  /** Titles and topics (K4): the topics to choose from, with their keywords; none when the topic isn't wanted. */
  topics?: { name: string; keywords: string[] }[];
};
export type CopilotWritten = { text: string; model: string; inputTokens: number; outputTokens: number };
export type CopilotModel = {
  model: string;
  provider?: string;
  keySource?: KeySource;
  /**
   * Writes the text, calling `onText` with each new piece in order, and resolves with all of it and
   * its tokens. Rejects with a `DomainError` in Relay's words, never the provider's.
   */
  write(prompt: CopilotPrompt, onText: (piece: string) => void, options?: { signal?: AbortSignal; served?: (s: Served) => void }): Promise<CopilotWritten>;
};

/** Copilot's text is short: a reply or an answer, never an essay. */
export const COPILOT_MAX_TOKENS = 1200;

/** Claude, streaming. Low effort and no extended thinking, so the first words come quickly. */
export function claudeCopilotModel(apiKey: string, options: ClaudeOptions = {}): CopilotModel {
  const model = options.model ?? RELAY_AI.answer;
  const keySource = options.keySource ?? "relay";
  // The address and credential are only what's given here, as for Zoe's models.
  const sdk = new Anthropic({
    apiKey,
    authToken: null,
    baseURL: options.baseURL ?? "https://api.anthropic.com",
    fetch: options.fetch,
    maxRetries: 0,
    timeout: options.timeoutMs ?? ANSWER_TIMEOUT_MS,
  });
  return {
    model,
    provider: "anthropic",
    keySource,
    async write(prompt, onText, o = {}) {
      const f = claudeFeatures(model);
      const stream = sdk.messages.stream(
        {
          model,
          max_tokens: prompt.maxTokens,
          system: prompt.system,
          messages: [{ role: "user", content: prompt.user }],
          ...(f.effort ? { output_config: { effort: "low" as const } } : {}),
        },
        { signal: o.signal },
      );
      stream.on("text", (piece) => onText(piece));
      let final;
      try {
        final = await stream.finalMessage();
      } catch (e) {
        throw claudeError(e, "copilot model");
      }
      if (final.stop_reason === "refusal") throw new DomainError("MODEL_REFUSED", "The copilot model declined to answer.", 502);
      o.served?.({ provider: "anthropic", model: final.model || model, keySource, failover: null });
      return {
        text: final.content.map((b) => (b.type === "text" ? b.text : "")).join(""),
        model: final.model || model,
        inputTokens: final.usage.input_tokens + (final.usage.cache_read_input_tokens ?? 0) + (final.usage.cache_creation_input_tokens ?? 0),
        outputTokens: final.usage.output_tokens,
      };
    },
  };
}

/** A rough count, for a provider that doesn't say (four characters a token). */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

/**
 * The stand-in: writes from the passages it was given, in pieces, citing them as [n]. With no
 * passages it says it's general help. Deterministic, offline, and quick to start.
 */
export function standInCopilotModel(o: { pieceDelayMs?: number } = {}): CopilotModel {
  const delay = o.pieceDelayMs ?? 15;
  const first = (text: string) => (text.replace(/\s+/g, " ").trim().match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text.slice(0, 200)).trim();
  return {
    model: "relay-stand-in-copilot",
    provider: "stand-in",
    keySource: "relay",
    async write(prompt, onText, opts = {}) {
      const h = prompt.hint;
      const top = h.passages[0];
      const greeting = h.customer ? `Hi ${h.customer.split(" ")[0]}, ` : "Hi, ";
      let text: string;
      const said = (t?: { text: string }) => (t ? `"${first(t.text).slice(0, 120)}"` : "nothing yet");
      const turns = h.turns ?? [];
      const fromCustomer = turns.filter((t) => t.from === "customer");
      const draft = (h.text ?? "").trim();
      if (h.capability === "compose")
        text =
          h.action === "shorter"
            ? first(draft)
            : h.action === "expand"
              ? `${draft} I'm happy to help with anything else you need.`
              : h.action === "friendlier"
                ? `Hi there! ${draft} Thanks so much for your patience.`
                : h.action === "formal"
                  ? `Dear customer, ${draft} Kind regards.`
                  : (draft.charAt(0).toUpperCase() + draft.slice(1)).replace(/\s+/g, " ").replace(/([^.!?])$/, "$1.");
      // A recognisable stand-in "translation": the target language's tag before the text.
      else if (h.capability === "translate") text = `(${h.to}) ${draft}`;
      // The title is the customer's first sentence; the topic, the first whose name or a keyword they used.
      else if (h.capability === "triage") {
        const asked = fromCustomer.map((t) => t.text.toLowerCase()).join("\n");
        const topic = (h.topics ?? []).find((t) => [t.name, ...t.keywords].some((k) => k && asked.includes(k.toLowerCase())));
        text = `Title: ${first(fromCustomer[0]?.text ?? "").replace(/[.!?]+$/, "").slice(0, 60) || "A question"}\nTopic: ${topic?.name ?? "none"}`;
      }
      else if (h.capability === "summarize")
        text = `- The customer asked ${said(fromCustomer[0])}\n- ${turns.length === 1 ? "1 message" : `${turns.length} messages and notes`} so far; the latest from the customer: ${said(fromCustomer.at(-1))}\n- Still open: a reply to the customer's latest message.`;
      else if (h.capability === "catchup")
        text = `- ${turns.length} new since you last looked.\n- The latest: ${said(turns.at(-1))}${turns.some((t) => t.from === "note") ? "\n- An internal note was added." : ""}`;
      else if (h.capability === "suggest")
        text = top
          ? `${greeting}thanks for getting in touch. ${first(top.text)} [${top.n}] Let me know if there's anything else I can help with.`
          : `${greeting}thanks for getting in touch. I'm looking into this and will come back to you shortly.`;
      else
        text = top
          ? `${first(top.text)} [${top.n}]${h.passages[1] ? ` ${first(h.passages[1].text)} [${h.passages[1].n}]` : ""}`
          : `Nothing in your knowledge matched "${h.question.slice(0, 80)}". In general, check the customer's details and the conversation so far before answering.`;
      const pieces = text.match(/\S+\s*/g) ?? [text];
      for (let i = 0; i < pieces.length; i++) {
        if (opts.signal?.aborted) throw new DomainError("COPILOT_STOPPED", "Copilot was stopped.", 499);
        onText(pieces[i]);
        if (delay && i < pieces.length - 1) await new Promise((r) => setTimeout(r, delay));
      }
      opts.served?.({ provider: "stand-in", model: "relay-stand-in-copilot", keySource: "relay", failover: null });
      return { text, model: "relay-stand-in-copilot", inputTokens: estimateTokens(prompt.system + prompt.user), outputTokens: estimateTokens(text) };
    },
  };
}

/** A model that always fails with a reason (no AI configured, or a key that can't be read). */
export function failingCopilotModel(reason: string, keySource: KeySource, provider?: string): CopilotModel {
  return {
    model: "unavailable",
    provider,
    keySource,
    write: async () => {
      throw new DomainError("MODEL_UNAVAILABLE", reason, 503);
    },
  };
}

/**
 * The primary, and the fallback only when the primary fails before writing anything: once text has
 * reached the teammate, a second model's would be a different answer spliced on, so the failure
 * stands.
 */
export function routedCopilot(primary: CopilotModel, fallback: CopilotModel | null): CopilotModel {
  if (!fallback) return primary;
  return {
    model: primary.model,
    provider: primary.provider,
    keySource: primary.keySource,
    async write(prompt, onText, o = {}) {
      let wrote = false;
      try {
        return await primary.write(
          prompt,
          (piece) => {
            wrote = true;
            onText(piece);
          },
          o,
        );
      } catch (e) {
        if (wrote || o.signal?.aborted) throw e;
        const why = `${primary.provider ?? "unknown"} ${primary.model}: ${e instanceof DomainError ? e.message : "it failed."}`.slice(0, 300);
        return await fallback.write(prompt, onText, { ...o, served: (s) => o.served?.({ ...s, failover: why }) });
      }
    },
  };
}

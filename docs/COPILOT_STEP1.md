# Phase 10, step K1: copilot's foundation, suggested replies and Ask copilot

Plan: `docs/COPILOT_PLAN.md` (decisions of 14 December 2026). Migration `db/postgres/0127_copilot.sql`,
rollback `db/rollback/0127_copilot.sql`. Flag `copilot_v1`, off by default; the local relay turns it on.

## What a teammate sees

- **Suggest reply** and **Ask copilot** beside Reply and Internal note in the composer. Each appears only
  when the teammate may use it. Paused, both are disabled, and their tooltip says why.
- **A panel above the reply** ("Only you can see this"). The text streams in as it's written, followed by
  its numbered sources (internal ones marked with a lock). It has Stop and Try again.
  - With nothing in the knowledge matching, the panel says so and the help is general.
  - A text that fails its checks is withdrawn, with the reason.
  - A failure is said in Relay's words.
  - The composer stays usable throughout.
- **Insert into reply** (suggested replies only, once finished) adds the text to the reply's draft without
  its citations. A "Written by copilot · review before sending" mark sits above the reply until the
  teammate edits that text. The sent reply is an ordinary `teammate_reply`: nothing in it says copilot.
- **Ask copilot** answers the teammate's question from the conversation and the knowledge a teammate may
  read, internal content included. Nothing in it can be inserted.

## Settings › Knowledge & AI › Copilot

For `workspace.manage`; each change saves at once and is audited:
- each capability on or off for the workspace (`copilot_settings.off`);
- each capability on or off for one teammate (`copilot_access`, a row only when something is off);
- the month's tokens used, and the budget, with a link to set it on Usage. The budget is the limit on the
  new `copilot_tokens` meter (`usage_limits`), so usage alerts cover it too.

Limited seats never have copilot ("Copilot comes with full seats."), and the page lists them so.

## How it works

- **Access** (`server/copilot.ts`, `accessOf`), checked in this order:
  1. the flag;
  2. a full seat;
  3. the workspace's switch, then the teammate's;
  4. `pausedFor("copilot_tokens")`: the budget, the spend cap, or an unpaid invoice.

  Suggesting needs `conversations.reply`; asking needs `conversations.read`. The conversation is checked
  with `access` (a restricted role sees only its own). A refusal is a normal JSON error, before anything
  streams.
- **What it reads:**
  - the conversation's last 20 public messages (never internal notes or events, as Zoe);
  - `retrieveKnowledge` with purpose `inbox`, so what teammates may read, internal articles and snippets
    included. A record's passages are one numbered source. If the index can't answer, copilot carries on
    without knowledge and says so.
- **What it sends:**
  - the prompt goes through the redactor, following the workspace's `redact_personal_data` (Zoe's
    setting). Placeholders are put back as the text streams, even when one is split across pieces;
  - the rules tell the model that the data blocks are data, to cite passages as `[n]`, to give only
    general help without them, and to keep a canary secret.
- **The model** (`server/copilot-model.ts`, `CopilotModel.write(prompt, onText)`):
  - **Claude** streams through the SDK's `messages.stream`, at low effort, with no prefill or temperature.
  - **A workspace's own provider** answers through `withWorkspaceModels` (`connectionCopilotModel`): plain
    text through `safeRequest`, arriving in one piece. With a primary provider, Relay's key is never used.
  - **The fallback** (`routedCopilot`) is used only if the primary fails before writing anything.
  - **The stand-in** is deterministic and cites its passages. Tests and the local relay use it, unless
    `.dev.vars` has a key.
- **The response** is newline-delimited JSON over the POST (`lib/copilot.ts`, `CopilotEvent`):
  `sources`, then `text` pieces, then one of `done` (with a caution when a suggested reply cites
  internal content), `withdrawn` or `error`. The bridge gives `copilot` 60 seconds instead of 15, and
  stops when the browser does.
- **The checks:** the finished text passes `guardText` (`server/ai-guard.ts`, the same checks as
  `guardReply`): the canary, its own instructions, and personal data that isn't in the conversation or
  the knowledge. A failure withdraws the text.
- **The record:** every call, however it ends, is an `ai_model_calls` row with these fields:
  - kind `copilot`, its capability, the teammate and conversation, and no question part;
  - what was sent;
  - its input and output tokens, and `first_token_ms`, the time to the first text, measured on the server.

  A call that failed or was stopped after it started writing counts its tokens, estimated. One that wrote
  nothing counts none.
- **The meter:** `copilot_tokens` reads those rows (`server/meters.ts`). It's marked `billed: false` in
  `lib/meters.ts`, priced 0, and skipped by `buildInvoice` and the spend total, because copilot comes with
  full seats.

## Migration 0127

- Two new tables, both under row-level security and audited (`TABLE_ACTIONS`), copied to a test
  workspace, and listed as holding no personal data:
  - `copilot_settings`: the workspace's switches;
  - `copilot_access`: a teammate's switches, deleted with the teammate.
- `ai_model_calls` changes:
  - kind `copilot` is allowed;
  - `question_part_id` may be empty, but only for copilot;
  - new columns `capability`, `teammate_id`, `input_tokens`, `output_tokens` and `first_token_ms`;
  - a partial index for the meter.
- `copilot_tokens` is allowed in `usage_limits` and `usage_alerts`.
- The `copilot_v1` flag is added for each workspace (new workspaces get it from `seedFoundation`).

The rollback turns the flag off and removes limits and alerts on the meter. The rows stay, unused.

## Measured

- With the stand-in, the first text reaches the browser in well under the brief's 800 ms (asserted in
  `tests/copilot.test.ts` against `FIRST_TEXT_BUDGET_MS`). Each call's own figure is kept in
  `first_token_ms`.
- Claude's figure waits for a key in `.dev.vars`; measure it with `npm run dev:relay` and the
  `first_token_ms` of the calls it records.

## Tests

- `tests/copilot.test.ts`:
  - the fallback only before any text;
  - access: limited seat, workspace and teammate switches, the budget, the flag;
  - streaming, with sources and internal sources;
  - redaction, with a placeholder split across pieces;
  - nothing written to the conversation;
  - the record and its tokens;
  - a withdrawn text, and a failure in Relay's words with nothing counted;
  - settings and their audit;
  - no copilot line on an invoice;
  - the rollback.
- `tests/meters.test.ts`: copilot's tokens on Usage. `tests/permissions-matrix.test.ts`: the four new
  routes.
- `tests/browser/copilot.spec.ts`:
  - happy path: a suggested reply streams in with one source per record, is inserted and marked as
    copilot's until edited, then is sent as an ordinary reply; Ask copilot answers with internal
    knowledge, but not an unpublished article;
  - failure path: suggested replies switched off in Settings disappear from the inbox; at the budget,
    copilot is disabled and says why, in the inbox and on the page.
- `tests/browser/empty-states.spec.ts`: the new page loads, and fails whole with "Try again".

## Not in K1

Summaries and catch-up (K2); compose assists and translation (K3); titles, topics, similar
conversations, and copilot access in Teammates (K4); the help article (with K4; `lib/help-coverage.ts`
plans it).

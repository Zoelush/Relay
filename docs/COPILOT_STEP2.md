# Phase 10, step K2: summaries and catch-up

Plan: `docs/COPILOT_PLAN.md` (decisions 11 to 13, asked 14 December 2026). Migration
`db/postgres/0128_copilot_summaries.sql`, rollback `db/rollback/0128_copilot_summaries.sql`. Behind
`copilot_v1`, as K1.

## What a teammate sees

- **Summarize**, beside Suggest reply and Ask copilot. The summary streams into the same panel ("Only you
  can see this"): what the customer wants, what's been tried or promised, what's still open, in at most
  five lines. It reads internal notes too (decision 12) and says when something came from one.
  - **Add as internal note** keeps it in the conversation as the teammate's own note ("Summary by
    copilot:" and the text).
  - Asked again before anything new is said, the same summary comes back at once, marked "Nothing has
    changed since this summary was written", and costs nothing.
- **Catch up (N new)** appears on opening a conversation when at least three messages or notes are new
  since this teammate last looked, not counting their own (decision 13). It says what changed, with the
  messages just before for context. It costs nothing until pressed. It too can be added as a note.
- **Copilot's own note** when a conversation is reassigned to someone else, or Zoe hands it over: an
  internal note headed "Summary by copilot · Team only", from "Copilot". Zoe's handover note stays as it
  was; copilot's comes after it (decision 11). It is never written:
  - when you take a conversation yourself;
  - when summaries are off for the workspace, or copilot is paused;
  - for a conversation of fewer than four messages (`AUTO_SUMMARY_FROM`);
  - twice for the same messages. A summary a teammate already asked for is used as it is, with no
    second call.
- **Settings › Copilot** lists the two new capabilities, "Summaries" and "Catch-up", with the same
  switches per workspace and per teammate. An automatic note follows only the workspace's switch: it's
  for the team, not one teammate.

## How it works

- **What's read** (`readConversation` in `server/copilot.ts`):
  - for a suggestion or an answer, public messages only, as in K1;
  - for a summary or catch-up, internal notes too. Never copilot's own notes (`data.copilotSummary`),
    nor a teammate's copy of copilot's text (a note starting with `NOTE_PREFIX`). A summary of a summary
    is noise, and a kept summary would never be current again.
  - Summaries and catch-up don't search the knowledge.
- **The kept summary** (`copilot_summaries`): one per conversation, for the last part it read
  (`through_seq`). Events (assignments, state changes) aren't read, so they don't make it out of date. A
  cached answer streams the kept text with `done.cached` and records no model call. It's stored with the
  workspace's redaction rules applied (`workspaceRedactor`), as any stored text.
- **Catch-up's position**: the `read` command now returns `previousSeq` (the last part this teammate had
  seen, null on their first look) and `newSince` (messages and notes after it, not their own). The inbox
  keeps them for the open conversation and sends `since` with the catch-up. Nothing new is a 409
  `NOTHING_NEW` before any model is asked.
- **The automatic summary**:
  1. `queueCopilotSummary` is called from `command`'s `assign` (when the teammate or team changes, unless
     you assign it to yourself) and from Zoe's handover, after her note.
  2. It queues the job `copilot.summary` (background lane) only with the flag on and summaries on for the
     workspace.
  3. `runCopilotSummary` checks the switch, `pausedFor`, the length and the kept summary again.
  4. It writes the note through `append` (author `system`/`copilot`, audience `internal`), and keeps the
     summary with the note's id.

  A failure is logged as a fingerprint and not retried, since each try would spend tokens. A withdrawn
  text writes nothing. Its call is recorded with no teammate: 0128 lets a `summarize` call have none.
- **Which replies copilot helped with** (decision 6, missing from K1): a reply sent after inserting a
  suggestion carries `copilot: { capability: "suggest", edited }` in its command. That's recorded in
  `copilot_uses` beside the part, never in its data, and only from a teammate. `edited` is whether the
  sent text differs from what was inserted.
- **One path for every call**: the streaming route and the job share `setUp` (models, retrieval,
  prompt) and `generate` (the model, the restorer, `guardText`, the `ai_model_calls` record).

## Migration 0128

- `copilot_summaries(workspace_id, conversation_id, through_seq, body, model, noted_part_id, created_at)`,
  under row-level security.
- `copilot_uses(workspace_id, part_id, conversation_id, teammate_id, capability, edited, created_at)`,
  under row-level security.
- `ai_model_calls_copilot_check`: a copilot call needs a capability, and a teammate unless it's a
  summary.

Both tables are in erasure's cascade (by conversation) and not copied to a test workspace. The rollback
fails queued `copilot.summary` jobs (the earlier code has no handler for them) and leaves the tables and
the looser check, which the earlier code never reads.

## Tests

- `tests/copilot-summaries.test.ts`:
  - a summary streamed from messages and notes, recorded with its teammate;
  - kept for the same messages, and not made out of date by a teammate's copy of it;
  - out of date after anything new;
  - suggestions still read no notes;
  - the read position and count; catch-up's prompt (new messages, earlier context); nothing new, and a
    bad position, refused;
  - another workspace refused;
  - assigning to yourself queues nothing; reassigning writes copilot's note, recorded with no teammate;
  - not written twice for the same messages; a teammate's kept summary used with no second call;
  - switched off: nothing queued and asking refused; a short conversation skipped;
  - a reply's copilot use recorded beside it, never in its data, and never from a customer;
  - the rollback.
- `tests/copilot.test.ts`: K1's checks, with the two new capabilities.
- `tests/browser/copilot-summaries.spec.ts`:
  - happy path: Summarize, added as a note, kept when asked again (one model call); catch-up offered
    with three new messages and saying what's new; reassigned to Grace, copilot's note appears live and
    nothing public carries it;
  - failure path: summaries off in Settings, there's no Summarize, and reassigning queues nothing and
    writes nothing.

## Not in K2

Compose assists and translation (K3); titles, topics, similar conversations, and copilot access in
Teammates (K4); the help article (with K4).

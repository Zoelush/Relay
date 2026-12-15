# Phase 10: the agent copilot

The brief is `docs/BUILD_PHASES.md` › "Phase 10 — Agent copilot", with the gap audit's additions:
translation tone and glossary, and copilot access per teammate. Phase 10 was skipped on 12 October
2026 and started on 14 December 2026. The copilot helps the teammate. It never talks to the
customer: everything it writes is a suggestion the teammate edits, and only the teammate's own
action sends anything.

## What it builds on

- **Knowledge:** `retrieveKnowledge` (`server/knowledge-index.ts`) with purpose `inbox`. It covers
  everything available in the inbox, internal content included, and decides access in PostgreSQL
  at query time.
- **Models:** `withWorkspaceModels` (phase 16 C9d), so a workspace's own provider answers when it
  has one. Every call goes through the answer's redactor (`server/ai-privacy.ts`), is recorded in
  `ai_model_calls`, and passes `guardReply` before anyone sees it.
- **Limits:** C9's meters, limits, usage alerts and `pausedFor`.
- **Zoe's topics** (A2b) for auto-topic, and the conversation's existing title.

## Decisions (asked, 14 December 2026)

1. **Four steps, one branch, one merge at the end.** K1 to K4 are built on
   `feature/copilot`, each with its own step doc, and merged once when all four are done.
2. **Copilot is included in full seats.** Managers switch it on or off per teammate, per
   capability, at no extra charge; only the workspace's token budget limits cost. Limited seats
   never get it (it isn't in `LIMITED_CAPABILITIES`). Nothing is added to the seat ledger or
   invoices.
3. **A reply is translated into an editable draft.** The teammate writes in their own language,
   the composer shows the translation in the customer's language as an editable draft, and only
   Send sends it. The customer gets the translation; the teammate's original is kept on the part,
   internal only.
4. **Topics are Zoe's existing topics.** Copilot suggests a title and one of the topics already
   defined for Zoe's escalation rules. A teammate can correct either, and each correction is
   recorded so reporting's topic model (R6, when it's built) can learn from them.

## Decisions taken in planning

5. **Streaming:** a copilot request is one POST whose response streams newline-delimited JSON
   (`{"t":"text"}` chunks, then `{"sources":…}` and `{"done":…}`). The bridge allows copilot
   routes 60 seconds instead of 15. A model port without streaming answers as one chunk. The
   composer is never blocked: a suggestion streams into a panel beside it, and is inserted only
   when the teammate chooses.
6. **Provenance:** copilot text inserted into the composer is marked as Copilot's until it is
   edited. A sent reply is a `teammate_reply` like any other, and its customer-facing data says
   nothing about copilot. Whether copilot helped is recorded on the part's internal data only.
7. **Cost:**
   - Every copilot call is recorded in `ai_model_calls`, the one log of what's sent to a model,
     extended with a `copilot` kind, token counts, the time to first token, the capability and
     the teammate. A copilot call needs no customer question.
   - A `copilot_tokens` meter reads those rows, as every meter reads its records. It has no unit
     price, because copilot is included (decision 2).
   - The monthly budget is that meter's limit (`usage_limits`), set in Settings › Usage and shown
     on the Copilot page, with C9c's usage alerts.
   - At the limit, or while an invoice is unpaid, `pausedFor` turns copilot off and the inbox says
     why. It never runs up a bill.
   - Summaries are cached by the conversation's last part, so asking twice costs nothing.
8. **With no knowledge**, a suggestion or answer says that nothing in the knowledge store matched
   and that it is general help, not the workspace's policy. It never states policy without a
   source.
9. **Speed:** time to first streamed chunk is measured server side and recorded on the call. The
   acceptance test holds it under 800 ms with the stand-in model. Against Claude, it waits for a
   key, as the evaluation baseline does.
10. **Flag:** `copilot_v1`, off by default, and on in the local relay.

## Decisions for K2 (asked, 14 December 2026)

11. **Zoe's handover keeps her own note.** When copilot's summaries are on and the budget allows,
    copilot adds its own written summary as a second internal note; Zoe's rule-built note never
    changes.
12. **Summaries and catch-up read internal notes** (through the same redactor), marked as internal
    in the prompt, because they are shown only to teammates. Suggested replies and Ask copilot keep
    reading public messages only.
13. **Catch-up is a button**, offered on opening a conversation with at least three new messages or
    notes since the teammate last looked. It costs tokens only when pressed.

## Decisions for K3 (asked, 14 December 2026)

14. **A teammate's language is a profile setting**, English until they change it. Translation goes to and
    from it.
15. **Inbound translation is per conversation**: the inbox offers "Translate this conversation" when the
    customer writes in another language. Once on (for that teammate), every customer message there is
    shown translated with the original alongside, new ones included. Tokens are spent only where it's on.
16. **Tone and glossary live on Settings › Copilot**: a Translation section with the tone (formal,
    informal, or as the customer writes) and glossary terms kept as they are or always translated a
    given way per language.

## Decisions for K4 (asked, 15 December 2026)

17. **Title and topic are set automatically, and correctable.** A background job sets them once the
    conversation reaches the team: when Zoe hands over, or at the first customer message when Zoe
    isn't answering. Both are marked as copilot's. A teammate's change to either is recorded as a
    correction. Copilot never overwrites a title a teammate set (`title_source='human'`) or topics a
    teammate chose. It costs one small call per conversation.
18. **Similar conversations are found by search, then reranked.** PostgreSQL full-text search finds
    candidates among resolved conversations the teammate may see (`scopeSql`). The existing
    `RerankPort` orders them by meaning. Nothing new is stored about customers outside PostgreSQL,
    so the rule that the vector store holds no customer data stands.
19. **Similar conversations are a copilot button.** "Similar conversations" beside the other buttons
    opens a list in the panel, each with its title and when it was resolved. It's searched only when
    asked.
20. **Settings › Teammates shows each teammate's copilot status**: all on, some off (named), limited
    seat, or off for the workspace. It links to Settings › Copilot, the one place the switches are.

## Steps

| Step | What it builds |
|---|---|
| **K1** | The foundation: streaming model calls and routes, the `copilot_v1` flag, Settings › AI › Copilot (switches per capability, per teammate, and the monthly budget), the `copilot_tokens` meter, its limit and alerts. Then **suggested reply** (grounded, sources shown, inserted as an editable draft) and **Ask copilot** (a side panel for questions, with sources, never touching the customer). |
| **K2** | **Summaries:** on demand, and automatically when a conversation is reassigned or handed over, written as an internal part so it persists, and cached. **Catch-up:** what changed since this teammate last looked at the conversation. |
| **K3** | **Compose assists** on selected text: expand, adjust tone, shorter, fix grammar. **Translation** both ways: a customer's message is shown translated with the original alongside and per-message quality feedback; a reply becomes a translated editable draft (decision 3). Translation tone and a workspace glossary. |
| **K4** | **Auto-title and auto-topic**, correctable, with corrections recorded (decision 4). **Similar past conversations:** resolved ones, found by meaning. **Copilot access** shown per teammate in Settings › Teammates. |

Each step ships the usual:
- a migration and rollback where needed;
- unit tests;
- an end-to-end happy path and failure path;
- `docs/COPILOT_STEP<n>.md`;
- the CHANGELOG, `docs/STATUS.md` and `CLAUDE.md`.

## Acceptance (from the brief)

- With the knowledge store empty, copilot gives general help and says so; it doesn't make up policy.
- No copilot output reaches a customer without a teammate's action.
- The first streamed token arrives within 800 ms.

## Progress

- **K1:** done locally (`docs/COPILOT_STEP1.md`).
- **K2:** done locally (`docs/COPILOT_STEP2.md`).
- **K3:** done locally (`docs/COPILOT_STEP3.md`).
- **K4:** done locally (`docs/COPILOT_STEP4.md`). The plan is complete.

# Phase 10, step K4: titles, topics, similar conversations and copilot per teammate

Plan: `docs/COPILOT_PLAN.md` (decisions 4 and 17 to 20, asked 15 December 2026). Migration
`db/postgres/0130_copilot_triage.sql`, rollback `db/rollback/0130_copilot_triage.sql`. Behind
`copilot_v1`, as K1. K4 completes the plan.

## What a teammate sees

- **A title and a topic by copilot.** When a conversation reaches the team, copilot gives it a short
  title and, if one fits, one of Zoe's topics (her never-handle topics, **Zoe › Escalation**). The
  conversation's header shows both, each marked **by copilot**, and the timeline records "Copilot
  renamed this to …" and "Copilot set topics: …" as internal events.
- **Correcting them.** The pencil beside the title renames the conversation (Enter or **Save title**;
  Escape or **Cancel renaming**); the **Topic** list chooses another of Zoe's topics or none. The mark
  goes, and copilot never replaces a title or topic a teammate chose. Each first correction of what
  copilot set is recorded.
- **Similar conversations**, a button beside the other copilot buttons, lists up to five resolved
  conversations like the open one, each with its title, when it was resolved, what the customer asked
  and the last reply. Selecting one opens it. It searches only when asked, and only conversations the
  teammate may see. If the reranker is unavailable, the list is the search's own order and says so.
- **Settings › Teammates** shows each teammate's copilot beside their seat: "Copilot: all on",
  "Copilot: Translation off" (the capabilities switched off for them or the workspace), "Copilot: not
  on a limited seat" or "Copilot: off for the workspace", linked to Settings › Copilot. Nothing is
  shown while the flag is off.
- **Settings › Copilot** has two new switches, **Titles and topics** and **Similar conversations**.
- The help article **The agent copilot** (Automation and AI) explains all of copilot, with three
  pictures (`copilot-ask`, `copilot-summary`, `copilot-settings`).

## How it works

- **When triage runs (decision 17).** `queueCopilotTriage(db, w, conversationId, reason)` queues the
  background job `copilot.triage` once per conversation: from a customer's start or reply ("arrived"),
  and from Zoe's handover ("handover"). It queues nothing when the flag or the capability is off, when
  the conversation already has a triage row, or when a job is already waiting. While Zoe is answering
  (`zoeTakes`), an "arrived" job does nothing (`skipped: "zoe"`); her handover queues it again.
- **What it sets.** `runCopilotTriage` checks the flag, the switch and `pausedFor("copilot_tokens")`,
  and skips internal, filed-away, merged and closed conversations (a closed one keeps no row, so the
  customer's next message queues it again; copilot's events would otherwise count as activity, which
  retention reads). It asks for a title only while
  `title_source` is still `generated`, and for a topic only while the conversation has none. With
  nothing to ask, it records a row and makes no call. The model answers two lines, `Title:` and
  `Topic:`; `parseTriage` cuts the title to `TITLE_MAX` (80) and keeps only a topic that is one of
  Zoe's. The title passes the workspace's redactor, is written with `title_source='copilot'`, and the
  topic as `topics = [topic]`. Both changes are `attribute_change` parts by the system author
  `copilot`, internal. What it set is kept in `copilot_triage`, one row per conversation, so it never
  runs twice.
- **Corrections.** The `title` and `topics` commands call `recordCopilotCorrection` when a teammate
  acts. If copilot's title or topic is still in place and the teammate changes it, a row goes into
  `copilot_corrections` with what was suggested, what it became, and who changed it. Later changes are
  the teammate's own and aren't recorded again. A title a teammate sets has `title_source='human'`.
- **Similar conversations (decision 18).** `findSimilarConversations` reads the open conversation's
  public text, takes its distinctive words (`searchTerms`: four letters or more, common words left
  out, up to 16), and searches `conversation_search_documents` with PostgreSQL's full text search. It
  searches only closed, unmerged conversations within the teammate's `scopeSql`, up to 20 candidates.
  Their text is redacted and reranked by the existing `RerankPort`. Results below `SIMILAR_MIN` (0.2)
  are dropped and the top `SIMILAR_LIMIT` (5) returned. Nothing is embedded and no vector is written:
  the vector store holds no customer data. A conversation with no public text is refused
  (`NOTHING_TO_COMPARE`, 409).
- **Access.** Triage and similar are capabilities in `COPILOT_CAPABILITIES`, so `accessOf` decides
  them like the others: flag, full seat, the workspace's and the teammate's switches, the budget.
  Triage is the workspace's, so its `ai_model_calls` row has no teammate (the check allows that for
  `summarize` and `triage` only). Each call counts towards `copilot_tokens`.
- **Routes.** `GET /v1/agent/copilot-triage?conversation=` returns the title's source, the triage row
  and Zoe's topic names. `GET /v1/agent/copilot-similar?conversation=` returns the list. Both are
  teammate routes in the route policy and are swept by the restricted-roles test.
- **Per teammate (decision 20).** `copilotStatusOf` adds `copilot` to each teammate in
  `listTeammates`, from the same switches `accessOf` reads.

## A fix it needed

The conversation's details reload for every new part, and their Companies, Tags and attributes
panels were keyed on that reload, so an edit in progress was thrown away whenever anything arrived.
Copilot's title and topic arrive seconds after a conversation does, which made that routine (the
full browser suite found it in `companies.spec.ts` under load). The panels are now keyed on the
customer and take reloaded data in with `useSynced` (`agent/use-synced.ts`). `companies.spec.ts`
checks that a reply arriving leaves the open company picker and its text alone.

Triage also skips a conversation that's closed before its job runs. Copilot's events count as
activity, and retention keeps a conversation by its last activity (`retention.spec.ts` found it).

## Migration 0130

- `copilot_triage(workspace_id, conversation_id, title, topic, model, created_at)`: one row per
  conversation, with what copilot set (null for what it left alone).
- `copilot_corrections(workspace_id, id, conversation_id, field, suggested, corrected, teammate_id,
  created_at)`: `field` is `title` or `topic`. It is indexed for a conversation and for a field over
  time, for reporting later.
- The `ai_model_calls` check now allows a copilot call with no teammate for `triage` as well as
  `summarize`.
- Both tables have row-level security. They are in the erasure cascade (by conversation) and not
  copied to a test workspace.
- The rollback fails any `copilot.triage` jobs still waiting and leaves the tables, which nothing else
  reads.

## Tests

- `tests/copilot-triage.test.ts`:
  - `parseTriage`: quotes, spacing, a topic matched regardless of case, a topic that isn't Zoe's, a
    long title, a reply with neither line;
  - queued once on arrival, never twice; the title and topic set with the prompt's topics; internal
    events by Copilot; the call recorded with no teammate;
  - nothing queued after it ran; the triage route, refused in another workspace;
  - corrections recorded once each, with what was suggested;
  - a teammate's title and topics kept, with no call when nothing is left to set;
  - skipped while Zoe answers, then set at her handover;
  - switched off;
  - similar: resolved conversations ranked, open ones and another workspace's left out, a weak match
    below the reranker's bar dropped, redacted text sent to the reranker, the search's order when the
    reranker fails, and refusals (another workspace, a limited seat, switched off);
  - Settings › Teammates' status: some off, limited, all on, and nothing while the flag is off;
  - the rollback.
- `tests/copilot.test.ts`: the new capabilities.
- `tests/browser/copilot-triage.spec.ts`:
  - **happy path:** a new conversation titled "My parcel never arrived" and given Shipping, both
    marked by copilot and in the timeline; renamed and moved to Billing, both corrections recorded;
    Similar conversations lists the resolved one with its last reply and opens it; Settings ›
    Teammates shows "Copilot: all on", linked;
  - **failure path:** a manager switches off titles and topics and similar conversations; a new
    conversation gets no job, no call, no mark and no topic, no Similar button shows, and Teammates
    names what's off.

## Not in the plan

Reports on corrections (the table is ready for them), and similar conversations by vectors, which
would need customer text in the vector store (decision 18 chose not to).

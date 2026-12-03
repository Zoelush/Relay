# Phase 17, S1: graceful degradation

Branch `feature/scale-degradation`. Plan: `docs/SCALE_PLAN.md` (decisions 1 to 4). Migration
`db/postgres/0118_degradation.sql`, rollback `db/rollback/0118_degradation.sql`.

Four parts of Relay can fail without taking the rest with them: the AI provider, live updates, Zoe's
vector store (with its reranker) and the analytical store. For each, this step decides what happens
and tests it.

## The AI provider down (decision 1)

**One failure.** A model call that throws hands the conversation to the team at once:
- It throws only after the workspace's fallback provider has failed too (`withWorkspaceModels`).
- There is no retry while the customer waits.
- `decide` records trigger `ai_unavailable` ("The AI provider was unavailable") and outcome
  `escalated`.
- The reply job hands over as for any escalation: her usual handover message (or the away message
  outside office hours), and an internal note saying why.

A reply the model gave that fails the reply check is still `failed`, as before. Only an unreachable
model is `ai_unavailable`.

**The breaker** (`server/ai-breaker.ts`, table `ai_breakers`, one row per workspace):
- **Opens:** after 3 failures within 5 minutes (`BREAKER`), for 5 minutes.
- **While open:** `claimModel` answers "open", so `runAiReply` tells `decide` the model is down
  (`modelDown`). The conversation is handed over without a model call, with the reason "...for a few
  minutes".
- **Once due:** one reply job claims the probe (`claimModel` answers "probe" and pushes
  `opened_until` on, so only one job probes). A success deletes the row and the breaker closes. A
  failure opens it again.
- **Success, normally:** a success deletes the row, so failures must come close together to open it.

Only the reply job touches the breaker. The Playground never writes: a failing model there just
shows `ai_unavailable`. Each workspace has its own breaker.

`ai_answers.degraded` lists what an answer did without:
- `model` when the model couldn't be reached;
- `vector_store` and `reranker` from retrieval (below).

## Live updates down (decision 2)

**The messenger** (`messenger/frame.tsx`):
- **When it starts:** after 10 seconds without a socket, while live updates are on and outside the
  Settings preview.
- **Every 5 seconds:** it fetches the conversation list and the open conversation's history, merging
  new parts by id.
- **The notice:** it shows *"Live updates paused, refreshing every few seconds"*
  (`livePaused`, in all eight languages; Brazilian Portuguese inherits Portuguese) as a quiet status
  line.
- **When the socket reconnects:** polling stops and the notice goes.

**The inbox** (`components/relay/postgres-inbox.tsx`):
- **When it starts:** after 10 seconds of "Connecting" or "Reconnecting".
- **Every 5 seconds:** it reloads the list (a view revision, so saved views refetch) and the open
  conversation's history, merged into its cache.
- **The notice:** the connection label reads *"Live updates paused, refreshing every few seconds"*.

## The vector store down (decision 3)

**Zoe's retrieval** (`server/ai-retrieval.ts`):
- **Embedder or vector store fails:** retrieval carries on with its keyword half and records
  `vector_store`.
- **Reranker fails:** the fused order stands and it records `reranker`.

The allowed set is still decided in PostgreSQL before ranking, so nothing outside what the customer
may see can come back.

**The AI index's own search** (`retrieveKnowledge` in `server/knowledge-index.ts`, behind "Try a
question" for Zoe and for the inbox) falls back to `keywordKnowledge`:
- full-text search over `knowledge_chunks` in each passage's own language (`relay_text_config`);
- the same access rules (`for_ai` and audience for Zoe, `for_inbox` for the inbox);
- the same limit of passages per record;
- marked `fallback: "keyword"`.

The inbox's conversation search is in PostgreSQL already and is unaffected.

## The analytical store down (decision 4)

`reportMetric`, `reportFlow` and `readReportingStatus` pass a store failure through `fromStore`:
- **What the reports say:** 503 `REPORTS_UNAVAILABLE`, *"Reports are unavailable right now. The
  inbox isn't affected; try again in a few minutes."*
- **Relay's own refusals** (an unknown metric, a bad period) pass through unchanged.
- **What it doesn't touch:** nothing in the inbox reads the store.

## Migration

`0118_degradation.sql` is additive:
- **`ai_breakers`:** a new table, with row-level security.
- **`ai_answers.degraded`:** `text[]`, default empty.

**Rollback:** drops both. Answers keep everything else.

**Registries:**
- `ai_breakers` is in erasure's `NO_PERSONAL_DATA` (counts and times, no person);
- it's in the test copy's `NOT_COPIED` as runtime state.

## Tests

- **`tests/degradation.test.ts`:** switchable parts on one workspace.
  - Everything up: answered, nothing degraded.
  - Vector store down: answered with `vector_store`. The AI index's search falls back to keywords
    and finds the record.
  - Reranker down: answered with `reranker`.
  - Model down: three conversations are handed over, one call each, with the internal note. The
    breaker opens, and the next is handed over with no call.
  - The probe: a successful probe closes the breaker; a failed one reopens it. A second workspace's
    breaker is untouched.
  - Analytical store unreachable: the three report calls are refused with 503 while the inbox
    starts, replies to and closes a conversation.
  - The rollback.
- **`tests/ai-agent.test.ts`:** the failing-model case now expects the `ai_unavailable` handover in
  place of `failed`.
- **`tests/browser/degradation.spec.ts`:**
  - *Happy path:* every WebSocket is refused in the browser.
    - The inbox shows the notice, and a conversation and a reply made through the API appear in its
      list and open conversation.
    - The customer's messenger shows the notice and receives the teammate's reply.
  - *Failure path:* the AI provider throws, and a customer asking Zoe sees her handover message at
    once, recorded as `escalated` / `ai_unavailable`.

## Left for later

- **Model calls (S2):** they aren't paced or lane-sorted; that's the next step.
- **The hosted part:** the realtime tier's own health and alerting belong to observability, which
  waits until asked.

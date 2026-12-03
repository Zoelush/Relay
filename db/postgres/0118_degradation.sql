-- Phase 17 S1 (docs/SCALE_STEP1.md, plan docs/SCALE_PLAN.md): graceful degradation. Additive.
--
-- Zoe's breaker, per workspace (decision 1): failed model calls in a window; after enough, she stops
-- calling the model until `opened_until`, handing new conversations straight to the team, then tries
-- one call. Written only by server/ai-breaker.ts, from the reply job (never the Playground).
CREATE TABLE ai_breakers (
 workspace_id text NOT NULL PRIMARY KEY, failures integer NOT NULL DEFAULT 0,
 window_started_at timestamptz NOT NULL DEFAULT now(), opened_until timestamptz,
 last_failure_at timestamptz, opened_count integer NOT NULL DEFAULT 0);
ALTER TABLE ai_breakers ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_breakers FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON ai_breakers USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));

-- What an answer did without (decisions 1 and 3): 'vector_store' and 'reranker' when retrieval fell
-- back, 'model' when the model couldn't be reached and she handed over.
ALTER TABLE ai_answers ADD COLUMN degraded text[] NOT NULL DEFAULT '{}';

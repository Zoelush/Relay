-- Phase 17 O1 (docs/OBSERVABILITY_PLAN.md, decision 1): a trace id on the records one customer action
-- leaves behind, so one conversation's trace is rebuilt from them. tenant() sets relay.trace_id in
-- each transaction, and each column defaults to it: nothing that writes these rows changes.
-- Each column is added without a default first, then given one: no table is rewritten, existing rows
-- read NULL, and only new rows take the default.
ALTER TABLE conversation_parts ADD COLUMN IF NOT EXISTS trace_id text;
ALTER TABLE conversation_parts ALTER COLUMN trace_id SET DEFAULT NULLIF(current_setting('relay.trace_id',true),'');
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS trace_id text;
ALTER TABLE jobs ALTER COLUMN trace_id SET DEFAULT NULLIF(current_setting('relay.trace_id',true),'');
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS trace_id text;
ALTER TABLE outbox ALTER COLUMN trace_id SET DEFAULT NULLIF(current_setting('relay.trace_id',true),'');
ALTER TABLE ai_model_calls ADD COLUMN IF NOT EXISTS trace_id text;
ALTER TABLE ai_model_calls ALTER COLUMN trace_id SET DEFAULT NULLIF(current_setting('relay.trace_id',true),'');
ALTER TABLE ai_connector_calls ADD COLUMN IF NOT EXISTS trace_id text;
ALTER TABLE ai_connector_calls ALTER COLUMN trace_id SET DEFAULT NULLIF(current_setting('relay.trace_id',true),'');
ALTER TABLE channel_deliveries ADD COLUMN IF NOT EXISTS trace_id text;
ALTER TABLE channel_deliveries ALTER COLUMN trace_id SET DEFAULT NULLIF(current_setting('relay.trace_id',true),'');
ALTER TABLE webhook_events ADD COLUMN IF NOT EXISTS trace_id text;
ALTER TABLE webhook_events ALTER COLUMN trace_id SET DEFAULT NULLIF(current_setting('relay.trace_id',true),'');
ALTER TABLE webhook_deliveries ADD COLUMN IF NOT EXISTS trace_id text;
ALTER TABLE webhook_deliveries ALTER COLUMN trace_id SET DEFAULT NULLIF(current_setting('relay.trace_id',true),'');
-- A model call's time and outcome (decision 4: provider, model, time, outcome). Earlier rows read NULL.
ALTER TABLE ai_model_calls ADD COLUMN IF NOT EXISTS duration_ms integer;
ALTER TABLE ai_model_calls ADD COLUMN IF NOT EXISTS outcome text CHECK (outcome IN ('ok','failed'));
-- When a job first started, so a trace shows how long it waited in its lane. Earlier rows read NULL.
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS started_at timestamptz;
-- Finding a trace's records. Partial on trace_id, so each starts empty: existing rows are NULL.
-- The short code a customer quotes (decision 3) is the trace id's first 8 characters.
CREATE INDEX IF NOT EXISTS conversation_parts_trace_code ON conversation_parts(workspace_id,left(trace_id,8)) WHERE trace_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS jobs_trace ON jobs(workspace_id,trace_id) WHERE trace_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS outbox_trace ON outbox(workspace_id,trace_id) WHERE trace_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS webhook_deliveries_trace ON webhook_deliveries(workspace_id,trace_id) WHERE trace_id IS NOT NULL;

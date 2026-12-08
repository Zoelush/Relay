-- Rollback for 0122_trace_ids: the earlier code never reads or writes these columns, so they go with their indexes.
DROP INDEX IF EXISTS webhook_deliveries_trace;
DROP INDEX IF EXISTS outbox_trace;
DROP INDEX IF EXISTS jobs_trace;
DROP INDEX IF EXISTS conversation_parts_trace_code;
ALTER TABLE jobs DROP COLUMN IF EXISTS started_at;
ALTER TABLE ai_model_calls DROP COLUMN IF EXISTS outcome;
ALTER TABLE ai_model_calls DROP COLUMN IF EXISTS duration_ms;
ALTER TABLE webhook_deliveries DROP COLUMN IF EXISTS trace_id;
ALTER TABLE webhook_events DROP COLUMN IF EXISTS trace_id;
ALTER TABLE channel_deliveries DROP COLUMN IF EXISTS trace_id;
ALTER TABLE ai_connector_calls DROP COLUMN IF EXISTS trace_id;
ALTER TABLE ai_model_calls DROP COLUMN IF EXISTS trace_id;
ALTER TABLE outbox DROP COLUMN IF EXISTS trace_id;
ALTER TABLE jobs DROP COLUMN IF EXISTS trace_id;
ALTER TABLE conversation_parts DROP COLUMN IF EXISTS trace_id;

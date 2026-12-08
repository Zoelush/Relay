-- Phase 17 S3b (docs/SCALE_STEP4.md, decision 20 of docs/SCALE_PLAN.md): the sweep removes outbox rows
-- published more than seven days ago (pruneOutbox, server/outbox.ts). This index finds them oldest first
-- without reading the rows still pending or the week being kept. Additive, safe to apply live; on a large
-- outbox build it CONCURRENTLY by hand first and this finds it.
CREATE INDEX IF NOT EXISTS outbox_published ON outbox(workspace_id,published_at) WHERE published_at IS NOT NULL;

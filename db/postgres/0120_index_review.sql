-- Phase 17 S3a's index review (docs/SCALE.md, docs/SCALE_STEP3.md). Each index here was measured on
-- the acceptance-size workspace, before and after (npm run index:review): a person's erasure took
-- 2,325 ms before and 1,832 ms after, and the workload's reads were unchanged.
-- Search documents by their conversation: erasure deletes a person's conversations' documents (108 ms
-- before), and deleting a conversation checks its documents through the foreign key (50 ms each
-- before). Only the part (the primary key) and the words (GIN) were indexed.
CREATE INDEX IF NOT EXISTS conversation_search_by_conversation ON conversation_search_documents(workspace_id,conversation_id);
-- View membership by conversation (the primary key leads with the view's set): erasure (30 ms before),
-- and the foreign key's check when a conversation is deleted.
CREATE INDEX IF NOT EXISTS inbox_filter_by_conversation ON inbox_filter_members(workspace_id,conversation_id);
-- A person's snapshots: erasure finds them by contact (27 ms before).
CREATE INDEX IF NOT EXISTS conversation_snapshots_by_contact ON conversation_snapshots(workspace_id,contact_id);

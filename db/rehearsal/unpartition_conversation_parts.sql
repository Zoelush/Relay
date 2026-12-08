-- The way back from partition_conversation_parts.sql (docs/RUNBOOK.md, "Switching conversation parts to
-- partitions"). NOT a migration. One transaction, with conversation_parts locked throughout: the parts
-- written since the switch are copied back into the old table, the parts deleted since are deleted
-- there, the names go back, and the partitioned table is kept as conversation_parts_hashed until it's
-- clear nothing is missing. Longer than the switch's pause (it compares the tables), and only for a
-- switch gone wrong.

-- phase: back
LOCK TABLE conversation_parts IN ACCESS EXCLUSIVE MODE;
-- What was written or deleted since the switch, without raising webhooks again. The old table's
-- immutability is paused for this transaction only (never relay.erasure, which is erase's alone).
ALTER TABLE conversation_parts_unpartitioned DISABLE TRIGGER webhook_part;
ALTER TABLE conversation_parts_unpartitioned DISABLE TRIGGER immutable_parts;
INSERT INTO conversation_parts_unpartitioned SELECT p.* FROM conversation_parts p ON CONFLICT DO NOTHING;
DELETE FROM conversation_parts_unpartitioned u WHERE NOT EXISTS (SELECT 1 FROM conversation_parts p WHERE p.workspace_id = u.workspace_id AND p.id = u.id);
ALTER TABLE conversation_parts_unpartitioned ENABLE TRIGGER webhook_part;
ALTER TABLE conversation_parts_unpartitioned ENABLE TRIGGER immutable_parts;
-- The other tables' keys go back to the old table (checked at once: it now holds every part).
ALTER TABLE conversation_part_delivery_events DROP CONSTRAINT conversation_part_delivery_events_workspace_id_part_id_fkey;
ALTER TABLE conversation_search_documents DROP CONSTRAINT conversation_search_documents_workspace_id_part_id_fkey;
ALTER TABLE conversation_part_images DROP CONSTRAINT conversation_part_images_workspace_id_part_id_fkey;
ALTER TABLE conversation_mentions DROP CONSTRAINT conversation_mentions_workspace_id_part_id_fkey;
ALTER TABLE notifications DROP CONSTRAINT notifications_workspace_id_part_id_fkey;
ALTER TABLE ai_answers DROP CONSTRAINT ai_answers_workspace_id_question_part_id_fkey;
ALTER TABLE ai_answers DROP CONSTRAINT ai_answers_workspace_id_reply_part_id_fkey;
ALTER TABLE part_links DROP CONSTRAINT part_links_workspace_id_part_id_fkey;
ALTER TABLE conversation_parts DROP CONSTRAINT conversation_parts_workspace_id_supersedes_id_fkey;
ALTER TABLE conversation_parts RENAME TO conversation_parts_hashed;
ALTER INDEX conversation_parts_pkey RENAME TO conversation_parts_hashed_pkey;
ALTER INDEX conversation_parts_workspace_id_conversation_id_seq_key RENAME TO conversation_parts_hashed_seq_key;
ALTER INDEX parts_timeline RENAME TO parts_timeline_hashed;
ALTER INDEX part_superseding RENAME TO part_superseding_hashed;
ALTER INDEX conversation_parts_trace_code RENAME TO conversation_parts_trace_code_hashed;
-- The partitioned table, kept for now, keeps no keys either (they would stop erasure).
ALTER TABLE conversation_parts_hashed DROP CONSTRAINT conversation_parts_workspace_id_conversation_id_fkey;
-- Nothing reaches the partitioned table while it waits to be dropped.
DROP TRIGGER webhook_part ON conversation_parts_hashed;
DROP TRIGGER immutable_parts ON conversation_parts_hashed;
REVOKE ALL ON conversation_parts_hashed FROM PUBLIC;
DO $$ DECLARE g record; BEGIN
  FOR g IN SELECT DISTINCT grantee FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name = 'conversation_parts_hashed' AND grantee <> current_user LOOP
    EXECUTE format('REVOKE ALL ON conversation_parts_hashed FROM %I', g.grantee);
  END LOOP;
END $$;
ALTER TABLE conversation_parts_unpartitioned RENAME TO conversation_parts;
ALTER INDEX conversation_parts_unpartitioned_pkey RENAME TO conversation_parts_pkey;
ALTER INDEX conversation_parts_unpartitioned_seq_key RENAME TO conversation_parts_workspace_id_conversation_id_seq_key;
ALTER INDEX parts_timeline_unpartitioned RENAME TO parts_timeline;
ALTER INDEX part_superseding_unpartitioned RENAME TO part_superseding;
ALTER INDEX conversation_parts_trace_code_unpartitioned RENAME TO conversation_parts_trace_code;
ALTER TABLE conversation_parts ADD CONSTRAINT conversation_parts_workspace_id_conversation_id_fkey FOREIGN KEY (workspace_id, conversation_id) REFERENCES conversations(workspace_id, id);
ALTER TABLE conversation_parts ADD CONSTRAINT conversation_parts_workspace_id_supersedes_id_fkey FOREIGN KEY (workspace_id, supersedes_id) REFERENCES conversation_parts(workspace_id, id);
ALTER TABLE conversation_part_delivery_events ADD CONSTRAINT conversation_part_delivery_events_workspace_id_part_id_fkey FOREIGN KEY (workspace_id, part_id) REFERENCES conversation_parts(workspace_id, id);
ALTER TABLE conversation_search_documents ADD CONSTRAINT conversation_search_documents_workspace_id_part_id_fkey FOREIGN KEY (workspace_id, part_id) REFERENCES conversation_parts(workspace_id, id);
ALTER TABLE conversation_part_images ADD CONSTRAINT conversation_part_images_workspace_id_part_id_fkey FOREIGN KEY (workspace_id, part_id) REFERENCES conversation_parts(workspace_id, id);
ALTER TABLE conversation_mentions ADD CONSTRAINT conversation_mentions_workspace_id_part_id_fkey FOREIGN KEY (workspace_id, part_id) REFERENCES conversation_parts(workspace_id, id);
ALTER TABLE notifications ADD CONSTRAINT notifications_workspace_id_part_id_fkey FOREIGN KEY (workspace_id, part_id) REFERENCES conversation_parts(workspace_id, id);
ALTER TABLE ai_answers ADD CONSTRAINT ai_answers_workspace_id_question_part_id_fkey FOREIGN KEY (workspace_id, question_part_id) REFERENCES conversation_parts(workspace_id, id);
ALTER TABLE ai_answers ADD CONSTRAINT ai_answers_workspace_id_reply_part_id_fkey FOREIGN KEY (workspace_id, reply_part_id) REFERENCES conversation_parts(workspace_id, id);
ALTER TABLE part_links ADD CONSTRAINT part_links_workspace_id_part_id_fkey FOREIGN KEY (workspace_id, part_id) REFERENCES conversation_parts(workspace_id, id);

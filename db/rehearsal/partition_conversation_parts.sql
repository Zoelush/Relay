-- Phase 17 S3b's partitioning rehearsal (docs/SCALE_STEP4.md, decision 19 of docs/SCALE_PLAN.md; the
-- procedure is docs/RUNBOOK.md, "Switching conversation parts to partitions"). NOT a migration: nothing
-- applies it on deploy. It turns conversation_parts into 16 hash partitions by workspace_id, keeping every
-- name the code and the other tables use, and keeps the old table as conversation_parts_unpartitioned
-- for the way back (unpartition_conversation_parts.sql).
--
-- Run as the schema's owner, phase by phase (each "-- phase:" block is one transaction; npm run
-- index:review with REVIEW_CHANGE times each). Hold erasure and retention jobs while it runs: they are the
-- only deleters of parts, and a part deleted during the copy would otherwise survive it.

-- phase: copy (no lock beyond row locks: writes go on, mirrored into the new table)
CREATE TABLE conversation_parts_hashed (LIKE conversation_parts INCLUDING DEFAULTS INCLUDING CONSTRAINTS) PARTITION BY HASH (workspace_id);
DO $$ BEGIN
  FOR i IN 0..15 LOOP
    EXECUTE format('CREATE TABLE conversation_parts_h%s PARTITION OF conversation_parts_hashed FOR VALUES WITH (MODULUS 16, REMAINDER %s)', lpad(i::text, 2, '0'), i);
  END LOOP;
END $$;
-- Every index before the rows, so the copy and the mirror keep them (an index built afterwards on a
-- partitioned table would hold the mirror's writes, and so the product's, until it finished).
ALTER TABLE conversation_parts_hashed ADD CONSTRAINT conversation_parts_hashed_pkey PRIMARY KEY (workspace_id, id);
ALTER TABLE conversation_parts_hashed ADD CONSTRAINT conversation_parts_hashed_seq_key UNIQUE (workspace_id, conversation_id, seq);
CREATE INDEX parts_timeline_hashed ON conversation_parts_hashed(workspace_id, conversation_id, seq);
CREATE INDEX part_superseding_hashed ON conversation_parts_hashed(workspace_id, supersedes_id) WHERE supersedes_id IS NOT NULL;
-- Phase 17 O1 (migration 0122): the short code a customer quotes.
CREATE INDEX conversation_parts_trace_code_hashed ON conversation_parts_hashed(workspace_id, left(trace_id, 8)) WHERE trace_id IS NOT NULL;
-- The way to the conversation, checked as each row arrives (PostgreSQL 17 can't add it NOT VALID on a
-- partitioned table, and validating it later would hold writes for the whole scan).
ALTER TABLE conversation_parts_hashed ADD CONSTRAINT conversation_parts_hashed_conversation_fkey FOREIGN KEY (workspace_id, conversation_id) REFERENCES conversations(workspace_id, id);
-- The mirror: what the product writes from now on reaches the new table in the same transaction. It is
-- the owner's (the runtime role has no rights on the new table yet).
CREATE FUNCTION mirror_conversation_parts() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM conversation_parts_hashed WHERE workspace_id = OLD.workspace_id AND id = OLD.id;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN DELETE FROM conversation_parts_hashed WHERE workspace_id = OLD.workspace_id AND id = OLD.id; END IF;
  INSERT INTO conversation_parts_hashed SELECT NEW.* ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER conversation_parts_mirror AFTER INSERT OR UPDATE OR DELETE ON conversation_parts FOR EACH ROW EXECUTE FUNCTION mirror_conversation_parts();

-- phase: fill
-- One statement: the conversation key's checks run at its end, so order doesn't matter. Rows the mirror
-- already wrote are skipped.
INSERT INTO conversation_parts_hashed SELECT * FROM conversation_parts ON CONFLICT DO NOTHING;

-- phase: swap (the write pause: conversation_parts is locked until this commits)
LOCK TABLE conversation_parts IN ACCESS EXCLUSIVE MODE;
DROP TRIGGER conversation_parts_mirror ON conversation_parts;
DROP FUNCTION mirror_conversation_parts();
DO $$ DECLARE a bigint; b bigint; BEGIN
  SELECT count(*) INTO a FROM conversation_parts;
  SELECT count(*) INTO b FROM conversation_parts_hashed;
  IF a <> b THEN RAISE EXCEPTION 'partition rehearsal: % parts, % copied', a, b; END IF;
END $$;
-- The other tables' keys leave the old table.
ALTER TABLE conversation_part_delivery_events DROP CONSTRAINT conversation_part_delivery_events_workspace_id_part_id_fkey;
ALTER TABLE conversation_search_documents DROP CONSTRAINT conversation_search_documents_workspace_id_part_id_fkey;
ALTER TABLE conversation_part_images DROP CONSTRAINT conversation_part_images_workspace_id_part_id_fkey;
ALTER TABLE conversation_mentions DROP CONSTRAINT conversation_mentions_workspace_id_part_id_fkey;
ALTER TABLE notifications DROP CONSTRAINT notifications_workspace_id_part_id_fkey;
ALTER TABLE ai_answers DROP CONSTRAINT ai_answers_workspace_id_question_part_id_fkey;
ALTER TABLE ai_answers DROP CONSTRAINT ai_answers_workspace_id_reply_part_id_fkey;
ALTER TABLE part_links DROP CONSTRAINT part_links_workspace_id_part_id_fkey;
-- The old table steps aside with its rows, for the way back. It keeps no keys: it's a frozen copy, and a
-- key to conversations would stop erasure deleting a conversation whose old rows it still holds.
ALTER TABLE conversation_parts DROP CONSTRAINT conversation_parts_workspace_id_supersedes_id_fkey;
ALTER TABLE conversation_parts DROP CONSTRAINT conversation_parts_workspace_id_conversation_id_fkey;
ALTER TABLE conversation_parts RENAME TO conversation_parts_unpartitioned;
ALTER INDEX conversation_parts_pkey RENAME TO conversation_parts_unpartitioned_pkey;
ALTER INDEX conversation_parts_workspace_id_conversation_id_seq_key RENAME TO conversation_parts_unpartitioned_seq_key;
ALTER INDEX parts_timeline RENAME TO parts_timeline_unpartitioned;
ALTER INDEX part_superseding RENAME TO part_superseding_unpartitioned;
ALTER INDEX conversation_parts_trace_code RENAME TO conversation_parts_trace_code_unpartitioned;
-- The partitioned table takes every name.
ALTER TABLE conversation_parts_hashed RENAME TO conversation_parts;
ALTER INDEX conversation_parts_hashed_pkey RENAME TO conversation_parts_pkey;
ALTER INDEX conversation_parts_hashed_seq_key RENAME TO conversation_parts_workspace_id_conversation_id_seq_key;
ALTER INDEX parts_timeline_hashed RENAME TO parts_timeline;
ALTER INDEX part_superseding_hashed RENAME TO part_superseding;
ALTER INDEX conversation_parts_trace_code_hashed RENAME TO conversation_parts_trace_code;
ALTER TABLE conversation_parts RENAME CONSTRAINT conversation_parts_hashed_conversation_fkey TO conversation_parts_workspace_id_conversation_id_fkey;
-- An edit's key to the part it supersedes, checked now (a short scan of the few edits, by its index).
ALTER TABLE conversation_parts ADD CONSTRAINT conversation_parts_workspace_id_supersedes_id_fkey FOREIGN KEY (workspace_id, supersedes_id) REFERENCES conversation_parts(workspace_id, id);
-- The other tables' keys, to the partitioned table: checked for new rows at once, for old rows in the
-- next phase without holding writes.
ALTER TABLE conversation_part_delivery_events ADD CONSTRAINT conversation_part_delivery_events_workspace_id_part_id_fkey FOREIGN KEY (workspace_id, part_id) REFERENCES conversation_parts(workspace_id, id) NOT VALID;
ALTER TABLE conversation_search_documents ADD CONSTRAINT conversation_search_documents_workspace_id_part_id_fkey FOREIGN KEY (workspace_id, part_id) REFERENCES conversation_parts(workspace_id, id) NOT VALID;
ALTER TABLE conversation_part_images ADD CONSTRAINT conversation_part_images_workspace_id_part_id_fkey FOREIGN KEY (workspace_id, part_id) REFERENCES conversation_parts(workspace_id, id) NOT VALID;
ALTER TABLE conversation_mentions ADD CONSTRAINT conversation_mentions_workspace_id_part_id_fkey FOREIGN KEY (workspace_id, part_id) REFERENCES conversation_parts(workspace_id, id) NOT VALID;
ALTER TABLE notifications ADD CONSTRAINT notifications_workspace_id_part_id_fkey FOREIGN KEY (workspace_id, part_id) REFERENCES conversation_parts(workspace_id, id) NOT VALID;
ALTER TABLE ai_answers ADD CONSTRAINT ai_answers_workspace_id_question_part_id_fkey FOREIGN KEY (workspace_id, question_part_id) REFERENCES conversation_parts(workspace_id, id) NOT VALID;
ALTER TABLE ai_answers ADD CONSTRAINT ai_answers_workspace_id_reply_part_id_fkey FOREIGN KEY (workspace_id, reply_part_id) REFERENCES conversation_parts(workspace_id, id) NOT VALID;
ALTER TABLE part_links ADD CONSTRAINT part_links_workspace_id_part_id_fkey FOREIGN KEY (workspace_id, part_id) REFERENCES conversation_parts(workspace_id, id) NOT VALID;
-- Parts stay immutable, and a new part still raises its webhook.
CREATE TRIGGER immutable_parts BEFORE DELETE OR UPDATE ON conversation_parts FOR EACH ROW EXECUTE FUNCTION reject_part_mutation();
CREATE TRIGGER webhook_part AFTER INSERT ON conversation_parts FOR EACH ROW EXECUTE FUNCTION webhook_part();
-- Row-level security on the table and on each partition (a partition read directly would otherwise
-- skip the table's policy), and the old table's grants on the table only: the runtime role reaches the
-- partitions only through it.
DO $$ DECLARE t text; g record; BEGIN
  FOR t IN SELECT 'conversation_parts' UNION ALL SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'conversation_parts'::regclass LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant ON %I USING (workspace_id = current_setting('relay.workspace_id', true)) WITH CHECK (workspace_id = current_setting('relay.workspace_id', true))$p$, t);
  END LOOP;
  FOR g IN SELECT grantee, privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name = 'conversation_parts_unpartitioned' AND grantee <> current_user LOOP
    EXECUTE format('GRANT %s ON conversation_parts TO %I', g.privilege_type, g.grantee);
  END LOOP;
END $$;

-- phase: validate (no write pause: validating takes a lock that lets writes go on)
ALTER TABLE conversation_part_delivery_events VALIDATE CONSTRAINT conversation_part_delivery_events_workspace_id_part_id_fkey;
ALTER TABLE conversation_search_documents VALIDATE CONSTRAINT conversation_search_documents_workspace_id_part_id_fkey;
ALTER TABLE conversation_part_images VALIDATE CONSTRAINT conversation_part_images_workspace_id_part_id_fkey;
ALTER TABLE conversation_mentions VALIDATE CONSTRAINT conversation_mentions_workspace_id_part_id_fkey;
ALTER TABLE notifications VALIDATE CONSTRAINT notifications_workspace_id_part_id_fkey;
ALTER TABLE ai_answers VALIDATE CONSTRAINT ai_answers_workspace_id_question_part_id_fkey;
ALTER TABLE ai_answers VALIDATE CONSTRAINT ai_answers_workspace_id_reply_part_id_fkey;
ALTER TABLE part_links VALIDATE CONSTRAINT part_links_workspace_id_part_id_fkey;
ANALYZE conversation_parts;

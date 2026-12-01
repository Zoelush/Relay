-- Rollback for 0112_blocked_contacts: the earlier code doesn't know blocking, so blocked people can
-- write again, and conversations filed away become ordinary closed ones (their parts are all kept).
-- The webhook functions go back to 0078's, which don't read the column.
CREATE OR REPLACE FUNCTION webhook_conversation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.visibility='customer' THEN PERFORM webhook_emit(NEW.workspace_id,'conversation.created','conversation',NEW.id,'{}'); END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION webhook_part() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE t text; BEGIN
 t := CASE
  WHEN NEW.kind='customer_message' THEN 'conversation.customer_replied'
  WHEN NEW.kind='teammate_reply' AND NEW.audience='public' THEN 'conversation.teammate_replied'
  WHEN NEW.kind='assignment_change' THEN 'conversation.assigned'
  WHEN NEW.kind='state_change' AND NEW.data->>'to'='closed' THEN 'conversation.closed'
  WHEN NEW.kind='rating' THEN 'conversation.rated'
  WHEN NEW.kind='tag_change' AND NEW.data->>'action'='tag_add' THEN 'conversation.tagged'
  WHEN NEW.kind='ai_reply' AND COALESCE((NEW.data->>'handover')::boolean,false) THEN 'ai_agent.escalated'
  WHEN NEW.kind='system_event' AND NEW.data->>'event'='sla_breached' THEN 'sla.breached'
  ELSE NULL END;
 IF t IS NOT NULL THEN
  PERFORM webhook_emit(NEW.workspace_id,t,'conversation',NEW.conversation_id,jsonb_build_object('part_id',NEW.id,'tag_id',NEW.data->>'tagId','metric',NEW.data->>'metric'));
 END IF;
 RETURN NEW;
END $$;
ALTER TABLE conversations DROP COLUMN filed_away_at;
ALTER TABLE contacts DROP COLUMN blocked_by, DROP COLUMN blocked_at;

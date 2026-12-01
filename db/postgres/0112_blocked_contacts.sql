-- Finishing phase 01, P4a (docs/PEOPLE_STEP7.md): blocked contacts. Additive.
--
-- A blocked person can't send through the messenger or the portal. What they send on another
-- channel is kept, in a conversation filed away: closed, and starting nothing (no workflow, Zoe,
-- SLA, routing or unread). Blocking and unblocking are in the audit log, and unblocking loses
-- nothing.
ALTER TABLE contacts ADD COLUMN blocked_at timestamptz, ADD COLUMN blocked_by text;
ALTER TABLE conversations ADD COLUMN filed_away_at timestamptz;

-- Webhooks (0078) say nothing of a filed-away conversation: it isn't announced, nor are its parts.
CREATE OR REPLACE FUNCTION webhook_conversation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 IF NEW.visibility='customer' AND NEW.filed_away_at IS NULL THEN PERFORM webhook_emit(NEW.workspace_id,'conversation.created','conversation',NEW.id,'{}'); END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION webhook_part() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE t text; BEGIN
 IF EXISTS (SELECT 1 FROM conversations c WHERE c.workspace_id=NEW.workspace_id AND c.id=NEW.conversation_id AND c.filed_away_at IS NOT NULL) THEN RETURN NEW; END IF;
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

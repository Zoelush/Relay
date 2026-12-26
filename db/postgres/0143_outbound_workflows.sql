-- Outbound's links to workflows (phase 13, step O9b, docs/OUTBOUND_STEP16.md), behind
-- `outbound_workflows_v1` (with `workflows_v1`, `outbound_v1` and `segments_v1`). Additive.

-- The message a workflow owns, so a conversation it starts is counted and limited as outbound.
ALTER TABLE outbound_messages ADD COLUMN workflow_id text;
CREATE UNIQUE INDEX outbound_messages_workflow ON outbound_messages(workspace_id,workflow_id) WHERE workflow_id IS NOT NULL;

-- Who a run that didn't start was for, when they have no conversation to show it in.
ALTER TABLE workflow_runs ADD COLUMN contact_id text;
CREATE UNIQUE INDEX workflow_runs_not_started ON workflow_runs(workspace_id,workflow_id,contact_id,trigger_key) WHERE contact_id IS NOT NULL;

-- The segment a live workflow is watching. Null until its first look, which starts nothing.
ALTER TABLE workflows ADD COLUMN watch_segment text;

-- Relay's own bookkeeping is nobody's change, so it stays out of the audit log: that column, and a
-- workflow's own message (publishing the workflow is what is recorded).
DROP TRIGGER audit ON workflows;
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE ON workflows FOR EACH ROW EXECUTE FUNCTION audit_row('workflow','workflow','id','name','draft,layout,schedule_next_at,watch_segment');
DROP TRIGGER audit ON outbound_messages;
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON outbound_messages FOR EACH ROW WHEN (NEW.workflow_id IS NULL) EXECUTE FUNCTION audit_row('outbound','outbound','id','title','draft');
CREATE TRIGGER audit_deleted AFTER DELETE ON outbound_messages FOR EACH ROW WHEN (OLD.workflow_id IS NULL) EXECUTE FUNCTION audit_row('outbound','outbound','id','title','draft');

-- Who was in each watched segment at the last look, and the rules they were judged by. When the
-- rules change, who is in it is taken again and nobody has joined or left.
CREATE TABLE segment_watches (
 workspace_id text NOT NULL, segment_id text NOT NULL, definition jsonb NOT NULL, checked_at timestamptz NOT NULL,
 PRIMARY KEY(workspace_id,segment_id));
CREATE TABLE segment_watch_members (
 workspace_id text NOT NULL, segment_id text NOT NULL, contact_id text NOT NULL,
 PRIMARY KEY(workspace_id,segment_id,contact_id),
 FOREIGN KEY(workspace_id,segment_id) REFERENCES segment_watches(workspace_id,segment_id),
 FOREIGN KEY(workspace_id,contact_id) REFERENCES contacts(workspace_id,id));
CREATE INDEX segment_watch_members_contact ON segment_watch_members(workspace_id,contact_id);

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['segment_watches','segment_watch_members'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant ON %I USING(workspace_id=current_setting(''relay.workspace_id'',true)) WITH CHECK(workspace_id=current_setting(''relay.workspace_id'',true))',t);
 END LOOP;
END $$;

INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'outbound_workflows_v1',false FROM workspace ON CONFLICT DO NOTHING;

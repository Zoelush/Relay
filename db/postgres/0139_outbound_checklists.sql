-- Outbound checklists (phase 13, step O7b, docs/OUTBOUND_STEP12.md), behind `outbound_checklist_v1`
-- (with `outbound_v1` and `segments_v1`). Additive: the type check widens so existing rows pass.

-- A tenth type of message: a checklist on the messenger's Home.
ALTER TABLE outbound_messages DROP CONSTRAINT outbound_messages_type_check;
ALTER TABLE outbound_messages ADD CONSTRAINT outbound_messages_type_check CHECK(type IN ('chat','banner','email','post','sms','whatsapp','news','survey','tooltip','checklist'));

-- When every task was first done: kept, even if a later version adds one.
ALTER TABLE outbound_entries ADD COLUMN finished_at timestamptz;

-- One row per person and task they've done: by its event, or marked by them. Never taken back.
CREATE TABLE outbound_checklist_tasks (
 workspace_id text NOT NULL, message_id text NOT NULL, contact_id text NOT NULL, task_id text NOT NULL,
 how text NOT NULL CHECK(how IN ('event','marked')), done_at timestamptz NOT NULL,
 PRIMARY KEY(workspace_id,message_id,contact_id,task_id), FOREIGN KEY(workspace_id,message_id) REFERENCES outbound_messages(workspace_id,id));
CREATE INDEX outbound_checklist_tasks_contact ON outbound_checklist_tasks(workspace_id,contact_id);

ALTER TABLE outbound_checklist_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_checklist_tasks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON outbound_checklist_tasks USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));

INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'outbound_checklist_v1',false FROM workspace ON CONFLICT DO NOTHING;

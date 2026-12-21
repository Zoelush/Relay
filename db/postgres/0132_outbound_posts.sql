-- Outbound posts and lists (phase 13, step O4b, docs/OUTBOUND_STEP5.md), behind `outbound_post_v1`
-- (with `outbound_v1` and `segments_v1`). Additive: the type check widens so existing rows pass.

-- A fourth type of message: a post, shown in the messenger.
ALTER TABLE outbound_messages DROP CONSTRAINT outbound_messages_type_check;
ALTER TABLE outbound_messages ADD CONSTRAINT outbound_messages_type_check CHECK(type IN ('chat','banner','email','post'));

-- A list of people uploaded as a CSV, for one message's audience (`audience.listId`). It is never
-- edited: uploading again makes a new list, so a version keeps the list it was published with. Only
-- the people matched are kept: rows that matched nobody are reported once and never stored.
CREATE TABLE outbound_lists (
 workspace_id text NOT NULL, id text NOT NULL, message_id text NOT NULL,
 file_name text NOT NULL DEFAULT '' CHECK(length(file_name)<=200),
 row_count integer NOT NULL CHECK(row_count BETWEEN 0 AND 20000), matched integer NOT NULL CHECK(matched BETWEEN 0 AND 20000),
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,id), FOREIGN KEY(workspace_id,message_id) REFERENCES outbound_messages(workspace_id,id));
CREATE INDEX outbound_lists_message ON outbound_lists(workspace_id,message_id,created_at);
CREATE TABLE outbound_list_members (
 workspace_id text NOT NULL, list_id text NOT NULL, contact_id text NOT NULL,
 PRIMARY KEY(workspace_id,list_id,contact_id), FOREIGN KEY(workspace_id,list_id) REFERENCES outbound_lists(workspace_id,id));
CREATE INDEX outbound_list_members_contact ON outbound_list_members(workspace_id,contact_id);

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['outbound_lists','outbound_list_members'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant ON %I USING(workspace_id=current_setting(''relay.workspace_id'',true)) WITH CHECK(workspace_id=current_setting(''relay.workspace_id'',true))',t);
 END LOOP;
END $$;

INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'outbound_post_v1',false FROM workspace ON CONFLICT DO NOTHING;

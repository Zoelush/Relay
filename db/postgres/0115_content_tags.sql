-- Finishing phase 01, P4c (docs/PEOPLE_STEP10.md): tags on articles and outbound messages, from the
-- same tags as conversations' and people's. Additive.
--
-- A tag belongs to the item, not to a version (decision 30): it applies at once and is never drafted
-- or published. Only articles and internal articles take tags (decision 28), which
-- server/content-tags.ts, the only writer, checks. `source` says who added it: the API or a teammate.
CREATE TABLE article_tags (
 workspace_id text NOT NULL, record_id text NOT NULL, tag_id text NOT NULL,
 source text NOT NULL CHECK(source IN ('api','teammate')),
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,record_id,tag_id),
 FOREIGN KEY(workspace_id,record_id) REFERENCES knowledge_records(workspace_id,id),
 FOREIGN KEY(workspace_id,tag_id) REFERENCES tags(workspace_id,id));
CREATE INDEX article_tags_by_tag ON article_tags(workspace_id,tag_id,record_id);

-- A tag on an outbound message (a chat or a banner): added by teammates in the Outbound editor.
CREATE TABLE outbound_message_tags (
 workspace_id text NOT NULL, message_id text NOT NULL, tag_id text NOT NULL,
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,message_id,tag_id),
 FOREIGN KEY(workspace_id,message_id) REFERENCES outbound_messages(workspace_id,id),
 FOREIGN KEY(workspace_id,tag_id) REFERENCES tags(workspace_id,id));
CREATE INDEX outbound_message_tags_by_tag ON outbound_message_tags(workspace_id,tag_id,message_id);

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['article_tags','outbound_message_tags'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant ON %I USING(workspace_id=current_setting(''relay.workspace_id'',true)) WITH CHECK(workspace_id=current_setting(''relay.workspace_id'',true))',t);
 END LOOP;
END $$;

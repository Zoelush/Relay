-- Outbound news items (phase 13, step O6a, docs/OUTBOUND_STEP8.md), behind `outbound_news_v1` (with
-- `outbound_v1` and `segments_v1`). Additive: the type check widens so existing rows pass.

-- A seventh type of message: a news item, browsed in the messenger's News space.
ALTER TABLE outbound_messages DROP CONSTRAINT outbound_messages_type_check;
ALTER TABLE outbound_messages ADD CONSTRAINT outbound_messages_type_check CHECK(type IN ('chat','banner','email','post','sms','whatsapp','news'));

-- One row per person and news item: when they first read it, and their reaction (one of five
-- emoji, or none). Reading is asked for, not sent, so it isn't a ledger entry; a pushed item's
-- entry is marked seen when it's read.
CREATE TABLE outbound_news_views (
 workspace_id text NOT NULL, message_id text NOT NULL, contact_id text NOT NULL,
 read_at timestamptz NOT NULL DEFAULT now(),
 reaction text CHECK(reaction IN ('👍','❤️','🎉','😄','😮')), reacted_at timestamptz,
 CHECK((reaction IS NULL)=(reacted_at IS NULL)),
 PRIMARY KEY(workspace_id,message_id,contact_id), FOREIGN KEY(workspace_id,message_id) REFERENCES outbound_messages(workspace_id,id));
CREATE INDEX outbound_news_views_contact ON outbound_news_views(workspace_id,contact_id);

ALTER TABLE outbound_news_views ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_news_views FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON outbound_news_views USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));

INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'outbound_news_v1',false FROM workspace ON CONFLICT DO NOTHING;

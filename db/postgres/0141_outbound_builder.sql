-- Building tours and tooltips on the customer's own site (phase 13, step O8b, docs/OUTBOUND_STEP14.md),
-- behind `outbound_builder_v1`. Additive.

-- Goes up each time a message's draft changes, and who changed it, so nobody saves over a change they
-- haven't seen.
ALTER TABLE outbound_messages ADD COLUMN draft_revision integer NOT NULL DEFAULT 0, ADD COLUMN draft_by text;

-- One link to one page of an allowed website, for one teammate and one message. Its code works once
-- and gives Relay's own panel a token. Only their hashes are kept. Nothing works after `expires_at`.
CREATE TABLE outbound_builder_sessions (
 workspace_id text NOT NULL, id text NOT NULL, message_id text NOT NULL, teammate_id text NOT NULL,
 origin text NOT NULL, code_hash text NOT NULL, token_hash text,
 created_at timestamptz NOT NULL DEFAULT now(), opened_at timestamptz, expires_at timestamptz NOT NULL,
 PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,code_hash), UNIQUE(workspace_id,token_hash),
 FOREIGN KEY(workspace_id,message_id) REFERENCES outbound_messages(workspace_id,id));
CREATE INDEX outbound_builder_sessions_teammate ON outbound_builder_sessions(workspace_id,teammate_id);

ALTER TABLE outbound_builder_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_builder_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON outbound_builder_sessions USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));

INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'outbound_builder_v1',false FROM workspace ON CONFLICT DO NOTHING;

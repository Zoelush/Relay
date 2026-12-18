-- Outbound email campaigns (phase 13, step O4a; docs/OUTBOUND_STEP4.md), behind `outbound_email_v1`
-- (with `outbound_v1`, `segments_v1`, `channels_v1` and `channel_email_v1`). Additive: every check
-- widens so existing rows still pass, and the two columns that stop being required are still
-- written for every reply, away email and side message.

-- A third type of message.
ALTER TABLE outbound_messages DROP CONSTRAINT outbound_messages_type_check;
ALTER TABLE outbound_messages ADD CONSTRAINT outbound_messages_type_check CHECK(type IN ('chat','banner','email'));

-- What an email entry carries: the token in its reply address and its links (random, kept here, so
-- a link reveals nothing and is refused once the entry is gone), and what the person did with it.
-- `seen_at` is an email's open (approximate: mail apps fetch images by themselves).
ALTER TABLE outbound_entries ADD COLUMN email_token text;
ALTER TABLE outbound_entries ADD COLUMN delivered_at timestamptz;
ALTER TABLE outbound_entries ADD COLUMN bounced_at timestamptz;
ALTER TABLE outbound_entries ADD COLUMN unsubscribed_at timestamptz;
CREATE UNIQUE INDEX outbound_entries_email_token ON outbound_entries(workspace_id,email_token) WHERE email_token IS NOT NULL;

-- A delivery is of a conversation's part (as before), an outbound entry's email, or a teammate's
-- test send of a message; exactly one.
CREATE TABLE outbound_test_sends (
 workspace_id text NOT NULL, id text NOT NULL, message_id text NOT NULL, teammate_id text NOT NULL,
 address text NOT NULL, definition jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,id), FOREIGN KEY(workspace_id,message_id) REFERENCES outbound_messages(workspace_id,id));
CREATE INDEX outbound_test_sends_teammate ON outbound_test_sends(workspace_id,teammate_id,created_at);
ALTER TABLE channel_deliveries ALTER COLUMN part_id DROP NOT NULL;
ALTER TABLE channel_deliveries ALTER COLUMN conversation_id DROP NOT NULL;
ALTER TABLE channel_deliveries ADD COLUMN outbound_entry_id text;
ALTER TABLE channel_deliveries ADD COLUMN outbound_test_id text;
ALTER TABLE channel_deliveries ADD CONSTRAINT channel_deliveries_one_source CHECK(
 (part_id IS NOT NULL AND conversation_id IS NOT NULL AND outbound_entry_id IS NULL AND outbound_test_id IS NULL)
 OR (part_id IS NULL AND conversation_id IS NULL AND outbound_entry_id IS NOT NULL AND outbound_test_id IS NULL)
 OR (part_id IS NULL AND conversation_id IS NULL AND outbound_entry_id IS NULL AND outbound_test_id IS NOT NULL));
CREATE UNIQUE INDEX channel_deliveries_entry ON channel_deliveries(workspace_id,outbound_entry_id) WHERE outbound_entry_id IS NOT NULL;
CREATE UNIQUE INDEX channel_deliveries_test ON channel_deliveries(workspace_id,outbound_test_id) WHERE outbound_test_id IS NOT NULL;
ALTER TABLE channel_deliveries DROP CONSTRAINT channel_deliveries_purpose_check;
ALTER TABLE channel_deliveries ADD CONSTRAINT channel_deliveries_purpose_check CHECK(purpose IN ('reply','away','side','campaign','campaign_test'));

-- The one-click unsubscribe (RFC 8058) is recorded as its own source, with the entry it came from.
ALTER TABLE contact_subscription_changes DROP CONSTRAINT contact_subscription_changes_source_check;
ALTER TABLE contact_subscription_changes ADD CONSTRAINT contact_subscription_changes_source_check CHECK(source IN ('preference_page','teammate','import','merge','one_click'));

-- Each brand's email footer (its postal address, which bulk email must carry) and default template.
CREATE TABLE outbound_email_brands (
 workspace_id text NOT NULL, brand_id text NOT NULL,
 postal_address text NOT NULL DEFAULT '' CHECK(length(postal_address)<=300),
 default_template text NOT NULL DEFAULT 'personal' CHECK(default_template IN ('plain','personal','company')),
 updated_by text, updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,brand_id));
-- Domains whose links aren't rewritten for click tracking (Settings › Outbound).
ALTER TABLE outbound_settings ADD COLUMN untracked_domains text[] NOT NULL DEFAULT '{}';

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['outbound_test_sends','outbound_email_brands'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant ON %I USING(workspace_id=current_setting(''relay.workspace_id'',true)) WITH CHECK(workspace_id=current_setting(''relay.workspace_id'',true))',t);
 END LOOP;
END $$;

INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'outbound_email_v1',false FROM workspace ON CONFLICT DO NOTHING;

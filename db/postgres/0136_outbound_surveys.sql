-- Outbound surveys (phase 13, step O6b, docs/OUTBOUND_STEP9.md), behind `outbound_survey_v1` (with
-- `outbound_v1` and `segments_v1`). Additive: the type check widens so existing rows pass.

-- An eighth type of message: a survey, in the messenger or after a conversation closes.
ALTER TABLE outbound_messages DROP CONSTRAINT outbound_messages_type_check;
ALTER TABLE outbound_messages ADD CONSTRAINT outbound_messages_type_check CHECK(type IN ('chat','banner','email','post','sms','whatsapp','news','survey'));

-- One response per entry, made with its first answer; it stays on the version they entered.
-- `conversation_id` is the closed conversation it's about (null when it isn't about one).
CREATE TABLE survey_responses (
 workspace_id text NOT NULL, id text NOT NULL, entry_id text NOT NULL, message_id text NOT NULL, version integer NOT NULL,
 contact_id text NOT NULL, conversation_id text,
 started_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
 PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,entry_id),
 FOREIGN KEY(workspace_id,entry_id) REFERENCES outbound_entries(workspace_id,id),
 FOREIGN KEY(workspace_id,message_id) REFERENCES outbound_messages(workspace_id,id),
 FOREIGN KEY(workspace_id,contact_id) REFERENCES contacts(workspace_id,id));
CREATE INDEX survey_responses_message ON survey_responses(workspace_id,message_id,started_at);
CREATE INDEX survey_responses_contact ON survey_responses(workspace_id,contact_id);
CREATE INDEX survey_responses_conversation ON survey_responses(workspace_id,conversation_id) WHERE conversation_id IS NOT NULL;

-- One row per question answered or skipped: a number, chosen options' ids, or words (none: skipped).
CREATE TABLE survey_answers (
 workspace_id text NOT NULL, response_id text NOT NULL, question_id text NOT NULL,
 kind text NOT NULL CHECK(kind IN ('rating','nps','choice','dropdown','text')),
 number integer CHECK(number BETWEEN 0 AND 10), options text[], body text CHECK(length(body) BETWEEN 1 AND 2000),
 answered_at timestamptz NOT NULL DEFAULT now(),
 CHECK(num_nonnulls(number,options,body)<=1),
 PRIMARY KEY(workspace_id,response_id,question_id),
 FOREIGN KEY(workspace_id,response_id) REFERENCES survey_responses(workspace_id,id));

-- The after-close survey is found by the conversation it's about.
CREATE INDEX outbound_entries_close ON outbound_entries(workspace_id,occurrence) WHERE occurrence LIKE 'close:%';

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['survey_responses','survey_answers'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant ON %I USING(workspace_id=current_setting(''relay.workspace_id'',true)) WITH CHECK(workspace_id=current_setting(''relay.workspace_id'',true))',t);
 END LOOP;
END $$;

INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'outbound_survey_v1',false FROM workspace ON CONFLICT DO NOTHING;

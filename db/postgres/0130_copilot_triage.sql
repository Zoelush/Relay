-- The agent copilot, step K4 (docs/COPILOT_STEP4.md): titles and topics, and their corrections. Additive.

-- Decision 17: what copilot set when the conversation reached the team, once per conversation. A
-- null title or topic is one copilot left alone (a teammate's title, topics already chosen, or none
-- that fits). A conversation's title it set has `title_source='copilot'`.
CREATE TABLE copilot_triage (
 workspace_id text NOT NULL, conversation_id text NOT NULL,
 title text, topic text, model text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,conversation_id),
 FOREIGN KEY(workspace_id,conversation_id) REFERENCES conversations(workspace_id,id));
ALTER TABLE copilot_triage ENABLE ROW LEVEL SECURITY;
ALTER TABLE copilot_triage FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON copilot_triage USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));

-- A teammate's change to what copilot set: what it suggested and what the teammate chose instead
-- (null when they removed it), for reporting's topic model to learn from (R6). Append-only in use.
CREATE TABLE copilot_corrections (
 workspace_id text NOT NULL, id text NOT NULL, conversation_id text NOT NULL,
 field text NOT NULL CHECK(field IN ('title','topic')),
 suggested text NOT NULL, corrected text, teammate_id text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,id),
 FOREIGN KEY(workspace_id,conversation_id) REFERENCES conversations(workspace_id,id));
CREATE INDEX copilot_corrections_conversation ON copilot_corrections(workspace_id,conversation_id);
CREATE INDEX copilot_corrections_time ON copilot_corrections(workspace_id,field,created_at);
ALTER TABLE copilot_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE copilot_corrections FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON copilot_corrections USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));

-- The title-and-topic job's call has no teammate, like an automatic summary's.
ALTER TABLE ai_model_calls DROP CONSTRAINT ai_model_calls_copilot_check;
ALTER TABLE ai_model_calls ADD CONSTRAINT ai_model_calls_copilot_check
 CHECK(kind<>'copilot' OR (capability IS NOT NULL AND (teammate_id IS NOT NULL OR capability IN ('summarize','triage'))));

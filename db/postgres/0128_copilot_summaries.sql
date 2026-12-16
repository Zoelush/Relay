-- The agent copilot, step K2 (docs/COPILOT_STEP2.md): summaries and catch-up. Additive.

-- A conversation's latest summary, kept so asking again before anything new is said costs nothing.
-- `through_seq` is the last part it read; a summary for an older one is out of date.
CREATE TABLE copilot_summaries (
 workspace_id text NOT NULL, conversation_id text NOT NULL,
 through_seq bigint NOT NULL, body text NOT NULL, model text NOT NULL,
 -- The internal note it was written as, when automatic (a second trigger for the same messages writes none).
 noted_part_id text,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,conversation_id),
 FOREIGN KEY(workspace_id,conversation_id) REFERENCES conversations(workspace_id,id));
ALTER TABLE copilot_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE copilot_summaries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON copilot_summaries USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));

-- Decision 6: whether copilot helped with a sent reply, kept beside the part and never in its data
-- (which customers' channels carry). One row per reply that used a suggestion.
CREATE TABLE copilot_uses (
 workspace_id text NOT NULL, part_id text NOT NULL, conversation_id text NOT NULL,
 teammate_id text NOT NULL, capability text NOT NULL, edited boolean NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,part_id),
 FOREIGN KEY(workspace_id,part_id) REFERENCES conversation_parts(workspace_id,id),
 FOREIGN KEY(workspace_id,conversation_id) REFERENCES conversations(workspace_id,id));
CREATE INDEX copilot_uses_conversation ON copilot_uses(workspace_id,conversation_id);
ALTER TABLE copilot_uses ENABLE ROW LEVEL SECURITY;
ALTER TABLE copilot_uses FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON copilot_uses USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));

-- A summary written when a conversation is reassigned or handed over has no teammate asking: its
-- call is recorded with no teammate (the workspace's tokens all the same).
ALTER TABLE ai_model_calls DROP CONSTRAINT ai_model_calls_copilot_check;
ALTER TABLE ai_model_calls ADD CONSTRAINT ai_model_calls_copilot_check
 CHECK(kind<>'copilot' OR (capability IS NOT NULL AND (teammate_id IS NOT NULL OR capability='summarize')));

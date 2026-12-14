-- The agent copilot (phase 10, step K1; docs/COPILOT_STEP1.md). Additive.
-- Copilot helps teammates in the inbox: suggested replies and Ask copilot first. It never writes to
-- a customer. Managers switch each capability off for the workspace or for one teammate; limited
-- seats never have it. Every call is recorded in ai_model_calls with its tokens, and the tokens are
-- a meter whose limit is the workspace's monthly copilot budget.

-- Capabilities switched off for the whole workspace (none by default). A list rather than a column
-- per capability, so the steps that add capabilities (K2 to K4) need no migration.
CREATE TABLE copilot_settings (
 workspace_id text PRIMARY KEY REFERENCES workspace(id),
 off text[] NOT NULL DEFAULT '{}',
 updated_at timestamptz NOT NULL DEFAULT now(), updated_by text);
ALTER TABLE copilot_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE copilot_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON copilot_settings USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE ON copilot_settings FOR EACH ROW EXECUTE FUNCTION audit_row('copilot_settings','workspace','workspace_id','');

-- Capabilities switched off for one teammate. No row: the workspace's choice applies.
CREATE TABLE copilot_access (
 workspace_id text NOT NULL REFERENCES workspace(id),
 teammate_id text NOT NULL,
 off text[] NOT NULL DEFAULT '{}',
 updated_at timestamptz NOT NULL DEFAULT now(), updated_by text,
 PRIMARY KEY(workspace_id,teammate_id),
 FOREIGN KEY(workspace_id,teammate_id) REFERENCES teammates(workspace_id,id) ON DELETE CASCADE);
ALTER TABLE copilot_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE copilot_access FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON copilot_access USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE ON copilot_access FOR EACH ROW EXECUTE FUNCTION audit_row('copilot_access','teammate','teammate_id','');

-- Copilot's calls join Zoe's in the one record of what was sent to a model. A copilot call answers
-- a teammate, not a customer's message, so it has no question part; it records which capability
-- and teammate asked, its tokens (the meter), and how long the first streamed text took.
ALTER TABLE ai_model_calls DROP CONSTRAINT ai_model_calls_kind_check;
ALTER TABLE ai_model_calls ADD CONSTRAINT ai_model_calls_kind_check CHECK(kind IN ('answer','classify','copilot'));
ALTER TABLE ai_model_calls ALTER COLUMN question_part_id DROP NOT NULL;
ALTER TABLE ai_model_calls ADD CONSTRAINT ai_model_calls_question_check CHECK(kind='copilot' OR question_part_id IS NOT NULL);
ALTER TABLE ai_model_calls ADD COLUMN capability text;
ALTER TABLE ai_model_calls ADD COLUMN teammate_id text;
ALTER TABLE ai_model_calls ADD COLUMN input_tokens integer CHECK(input_tokens >= 0);
ALTER TABLE ai_model_calls ADD COLUMN output_tokens integer CHECK(output_tokens >= 0);
ALTER TABLE ai_model_calls ADD COLUMN first_token_ms integer CHECK(first_token_ms >= 0);
ALTER TABLE ai_model_calls ADD CONSTRAINT ai_model_calls_copilot_check CHECK(kind<>'copilot' OR (capability IS NOT NULL AND teammate_id IS NOT NULL));
-- The meter's range: one workspace's copilot calls in a period.
CREATE INDEX ai_model_calls_copilot ON ai_model_calls(workspace_id,created_at) WHERE kind='copilot';

-- The new meter, in limits and alerts.
ALTER TABLE usage_limits DROP CONSTRAINT usage_limits_meter_check;
ALTER TABLE usage_limits ADD CONSTRAINT usage_limits_meter_check
 CHECK(meter IN ('ai_resolutions','ai_resolutions_own_key','emails','whatsapp','sms_segments','phone_minutes','outbound_chats','outbound_banners','connector_calls','copilot_tokens'));
ALTER TABLE usage_alerts DROP CONSTRAINT usage_alerts_subject_check;
ALTER TABLE usage_alerts ADD CONSTRAINT usage_alerts_subject_check
 CHECK(subject IN ('ai_resolutions','ai_resolutions_own_key','emails','whatsapp','sms_segments','phone_minutes','outbound_chats','outbound_banners','connector_calls','copilot_tokens','spend_cap'));

-- Copilot is behind `copilot_v1`, off by default.
INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'copilot_v1',false FROM workspace ON CONFLICT DO NOTHING;

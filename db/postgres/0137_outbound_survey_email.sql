-- Surveys by email (phase 13, step O6c, docs/OUTBOUND_STEP10.md), behind `outbound_survey_email_v1`
-- (with `outbound_survey_v1` and email campaigns). A survey sent by email is a survey whose content
-- says so: its entries, deliveries and answers use the tables surveys and campaigns already have.
INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'outbound_survey_email_v1',false FROM workspace ON CONFLICT DO NOTHING;

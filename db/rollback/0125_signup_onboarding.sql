-- Rollback for 0125: sign-up requests, sign-up emails, the first run and checklist dismissals go.
-- Workspaces already made by sign-up stay, with their owners, and keep working.
DROP TABLE IF EXISTS checklist_dismissals;
DROP TABLE IF EXISTS workspace_onboarding;
DELETE FROM email_alerts WHERE kind='signup';
ALTER TABLE email_alerts DROP CONSTRAINT IF EXISTS email_alerts_kind_fields;
ALTER TABLE email_alerts ADD CONSTRAINT email_alerts_kind_fields CHECK((kind='incident') = (incident_id IS NOT NULL) AND (kind='webhook_disabled') = (webhook_subscription_id IS NOT NULL) AND (kind='invitation') = (invitation_id IS NOT NULL) AND (kind='usage') = (usage_alert_id IS NOT NULL) AND (kind='billing') = (billing_alert_id IS NOT NULL) AND (kind='ops') = (ops_alert_id IS NOT NULL AND ops_event IS NOT NULL));
ALTER TABLE email_alerts DROP CONSTRAINT IF EXISTS email_alerts_kind_check;
ALTER TABLE email_alerts ADD CONSTRAINT email_alerts_kind_check CHECK(kind IN ('incident','webhook_disabled','invitation','usage','billing','ops'));
ALTER TABLE email_alerts DROP COLUMN IF EXISTS signup_request_id;
DROP TABLE IF EXISTS signup_requests;

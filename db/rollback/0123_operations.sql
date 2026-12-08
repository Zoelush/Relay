-- Rollback for 0123_operations: the earlier code never reads these tables, columns or indexes.
-- Operations alert emails are removed before the earlier kind constraints come back.
DROP INDEX IF EXISTS outbound_entries_waiting;
DROP INDEX IF EXISTS ai_answers_created;
DROP INDEX IF EXISTS webhook_attempts_at;
DROP INDEX IF EXISTS channel_deliveries_finished;
DROP INDEX IF EXISTS jobs_ai_reply_created;
DROP INDEX IF EXISTS email_alerts_ops;
DELETE FROM email_alerts WHERE kind='ops';
ALTER TABLE email_alerts DROP CONSTRAINT IF EXISTS email_alerts_kind_fields;
ALTER TABLE email_alerts ADD CONSTRAINT email_alerts_kind_fields CHECK((kind='incident') = (incident_id IS NOT NULL) AND (kind='webhook_disabled') = (webhook_subscription_id IS NOT NULL) AND (kind='invitation') = (invitation_id IS NOT NULL) AND (kind='usage') = (usage_alert_id IS NOT NULL) AND (kind='billing') = (billing_alert_id IS NOT NULL));
ALTER TABLE email_alerts DROP CONSTRAINT IF EXISTS email_alerts_kind_check;
ALTER TABLE email_alerts ADD CONSTRAINT email_alerts_kind_check CHECK(kind IN ('incident','webhook_disabled','invitation','usage','billing'));
ALTER TABLE email_alerts DROP COLUMN IF EXISTS ops_event;
ALTER TABLE email_alerts DROP COLUMN IF EXISTS ops_alert_id;
DROP TABLE IF EXISTS ops_sessions;
DROP TABLE IF EXISTS ops_logins;
DROP TABLE IF EXISTS ops_alerts;
DROP TABLE IF EXISTS ops_marks;
DROP TABLE IF EXISTS ops_hours;
DROP TABLE IF EXISTS ops_minutes;

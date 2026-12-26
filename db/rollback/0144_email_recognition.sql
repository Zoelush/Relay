-- Rollback for 0144_email_recognition: the switch goes off, and suggestions nobody answered are closed.
-- The earlier code ignores the table and a link's `#relay-from=`. People a teammate joined stay joined, as
-- every merge does; the earlier code can't separate a device when somebody else signs in on it, so those
-- joined this way are listed for whoever rolls back:
--   SELECT workspace_id,identity_id,contact_id,merge_id FROM email_recognitions WHERE status='confirmed';
UPDATE workspace_features SET enabled=false WHERE name='outbound_recognise_v1';
UPDATE email_recognitions SET status='declined',decided_at=now() WHERE status='suggested';

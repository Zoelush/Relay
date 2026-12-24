-- Rollback for 0137_outbound_survey_email: the earlier code would ask a survey by email in the
-- messenger, and can't render its email. Live ones are paused, their waiting entries suppressed and
-- their queued emails failed, each with the reason. Answers and ratings stay; links already sent
-- stop working (the earlier code has no page for them).
UPDATE outbound_messages m SET state='paused',updated_at=now() WHERE m.type='survey' AND m.state='live'
 AND EXISTS (SELECT 1 FROM outbound_versions v WHERE v.workspace_id=m.workspace_id AND v.message_id=m.id AND v.definition->'content'->>'channel'='email');
UPDATE channel_deliveries d SET status='failed',error='Surveys by email were rolled back.',updated_at=now()
 WHERE d.status IN ('queued','held') AND (
  EXISTS (SELECT 1 FROM outbound_entries e JOIN outbound_messages m ON m.workspace_id=e.workspace_id AND m.id=e.message_id WHERE e.workspace_id=d.workspace_id AND e.id=d.outbound_entry_id AND m.type='survey')
  OR EXISTS (SELECT 1 FROM outbound_test_sends t WHERE t.workspace_id=d.workspace_id AND t.id=d.outbound_test_id AND t.definition->>'type'='survey'));
UPDATE outbound_entries e SET status='suppressed',reason='Surveys by email were rolled back.'
 FROM outbound_versions v WHERE v.workspace_id=e.workspace_id AND v.message_id=e.message_id AND v.version=e.version
  AND v.definition->>'type'='survey' AND v.definition->'content'->>'channel'='email' AND e.status='pending';

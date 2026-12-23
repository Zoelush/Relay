-- Rollback for 0136_outbound_surveys: the earlier code has no survey type. Live surveys are paused
-- and their pending entries suppressed with the reason, so nothing is shown by code that can't.
-- Messages, entries, responses and answers stay, and so do the ratings surveys gave conversations.
UPDATE outbound_messages SET state='paused',updated_at=now() WHERE type='survey' AND state='live';
UPDATE outbound_entries e SET status='suppressed',reason='Surveys were rolled back.'
 FROM outbound_messages m WHERE m.workspace_id=e.workspace_id AND m.id=e.message_id AND m.type='survey' AND e.status='pending';

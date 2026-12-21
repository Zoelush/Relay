-- Rollback for 0131_outbound_email: the earlier code has no email type, so live email messages are
-- paused and nothing queued for them is sent (the earlier `channel.deliver` reads only deliveries of
-- a conversation's part, so a campaign row would wait for ever: it's failed instead). Rows stay, with
-- the wider checks and the looser columns they need: the earlier code writes both columns as before.
UPDATE outbound_messages SET state='paused',updated_at=now() WHERE type='email' AND state='live';
UPDATE channel_deliveries SET status='failed',error='Email campaigns were rolled back.',updated_at=now()
 WHERE status IN ('queued','held') AND (outbound_entry_id IS NOT NULL OR outbound_test_id IS NOT NULL);
UPDATE outbound_entries e SET status='suppressed',reason='Email campaigns were rolled back.'
 FROM outbound_messages m WHERE m.workspace_id=e.workspace_id AND m.id=e.message_id AND m.type='email' AND e.status='pending';

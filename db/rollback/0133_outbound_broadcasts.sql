-- Rollback for 0133_outbound_broadcasts: the earlier code has no text or WhatsApp type, so live ones
-- are paused, their pending entries suppressed with the reason, and their queued deliveries failed
-- (none is sent). Messages, entries, deliveries and the reply index stay, as the type check is left wide.
UPDATE outbound_messages SET state='paused',updated_at=now() WHERE type IN ('sms','whatsapp') AND state='live';
UPDATE outbound_entries e SET status='suppressed',reason='Texts and WhatsApp broadcasts were rolled back.'
 FROM outbound_messages m WHERE m.workspace_id=e.workspace_id AND m.id=e.message_id AND m.type IN ('sms','whatsapp') AND e.status='pending';
UPDATE channel_deliveries d SET status='failed',error='Texts and WhatsApp broadcasts were rolled back.',updated_at=now()
 FROM outbound_entries e, outbound_messages m
 WHERE e.workspace_id=d.workspace_id AND e.id=d.outbound_entry_id AND m.workspace_id=e.workspace_id AND m.id=e.message_id
   AND m.type IN ('sms','whatsapp') AND d.status IN ('queued','held');

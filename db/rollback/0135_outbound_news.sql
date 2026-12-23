-- Rollback for 0135_outbound_news: the earlier code has no news type. Live news items are paused
-- and their pending entries suppressed with the reason, so nothing is pushed by code that can't show
-- it. Messages, entries and views stay.
UPDATE outbound_messages SET state='paused',updated_at=now() WHERE type='news' AND state='live';
UPDATE outbound_entries e SET status='suppressed',reason='News items were rolled back.'
 FROM outbound_messages m WHERE m.workspace_id=e.workspace_id AND m.id=e.message_id AND m.type='news' AND e.status='pending';

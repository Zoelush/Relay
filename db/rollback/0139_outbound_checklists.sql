-- Rollback for 0139_outbound_checklists: the earlier code has no checklist type. Live checklists are
-- paused, so none is treated as something to send. Messages, entries and progress stay. The earlier
-- code counts the entries against the caps until the caps' days have passed, so other messages can
-- wait a little longer, and are never sent sooner.
UPDATE outbound_messages SET state='paused',updated_at=now() WHERE type='checklist' AND state='live';

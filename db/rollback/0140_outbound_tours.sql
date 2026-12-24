-- Rollback for 0140_outbound_tours: the earlier code has no tour type. Live tours are paused, so none
-- is treated as something to send. Messages, entries and progress stay. The earlier code counts every
-- entry against the caps, ones people asked for too, until the caps' days have passed, so other
-- messages can wait a little longer, and are never sent sooner.
UPDATE outbound_messages SET state='paused',updated_at=now() WHERE type='tour' AND state='live';

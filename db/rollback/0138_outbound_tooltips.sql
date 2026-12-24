-- Rollback for 0138_outbound_tooltips: the earlier code has no tooltip type, so live tooltips are
-- paused. Their entries stay as they are: the earlier code counts them against the caps until the
-- caps' days have passed, so other messages can wait a little longer, and are never sent sooner.
-- The added columns stay, unused.
UPDATE outbound_messages SET state='paused',updated_at=now() WHERE type='tooltip' AND state='live';

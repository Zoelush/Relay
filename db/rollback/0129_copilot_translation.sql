-- Rollback for 0129_copilot_translation: the earlier code reads none of the new columns or tables, so
-- they stay, unused (additive migrations are never undone by dropping what a later deploy may still
-- write). Nothing is queued by K3, so there is nothing to stop.
SELECT 1;

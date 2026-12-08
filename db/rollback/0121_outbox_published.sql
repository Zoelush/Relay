-- Rollback for 0121_outbox_published: the earlier code never prunes the outbox, so it runs without this index.
DROP INDEX IF EXISTS outbox_published;

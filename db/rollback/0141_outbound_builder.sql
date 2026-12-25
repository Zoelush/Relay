-- Rollback for 0141_outbound_builder: the earlier code has no builder. Every link and panel stops
-- working at once. What was written in one is in the messages' drafts already, and stays. The
-- revision columns stay too, and are ignored.
DELETE FROM outbound_builder_sessions;

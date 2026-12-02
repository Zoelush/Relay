-- Rollback for 0117_imported_conversations: the earlier code doesn't mark imported conversations.
-- They stay, as ordinary conversations.
ALTER TABLE conversations DROP COLUMN imported_from;

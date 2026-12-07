-- Rollback for 0120_index_review: the earlier code runs without these indexes, erasing more slowly at size.
DROP INDEX IF EXISTS conversation_snapshots_by_contact;
DROP INDEX IF EXISTS inbox_filter_by_conversation;
DROP INDEX IF EXISTS conversation_search_by_conversation;

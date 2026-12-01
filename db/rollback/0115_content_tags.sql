-- Rollback for 0115_content_tags: the earlier code doesn't tag articles or outbound messages, so the
-- tags on them go. The tags themselves stay.
DROP TABLE outbound_message_tags;
DROP TABLE article_tags;

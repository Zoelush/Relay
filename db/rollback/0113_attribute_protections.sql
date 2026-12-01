-- Rollback for 0113_attribute_protections: the earlier code has no protections, so every attribute is
-- writable by the API and the inbox again, and the messenger writes none.
ALTER TABLE attribute_definitions DROP COLUMN inbox_writes, DROP COLUMN messenger_writes, DROP COLUMN api_writes;

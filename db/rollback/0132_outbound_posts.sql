-- Rollback for 0132_outbound_posts: the earlier code has no post type and doesn't read
-- `audience.listId`, so it would send a message aimed at a list to everyone else its segment and
-- rules match. Live posts, and live messages whose live version names a list, are paused, and pending
-- entries of either are suppressed with the reason. Lists and rows stay.
UPDATE outbound_messages SET state='paused',updated_at=now() WHERE type='post' AND state='live';
UPDATE outbound_messages m SET state='paused',updated_at=now() FROM outbound_versions v
 WHERE v.workspace_id=m.workspace_id AND v.message_id=m.id AND m.state='live' AND COALESCE(v.definition->'audience'->>'listId','')<>'';
UPDATE outbound_entries e SET status='suppressed',reason='Posts and lists were rolled back.'
 FROM outbound_messages m, outbound_versions v
 WHERE m.workspace_id=e.workspace_id AND m.id=e.message_id AND v.workspace_id=e.workspace_id AND v.message_id=e.message_id AND v.version=e.version
   AND e.status='pending' AND (m.type='post' OR COALESCE(v.definition->'audience'->>'listId','')<>'');

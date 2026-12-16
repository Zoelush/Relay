-- Rollback for 0127_copilot: copilot's flag is off, so nobody can ask it anything, and limits and
-- alerts on its meter are removed (the earlier code doesn't know the meter). Its settings and the
-- records of its calls stay, unused: the earlier code reads ai_model_calls by question part, which
-- copilot rows don't have.
UPDATE workspace_features SET enabled=false WHERE name='copilot_v1' AND enabled;
DELETE FROM usage_limits WHERE meter='copilot_tokens';
DELETE FROM usage_alerts WHERE subject='copilot_tokens';

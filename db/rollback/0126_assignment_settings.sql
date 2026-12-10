-- Rollback for 0126_assignment_settings: the earlier code has no Assignments › General, so its
-- settings go. Nothing else reads them.
DELETE FROM workspace_features WHERE name='assignments_general_v1';
DROP TABLE assignment_settings;

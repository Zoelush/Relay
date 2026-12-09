-- Rollback of db/roles/relay_restore.sql: the restore role and its grants, gone.
REVOKE SET ON PARAMETER session_replication_role FROM relay_restore;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM relay_restore;
REVOKE USAGE ON SCHEMA public FROM relay_restore;
DROP ROLE IF EXISTS relay_restore;

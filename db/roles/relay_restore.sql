-- Phase 17 O3 (docs/OBSERVABILITY_STEP3.md): the role a one-workspace restore runs as.
-- Not a migration: roles belong to the cluster, not the schema, and are created once per database
-- server by its administrator (as relay_runtime is). Applied as a superuser, rerunnable.
-- It never bypasses row-level security, so a restore sees and writes one workspace only. It may
-- turn triggers off for its own transaction (session_replication_role), which is why it is never
-- the runtime role and has no password until an operator gives it one for an incident.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'relay_restore') THEN
    CREATE ROLE relay_restore NOLOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO relay_restore;
GRANT SELECT, INSERT, DELETE ON ALL TABLES IN SCHEMA public TO relay_restore;
-- Marking the projections dirty after a restore is the only update it makes.
GRANT UPDATE ON inbox_projection_dirty, knowledge_index_dirty TO relay_restore;
GRANT SET ON PARAMETER session_replication_role TO relay_restore;

-- Phase 17, I1 (docs/IMPORT_STEP1.md, plan docs/IMPORT_PLAN.md): importing from Intercom, behind
-- `import_v1`. Additive.
--
-- A workspace's connection to Intercom: its access token, sealed with the connector key and never
-- returned, and what Intercom said the token belongs to. One per workspace.
CREATE TABLE import_connections (
 workspace_id text NOT NULL PRIMARY KEY, source text NOT NULL DEFAULT 'intercom' CHECK(source='intercom'),
 region text NOT NULL CHECK(region IN ('us','eu','au')),
 token_sealed text NOT NULL, token_hint text NOT NULL,
 app_id_code text NOT NULL, app_name text NOT NULL, admin_email text NOT NULL,
 connected_by text NOT NULL, connected_at timestamptz NOT NULL DEFAULT now());

-- A run: a dry run (reads everything, writes only its report) or an import. Resumable from its
-- checkpoint (the stage and Intercom's cursor); its counts and report hold ids, never names or
-- emails. Run by the job `import.run` as the teammate who started it.
CREATE TABLE import_runs (
 workspace_id text NOT NULL, id text NOT NULL, mode text NOT NULL CHECK(mode IN ('dry_run','import')),
 status text NOT NULL DEFAULT 'running' CHECK(status IN ('running','paused','cancelled','failed','succeeded')),
 started_by text NOT NULL, job_id text,
 checkpoint jsonb NOT NULL DEFAULT '{}', counts jsonb NOT NULL DEFAULT '{}', report jsonb NOT NULL DEFAULT '{}',
 error text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 finished_at timestamptz, PRIMARY KEY(workspace_id,id));
-- One run at a time.
CREATE UNIQUE INDEX import_runs_one_running ON import_runs(workspace_id) WHERE status IN ('running','paused');

-- The id map: each imported thing's Intercom id beside Relay's. A second run finds it here and
-- writes nothing again; a customer reconciles old links and exports with it.
CREATE TABLE import_map (
 workspace_id text NOT NULL, source text NOT NULL DEFAULT 'intercom', object_type text NOT NULL,
 source_id text NOT NULL, relay_id text NOT NULL, run_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,source,object_type,source_id));
CREATE INDEX import_map_by_relay ON import_map(workspace_id,object_type,relay_id);

-- Intercom's admins (decision 5): one whose email is a Relay teammate's becomes that teammate; the
-- rest are kept as names, the former authors of their replies and notes, with no account or seat.
CREATE TABLE import_admins (
 workspace_id text NOT NULL, source text NOT NULL DEFAULT 'intercom', source_id text NOT NULL,
 name text NOT NULL, email text, teammate_id text,
 PRIMARY KEY(workspace_id,source,source_id));

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['import_connections','import_runs','import_map','import_admins'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant ON %I USING(workspace_id=current_setting(''relay.workspace_id'',true)) WITH CHECK(workspace_id=current_setting(''relay.workspace_id'',true))',t);
 END LOOP;
END $$;
-- The connection is administrative: audited by 0081's trigger (the sealed token is never logged).
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE ON import_connections FOR EACH ROW EXECUTE FUNCTION audit_row('import_connection','import_connection','workspace_id','app_name');

-- Imported tags and memberships say so.
ALTER TABLE contact_tags DROP CONSTRAINT contact_tags_source_check;
ALTER TABLE contact_tags ADD CONSTRAINT contact_tags_source_check CHECK(source IN ('api','inbox','merge','import'));
ALTER TABLE company_tags DROP CONSTRAINT company_tags_source_check;
ALTER TABLE company_tags ADD CONSTRAINT company_tags_source_check CHECK(source IN ('api','inbox','import'));
ALTER TABLE contact_companies DROP CONSTRAINT contact_companies_source_check;
ALTER TABLE contact_companies ADD CONSTRAINT contact_companies_source_check CHECK(source IN ('api','inbox','messenger','merge','import'));

-- Decision 6: imported history sets nothing off, webhooks included. Only the importer sets
-- `relay.importing`, in its own transactions.
CREATE OR REPLACE FUNCTION webhook_emit(w text, t text, rtype text, rid text, d jsonb) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 IF COALESCE(current_setting('relay.importing',true),'') <> '' THEN RETURN; END IF;
 IF EXISTS (SELECT 1 FROM webhook_subscriptions s WHERE s.workspace_id=w AND s.active AND s.deleted_at IS NULL AND t=ANY(s.topics)) THEN
  INSERT INTO webhook_events(workspace_id,id,topic,resource_type,resource_id,detail) VALUES(w,gen_random_uuid()::text,t,rtype,rid,d);
 END IF;
END $$;

INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'import_v1',false FROM workspace ON CONFLICT DO NOTHING;

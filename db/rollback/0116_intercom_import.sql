-- Rollback for 0116_intercom_import: the earlier code has no importer. Webhooks are emitted as
-- before, imported tags and memberships count as the API's, and the importer's tables go. What was
-- imported stays, as ordinary people, companies and tags.
CREATE OR REPLACE FUNCTION webhook_emit(w text, t text, rtype text, rid text, d jsonb) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
 IF EXISTS (SELECT 1 FROM webhook_subscriptions s WHERE s.workspace_id=w AND s.active AND s.deleted_at IS NULL AND t=ANY(s.topics)) THEN
  INSERT INTO webhook_events(workspace_id,id,topic,resource_type,resource_id,detail) VALUES(w,gen_random_uuid()::text,t,rtype,rid,d);
 END IF;
END $$;
UPDATE contact_tags SET source='api' WHERE source='import';
UPDATE company_tags SET source='api' WHERE source='import';
UPDATE contact_companies SET source='api' WHERE source='import';
ALTER TABLE contact_tags DROP CONSTRAINT contact_tags_source_check;
ALTER TABLE contact_tags ADD CONSTRAINT contact_tags_source_check CHECK(source IN ('api','inbox','merge'));
ALTER TABLE company_tags DROP CONSTRAINT company_tags_source_check;
ALTER TABLE company_tags ADD CONSTRAINT company_tags_source_check CHECK(source IN ('api','inbox'));
ALTER TABLE contact_companies DROP CONSTRAINT contact_companies_source_check;
ALTER TABLE contact_companies ADD CONSTRAINT contact_companies_source_check CHECK(source IN ('api','inbox','messenger','merge'));
DROP TABLE import_admins;
DROP TABLE import_map;
DROP TABLE import_runs;
DROP TABLE import_connections;
DELETE FROM workspace_features WHERE name='import_v1';

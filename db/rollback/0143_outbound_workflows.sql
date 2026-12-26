-- Rollback for 0143_outbound_workflows: the earlier code knows neither the new triggers and step nor a
-- series only a workflow starts, and would list a workflow's own message as one of Outbound's. Workflows
-- using them are paused, runs of theirs still waiting are ended, those series are paused, and those
-- messages archived. The tables and columns stay, and are ignored.
WITH theirs AS (
 SELECT w.workspace_id,w.id FROM workflows w JOIN workflow_versions v ON v.workspace_id=w.workspace_id AND v.workflow_id=w.id AND v.version=w.live_version
 WHERE v.definition->'trigger'->>'type' IN ('segment_entered','segment_left') OR v.definition->'trigger'->'options' ? 'open'
  OR jsonb_path_exists(v.definition,'$.paths[*].steps[*] ? (@.type == "series_start")'))
UPDATE workflows w SET state='paused',version=w.version+1,updated_at=now() FROM theirs t WHERE t.workspace_id=w.workspace_id AND t.id=w.id AND w.state='live';
UPDATE workflow_runs r SET status='failed',error='Its workflow uses something that was turned off.',wait=NULL,wait_until=NULL,ended_at=now(),version=r.version+1
 FROM workflow_versions v WHERE v.workspace_id=r.workspace_id AND v.workflow_id=r.workflow_id AND v.version=r.workflow_version AND r.status IN ('running','waiting')
  AND (r.trigger IN ('segment_entered','segment_left') OR v.definition->'trigger'->'options' ? 'open' OR jsonb_path_exists(v.definition,'$.paths[*].steps[*] ? (@.type == "series_start")'));
UPDATE outbound_series s SET state='paused',paused_at=now(),updated_at=now() FROM outbound_series_versions v
 WHERE v.workspace_id=s.workspace_id AND v.series_id=s.id AND v.version=s.live_version AND s.state='live' AND v.definition->'entry'->>'on'='workflow';
UPDATE outbound_messages SET state='archived',updated_at=now() WHERE workflow_id IS NOT NULL AND state<>'archived';

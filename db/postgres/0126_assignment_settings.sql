-- Settings › Inbox › Assignments › General (docs/SETTINGS_STEP6.md), behind `assignments_general_v1`.
-- One row per workspace. With no row, or the flag off, Relay behaves as before: no default assignee,
-- a reply doesn't assign, and teammates see who else is viewing.
CREATE TABLE assignment_settings (
 workspace_id text PRIMARY KEY REFERENCES workspace(id),
 -- Where a new inbound conversation goes when nothing else takes it: a team inbox or a teammate, or
 -- neither. Not foreign keys: a team or teammate that goes is skipped when the default is applied.
 default_team_id text,
 default_teammate_id text,
 assign_on_reply boolean NOT NULL DEFAULT false,
 show_presence boolean NOT NULL DEFAULT true,
 updated_at timestamptz NOT NULL DEFAULT now(), updated_by text,
 CHECK (default_team_id IS NULL OR default_teammate_id IS NULL));

ALTER TABLE assignment_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE assignment_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON assignment_settings USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));

-- Administrative: its changes are in the audit log.
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE ON assignment_settings FOR EACH ROW EXECUTE FUNCTION audit_row('assignment_settings','workspace','workspace_id','');

INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'assignments_general_v1',false FROM workspace ON CONFLICT DO NOTHING;

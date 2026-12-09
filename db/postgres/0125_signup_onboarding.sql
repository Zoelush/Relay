-- Phase 17 L1b (docs/LAUNCH_PLAN.md, decisions 1, 2 and 10 to 13; docs/LAUNCH_STEP2.md): self-serve
-- sign-up, the first run and the "Get set up" checklist.
--
-- Sign-up requests live in a tenant of their own, '__signups__', like the addresses: row-level
-- security, no workspace row. A request holds the email, the company name and the address it asked
-- for, the hash of its single-use link, and a keyed hash of the address it came from (never the IP
-- itself), so the rate limits are counted from these rows. Requests are pruned two days after
-- they're made.
CREATE TABLE signup_requests (
 workspace_id text NOT NULL CHECK(workspace_id='__signups__'),
 id text NOT NULL,
 email text NOT NULL,
 company text NOT NULL,
 address text NOT NULL CHECK(address ~ '^[a-z][a-z0-9-]{1,38}[a-z0-9]$' AND address NOT LIKE '%--%'),
 token_hash text,
 ip_hash text NOT NULL,
 outcome text NOT NULL CHECK(outcome IN ('sent','capped')),
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 used_at timestamptz,
 target text,
 PRIMARY KEY(workspace_id,id),
 CHECK((outcome='sent') = (token_hash IS NOT NULL)));
CREATE UNIQUE INDEX signup_requests_token ON signup_requests(workspace_id,token_hash) WHERE token_hash IS NOT NULL;
CREATE INDEX signup_requests_ip ON signup_requests(workspace_id,ip_hash,created_at);
CREATE INDEX signup_requests_email ON signup_requests(workspace_id,email,created_at);
CREATE INDEX signup_requests_address ON signup_requests(workspace_id,address,expires_at) WHERE used_at IS NULL;
CREATE INDEX signup_requests_used ON signup_requests(workspace_id,used_at) WHERE used_at IS NOT NULL;
CREATE INDEX signup_requests_capped ON signup_requests(workspace_id,created_at) WHERE outcome='capped';
ALTER TABLE signup_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE signup_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON signup_requests USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));

-- The verification email goes through the one alert email path, from the sign-up tenant.
ALTER TABLE email_alerts ADD COLUMN signup_request_id text;
ALTER TABLE email_alerts DROP CONSTRAINT email_alerts_kind_check;
ALTER TABLE email_alerts ADD CONSTRAINT email_alerts_kind_check CHECK(kind IN ('incident','webhook_disabled','invitation','usage','billing','ops','signup'));
ALTER TABLE email_alerts DROP CONSTRAINT email_alerts_kind_fields;
ALTER TABLE email_alerts ADD CONSTRAINT email_alerts_kind_fields CHECK((kind='incident') = (incident_id IS NOT NULL) AND (kind='webhook_disabled') = (webhook_subscription_id IS NOT NULL) AND (kind='invitation') = (invitation_id IS NOT NULL) AND (kind='usage') = (usage_alert_id IS NOT NULL) AND (kind='billing') = (billing_alert_id IS NOT NULL) AND (kind='ops') = (ops_alert_id IS NOT NULL AND ops_event IS NOT NULL) AND (kind='signup') = (signup_request_id IS NOT NULL));

-- A workspace made by createWorkspace (L1a's operator command or L1b's sign-up) has a row here: its
-- first run is due until someone answers it. Workspaces made before have none, so nothing changes
-- for them. Each teammate's dismissal of the checklist is their own.
CREATE TABLE workspace_onboarding (
 workspace_id text NOT NULL REFERENCES workspace(id),
 first_run_done_at timestamptz,
 first_run_by text,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id));
CREATE TABLE checklist_dismissals (
 workspace_id text NOT NULL REFERENCES workspace(id),
 teammate_id text NOT NULL,
 dismissed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,teammate_id),
 FOREIGN KEY(workspace_id,teammate_id) REFERENCES teammates(workspace_id,id) ON DELETE CASCADE);
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['workspace_onboarding','checklist_dismissals'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant ON %I USING(workspace_id=current_setting(''relay.workspace_id'',true)) WITH CHECK(workspace_id=current_setting(''relay.workspace_id'',true))',t);
 END LOOP; END $$;

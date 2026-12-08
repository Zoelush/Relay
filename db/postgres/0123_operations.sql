-- Phase 17 O2 (docs/OBSERVABILITY_PLAN.md, decisions 9 to 12): per-minute rollups, the Operations
-- page's staff sign-in and alerts. Additive.
--
-- Everything here lives in the reserved tenant `relay-ops`, under the same row-level security as
-- any workspace. The workspace a row describes is its `subject`, empty for the whole service.

-- One signal's minute: how many, how many bad (failed, or slower than its objective), and
-- cumulative latency buckets for the signals that have a latency.
CREATE TABLE ops_minutes (
 workspace_id text NOT NULL CHECK(workspace_id='relay-ops'),
 signal text NOT NULL CHECK(signal ~ '^[a-z_]{1,40}$'), subject text NOT NULL DEFAULT '', minute timestamptz NOT NULL,
 total bigint NOT NULL DEFAULT 0 CHECK(total>=0), bad bigint NOT NULL DEFAULT 0 CHECK(bad>=0),
 under_100 bigint NOT NULL DEFAULT 0, under_300 bigint NOT NULL DEFAULT 0, under_1000 bigint NOT NULL DEFAULT 0,
 under_2000 bigint NOT NULL DEFAULT 0, under_5000 bigint NOT NULL DEFAULT 0,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,signal,subject,minute));
CREATE INDEX ops_minutes_at ON ops_minutes(workspace_id,minute);
-- The same, by hour, kept about 400 days (minutes are kept 14).
CREATE TABLE ops_hours (
 workspace_id text NOT NULL CHECK(workspace_id='relay-ops'),
 signal text NOT NULL CHECK(signal ~ '^[a-z_]{1,40}$'), subject text NOT NULL DEFAULT '', hour timestamptz NOT NULL,
 total bigint NOT NULL DEFAULT 0 CHECK(total>=0), bad bigint NOT NULL DEFAULT 0 CHECK(bad>=0),
 under_100 bigint NOT NULL DEFAULT 0, under_300 bigint NOT NULL DEFAULT 0, under_1000 bigint NOT NULL DEFAULT 0,
 under_2000 bigint NOT NULL DEFAULT 0, under_5000 bigint NOT NULL DEFAULT 0,
 PRIMARY KEY(workspace_id,signal,subject,hour));
CREATE INDEX ops_hours_at ON ops_hours(workspace_id,hour);
-- When each periodic piece last ran (the alert check runs once a minute, whichever sweep claims it).
CREATE TABLE ops_marks (
 workspace_id text NOT NULL CHECK(workspace_id='relay-ops'), name text NOT NULL, at timestamptz NOT NULL,
 PRIMARY KEY(workspace_id,name));
-- Alerts: one open per rule and subject; resolved after two normal checks in a row.
CREATE TABLE ops_alerts (
 workspace_id text NOT NULL CHECK(workspace_id='relay-ops'), id text NOT NULL,
 rule text NOT NULL CHECK(rule ~ '^[a-z_]{1,40}(:[a-z_]{1,40})?$'), subject text NOT NULL DEFAULT '',
 severity text NOT NULL CHECK(severity IN ('urgent','warning')),
 value double precision NOT NULL, threshold double precision NOT NULL, volume bigint NOT NULL DEFAULT 0,
 opened_at timestamptz NOT NULL DEFAULT now(), checked_at timestamptz NOT NULL DEFAULT now(),
 normal_checks integer NOT NULL DEFAULT 0, resolved_at timestamptz,
 PRIMARY KEY(workspace_id,id));
CREATE UNIQUE INDEX ops_alerts_open ON ops_alerts(workspace_id,rule,subject) WHERE resolved_at IS NULL;
CREATE INDEX ops_alerts_recent ON ops_alerts(workspace_id,opened_at DESC);
-- Staff sign-in at /ops: a login in progress (OIDC, bound to the browser by its cookie), then a session.
CREATE TABLE ops_logins (
 workspace_id text NOT NULL CHECK(workspace_id='relay-ops'), id text NOT NULL, token_hash text NOT NULL,
 state text NOT NULL, nonce text NOT NULL, verifier text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, used_at timestamptz,
 PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,token_hash));
CREATE TABLE ops_sessions (
 workspace_id text NOT NULL CHECK(workspace_id='relay-ops'), id text NOT NULL, token_hash text NOT NULL,
 email text NOT NULL, subject text NOT NULL, ip text, user_agent text,
 created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL, revoked_at timestamptz,
 PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,token_hash));
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['ops_minutes','ops_hours','ops_marks','ops_alerts','ops_logins','ops_sessions'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant ON %I USING(workspace_id=current_setting(''relay.workspace_id'',true)) WITH CHECK(workspace_id=current_setting(''relay.workspace_id'',true))',t);
 END LOOP;
END $$;

-- An alert's opening and resolving go to the on-call address through the one alert email path.
ALTER TABLE email_alerts ADD COLUMN ops_alert_id text;
ALTER TABLE email_alerts ADD COLUMN ops_event text CHECK(ops_event IN ('opened','resolved'));
ALTER TABLE email_alerts DROP CONSTRAINT email_alerts_kind_check;
ALTER TABLE email_alerts ADD CONSTRAINT email_alerts_kind_check CHECK(kind IN ('incident','webhook_disabled','invitation','usage','billing','ops'));
ALTER TABLE email_alerts DROP CONSTRAINT email_alerts_kind_fields;
ALTER TABLE email_alerts ADD CONSTRAINT email_alerts_kind_fields CHECK((kind='incident') = (incident_id IS NOT NULL) AND (kind='webhook_disabled') = (webhook_subscription_id IS NOT NULL) AND (kind='invitation') = (invitation_id IS NOT NULL) AND (kind='usage') = (usage_alert_id IS NOT NULL) AND (kind='billing') = (billing_alert_id IS NOT NULL) AND (kind='ops') = (ops_alert_id IS NOT NULL AND ops_event IS NOT NULL));
CREATE UNIQUE INDEX email_alerts_ops ON email_alerts(workspace_id,ops_alert_id,ops_event,address) WHERE ops_alert_id IS NOT NULL;

-- What the sweep reads each minute, one index range per workspace and table.
CREATE INDEX IF NOT EXISTS jobs_ai_reply_created ON jobs(workspace_id,created_at) WHERE kind='ai.reply';
CREATE INDEX IF NOT EXISTS channel_deliveries_finished ON channel_deliveries(workspace_id,created_at) WHERE status IN ('sent','delivered','read','failed');
CREATE INDEX IF NOT EXISTS webhook_attempts_at ON webhook_attempts(workspace_id,attempted_at);
CREATE INDEX IF NOT EXISTS ai_answers_created ON ai_answers(workspace_id,created_at);
CREATE INDEX IF NOT EXISTS outbound_entries_waiting ON outbound_entries(workspace_id,due_at) WHERE status='pending';

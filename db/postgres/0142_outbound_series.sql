-- Outbound series (phase 13, step O9a, docs/OUTBOUND_STEP15.md), behind `outbound_series_v1`
-- (with `outbound_v1` and `segments_v1`). Additive.

-- A series: its draft and where its blocks are on the canvas, and the version live now. Its messages
-- are outbound messages of its own (`outbound_messages.series_id`). `paused_at` is since when it's
-- held, and `checked_at` when everyone in it was last checked against who it's for.
CREATE TABLE outbound_series (
 workspace_id text NOT NULL, id text NOT NULL, name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
 state text NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','live','paused','archived')),
 draft jsonb NOT NULL, layout jsonb NOT NULL DEFAULT '{}', draft_revision integer NOT NULL DEFAULT 0, draft_by text,
 live_version integer, paused_at timestamptz, checked_at timestamptz,
 created_by text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 updated_by text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,id));

-- What was published. Someone in a series finishes the version they started.
CREATE TABLE outbound_series_versions (
 workspace_id text NOT NULL, series_id text NOT NULL, version integer NOT NULL, definition jsonb NOT NULL,
 published_by text NOT NULL, published_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,series_id,version), FOREIGN KEY(workspace_id,series_id) REFERENCES outbound_series(workspace_id,id));
CREATE TRIGGER immutable_outbound_series_versions BEFORE UPDATE OR DELETE ON outbound_series_versions FOR EACH ROW EXECUTE FUNCTION reject_part_mutation();

-- Someone's time through a series: the block they're at (`arrived_at`), the entry of the message
-- they're waiting on, until when they wait (`deadline`), and when to look at them next (`due_at`).
-- `run` counts their times through. The control group is written here once and gets nothing.
CREATE TABLE outbound_series_members (
 workspace_id text NOT NULL, id text NOT NULL, series_id text NOT NULL, version integer NOT NULL, contact_id text NOT NULL,
 run integer NOT NULL CHECK(run>=1), status text NOT NULL CHECK(status IN ('active','finished','left','control')),
 reason text NOT NULL DEFAULT '', block_id text, arrived_at timestamptz, entry_id text, deadline timestamptz, due_at timestamptz,
 steps integer NOT NULL DEFAULT 0, entered_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz,
 PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,series_id,contact_id,run),
 FOREIGN KEY(workspace_id,series_id,version) REFERENCES outbound_series_versions(workspace_id,series_id,version),
 FOREIGN KEY(workspace_id,contact_id) REFERENCES contacts(workspace_id,id));
CREATE UNIQUE INDEX outbound_series_members_active ON outbound_series_members(workspace_id,series_id,contact_id) WHERE status='active';
CREATE INDEX outbound_series_members_due ON outbound_series_members(workspace_id,due_at) WHERE status='active';
CREATE INDEX outbound_series_members_contact ON outbound_series_members(workspace_id,contact_id);
CREATE INDEX outbound_series_members_series ON outbound_series_members(workspace_id,series_id,status,entered_at DESC);

-- Each block they've left: which way they went, and why (rules by name and whether each held, never
-- the person's own values).
CREATE TABLE outbound_series_steps (
 workspace_id text NOT NULL, member_id text NOT NULL, seq integer NOT NULL, series_id text NOT NULL, block_id text NOT NULL,
 way text NOT NULL DEFAULT '', why jsonb NOT NULL DEFAULT '{}', arrived_at timestamptz NOT NULL, left_at timestamptz NOT NULL,
 PRIMARY KEY(workspace_id,member_id,seq), FOREIGN KEY(workspace_id,member_id) REFERENCES outbound_series_members(workspace_id,id));
CREATE INDEX outbound_series_steps_block ON outbound_series_steps(workspace_id,series_id,block_id,way);

-- A message a series owns, and the person's time through it that an entry belongs to.
ALTER TABLE outbound_messages ADD COLUMN series_id text;
CREATE INDEX outbound_messages_series ON outbound_messages(workspace_id,series_id) WHERE series_id IS NOT NULL;
ALTER TABLE outbound_entries ADD COLUMN series_member_id text;

-- Something happened to a series' message (it was sent, seen, clicked...): whoever is waiting on it is
-- looked at next.
CREATE FUNCTION outbound_series_woken() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
 UPDATE outbound_series_members SET due_at=now() WHERE workspace_id=NEW.workspace_id AND id=NEW.series_member_id AND status='active';
 RETURN NULL;
END $$;
CREATE TRIGGER outbound_series_woken AFTER UPDATE OF status,seen_at,clicked_at,replied_at,finished_at ON outbound_entries FOR EACH ROW
 WHEN (NEW.series_member_id IS NOT NULL AND (NEW.status,NEW.seen_at,NEW.clicked_at,NEW.replied_at,NEW.finished_at) IS DISTINCT FROM (OLD.status,OLD.seen_at,OLD.clicked_at,OLD.replied_at,OLD.finished_at))
 EXECUTE FUNCTION outbound_series_woken();

DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['outbound_series','outbound_series_versions','outbound_series_members','outbound_series_steps'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant ON %I USING(workspace_id=current_setting(''relay.workspace_id'',true)) WITH CHECK(workspace_id=current_setting(''relay.workspace_id'',true))',t);
 END LOOP;
END $$;

INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'outbound_series_v1',false FROM workspace ON CONFLICT DO NOTHING;

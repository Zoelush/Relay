-- Outbound product tours (phase 13, step O8a, docs/OUTBOUND_STEP13.md), behind `outbound_tour_v1`
-- (with `outbound_v1` and `segments_v1`). Additive: the type check widens so existing rows pass.

-- An eleventh type of message: a tour of the customer's own site.
ALTER TABLE outbound_messages DROP CONSTRAINT outbound_messages_type_check;
ALTER TABLE outbound_messages ADD CONSTRAINT outbound_messages_type_check CHECK(type IN ('chat','banner','email','post','sms','whatsapp','news','survey','tooltip','checklist','tour'));

-- `asked`: they started it themselves, so it counts against no limit. The rest is where they are in
-- it: the step last shown, when, and how it stands (it finished, they closed it, or a step's element
-- wasn't there).
ALTER TABLE outbound_entries ADD COLUMN asked boolean NOT NULL DEFAULT false,
 ADD COLUMN tour_state text CHECK(tour_state IN ('running','finished','closed','missing')),
 ADD COLUMN tour_step text, ADD COLUMN tour_at timestamptz;

-- One row per person and step, for the version they last met it in: when it was shown, when and
-- where its element wasn't there, and which of its buttons they pressed. A first step that isn't
-- there is kept here too, before anyone has an entry.
CREATE TABLE outbound_tour_steps (
 workspace_id text NOT NULL, message_id text NOT NULL, contact_id text NOT NULL, step_id text NOT NULL,
 version integer NOT NULL, shown_at timestamptz, missing_at timestamptz, missing_page text, choice integer,
 PRIMARY KEY(workspace_id,message_id,contact_id,step_id), FOREIGN KEY(workspace_id,message_id) REFERENCES outbound_messages(workspace_id,id));
CREATE INDEX outbound_tour_steps_contact ON outbound_tour_steps(workspace_id,contact_id);

ALTER TABLE outbound_tour_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE outbound_tour_steps FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON outbound_tour_steps USING(workspace_id=current_setting('relay.workspace_id',true)) WITH CHECK(workspace_id=current_setting('relay.workspace_id',true));

INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'outbound_tour_v1',false FROM workspace ON CONFLICT DO NOTHING;

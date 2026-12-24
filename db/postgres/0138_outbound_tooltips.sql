-- Outbound tooltips (phase 13, step O7a, docs/OUTBOUND_STEP11.md), behind `outbound_tooltip_v1` (with
-- `outbound_v1` and `segments_v1`). Additive: the type check widens so existing rows pass.

-- A ninth type of message: a tooltip on an element of the customer's page.
ALTER TABLE outbound_messages DROP CONSTRAINT outbound_messages_type_check;
ALTER TABLE outbound_messages ADD CONSTRAINT outbound_messages_type_check CHECK(type IN ('chat','banner','email','post','sms','whatsapp','news','survey','tooltip'));

-- Whether a person's page had the element: for which version, when it was last found, and when and
-- on which page (without its query) it last wasn't.
ALTER TABLE outbound_entries ADD COLUMN anchor_version integer, ADD COLUMN anchor_found_at timestamptz,
 ADD COLUMN anchor_missing_at timestamptz, ADD COLUMN anchor_missing_page text CHECK(length(anchor_missing_page)<=500);

INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'outbound_tooltip_v1',false FROM workspace ON CONFLICT DO NOTHING;

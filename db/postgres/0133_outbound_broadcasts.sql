-- Outbound broadcasts over SMS and WhatsApp (phase 13, step O4c, docs/OUTBOUND_STEP6.md), behind
-- `outbound_broadcast_v1` (with `outbound_v1`, `segments_v1`, `channels_v1` and the channel's own
-- flag). Additive: the type check widens so existing rows pass. A broadcast's entry is delivered as
-- an email's is (a `campaign` delivery of the entry), so nothing else changes shape.

-- Two more types of message: a text, and a WhatsApp template.
ALTER TABLE outbound_messages DROP CONSTRAINT outbound_messages_type_check;
ALTER TABLE outbound_messages ADD CONSTRAINT outbound_messages_type_check CHECK(type IN ('chat','banner','email','post','sms','whatsapp'));

-- Replies are found by the number a broadcast went to, within a week of sending it.
CREATE INDEX IF NOT EXISTS channel_deliveries_campaign_address ON channel_deliveries(workspace_id,channel,address,created_at) WHERE outbound_entry_id IS NOT NULL;

INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'outbound_broadcast_v1',false FROM workspace ON CONFLICT DO NOTHING;

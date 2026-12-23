-- Outbound A/B tests (phase 13, step O5, docs/OUTBOUND_STEP7.md), behind `outbound_ab_v1` (with
-- `outbound_v1`). Additive: a test is part of a message's definition (its version B, the rate it
-- expects and the difference it looks for, and the sample size fixed as it goes live), so the only
-- change of shape is the entry's variant, which can now be A or B as well as the message and the
-- control group.
ALTER TABLE outbound_entries DROP CONSTRAINT outbound_entries_variant_check;
ALTER TABLE outbound_entries ADD CONSTRAINT outbound_entries_variant_check CHECK(variant IN ('message','control','a','b'));

INSERT INTO workspace_features(workspace_id,name,enabled) SELECT id,'outbound_ab_v1',false FROM workspace ON CONFLICT DO NOTHING;

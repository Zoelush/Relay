-- Phase 17 S2 (docs/SCALE_STEP2.md, plan docs/SCALE_PLAN.md): priority lanes and backpressure. Additive.
--
-- Each job's lane, from its kind (server/job-lanes.ts, set by enqueueJob): interactive is taken
-- first, then background, then bulk, and a bulk job gives way to interactive work waiting in its
-- workspace (decisions 7, 8 and 10). `not_before` holds a job's next step back (outbound's pace,
-- decision 9). `yielded_at` is when a bulk job first gave way, so it never waits indefinitely.
ALTER TABLE jobs ADD COLUMN lane text NOT NULL DEFAULT 'background' CHECK(lane IN ('interactive','background','bulk'));
ALTER TABLE jobs ADD COLUMN not_before timestamptz;
ALTER TABLE jobs ADD COLUMN yielded_at timestamptz;
-- Jobs waiting when this runs are given their lanes. Finished ones stay background, unread.
UPDATE jobs SET lane='interactive' WHERE state IN ('queued','running') AND kind IN ('ai.reply','channel.deliver','email.receive','sms.receive','whatsapp.receive','meta.receive','community.receive','attachment.scan','messenger.asset.process','workflow.start','workflow.resume','procedure.resume','voice.record','voice.search','voice.buy','voice.number','sms.number','connector.test','ai.provider.test');
UPDATE jobs SET lane='bulk' WHERE state IN ('queued','running') AND kind IN ('import.run','outbound.launch','analytics.project','api.export','audit.export','retention.apply','help.brand.import','knowledge.sync.run');
-- "Is interactive work waiting here?" and "how many bulk jobs are running here?", asked at every claim.
CREATE INDEX jobs_lane_waiting ON jobs(workspace_id,lane,created_at) WHERE state IN ('queued','running');

-- Outbound's ceiling (decision 12): people entered a minute per workspace. Settings › Outbound can
-- lower it; 6,000 is the most until plans set their own.
ALTER TABLE outbound_settings ADD COLUMN max_per_minute integer NOT NULL DEFAULT 6000 CHECK(max_per_minute BETWEEN 100 AND 6000);

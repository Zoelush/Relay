-- Rollback for 0119_job_lanes: the earlier code takes jobs oldest first in one queue and doesn't
-- pace outbound launches. Waiting jobs keep running.
ALTER TABLE outbound_settings DROP COLUMN max_per_minute;
DROP INDEX jobs_lane_waiting;
ALTER TABLE jobs DROP COLUMN yielded_at;
ALTER TABLE jobs DROP COLUMN not_before;
ALTER TABLE jobs DROP COLUMN lane;

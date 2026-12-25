-- Rollback for 0142_outbound_series: the earlier code has no series, and would list a series' messages
-- as its own. They're archived, so nothing waiting is sent. Live series are paused, which holds
-- everyone where they are. The tables, columns and trigger stay, and are ignored.
UPDATE outbound_messages SET state='archived',updated_at=now() WHERE series_id IS NOT NULL AND state<>'archived';
UPDATE outbound_series SET state='paused',paused_at=now(),updated_at=now() WHERE state='live';

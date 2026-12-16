-- Rollback for 0128_copilot_summaries: the earlier code neither reads nor writes the two tables, so
-- they stay, unused. Automatic summaries' calls have no teammate, which K1's check refused: that
-- check isn't put back, so the records stay valid. No queued summary job runs after rolling back
-- (the earlier code has no handler for `copilot.summary`; such a job fails and is dead-lettered).
UPDATE jobs SET state='failed' WHERE kind='copilot.summary' AND state='queued';

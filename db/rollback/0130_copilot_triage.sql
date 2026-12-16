-- Rollback for 0130_copilot_triage: the earlier code neither reads nor writes the two tables, so they
-- stay, unused, and the looser check stays so the recorded calls stay valid. A title copilot set keeps
-- `title_source='copilot'`, which the earlier code treats like any title it didn't write. No queued
-- title-and-topic job runs after rolling back (the earlier code has no handler for `copilot.triage`).
UPDATE jobs SET state='failed' WHERE kind='copilot.triage' AND state='queued';

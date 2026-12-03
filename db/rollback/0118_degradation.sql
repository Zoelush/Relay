-- Rollback for 0118_degradation: the earlier code has no breaker and doesn't record what an answer
-- did without. A failing model goes back to being retried by the job.
ALTER TABLE ai_answers DROP COLUMN degraded;
DROP TABLE ai_breakers;

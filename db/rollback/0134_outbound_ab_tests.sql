-- Rollback for 0134_outbound_ab_tests: the earlier code reads only the message and the control
-- group, and ignores a definition's test (everyone then gets version A). Entries in A or B become
-- the message's, so its numbers and the goal against the control group still count them (the
-- test's own readout is lost). The variant check is left wide, as the tenant role can't alter it.
UPDATE outbound_entries SET variant='message' WHERE variant IN ('a','b');

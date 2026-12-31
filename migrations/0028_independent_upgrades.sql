-- Every device now has its own upgrade job, so a failure no longer holds back the others.
ALTER TABLE rollout_targets DROP CONSTRAINT rollout_targets_state_check;
ALTER TABLE rollout_targets ADD CONSTRAINT rollout_targets_state_check
    CHECK (state IN ('pending','running','failed','success','canceled'));
-- Nothing reads the wave any more. It stays, so the previous server still works.
ALTER TABLE rollout_targets ALTER COLUMN wave SET DEFAULT 1;
-- These were skipped because another device failed. They must not start now.
UPDATE rollout_targets t SET state='canceled' WHERE state='pending' AND EXISTS (
    SELECT FROM rollout_targets other WHERE other.rollout=t.rollout AND other.state='failed');

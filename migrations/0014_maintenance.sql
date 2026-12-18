ALTER TABLE device_access ADD COLUMN maintenance jsonb;
ALTER TABLE rollout_targets ADD COLUMN wake_sent boolean NOT NULL DEFAULT false;

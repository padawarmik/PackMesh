ALTER TABLE device_access ADD COLUMN removal_supported boolean NOT NULL DEFAULT false;
ALTER TABLE operations ADD COLUMN removal jsonb, ADD COLUMN removal_revision bigint;

-- When each missing package was first reported missing, in seconds since the epoch.
ALTER TABLE device_access ADD COLUMN missing_since jsonb NOT NULL DEFAULT '{}';

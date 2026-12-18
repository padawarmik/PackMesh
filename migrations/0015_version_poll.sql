-- Keep the attempted binary separate from both the reported version and
-- the normal sync clock. A later report supersedes this retry marker.
ALTER TABLE device_access
    ADD COLUMN attempted_version text,
    ADD COLUMN version_attempt_at timestamptz;

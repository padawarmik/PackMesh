-- Published configs live in the profiles document. A device reports their state and
-- can propose its own files, which wait here until an administrator publishes them.
ALTER TABLE device_access
    ADD COLUMN configs jsonb,
    ADD COLUMN config_drafts jsonb NOT NULL DEFAULT '{}';

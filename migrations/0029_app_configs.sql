-- Published configs live in the profiles document. A device reports their state. Files an
-- administrator fetched from it wait in config_drafts until they are published.
ALTER TABLE device_access
    ADD COLUMN configs jsonb,
    ADD COLUMN config_drafts jsonb NOT NULL DEFAULT '{}',
    ADD COLUMN config_requests jsonb NOT NULL DEFAULT '{}';

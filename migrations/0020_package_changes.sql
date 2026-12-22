-- Differences between consecutive inventories. Reports only carry the current
-- state, so history starts with the first report after this migration.
CREATE TABLE package_changes (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    device text NOT NULL,
    reported_at timestamptz NOT NULL DEFAULT now(),
    source text NOT NULL,
    name text NOT NULL,
    old_version text,
    new_version text,
    CHECK (old_version IS DISTINCT FROM new_version)
);
CREATE INDEX device_package_changes ON package_changes(device, id DESC);

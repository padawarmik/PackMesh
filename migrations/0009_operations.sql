ALTER TABLE device_access ADD COLUMN last_attempt timestamptz;

CREATE TABLE operations (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    device text,
    actor text NOT NULL,
    action text NOT NULL,
    requested_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz,
    finished_at timestamptz,
    result text NOT NULL,
    CHECK ((finished_at IS NULL) = (result IN ('queued','running')))
);
CREATE UNIQUE INDEX one_sync_per_device ON operations(device) WHERE finished_at IS NULL;
CREATE INDEX latest_sync ON operations(device,id DESC) WHERE action IN ('sync','scheduled','cli');
CREATE INDEX apply_failures ON operations(device) WHERE result='apply_failed';

-- A request must never cross an enrollment boundary, even during CLI publish.
CREATE FUNCTION cancel_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE operations SET result='access_changed', finished_at=now()
    WHERE device=OLD.name AND finished_at IS NULL;
    RETURN NULL;
END $$;
CREATE TRIGGER cancel_sync AFTER DELETE OR UPDATE OF token_hash ON device_access
FOR EACH ROW EXECUTE FUNCTION cancel_sync();

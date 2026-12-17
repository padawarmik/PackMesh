ALTER TABLE device_access ADD COLUMN update_status text
    CHECK (update_status IN ('updated','failed','blocked','waiting','current'));

-- A canary decision is an audit event, not an outstanding sync. Reuse the
-- runtime role's operations grants; never recycle the slot on revocation.
ALTER TABLE operations ADD COLUMN canary_version text;
CREATE UNIQUE INDEX one_agent_canary ON operations(canary_version)
    WHERE canary_version IS NOT NULL;

CREATE FUNCTION stop_agent_canary() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE operations SET result='access_changed', finished_at=now()
    WHERE device=OLD.name AND canary_version IS NOT NULL AND result IN ('selected','offered');
    RETURN NULL;
END $$;
CREATE TRIGGER stop_agent_canary AFTER DELETE OR UPDATE OF token_hash ON device_access
FOR EACH ROW EXECUTE FUNCTION stop_agent_canary();

ALTER TABLE device_access ADD COLUMN reported_mode text
    CHECK (reported_mode IN ('read_only', 'manual', 'auto'));

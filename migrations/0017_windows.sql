ALTER TABLE device_access DROP CONSTRAINT device_access_platform_check,
    ADD CONSTRAINT device_access_platform_check CHECK (platform IN ('arch', 'debian', 'ubuntu', 'windows'));

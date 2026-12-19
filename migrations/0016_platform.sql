ALTER TABLE device_access ADD COLUMN platform text CHECK (platform IN ('arch', 'debian', 'ubuntu'));

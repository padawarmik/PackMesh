-- Packages to remove after this one, and the names that failed before it in the same
-- request. Finishing the operation queues the next.
ALTER TABLE operations ADD COLUMN removal_next jsonb, ADD COLUMN removal_failed jsonb;
-- The dashboard reads the latest uninstall of every device. Most operations are syncs.
CREATE INDEX latest_removal ON operations(device,id DESC) WHERE action='remove';

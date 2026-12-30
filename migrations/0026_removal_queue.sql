-- Packages to remove after this one, and the names that failed before it in the same
-- request. Finishing the operation queues the next.
ALTER TABLE operations ADD COLUMN removal_next jsonb, ADD COLUMN removal_failed jsonb;

-- Packages to remove after this one. Finishing the operation queues the next.
ALTER TABLE operations ADD COLUMN removal_next jsonb;

-- The dashboard also shows removals as the latest operation. A partial index
-- is only usable when it covers every action in the query.
DROP INDEX latest_sync;
CREATE INDEX latest_sync ON operations(device,id DESC) WHERE action IN ('sync','scheduled','cli','remove');

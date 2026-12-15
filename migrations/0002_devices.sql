CREATE TABLE device_access (
    name text PRIMARY KEY,
    code_hash bytea,
    expires_at timestamptz,
    token_hash bytea,
    last_seen timestamptz,
    revision bigint REFERENCES profile_revisions(revision),
    missing text[] NOT NULL DEFAULT '{}'
);

CREATE TABLE profile_revisions (
    revision bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    published_at timestamptz NOT NULL DEFAULT now(),
    profiles jsonb NOT NULL CHECK (jsonb_typeof(profiles) = 'object')
);

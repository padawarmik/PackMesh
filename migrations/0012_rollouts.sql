CREATE SEQUENCE rollout_id;
CREATE TABLE rollout_targets (
    rollout bigint NOT NULL,
    starts bigint NOT NULL,
    ends bigint NOT NULL CHECK (ends > starts),
    wave smallint NOT NULL CHECK (wave BETWEEN 1 AND 3),
    name text NOT NULL,
    enrollment bytea NOT NULL,
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','running','failed','success')),
    snapshot bigint,
    PRIMARY KEY (rollout, name)
);

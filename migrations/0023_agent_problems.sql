-- What agents could not do, with the end of the installer output. A repeated problem
-- updates its row, so a package that fails on every sync takes one entry.
CREATE TABLE agent_problems (
    device text NOT NULL,
    summary text NOT NULL,
    details text NOT NULL,
    count integer NOT NULL DEFAULT 1,
    first_at timestamptz NOT NULL DEFAULT now(),
    last_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (device, summary)
);

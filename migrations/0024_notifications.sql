-- What was already sent to ntfy and is still true. A restart must not repeat it.
CREATE TABLE notifications (
    kind text NOT NULL,
    device text NOT NULL,
    item text NOT NULL,
    sent_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, device, item)
);

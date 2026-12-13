-- KONTO-31. The queue survives the account, not the acknowledgement.
-- Store no name, login token or callback credentials.
CREATE TABLE hub_removal (
    person UUID NOT NULL,
    target TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (person, target)
);
CREATE INDEX hub_removal_next ON hub_removal (next_attempt);

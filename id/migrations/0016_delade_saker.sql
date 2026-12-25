-- Modulerna i CAD och stationerna i Synk som ID delar per person (KONTO-03, KONTO-36). The app
-- that owns the thing says its name and its owner, so that ID knows who may hand out its roles;
-- the roles and the invitations are in role_grant and invitation, as for a fleet (KONTO-09).
CREATE TABLE owned_resource (
    kind text NOT NULL CHECK (kind IN ('module', 'station')),
    id text NOT NULL CHECK (length(id) BETWEEN 1 AND 80),
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
    owner_kind text NOT NULL CHECK (owner_kind IN ('person', 'club')),
    owner_id uuid NOT NULL,
    link text NOT NULL CHECK (length(link) BETWEEN 1 AND 300),
    kept_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, id)
);

CREATE INDEX owned_resource_by_owner ON owned_resource (owner_id);

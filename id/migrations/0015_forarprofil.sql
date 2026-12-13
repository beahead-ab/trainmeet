-- LOK-16. An account's optional driver profile, separate from the login name.
CREATE TABLE driver_card (
    person_id uuid PRIMARY KEY REFERENCES person (id) ON DELETE CASCADE,
    version uuid NOT NULL,
    profile jsonb NOT NULL
);

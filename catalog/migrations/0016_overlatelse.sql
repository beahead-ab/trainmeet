-- Överlåtelse (CAT-216, C26): the new owner accepts before the vehicle moves.
--
-- Until then the vehicle stays as it is. The offer names the new owner by account, or, when
-- the owner writes an e-mail address, by a keyed hash of that address. The address itself is
-- never stored. The hash uses the same pepper as a waiting fleet, with its own prefix, so the
-- two cannot be paired. When the person logs in with the verified address the offer becomes
-- theirs to answer, and the hash goes.
--
-- One vehicle has at most one pending offer. Accepting, declining and cancelling are kept, so
-- the same request again gives the same result.

CREATE TABLE vehicle_transfer (
    id uuid PRIMARY KEY,
    vehicle_id uuid NOT NULL REFERENCES vehicle (id) ON DELETE CASCADE,
    from_owner uuid NOT NULL,
    -- The person who sent the offer. Accepting needs someone else (CAT-216).
    offered_by uuid NOT NULL,
    to_owner uuid,
    email_hash bytea CHECK (email_hash IS NULL OR length(email_hash) = 32),
    status text NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'accepted', 'declined', 'cancelled')
    ),
    created_at timestamptz NOT NULL DEFAULT now(),
    answered_at timestamptz,
    CHECK (
        status <> 'pending'
        OR (to_owner IS NOT NULL AND email_hash IS NULL)
        OR (to_owner IS NULL AND email_hash IS NOT NULL)
    )
);

-- One pending offer per vehicle, kept by the database.
CREATE UNIQUE INDEX vehicle_transfer_one_pending ON vehicle_transfer (vehicle_id)
    WHERE status = 'pending';

CREATE INDEX vehicle_transfer_incoming ON vehicle_transfer (to_owner)
    WHERE status = 'pending';

CREATE INDEX vehicle_transfer_email ON vehicle_transfer (email_hash)
    WHERE status = 'pending' AND email_hash IS NOT NULL;

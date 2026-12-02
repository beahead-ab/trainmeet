"""Överlåtelse (CAT-216, C26): an owner offers a vehicle, and it moves when the new owner accepts.

Until then nothing moves. The card and the pictures follow. The note, the place and the tag do
not: the note is cleared, the vehicle comes home without a place, a loan is cleared, and the
tag is unlinked and stays with the owner who had it. The vehicle's id stays (CAT-52). Who owned
it, from and to, stays in vehicle_owner (CAT-69).

Decided: the new owner does not see the previous owner's place history, the prototype link
follows, and a club cannot receive a vehicle yet (catalog/transfer_api.py). What is still the
careful choice, in _give: notices, the loan and the pack list do not follow, the card is the
one at the moment of acceptance, and a draft or a lent vehicle can be offered. The person who
sent the offer cannot be the one who accepts.

An e-mail address is never stored, only a keyed hash, and only until the person logs in with
that verified address (catalog/app.py). The hash is not the waiting fleet's hash.
"""

from __future__ import annotations

import hashlib
import hmac
import uuid
from uuid import UUID

from psycopg import Connection
from psycopg.rows import DictRow

from catalog.db import Database
from catalog.fleet import Fleet, Refused, not_found
from catalog.login import TRIAL_ACCOUNTS
from catalog.waiting import normalise
from contracts.catalog import (
    ProblemCode,
    TransferOffer,
    TransferRequest,
    TransferState,
    VehicleKind,
)

# Not the waiting fleet's hash: the same pepper, a different message, so the rows cannot be paired.
_PREFIX = b"overlatelse\n"


def address_hash(pepper: bytes, email: str) -> bytes:
    """The keyed hash of a verified e-mail address: 32 bytes. The address is not stored."""
    return hmac.new(pepper, _PREFIX + normalise(email).encode("utf-8"), hashlib.sha256).digest()


def _address(text: str) -> str | None:
    """A usable address, or nothing. Not a full check: ID is what verifies it."""
    email = normalise(text)
    if any(ch.isspace() for ch in email) or email.count("@") != 1:
        return None
    local, domain = email.split("@")
    if not local or "." not in domain or domain.startswith(".") or domain.endswith("."):
        return None
    return email


def _bytes(value: object) -> bytes:
    if isinstance(value, memoryview):
        return value.tobytes()
    if isinstance(value, bytes):
        return value
    return b""


def attach(db: Database, person: UUID, hashed: bytes) -> int:
    """Offers waiting under the hash become the person's to answer. An offer the person sent
    from their own fleet to their own address is cancelled. How many now wait for the person.
    The address is not logged."""
    with db.transaction() as conn:
        conn.execute(
            "UPDATE vehicle_transfer SET status = 'cancelled', answered_at = now(), "
            "email_hash = NULL WHERE status = 'pending' AND email_hash = %s AND from_owner = %s",
            (hashed, person),
        )
        moved = conn.execute(
            "UPDATE vehicle_transfer SET to_owner = %s, email_hash = NULL "
            "WHERE status = 'pending' AND email_hash = %s AND from_owner <> %s",
            (person, hashed, person),
        )
        return moved.rowcount


def _name(conn: Connection[DictRow], owner: UUID | None) -> str:
    """The name Catalog may show: the owner's row, or a trial account. Never an address."""
    if owner is None:
        return ""
    row = conn.execute("SELECT name FROM owner WHERE id = %s", (owner,)).fetchone()
    if row is not None:
        return str(row["name"])
    for account in TRIAL_ACCOUNTS:
        if account.id == owner:
            return account.name
    return ""


def _view(row: DictRow, to_name: str) -> TransferState:
    return TransferState(
        id=row["id"], status=row["status"], to_name=to_name, created_at=row["created_at"]
    )


def _lock_owners(conn: Connection[DictRow], first: UUID, second: UUID) -> None:
    """Both owners' rows, in id order, before the vehicle (CAT-40)."""
    ids = sorted({first, second})
    rows = conn.execute(
        "SELECT id FROM owner WHERE id = ANY(%s) ORDER BY id FOR UPDATE", (ids,)
    ).fetchall()
    if len(rows) != len(ids):
        raise not_found()


def _give(
    conn: Connection[DictRow], giver: UUID, receiver: UUID, vehicle: UUID, transfer: UUID
) -> None:
    """The vehicle changes owner. The card and the pictures follow; the note, the place and the
    tag do not (CAT-216). One place to change what follows."""
    conn.execute(
        "INSERT INTO tag_event (tag_id, vehicle_id, by_owner, event) "
        "SELECT tag_id, vehicle_id, %s, 'unlinked' FROM tag_assignment "
        "WHERE vehicle_id = %s AND ended_at IS NULL",
        (giver, vehicle),
    )
    conn.execute(
        "UPDATE tag_assignment SET ended_at = now() WHERE vehicle_id = %s AND ended_at IS NULL",
        (vehicle,),
    )
    # The old owner's own: a notice, a loan and a place on a pack list. They do not follow.
    conn.execute("DELETE FROM vehicle_notice WHERE vehicle_id = %s", (vehicle,))
    conn.execute("DELETE FROM meet_vehicle WHERE vehicle_id = %s", (vehicle,))
    conn.execute("DELETE FROM pending_link WHERE vehicle_id = %s", (vehicle,))
    conn.execute(
        "UPDATE vehicle SET owner_id = %s, version = version + 1, updated_at = now(), "
        "note = '', place_id = NULL, state = 'home', lent_to = NULL, lent_since = NULL, "
        "lent_until = NULL, field_sources = field_sources - 'note' WHERE id = %s",
        (receiver, vehicle),
    )
    conn.execute(
        "UPDATE vehicle_owner SET until = now() WHERE vehicle_id = %s AND until IS NULL",
        (vehicle,),
    )
    conn.execute(
        "INSERT INTO vehicle_owner (vehicle_id, owner_id) VALUES (%s, %s)",
        (vehicle, receiver),
    )
    # Home, without the old place's name. Earlier events stay, and are not shown (CAT-77).
    conn.execute(
        "INSERT INTO vehicle_event (vehicle_id, state, place_name) VALUES (%s, 'home', NULL)",
        (vehicle,),
    )
    conn.execute("UPDATE picture SET owner_id = %s WHERE vehicle_id = %s", (receiver, vehicle))
    conn.execute(
        "UPDATE vehicle_transfer SET status = 'accepted', answered_at = now(), email_hash = NULL "
        "WHERE id = %s",
        (transfer,),
    )


class Transfers:
    def __init__(self, db: Database, fleet: Fleet, pepper: bytes | None) -> None:
        self.db = db
        self.fleet = fleet
        self.pepper = pepper

    def _who(self, owner: UUID, body: TransferRequest) -> tuple[UUID | None, bytes | None]:
        """The account, or the hash of the address. Exactly one. Refused otherwise."""
        email = body.email.strip()
        has_account = body.to is not None
        if has_account == (email != ""):
            raise Refused(422, ProblemCode.TRANSFER_WHO, "Ange vem som ska ta emot fordonet.")
        if body.to is not None:
            if body.to == owner:
                raise Refused(
                    422,
                    ProblemCode.TRANSFER_SELF,
                    "Du kan inte överlåta ett fordon till dig själv.",
                )
            return body.to, None
        if self.pepper is None:
            raise Refused(
                422,
                ProblemCode.TRANSFER_EMAIL_OFF,
                "Överlåtelse med e-post är inte inkopplad här.",
            )
        address = _address(email)
        if address is None:
            raise Refused(422, ProblemCode.TRANSFER_EMAIL, "Skriv en e-postadress.")
        assert self.pepper is not None
        return None, address_hash(self.pepper, address)

    def offer(
        self, owner: UUID, person: UUID, vehicle: UUID, body: TransferRequest
    ) -> TransferState:
        """An offer, or the one already waiting for the same new owner. The vehicle does not
        move, and its version does not change."""
        to, hashed = self._who(owner, body)
        with self.db.owner_transaction(owner) as conn:
            self.fleet._lock(conn, owner, vehicle, body.version)
            existing = conn.execute(
                "SELECT id, to_owner, email_hash, status, created_at FROM vehicle_transfer "
                "WHERE vehicle_id = %s AND status = 'pending' FOR UPDATE",
                (vehicle,),
            ).fetchone()
            if existing is not None:
                same = (
                    existing["to_owner"] == to
                    if to is not None
                    else _bytes(existing["email_hash"]) == hashed
                )
                if same:
                    return _view(existing, _name(conn, existing["to_owner"]))
                raise Refused(
                    409,
                    ProblemCode.TRANSFER_PENDING,
                    "Det finns redan ett erbjudande. Avbryt det först.",
                )
            made = uuid.uuid4()
            conn.execute(
                "INSERT INTO vehicle_transfer "
                "(id, vehicle_id, from_owner, offered_by, to_owner, email_hash) "
                "VALUES (%s, %s, %s, %s, %s, %s)",
                (made, vehicle, owner, person, to, hashed),
            )
            row = conn.execute(
                "SELECT id, to_owner, status, created_at FROM vehicle_transfer WHERE id = %s",
                (made,),
            ).fetchone()
            assert row is not None
            return _view(row, _name(conn, to))

    def state(self, owner: UUID, vehicle: UUID) -> TransferState:
        """The latest offer, when it is still waiting or was declined."""
        with self.db.transaction() as conn:
            found = conn.execute(
                "SELECT 1 FROM vehicle WHERE id = %s AND owner_id = %s", (vehicle, owner)
            ).fetchone()
            if found is None:
                raise not_found()
            row = conn.execute(
                "SELECT id, status, to_owner, created_at FROM vehicle_transfer "
                "WHERE vehicle_id = %s AND from_owner = %s "
                "ORDER BY created_at DESC, id DESC LIMIT 1",
                (vehicle, owner),
            ).fetchone()
            if row is None or row["status"] not in ("pending", "declined"):
                raise not_found()
            return _view(row, _name(conn, row["to_owner"]))

    def cancel(self, owner: UUID, vehicle: UUID, version: int) -> None:
        """The owner takes the offer back. Again, when there is none, changes nothing."""
        with self.db.owner_transaction(owner) as conn:
            self.fleet._lock(conn, owner, vehicle, version)
            row = conn.execute(
                "SELECT id FROM vehicle_transfer "
                "WHERE vehicle_id = %s AND status = 'pending' FOR UPDATE",
                (vehicle,),
            ).fetchone()
            if row is None:
                return
            conn.execute(
                "UPDATE vehicle_transfer SET status = 'cancelled', answered_at = now() "
                "WHERE id = %s",
                (row["id"],),
            )

    def incoming(self, person: UUID) -> list[TransferOffer]:
        """What the person can accept: the mini card and who offers, never the note, the place,
        the model, the DCC address or the tag (CAT-100, CAT-216)."""
        with self.db.transaction() as conn:
            rows = conn.execute(
                "SELECT t.id, t.created_at, t.vehicle_id, o.name AS from_name, v.litt, v.number, "
                "v.kind, v.operator, v.scale FROM vehicle_transfer t "
                "JOIN vehicle v ON v.id = t.vehicle_id "
                "JOIN owner o ON o.id = t.from_owner "
                "WHERE t.status = 'pending' AND t.to_owner = %s ORDER BY t.created_at, t.id",
                (person,),
            ).fetchall()
            pictures = (
                self.fleet.main_pictures(conn, [row["vehicle_id"] for row in rows])
                if rows and self.fleet.main_pictures is not None
                else {}
            )
        offers: list[TransferOffer] = []
        for row in rows:
            link = pictures.get(row["vehicle_id"])
            offers.append(
                TransferOffer(
                    id=row["id"],
                    from_name=str(row["from_name"]),
                    litt=row["litt"],
                    number=row["number"],
                    kind=VehicleKind(row["kind"]) if row["kind"] else None,
                    operator=row["operator"],
                    scale=row["scale"],
                    thumbnail=link.thumb_url if link is not None else None,
                    created_at=row["created_at"],
                )
            )
        return offers

    def accept(self, person: UUID, transfer: UUID) -> UUID:
        """The new owner says yes. The vehicle's id, for the card in their own fleet. Again,
        after a yes, gives the same vehicle."""
        with self.db.transaction() as conn:
            offer = conn.execute(
                "SELECT vehicle_id, from_owner, to_owner, offered_by, status "
                "FROM vehicle_transfer WHERE id = %s",
                (transfer,),
            ).fetchone()
        if offer is None or offer["to_owner"] != person:
            raise not_found()
        vehicle = UUID(str(offer["vehicle_id"]))
        if offer["status"] == "accepted":
            return vehicle
        if offer["status"] != "pending":
            raise not_found()
        if offer["offered_by"] == person:
            raise Refused(422, ProblemCode.TRANSFER_SELF, "Någon annan ska tacka ja.")
        giver = UUID(str(offer["from_owner"]))
        with self.db.transaction() as conn:
            _lock_owners(conn, giver, person)
            current = conn.execute(
                "SELECT owner_id FROM vehicle WHERE id = %s FOR UPDATE", (vehicle,)
            ).fetchone()
            locked = conn.execute(
                "SELECT status, to_owner, offered_by FROM vehicle_transfer WHERE id = %s "
                "FOR UPDATE",
                (transfer,),
            ).fetchone()
            if (
                current is None
                or locked is None
                or current["owner_id"] != giver
                or locked["to_owner"] != person
            ):
                raise not_found()
            if locked["status"] == "accepted":
                return vehicle
            if locked["status"] != "pending":
                raise not_found()
            if locked["offered_by"] == person:
                raise Refused(422, ProblemCode.TRANSFER_SELF, "Någon annan ska tacka ja.")
            _give(conn, giver, person, vehicle, transfer)
        return vehicle

    def decline(self, person: UUID, transfer: UUID) -> None:
        """The new owner says no. The vehicle stays. Again is the same."""
        with self.db.transaction() as conn:
            peek = conn.execute(
                "SELECT from_owner, to_owner, status FROM vehicle_transfer WHERE id = %s",
                (transfer,),
            ).fetchone()
            if peek is None or peek["to_owner"] != person:
                raise not_found()
            if peek["status"] == "declined":
                return
            if peek["status"] != "pending":
                raise not_found()
            # The giver's row first, then the offer, as accept does (CAT-40).
            conn.execute("SELECT id FROM owner WHERE id = %s FOR UPDATE", (peek["from_owner"],))
            row = conn.execute(
                "SELECT status FROM vehicle_transfer WHERE id = %s FOR UPDATE", (transfer,)
            ).fetchone()
            if row is None or row["status"] != "pending":
                if row is not None and row["status"] == "declined":
                    return
                raise not_found()
            conn.execute(
                "UPDATE vehicle_transfer SET status = 'declined', answered_at = now() "
                "WHERE id = %s",
                (transfer,),
            )

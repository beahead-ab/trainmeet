"""Who is logged in: the session cookie and the trial login (CAT-214, CAT-195).

The session key is random and shown to the browser once, as an HttpOnly cookie. Only its
SHA-256 is stored, so a copy of the database logs no one in. TrainMeet ID replaces the trial
login (#66, catalog/id_login.py); the session stays the same.

The trial login's accounts are fixed, and hold no personal data. Anyone who can open the test
environment can log in as them, so the test environment holds only test data.
"""

from __future__ import annotations

import hashlib
import secrets
from datetime import timedelta
from uuid import UUID, uuid5

from catalog.db import Database
from contracts.catalog import Account

COOKIE = "catalog_session"
SESSION_LIFETIME = timedelta(days=30)
_TRIAL_NAMESPACE = UUID("6f1d2c1e-6a43-5b8e-9c5a-0c3a7d4f9b21")


def initials(name: str) -> str:
    parts = [part for part in name.split() if part[:1].isalnum()]
    letters = "".join(part[0] for part in parts[:2]).upper()
    return letters or "?"


def trial_account(letter: str) -> Account:
    name = f"Provkonto {letter}"
    return Account(
        id=uuid5(_TRIAL_NAMESPACE, f"trial-{letter}"), name=name, initials=initials(name)
    )


TRIAL_ACCOUNTS: tuple[Account, ...] = tuple(trial_account(letter) for letter in "ABCD")


def key_hash(key: str) -> bytes:
    return hashlib.sha256(key.encode("utf-8")).digest()


class Sessions:
    def __init__(self, db: Database) -> None:
        self.db = db

    def start(self, account: Account, id_token: str | None = None) -> str:
        """Log the account in. Its owner row is made the first time (the empty fleet, CAT-42).

        ID's token is kept only to log out of ID too, and goes with the session."""
        key = secrets.token_urlsafe(32)
        with self.db.transaction() as conn:
            # The upsert creates or locks this owner before touching a session (CAT-40).
            conn.execute(
                "INSERT INTO owner (id, name) VALUES (%s, %s) "
                "ON CONFLICT (id) DO UPDATE SET name = excluded.name",
                (account.id, account.name),
            )
            # Bound cleanup and leave a busy owner's expired sessions for a later login.
            # Never wait for another owner while holding this one.
            conn.execute(
                "WITH expired AS ("
                "SELECT s.key_hash FROM login_session s JOIN owner o ON o.id = s.owner_id "
                "WHERE s.expires_at < now() ORDER BY s.expires_at "
                "LIMIT 100 FOR UPDATE OF o SKIP LOCKED) "
                "DELETE FROM login_session s USING expired WHERE s.key_hash = expired.key_hash"
            )
            conn.execute(
                "INSERT INTO login_session (key_hash, owner_id, expires_at, id_token) "
                "VALUES (%s, %s, now() + %s, %s)",
                (key_hash(key), account.id, SESSION_LIFETIME, id_token),
            )
        return key

    def account(self, key: str | None) -> Account | None:
        """The account a session key belongs to, if the session is still valid."""
        if not key or len(key) > 200:
            return None
        with self.db.transaction() as conn:
            row = conn.execute(
                "SELECT owner.id, owner.name FROM login_session "
                "JOIN owner ON owner.id = login_session.owner_id "
                "WHERE key_hash = %s AND expires_at > now()",
                (key_hash(key),),
            ).fetchone()
        if row is None:
            return None
        name = str(row["name"])
        return Account(id=row["id"], name=name, initials=initials(name))

    def end(self, key: str | None) -> str | None:
        """Log out here. Gives ID's token, if the session came from ID, to log out there too."""
        if not key or len(key) > 200:
            return None
        with self.db.transaction() as conn:
            row = conn.execute(
                "WITH locked AS ("
                "SELECT s.key_hash FROM owner o JOIN login_session s ON s.owner_id = o.id "
                "WHERE s.key_hash = %s FOR UPDATE OF o) "
                "DELETE FROM login_session s USING locked "
                "WHERE s.key_hash = locked.key_hash RETURNING s.id_token",
                (key_hash(key),),
            ).fetchone()
        return str(row["id_token"]) if row is not None and row["id_token"] else None

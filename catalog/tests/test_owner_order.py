"""Login, lookups and temporary pictures must take the same owner lock as vehicles (CAT-40)."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

import pytest
from psycopg import Connection
from psycopg.errors import LockNotAvailable
from psycopg.rows import DictRow

from catalog import migrate
from catalog.db import Database
from catalog.login import TRIAL_ACCOUNTS, Sessions
from catalog.pictures import DiskStore, Pictures, new_key
from catalog.tags import Limiter

A, B = TRIAL_ACCOUNTS[:2]


class QuickLocks(Database):
    @contextmanager
    def transaction(self) -> Iterator[Connection[DictRow]]:
        with super().transaction() as conn:
            conn.execute("SET LOCAL lock_timeout = '150ms'")
            yield conn


@pytest.fixture
def db(database_url: str) -> Iterator[Database]:
    migrate.migrate(database_url)
    database = QuickLocks(database_url, min_size=2, max_size=4)
    database.open()
    try:
        yield database
    finally:
        database.close()


def test_no_session_lookup_or_picture_write_past_a_busy_owner(db: Database, tmp_path: Path) -> None:
    sessions, limiter = Sessions(db), Limiter(db)
    pictures = Pictures(db, DiskStore(tmp_path, b"example"))
    key = sessions.start(A, "example")
    picture = new_key(A.id)
    with db.transaction() as other:
        # A foreign key check alone would pass this; the explicit lock must not.
        other.execute("SELECT id FROM owner WHERE id = %s FOR NO KEY UPDATE", (A.id,))
        with pytest.raises(LockNotAvailable):
            sessions.end(key)
        with pytest.raises(LockNotAvailable):
            limiter.allow_person(A.id)
        with pytest.raises(LockNotAvailable):
            pictures._mark(A.id, [picture])
        assert sessions.account(key) == A
        assert other.execute("SELECT * FROM tag_lookup_counter").fetchall() == []
        assert other.execute("SELECT * FROM picture_trash").fetchall() == []
        # An unrelated person may still log in, look up a tag and log out.
        second = sessions.start(B)
        assert sessions.account(second) == B
        assert limiter.allow_person(B.id)
        sessions.end(second)
        assert sessions.account(second) is None
    assert limiter.allow_person(A.id)
    pictures._mark(A.id, [picture])
    with db.owner_transaction(A.id), pytest.raises(LockNotAvailable):
        pictures._clear_marks([picture])
    with db.transaction() as conn:
        assert conn.execute("SELECT key FROM picture_trash").fetchall() == [{"key": picture}]
    pictures._clear_marks([picture])
    assert sessions.end(key) == "example" and sessions.end(key) is None


def test_a_login_skips_a_busy_owners_expired_sessions_and_cleans_up_later(db: Database) -> None:
    sessions = Sessions(db)
    key = sessions.start(A)
    with db.transaction() as conn:
        conn.execute("UPDATE login_session SET expires_at = now() - interval '1 minute'")
    assert sessions.account(key) is None
    with db.owner_transaction(A.id) as other:
        first = sessions.start(B)
        assert other.execute("SELECT 1 FROM login_session WHERE owner_id = %s", (A.id,)).fetchone()
    second = sessions.start(B)
    with db.transaction() as conn:
        assert not conn.execute(
            "SELECT 1 FROM login_session WHERE owner_id = %s", (A.id,)
        ).fetchone()
    assert sessions.account(first) == sessions.account(second) == B

"""Träffens hem (H35, SYNK-03, SYNK-16): the hub where the meet is planned and its versions
are published. It moves with one button, to the Pi before the meet and back after, so there is
never a version 5 made in two places.

Each move counts the meet's generation up. A hub that is not the home only looks; what it is
sent from an older generation is refused. A meet with no move noted has its home where it was
made.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path
from threading import Lock
from typing import Final

from contracts.sync import Home
from core.sqlite import connect, prepare, reading

_SCHEMA: Final = """
CREATE TABLE IF NOT EXISTS sync_home (
    meet_id TEXT PRIMARY KEY, hub_id TEXT NOT NULL, hub_name TEXT NOT NULL,
    generation INTEGER NOT NULL, since REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_take (
    meet_id TEXT PRIMARY KEY, generation INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_return (
    meet_id TEXT PRIMARY KEY, generation INTEGER NOT NULL
);
"""


class HomeError(Exception):
    """The message is for the planner."""

    status = 409


class Homes:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = Lock()
        # Ready before any thread uses Planering's file, which the stores share (core/sqlite.py).
        prepare(path, _SCHEMA)

    @contextmanager
    def _transaction(self) -> Iterator[sqlite3.Connection]:
        with self._lock, closing(connect(self.path)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            yield db

    @contextmanager
    def _reading(self) -> Iterator[sqlite3.Connection]:
        """A transaction that only reads: it takes no write lock, so a write does not hold it up
        (core/sqlite.py)."""
        with reading(self.path) as db:
            yield db

    def home(self, meet: str, me: str, my_name: str) -> Home:
        """The meet's home, as this hub (me) sees it."""
        with self._reading() as db:
            row = db.execute(
                "SELECT hub_id, hub_name, generation, since FROM sync_home WHERE meet_id=?",
                (meet,),
            ).fetchone()
        if row is None:
            return Home(meet=meet, hub_id=me, hub_name=my_name, here=True)
        hub_id, hub_name, generation, since = row
        return Home(
            meet=meet,
            hub_id=hub_id,
            hub_name=hub_name,
            here=hub_id == me,
            generation=generation,
            since=datetime.fromtimestamp(since, UTC),
        )

    def move(self, meet: str, hub_id: str, hub_name: str, generation: int) -> None:
        """The home is now the hub, at the generation."""
        with self._transaction() as db:
            db.execute(
                "INSERT INTO sync_home VALUES (?, ?, ?, ?, ?) ON CONFLICT(meet_id) DO UPDATE SET "
                "hub_id=excluded.hub_id, hub_name=excluded.hub_name, "
                "generation=excluded.generation, since=excluded.since "
                "WHERE excluded.generation >= sync_home.generation",
                (meet, hub_id, hub_name, generation, datetime.now(UTC).timestamp()),
            )

    def request_take(self, meet: str, generation: int) -> None:
        """A missing response can mean the cloud has already handed the meet over."""
        with self._transaction() as db:
            db.execute("INSERT OR REPLACE INTO sync_take VALUES (?, ?)", (meet, generation))

    def refused_take(self, meet: str, generation: int) -> None:
        with self._transaction() as db:
            db.execute("DELETE FROM sync_take WHERE meet_id=? AND generation=?", (meet, generation))

    def status(self, meet: str, me: str) -> tuple[bool, bool]:
        """Last confirmed local ownership and pending move, from one snapshot."""
        with self._reading() as db:
            row = db.execute(
                "SELECT hub_id, generation FROM sync_home WHERE meet_id=?", (meet,)
            ).fetchone()
            generation = row[1] if row is not None else 0
            here = row is not None and row[0] == me and generation > 0
            if here:
                pending = db.execute(
                    "SELECT 1 FROM sync_return WHERE meet_id=? AND generation=?",
                    (meet, generation),
                ).fetchone()
            else:
                pending = db.execute(
                    "SELECT 1 FROM sync_take WHERE meet_id=? AND generation>?",
                    (meet, generation),
                ).fetchone()
        return here, pending is not None

    def hold_for_return(self, owner: Home, check: Callable[[], None]) -> None:
        """Freeze only this generation, after the cloud has confirmed the versions.
        The writer is released before sending. Even a restart during an uncertain
        return must not allow a second publisher. A retry may send the same draft.
        """
        with self._transaction() as db:
            current = db.execute(
                "SELECT hub_id, generation FROM sync_home WHERE meet_id=?", (owner.meet,)
            ).fetchone()
            if current is None or tuple(current) != (owner.hub_id, owner.generation):
                raise HomeError("Träffens hem har ändrats. Läs in träffen igen.")
            check()
            db.execute(
                "INSERT OR REPLACE INTO sync_return VALUES (?, ?)", (owner.meet, owner.generation)
            )

    def returning(self, owner: Home) -> bool:
        """A newer generation automatically supersedes an unconfirmed handover."""
        if not owner.here or owner.generation == 0:
            return False
        with self._reading() as db:
            return (
                db.execute(
                    "SELECT 1 FROM sync_return WHERE meet_id=? AND generation=?",
                    (owner.meet, owner.generation),
                ).fetchone()
                is not None
            )

    def on_adoption(
        self,
        meet: str,
        hub_id: str,
        hub_name: str,
        generation: int,
        *,
        returning_from: str | None,
    ) -> Callable[[sqlite3.Connection], None]:
        """Install the owner in the transaction that installs the draft (H35).
        The Pi may have missed earlier moves. A return must match the exact owner.
        """

        def claim(db: sqlite3.Connection) -> None:
            current = db.execute(
                "SELECT hub_id, generation FROM sync_home WHERE meet_id=?", (meet,)
            ).fetchone()
            if returning_from is not None:
                if current is None or tuple(current) != (returning_from, generation - 1):
                    raise HomeError("Träffens hem har ändrats. Läs in träffen igen.")
            elif current is not None and current[1] >= generation:
                raise HomeError("Träffens hem har ändrats. Läs in träffen igen.")
            db.execute(
                "INSERT OR REPLACE INTO sync_home VALUES (?, ?, ?, ?, ?)",
                (meet, hub_id, hub_name, generation, datetime.now(UTC).timestamp()),
            )

        return claim

    def take(
        self,
        meet: str,
        from_hub_id: str,
        from_hub_name: str,
        to_hub_id: str,
        to_hub_name: str,
        generation: int,
        *,
        check: Callable[[], None] | None = None,
    ) -> None:
        """Move the home from this cloud to one Pi, atomically.

        The caller builds the bundle before this transaction. Its generation must still be the
        next one when the write lock is taken. Repeating the same successful take is idempotent,
        so a lost response can be fetched again without moving the home twice.
        """
        with self._transaction() as db:
            row = db.execute(
                "SELECT hub_id, hub_name, generation FROM sync_home WHERE meet_id=?",
                (meet,),
            ).fetchone()
            if row is None:
                hub_id, hub_name, current_generation = from_hub_id, from_hub_name, 0
            else:
                hub_id, hub_name, current_generation = row
            if hub_id == to_hub_id and current_generation == generation:
                return
            if hub_id != from_hub_id:
                raise HomeError(f"Träffens hem är {hub_name}.")
            if generation != current_generation + 1:
                raise HomeError("Träffens hem har ändrats. Försök igen.")
            # Keep the shared writer while verifying the outgoing draft and versions.
            if check is not None:
                check()
            db.execute(
                "INSERT OR REPLACE INTO sync_home VALUES (?, ?, ?, ?, ?)",
                (
                    meet,
                    to_hub_id,
                    to_hub_name,
                    generation,
                    datetime.now(UTC).timestamp(),
                ),
            )

    def elsewhere(self, me: str) -> dict[str, str]:
        """The meets whose home is another hub: the meet and the home's name."""
        with self._reading() as db:
            rows = db.execute(
                "SELECT meet_id, hub_name FROM sync_home WHERE hub_id!=?", (me,)
            ).fetchall()
        return {str(meet): str(name) for meet, name in rows}

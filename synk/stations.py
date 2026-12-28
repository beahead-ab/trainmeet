"""Stationspaketen i Synk (SYNK-06, SYNK-08, SYNK-12, SYNK-18, H71): the station owner's private
versions of the whole package, kept in the cloud hub.

The owner owns them; Synk only keeps them. Each save builds on the latest version: one on top of
an older version is refused, and the owner chooses which counts (linear, H71). Nothing is
written over quietly, and the package is kept as the bytes it came as, with its checksum. Only
the outside ever goes on, to a meet or a Pi (SYNK-12).

Who the owner is comes from TrainMeet ID (TKL18): the person TKL's token from ID names (#78,
SYNK-30). A hub without the login with ID has no owners, and every call is refused with 403.
Someone the owner has shared the station with in ID works in the owner's station: the hub asks
ID, and calls here for the owner (KONTO-36, hub/synk_api.py).
"""

from __future__ import annotations

import hashlib
import sqlite3
import time
from collections.abc import Iterator
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path
from threading import Lock
from typing import Final, Protocol

from contracts.station_outside import StationOutside
from contracts.sync import StationPackage, StationVersionInfo
from core.sqlite import connect, prepare, reading

MAX_BYTES: Final = 2 * 1024 * 1024
TOO_LARGE: Final = "Stationspaketet är större än 2 MB."
MAX_VERSIONS: Final = 500

_SCHEMA: Final = """
CREATE TABLE IF NOT EXISTS sync_station (
    station_id TEXT NOT NULL, version INTEGER NOT NULL, owner TEXT NOT NULL,
    saved REAL NOT NULL, checksum TEXT NOT NULL, name TEXT NOT NULL, body BLOB NOT NULL,
    PRIMARY KEY (station_id, version)
);
CREATE TABLE IF NOT EXISTS sync_station_removal (
    id INTEGER PRIMARY KEY CHECK (id=1), changed_ns INTEGER NOT NULL
);
"""


class StationError(Exception):
    """The message is for the owner."""

    status = 409


class NotOwner(StationError):
    status = 403


class Behind(StationError):
    """A save on top of an older version. The latest is said, so the owner can choose."""

    def __init__(self, latest: int) -> None:
        super().__init__(
            f"Stationen har en nyare version, {latest}, än den sparningen bygger på. "
            "Välj vilken som ska gälla: hämta version "
            f"{latest} eller spara igen ovanpå den."
        )
        self.latest = latest


class Owners(Protocol):
    """Who calls, as TrainMeet ID says (TKL18): the owner's id, or None."""

    def owner(self, authorization: str | None) -> str | None: ...


class NoOwners:
    """A hub without the login with TrainMeet ID: no one is an owner here."""

    def owner(self, authorization: str | None) -> str | None:
        return None


class Stations:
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

    @staticmethod
    def _owned(db: sqlite3.Connection, station: str, owner: str) -> int:
        """The latest version, 0 for none. Raises NotOwner when someone else owns it."""
        row = db.execute(
            "SELECT owner, max(version) FROM sync_station WHERE station_id=? GROUP BY owner",
            (station,),
        ).fetchone()
        if row is None:
            return 0
        if row[0] != owner:
            raise NotOwner("Stationen är någon annans.")
        return int(row[1])

    def owner(self, station: str) -> str | None:
        """Who owns the station, or None when Synk has no such station."""
        with self._reading() as db:
            row = db.execute(
                "SELECT owner FROM sync_station WHERE station_id=? LIMIT 1", (station,)
            ).fetchone()
        return str(row[0]) if row is not None else None

    @staticmethod
    def _last_removal(db: sqlite3.Connection) -> int:
        row = db.execute("SELECT changed_ns FROM sync_station_removal WHERE id=1").fetchone()
        return int(row[0]) if row else 0

    def last_removal(self) -> int:
        """One time for the whole hub. Keep no list of people who have left (KONTO-31)."""
        with self._reading() as db:
            return self._last_removal(db)

    def save(
        self, owner: str, base: int, data: bytes, *, checked_at: int | None = None
    ) -> StationVersionInfo:
        """A new version on top of base, kept as the bytes that came. Raises Behind when base
        is not the latest, and NotOwner for someone else's station."""
        if len(data) > MAX_BYTES:
            raise StationError(TOO_LARGE)
        package = StationPackage.model_validate_json(data)
        now = datetime.now(UTC)
        with self._transaction() as db:
            # A first save can arrive after ID removed even an owner with no station yet.
            # Check under the same write lock as the insert, also across two processes.
            if checked_at is not None and self._last_removal(db) != checked_at:
                raise StationError(
                    "Kontot eller versionen har ändrats. Granska uppgifterna innan du väljer igen."
                )
            latest = self._owned(db, package.station_id, owner)
            if base != latest:
                raise Behind(latest)
            if latest >= MAX_VERSIONS:
                raise StationError("Stationen har redan 500 versioner.")
            info = StationVersionInfo(
                station_id=package.station_id,
                version=latest + 1,
                saved=now,
                checksum=hashlib.sha256(data).hexdigest(),
                name=package.outside.name,
            )
            db.execute(
                "INSERT INTO sync_station VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    info.station_id,
                    info.version,
                    owner,
                    now.timestamp(),
                    info.checksum,
                    info.name,
                    data,
                ),
            )
        return info

    def versions(self, owner: str, station: str) -> list[StationVersionInfo]:
        with self._reading() as db:
            self._owned(db, station, owner)
            rows = db.execute(
                "SELECT version, saved, checksum, name FROM sync_station "
                "WHERE station_id=? ORDER BY version",
                (station,),
            ).fetchall()
        return [
            StationVersionInfo(
                station_id=station,
                version=version,
                saved=datetime.fromtimestamp(saved, UTC),
                checksum=checksum,
                name=name,
            )
            for version, saved, checksum, name in rows
        ]

    def owned(self, owner: str) -> list[StationVersionInfo]:
        """Dina stationer (TKL5): the latest version of each station the owner has, by name.
        Only the owner's; another owner's stations are never listed."""
        return self._latest("owner=?", [owner])

    def newest_of(self, owner: str) -> list[tuple[StationVersionInfo, bytes]]:
        """The owner's stations with the newest package of each, for the person's file
        (KONTO-31)."""
        found = []
        for info in self.owned(owner):
            with self._reading() as db:
                row = db.execute(
                    "SELECT body FROM sync_station WHERE station_id=? AND version=? AND owner=?",
                    (info.station_id, info.version, owner),
                ).fetchone()
            if row is not None:
                found.append((info, bytes(row[0])))
        return found

    def remove_owner(self, owner: str) -> int:
        """The account is gone in TrainMeet ID (KONTO-31): every version of the owner's stations
        goes. What a meet has published stays with the meet. How many stations."""
        with self._transaction() as db:
            row = db.execute(
                "SELECT count(DISTINCT station_id) FROM sync_station WHERE owner=?", (owner,)
            ).fetchone()
            db.execute("DELETE FROM sync_station WHERE owner=?", (owner,))
            db.execute(
                "INSERT OR REPLACE INTO sync_station_removal VALUES (1, ?)",
                (max(time.time_ns(), self._last_removal(db) + 1),),
            )
        return int(row[0])

    def named(self, stations: list[str]) -> list[StationVersionInfo]:
        """The latest version of each of these stations, by name: the ones others have shared
        with the person (KONTO-36)."""
        return self._latest(f"station_id IN ({','.join('?' * len(stations))})", stations)

    def _latest(self, which: str, params: list[str]) -> list[StationVersionInfo]:
        with self._reading() as db:
            rows = db.execute(
                "SELECT s.station_id, s.version, s.saved, s.checksum, s.name FROM sync_station s "
                "JOIN (SELECT station_id, max(version) AS latest FROM sync_station "
                f"WHERE {which} GROUP BY station_id) l "
                "ON s.station_id = l.station_id AND s.version = l.latest "
                "ORDER BY s.name, s.station_id",
                params,
            ).fetchall()
        return [
            StationVersionInfo(
                station_id=station,
                version=version,
                saved=datetime.fromtimestamp(saved, UTC),
                checksum=checksum,
                name=name,
            )
            for station, version, saved, checksum, name in rows
        ]

    def package(self, owner: str, station: str, version: int) -> bytes:
        """The whole package of a version, as it came: only to its owner."""
        with self._reading() as db:
            self._owned(db, station, owner)
            row = db.execute(
                "SELECT body FROM sync_station WHERE station_id=? AND version=?",
                (station, version),
            ).fetchone()
        if row is None:
            raise StationError(f"Stationen har ingen version {version}.")
        return bytes(row[0])

    def outside(self, station: str, version: int | None = None) -> tuple[int, StationOutside]:
        """Only the outside, for a meet or a Pi (SYNK-12): the latest version, or the one
        asked for. The inside never leaves Synk."""
        with self._reading() as db:
            if version is None:
                row = db.execute(
                    "SELECT version, body FROM sync_station WHERE station_id=? "
                    "ORDER BY version DESC LIMIT 1",
                    (station,),
                ).fetchone()
            else:
                row = db.execute(
                    "SELECT version, body FROM sync_station WHERE station_id=? AND version=?",
                    (station, version),
                ).fetchone()
        if row is None:
            raise StationError("Stationen finns inte i Synk.")
        return int(row[0]), StationPackage.model_validate_json(row[1]).outside

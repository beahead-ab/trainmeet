"""Svar om utfarter från tidigare träffar (H26), sparade på Hubben."""

from __future__ import annotations

import sqlite3
from contextlib import closing
from pathlib import Path
from threading import Lock

from core.sqlite import connect, prepare
from core.station_exits import neighbour_key


class ExitMemory:
    """Earlier meets' answers, so that Hubben can guess from them (H26). One small file per
    hub, shared by its meets."""

    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = Lock()
        # Ready before any thread uses the file (core/sqlite.py).
        prepare(
            path,
            "CREATE TABLE IF NOT EXISTS exit_answer (station_id TEXT NOT NULL, "
            "neighbour TEXT NOT NULL, exit TEXT NOT NULL, "
            "PRIMARY KEY (station_id, neighbour))",
        )

    def _db(self) -> sqlite3.Connection:
        return connect(self.path)

    def remembered(self, station_id: str) -> dict[str, str]:
        with self._lock, closing(self._db()) as db:
            rows = db.execute(
                "SELECT neighbour, exit FROM exit_answer WHERE station_id=?", (station_id,)
            ).fetchall()
        return {str(neighbour): str(exit_) for neighbour, exit_ in rows}

    def remember(self, station_id: str, neighbour: str, exit_id: str) -> None:
        with self._lock, closing(self._db()) as db, db:
            db.execute(
                "INSERT OR REPLACE INTO exit_answer VALUES (?, ?, ?)",
                (station_id, neighbour_key(neighbour), exit_id),
            )

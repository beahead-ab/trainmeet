"""TKL15. A local station can ask its own launcher for one particular release.

Only the launcher runs a new program. The server never accepts a path, URL or process name.
Connections and update requests are serialized within the station's single server process.
"""

from __future__ import annotations

import http.client
import json
import os
import re
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from threading import Lock
from typing import Any
from urllib.request import urlopen

from fastapi import HTTPException

from contracts.tkl import TklProgram, TklUpdate
from tkl import VERSION
from tkl.store import LOCAL, TklStore

RELEASE = "https://github.com/beahead-ab/trainmeet/releases/download/pi-senaste/"
BUILD = re.compile(r"[a-f0-9]{12}")
BUSY = {"requested", "installing", "testing"}
CONNECTED = "Koppla från träffen innan du uppdaterar TKL."
UPDATING = "TKL uppdateras. Vänta tills uppdateringen är klar."


def latest() -> str | None:
    try:
        with urlopen(RELEASE + "BUILD", timeout=5) as response:
            value = response.read(64).decode("ascii").strip()
        return value if BUILD.fullmatch(value) else None
    except (OSError, ValueError, http.client.HTTPException):
        return None


def read(directory: Path) -> dict[str, Any]:
    try:
        value = json.loads((directory / "state.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    if not isinstance(value, dict):
        raise ValueError("TKL:s versionsfil är skadad.")
    return value


def write(directory: Path, data: dict[str, Any]) -> None:
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    target = directory / "state.tmp"
    with target.open("w", encoding="utf-8") as file:
        json.dump(data, file)
        file.flush()
        os.fsync(file.fileno())
    target.replace(directory / "state.json")


class Program:
    def __init__(self, data_dir: Path, store: TklStore, cloud: bool):
        self.directory = data_dir / ".program"
        self.store = store
        self.cloud = cloud
        self.build = os.environ.get("TRAINMEET_COMMIT", "").strip() or None
        self.managed = not cloud and bool(
            self.build and BUILD.fullmatch(self.build) and os.environ.get("TKL_LAUNCHER") == "1"
        )
        self._lock = Lock()
        self._check = Lock()
        self._next = 0.0
        self._latest: str | None = None

    def _available(self) -> str | None:
        if self.cloud:
            return None
        with self._check:
            if time.monotonic() >= self._next:
                self._latest = latest()
                self._next = time.monotonic() + (3600 if self._latest else 300)
            return self._latest

    def _state(self) -> dict[str, Any]:
        return read(self.directory) if self.managed else {}

    def _free(self) -> None:
        if self._state().get("state") in BUSY:
            raise HTTPException(409, UPDATING)

    @contextmanager
    def connecting(self) -> Iterator[None]:
        if not self.managed:
            yield
            return
        with self._lock:
            self._free()
            yield

    def status(self, slot: str) -> TklProgram:
        connected = self.store.connection(slot) is not None
        # The meet must also work offline. No check for releases while connected.
        available = self._latest if connected else self._available()
        state = self._state()
        return TklProgram(
            installation="cloud" if self.cloud else ("managed" if self.managed else "manual"),
            version=VERSION,
            build=self.build,
            latest=available,
            connected=connected,
            state=state.get("state", "idle"),
            message=state.get("message"),
        )

    def request(self, given: TklUpdate) -> TklProgram:
        if not self.managed:
            raise HTTPException(409, "Den här installationen uppdateras utanför TKL.")
        with self._lock:
            self._free()
            if self.store.connection(LOCAL) is not None:
                raise HTTPException(409, CONNECTED)
            if (
                self.build != given.build
                or self.build == given.latest
                or self._available() != given.latest
            ):
                raise HTTPException(409, "Versionen har ändrats. Läs om uppdateringen.")
            write(
                self.directory,
                {
                    **self._state(),
                    "state": "requested",
                    "target": given.latest,
                    "message": "Förbereder uppdateringen.",
                },
            )
        return self.status(LOCAL)

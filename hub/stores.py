"""Boxes and station clients find their run by its code or their key, in the hub's meet or in
a Provbanan run. Each store keeps its own file; this asks them in turn, the meet first. The
hub's meet is asked for each time, since Byt träff may change it.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable
from typing import Any, TypeVar

from fastapi.concurrency import run_in_threadpool

from contracts import station
from contracts.terminal import DisplaySize
from drift.engine import Drift
from drift.store import MissingRun, PreviewStore, UnknownBox, UnknownClient

T = TypeVar("T")


class AnyRun:
    def __init__(self, *stores: Callable[[], PreviewStore]) -> None:
        self.stores = stores
        # A screen refresh may register contact and take the meet's one writer.
        # Queue before borrowing HTTP workers, leaving them free for commands.
        # Allow a reader and another run to make progress alongside the writer.
        self._pictures = asyncio.Semaphore(3)

    async def picture(self, read: Callable[[], T]) -> T:
        """One poll, never an entire stream. Read the current run once admitted."""
        async with self._pictures:
            return await run_in_threadpool(read)

    def _first(self, missing: type[Exception], ask: Callable[[PreviewStore], T]) -> T:
        for store in self.stores[:-1]:
            try:
                return ask(store())
            except missing:
                continue
        return ask(self.stores[-1]())

    def login(self, name: str, code: str, display: DisplaySize | None = None) -> tuple[str, str]:
        return self._first(MissingRun, lambda store: store.login(name, code, display))

    def box_frame(self, key: str) -> dict[str, Any]:
        return self._first(UnknownBox, lambda store: store.box_frame(key))

    def box_press(self, key: str, body: dict[str, Any]) -> dict[str, Any]:
        return self._first(UnknownBox, lambda store: store.box_press(key, body))

    def connect(self, request: station.ConnectRequest) -> station.ConnectReply:
        return self._first(MissingRun, lambda store: store.connect(request))

    def connection(self, client_id: str) -> station.ConnectReply:
        return self._first(UnknownClient, lambda store: store.connection(client_id))

    def place_snapshot(self, key: str, place: str) -> station.Snapshot:
        return self._first(UnknownClient, lambda store: store.place_snapshot(key, place))

    def place_revision(self, key: str, place: str) -> int:
        return self._first(UnknownClient, lambda store: store.place_revision(key, place))

    def station_command(self, key: str, command: station.Command) -> station.Reply:
        return self._first(UnknownClient, lambda store: store.station_command(key, command))

    def station_exit(self, key: str, place: str, answer: station.ExitAnswer) -> station.Snapshot:
        return self._first(UnknownClient, lambda store: store.station_exit(key, place, answer))

    def station_track(self, key: str, place: str, answer: station.TrackAnswer) -> station.Snapshot:
        return self._first(UnknownClient, lambda store: store.station_track(key, place, answer))

    def station_track_display(
        self, key: str, place: str, change: station.TrackDisplayChange
    ) -> station.Snapshot:
        return self._first(
            UnknownClient, lambda store: store.station_track_display(key, place, change)
        )

    def overview(self, key: str, places: list[str]) -> station.Overview:
        return self._first(UnknownClient, lambda store: store.overview(key, places))

    def set_push(self, key: str, token: station.PushToken | None) -> None:
        self._first(UnknownClient, lambda store: store.set_push(key, token))

    def screen_login(self, name: str, code: str) -> tuple[str, str]:
        return self._first(MissingRun, lambda store: store.screen_login(name, code))

    def screen_output(self, output: int) -> tuple[str, str]:
        """The Pi's outputs join the hub's own meet, never a Provbanan run in a browser."""
        return self.stores[0]().screen_output(output)

    def screen_picture(self, key: str) -> tuple[str, str | None, Drift, str]:
        return self._first(UnknownClient, lambda store: store.screen_picture(key))

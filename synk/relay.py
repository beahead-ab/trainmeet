"""Reläet (SYNK-05, SYNK-11, SYNK-22): phones and the cloud's TKL reach the meet's hub through
the cloud.

Outside the meet's network a client calls the cloud hub; nothing calls the Pi (SYNK-13). The
cloud keeps the call in a queue for the hub it names, the hub fetches its calls on its own
connection (long-poll) and sends each answer back, and the cloud gives the answer to the
client as it came. Nothing of the traffic is kept: a call lives only until it is answered or
times out.

The queue is in memory and waits with short sleeps rather than futures, so that it works the
same whichever event loop or thread a request is served on.
"""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass, field
from datetime import datetime
from threading import Lock
from typing import Final

from contracts.sync import RelayAnswer, RelayCall, RelayKind

ANSWER: Final = 30.0  # seconds a client waits for the hub's answer
GONE: Final = 60.0  # seconds without a fetch before the hub counts as not connected
QUEUE: Final = 200  # calls waiting for one hub
TAKE: Final = 50  # calls handed over at a time
STEP: Final = 0.05  # seconds between looks


# The run arrives once a second, separately from the long-poll. Never keep a layer of
# people around to bridge a break in that contact (LF29).
MAP_CONTACT: Final = 10.0
MAP_QUEUE: Final = 40  # including those still waiting in the cloud
MAP_IN_FLIGHT: Final = 32  # at most half the Pi's 64 workers, even in a burst of photos


@dataclass(frozen=True)
class MapLink:
    hub_id: str
    meet: str
    linked: datetime


class RelayError(Exception):
    """The message is for the client."""

    status = 503


class NotConnected(RelayError):
    def __init__(self) -> None:
        super().__init__("Träffens hubb är inte ansluten till molnet just nu.")


class NoAnswer(RelayError):
    status = 504

    def __init__(self) -> None:
        super().__init__("Träffens hubb svarade inte i tid.")


class Busy(RelayError):
    status = 429

    def __init__(self) -> None:
        super().__init__("Reläet har för många anrop till träffens hubb just nu.")


@dataclass
class _Hub:
    heard: float = float("-inf")
    leads: tuple[MapLink, str, float] | None = None
    reader: MapLink | None = None
    poll: int = 0
    map_calls: dict[str, MapLink] = field(default_factory=dict)
    waiting: list[RelayCall] = field(default_factory=list)
    taken: set[str] = field(default_factory=set)
    answers: dict[str, RelayAnswer] = field(default_factory=dict)


class Relay:
    def __init__(self) -> None:
        self._hubs: dict[str, _Hub] = {}
        self._lock = Lock()

    def _hub(self, hub_id: str) -> _Hub:
        return self._hubs.setdefault(hub_id, _Hub())

    def connected(self, hub_id: str) -> bool:
        """Has the hub fetched its calls lately?"""
        with self._lock:
            hub = self._hubs.get(hub_id)
            return hub is not None and time.monotonic() - hub.heard < GONE

    def leading(self, link: MapLink, epoch: str) -> None:
        """Only a successful drift sync identifies the leader. Never route by display name."""
        with self._lock:
            self._hub(link.hub_id).leads = (link, epoch, time.monotonic())

    def map_link(self, meet: str, epoch: str) -> MapLink | None:
        """Exactly one fresh leader and a reader on that same link, otherwise no icons."""
        with self._lock:
            now = time.monotonic()
            found: MapLink | None = None
            for hub in self._hubs.values():
                if hub.leads is None:
                    continue
                link, run, heard = hub.leads
                if link.meet != meet or run != epoch or now - heard >= MAP_CONTACT:
                    continue
                if found is not None or hub.reader != link or now - hub.heard >= GONE:
                    return None
                found = link
            return found

    async def ask(
        self, hub_id: str, call: RelayCall, timeout: float = ANSWER, *, link: MapLink | None = None
    ) -> RelayAnswer:
        """A client's call, answered by the hub. Raises RelayError."""
        with self._lock:
            hub = self._hubs.get(hub_id)
            if hub is None or time.monotonic() - hub.heard >= GONE:
                raise NotConnected()
            if len(hub.waiting) + len(hub.taken) >= QUEUE:
                raise Busy()
            if call.kind == RelayKind.DRIVER_MAP:
                if link is None or link.hub_id != hub_id or hub.reader != link:
                    raise NotConnected()
                if len(hub.map_calls) >= MAP_QUEUE:
                    raise Busy()
                hub.map_calls[call.id] = link
            hub.waiting.append(call)
        deadline = time.monotonic() + timeout + call.wait
        try:
            while time.monotonic() < deadline:
                with self._lock:
                    answer = hub.answers.pop(call.id, None)
                if answer is not None:
                    return answer
                await asyncio.sleep(STEP)
            raise NoAnswer()
        finally:
            with self._lock:
                hub.answers.pop(call.id, None)
                hub.taken.discard(call.id)
                hub.map_calls.pop(call.id, None)
                if call in hub.waiting:
                    hub.waiting.remove(call)

    async def take(
        self, hub_id: str, wait: float, *, reader: MapLink | None = None
    ) -> list[RelayCall]:
        """The hub fetches its calls: at once if there are any, otherwise when one comes or
        the wait is over."""
        deadline = time.monotonic() + wait
        # The Pi has one poll per address. After a restart the previous HTTP request
        # may live on in the cloud. It must neither steal calls nor change map support.
        with self._lock:
            hub = self._hub(hub_id)
            hub.poll += 1
            poll = hub.poll
            hub.reader = reader
        while True:
            with self._lock:
                if hub.poll != poll:
                    break
                hub.heard = time.monotonic()
                # Old clients cannot read the new kind. A key for a different meet on
                # the same Pi must not fetch a map request either.
                calls: list[RelayCall] = []
                remaining: list[RelayCall] = []
                available = MAP_IN_FLIGHT - len(hub.taken.intersection(hub.map_calls))
                for call in hub.waiting:
                    link = hub.map_calls.get(call.id)
                    if len(calls) >= TAKE or (link and (link != reader or available <= 0)):
                        remaining.append(call)
                        continue
                    calls.append(call)
                    if link:
                        available -= 1
                hub.waiting = remaining
                hub.taken.update(call.id for call in calls)
            if calls or time.monotonic() >= deadline:
                return calls
            await asyncio.sleep(STEP)
        # Keep the original pace even if two processes overlap during an upgrade.
        await asyncio.sleep(max(0.0, deadline - time.monotonic()))
        return []

    def answer(self, hub_id: str, answer: RelayAnswer, *, sender: MapLink | None = None) -> bool:
        """The hub's answer to a call it fetched. False if no client waits for it any more."""
        with self._lock:
            hub = self._hubs.get(hub_id)
            if hub is None or answer.id not in hub.taken:
                return False
            link = hub.map_calls.get(answer.id)
            if link is not None and link != sender:
                return False
            hub.taken.discard(answer.id)
            hub.answers[answer.id] = answer
            hub.heard = time.monotonic()
            return True

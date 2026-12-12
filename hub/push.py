"""Push for the hub's meet (F20): once a second, the new drift events become notices to the
phones approved for their place. Only the hub that leads sends; a hub that follows is quiet,
and the leader's notices reach the phones the way they came."""

from __future__ import annotations

import logging
from collections.abc import Callable
from datetime import timedelta
from threading import Event
from typing import Final

from contracts import drift as events
from contracts.sync import Push
from drift.engine import now_utc
from drift.store import MissingRun, PreviewStore
from hub.running import Running
from synk.push import FakePush, PushSender

LOGGER = logging.getLogger("hub.notiser")
# One worker, no extra queue per tick. Bound both the history window and the fan-out.
MAX_EVENTS: Final = 500
MAX_PUSHES: Final = 500
MAX_AGE: Final = timedelta(minutes=5)  # APNs expiration
KINDS: Final = {
    events.EventKind.CLEARANCE_REQUESTED,
    events.EventKind.CLEARANCE_REMINDED,
    events.EventKind.CLEARANCE_ANSWERED,
    events.EventKind.TRAIN_DEPARTED,
}


class Pusher:
    def __init__(self, running: Running, sender: PushSender) -> None:
        self.running = running
        self.sender = sender
        self._run: str | None = None
        self._after = 0

    def run(self, stop: Event, interval: float) -> None:
        """Only this worker talks to APNs or the cloud. Missed ticks do not queue work."""
        while not stop.wait(interval):
            try:
                self.round(stop)
            except Exception as error:
                LOGGER.warning("Notiserna kunde inte skickas (%s)", type(error).__name__)

    def round(self, stop: Event | None = None) -> int:
        """Best effort, without retries: advance before sending, even on a lost response."""
        store = self.running.store
        try:
            run = store.current()
            if run != self._run:
                # A restart or a different running meet must not replay old messages.
                newest = store.notice_events(run, 0, 1)
                self._run = run
                self._after = newest[0].seq if newest else 0
                return 0
            return self._deliver(store, run, stop)
        except MissingRun:
            return 0

    def _deliver(self, store: PreviewStore, run: str, stop: Event | None) -> int:
        fresh = store.notice_events(run, self._after, MAX_EVENTS)
        if not fresh:
            return 0
        self._after = fresh[0].seq
        expiry = {event.seq: event.wall_time + MAX_AGE for event in fresh if event.kind in KINDS}
        if not expiry or store.leader(run) is not None:
            return 0
        targets = store.push_targets(run)
        if not targets:
            return 0
        after = fresh[-1].seq - 1
        through, notices = store.notices(run, after)
        # Another event may have arrived between the two reads. It belongs to the
        # next round. Never send it in both rounds.
        pushes: list[Push] = []
        seen: set[tuple[int, str, bool]] = set()
        for notice in reversed(notices):
            if notice.seq not in expiry:
                continue
            for token, places in targets:
                key = notice.seq, token.token, token.sandbox
                if notice.place in places and key not in seen:
                    seen.add(key)
                    pushes.append(Push(token=token, notice=notice))
                    if len(pushes) == MAX_PUSHES:
                        break
            if len(pushes) == MAX_PUSHES:
                break

        sent = 0
        for push in reversed(pushes):
            if stop is not None and stop.is_set():
                break
            if self.running.store is not store or store.current() != run or store.leader(run):
                break
            if sent:
                # The previous call may have taken seconds. Re-read permissions and
                # invalidate notices already answered, cancelled or superseded.
                targets = store.push_targets(run)
                if store.notice_events(run, through, 1):
                    through, notices = store.notices(run, after)
            if push.notice not in notices or now_utc() >= expiry[push.notice.seq]:
                continue
            if not any(t == push.token and push.notice.place in places for t, places in targets):
                continue
            if stop is not None and stop.is_set():
                break
            self.sender.send([push])
            sent += 1
        return sent


class Senders:
    """Which way the notices go: Apple's service when this hub has the key (the cloud),
    otherwise up to the cloud the meet is followed in (a Pi), otherwise the pretend service."""

    def __init__(
        self,
        apns: PushSender | None,
        cloud: PushSender,
        fake: FakePush,
        linked: Callable[[], bool],
    ) -> None:
        self.apns = apns
        self.cloud = cloud
        self.fake = fake
        self.linked = linked

    @property
    def own(self) -> PushSender:
        """The way out from this hub itself, for its own notices and a Pi's."""
        return self.apns if self.apns is not None else self.fake

    @property
    def name(self) -> str:
        return self.chosen().name

    def chosen(self) -> PushSender:
        if self.apns is None and self.linked():
            return self.cloud
        return self.own

    def send(self, pushes: list[Push]) -> None:
        self.chosen().send(pushes)

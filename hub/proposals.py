"""Pass committed changes to Planering at the meet's home (4.4, DRIFT-04, #382).

Synk moves events between hubs as before. Both the original writer and the receiving
hub queue changes in the same commit as the events. Only the home writes proposals.
No Drift lock is held during the handover. Planering already handles repeated ids.
"""

from __future__ import annotations

import logging
import re
from collections.abc import Callable
from pathlib import Path
from threading import Event, Lock

from contracts.drift import ChangeMade, ChangeRef, EventKind, StationProposed
from drift.store import pending_proposals, proposals_delivered
from planering.store import Planning

LOGGER = logging.getLogger("hub.proposals")


class ProposalDelivery:
    def __init__(self, planning: Planning, here: Callable[[str], bool]) -> None:
        self.planning = planning
        self.here = here
        self._lock = Lock()
        self._retry: set[tuple[str, Path]] = set()

    def deliver(self, meet: str, path: Path) -> None:
        try:
            pending = pending_proposals(path)
            if not pending:
                return
            if self.here(meet):
                for _, event in pending:
                    if event.kind == EventKind.CHANGE_MADE:
                        made = ChangeMade.model_validate(event.data)
                        self.planning.propose(
                            meet,
                            event.version,
                            made.change_id,
                            made.change,
                            made.train_number,
                            copied_number=made.copied_number,
                            names=made.names,
                        )
                    elif event.kind == EventKind.STATION_PROPOSED:
                        assert event.place is not None
                        self.planning.propose_station(
                            meet,
                            event.version,
                            event.place,
                            event.wall_time,
                            StationProposed.model_validate(event.data),
                        )
                    elif event.kind == EventKind.CHANGE_DROPPED:
                        self.planning.withdraw(meet, ChangeRef.model_validate(event.data).change_id)
            # At another hub the durable event itself is what Synk delivers.
            proposals_delivered(path, [row for row, _ in pending])
        except Exception:
            # The train already runs. Never tell the dispatcher to try the command again.
            LOGGER.exception("Förslagen för %s väntar. Hubben försöker igen.", meet)
            with self._lock:
                self._retry.add((meet, path))

    def recover(self, folder: Path) -> None:
        """Also recover inactive runs. Never choose the destination from the open meet."""
        for path in folder.glob("*-v*.sqlite3"):
            match = re.fullmatch(r"([a-z0-9-]{1,80})-v[1-9][0-9]*", path.stem)
            if match and not path.is_symlink() and path.is_file():
                self.deliver(match[1], path)

    def retry_pending(self, stop: Event | None = None) -> None:
        with self._lock:
            todo, self._retry = self._retry, set()
        for meet, path in todo:
            if stop is not None and stop.is_set():
                return
            self.deliver(meet, path)

    def retry(self, stop: Event) -> None:
        while not stop.wait(10):
            self.retry_pending(stop)

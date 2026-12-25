"""The meet the hub runs: Provbanan or a published version, kept by Synk (steg 4a, SYNK-08).

Each running meet and version has a file of its own (spec 7: Drift has its own file per
running meet), so an import can never lock Drift. Byt träff starts a run in the new file and
makes it the hub's meet; boxes and clients of the meet before must join the new one with its
code (B14). Which meet runs is kept in a small file, so a restart keeps it.
"""

from __future__ import annotations

import fcntl
import json
import re
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from datetime import timedelta
from hashlib import sha256
from pathlib import Path
from threading import Lock
from typing import Final

from contracts.common import Weekday
from contracts.drift import DriftEvent, Leader, ProposalStatus
from contracts.meet import MeetPackage
from contracts.reasons import Reason
from core.sqlite import reading
from drift.copy import EventCopy
from drift.engine import Refused, now_utc
from drift.exits import ExitMemory
from drift.station_tracks import TrackMemory
from drift.store import MissingRun, PreviewStore, reported_version
from hub.proposals import ProposalDelivery
from planering.store import Planning, PlanningError
from synk.follower import Leading
from synk.store import SyncError, Versions, newer

PROVBANAN: Final = "provbanan"
LIFETIME: Final = timedelta(days=3650)
MAX_RUNS: Final = 64
MAX_ACTIONS: Final = 1_000_000
# Boxes, station clients and screens of each kind in the hub's meet: more than a big meet has
# (Värnamo has 31 places), with room for phones and screens beside the boxes.
MAX_CLIENTS: Final = 300
# A run another hub leads and was heard from this recently is followed, never started anew
# (SYNK-14): two hubs never decide for the same meet.
FOLLOW_WINDOW: Final = timedelta(minutes=5)
_SAFE = re.compile(r"^[a-z0-9-]{1,80}$")


class UnknownMeet(LookupError):
    """No such meet or version to run."""


class RunChanged(Exception):
    """A start made from an earlier view of Nu (H82)."""


def _linked_people(path: Path) -> set[str]:
    """The people in TrainMeet ID with a driver in a Drift file, without opening it as one."""
    if not path.is_file() or path.is_symlink():
        return set()
    with reading(path) as db:
        if not db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='driver'"
        ).fetchone():
            return set()
        rows = db.execute("SELECT DISTINCT person FROM driver WHERE person IS NOT NULL")
        return {str(row[0]) for row in rows.fetchall()}


def run_key(run_id: str) -> str:
    """The public X-TrainMeet-Run marker. Never expose the run credential itself."""
    return sha256(run_id.encode()).hexdigest()


class WithdrawnVersion(UnknownMeet):
    """A version withdrawn in Planering: it can no longer be started (PLAN-18)."""


class NeedsNewerHub(UnknownMeet):
    """The version needs a newer hub than this one (GRUND-18)."""

    def __init__(self, needed: str, running: str) -> None:
        super().__init__(
            f"Versionen kräver Hubben {needed} eller nyare. Den här hubben är {running}."
        )


class Running:
    def __init__(
        self,
        data_dir: Path,
        provbanan: MeetPackage,
        provbanan_key: str,
        planning: Planning,
        versions: Versions,
        hub_version: str = "0.0.0",
        usb: Path | None = None,
    ) -> None:
        self.data_dir = data_dir
        # Where a USB stick is mounted, for the copy of the drift events (DRIFT-21).
        self.usb = usb
        self.provbanan = provbanan
        self.provbanan_key = provbanan_key
        self.planning = planning
        self.versions = versions
        self.hub_version = hub_version
        # Planering's answers from the cloud, for a meet this hub follows (4.4, SYNK-02), and
        # whether the meet's home is here (H35).
        self.followed_answers: Callable[[str], dict[str, ProposalStatus]] = lambda meet: {}
        self.home_here: Callable[[str], bool] = lambda meet: True
        self.proposals = ProposalDelivery(planning, lambda meet: self.home_here(meet))
        self.state_path = data_dir / "drift" / "running.json"
        self._stores: dict[tuple[str, int], PreviewStore] = {}
        self._lock = Lock()
        self._looked_at: set[tuple[str, str, int]] = set()
        # Earlier meets' answers about the stations' exits, for every meet the hub runs (H26).
        self.exit_memory = ExitMemory(data_dir / "drift" / "utfarter.sqlite3")
        self.track_memory = TrackMemory(data_dir / "drift" / "spar.sqlite3")
        self.meet, self.version = PROVBANAN, 1
        self._refresh_selection()

    def _refresh_selection(self) -> None:
        """A different hub process may have selected a different file while we were up."""
        try:
            saved = json.loads(self.state_path.read_text(encoding="utf-8"))
            meet, version = str(saved["meet"]), int(saved["version"])
            if (meet, version) != (self.meet, self.version):
                self._package(meet, version)
                self.meet, self.version = meet, version
        except (OSError, ValueError, KeyError, TypeError, UnknownMeet):
            pass

    @contextmanager
    def _selecting(self) -> Iterator[None]:
        """Serialise decisions across all runs, even when the target is another file."""
        with self._lock:
            self.state_path.parent.mkdir(parents=True, exist_ok=True)
            with self.state_path.with_suffix(".lock").open("ab") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                self._refresh_selection()
                yield

    @property
    def store(self) -> PreviewStore:
        """The running meet's store."""
        with self._lock:
            self._refresh_selection()
            return self._store(self.meet, self.version)

    def saved_files(self) -> list[tuple[Path, str, int]]:
        """Only files created for a hub meet. Never the browser's own preview database."""
        files = [(self.data_dir / "traff.sqlite3", PROVBANAN, 1)]
        for path in (self.data_dir / "drift").glob("*-v*.sqlite3"):
            meet, _, version = path.stem.rpartition("-v")
            if _SAFE.fullmatch(meet) and version.isdigit() and meet != PROVBANAN:
                files.append((path, meet, int(version)))
        return [entry for entry in files if entry[0].is_file() and not entry[0].is_symlink()]

    def selected_version(self) -> tuple[str, int]:
        with self._lock:
            self._refresh_selection()
            return self.meet, self.version

    def confirmed(self, meet: str, keys: dict[int, str]) -> tuple[int, Leader] | None:
        """The latest Pi report for a meet outside Nu. Never guess from a filename or a
        publication date. A version switch stays in the file of the starting version."""
        if meet in (PROVBANAN, self.selected_version()[0]):
            return None
        latest: tuple[int, Leader] | None = None
        for path, saved, initial in self.saved_files():
            if saved != meet or initial not in keys:
                continue
            report = reported_version(path, initial, keys[initial])
            if report and (not latest or report[1].heard > latest[1].heard):
                latest = report
        return latest

    def linked_stores(self, person: str) -> list[PreviewStore]:
        """Drift files with this person's profiles, also after changing meet or restarting."""
        found = []
        for path, meet, number in self.saved_files():
            if person in _linked_people(path):
                with self._lock:
                    found.append(self._store(meet, number))
        return found

    def linked_people(self) -> set[str]:
        """Everyone in TrainMeet ID with a driver in any of the hub's Drift files (LOK-16)."""
        return {p for path, _, _ in self.saved_files() for p in _linked_people(path)}

    @contextmanager
    def selected(self, run_id: str) -> Iterator[PreviewStore]:
        """Keep start/follow from replacing a run during a local operation on it."""
        with self._selecting():
            store = self._store(self.meet, self.version)
            if store.current() != run_id:
                raise Refused(Reason.STALE_MEET_CONTEXT)
            yield store

    def start(
        self,
        meet: str,
        version: int,
        traffic_day: Weekday | None,
        game_day: int,
        *,
        expected_run: str | None,
    ) -> tuple[PreviewStore, str]:
        """Only replace the run the caller saw. A lost reply never authorises another start."""
        with self._selecting():
            try:
                current = run_key(self._store(self.meet, self.version).current())
            except MissingRun:
                current = None
            if current != expected_run:
                raise RunChanged()
            if meet != PROVBANAN and self.withdrawn(meet, version):
                raise WithdrawnVersion()
            store = self._store(meet, version)
            run_id = self._led_elsewhere(store) or store.start(traffic_day, game_day, replace=True)
            self._select(meet, version)
            return store, run_id

    def follow(self, meet: str, version: int) -> None:
        """Molnhubben följer Pi:n live (SYNK-14): the run the Pi leads becomes this hub's meet,
        without a run of its own."""
        with self._selecting():
            self._store(meet, version)
            if (self.meet, self.version) != (meet, version):
                self._select(meet, version)

    def mirror(self, meet: str, version: int) -> PreviewStore:
        """The store the runs of the meet and version are kept in, also those another hub
        leads."""
        with self._lock:
            return self._store(meet, version)

    def leading(self) -> Leading | None:
        """The run this hub leads, for Synk to send up: none in Provbanan or while following."""
        if self.meet == PROVBANAN:
            return None
        store = self.store
        try:
            run_id = store.current()
        except MissingRun:
            return None
        if store.leader(run_id) is not None:
            return None
        return Leading(self.meet, self.version, run_id, store.package_key)

    def following(self) -> Leading | None:
        """The run of this hub's meet that another hub leads (SYNK-14)."""
        if self.meet == PROVBANAN:
            return None
        store = self.store
        try:
            run_id = store.current()
        except MissingRun:
            return None
        if store.leader(run_id) is None:
            return None
        return Leading(self.meet, self.version, run_id, store.package_key)

    def events_after(self, run: str, seq: int) -> list[DriftEvent]:
        return self.store.events_after(run, seq)

    def receive(self, run: str, leader: str, events: list[DriftEvent]) -> int:
        return self.store.receive(run, leader, events)[0]

    def give_way(self, run: str, leader: str, events: list[DriftEvent]) -> int:
        return self.store.give_way(run, leader, events)

    def answers(self, meet: str) -> dict[str, ProposalStatus]:
        """Planering's answer to each driftändring: from the meet's home (4.4, H35)."""
        here, there = self.planning.answers(meet), self.followed_answers(meet)
        return {**there, **here} if self.home_here(meet) else {**here, **there}

    def _led_elsewhere(self, store: PreviewStore) -> str | None:
        try:
            run_id = store.current()
        except MissingRun:
            return None
        led = store.leader(run_id)
        return run_id if led is not None and now_utc() - led[1] < FOLLOW_WINDOW else None

    def _select(self, meet: str, version: int) -> None:
        pending = self.state_path.with_suffix(".tmp")
        pending.write_text(json.dumps({"meet": meet, "version": version}), encoding="utf-8")
        pending.replace(self.state_path)
        self.meet, self.version = meet, version

    def _package(self, meet: str, version: int) -> tuple[MeetPackage, str]:
        """The package and the key its runs carry: the checksum it was published with."""
        if meet == PROVBANAN:
            if version != 1:
                raise UnknownMeet()
            return self.provbanan, self.provbanan_key
        try:
            published, data = self.versions.stored(meet, version)
            package = MeetPackage.model_validate_json(data)
        except SyncError as error:
            raise UnknownMeet() from error
        if newer(package.requires_hub, self.hub_version):
            raise NeedsNewerHub(str(package.requires_hub), self.hub_version)
        return package, published.checksum

    def withdrawn(self, meet: str, version: int) -> bool:
        """Is the version withdrawn in Planering (PLAN-18)?"""
        if meet == PROVBANAN:
            return False
        return any(
            v.number == version and v.withdrawn is not None for v in self.versions.versions(meet)
        )

    def latest(self, meet: str) -> int | None:
        """The newest version of the meet that is not withdrawn."""
        if meet == PROVBANAN:
            return None
        numbers = [v.number for v in self.versions.versions(meet) if v.withdrawn is None]
        return max(numbers, default=None)

    def included(self, meet: str, version: int) -> list[str]:
        """Drop only the changes included in the chosen version (H4). The follower has
        the versions, but not necessarily the draft or even the planner's answers."""
        if meet == PROVBANAN:
            return []
        try:
            chosen = next((v for v in self.versions.versions(meet) if v.number == version), None)
            if chosen is None:
                return []
            if chosen.included_changes is not None:
                return chosen.included_changes
            # Versions published before the list existed: keep the old local lookup.
            return [
                p.id
                for p in self.planning.proposals(meet)
                if p.status == ProposalStatus.TAKEN
                and p.answered is not None
                and p.answered <= chosen.published
            ]
        except PlanningError:
            return []

    def take_small_corrections(self) -> bool:
        """Små rättelser (F5, DRIFT-31): the newest version of the running meet is looked at
        once, and taken at once if it only corrects times and tracks of trains that have not
        run. True if it was taken."""
        # Pin the candidate to one concrete run, then release the selection lock before
        # talking to Synk and Planering. A different process may start a run meanwhile.
        store = self.store
        meet = store.package.meet.id
        if meet == PROVBANAN:
            return False
        run_id = store.current()
        latest = self.latest(meet)
        if latest is None:
            return False
        seen = (meet, run_id, latest)
        if seen in self._looked_at or store.leader(run_id) is not None:
            return False
        included = self.included(meet, latest)
        try:
            with self.selected(run_id) as selected:
                if selected is not store or seen in self._looked_at:
                    return False
                taken = store.take_small_correction(run_id, latest, included)
                self._looked_at.add(seen)
                return taken
        except Refused as error:
            # A stale run or a follower must not consume the next leader's decision.
            if error.reason == Reason.UNKNOWN_VERSION:
                self._looked_at.add(seen)  # needs a newer hub or was withdrawn
            return False

    def _versions(self, meet: str) -> Callable[[int], MeetPackage]:
        """The meet's versions for a switch in the running meet (DRIFT-29). A version is frozen,
        so each is read once. Withdrawal is checked separately at a live switch
        to keep historical replay possible."""
        cache: dict[int, MeetPackage] = {}

        def read(number: int) -> MeetPackage:
            if number not in cache:
                try:
                    package = self.versions.package(meet, number)
                except SyncError as error:
                    raise LookupError(number) from error
                if newer(package.requires_hub, self.hub_version):
                    raise LookupError(number)
                cache[number] = package
            return cache[number]

        return read

    def _store(self, meet: str, version: int) -> PreviewStore:
        key = (meet, version)
        if key not in self._stores:
            package, package_key = self._package(meet, version)
            if meet == PROVBANAN:
                # The file the hub's meet has had since step 3.
                path = self.data_dir / "traff.sqlite3"
            else:
                if not _SAFE.match(meet):
                    raise UnknownMeet()
                path = self.data_dir / "drift" / f"{meet}-v{version}.sqlite3"
            self._stores[key] = PreviewStore(
                path,
                package,
                packages=None if meet == PROVBANAN else self._versions(meet),
                switch_target=lambda number: self.versions.switch_target(meet, number),
                lifetime=LIFETIME,
                max_runs=MAX_RUNS,
                max_actions=MAX_ACTIONS,
                max_clients=MAX_CLIENTS,
                version=version,
                package_key=package_key,
                copy=EventCopy(self.usb, f"{meet}-v{version}") if self.usb else None,
                exit_memory=self.exit_memory,
                track_memory=self.track_memory,
                preview=meet == PROVBANAN,
                on_proposal=None
                if meet == PROVBANAN
                else lambda: self.proposals.deliver(meet, path),
            )
        return self._stores[key]

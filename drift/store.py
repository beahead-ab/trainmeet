"""SQLite backing for independent, temporary Provbanan runs on the public test hub."""

from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable, Iterable, Iterator
from contextlib import AbstractContextManager, ExitStack, closing, contextmanager, nullcontext
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from itertools import chain
from pathlib import Path
from secrets import randbelow, token_hex, token_urlsafe
from threading import Lock, local
from typing import Any, Final, TypeVar

from contracts import drift as events
from contracts import station
from contracts.common import Weekday, checksum
from contracts.meet import DriverLevel, MeetPackage, PlaceKind
from contracts.reasons import TEXT_SV, Reason
from contracts.station_outside import ReceiverKind, StationOutside
from contracts.terminal import DisplaySize
from core.sqlite import add_columns, connect, prepare, reading
from core.station_exits import couple
from drift.automatik import Automatik
from drift.copy import EventCopy
from drift.drivers import checked_in, messages_here, release
from drift.engine import (
    OFFER_SECONDS,
    Caller,
    Clock,
    Drift,
    IncompatibleChange,
    Outcome,
    Refused,
    model_time,
    now_utc,
)
from drift.exits import ExitMemory
from drift.notices import notices
from drift.now import now as traffic_now
from drift.run_packages import RunPackages
from drift.snapshot import (
    automats_asked,
    local_requests,
    part_answers,
    ready_asks,
    remote_routes,
    ring_answers,
    snapshot,
)
from drift.station_tracks import TrackMemory, links, needs_answer
from drift.terminal import Box, Boxes, waiting_frame
from drift.terminal_text import COUNTRY_LANGUAGE
from drift.track_display import base_order, checked, shown

RUN_LIFETIME: Final = timedelta(days=1)
LEADER_SILENCE: Final = timedelta(seconds=45)  # TRAFIK-08, also leaderSilent in traff.ts.
MAX_RUNS: Final = 256
MAX_ACTIONS: Final = 2000
MAX_CLIENTS: Final = 16  # boxes, station clients and screens of each kind in a Provbanan run
MAX_REFUSALS: Final = 500
# Bound what a store keeps between polls. A longer run still plays back in full.
_PICTURE_EVENTS: Final = 10_000
_PICTURE_CHARS: Final = 8_000_000
# Drivers in a run: more than a big meet has drivers, phones changed included (LOK-40).
MAX_DRIVERS: Final = 500
# A driver's photo is a small picture the phone has already cut and scaled (LOK-27).
PHOTO_MAX_BYTES: Final = 96 * 1024
# The photos of the papers run after the paper (LOK-29), cleaned, for Förare to compare with
# what was read: as many pages as a big meet's drivers photograph, and then no more are kept.
MAX_PAPER_PAGES: Final = 400

T = TypeVar("T")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS preview_run (
    id TEXT PRIMARY KEY, expires REAL NOT NULL, package TEXT NOT NULL, boot TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS preview_event (
    run_id TEXT NOT NULL REFERENCES preview_run(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (run_id, seq)
);
-- Only candidates for a version switch. Free text can also match, so check the event
-- kind on read. Avoid parsing every event at each heartbeat or every new write.
CREATE INDEX IF NOT EXISTS preview_switch ON preview_event(run_id, seq)
    WHERE instr(body,'version.switched')>0;
CREATE TABLE IF NOT EXISTS pending_proposal (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL, seq INTEGER NOT NULL,
    FOREIGN KEY (run_id, seq) REFERENCES preview_event(run_id, seq) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS preview_receipt (
    run_id TEXT NOT NULL REFERENCES preview_run(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL, message_id TEXT NOT NULL, reason TEXT,
    PRIMARY KEY (run_id, client_id, message_id)
);
CREATE TABLE IF NOT EXISTS preview_join (
    run_id TEXT PRIMARY KEY REFERENCES preview_run(id) ON DELETE CASCADE,
    code TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS preview_box (
    client_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES preview_run(id) ON DELETE CASCADE,
    key_hash TEXT NOT NULL UNIQUE,
    created REAL NOT NULL,
    state TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS station_client (
    client_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES preview_run(id) ON DELETE CASCADE,
    created REAL NOT NULL,
    request TEXT NOT NULL,
    status TEXT NOT NULL,
    places TEXT NOT NULL,
    key_hash TEXT UNIQUE,
    key_once TEXT
);
CREATE TABLE IF NOT EXISTS station_refused (
    client_id TEXT NOT NULL REFERENCES station_client(client_id) ON DELETE CASCADE,
    place TEXT NOT NULL,
    PRIMARY KEY (client_id, place)
);
CREATE TABLE IF NOT EXISTS station_push (
    client_id TEXT PRIMARY KEY REFERENCES station_client(client_id) ON DELETE CASCADE,
    token TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS screen (
    client_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES preview_run(id) ON DELETE CASCADE,
    key_hash TEXT NOT NULL UNIQUE,
    created REAL NOT NULL,
    name TEXT NOT NULL,
    view TEXT
);
CREATE TABLE IF NOT EXISTS drift_refusal (
    run_id TEXT NOT NULL REFERENCES preview_run(id) ON DELETE CASCADE,
    at REAL NOT NULL, model_time TEXT NOT NULL, client_id TEXT NOT NULL, place TEXT,
    what TEXT NOT NULL, reason TEXT, message TEXT NOT NULL, train_number TEXT
);
CREATE TABLE IF NOT EXISTS mirror_run (
    run_id TEXT PRIMARY KEY REFERENCES preview_run(id) ON DELETE CASCADE,
    leader TEXT NOT NULL, heard REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS forked_event (
    run_id TEXT NOT NULL REFERENCES preview_run(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL, body TEXT NOT NULL, set_aside REAL NOT NULL,
    PRIMARY KEY (run_id, seq)
);
CREATE TABLE IF NOT EXISTS station_exit (
    run_id TEXT NOT NULL REFERENCES preview_run(id) ON DELETE CASCADE,
    station_id TEXT NOT NULL, section TEXT NOT NULL, exit TEXT NOT NULL,
    PRIMARY KEY (run_id, station_id, section)
);
CREATE TABLE IF NOT EXISTS track_display (
    run_id TEXT NOT NULL REFERENCES preview_run(id) ON DELETE CASCADE,
    place TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT,
    PRIMARY KEY (run_id, place)
);
CREATE TABLE IF NOT EXISTS driver (
    driver_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES preview_run(id) ON DELETE CASCADE,
    key_hash TEXT NOT NULL UNIQUE,
    created REAL NOT NULL,
    name TEXT NOT NULL,
    level TEXT NOT NULL,
    state TEXT,
    person TEXT,
    photo BLOB,
    photo_type TEXT,
    photo_version INTEGER NOT NULL DEFAULT 0,
    show_on_map INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS driver_join (
    run_id TEXT PRIMARY KEY REFERENCES preview_run(id) ON DELETE CASCADE,
    code TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS paper_page (
    run_id TEXT NOT NULL REFERENCES preview_run(id) ON DELETE CASCADE,
    paper TEXT NOT NULL, page INTEGER NOT NULL, media_type TEXT NOT NULL, body BLOB NOT NULL,
    PRIMARY KEY (run_id, paper, page)
);
CREATE TABLE IF NOT EXISTS station_reply (
    run_id TEXT NOT NULL REFERENCES preview_run(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL, message_id TEXT NOT NULL, signature TEXT NOT NULL,
    answer TEXT NOT NULL,
    PRIMARY KEY (run_id, client_id, message_id)
);
-- Shared by every writer of this file, including Synk and older Hub processes.
-- A change in any run invalidates the store's one cached view. A rollback
-- rolls back the stamp along with the event. No event data is copied here.
CREATE TABLE IF NOT EXISTS picture_log (
    id INTEGER PRIMARY KEY CHECK(id=1), stamp BLOB NOT NULL
);
INSERT OR IGNORE INTO picture_log VALUES (1, randomblob(16));
CREATE TABLE IF NOT EXISTS roster_log (
    id INTEGER PRIMARY KEY CHECK(id=1), stamp BLOB NOT NULL
);
INSERT OR IGNORE INTO roster_log VALUES (1, randomblob(16));
""" + "".join(
    f"""
CREATE TRIGGER IF NOT EXISTS {log}_{action} AFTER {action} ON {table}
BEGIN
    UPDATE {log} SET stamp=randomblob(16) WHERE id=1;
END;
"""
    for log, table in (("picture_log", "preview_event"), ("roster_log", "station_client"))
    for action in ("INSERT", "UPDATE", "DELETE")
)


@dataclass(frozen=True)
class ScreenState:
    """The assignment and the traffic observed by one screen in a single read."""

    name: str
    view: str | None
    drift: Drift
    run_id: str
    at: datetime
    leader_silent: bool


class MissingRun(Exception):
    """The browser has no live preview run."""


class RunLimit(Exception):
    """A preview run or the shared test hub reached its limit."""


class UnknownBox(Exception):
    """The box's session key does not belong to a live run."""


class UnknownClient(Exception):
    """No station client with that id, or its key is not (or no longer) valid."""


class NotApproved(Exception):
    """The client is not approved for that place."""


class LeaderHeard(Exception):
    """Nu offered a takeover, but the other hub has made contact since."""


class ExitAnswered(Exception):
    """Hubbens fråga om utfarten är redan besvarad: det första svaret gäller (TRAFIK-05)."""

    def __init__(self, exit_id: str) -> None:
        super().__init__(f"Frågan är redan besvarad: utfart {exit_id}.")


class NotPreview(Exception):
    """Prova in TKL asked for a preview run, and the code belongs to a real meet (STUDIO-12)."""


class UnknownExit(Exception):
    """No such exit at the station, or no such section at the place."""


@dataclass(frozen=True)
class StationClient:
    """A station client of a run, as the remote control needs it (#36)."""

    client_id: str
    request: station.ConnectRequest
    status: str
    places: tuple[str, ...]

    @property
    def approved(self) -> bool:
        return self.status == station.ApprovalStatus.APPROVED.value

    @property
    def remote(self) -> bool:
        return self.request.kind == station.ClientKind.REMOTE


class UnknownDriver(Exception):
    """No driver in a live run with that key or id."""


@dataclass(frozen=True)
class DriverRecord:
    """A driver as the store keeps them, beside the events: the name, the level and whether a
    photo is there. The key is kept only as its hash, and the person from TrainMeet ID only
    as ID's id (LOK-16)."""

    id: str
    run_id: str
    name: str
    level: DriverLevel
    state: str | None
    person: str | None
    photo_type: str | None
    photo_version: int
    joined: datetime
    show_on_map: bool


@dataclass(frozen=True)
class MapCheckin:
    record: DriverRecord
    place: str
    fading: bool
    seq: int


def _waits(client: dict[str, Any]) -> bool:
    """A client under Väntar: waiting itself, or with a place it wants still waiting
    (TRAFIK-35)."""
    status = station.ApprovalStatus.WAITING.value
    return bool(
        client["status"] == status or any(w["status"] == status for w in client.get("wanted", []))
    )


def _key_hash(key: str) -> str:
    return sha256(key.encode()).hexdigest()


class KeyHash(str):
    """A station client's key as its hash, as the relay carries it (H31, SYNK-11). A station
    client's calls take it in place of the key."""


def key_hash(key: str) -> KeyHash:
    """What the relay sends instead of the key."""
    return KeyHash(_key_hash(key))


def epoch_of(run_id: str) -> str:
    """What the boxes see of their run. Never the run id itself: that is the browser's key."""
    return sha256(("epoch:" + run_id).encode()).hexdigest()[:16]


def switch_revision(run_id: str, drift: Drift) -> str:
    """A public fingerprint, never the run credential. A clock tick changes nothing.
    Queuing the same target again is a different decision, even within the same run."""
    return checksum(
        {
            "run": epoch_of(run_id),
            "context": drift.context.model_dump(mode="json"),
            "switch": drift.switch_seq,
            "changes": [(change.id, change.status.value) for change in drift.changes.values()],
        }
    )


def _check_switch(run_id: str, drift: Drift, check: events.SwitchCheck, *, queued: bool) -> None:
    if check.revision != switch_revision(run_id, drift):
        raise Refused(Reason.STALE_MEET_CONTEXT)
    waiting = drift.waiting_switch
    if queued != (waiting is not None) or (waiting and waiting.version != check.version):
        raise Refused(Reason.STALE_REVISION)
    if check.waits_for != drift.switch_waits_for(check.version):
        raise Refused(Reason.STALE_REVISION)


def reported_version(
    path: Path, initial: int, package_key: str
) -> tuple[int, events.Leader] | None:
    """H83. Read the leader and the last completed switch in one snapshot. No replay,
    ticking or selection. The Pi can ask for its first ack before it sends event one."""
    with reading(path) as db:
        if not db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='mirror_run'"
        ).fetchone():
            return None
        row = db.execute(
            "SELECT id FROM preview_run WHERE expires>? AND package=? ORDER BY rowid DESC LIMIT 1",
            (now_utc().timestamp(), package_key),
        ).fetchone()
        if row is None:
            return None
        run = row[0]
        _, leader, _ = _picture_time(db, run)
        if (
            leader is None
            or not db.execute(
                "SELECT 1 FROM preview_event WHERE run_id=? AND seq=1 "
                "AND json_extract(body,'$.kind')='meet.started'",
                (run,),
            ).fetchone()
        ):
            return None
        changed = db.execute(
            "SELECT json_extract(body,'$.data.version') FROM preview_event "
            "WHERE run_id=? AND instr(body,'version.switched')>0 "
            "AND json_extract(body,'$.kind')='version.switched' ORDER BY seq DESC LIMIT 1",
            (run,),
        ).fetchone()
        return (int(changed[0]) if changed else initial), leader


def pending_proposals(path: Path) -> list[tuple[int, events.DriftEvent]]:
    """Only unsent changes. A file from an earlier release may have no queue."""
    with reading(path) as db:
        if not db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='pending_proposal'"
        ).fetchone():
            return []
        return [
            (row, events.DriftEvent.model_validate_json(body))
            for row, body in db.execute(
                "SELECT p.id, e.body FROM pending_proposal p "
                "JOIN preview_event e USING(run_id, seq) ORDER BY p.id"
            )
        ]


def proposals_delivered(path: Path, rows: list[int]) -> None:
    """Never acknowledge a newer change added while Planering was writing."""
    with closing(connect(path)) as db, db:
        db.executemany("DELETE FROM pending_proposal WHERE id=?", ((row,) for row in rows))


_PROPOSAL_KINDS = {
    events.EventKind.CHANGE_MADE,
    events.EventKind.CHANGE_DROPPED,
    events.EventKind.STATION_PROPOSED,
}


class PreviewStore:
    def __init__(
        self,
        path: Path,
        package: MeetPackage,
        *,
        lifetime: timedelta = RUN_LIFETIME,
        max_runs: int = MAX_RUNS,
        max_actions: int = MAX_ACTIONS,
        version: int = 1,
        package_key: str | None = None,
        automation: bool = True,
        packages: Callable[[int], MeetPackage] | None = None,
        switch_target: Callable[[int], AbstractContextManager[bool]] | None = None,
        copy: EventCopy | None = None,
        max_clients: int = MAX_CLIENTS,
        exit_memory: ExitMemory | None = None,
        track_memory: TrackMemory | None = None,
        preview: bool = False,
        on_proposal: Callable[[], None] | None = None,
    ) -> None:
        """Provbanan's runs by default: one per browser for a day, with limits for the shared
        test hub. The hub's own meet uses the same store in a file of its own, with no end
        and no small limits (spec 7: a file per running meet). preview: the runs are
        Provbanan's, never a real meet; Prova in TKL connects only to such a run (STUDIO-12)."""
        self.path = path
        self.preview = preview
        self.on_proposal = on_proposal
        self.version = version
        # The meet's other versions, for a version switch in the run (DRIFT-29).
        self.packages = packages
        self.switch_target = switch_target
        self.lifetime = lifetime
        self.max_runs = max_runs
        self.max_actions = max_actions
        # Boxes, station clients and screens per run: few in Provbanan's runs on the shared
        # test hub, as many as a big meet has in the hub's own.
        self.max_clients = max_clients
        # Earlier meets' answers about the stations' exits, shared by the hub's meets (H26).
        self.exit_memory = exit_memory
        self.track_memory = track_memory
        # Which package a run belongs to. A published version brings the checksum it was
        # published with, so a run keeps its package when the contracts gain a field.
        self._run_packages = RunPackages(package, package_key, preview=preview, version=version)
        self.package_key = self._run_packages.key
        # Provbanan's runs per browser have no one ticking the automation, so it starts off.
        self.automation_on = automation
        self.boot = token_hex(16)
        # The USB copy of the hub's meet (DRIFT-21); Provbanan's runs have none.
        self.copy = copy
        # Queue local writers before BEGIN IMMEDIATE. When many screens poll at
        # once SQLite's busy handler would otherwise put each loser back to sleep.
        # Separate files, read transactions and post-commit deliveries stay independent.
        self._writer = Lock()
        self._last_picture: tuple[str, bytes, Drift] | None = None
        # A waiting box reads alongside the writer. It only needs the immutable
        # clock and the event count. Never share a mutable engine between readers.
        self._last_clock: tuple[str, bytes, Clock, int] | None = None
        self._last_clients: tuple[str, bytes, dict[str, StationClient]] | None = None
        self._local = local()
        # The automation of each run (F14): what it knows of contact lives in memory.
        self._automatik: dict[str, Automatik] = {}
        # Ready before any thread uses the file (core/sqlite.py).
        prepare(path, _SCHEMA)
        add_columns(path, "drift_refusal", [("model_second", "INTEGER"), ("train_number", "TEXT")])
        add_columns(path, "driver", [("show_on_map", "INTEGER NOT NULL DEFAULT 0")])

    @property
    def package(self) -> MeetPackage:
        """Starting and replaying the current plan must use the same meet and dates."""
        return self._run_packages.by_key[self.package_key]

    @package.setter
    def package(self, package: MeetPackage) -> None:
        # Keep the published key, but never reuse a previous diagram or a cached
        # replay after the current plan has been replaced.
        with self._writer:
            self._run_packages = RunPackages(
                package, self.package_key, preview=self.preview, version=self.version
            )
            self._last_picture = None
            self._last_clock = None
            self._last_clients = None

    @contextmanager
    def _transaction(
        self, opened: sqlite3.Connection | None = None
    ) -> Iterator[sqlite3.Connection]:
        # The events saved in this transaction, for the USB copy once they are committed.
        saved: list[tuple[str, list[events.DriftEvent]]] = []
        self._local.saved = saved
        try:
            with (
                self._writer,
                ExitStack() as pending,
                closing(connect(self.path)) if opened is None else nullcontext(opened) as db,
                db,
            ):
                self._local.pending = pending
                db.execute("PRAGMA foreign_keys=ON")
                db.execute("BEGIN IMMEDIATE")
                yield db
        finally:
            self._local.saved = None
            self._local.pending = None
        if self.copy is not None:
            for run_id, written in saved:
                self.copy.write(epoch_of(run_id), written)
        # Only after Drift commits and releases all of its locks.
        if self.on_proposal and any(
            e.kind in _PROPOSAL_KINDS for _, written in saved for e in written
        ):
            self.on_proposal()

    @contextmanager
    def _reading(self) -> Iterator[sqlite3.Connection]:
        """A transaction that only reads: it takes no write lock, so a write does not hold it up
        (core/sqlite.py)."""
        with reading(self.path) as db:
            yield db

    def _save(
        self,
        db: sqlite3.Connection,
        run_id: str,
        new_events: list[events.DriftEvent],
        *,
        mirror: bool = False,
    ) -> None:
        """The new events, written before Drift answers (DRIFT-21), and then copied to the USB
        stick if one is in. A run this hub follows takes events only from the hub that leads
        it (SYNK-14)."""
        if not new_events:
            return
        if not mirror and _mirrored(db, run_id):
            raise Refused(Reason.NOT_LEADER)
        db.executemany(
            "INSERT INTO preview_event VALUES (?, ?, ?)",
            ((run_id, event.seq, event.model_dump_json()) for event in new_events),
        )
        if self.on_proposal:
            db.executemany(
                "INSERT INTO pending_proposal (run_id, seq) VALUES (?, ?)",
                ((run_id, e.seq) for e in new_events if e.kind in _PROPOSAL_KINDS),
            )
        saved = getattr(self._local, "saved", None)
        if saved is not None:
            saved.append((run_id, list(new_events)))

    def _can_switch(self, number: int) -> bool:
        if self.switch_target is None:
            return True
        pending: ExitStack | None = getattr(self._local, "pending", None)
        if pending is None:
            with self.switch_target(number) as allowed:
                return allowed
        return pending.enter_context(self.switch_target(number))

    def _boot(self, db: sqlite3.Connection, run_id: str, now: datetime) -> tuple[str, MeetPackage]:
        row = db.execute(
            "SELECT boot, package FROM preview_run WHERE id=? AND expires>?",
            (run_id, now.timestamp()),
        ).fetchone()
        if row is None or row[1] not in self._run_packages.by_key:
            raise MissingRun()
        return str(row[0]), self._run_packages.by_key[row[1]]

    def _replay(self, rows: Iterable[tuple[str]], now: datetime, package: MeetPackage) -> Drift:
        history = [events.DriftEvent.model_validate_json(body) for (body,) in rows]
        return Drift(
            package,
            history,
            now=now,
            version=self.version,
            packages=self.packages,
            can_switch=self._can_switch,
        )

    def _load(
        self, db: sqlite3.Connection, run_id: str, now: datetime, *, restart: bool = True
    ) -> Drift:
        boot, package = self._boot(db, run_id, now)
        rows = db.execute("SELECT body FROM preview_event WHERE run_id=? ORDER BY seq", (run_id,))
        drift = self._replay(rows, now, package)
        if restart and boot != self.boot and not _mirrored(db, run_id):
            size = len(drift.history)
            drift.pause_after_restart(now)
            self._save(db, run_id, drift.history[size:])
            self._restart_boxes(db, run_id, drift, now)
            db.execute("UPDATE preview_run SET boot=? WHERE id=?", (self.boot, run_id))
        return drift

    @staticmethod
    def _log_stamp(db: sqlite3.Connection) -> bytes | None:
        """Read within the same transaction as the run, client and history."""
        row = db.execute("SELECT stamp FROM picture_log WHERE id=1").fetchone()
        return bytes(row[0]) if row else None

    @staticmethod
    def _picture_events(
        db: sqlite3.Connection, run_id: str
    ) -> tuple[Iterable[tuple[str]], int | None]:
        """Return all events, with a count only when the replay fits in memory."""
        cursor = db.execute("SELECT body FROM preview_event WHERE run_id=? ORDER BY seq", (run_id,))
        rows: list[tuple[str]] = []
        chars = 0
        for row in cursor:
            rows.append(row)
            chars += len(row[0])
            if len(rows) > _PICTURE_EVENTS or chars > _PICTURE_CHARS:
                return chain(rows, cursor), None
        return rows, len(rows)

    def _waiting_box(
        self, db: sqlite3.Connection, run_id: str, box: Box, now: datetime
    ) -> dict[str, Any]:
        _, package = self._boot(db, run_id, now)
        stamp = self._log_stamp(db)
        # A different poll may replace the tuple. Only use the immutable clock
        # belonging to our transaction's snapshot.
        previous = self._last_clock
        if previous is not None and previous[:2] == (run_id, stamp):
            clock, count = previous[2:]
        else:
            history, size = self._picture_events(db, run_id)
            state = self._replay(history, now, package)
            clock, count = state.clock, len(state.history)
            self._last_clock = (
                (run_id, stamp, clock, count) if stamp is not None and size == count else None
            )
        return waiting_frame(epoch_of(run_id), box, model_time(clock.at(now)), count)

    @contextmanager
    def _picture_state(self, db: sqlite3.Connection, run_id: str, now: datetime) -> Iterator[Drift]:
        """Borrow one replay under _writer. Never share an answer or credentials.
        A higher epoch can replace events without changing their count or the last
        event. The log stamp changes even then. Recompute time, contact, permissions
        and the picture itself on every call. Do not return the borrowed engine.
        """
        previous, self._last_picture = self._last_picture, None
        boot, package = self._boot(db, run_id, now)
        if boot != self.boot:
            # A restart must still pause the clock and write the pause to the log.
            yield self._load(db, run_id, now)
            return
        stamp = self._log_stamp(db)
        if previous is not None and previous[:2] == (run_id, stamp):
            state = previous[2]
            size: int | None = len(state.history)
        else:
            history, size = self._picture_events(db, run_id)
            state = self._replay(history, now, package)
        yield state
        # Contact, a command or a timer can add events. Never retain a changed
        # or failed operation, even if the transaction is later rolled back.
        if stamp is not None and size is not None and len(state.history) == size:
            self._last_picture = (run_id, stamp, state)
            self._last_clock = (run_id, stamp, state.clock, size)
        else:
            self._last_clock = None

    def start(
        self, traffic_day: Weekday | None = None, game_day: int = 1, *, replace: bool = False
    ) -> str:
        """A new run. With replace (the hub's meet), the runs before it are archived: their
        boxes and clients are let go and must join the new meet with its code (B14)."""
        now = now_utc()
        with self._transaction() as db:
            db.execute("DELETE FROM preview_run WHERE expires<=?", (now.timestamp(),))
            # Never mistake an unrecognised package for an empty file. Even a start
            # with replace=True must not cascade through its events, boxes and drivers.
            if db.execute(
                "SELECT 1 FROM preview_run WHERE package NOT IN (?, ?) LIMIT 1",
                self._run_packages.read_keys,
            ).fetchone():
                raise Refused(Reason.STALE_MEET_CONTEXT)
            count = db.execute("SELECT count(*) FROM preview_run").fetchone()[0]
            if count >= self.max_runs:
                raise RunLimit()
            run_id = token_hex(24)
            db.execute(
                "INSERT INTO preview_run VALUES (?, ?, ?, ?)",
                (run_id, (now + self.lifetime).timestamp(), self.package_key, self.boot),
            )
            if replace:
                self._last_picture = None
                for table in (
                    "preview_box",
                    "station_client",
                    "screen",
                    "preview_join",
                    "driver",
                    "driver_join",
                ):
                    db.execute(f"DELETE FROM {table} WHERE run_id!=?", (run_id,))
            drift = Drift(self.package, [], now=now, version=self.version)
            drift.start(now, traffic_day, game_day)
            if not self.automation_on:
                drift.set_automation(events.AutomationSettings(enabled=False), now)
            self._save(db, run_id, drift.history)
        return run_id

    def now_picture(self, run_id: str) -> events.Now:
        """Share a replay with the station polls, never return the mutable engine."""
        with self._transaction() as db, self._picture_state(db, run_id, now_utc()) as drift:
            at, leader, _ = _picture_time(db, run_id)
            return traffic_now(drift, at).model_copy(
                update={
                    "leader": leader,
                    "run_started": drift.history[0].wall_time,
                    "switch_revision": switch_revision(run_id, drift),
                }
            )

    def package_picture(self, run_id: str) -> tuple[MeetPackage, Weekday, str]:
        """The three values come from the same observation. Serialize after releasing the lock."""
        with self._transaction() as db, self._picture_state(db, run_id, now_utc()) as drift:
            return drift.package, drift.traffic_day, switch_revision(run_id, drift)

    def state(self, run_id: str) -> Drift:
        with self._transaction() as db:
            return self._load(db, run_id, now_utc())

    def clock(self, run_id: str, control: events.ClockControl) -> Drift:
        with self._transaction() as db:
            now = now_utc()
            drift = self._load(db, run_id, now)
            size = len(drift.history)
            if size >= self.max_actions:
                raise RunLimit()
            drift.control_clock(control, now)
            self._save(db, run_id, drift.history[size:])
            return drift

    def follow_clock(self, run_id: str, seconds: float | None, speed: float, running: bool) -> bool:
        """FastClock as the meet's clock (F12, IMPORT-35); see Drift.follow_clock."""
        with self._transaction() as db:
            now = now_utc()
            drift = self._load(db, run_id, now)
            size = len(drift.history)
            if size >= self.max_actions:
                raise RunLimit()
            written = drift.follow_clock(seconds, speed, running, now)
            self._save(db, run_id, drift.history[size:])
            return written

    def new_day(self, run_id: str, request: events.NewDay) -> Drift:
        """Starta ny dag (F7): the next game day, from Nu."""
        with self._transaction() as db:
            now = now_utc()
            drift = self._load(db, run_id, now)
            size = len(drift.history)
            if size >= self.max_actions:
                raise RunLimit()
            drift.new_day(request, now)
            self._save(db, run_id, drift.history[size:])
            return drift

    def set_day(self, run_id: str, settings: events.DaySettings) -> events.DayStatus:
        """Dygnsskiftet by hand or automatic, and its time (F7)."""
        with self._transaction() as db:
            now = now_utc()
            drift = self._load(db, run_id, now)
            size = len(drift.history)
            if settings != drift.day_settings:
                drift.set_day(settings, now)
            self._save(db, run_id, drift.history[size:])
            return drift.day_status(now)

    def make_change(self, run_id: str, request: events.MakeChange) -> Drift:
        """Ny driftändring from Nu (TRAFIK-02, DRIFT-41)."""
        with self._transaction() as db:
            now = now_utc()
            drift = self._load(db, run_id, now)
            size = len(drift.history)
            if size >= self.max_actions:
                raise RunLimit()
            drift.make_change(request, now, f"c{token_hex(5)}")
            self._save(db, run_id, drift.history[size:])
            return drift

    def force_change(self, run_id: str, change_id: str) -> Drift:
        """Tvinga igenom a waiting driftändring (H38)."""
        with self._transaction() as db:
            now = now_utc()
            drift = self._load(db, run_id, now)
            size = len(drift.history)
            drift.force_change(change_id, now)
            self._save(db, run_id, drift.history[size:])
            return drift

    def drop_change(self, run_id: str, change_id: str) -> Drift:
        """Släpp a driftändring: the version that runs is as before it."""
        with self._transaction() as db:
            now = now_utc()
            drift = self._load(db, run_id, now)
            size = len(drift.history)
            drift.drop_change(change_id, now)
            self._save(db, run_id, drift.history[size:])
            return drift

    # --- Versionsbyte (DRIFT-29) and påbörjat och klart (DRIFT-47) ---------------------------

    def switch(self, run_id: str, request: events.SwitchRequest, included: list[str]) -> Drift:
        with self._transaction() as db:
            now = now_utc()
            drift = self._load(db, run_id, now)
            _check_switch(run_id, drift, request, queued=False)
            size = len(drift.history)
            drift.switch_version(request, included, now)
            self._save(db, run_id, drift.history[size:])
            return drift

    def take_small_correction(self, run_id: str, version: int, included: list[str]) -> bool:
        """Små rättelser (F5, DRIFT-31): a version that only corrects times and tracks of trains
        that have not run is taken at once. True if it was."""
        with self._transaction() as db:
            now = now_utc()
            # Synk can have received the next run in this same file while the hub
            # was checking the selection. Never change its predecessor in the archive.
            if self._current(db, now.timestamp()) != run_id:
                raise Refused(Reason.STALE_MEET_CONTEXT)
            if _mirrored(db, run_id):
                raise Refused(Reason.NOT_LEADER)
            drift = self._load(db, run_id, now)
            if (
                drift.locked is not None
                or drift.waiting_switch is not None
                or version <= drift.version
                or not drift.small_correction(version)
            ):
                return False
            size = len(drift.history)
            try:
                drift.switch_version(
                    events.SwitchVersion(version=version), included, now, small=True
                )
            except IncompatibleChange:
                # F5 cannot discard a local change. Let Trafikledningen review the choice.
                return False
            self._save(db, run_id, drift.history[size:])
            return True

    def force_switch(self, run_id: str, check: events.SwitchCheck) -> Drift:
        with self._transaction() as db:
            now = now_utc()
            drift = self._load(db, run_id, now)
            _check_switch(run_id, drift, check, queued=True)
            size = len(drift.history)
            drift.force_switch(now)
            self._save(db, run_id, drift.history[size:])
            return drift

    def call_off_switch(self, run_id: str, check: events.SwitchCheck) -> Drift:
        with self._transaction() as db:
            now = now_utc()
            drift = self._load(db, run_id, now)
            _check_switch(run_id, drift, check, queued=True)
            size = len(drift.history)
            drift.call_off_switch(now)
            self._save(db, run_id, drift.history[size:])
            return drift

    def unlock(self, run_id: str) -> Drift:
        with self._transaction() as db:
            now = now_utc()
            drift = self._load(db, run_id, now)
            size = len(drift.history)
            drift.unlock(now)
            self._save(db, run_id, drift.history[size:])
            return drift

    def phones(self, run_id: str) -> list[events.PlacePhone]:
        """Every place's game number, as changed during the meet (H30)."""
        drift = self.state(run_id)
        return [events.PlacePhone(place=place, phone=drift.phone(place)) for place in drift.stops()]

    def set_phone(self, run_id: str, change: events.PlacePhone) -> list[events.PlacePhone]:
        """Trafikledningen changes a place's number during the meet (TRAFIK-06)."""
        with self._transaction() as db:
            now = now_utc()
            drift = self._load(db, run_id, now)
            size = len(drift.history)
            if size >= self.max_actions:
                raise RunLimit()
            drift.set_phone(change, now)
            self._save(db, run_id, drift.history[size:])
            return [
                events.PlacePhone(place=place, phone=drift.phone(place)) for place in drift.stops()
            ]

    def command(self, run_id: str, command: station.Command) -> Drift:
        with self._transaction() as db:
            now = now_utc()
            drift = self._load(db, run_id, now)
            identity = (run_id, command.client_id, command.message_id)
            receipt = db.execute(
                "SELECT reason FROM preview_receipt "
                "WHERE run_id=? AND client_id=? AND message_id=?",
                identity,
            ).fetchone()
            if receipt is not None:
                if receipt[0] is not None:
                    raise Refused(Reason(receipt[0]))
                return drift
            size = len(drift.history)
            count = db.execute(
                "SELECT count(*) FROM preview_receipt WHERE run_id=?", (run_id,)
            ).fetchone()[0]
            if max(size, count) >= self.max_actions:
                raise RunLimit()
            reason = None
            try:
                drift.command(command, now)
            except Refused as error:
                reason = error.reason
            self._save(db, run_id, drift.history[size:])
            db.execute("INSERT INTO preview_receipt VALUES (?, ?, ?, ?)", (*identity, reason))
        if reason is not None:
            raise Refused(reason)
        return drift

    # --- TMBox web: boxes that join a run with its code ------------------------------------

    def join_code(self, run_id: str) -> str:
        """The run's code for boxes, made the first time it is asked for."""
        with self._transaction() as db:
            self._load(db, run_id, now_utc())
            row = db.execute("SELECT code FROM preview_join WHERE run_id=?", (run_id,)).fetchone()
            if row is not None:
                return str(row[0])
            while True:
                code = f"{randbelow(10**6):06d}"
                taken = db.execute("SELECT 1 FROM preview_join WHERE code=?", (code,)).fetchone()
                if taken is None:
                    db.execute("INSERT INTO preview_join VALUES (?, ?)", (run_id, code))
                    return code

    def login(self, name: str, code: str, display: DisplaySize | None = None) -> tuple[str, str]:
        """A new box under Väntar. Returns its client id and its session key, shown once.
        The box speaks the meet's language until the dispatcher picks another, and is drawn
        at the size it announced (16×2 unless it says 20×4)."""
        now = now_utc()
        with self._transaction() as db:
            row = db.execute(
                "SELECT j.run_id FROM preview_join j JOIN preview_run r ON r.id=j.run_id "
                "WHERE j.code=? AND r.expires>? AND r.package IN (?, ?)",
                (code, now.timestamp(), *self._run_packages.read_keys),
            ).fetchone()
            if row is None:
                raise MissingRun()
            run_id = str(row[0])
            drift = self._load(db, run_id, now)
            count = db.execute(
                "SELECT count(*) FROM preview_box WHERE run_id=?", (run_id,)
            ).fetchone()[0]
            if count >= self.max_clients:
                raise RunLimit()
            client_id = "box-" + token_hex(6)
            key = token_urlsafe(32)
            size = display or DisplaySize()
            box = Box(
                client_id=client_id,
                name=name,
                seen=len(drift.history),
                language=COUNTRY_LANGUAGE.get(drift.package.meet.country, "sv"),
                rows=size.rows,
                cols=size.cols,
            )
            db.execute(
                "INSERT INTO preview_box VALUES (?, ?, ?, ?, ?)",
                (client_id, run_id, _key_hash(key), now.timestamp(), box.to_json()),
            )
        return client_id, key

    def _boxes(
        self, db: sqlite3.Connection, run_id: str, frame: str | None, revision: int
    ) -> dict[str, tuple[Box, str]]:
        # A poll needs the box itself and any boxes still due a notification.
        # A key press may generate new alerts for everyone, so opens all as before.
        sql = "SELECT client_id, state FROM preview_box WHERE run_id=?"
        args: list[str | int] = [run_id]
        if frame is not None:
            sql += " AND (client_id=? OR coalesce(json_extract(state, '$.seen'), 0)<?)"
            args.extend((frame, revision))
        rows = db.execute(sql + " ORDER BY created, client_id", args).fetchall()
        return {str(cid): (Box.from_json(state), str(state)) for cid, state in rows}

    def _restart_boxes(
        self, db: sqlite3.Connection, run_id: str, drift: Drift, now: datetime
    ) -> None:
        # Reset all assigned boxes in the same transaction as the boot marker.
        # The first contact may itself be a late key, or come from another client.
        boxes = {
            cid: box
            for cid, (box, _) in self._boxes(db, run_id, None, len(drift.history)).items()
            if box.place is not None
        }
        if boxes:
            Boxes(drift, boxes, epoch=epoch_of(run_id), now=now).restart()
            db.executemany(
                "UPDATE preview_box SET state=? WHERE client_id=?",
                [(box.to_json(), cid) for cid, box in boxes.items()],
            )

    def automatik(self, run_id: str) -> Automatik:
        if run_id not in self._automatik:
            self._automatik[run_id] = Automatik()
        return self._automatik[run_id]

    def _heard(
        self,
        run_id: str,
        drift: Drift,
        client: str,
        place: str | None,
        now: datetime,
        *,
        works: bool = True,
    ) -> None:
        """A box or TKL at work: in contact now, and the first one at a place mans it. One that
        reads or acts at a place from afar, or only watches it, is heard but works no place by
        it: a controller or a remote interlocking never mans a station (FR6)."""
        if place is None:
            return
        if not works:
            self.automatik(run_id).touch(client)
            return
        self.automatik(run_id).observe(client, place)
        drift.man(place, client, now)

    def _heard_box(self, run_id: str, boxes: Boxes, box: Box) -> None:
        if box.assigned:
            self.automatik(run_id).observe_places(box.client_id, box.assigned)
            for place in box.assigned:
                boxes.drift.man(place, box.client_id, boxes.now)

    def _with_boxes(
        self,
        db: sqlite3.Connection,
        run_id: str,
        operation: Callable[[Boxes], T],
        heard: str | None = None,
        *,
        frame_only: bool = False,
    ) -> T:
        now = now_utc()
        source = (
            self._picture_state(db, run_id, now)
            if frame_only
            else nullcontext(self._load(db, run_id, now))
        )
        with source as drift:
            size = len(drift.history)
            stored = self._boxes(db, run_id, heard if frame_only else None, size)
            boxes = Boxes(
                drift,
                {cid: box for cid, (box, _) in stored.items()},
                epoch=epoch_of(run_id),
                now=now,
            )
            boxes.catch_up()
            if heard is not None and heard in boxes.boxes:
                self._heard_box(run_id, boxes, boxes.boxes[heard])
            result = operation(boxes)
            self._save(db, run_id, drift.history[size:])
            for press in boxes.refusals:
                self._refused(
                    db,
                    run_id,
                    drift,
                    now,
                    press.client_id,
                    press.place,
                    f"knapp {press.key}",
                    None,
                    press.message,
                    press.train_number,
                )
            for cid, box in boxes.boxes.items():
                state = box.to_json()
                if state != stored[cid][1]:
                    db.execute("UPDATE preview_box SET state=? WHERE client_id=?", (state, cid))
            return result

    def _box_run(self, db: sqlite3.Connection, key: str) -> tuple[str, str]:
        row = db.execute(
            "SELECT b.client_id, b.run_id FROM preview_box b JOIN preview_run r ON r.id=b.run_id "
            "WHERE b.key_hash=? AND r.expires>?",
            (_key_hash(key), now_utc().timestamp()),
        ).fetchone()
        if row is None:
            raise UnknownBox()
        return str(row[0]), str(row[1])

    def box_frame(self, key: str) -> dict[str, Any]:
        # No assignment means no contact to register, no menu to advance and no
        # alerts to acknowledge. Assignment starts at the last event (Boxes.assign).
        # A new process must still use the writer to pause the clock on restart.
        # Keep the connection only for this poll. End the read transaction before
        # waiting for the writer: assignments and the run can change in between.
        with closing(connect(self.path)) as db:
            db.execute("PRAGMA query_only=ON")
            db.execute("BEGIN")
            now = now_utc()
            row = db.execute(
                "SELECT b.run_id, b.state FROM preview_box b JOIN preview_run r ON r.id=b.run_id "
                "WHERE b.key_hash=? AND r.expires>? AND r.boot=? "
                "AND json_extract(b.state, '$.place') IS NULL",
                (_key_hash(key), now.timestamp(), self.boot),
            ).fetchone()
            if row:
                run_id, state = row
                box = Box.from_json(state)
                if not box.assigned:
                    return self._waiting_box(db, run_id, box, now)

            db.rollback()
            db.execute("PRAGMA query_only=OFF")
            with self._transaction(db):
                client_id, run_id = self._box_run(db, key)
                return self._with_boxes(
                    db,
                    run_id,
                    lambda b: b.frame(b.boxes[client_id]),
                    heard=client_id,
                    frame_only=True,
                )

    def box_press(self, key: str, body: dict[str, Any]) -> dict[str, Any]:
        with self._transaction() as db:
            client_id, run_id = self._box_run(db, key)
            size = db.execute(
                "SELECT count(*) FROM preview_event WHERE run_id=?", (run_id,)
            ).fetchone()[0]
            if size >= self.max_actions:
                raise RunLimit()
            return self._with_boxes(
                db, run_id, lambda b: b.press(b.boxes[client_id], body), heard=client_id
            )

    # --- Physical boxes over MQTT (BOX-10, DRIFT-22): no code and no key, as today ------------

    @staticmethod
    def _device_hash(run_id: str, device: str) -> str:
        """Where a physical box is found in a run. Not a secret: physical boxes are accepted
        without a key (BOX-10); the hash only keeps the table's one-key-per-box rule."""
        return _key_hash(f"mqtt:{run_id}:{device}")

    def _device_box(self, db: sqlite3.Connection, run_id: str, device: str) -> str | None:
        row = db.execute(
            "SELECT client_id FROM preview_box WHERE key_hash=? AND run_id=?",
            (self._device_hash(run_id, device), run_id),
        ).fetchone()
        return None if row is None else str(row[0])

    def device_hello(
        self, run_id: str, device: str, name: str, display: DisplaySize | None = None
    ) -> dict[str, Any]:
        """A physical box said hello: it is under Väntar in the run, or already has its place.
        Returns its frame. A box keeps its place over a reconnect; the size it announces now
        counts."""
        now = now_utc()
        size = display or DisplaySize()
        with self._transaction() as db:
            drift = self._load(db, run_id, now)
            client_id = self._device_box(db, run_id, device)
            if client_id is None:
                count = db.execute(
                    "SELECT count(*) FROM preview_box WHERE run_id=?", (run_id,)
                ).fetchone()[0]
                if count >= self.max_clients:
                    raise RunLimit()
                client_id = "tmbox-" + token_hex(6)
                box = Box(
                    client_id=client_id,
                    name=name,
                    kind="tmbox",
                    seen=len(drift.history),
                    language=COUNTRY_LANGUAGE.get(drift.package.meet.country, "sv"),
                    rows=size.rows,
                    cols=size.cols,
                )
                db.execute(
                    "INSERT INTO preview_box VALUES (?, ?, ?, ?, ?)",
                    (
                        client_id,
                        run_id,
                        self._device_hash(run_id, device),
                        now.timestamp(),
                        box.to_json(),
                    ),
                )

            def resize(boxes: Boxes) -> dict[str, Any]:
                box = boxes.boxes[client_id]
                box.name, box.rows, box.cols = name, size.rows, size.cols
                return boxes.frame(box)

            return self._with_boxes(db, run_id, resize, heard=client_id)

    def device_frames(
        self, run_id: str, devices: Iterable[str], heard: Iterable[str] = ()
    ) -> dict[str, dict[str, Any]]:
        """The frames of the physical boxes asked for, in one go: a box not in the run is left
        out, so it says hello again. The boxes heard from since last time are in contact."""
        wanted = list(devices)
        recent = set(heard)
        with self._transaction() as db:
            ids = {device: self._device_box(db, run_id, device) for device in wanted}
            known = {device: cid for device, cid in ids.items() if cid is not None}

            def frames(boxes: Boxes) -> dict[str, dict[str, Any]]:
                for device in recent & known.keys():
                    box = boxes.boxes[known[device]]
                    self._heard_box(run_id, boxes, box)
                return {device: boxes.frame(boxes.boxes[cid]) for device, cid in known.items()}

            return self._with_boxes(db, run_id, frames) if known else {}

    def device_press(self, run_id: str, device: str, body: dict[str, Any]) -> dict[str, Any]:
        """A key press from a physical box, answered as the Ack contract."""
        with self._transaction() as db:
            client_id = self._device_box(db, run_id, device)
            if client_id is None:
                raise UnknownBox()
            size = db.execute(
                "SELECT count(*) FROM preview_event WHERE run_id=?", (run_id,)
            ).fetchone()[0]
            if size >= self.max_actions:
                raise RunLimit()
            return self._with_boxes(
                db, run_id, lambda b: b.press(b.boxes[client_id], body), heard=client_id
            )

    def clients(self, run_id: str) -> list[dict[str, Any]]:
        """The boxes and station clients of the run, waiting ones first, as the Client
        contract says."""
        with self._transaction() as db:
            boxes = self._with_boxes(db, run_id, lambda b: list(b.boxes.values()))
            others = self._station_clients(db, run_id) + self._screens(db, run_id)
        listed = [
            {
                "client_id": box.client_id,
                "name": box.name,
                "kind": box.kind,
                "status": "approved" if box.place else "waiting",
                "places": box.assigned,
                "side": box.side,
                "language": box.language,
                "display": {"rows": box.rows, "cols": box.cols},
            }
            for box in boxes
        ]
        clients = sorted(listed + others, key=lambda item: not _waits(item))
        activity = self.automatik(run_id)
        for item in clients:
            contact = activity.last_contact(item["client_id"])
            if contact is not None:
                item["contact_seconds"], item["in_contact"] = contact
        return clients

    def assign(self, run_id: str, assignment: events.Assign) -> list[dict[str, Any]]:
        with self._transaction() as db:

            def give(boxes: Boxes) -> None:
                box = boxes.boxes.get(assignment.client_id)
                if box is None:
                    raise UnknownBox()
                boxes.assign(box, assignment.places, assignment.side, assignment.language)

            self._with_boxes(db, run_id, give)
            self.automatik(run_id).restrict(assignment.client_id, assignment.places)
        return self.clients(run_id)

    # --- The station protocol: TKL, the TMBox app and the dispatcher's views -------------

    def _run_by_code(self, db: sqlite3.Connection, code: str) -> str:
        row = db.execute(
            "SELECT j.run_id FROM preview_join j JOIN preview_run r ON r.id=j.run_id "
            "WHERE j.code=? AND r.expires>? AND r.package IN (?, ?)",
            (code, now_utc().timestamp(), *self._run_packages.read_keys),
        ).fetchone()
        if row is None:
            raise MissingRun()
        return str(row[0])

    def connect(
        self, request: station.ConnectRequest, *, here: bool = False
    ) -> station.ConnectReply:
        """A client says what it is; it waits under Väntar until the dispatcher approves it
        (H31). Over the internet it finds the run with the run's code; on the meet's network
        (here) it joins the meet that runs, with no code (H23, KLAR-13)."""
        meet = self.current() if here and not request.code else None
        with self._transaction() as db:
            run_id = meet or self._run_by_code(db, request.code or "")
            if request.preview_only and not self.preview:
                raise NotPreview()
            count = db.execute(
                "SELECT count(*) FROM station_client WHERE run_id=?", (run_id,)
            ).fetchone()[0]
            if count >= self.max_clients:
                raise RunLimit()
            client_id = f"{request.kind.value}-{token_hex(6)}"
            stored = request.model_copy(update={"code": None})
            stored = stored.model_copy(update={"wants": self._wants(stored)})
            db.execute(
                "INSERT INTO station_client VALUES (?, ?, ?, ?, ?, '[]', NULL, NULL)",
                (
                    client_id,
                    run_id,
                    now_utc().timestamp(),
                    stored.model_dump_json(),
                    station.ApprovalStatus.WAITING.value,
                ),
            )
        return station.ConnectReply(
            client_id=client_id, status=station.ApprovalStatus.WAITING, preview=self.preview
        )

    def connection(self, client_id: str) -> station.ConnectReply:
        """How the approval stands. The key comes once, in the first answer after it. Each
        place the client wants comes with its own answer and the part of the station it is,
        so that a TKL knows the station's place from a part's (TRAFIK-35, PLAN-34)."""
        with self._transaction() as db:
            row = db.execute(
                "SELECT c.status, c.places, c.key_once, c.request FROM station_client c "
                "JOIN preview_run r ON r.id=c.run_id WHERE c.client_id=? AND r.expires>?",
                (client_id, now_utc().timestamp()),
            ).fetchone()
            if row is None:
                raise UnknownClient()
            status, places, key = station.ApprovalStatus(row[0]), json.loads(row[1]), row[2]
            if key is not None:
                db.execute(
                    "UPDATE station_client SET key_once=NULL WHERE client_id=?", (client_id,)
                )
            asked = station.ConnectRequest.model_validate_json(row[3])
            wanted = self._wanted(asked, places, self._refused_places(db, client_id), str(row[0]))
        return station.ConnectReply(
            client_id=client_id,
            status=status,
            places=places,
            wanted=[station.ClientPlace.model_validate(w) for w in wanted],
            key=key,
            preview=self.preview,
        )

    def approve(self, run_id: str, approval: events.Approve) -> list[dict[str, Any]]:
        """The dispatcher approves a client for places, each on its own (TRAFIK-35). A client
        that is approved keeps its key and gets the places added to those it has, so a part
        approved after the station needs no new key. Otherwise a new key replaces any old one."""
        with self._transaction() as db:
            now = now_utc()
            drift = self._load(db, run_id, now)
            stops = {p.id for p in drift.package.places if p.kind != PlaceKind.HALT}
            if not set(approval.places) <= stops:
                raise Refused(Reason.WRONG_PLACE)
            row = db.execute(
                "SELECT status, places, key_hash, request FROM station_client "
                "WHERE client_id=? AND run_id=?",
                (approval.client_id, run_id),
            ).fetchone()
            if row is None:
                raise UnknownClient()
            if row[0] == station.ApprovalStatus.APPROVED.value and row[2] is not None:
                places = list(dict.fromkeys([*json.loads(row[1]), *approval.places]))
                db.execute(
                    "UPDATE station_client SET places=? WHERE client_id=?",
                    (json.dumps(places), approval.client_id),
                )
            else:
                key = token_urlsafe(32)
                db.execute(
                    "UPDATE station_client SET status=?, places=?, key_hash=?, key_once=? "
                    "WHERE client_id=?",
                    (
                        station.ApprovalStatus.APPROVED.value,
                        json.dumps(list(dict.fromkeys(approval.places))),
                        _key_hash(key),
                        key,
                        approval.client_id,
                    ),
                )
            db.executemany(
                "DELETE FROM station_refused WHERE client_id=? AND place=?",
                ((approval.client_id, place) for place in approval.places),
            )
            if self.on_proposal and not _mirrored(db, run_id):
                before = len(drift.history)
                request = station.ConnectRequest.model_validate_json(row[3])
                self._offer_station(drift, request, approval.places, now)
                if len(drift.history) > before:
                    self._save(db, run_id, drift.history[before:])
        return self.clients(run_id)

    def _offer_station(
        self, drift: Drift, request: station.ConnectRequest, approved: list[str], now: datetime
    ) -> None:
        """Only a station approved at its own place, never a remote or a part alone."""
        outside = request.outside
        if request.kind != station.ClientKind.TKL or outside is None or request.preview_only:
            return
        home, parts = self._station_places(request, drift.package)
        if home is None:
            # When the names differ an unambiguous explicit request can identify the place.
            main = set(request.wants) - {place for place, _ in parts}
            if len(main) != 1:
                return
            home = main.pop()
        if home not in approved:
            return
        place = next((p for p in drift.package.places if p.id == home), None)
        if place is None or place.part_of is not None or place.station is not None:
            return
        proposed = events.StationProposed(
            place_name=place.name, place_code=place.code, outside=outside.for_plan()
        )
        drift.propose_station(home, proposed, now)

    def refuse(self, run_id: str, refusal: events.Refuse) -> list[dict[str, Any]]:
        """The dispatcher says no to places a client wants, each on its own (TRAFIK-35). A
        refused part does not stop the station: the client keeps the places it has. One that
        has none left loses its key, and waits for the rest or is refused."""
        with self._transaction() as db:
            row = db.execute(
                "SELECT status, places, request FROM station_client WHERE client_id=? AND run_id=?",
                (refusal.client_id, run_id),
            ).fetchone()
            if row is None:
                raise UnknownClient()
            db.executemany(
                "INSERT OR IGNORE INTO station_refused VALUES (?, ?)",
                ((refusal.client_id, place) for place in refusal.places),
            )
            kept = [place for place in json.loads(row[1]) if place not in refusal.places]
            db.execute(
                "UPDATE station_client SET places=? WHERE client_id=?",
                (json.dumps(kept), refusal.client_id),
            )
            if not kept and row[0] != station.ApprovalStatus.REVOKED.value:
                refused = self._refused_places(db, refusal.client_id)
                asked = station.ConnectRequest.model_validate_json(row[2])
                waiting = [place for place in asked.wants if place not in refused]
                status = (
                    station.ApprovalStatus.WAITING if waiting else station.ApprovalStatus.REFUSED
                )
                db.execute(
                    "UPDATE station_client SET status=?, key_hash=NULL, key_once=NULL "
                    "WHERE client_id=?",
                    (status.value, refusal.client_id),
                )
        return self.clients(run_id)

    @staticmethod
    def _refused_places(db: sqlite3.Connection, client_id: str) -> set[str]:
        return {
            str(place)
            for (place,) in db.execute(
                "SELECT place FROM station_refused WHERE client_id=?", (client_id,)
            )
        }

    def revoke(self, run_id: str, revocation: events.Revoke) -> list[dict[str, Any]]:
        """The key stops working at once; the client has to be approved again."""
        with self._transaction() as db:
            changed = db.execute(
                "UPDATE station_client SET status=?, key_hash=NULL, key_once=NULL "
                "WHERE client_id=? AND run_id=?",
                (station.ApprovalStatus.REVOKED.value, revocation.client_id, run_id),
            ).rowcount
            if not changed:
                raise UnknownClient()
        return self.clients(run_id)

    def _station_clients(self, db: sqlite3.Connection, run_id: str) -> list[dict[str, Any]]:
        listed = []
        drift: Drift | None = None
        for client_id, request, status, places in db.execute(
            "SELECT client_id, request, status, places FROM station_client WHERE run_id=? "
            "ORDER BY created, client_id",
            (run_id,),
        ).fetchall():
            asked = station.ConnectRequest.model_validate_json(request)
            approved = list(json.loads(places))
            questions: list[dict[str, Any]] = []
            track_questions: list[dict[str, Any]] = []
            drift = drift or self._load(db, run_id, now_utc())
            remote = asked.kind == station.ClientKind.REMOTE
            if status == station.ApprovalStatus.APPROVED.value and approved and not remote:
                for place in approved:
                    _, asking = self._coupling(db, run_id, drift, asked, place)
                    questions += [q.model_dump(mode="json") for q in asking]
                    _, tracks = self._track_links(run_id, drift, asked, place)
                    track_questions += [q.model_dump(mode="json") for q in tracks]
            # A remote interlocking has no station of its own (TKL47).
            outside = None if remote else self._outside(asked, approved[0] if approved else None)
            listed.append(
                {
                    "client_id": client_id,
                    "name": asked.name,
                    "kind": asked.kind.value,
                    "status": status,
                    "places": approved or asked.wants,
                    "side": "both",
                    "station_id": outside.station_id if outside else asked.station_id,
                    "questions": questions,
                    "track_questions": track_questions,
                    "wanted": self._wanted(
                        asked, approved, self._refused_places(db, client_id), str(status)
                    ),
                    "controls": drift.controlled_by(client_id),
                }
            )
        return listed

    def _wanted(
        self, request: station.ConnectRequest, approved: list[str], refused: set[str], status: str
    ) -> list[dict[str, Any]]:
        """Each place the client wants or has, with the dispatcher's answer for it, and the
        station's place for a part (TRAFIK-35)."""
        home, parts = self._station_places(request)
        part_of: dict[str, tuple[str | None, str | None]] = {
            p.id: (p.station.part if p.station else None, p.part_of)
            for p in self.package.places
            if p.part_of is not None
        }
        part_of.update(
            {place: (part, part_of.get(place, (None, home))[1]) for place, part in parts}
        )
        revoked = status == station.ApprovalStatus.REVOKED.value
        rows = []
        for place in dict.fromkeys([*request.wants, *approved]):
            said = (
                station.ApprovalStatus.REVOKED
                if revoked and place in approved
                else station.ApprovalStatus.APPROVED
                if place in approved
                else station.ApprovalStatus.REFUSED
                if place in refused
                else station.ApprovalStatus.WAITING
            )
            part, whole = part_of.get(place, (None, None))
            rows.append({"place": place, "status": said.value, "part": part, "part_of": whole})
        return rows

    # --- Stationens utfarter (H26, PLAN-31, TRAFIK-05) -----------------------------------

    def _wants(self, request: station.ConnectRequest) -> list[str]:
        """The places a client asks for, so that Klienter suggests them: those it named, else
        the station's own place (H25); and one place per part of the station that is its own
        driftplats (TRAFIK-35). A remote interlocking asks for its remote area: the places it
        named, else those of the plan's area it named (FR4, FR49)."""
        if request.kind == station.ClientKind.REMOTE:
            area = next((a for a in self.package.remote_areas if a.id == request.remote_area), None)
            return list(dict.fromkeys(request.wants or (area.places if area else [])))
        home, parts = self._station_places(request)
        asked = list(request.wants) or ([home] if home else [])
        return list(dict.fromkeys([*asked, *(place for place, _ in parts)]))

    def _station_places(
        self, request: station.ConnectRequest, package: MeetPackage | None = None
    ) -> tuple[str | None, list[tuple[str, str]]]:
        """The station's place and its parts' places with the part's id (PLAN-34, TRAFIK-35):
        coupled in advance in the version, else the place with the station's name, and a part's
        place by the part's id or name. The parts are those the TKL's outside lists, the ones
        its owner staffs on their own (TKL101); a client without an outside goes by the
        version's."""
        stops = [p for p in (package or self.package).places if p.kind != PlaceKind.HALT]
        station_id = request.outside.station_id if request.outside else request.station_id
        coupled = [p for p in stops if p.station is not None and p.station.station_id == station_id]
        home = next((p.id for p in coupled if p.part_of is None), None)
        if home is None and request.outside is not None:
            name = request.outside.name.casefold()
            home = next(
                (
                    p.id
                    for p in stops
                    if p.part_of is None and name in (p.name.casefold(), p.code.casefold())
                ),
                None,
            )
        linked = {
            p.station.part: p.id
            for p in coupled
            if p.part_of is not None and p.station is not None and p.station.part is not None
        }
        if request.outside is None:
            return home, [(place, part) for part, place in linked.items()]
        parts: list[tuple[str, str]] = []
        taken = {home}
        for part in request.outside.parts:
            name = part.name.casefold()
            place = linked.get(part.id) or next(
                (
                    p.id
                    for p in stops
                    if p.id not in taken and (p.id == part.id or p.name.casefold() == name)
                ),
                None,
            )
            if place is not None and place not in taken:
                parts.append((place, part.id))
                taken.add(place)
        return home, parts

    def _outside(
        self, request: station.ConnectRequest, place: str | None, package: MeetPackage | None = None
    ) -> StationOutside | None:
        """The station's outside at the place: pinned in the version when the planner coupled
        it in advance, else the one the TKL brought when it connected (KLAR-12)."""
        found = next((p for p in (package or self.package).places if p.id == place), None)
        if found is not None and found.station is not None:
            wanted = request.outside.station_id if request.outside else request.station_id
            if wanted in (None, found.station.station_id):
                return found.station.outside
        return request.outside

    def _coupling(
        self,
        db: sqlite3.Connection,
        run_id: str,
        drift: Drift,
        request: station.ConnectRequest,
        place: str,
        *,
        seen: station.Snapshot | None = None,
    ) -> tuple[dict[str, str], list[station.ExitQuestion]]:
        outside = self._outside(request, place)
        if outside is None:
            return {}, []
        if seen is None:
            seen = snapshot(drift, place, now_utc())
        found = next((p for p in self.package.places if p.id == place), None)
        pinned = (
            found.station.exit_map
            if found is not None
            and found.station is not None
            and found.station.station_id == outside.station_id
            else {}
        )
        answered = {
            str(section): str(exit_id)
            for section, exit_id in db.execute(
                "SELECT section, exit FROM station_exit WHERE run_id=? AND station_id=?",
                (run_id, outside.station_id),
            )
        }
        remembered = self.exit_memory.remembered(outside.station_id) if self.exit_memory else {}
        return couple(
            outside,
            place,
            seen.sections,
            {n.place: n for n in seen.all_places},
            pinned=pinned,
            answered=answered,
            remembered=remembered,
        )

    def _dressed(
        self,
        db: sqlite3.Connection,
        run_id: str,
        drift: Drift,
        client_id: str,
        seen: station.Snapshot,
        clients: dict[str, StationClient] | None = None,
    ) -> station.Snapshot:
        """The snapshot with the place's Spår-vy, the station's exits and Hubbens questions
        about them."""
        seen = seen.model_copy(
            update={"track_display": self._track_display(db, run_id, drift, seen)[0]}
        )
        if clients is None:
            clients = self._run_clients(db, run_id)
        client = clients.get(client_id)
        if client is None:
            return seen
        request = client.request
        place = seen.place.place
        own = self._works(clients, client_id, place)
        # The exits as the station has them; Hubben asks only the station's own TKL (H26).
        home = None if own else self._station_of(clients, drift, place)
        asked = request if home is None else home.request
        found, questions = self._coupling(db, run_id, drift, asked, place, seen=seen)
        linked, tracks = self._track_links(run_id, drift, asked, place)
        # The drivers' messages go to the clearers with TKL, not to the TMBox (DRIFT-38), and to
        # whoever clears for a remote-controlled station (FR17).
        clears = request.kind == station.ClientKind.TKL or drift.controller_of(place) == client_id
        told = messages_here(drift, place, now_utc()) if clears else []
        now = now_utc()
        # What this client may do with each call: a station handed over is cleared from afar.
        may = drift.actions_for(place, client_id, own)
        calls = (
            seen.calls
            if may is None
            else [
                c.model_copy(update={"allowed_actions": [a for a in c.allowed_actions if a in may]})
                for c in seen.calls
            ]
        )
        return seen.model_copy(
            update={
                "calls": calls,
                "sections": [
                    s.model_copy(update={"exit": found.get(s.section)}) for s in seen.sections
                ],
                "questions": questions if own else [],
                "track_map": linked,
                "track_questions": tracks if own else [],
                "driver_messages": told,
                "mode": self.automatik(run_id).mode(drift, place),
                "remote": self._remote_here(run_id, clients, drift, place),
                "offers": [
                    self._offer_here(clients, drift, offered, now)
                    for offered in drift.offered_to(client_id)
                ],
                "controls": drift.controlled_by(client_id),
            }
        )

    def _track_part(self, request: station.ConnectRequest, place: str) -> str:
        # A part can have its own "1". Scope proposals to its stable station id.
        _, parts = self._station_places(request)
        return dict(parts).get(place, "")

    def _track_links(
        self, run_id: str, drift: Drift, request: station.ConnectRequest, place: str
    ) -> tuple[dict[str, str], list[station.TrackQuestion]]:
        found, asked = links(drift, request, place, epoch_of(run_id))
        if self.track_memory and asked:
            asked = self.track_memory.suggest(asked, self._track_part(request, place))
        return found, asked

    def _link_track(
        self,
        db: sqlite3.Connection,
        run_id: str,
        client_id: str,
        place: str,
        answer: station.TrackAnswer,
        now: datetime,
        *,
        dispatcher: bool,
    ) -> tuple[Drift, str | None]:
        row = db.execute(
            "SELECT request, places FROM station_client "
            "WHERE client_id=? AND run_id=? AND status=?",
            (client_id, run_id, station.ApprovalStatus.APPROVED.value),
        ).fetchone()
        if row is None:
            raise UnknownClient()
        request = station.ConnectRequest.model_validate_json(row[0])
        if place not in json.loads(row[1]) or request.kind != station.ClientKind.TKL:
            raise NotApproved()
        drift = self._load(db, run_id, now)
        if not needs_answer(drift, request, place, epoch_of(run_id), answer):
            return drift, None
        size = len(drift.history)
        if size >= self.max_actions:
            raise RunLimit()
        drift.link_station_track(place, answer, None if dispatcher else client_id, now)
        self._save(db, run_id, drift.history[size:])
        return drift, self._track_part(request, place)

    def station_track(self, key: str, place: str, answer: station.TrackAnswer) -> station.Snapshot:
        """TKL answers for an approved place. Remember only after the commit."""
        with self._transaction() as db:
            client_id, run_id, _, _ = self._approved(db, key)
            now = now_utc()
            drift, part = self._link_track(
                db, run_id, client_id, place, answer, now, dispatcher=False
            )
            result = self._dressed(db, run_id, drift, client_id, snapshot(drift, place, now))
        if self.track_memory and part is not None:
            self.track_memory.remember(answer, part)
        return result

    def couple_track(self, run_id: str, change: events.CoupleTrack) -> list[dict[str, Any]]:
        """The dispatcher sees and answers the same question in Klienter."""
        with self._transaction() as db:
            _, part = self._link_track(
                db,
                run_id,
                change.client_id,
                change.place,
                change.answer,
                now_utc(),
                dispatcher=True,
            )
        if self.track_memory and part is not None:
            self.track_memory.remember(change.answer, part)
        return self.clients(run_id)

    def _answer_exit(
        self,
        db: sqlite3.Connection,
        run_id: str,
        drift: Drift,
        request: station.ConnectRequest,
        places: list[str],
        answer: station.ExitAnswer,
    ) -> str:
        """The first answer stands (TRAFIK-05). The same answer again changes nothing; it is
        remembered for the next meet with the same neighbour. Returns the section's place."""
        for place in places:
            outside = self._outside(request, place)
            seen = snapshot(drift, place, now_utc())
            here = next((s for s in seen.sections if s.section == answer.section), None)
            if outside is None or here is None:
                continue
            if answer.exit not in {e.id for e in outside.exits}:
                raise UnknownExit()
            before = db.execute(
                "SELECT exit FROM station_exit WHERE run_id=? AND station_id=? AND section=?",
                (run_id, outside.station_id, answer.section),
            ).fetchone()
            if before is not None:
                if before[0] != answer.exit:
                    raise ExitAnswered(str(before[0]))
                return place
            db.execute(
                "INSERT INTO station_exit VALUES (?, ?, ?, ?)",
                (run_id, outside.station_id, answer.section, answer.exit),
            )
            if self.exit_memory is not None:
                other = next((n for n in seen.all_places if n.place == here.other_place), None)
                self.exit_memory.remember(
                    outside.station_id, other.name if other else here.other_code, answer.exit
                )
            return place
        raise UnknownExit()

    # --- Spår-vyn (BOXIOS-16, H65) ----------------------------------------------------------

    def _track_display(
        self, db: sqlite3.Connection, run_id: str, drift: Drift, seen: station.Snapshot
    ) -> tuple[station.TrackDisplay, list[str]]:
        """The place's tracks as the station shows them, and the plan's own order."""
        here = next(p for p in drift.package.places if p.id == seen.place.place)
        base = base_order(here, [c.planned_track or "" for c in seen.calls])
        row = db.execute(
            "SELECT revision, body FROM track_display WHERE run_id=? AND place=?",
            (run_id, here.id),
        ).fetchone()
        revision, saved = (
            (int(row[0]), json.loads(row[1]) if row[1] else None) if row else (0, None)
        )
        return shown(base, revision, saved), base

    def station_track_display(
        self, key: str, place: str, change: station.TrackDisplayChange
    ) -> station.Snapshot:
        """An app at the place saves the Spår-vy, or goes back to the meet's order. Only
        presentation: nothing in the traffic changes, and no drift event is written."""
        with self._transaction() as db:
            client_id, run_id, places, _ = self._approved(db, key)
            if place not in places:
                raise NotApproved()
            now = now_utc()
            drift = self._load(db, run_id, now)
            seen = snapshot(drift, place, now)
            current, base = self._track_display(db, run_id, drift, seen)
            saved = checked(base, current.revision, change)
            db.execute(
                "INSERT OR REPLACE INTO track_display VALUES (?, ?, ?, ?)",
                (run_id, place, current.revision + 1, json.dumps(saved) if saved else None),
            )
            return self._dressed(db, run_id, drift, client_id, seen)

    def station_exit(self, key: str, place: str, answer: station.ExitAnswer) -> station.Snapshot:
        """TKL answers which exit a section has (H26), with its key."""
        with self._transaction() as db:
            client_id, run_id, places, _ = self._approved(db, key)
            if place not in places:
                raise NotApproved()
            row = db.execute(
                "SELECT request FROM station_client WHERE client_id=?", (client_id,)
            ).fetchone()
            request = station.ConnectRequest.model_validate_json(row[0])
            now = now_utc()
            drift = self._load(db, run_id, now)
            self._answer_exit(db, run_id, drift, request, [place], answer)
            return self._dressed(db, run_id, drift, client_id, snapshot(drift, place, now))

    def couple_exit(self, run_id: str, change: events.CoupleExit) -> list[dict[str, Any]]:
        """The dispatcher answers in Klienter (TRAFIK-05)."""
        with self._transaction() as db:
            row = db.execute(
                "SELECT request, places FROM station_client WHERE client_id=? AND run_id=?",
                (change.client_id, run_id),
            ).fetchone()
            if row is None:
                raise UnknownClient()
            request = station.ConnectRequest.model_validate_json(row[0])
            drift = self._load(db, run_id, now_utc())
            self._answer_exit(
                db,
                run_id,
                drift,
                request,
                list(json.loads(row[1])),
                station.ExitAnswer(section=change.section, exit=change.exit),
            )
        return self.clients(run_id)

    def _approved(
        self, db: sqlite3.Connection, key: str
    ) -> tuple[str, str, list[str], station.ClientKind]:
        row = db.execute(
            "SELECT c.client_id, c.run_id, c.places, json_extract(c.request, '$.kind') "
            "FROM station_client c "
            "JOIN preview_run r ON r.id=c.run_id "
            "WHERE c.key_hash=? AND c.status=? AND r.expires>?",
            (
                str(key) if isinstance(key, KeyHash) else _key_hash(key),
                station.ApprovalStatus.APPROVED.value,
                now_utc().timestamp(),
            ),
        ).fetchone()
        if row is None:
            raise UnknownClient()
        return str(row[0]), str(row[1]), list(json.loads(row[2])), station.ClientKind(row[3])

    # --- Fjärrstyrning (#36, TKL46–TKL48, TKL89) ---------------------------------------------

    def _run_clients(self, db: sqlite3.Connection, run_id: str) -> dict[str, StationClient]:
        # _approved always checks the key and permission in this transaction. Reuse
        # only the public routing data, and only while every writer sees the same list.
        # A fresh stamp for each write distinguishes rolled-back and committed changes.
        row = db.execute("SELECT stamp FROM roster_log WHERE id=1").fetchone()
        stamp = bytes(row[0]) if row and db.in_transaction else None
        previous = self._last_clients
        if previous is not None and previous[0] == run_id and previous[1] == stamp:
            return previous[2]
        rows = db.execute(
            "SELECT client_id, request, status, places FROM station_client WHERE run_id=? "
            "ORDER BY created, client_id",
            (run_id,),
        ).fetchall()
        clients = {
            client_id: StationClient(
                client_id,
                station.ConnectRequest.model_validate_json(request),
                status,
                tuple(json.loads(places)),
            )
            for client_id, request, status, places in rows
        }
        if stamp is not None:
            self._last_clients = (run_id, stamp, clients)
        return clients

    @staticmethod
    def _station_of(
        clients: dict[str, StationClient], drift: Drift, place: str
    ) -> StationClient | None:
        """The station's own TKL at the place: approved for it, the one that works it if it is
        among them, else the latest to connect."""

        def eligible(c: StationClient) -> bool:
            return c.approved and place in c.places and c.request.kind == station.ClientKind.TKL

        working = drift.manned.get(place)
        if working is not None and (client := clients.get(working)) and eligible(client):
            return client
        return next((c for c in reversed(clients.values()) if eligible(c)), None)

    def _place_outside(
        self, clients: dict[str, StationClient], drift: Drift, place: str
    ) -> StationOutside | None:
        """The outside the meet runs with at the place: pinned in the version, else the one the
        station's own TKL brought (KLAR-12)."""
        own = self._station_of(clients, drift, place)
        package = self._run_packages.station_package(drift.package)
        if own is not None:
            return self._outside(own.request, place, package)
        found = next((p for p in package.places if p.id == place), None)
        return found.station.outside if found is not None and found.station else None

    def _controllable(self, clients: dict[str, StationClient], drift: Drift, place: str) -> bool:
        """The station has a remote catalogue, and its TKL is not at level 0 (FR16)."""
        outside = self._place_outside(clients, drift, place)
        own = self._station_of(clients, drift, place)
        return bool(outside and outside.remote_routes) and (own is None or own.request.level > 0)

    def _receiver(
        self,
        clients: dict[str, StationClient],
        drift: Drift,
        client_id: str,
        kind: station.ClientKind,
        via: str | None = None,
    ) -> station.Receiver:
        """Who someone is in the remote control: a remote interlocking by its name, a TKL by
        the place it runs (FR3)."""
        names = {p.id: p.name for p in drift.package.places}
        found = clients.get(client_id)
        if found is None:
            return station.Receiver(client_id=client_id, kind=kind, name=client_id, place=via)
        if found.remote:
            return station.Receiver(
                client_id=client_id, kind=found.request.kind, name=found.request.name, place=via
            )
        home = next((p for p in found.places if drift.manned.get(p) == client_id), None)
        home = home or (found.places[0] if found.places else None)
        name = names.get(home or "", found.request.name)
        return station.Receiver(client_id=client_id, kind=found.request.kind, name=name, place=via)

    def _receivers(
        self, clients: dict[str, StationClient], drift: Drift, place: str
    ) -> dict[str, station.Receiver]:
        """Whom the station may be handed to now (FR2, FR3): a neighbour's TKL, whoever already
        controls a neighbour, or a remote interlocking approved for the place, as the station's
        outside allows. What the receiver then controls must hang together along the line."""
        outside = self._place_outside(clients, drift, place)
        kinds = set(outside.remote_receivers if outside else []) or set(ReceiverKind)
        own = {c.client_id for c in clients.values() if place in c.places and not c.remote}

        def fits(client_id: str) -> bool:
            area = {*drift.places_of(client_id), place}
            return client_id not in own and drift.hangs_together(sorted(area))

        found: dict[str, station.Receiver] = {}
        if ReceiverKind.NEIGHBOURS in kinds:
            for section in drift.package.sections:
                if place not in (section.place_a, section.place_b):
                    continue
                other = section.place_b if section.place_a == place else section.place_a
                who = drift.controller_of(other)
                client = clients.get(who or "")
                if client is None or client.request.kind not in (
                    station.ClientKind.TKL,
                    station.ClientKind.REMOTE,
                ):
                    continue
                if fits(client.client_id):
                    found.setdefault(
                        client.client_id,
                        self._receiver(
                            clients, drift, client.client_id, client.request.kind, other
                        ),
                    )
        if ReceiverKind.REMOTE in kinds:
            for client in clients.values():
                approved = client.remote and client.approved and place in client.places
                if approved and fits(client.client_id):
                    found.setdefault(
                        client.client_id,
                        self._receiver(clients, drift, client.client_id, client.request.kind),
                    )
        return found

    def _remote_here(
        self, run_id: str, clients: dict[str, StationClient], drift: Drift, place: str
    ) -> station.RemoteHere:
        """Fjärrstyrningen vid platsen, as the station and its controller see it."""
        now = now_utc()
        controllable = self._controllable(clients, drift, place)
        control = drift.remote.get(place)
        offer = drift.offers.get(place)

        def name(client: str) -> str:
            kind = clients[client].request.kind if client in clients else station.ClientKind.TKL
            return self._receiver(clients, drift, client, kind).name

        return station.RemoteHere(
            controllable=controllable,
            controller=self._receiver(clients, drift, control.controller, control.kind)
            if control
            else None,
            offer=self._offer_here(clients, drift, place, now) if offer else None,
            receivers=list(self._receivers(clients, drift, place).values())
            if controllable and control is None
            else [],
            controller_silent=int(self.automatik(run_id).client_silent(control.controller))
            if control
            else None,
            routes=remote_routes(drift, place, now),
            route_state=drift.route_states.get(place),
            automats_asked=automats_asked(drift, place),
            local_requests=local_requests(drift, place),
            part_answers=part_answers(drift, place, name),
            ring_answers=ring_answers(drift, place, name),
            ready_asks=ready_asks(drift, place, name),
        )

    def _offer_here(
        self, clients: dict[str, StationClient], drift: Drift, place: str, now: datetime
    ) -> station.OfferHere:
        offer = drift.offers[place]
        left = OFFER_SECONDS - (now - offer.at).total_seconds()
        return station.OfferHere(
            place=place,
            to=self._receiver(clients, drift, offer.to, offer.kind),
            expires_in=max(0, int(left)),
        )

    def _caller(
        self,
        run_id: str,
        clients: dict[str, StationClient],
        drift: Drift,
        client_id: str,
        command: station.Command,
    ) -> Caller:
        """What Drift needs to know of the client behind a command (#36). Read before the
        command counts as contact: a controller silent for 45 seconds sends no new route
        (FR28)."""
        client = clients[client_id]
        place = command.place
        outside = self._place_outside(clients, drift, place)
        automatik = self.automatik(run_id)
        receivers = (
            {cid: r.kind for cid, r in self._receivers(clients, drift, place).items()}
            if command.action == station.Action.PLACE_OFFER
            else {}
        )
        return Caller(
            own=place in client.places and not client.remote,
            kind=client.request.kind,
            receivers=receivers,
            catalogue=frozenset(r.id for r in outside.remote_routes) if outside else frozenset(),
            controllable=self._controllable(clients, drift, place),
            controller_heard=automatik.client_heard(client_id),
            station_heard=automatik.station_heard(place),
            automats={a.code: a.kind for a in outside.automats} if outside else {},
        )

    @staticmethod
    def _reach(drift: Drift, client_id: str, approved: list[str]) -> set[str]:
        """Where a client may read and act: the places it is approved for, those it controls
        and those it is offered (FR4, FR8)."""
        return {*approved, *drift.controlled_by(client_id), *drift.offered_to(client_id)}

    def _works(self, clients: dict[str, StationClient], client_id: str, place: str) -> bool:
        """Does the client work the place as its own? Not a remote interlocking, nor anyone
        reading it from afar (FR6)."""
        client = clients.get(client_id)
        return client is not None and place in client.places and not client.remote

    def overview(self, key: str, places: list[str]) -> station.Overview:
        """The remote picture's data (FR31–FR38): for each place asked for, its operating form
        and who controls it, the outside with the catalogue, the station's latest route.state,
        the routes asked for, the trains on its tracks, its sections and the local areas it
        has asked for (FR20). A client reads the
        places it runs, controls, is offered or is approved for, and their neighbours; with
        none asked for, all of them. No names of people (B13)."""
        with self._transaction() as db:
            client_id, run_id, approved, _ = self._approved(db, key)
            now = now_utc()
            drift = self._load(db, run_id, now)
            reach = self._reach(drift, client_id, approved)
            near = set(reach)
            for section in drift.package.sections:
                if section.place_a in reach or section.place_b in reach:
                    near |= {section.place_a, section.place_b}
            asked = list(dict.fromkeys(places)) or [p for p in drift.stops() if p in near]
            if not set(asked) <= near or not set(asked) <= set(drift.stops()):
                raise NotApproved()
            self.automatik(run_id).touch(client_id)
            clients = self._run_clients(db, run_id)
            return station.Overview(
                context=drift.context,
                clock=snapshot(drift, asked[0], now).clock
                if asked
                else station.Clock(
                    time=model_time(drift.clock.at(now)),
                    seconds=int(drift.clock.at(now)),
                    running=drift.clock.running,
                    speed=drift.clock.speed,
                    game_day=drift.game_day,
                ),
                places=[self._overview_place(db, run_id, clients, drift, p, now) for p in asked],
            )

    def _overview_place(
        self,
        db: sqlite3.Connection,
        run_id: str,
        clients: dict[str, StationClient],
        drift: Drift,
        place: str,
        now: datetime,
    ) -> station.OverviewPlace:
        seen = snapshot(drift, place, now)
        automatik = self.automatik(run_id)
        controllable = self._controllable(clients, drift, place)
        mode = automatik.mode(drift, place)
        if not controllable and mode in (station.PlaceMode.REMOTE, station.PlaceMode.OFFERED):
            mode = station.PlaceMode.MANNED  # Never shown as remote-controlled (FR38).
        control = drift.remote.get(place)
        home = self._station_of(clients, drift, place)
        silent = automatik.now() - automatik.last_heard(place)
        exits: dict[str, str] = {}
        if home is not None:
            exits, _ = self._coupling(db, run_id, drift, home.request, place)
        else:
            found = next(p for p in drift.package.places if p.id == place)
            exits = dict(found.station.exit_map) if found.station else {}
        moving = [case for case in drift.cases.values() if case.active and case.departed]
        sections = []
        for here in seen.sections:
            case = next((c for c in moving if c.leg.section.id == here.section), None)
            sections.append(
                station.SectionOverview(
                    section=here.section,
                    other_place=here.other_place,
                    exit=exits.get(here.section),
                    occupied=here.occupied,
                    detected=here.detected,
                    towards=case.leg.arrival.place if case else None,
                    train_number=case.leg.train.number if case else None,
                )
            )
        trains = [
            station.TrainOnTrack(
                track=call.track or call.planned_track or "",
                train_number=call.train_number,
                call=call.call,
                expected=call.arrival_state == station.ArrivalState.ON_THE_WAY,
            )
            for call in seen.calls
            if (call.track or call.planned_track)
            and (
                call.arrival_state == station.ArrivalState.ON_THE_WAY
                or (
                    call.arrival_state == station.ArrivalState.ARRIVED
                    and call.departure_state != station.DepartureState.DEPARTED
                    and call.allowed_actions
                )
            )
        ]
        return station.OverviewPlace(
            place=seen.place,
            mode=mode,
            controllable=controllable,
            controller=self._receiver(clients, drift, control.controller, control.kind)
            if control
            else None,
            level=home.request.level if home else None,
            heard=int(silent) if silent != float("inf") else None,
            outside=self._place_outside(clients, drift, place),
            route_state=drift.route_states.get(place),
            routes=remote_routes(drift, place, now),
            trains=trains,
            sections=sections,
            local_requests=local_requests(drift, place),
        )

    # --- Push (F20, SYNK-05) ----------------------------------------------------------------

    def set_push(self, key: str, token: station.PushToken | None) -> None:
        """The phone's address for push, from the approved client; None stops it."""
        with self._transaction() as db:
            client_id, _, _, _ = self._approved(db, key)
            if token is None:
                db.execute("DELETE FROM station_push WHERE client_id=?", (client_id,))
            else:
                db.execute(
                    "INSERT OR REPLACE INTO station_push VALUES (?, ?)",
                    (client_id, token.model_dump_json()),
                )

    def push_targets(self, run_id: str) -> list[tuple[station.PushToken, list[str]]]:
        """The approved clients that want push, and the places each is approved for."""
        with self._reading() as db:
            rows = db.execute(
                "SELECT p.token, c.places FROM station_push p "
                "JOIN station_client c ON c.client_id=p.client_id "
                "WHERE c.run_id=? AND c.status=?",
                (run_id, station.ApprovalStatus.APPROVED.value),
            ).fetchall()
        return [
            (station.PushToken.model_validate_json(token), list(json.loads(places)))
            for token, places in rows
        ]

    def notice_events(self, run_id: str, after: int, limit: int) -> list[events.DriftEvent]:
        """Only the newest part of a backlog, most recent first. No writer lock."""
        with self._reading() as db:
            return [
                events.DriftEvent.model_validate_json(body)
                for (body,) in db.execute(
                    "SELECT body FROM preview_event WHERE run_id=? AND seq>? "
                    "ORDER BY seq DESC LIMIT ?",
                    (run_id, after, limit),
                )
            ]

    def notices(self, run_id: str, after: int) -> tuple[int, list[station.Notice]]:
        """Read a consistent snapshot. The automation handles any pause after a restart."""
        with self._reading() as db:
            drift = self._load(db, run_id, now_utc(), restart=False)
        last = drift.history[-1].seq if drift.history else 0
        return last, notices(drift, after)

    def place_snapshot(self, key: str, place: str) -> station.Snapshot:
        """The place for a client approved for it, controlling it, or offered it (#36)."""
        with self._transaction() as db:
            client_id, run_id, places, _ = self._approved(db, key)
            now = now_utc()
            with self._picture_state(db, run_id, now) as drift:
                if place not in self._reach(drift, client_id, places):
                    raise NotApproved()
                size = len(drift.history)
                clients = self._run_clients(db, run_id)
                works = self._works(clients, client_id, place)
                self._heard(run_id, drift, client_id, place, now, works=works)
                self._save(db, run_id, drift.history[size:])
                return self._dressed(
                    db, run_id, drift, client_id, snapshot(drift, place, now), clients
                )

    def place_revision(self, key: str, place: str) -> int:
        """For the event stream: the number that moves when the place's snapshot changes."""
        with self._transaction() as db:
            client_id, run_id, places, kind = self._approved(db, key)
            with self._picture_state(db, run_id, now_utc()) as drift:
                if place not in self._reach(drift, client_id, places):
                    raise NotApproved()
                if place in places and kind != station.ClientKind.REMOTE:
                    self.automatik(run_id).observe(client_id, place)
                else:
                    self.automatik(run_id).touch(client_id)
                return drift.place_revision.get(place, 0)

    def station_command(self, key: str, command: station.Command) -> station.Reply:
        """One command from an approved client, answered with the place's snapshot. The same
        message id answers the same, without a second effect (v2). The client's level is the
        one its station connected with; a reconnect brings the new one."""
        with self._transaction() as db, ExitStack() as borrow:
            client_id, run_id, places, _ = self._approved(db, key)
            now = now_utc()
            drift = borrow.enter_context(self._picture_state(db, run_id, now))
            if command.client_id != client_id or command.place not in self._reach(
                drift, client_id, places
            ):
                raise NotApproved()
            signature = sha256(command.model_dump_json().encode()).hexdigest()
            earlier = db.execute(
                "SELECT signature, answer FROM station_reply "
                "WHERE run_id=? AND client_id=? AND message_id=?",
                (run_id, client_id, command.message_id),
            ).fetchone()
            clients = self._run_clients(db, run_id)
            level = clients[client_id].request.level
            caller = self._caller(run_id, clients, drift, client_id, command)
            heard = len(drift.history)
            works = self._works(clients, client_id, command.place)
            self._heard(run_id, drift, client_id, command.place, now, works=works)
            self._save(db, run_id, drift.history[heard:])
            if earlier is not None:
                if earlier[0] != signature:
                    raise NotApproved()  # One message id, one command.
                first = json.loads(earlier[1])
                status = (
                    station.ReplyStatus.DUPLICATE
                    if first["status"] == station.ReplyStatus.ACCEPTED
                    else station.ReplyStatus(first["status"])
                )
                seen = self._dressed(
                    db, run_id, drift, client_id, snapshot(drift, command.place, now), clients
                )
                return station.Reply.model_validate(
                    {**first, "status": status, "snapshot": seen.model_dump(mode="json")}
                )
            if (
                db.execute(
                    "SELECT count(*) FROM station_reply WHERE run_id=?", (run_id,)
                ).fetchone()[0]
                >= self.max_actions
                or len(drift.history) >= self.max_actions
            ):
                raise RunLimit()
            size = len(drift.history)
            reason: Reason | None = None
            outcome = Outcome()
            try:
                outcome = drift.command(command, now, level=level, caller=caller)
            except Refused as error:
                reason = error.reason
            self._save(db, run_id, drift.history[size:])
            if reason is not None:
                self._refused(
                    db,
                    run_id,
                    drift,
                    now,
                    client_id,
                    command.place,
                    command.action.value,
                    reason.value,
                    TEXT_SV[reason],
                    drift.train_of(command),
                )
            answer: dict[str, Any] = {
                "message_id": command.message_id,
                "status": station.ReplyStatus.REJECTED if reason else station.ReplyStatus.ACCEPTED,
                "reason": reason,
                "message": TEXT_SV[reason] if reason else None,
                "revision": outcome.revision.model_dump(mode="json") if outcome.revision else None,
                "result": [m.model_dump(mode="json") for m in outcome.result]
                if command.action == station.Action.TRAIN_LOOKUP and reason is None
                else None,
            }
            db.execute(
                "INSERT INTO station_reply VALUES (?, ?, ?, ?, ?)",
                (run_id, client_id, command.message_id, signature, json.dumps(answer)),
            )
            seen = self._dressed(
                db, run_id, drift, client_id, snapshot(drift, command.place, now), clients
            )
            return station.Reply.model_validate(
                {**answer, "snapshot": seen.model_dump(mode="json")}
            )

    # --- The automation (F14) -------------------------------------------------------------

    def tick(self, run_id: str) -> None:
        """One round every second or so while the hub runs: the reminders of unanswered
        requests (H39), the automatic day change (F7) and the automation (F14). Nothing
        happens while the clock stands, nor in a run another hub leads."""
        with self._transaction() as db, ExitStack() as borrow:
            if _mirrored(db, run_id):
                return
            now = now_utc()
            drift = borrow.enter_context(self._picture_state(db, run_id, now))
            if drift.locked is not None:
                return
            size = len(drift.history)
            if size >= self.max_actions:
                raise RunLimit()
            # Fjärrstyrning's time limits are real time, the clock running or not (FR8, FR14).
            drift.remote_tick(now)
            if not drift.clock.running:
                self._save(db, run_id, drift.history[size:])
                return
            drift.remind(now)
            drift.day_tick(now)
            if drift.automation.enabled:
                self.automatik(run_id).tick(drift, now)
            self._save(db, run_id, drift.history[size:])

    def _status(self, db: sqlite3.Connection, run_id: str, drift: Drift) -> events.AutomationStatus:
        clients = self._run_clients(db, run_id)
        controllable = frozenset(p for p in drift.stops() if self._controllable(clients, drift, p))
        return self.automatik(run_id).status(drift, controllable)

    def automation(self, run_id: str) -> events.AutomationStatus:
        with self._transaction() as db:
            drift = self._load(db, run_id, now_utc())
            return self._status(db, run_id, drift)

    def set_automation(
        self, run_id: str, settings: events.AutomationSettings
    ) -> events.AutomationStatus:
        with self._transaction() as db:
            now = now_utc()
            drift = self._load(db, run_id, now)
            size = len(drift.history)
            if settings != drift.automation:
                drift.set_automation(settings, now)
            self._save(db, run_id, drift.history[size:])
            return self._status(db, run_id, drift)

    def automation_place(
        self, run_id: str, change: events.AutomationPlace
    ) -> events.AutomationStatus:
        """Trafikledningen leaves a place to the automation (Ta över), gives it back to a box or
        TKL in contact there (the one heard last, unless one is named), or gives it to the one
        who is to remote-control it, without an offer (FR9). Trafikledningen can always take
        over and give back; the one it gives to must be able to receive the station (FR2, FR16).
        """
        with self._transaction() as db:
            now = now_utc()
            drift = self._load(db, run_id, now)
            automatik = self.automatik(run_id)
            size = len(drift.history)
            if change.action == "leave":
                drift.leave(change.place, events.LeftBy.DISPATCHER, now)
            elif change.action == "remote":
                clients = self._run_clients(db, run_id)
                if change.place not in drift.stops():
                    raise Refused(Reason.WRONG_PLACE)
                if not self._controllable(clients, drift, change.place):
                    raise Refused(Reason.NO_CATALOG)
                receivers = self._receivers(clients, drift, change.place)
                current = drift.remote.get(change.place)
                given = receivers.get(change.client_id or "")
                if given is None and (current is None or current.controller != change.client_id):
                    raise Refused(Reason.UNKNOWN_RECEIVER)
                if given is not None:
                    drift.give_remote(change.place, given.client_id, given.kind, now)
            else:
                present = automatik.present(change.place)
                client = change.client_id or (present[0] if present else None)
                if client is None or client not in present:
                    raise Refused(Reason.CLIENT_NOT_PRESENT)
                drift.take_back(change.place, client, "dispatcher", now)
            self._save(db, run_id, drift.history[size:])
            return self._status(db, run_id, drift)

    # --- The hub's own meet ---------------------------------------------------------------

    def _current(self, db: sqlite3.Connection, now: float) -> str:
        # Insertion order decides, including after boot before the Pi's clock has settled.
        # Expiration alone could select yesterday's run after starting a new one (H82).
        row = db.execute(
            "SELECT id, package FROM preview_run WHERE expires>? ORDER BY rowid DESC LIMIT 1",
            (now,),
        ).fetchone()
        if row is None or row[1] not in self._run_packages.by_key:
            raise MissingRun()
        return str(row[0])

    def current(self) -> str:
        """The meet that runs: the one started last. Older ones stay, archived (T11)."""
        with self._reading() as db:
            return self._current(db, now_utc().timestamp())

    # --- Följa en annan hubb (SYNK-04, SYNK-14) ------------------------------------------------

    def receive(
        self, run_id: str, leader: str, new_events: list[events.DriftEvent]
    ) -> tuple[int, list[events.DriftEvent]]:
        """The events of a run another hub leads, in order (SYNK-10): kept as they came, after
        the last one here. One already here is passed over; after a gap nothing more is
        taken, so the leader sends again from the answer. The last seq kept, and the events
        taken now."""
        with self._transaction() as db:
            now = now_utc()
            row = db.execute("SELECT package FROM preview_run WHERE id=?", (run_id,)).fetchone()
            if row is None:
                db.execute(
                    "INSERT INTO preview_run VALUES (?, ?, ?, ?)",
                    (run_id, (now + self.lifetime).timestamp(), self.package_key, self.boot),
                )
                db.execute(
                    "INSERT INTO mirror_run VALUES (?, ?, ?)", (run_id, leader, now.timestamp())
                )
            elif row[0] != self.package_key:
                raise Refused(Reason.NOT_LEADER)
            elif not _mirrored(db, run_id):
                raise Refused(Reason.ALREADY_LEADER)  # this hub took over (H9)
            (last,) = db.execute(
                "SELECT coalesce(max(seq), 0) FROM preview_event WHERE run_id=?", (run_id,)
            ).fetchone()
            taken = []
            for event in sorted(new_events, key=lambda e: e.seq):
                if event.seq <= last:
                    continue
                if event.seq != last + 1:
                    break
                taken.append(event)
                last = event.seq
            self._save(db, run_id, taken, mirror=True)
            db.execute(
                "UPDATE mirror_run SET leader=?, heard=? WHERE run_id=?",
                (leader, now.timestamp(), run_id),
            )
            return int(last), taken

    def take_over(self, run_id: str, hub_name: str, *, heard: datetime | None = None) -> Drift:
        """Ta över i molnet (H8, H9): the run this hub followed is led from here, with an epoch
        one higher. Done in one write, so it is either done or not at all (DRIFT-47)."""
        with self._transaction() as db:
            # Check under the same write lock as receive(). A new contact cancels the old
            # choice even if the leader has since fallen silent for another 45 seconds.
            row = db.execute("SELECT heard FROM mirror_run WHERE run_id=?", (run_id,)).fetchone()
            if row is None:
                raise Refused(Reason.ALREADY_LEADER)
            last = datetime.fromtimestamp(row[0], UTC)
            now = now_utc()
            if now - last < LEADER_SILENCE or (heard is not None and heard != last):
                raise LeaderHeard()
            drift = self._load(db, run_id, now)
            db.execute("DELETE FROM mirror_run WHERE run_id=?", (run_id,))
            size = len(drift.history)
            drift.take_over(hub_name, now)
            self._save(db, run_id, drift.history[size:])
            return drift

    def give_way(self, run_id: str, leader: str, theirs: list[events.DriftEvent]) -> int:
        """Another hub took over the run this hub led (SYNK-14): this hub follows from here.
        Its own events after the point where the two part are set aside, kept and never
        applied, and the leader's events take their place. How many were set aside."""
        now = now_utc()
        with self._transaction() as db:
            mine = {
                int(seq): str(body)
                for seq, body in db.execute(
                    "SELECT seq, body FROM preview_event WHERE run_id=?", (run_id,)
                )
            }
            fork = 0
            for event in sorted(theirs, key=lambda e: e.seq):
                here = mine.get(event.seq)
                if here is None or events.DriftEvent.model_validate_json(here) != event:
                    break
                fork = event.seq
            aside = [(seq, body) for seq, body in sorted(mine.items()) if seq > fork]
            db.executemany(
                "INSERT OR REPLACE INTO forked_event VALUES (?, ?, ?, ?)",
                ((run_id, seq, body, now.timestamp()) for seq, body in aside),
            )
            db.execute("DELETE FROM preview_event WHERE run_id=? AND seq>?", (run_id, fork))
            db.execute(
                "INSERT OR REPLACE INTO mirror_run VALUES (?, ?, ?)",
                (run_id, leader, now.timestamp()),
            )
            taken = [e for e in sorted(theirs, key=lambda e: e.seq) if e.seq > fork]
            expected = fork + 1
            kept = []
            for event in taken:
                if event.seq != expected:
                    break
                kept.append(event)
                expected += 1
            self._save(db, run_id, kept, mirror=True)
            return len(aside)

    def set_aside(self, run_id: str) -> int:
        """Events this hub made after another took over, kept but never applied."""
        with self._reading() as db:
            (count,) = db.execute(
                "SELECT count(*) FROM forked_event WHERE run_id=?", (run_id,)
            ).fetchone()
        return int(count)

    def leader(self, run_id: str) -> tuple[str, datetime] | None:
        """The hub that leads the run, and when it was last heard; None if this hub leads."""
        with self._reading() as db:
            return _leader(db, run_id)

    def events_after(self, run_id: str, seq: int) -> list[events.DriftEvent]:
        """The run's events after seq, read as they are stored: no replay, so a stream can ask
        often even for a big meet."""
        with self._reading() as db:
            row = db.execute(
                "SELECT 1 FROM preview_run WHERE id=? AND expires>? AND package IN (?, ?)",
                (run_id, now_utc().timestamp(), *self._run_packages.read_keys),
            ).fetchone()
            if row is None:
                raise MissingRun()
            return [
                events.DriftEvent.model_validate_json(body)
                for (body,) in db.execute(
                    "SELECT body FROM preview_event WHERE run_id=? AND seq>? ORDER BY seq",
                    (run_id, seq),
                )
            ]

    def log(
        self,
        run_id: str,
        place: str | None = None,
        train: str | None = None,
        *,
        number: str | None = None,
    ) -> list[events.DriftEvent]:
        """Keep train (id or number) for older clients. Logg selects by displayed number only."""
        return self.log_page(run_id, place, train, number=number)[0]

    def log_page(
        self,
        run_id: str,
        place: str | None = None,
        train: str | None = None,
        *,
        number: str | None = None,
        cursor: str | None = None,
    ) -> tuple[list[events.DriftEvent], str, bool]:
        """Newest first. Advance past *all* read rows, including those outside the filter.
        A different filter, run or leader's replacement history requires a fresh list.
        Checking the anchor and reading its tail share a single read-only snapshot."""

        def position(seq: int, body: str) -> str:
            return f"{seq}." + sha256((scope + body).encode()).hexdigest()

        with self._reading() as db:
            now = now_utc()
            if not db.execute(
                "SELECT 1 FROM preview_run WHERE id=? AND expires>? AND package IN (?, ?)",
                (run_id, now.timestamp(), *self._run_packages.read_keys),
            ).fetchone():
                raise MissingRun()
            # Giving way may replace earlier events even if the last one happens to
            # be identical. Include the last inserted fork, independent of clock order.
            fork = db.execute(
                "SELECT rowid, set_aside FROM forked_event WHERE run_id=? "
                "ORDER BY rowid DESC LIMIT 1",
                (run_id,),
            ).fetchone()
            scope = json.dumps([run_id, place, train, number, fork])
            after = 0
            prefix = (cursor or "").partition(".")[0]
            if prefix.isdecimal() and len(prefix) <= 18:
                seq = int(prefix)
                previous = db.execute(
                    "SELECT body FROM preview_event WHERE run_id=? AND seq=?", (run_id, seq)
                ).fetchone()
                if previous and cursor == position(seq, previous[0]):
                    after = seq
            rows = db.execute(
                "SELECT seq, body FROM preview_event WHERE run_id=? AND seq>? ORDER BY seq DESC",
                (run_id, after),
            ).fetchall()
            if not rows:
                return [], cursor if cursor and after else position(0, ""), bool(after)
            marker = position(*rows[0])
            batch = [events.DriftEvent.model_validate_json(body) for _, body in rows]
            if not (place or train or number):
                return batch, marker, bool(after)

            # A new plan can change how old rows without their own leg match. Replace
            # instead of appending to an obsolete selection. Otherwise new movements and
            # reminders carry their own endpoints and number, requiring no replay.
            reset = after and any(
                e.kind.value.startswith(("version.", "change.", "day.", "clock.jump"))
                for e in batch
            )
            plan = None

            def needs_plan(event: events.DriftEvent) -> bool:
                # Only to find the other end of an old call. A train's current
                # number cannot prove its number at the time, even in one plan.
                return (
                    place is not None
                    and event.call is not None
                    and event.kind not in events.ON_A_CALL
                    and not isinstance(event.data.get("leg_at_event"), dict)
                )

            if reset or any(needs_plan(e) for e in batch):
                plan = self._load(db, run_id, now, restart=False)
                if reset:
                    after = 0
                    batch = list(reversed(plan.history))
            found = [
                event for event in batch if self.matches_log(plan, event, place, train, number)
            ]
            return found, marker, bool(after)

    @classmethod
    def matches_log(
        cls,
        plan: Drift | None,
        event: events.DriftEvent,
        place: str | None,
        train: str | None,
        number: str | None,
    ) -> bool:
        """Match a whole event. All filters must refer to the same corrected visit (F5)."""
        if not (place or train or number):
            return True
        if event.kind == events.EventKind.VERSION_SWITCHED and event.data.get("small"):
            return any(
                (not place or row.place == place)
                and (not train or train in (row.train, row.train_number))
                and (not number or row.train_number == number)
                for row in events.VersionSwitch.model_validate(event.data).corrections
            )
        return (
            (not place or event.place == place or cls._touches(plan, event, place))
            and (not train or event.train == train or cls._matches_number(event, train))
            and (not number or cls._matches_number(event, number))
        )

    @staticmethod
    def _matches_number(event: events.DriftEvent, number: str) -> bool:
        leg = event.data.get("leg_at_event")
        if isinstance(leg, dict) and leg.get("train_number"):
            return bool(leg["train_number"] == number)
        if event.kind == events.EventKind.CHANGE_MADE:
            # H43. A change of number is filed under the train's number when
            # made, even within the same plan version. An extra train only
            # has the new number, never the number of the one it copies.
            change = event.data.get("change")
            if isinstance(change, dict) and change.get("kind") == "extra":
                return bool(change.get("number") == number)
        return bool(event.data.get("train_number") == number)

    @staticmethod
    def _touches(drift: Drift | None, event: events.DriftEvent, place: str) -> bool:
        snapshot = event.data.get("leg_at_event")
        if isinstance(snapshot, dict):
            return place in (snapshot.get("from_place"), snapshot.get("to_place"))
        if event.kind in events.ON_A_CALL:
            return False
        if drift is None or event.call is None or event.version != drift.version:
            return False
        leg = drift.legs.get(event.call) or drift.by_arrival.get(event.call)
        return leg is not None and place in {leg.departure.place, leg.arrival.place}

    # --- Refused commands, for Logg (B15) -------------------------------------------------

    @staticmethod
    def _refused(
        db: sqlite3.Connection,
        run_id: str,
        drift: Drift,
        now: datetime,
        client_id: str,
        place: str | None,
        what: str,
        reason: str | None,
        message: str,
        train_number: str | None = None,
    ) -> None:
        """What a client was told no, and why. Kept beside the events, never as one."""
        stamp = drift.clock.at(now)
        db.execute(
            "INSERT INTO drift_refusal "
            "(run_id, at, model_time, model_second, client_id, place, what, reason, message, "
            "train_number) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                run_id,
                now.timestamp(),
                model_time(stamp),
                int(stamp) % 60,
                client_id,
                place,
                what,
                reason,
                message,
                train_number,
            ),
        )
        db.execute(
            "DELETE FROM drift_refusal WHERE run_id=? AND rowid NOT IN (SELECT rowid FROM "
            "drift_refusal WHERE run_id=? ORDER BY at DESC, rowid DESC LIMIT ?)",
            (run_id, run_id, MAX_REFUSALS),
        )

    def refusals(self, run_id: str) -> list[events.Refusal]:
        return self.refusal_page(run_id)[0]

    def refusal_page(
        self, run_id: str, cursor: str | None = None
    ) -> tuple[list[events.Refusal], str, bool]:
        """The bounded list can lose old rows on insertion. Replace it on any change,
        even if two refusals have the same timestamp or the clock has moved back."""
        with self._reading() as db:
            rows = db.execute(
                "SELECT at, model_time, model_second, client_id, place, what, reason, message, "
                "train_number FROM drift_refusal WHERE run_id=? ORDER BY at DESC, rowid DESC",
                (run_id,),
            ).fetchall()
        marker = sha256(json.dumps([run_id, rows]).encode()).hexdigest()
        if cursor == marker:
            return [], marker, True
        current = [
            events.Refusal(
                wall_time=datetime.fromtimestamp(at, UTC),
                model_time=model,
                model_second=second,
                client_id=client,
                place=place,
                train_number=train,
                what=what,
                reason=reason,
                message=message,
            )
            for at, model, second, client, place, what, reason, message, train in rows
        ]
        return current, marker, False

    # --- Lokföraren (LOK-01, LOK-16, LOK-40, LOK-41): the drivers of a run ---------------------

    def driver_code(self, run_id: str) -> str:
        """The drivers' code for the meet's QR code, made the first time it is asked for."""
        with self._transaction() as db:
            self._load(db, run_id, now_utc())
            row = db.execute("SELECT code FROM driver_join WHERE run_id=?", (run_id,)).fetchone()
            if row is not None:
                return str(row[0])
            while True:
                code = f"{randbelow(10**6):06d}"
                taken = db.execute("SELECT 1 FROM driver_join WHERE code=?", (code,)).fetchone()
                if taken is None:
                    db.execute("INSERT INTO driver_join VALUES (?, ?)", (run_id, code))
                    return code

    def driver_run(self, code: str) -> str:
        """The live run whose drivers' code it is."""
        with self._reading() as db:
            row = db.execute(
                "SELECT j.run_id FROM driver_join j JOIN preview_run r ON r.id=j.run_id "
                "WHERE j.code=? AND r.expires>? AND r.package IN (?, ?)",
                (code, now_utc().timestamp(), *self._run_packages.read_keys),
            ).fetchone()
        if row is None:
            raise MissingRun()
        return str(row[0])

    def join_driver(
        self,
        run_id: str,
        name: str,
        level: DriverLevel,
        person: str | None = None,
        *,
        icon: tuple[bytes, str] | None = None,
    ) -> tuple[DriverRecord, str]:
        """A new driver in the run, and the phone's key, shown once. The driver stays as long
        as the run does (LOK-41); a new meet needs a new join (B14)."""
        with self._transaction() as db:
            self._load(db, run_id, now_utc())
            count = db.execute("SELECT count(*) FROM driver WHERE run_id=?", (run_id,)).fetchone()
            if count[0] >= MAX_DRIVERS:
                raise RunLimit()
            driver_id = f"forare-{token_hex(6)}"
            key = token_urlsafe(32)
            db.execute(
                "INSERT INTO driver (driver_id, run_id, key_hash, created, name, level, person, "
                "photo, photo_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    driver_id,
                    run_id,
                    _key_hash(key),
                    now_utc().timestamp(),
                    " ".join(name.split()),
                    level.value,
                    person,
                    icon[0] if icon else None,
                    icon[1] if icon else None,
                ),
            )
            return self._driver(db, run_id, driver_id), key

    _DRIVER_COLUMNS: Final = (
        "driver_id, run_id, name, level, state, person, photo_type, photo_version, "
        "created, show_on_map"
    )

    @staticmethod
    def _driver_of(row: tuple[Any, ...]) -> DriverRecord:
        return DriverRecord(
            id=str(row[0]),
            run_id=str(row[1]),
            name=str(row[2]),
            level=DriverLevel(row[3]),
            state=row[4],
            person=row[5],
            photo_type=row[6],
            photo_version=int(row[7]),
            joined=datetime.fromtimestamp(row[8], UTC),
            show_on_map=row[9] == 1,
        )

    def _driver(self, db: sqlite3.Connection, run_id: str, driver_id: str) -> DriverRecord:
        row = db.execute(
            f"SELECT {self._DRIVER_COLUMNS} FROM driver WHERE driver_id=? AND run_id=?",
            (driver_id, run_id),
        ).fetchone()
        if row is None:
            raise UnknownDriver()
        return self._driver_of(row)

    def driver_by_key(self, key: str) -> DriverRecord:
        """The driver whose phone has the key, in a live run of this store."""
        if not key or len(key) > 120:
            raise UnknownDriver()
        with self._reading() as db:
            row = db.execute(
                f"SELECT {', '.join('d.' + c.strip() for c in self._DRIVER_COLUMNS.split(','))} "
                "FROM driver d JOIN preview_run r ON r.id=d.run_id "
                "WHERE d.key_hash=? AND r.expires>? AND r.package IN (?, ?)",
                (_key_hash(key), now_utc().timestamp(), *self._run_packages.read_keys),
            ).fetchone()
        if row is None:
            raise UnknownDriver()
        return self._driver_of(row)

    def driver(self, run_id: str, driver_id: str) -> DriverRecord:
        with self._reading() as db:
            return self._driver(db, run_id, driver_id)

    def drivers(self, run_id: str) -> list[DriverRecord]:
        """The run's drivers, in the order they came."""
        with self._reading() as db:
            rows = db.execute(
                f"SELECT {self._DRIVER_COLUMNS} FROM driver WHERE run_id=? "
                "ORDER BY created, driver_id",
                (run_id,),
            ).fetchall()
        return [self._driver_of(row) for row in rows]

    def map_checkins(self, run_id: str) -> tuple[str | None, list[MapCheckin]]:
        """LF29. Borrow the same replay as Nu. The choice, pause, photo version and
        clock are read afresh in this transaction, never kept in the picture cache."""
        with self._transaction() as db:
            rows = db.execute(
                f"SELECT {self._DRIVER_COLUMNS} FROM driver WHERE run_id=? "
                "AND show_on_map=1 AND state IS NULL ORDER BY created, driver_id",
                (run_id,),
            ).fetchall()
            if not rows:
                return None, []
            now = now_utc()
            with self._picture_state(db, run_id, now) as drift:
                shown = []
                for row in rows:
                    record = self._driver_of(row)
                    check = drift.drivers.checkins.get(record.id)
                    if check is None:
                        continue
                    active = checked_in(drift, check, now)
                    if active is not None:
                        shown.append(MapCheckin(record, active.place, active.fading, check.seq))
                return switch_revision(run_id, drift), shown

    def change_driver(
        self,
        run_id: str,
        driver_id: str,
        *,
        name: str | None = None,
        level: DriverLevel | None = None,
        state: str | None = None,
        clear_state: bool = False,
        show_on_map: bool | None = None,
        person: str | None = None,
        check: Callable[[Drift], None] | None = None,
    ) -> DriverRecord:
        """The driver's own name, level and Paus or Inväntar start (LOK-27), and the person in
        TrainMeet ID once the driver has logged in there (LOK-16)."""
        with self._transaction() as db:
            found = self._driver(db, run_id, driver_id)
            if found.person and person and found.person != person:
                raise UnknownDriver()
            if check is not None:
                check(self._load(db, run_id, now_utc(), restart=False))
            db.execute(
                "UPDATE driver SET name=?, level=?, state=?, person=?, show_on_map=? "
                "WHERE driver_id=?",
                (
                    " ".join(name.split()) if name else found.name,
                    (level or found.level).value,
                    None if clear_state else (state or found.state),
                    person or found.person,
                    found.show_on_map if show_on_map is None else show_on_map,
                    driver_id,
                ),
            )
            return self._driver(db, run_id, driver_id)

    def set_driver_photo(
        self, run_id: str, driver_id: str, photo: tuple[bytes, str] | None
    ) -> DriverRecord:
        """The driver's photo icon, already checked to be a small picture; None takes it away."""
        with self._transaction() as db:
            self._driver(db, run_id, driver_id)
            data, kind = photo if photo is not None else (None, None)
            db.execute(
                "UPDATE driver SET photo=?, photo_type=?, photo_version=photo_version+1 "
                "WHERE driver_id=?",
                (data, kind, driver_id),
            )
            return self._driver(db, run_id, driver_id)

    def linked_profiles(
        self, person: str
    ) -> list[tuple[str, str, str | None, float, str | None, bytes | None]]:
        """Only export the person's own profile and photo, never a phone or run key."""
        with self._reading() as db:
            return db.execute(
                "SELECT name, level, state, created, photo_type, photo FROM driver "
                "WHERE person=? ORDER BY created",
                (person,),
            ).fetchall()

    def linked_people(self) -> set[str]:
        """Everyone in TrainMeet ID with a driver here (LOK-16), as ID's ids."""
        with self._reading() as db:
            rows = db.execute("SELECT DISTINCT person FROM driver WHERE person IS NOT NULL")
            return {str(row[0]) for row in rows.fetchall()}

    def remove_linked_drivers(self, person: str) -> None:
        """Leave as on the phone, releasing active duties before forgetting the keys."""
        with self._transaction() as db:
            now = now_utc()
            for run_id, driver_id in db.execute(
                "SELECT run_id, driver_id FROM driver WHERE person=?", (person,)
            ).fetchall():
                if _mirrored(db, run_id):
                    continue  # only the leader writes traffic events
                try:
                    drift = self._load(db, run_id, now, restart=False)
                except MissingRun:
                    continue  # expired run, still erase the profile below
                if drift.drivers.service_of(driver_id) is not None:
                    size = len(drift.history)
                    release(drift, driver_id, now)
                    self._save(db, run_id, drift.history[size:])
            db.execute("DELETE FROM driver WHERE person=?", (person,))

    def remove_driver(self, run_id: str, driver_id: str, check: Callable[[Drift], None]) -> None:
        """Check the assignment, release and remove the phone in one transaction. No one
        can give the driver a new duty in the gap between release and removal."""
        with self._transaction() as db:
            self._driver(db, run_id, driver_id)
            now = now_utc()
            drift = self._load(db, run_id, now)
            check(drift)
            if drift.drivers.service_of(driver_id) is not None:
                size = len(drift.history)
                if size >= self.max_actions:
                    raise RunLimit()
                release(drift, driver_id, now)
                self._save(db, run_id, drift.history[size:])
            db.execute("DELETE FROM driver WHERE driver_id=? AND run_id=?", (driver_id, run_id))

    def driver_photo(self, run_id: str, driver_id: str) -> tuple[bytes, str] | None:
        with self._reading() as db:
            row = db.execute(
                "SELECT photo, photo_type FROM driver "
                "WHERE driver_id=? AND run_id=? AND photo IS NOT NULL",
                (driver_id, run_id),
            ).fetchone()
        return None if row is None else (bytes(row[0]), str(row[1]))

    def keep_paper_pages(self, run_id: str, paper: str, pages: list[tuple[bytes, str]]) -> int:
        """The photos of a paper run after the paper, already cleaned of their metadata, kept as
        long as the run for Förare and the driver. How many were kept: none once the run has
        MAX_PAPER_PAGES."""
        with self._transaction() as db:
            count = db.execute(
                "SELECT count(*) FROM paper_page WHERE run_id=?", (run_id,)
            ).fetchone()[0]
            if count + len(pages) > MAX_PAPER_PAGES:
                return 0
            db.executemany(
                "INSERT OR REPLACE INTO paper_page VALUES (?, ?, ?, ?, ?)",
                (
                    (run_id, paper, number, kind, data)
                    for number, (data, kind) in enumerate(pages, 1)
                ),
            )
        return len(pages)

    def paper_pages(self, run_id: str, paper: str) -> int:
        with self._reading() as db:
            row = db.execute(
                "SELECT count(*) FROM paper_page WHERE run_id=? AND paper=?", (run_id, paper)
            ).fetchone()
        return int(row[0])

    def paper_page(self, run_id: str, paper: str, page: int) -> tuple[bytes, str] | None:
        with self._reading() as db:
            row = db.execute(
                "SELECT body, media_type FROM paper_page WHERE run_id=? AND paper=? AND page=?",
                (run_id, paper, page),
            ).fetchone()
        return None if row is None else (bytes(row[0]), str(row[1]))

    def drive(
        self, run_id: str, action: Callable[[Drift, datetime], T], *, driver_id: str | None = None
    ) -> tuple[Drift, T]:
        """Something a driver, Trafikledningen or the lokledare does about the drivers: the
        action gets Drift and the time, and its events are written before the answer."""
        with self._transaction() as db:
            if driver_id is not None:
                self._driver(db, run_id, driver_id)
            now = now_utc()
            drift = self._load(db, run_id, now)
            size = len(drift.history)
            if size >= self.max_actions:
                raise RunLimit()
            result = action(drift, now)
            self._save(db, run_id, drift.history[size:])
            return drift, result

    # --- The meet's screens (S3, S4) ------------------------------------------------------

    def screen_login(self, name: str, code: str) -> tuple[str, str]:
        """A screen joins with the run's code and waits under Väntar for a view."""
        with self._transaction() as db:
            run_id = self._run_by_code(db, code)
            count = db.execute("SELECT count(*) FROM screen WHERE run_id=?", (run_id,)).fetchone()[
                0
            ]
            if count >= self.max_clients:
                raise RunLimit()
            client_id, key = "screen-" + token_hex(6), token_urlsafe(32)
            db.execute(
                "INSERT INTO screen VALUES (?, ?, ?, ?, ?, NULL)",
                (client_id, run_id, _key_hash(key), now_utc().timestamp(), " ".join(name.split())),
            )
        return client_id, key

    def screen_output(self, output: int) -> tuple[str, str]:
        """One HDMI output of the Pi joins the running meet as its own screen (SKARM-14).

        The same output is the same screen: a new key, the name it has, and the view it was
        given stay. A new meet starts it under Väntar again.
        """
        name = f"Pi:ns skärm {output}"
        client_id = f"screen-utgang-{output}"
        now = now_utc().timestamp()
        with self._transaction() as db:
            run_id = self._current(db, now)
            existing = db.execute(
                "SELECT run_id FROM screen WHERE client_id=?", (client_id,)
            ).fetchone()
            key = token_urlsafe(32)
            hashed = _key_hash(key)
            if existing is not None and str(existing[0]) == run_id:
                db.execute(
                    "UPDATE screen SET key_hash=?, created=? WHERE client_id=?",
                    (hashed, now, client_id),
                )
            else:
                count = db.execute(
                    "SELECT count(*) FROM screen WHERE run_id=?", (run_id,)
                ).fetchone()[0]
                if count >= self.max_clients:
                    raise RunLimit()
                if existing is None:
                    db.execute(
                        "INSERT INTO screen VALUES (?, ?, ?, ?, ?, NULL)",
                        (client_id, run_id, hashed, now, name),
                    )
                else:
                    db.execute(
                        "UPDATE screen SET run_id=?, key_hash=?, created=?, name=?, view=NULL "
                        "WHERE client_id=?",
                        (run_id, hashed, now, name, client_id),
                    )
        return client_id, key

    def _screens(self, db: sqlite3.Connection, run_id: str) -> list[dict[str, Any]]:
        return [
            {
                "client_id": client_id,
                "name": name,
                "kind": "screen",
                "status": "approved" if view else "waiting",
                "places": [],
                "side": "both",
                "view": view,
            }
            for client_id, name, view in db.execute(
                "SELECT client_id, name, view FROM screen WHERE run_id=? ORDER BY created",
                (run_id,),
            )
        ]

    def show_view(self, run_id: str, client_id: str, view: str | None) -> list[dict[str, Any]]:
        with self._transaction() as db:
            changed = db.execute(
                "UPDATE screen SET view=? WHERE client_id=? AND run_id=?", (view, client_id, run_id)
            ).rowcount
            if not changed:
                raise UnknownClient()
        return self.clients(run_id)

    def screen_picture(self, key: str) -> ScreenState:
        with self._transaction() as db:
            row = db.execute(
                "SELECT s.name, s.view, s.run_id, s.client_id FROM screen s "
                "JOIN preview_run r ON r.id=s.run_id "
                "WHERE s.key_hash=? AND r.expires>?",
                (_key_hash(key), now_utc().timestamp()),
            ).fetchone()
            if row is None:
                raise UnknownClient()
            run_id = str(row[2])
            state = self._load(db, run_id, now_utc())
            self.automatik(run_id).touch(str(row[3]))  # A screen never operates a place.
            at, _, silent = _picture_time(db, run_id)
            return ScreenState(str(row[0]), row[1], state, run_id, at, silent)


def _picture_time(
    db: sqlite3.Connection, run_id: str
) -> tuple[datetime, events.Leader | None, bool]:
    """Nu, Deltagarna and the screens read the heartbeat with the events. A follower
    that lost its leader shows the last known picture, including on a first visit."""
    at = now_utc()
    contact = _leader(db, run_id)
    if contact is None:
        return at, None, False
    name, heard = contact
    age = at - heard
    leader = events.Leader(hub_name=name, heard=heard, silent=max(0, int(age.total_seconds())))
    silent = age >= LEADER_SILENCE
    return (heard if silent else at), leader, silent


def _leader(db: sqlite3.Connection, run_id: str) -> tuple[str, datetime] | None:
    row = db.execute("SELECT leader, heard FROM mirror_run WHERE run_id=?", (run_id,)).fetchone()
    return None if row is None else (str(row[0]), datetime.fromtimestamp(row[1], UTC))


def _mirrored(db: sqlite3.Connection, run_id: str) -> bool:
    return db.execute("SELECT 1 FROM mirror_run WHERE run_id=?", (run_id,)).fetchone() is not None

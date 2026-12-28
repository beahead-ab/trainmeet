"""What TKL keeps on the computer (KLAR-08): the station, its outside and its versions, the PIN
that locks it, and the connection to a meet with the key from the approval.

From level 1 the station also has its model (contracts/station_model.py, #83). It is kept with
the station and versioned with the outside: a new version of the outside holds the model as it
was, and both go to the cloud together as the station package (SYNK-30). While the station has
a model, its outside is derived from the model's station tracks and line exits (STD-08, TKL92)
and the list cannot be written by hand; without the model, the last outside is the list again.

The station's Manöver settings (STV-46) belong with its model: the symbols, the owner's labels
and what is shown, the same on every screen. They are versioned with the model, so a version of
the outside holds them as they were; the defaults are not stored.

At level 3 a local TKL keeps how it last reached LocoNet and the MGP cards Discover found, with
the module the owner said each sits in (#85). The addresses themselves belong to the model.

A station with parts that are their own driftplatser is approved per driftplats (TRAFIK-35):
the connection keeps each place TKL asked for with the dispatcher's answer and the part it is,
and when TKL last asked the hub, so that it keeps following without asking too often.

Rita (#85) keeps the owner's drawing as a draft until it is taken into use: the station model
with its panel plan, problems and all. Taking it into use saves it as the station's model like
an import; a new model, imported or taken from a reference station, or none, leaves no draft
behind.

Från CAD (#89 del d2) keeps the assembly or module the model came from, and the one Rita's draft
came from. Part d4 keeps the modules' measuring images from CAD with them, so that Foto shows
them at a meet without internet, and the station's choice to show them (Mätbilden under, off by
default). An image stays as long as one of the two links shows it; they are TKL's own copy of
CAD's, never in the station package.

Studio's Dela stationen (#87 del b) keeps the parts as a draft too, until Använd makes them the
model's (TKL97–TKL103): the stored model with the draft's parts, under the same rules as any
model, never under set routes or train numbers. A drawing in Rita's draft gets the same parts, so
that taking the drawing into use later keeps them. A new model, or none, leaves no draft of the
parts behind. The station's local releases are chosen on the same kind of area on the same page
(TKL44, TKL103), so they are in the same draft; one that gets a new name keeps its automat in
Fjärrstyrning and its keys on Stream Deck.

Studio's Fjärrstyrning (#36 del b) keeps the owner's choice with the model, versioned with it
like Manöver's settings: the remote catalogue, the station automats and who may receive the
station. The outside is derived from the model with that choice (tkl.studio.fjarr); before the
owner has chosen, it has no catalogue.

Studio's Prova keeps its results with the station for the model they tried (#85 del c): the
model's fingerprint goes with them, and they no longer count once the model changes. The station
is Klart (tried) when every route passed for the model as it is now.

At level 1–2 the station also has its interlocking's state of the moment (#84): the set routes,
the locks, the switch positions and the train numbers, so that a restart keeps them. It belongs
to one model: while routes are set or train numbers stand on the panel, the model cannot be
replaced or taken away, and a state that does not belong to the model fails closed.

Stream Deck (#86, SD49): which deck shows what is kept on this computer, one row per deck by its
serial number (SD35); how often each route is set, the routes pinned on Favoriter and Dagens
vägar are TKL's runtime data, kept here too and never in the station package. Only routes are
counted, never people (SD24). The owner's deviations from the default profiles, per size, belong
with the model like Manöver's settings (SD40, SD49): versioned with it, in the package's inside.

The PIN is never stored, only an scrypt hash with its own salt, and wrong attempts are counted
so that guessing stays slow. The key is kept here and nowhere else: it never reaches the browser
or a log (H31).

Locally TKL has one station. TKL in the cloud with TrainMeet ID (TKL5, TKLMOLN-05, TKLMOLN-07,
#88) has no store of its own: the station belongs to the account and lives in Hubbens Synk. Each
browser has a slot, behind a cookie of its own, and what is kept for it here is:

- the login: the person's id and name from ID, and ID's tokens, so that TKL can read and write
  the person's station packages in Synk; never the address (cloud_account);
- the sessions, as hashes of the cookie that opens TKL (session);
- the working copy of the station the browser opened, a cache of a version in Synk with the
  changes not saved yet: the outside, the model, Manöver's, Stream Deck's and Fjärrstyrning's
  settings, and the drafts of Rita and Dela (station and the tables that follow it), with the
  version in Synk it builds on (cloud_account.base), so that a save on top of a newer one is
  refused (H71);
- TKL's runtime data for the working copy: the interlocking's state of the moment, the
  connection to a meet with its key, the last snapshots, the decks and their counts, and Prova's
  results. None of it is in the station package.

The working copy goes when the person logs out, when another person logs in in the same browser,
when another station is opened, and after a month without use. Nothing the owner needs to keep
lives only here: a station is saved to Synk at once when it is made, and every save writes a new
version there. Without TrainMeet ID (TKL_ID_ISSUER unset), TKL in the cloud keeps one station
per browser as before #88, which the image's own check uses.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import sqlite3
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import closing, contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from secrets import token_bytes, token_urlsafe
from threading import Lock
from typing import Any, Final, TypeVar

from contracts import station
from contracts.common import Side
from contracts.station_model import PanelFunction, StationModel, StationPart, dump, to_json
from contracts.station_outside import Exit, StationOutside, StationTrack
from contracts.sync import StationPackage
from contracts.tkl import (
    OutsideVersion,
    TklCadLink,
    TklDeckDeviations,
    TklDeckSettings,
    TklDelaEdit,
    TklDrawing,
    TklFjarrChoice,
    TklInterlocking,
    TklManover,
    TklStation,
    TklStudio,
)
from tkl.stallverk import Interlocking, fingerprint, plant_of
from tkl.standard import outside_of
from tkl.studio.fjarr import remote_of
from tkl.studio.frigivning import renamed, with_releases

LOCAL: Final = "lokal"
SESSION_LIFETIME: Final = timedelta(hours=12)
SLOT_LIFETIME: Final = timedelta(days=30)
FAILURE_WINDOW: Final = timedelta(minutes=10)
MAX_FAILURES: Final = 10
MAX_SLOTS: Final = 500
MAX_VERSIONS: Final = 200
MAX_DECKS: Final = 16
"""The decks a station keeps (cda-tkl's MAX_DECKS): the one seen longest ago goes first."""
PIN_PATTERN: Final = re.compile(r"[0-9]{4,12}")
T = TypeVar("T")

_SCHEMA = """
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS station (
    slot TEXT PRIMARY KEY, station_id TEXT NOT NULL, name TEXT NOT NULL, level INTEGER NOT NULL,
    pin_salt BLOB NOT NULL, pin_hash BLOB NOT NULL, draft TEXT NOT NULL,
    created REAL NOT NULL, used REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS outside_version (
    slot TEXT NOT NULL REFERENCES station(slot) ON DELETE CASCADE,
    number INTEGER NOT NULL, saved REAL NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (slot, number)
);
CREATE TABLE IF NOT EXISTS session (
    token_hash TEXT PRIMARY KEY,
    slot TEXT NOT NULL REFERENCES station(slot) ON DELETE CASCADE,
    expires REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS failure (slot TEXT NOT NULL, at REAL NOT NULL);
CREATE TABLE IF NOT EXISTS station_lock (
    slot TEXT PRIMARY KEY REFERENCES station(slot) ON DELETE CASCADE, at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS id_login (
    key_hash TEXT PRIMARY KEY, slot TEXT NOT NULL, state TEXT NOT NULL, nonce TEXT NOT NULL,
    verifier TEXT NOT NULL, expires REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS id_account (
    slot TEXT PRIMARY KEY REFERENCES station(slot) ON DELETE CASCADE,
    person TEXT NOT NULL, name TEXT NOT NULL, access TEXT NOT NULL, refresh TEXT,
    access_until REAL NOT NULL, saved INTEGER
);
CREATE TABLE IF NOT EXISTS cloud_account (
    slot TEXT PRIMARY KEY, person TEXT NOT NULL, name TEXT NOT NULL, access TEXT NOT NULL,
    refresh TEXT, access_until REAL NOT NULL, base INTEGER, synced INTEGER, used REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS connection (
    slot TEXT PRIMARY KEY REFERENCES station(slot) ON DELETE CASCADE,
    address TEXT NOT NULL, relay TEXT, hub_name TEXT, client_id TEXT NOT NULL,
    status TEXT NOT NULL, places TEXT NOT NULL, key TEXT, outside_version INTEGER NOT NULL,
    message TEXT
);
CREATE TABLE IF NOT EXISTS station_model (
    slot TEXT PRIMARY KEY REFERENCES station(slot) ON DELETE CASCADE, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS model_version (
    slot TEXT NOT NULL, number INTEGER NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (slot, number),
    FOREIGN KEY (slot, number) REFERENCES outside_version(slot, number) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS manover (
    slot TEXT PRIMARY KEY REFERENCES station(slot) ON DELETE CASCADE, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS manover_version (
    slot TEXT NOT NULL, number INTEGER NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (slot, number),
    FOREIGN KEY (slot, number) REFERENCES outside_version(slot, number) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS streamdeck (
    slot TEXT PRIMARY KEY REFERENCES station(slot) ON DELETE CASCADE, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS streamdeck_version (
    slot TEXT NOT NULL, number INTEGER NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (slot, number),
    FOREIGN KEY (slot, number) REFERENCES outside_version(slot, number) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS fjarr (
    slot TEXT PRIMARY KEY REFERENCES station(slot) ON DELETE CASCADE, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS fjarr_version (
    slot TEXT NOT NULL, number INTEGER NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (slot, number),
    FOREIGN KEY (slot, number) REFERENCES outside_version(slot, number) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS dela (
    slot TEXT PRIMARY KEY REFERENCES station(slot) ON DELETE CASCADE, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rita (
    slot TEXT PRIMARY KEY REFERENCES station(slot) ON DELETE CASCADE, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cad_link (
    slot TEXT PRIMARY KEY REFERENCES station(slot) ON DELETE CASCADE, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS image_under (
    slot TEXT PRIMARY KEY REFERENCES station(slot) ON DELETE CASCADE, chosen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS interlocking (
    slot TEXT PRIMARY KEY REFERENCES station(slot) ON DELETE CASCADE,
    revision INTEGER NOT NULL, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS loconet (
    slot TEXT PRIMARY KEY REFERENCES station(slot) ON DELETE CASCADE, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS prova (
    slot TEXT PRIMARY KEY REFERENCES station(slot) ON DELETE CASCADE,
    model TEXT NOT NULL, tried INTEGER NOT NULL, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS deck (
    slot TEXT NOT NULL REFERENCES station(slot) ON DELETE CASCADE,
    serial TEXT NOT NULL, body TEXT NOT NULL, seen REAL NOT NULL,
    PRIMARY KEY (slot, serial)
);
CREATE TABLE IF NOT EXISTS deck_drift (
    slot TEXT PRIMARY KEY REFERENCES station(slot) ON DELETE CASCADE, body TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS seen (
    slot TEXT NOT NULL REFERENCES station(slot) ON DELETE CASCADE,
    place TEXT NOT NULL, body TEXT NOT NULL, heard REAL NOT NULL,
    PRIMARY KEY (slot, place)
);
"""


class NotSetUp(Exception):
    """No station yet: first start comes first."""


class AlreadySetUp(Exception):
    """The local TKL already has its station."""


class WrongPin(Exception):
    pass


class TooManyAttempts(Exception):
    """Too many wrong PINs lately; TKL waits before it tries again."""


class HasModel(Exception):
    """The station has a model: its outside is derived from it, not written as a list."""


class NoModel(Exception):
    """The station has no model: nothing at level 1–2 can be kept for it."""


class InterlockingBusy(Exception):
    """Routes are set or train numbers stand in the interlocking: the model stays as it is."""


class DrawingChanged(Exception):
    """Another editor saved, discarded or took the drawing into use."""


class PartsChanged(Exception):
    """The proposal or the model underneath Dela stationen has changed."""


class OutsideChanged(Exception):
    """The owner saw another outside, package or version when choosing the action."""


class CopyChanged(Exception):
    """A delayed request no longer belongs to the reviewed working copy in Synk."""


class PlanChanged(Exception):
    """The owner needs to review a changed station or a pending draft."""

    def __init__(self, message: str, status: int = 409) -> None:
        super().__init__(message)
        self.status = status


class WiringChanged(PlanChanged):
    """Koppla in needs the owner to check the station's wiring again."""


class Full(Exception):
    """TKL in the cloud has as many stations as it takes."""


class NotConnected(Exception):
    """TKL is not connected to a meet, or not approved yet."""


def now_utc() -> datetime:
    return datetime.now(UTC)


def _renamed_functions(value: Any, names: Mapping[str, str]) -> Any:
    """A saved setting where every "function" that has another name now has it."""
    if isinstance(value, list):
        return [_renamed_functions(v, names) for v in value]
    if not isinstance(value, dict):
        return value
    return {
        key: names.get(v, v)
        if key == "function" and isinstance(v, str)
        else _renamed_functions(v, names)
        for key, v in value.items()
    }


def body_fingerprint(body: str) -> str:
    """The fingerprint of a model as it is kept: the same as tkl.stallverk.fingerprint."""
    return hashlib.sha256(body.encode("utf-8")).hexdigest()


_CAD_IMAGE = """
CREATE TABLE cad_image (
    slot TEXT NOT NULL REFERENCES station(slot) ON DELETE CASCADE,
    module TEXT NOT NULL, version INTEGER NOT NULL, job TEXT NOT NULL, data BLOB NOT NULL,
    PRIMARY KEY (slot, module, version, job)
)
"""


def _migrate(db: sqlite3.Connection) -> None:
    """Upgrade the station under the same write lock as on first start."""
    columns = {str(row[1]) for row in db.execute("PRAGMA table_info(connection)")}
    if "preview" not in columns:
        db.execute("ALTER TABLE connection ADD COLUMN preview INTEGER NOT NULL DEFAULT 0")
    if "wanted" not in columns:
        db.execute("ALTER TABLE connection ADD COLUMN wanted TEXT NOT NULL DEFAULT '[]'")
    if "asked" not in columns:
        db.execute("ALTER TABLE connection ADD COLUMN asked REAL NOT NULL DEFAULT 0")
    keys = [row[1] for row in db.execute("PRAGMA table_info(cad_image)") if row[5]]
    if not keys:
        db.execute(_CAD_IMAGE)
    elif keys == ["slot", "module", "version"]:
        # A new photo can arrive before the next revision of its module.
        # SQLite needs a new table for the wider key. Preserve the offline JPEGs.
        db.execute("ALTER TABLE cad_image RENAME TO cad_image_before_job")
        db.execute(_CAD_IMAGE)
        db.execute(
            "INSERT INTO cad_image SELECT slot, module, version, job, data "
            "FROM cad_image_before_job"
        )
        db.execute("DROP TABLE cad_image_before_job")


def _read_fjarr(body: str) -> TklFjarrChoice | None:
    """The owner's choice as kept; one TKL can no longer read counts as none."""
    try:
        return TklFjarrChoice.model_validate_json(body)
    except ValueError:
        return None


def _wanted_json(wanted: list[station.ClientPlace]) -> str:
    return json.dumps([w.model_dump(mode="json") for w in wanted])


def _hash_pin(pin: str, salt: bytes) -> bytes:
    return hashlib.scrypt(pin.encode(), salt=salt, n=2**14, r=8, p=1, dklen=32)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def first_outside(station_id: str, name: str) -> StationOutside:
    """The list a new station starts with: two tracks and an exit on each side."""
    return StationOutside(
        station_id=station_id,
        name=name,
        tracks=[StationTrack(id="1", label="Spår 1"), StationTrack(id="2", label="Spår 2")],
        exits=[Exit(id="A", side=Side.LEFT), Exit(id="B", side=Side.RIGHT)],
    )


@dataclass(frozen=True)
class IdAccount:
    """Who is logged in with TrainMeet ID for the station, and ID's tokens. Never shown."""

    person: str
    name: str
    access: str = field(repr=False)
    refresh: str | None = field(repr=False)
    access_until: float
    saved: int | None


@dataclass(frozen=True)
class LocalCopy:
    """Local TKL saves the latest published version for the signed-in owner (H71)."""

    person: str | None
    name: str | None
    base: int | None
    local: int | None
    revision: str


@dataclass(frozen=True)
class CloudCopy:
    """One browser's open station. Drafts are local to this copy, outside its package."""

    person: str
    name: str
    locked: bool
    instance: str
    revision: str
    base: int | None
    local: int | None
    changed: bool
    drawing: bool
    parts: bool


@dataclass(frozen=True)
class CadPhoto:
    """Downloaded alongside a proposal. Persist only if the station accepts it."""

    module: str
    version: int
    job: str
    data: bytes = field(repr=False)


@dataclass(frozen=True)
class PhotoSource:
    """A consistent view of the model, its measuring images, and the saved choice."""

    link: TklCadLink | None
    model: StationModel | None
    on: bool
    sizes: dict[tuple[str, int, str], int]


@dataclass(frozen=True)
class PlanSource:
    """One view of what importing a model or returning to level 0 can replace."""

    body: str | None
    revision: str
    blocked: str | None
    legacy_first_reference: bool

    def check_revision(self, expected: str | None) -> None:
        if expected is not None and self.revision != expected:
            raise PlanChanged("Stationen har ändrats. Granska Min station och välj igen.", 412)


@dataclass(frozen=True)
class PartsSource:
    """One read of the parts and the model their sections and checks belong to."""

    model: StationModel
    draft: list[StationPart] | None
    revision: str
    releases: list[PanelFunction] | None = None
    """The draft's local releases; None when the draft leaves the model's as they are."""

    @classmethod
    def of(cls, slot: str, model: StationModel, draft: TklDelaEdit | None) -> PartsSource:
        # [] is a proposal to remove all parts. Keep the order of the switches
        # in a street, even when two position dictionaries compare equal.
        body = draft.model_dump_json() if draft is not None else None
        revision = body_fingerprint(json.dumps([slot, fingerprint(model), body]))
        if draft is None:
            return cls(model, None, revision)
        return cls(model, list(draft.parts), revision, draft.releases)


@dataclass(frozen=True)
class DrawingSource:
    """Everything the station owner saw before an edit in Rita (one SQLite read)."""

    station_id: str
    name: str
    model: StationModel | None
    draft: TklDrawing | None
    in_use: TklCadLink | None
    pending: TklCadLink | None
    revision: str


@dataclass(frozen=True)
class DeckSource:
    """The stored inputs to a deck's revision, read together for each key and each wait."""

    interlocking: int | None
    heard: tuple[tuple[str, float | None], ...]
    drift: dict[str, object]
    locked: bool
    deviations: str


@dataclass(frozen=True)
class Connection:
    address: str
    relay: str | None
    hub_name: str | None
    client_id: str
    status: station.ApprovalStatus
    places: list[str]
    outside_version: int
    message: str | None
    key: str | None = field(default=None, repr=False)
    preview: bool = False
    """A preview run in Provbanan, never a real meet (STUDIO-12)."""
    wanted: list[station.ClientPlace] = field(default_factory=list)
    """Each place TKL asked for, with the dispatcher's answer and the part it is (TRAFIK-35)."""
    asked: float = 0.0
    """When TKL last asked the hub how the approval stands, as a timestamp."""


class TklStore:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._ready = False
        self._lock = Lock()

    @contextmanager
    def _transaction(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            if not self._ready:
                self.path.parent.mkdir(parents=True, exist_ok=True)
                with closing(sqlite3.connect(self.path)) as db:
                    db.executescript(_SCHEMA)
                    # Read and changed under the write lock: two processes on a new file never
                    # add the same column.
                    db.execute("BEGIN IMMEDIATE")
                    _migrate(db)
                    db.commit()
                self.path.chmod(0o600)
                self._ready = True
            with closing(sqlite3.connect(self.path)) as db, db:
                db.execute("PRAGMA foreign_keys=ON")
                db.execute("BEGIN IMMEDIATE")
                yield db

    # --- The station and the PIN ------------------------------------------------------------

    def station_of(self, slot: str | None) -> TklStation | None:
        if not slot:
            return None
        with self._transaction() as db:
            return self._station(db, slot)

    def _station(self, db: sqlite3.Connection, slot: str) -> TklStation | None:
        row = db.execute(
            "SELECT station_id, name, level FROM station WHERE slot=?", (slot,)
        ).fetchone()
        if row is None:
            return None
        return TklStation(station_id=row[0], name=row[1], level=row[2], tried=self._tried(db, slot))

    def set_up(self, slot: str, station_id: str, name: str, pin: str) -> str:
        """Första start: the station and the PIN. Returns a session for the one who did it."""
        name = " ".join(name.split())
        if not PIN_PATTERN.fullmatch(pin):
            raise WrongPin()
        salt = token_bytes(16)
        now = now_utc()
        draft = first_outside(station_id, name)
        with self._transaction() as db:
            if db.execute("SELECT 1 FROM station WHERE slot=?", (slot,)).fetchone():
                raise AlreadySetUp()
            db.execute("DELETE FROM station WHERE used<?", ((now - SLOT_LIFETIME).timestamp(),))
            if db.execute("SELECT count(*) FROM station").fetchone()[0] >= MAX_SLOTS:
                raise Full()
            db.execute(
                "INSERT INTO station VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)",
                (
                    slot,
                    station_id,
                    name,
                    salt,
                    _hash_pin(pin, salt),
                    draft.model_dump_json(),
                    now.timestamp(),
                    now.timestamp(),
                ),
            )
            return self._new_session(db, slot)

    def unlock(self, slot: str, pin: str) -> str:
        """The PIN opens TKL: a session for this browser, and the station's lock is gone (SD30)."""
        with self._transaction() as db:
            right = self._pin_right(db, slot, pin)
            if right:
                db.execute("DELETE FROM station_lock WHERE slot=?", (slot,))
            token = self._new_session(db, slot) if right else ""
        if not right:
            raise WrongPin()
        return token

    def lock_station(self, slot: str, *, refused: tuple[str, str] | None = None) -> None:
        """Lås, in TKL or on a deck (Fika, SD30): TKL is locked for the whole station. Every
        session ends, every deck shows only the clock, and only the PIN opens it again. The
        lock is kept over a restart. In the cloud, a refusal from Synk applies only to
        the very login (person and access token) that made the call."""
        with self._transaction() as db:
            if refused is not None:
                current = db.execute(
                    "SELECT 1 FROM cloud_account WHERE slot=? AND person=? AND access=?",
                    (slot, *refused),
                ).fetchone()
                if current is None:
                    return
            if db.execute("SELECT 1 FROM station WHERE slot=?", (slot,)).fetchone() is None:
                return
            db.execute(
                "INSERT OR REPLACE INTO station_lock VALUES (?, ?)", (slot, now_utc().timestamp())
            )
            db.execute("DELETE FROM session WHERE slot=?", (slot,))

    @staticmethod
    def _station_locked(db: sqlite3.Connection, slot: str) -> bool:
        return db.execute("SELECT 1 FROM station_lock WHERE slot=?", (slot,)).fetchone() is not None

    def station_locked(self, slot: str | None) -> bool:
        if not slot:
            return False
        with self._transaction() as db:
            return self._station_locked(db, slot)

    def change_pin(self, slot: str, pin: str, new_pin: str, keep: str) -> None:
        """Byt PIN: the current one first. Every other session ends."""
        if not PIN_PATTERN.fullmatch(new_pin):
            raise WrongPin()
        with self._transaction() as db:
            right = self._pin_right(db, slot, pin)
            if right:
                salt = token_bytes(16)
                db.execute(
                    "UPDATE station SET pin_salt=?, pin_hash=? WHERE slot=?",
                    (salt, _hash_pin(new_pin, salt), slot),
                )
                db.execute(
                    "DELETE FROM session WHERE slot=? AND token_hash!=?", (slot, token_hash(keep))
                )
        if not right:
            raise WrongPin()

    def _pin_right(self, db: sqlite3.Connection, slot: str, pin: str) -> bool:
        now = now_utc()
        row = db.execute("SELECT pin_salt, pin_hash FROM station WHERE slot=?", (slot,)).fetchone()
        if row is None:
            raise NotSetUp()
        db.execute("DELETE FROM failure WHERE at<?", ((now - FAILURE_WINDOW).timestamp(),))
        failures = db.execute("SELECT count(*) FROM failure WHERE slot=?", (slot,)).fetchone()[0]
        if failures >= MAX_FAILURES:
            raise TooManyAttempts()
        salt, expected = row
        if not PIN_PATTERN.fullmatch(pin) or not hmac.compare_digest(
            _hash_pin(pin, salt), expected
        ):
            db.execute("INSERT INTO failure VALUES (?, ?)", (slot, now.timestamp()))
            return False
        return True

    def _new_session(self, db: sqlite3.Connection, slot: str) -> str:
        now = now_utc()
        db.execute("DELETE FROM session WHERE expires<=?", (now.timestamp(),))
        token = token_urlsafe(32)
        db.execute(
            "INSERT INTO session VALUES (?, ?, ?)",
            (token_hash(token), slot, (now + SESSION_LIFETIME).timestamp()),
        )
        db.execute("UPDATE station SET used=? WHERE slot=?", (now.timestamp(), slot))
        return token

    def unlocked(self, slot: str | None, session: str | None) -> bool:
        if not slot or not session or len(session) > 120:
            return False
        with self._transaction() as db:
            row = db.execute(
                "SELECT 1 FROM session WHERE token_hash=? AND slot=? AND expires>? AND NOT EXISTS "
                "(SELECT 1 FROM station_lock WHERE station_lock.slot=session.slot)",
                (token_hash(session), slot, now_utc().timestamp()),
            ).fetchone()
        return row is not None

    def lock(self, session: str | None) -> None:
        if session:
            with self._transaction() as db:
                db.execute("DELETE FROM session WHERE token_hash=?", (token_hash(session),))

    # --- Studio at level 0: the list and its versions (TKL21, TKL25) ------------------------

    def studio(self, slot: str) -> TklStudio:
        with self._transaction() as db:
            return self._studio(db, slot)

    def _studio(self, db: sqlite3.Connection, slot: str) -> TklStudio:
        row = db.execute("SELECT draft FROM station WHERE slot=?", (slot,)).fetchone()
        if row is None:
            raise NotSetUp()
        draft = StationOutside.model_validate_json(row[0])
        versions = db.execute(
            "SELECT number, saved, body FROM outside_version WHERE slot=? ORDER BY number DESC",
            (slot,),
        ).fetchall()
        latest = StationOutside.model_validate_json(versions[0][2]) if versions else None
        model = self._model(db, slot)
        latest_model = self._model_of(db, slot, versions[0][0]) if versions else None
        manover = self._manover(db, slot)
        latest_manover = self._manover_of(db, slot, versions[0][0]) if versions else None
        deck = self._streamdeck(db, slot)
        latest_deck = self._streamdeck_of(db, slot, versions[0][0]) if versions else None
        fjarr = self._fjarr(db, slot)
        latest_fjarr = self._fjarr_of(db, slot, versions[0][0]) if versions else None
        # A model, its panel settings and the two consoles can change even
        # when the tracks and exits look the same. A new version also ends
        # the previous review. Pending drawings are not part of this package.
        revision = body_fingerprint(
            json.dumps(
                [slot, row[0], model, manover, deck, fjarr, versions[0][:2] if versions else None]
            )
        )
        return TklStudio(
            draft=draft,
            revision=revision,
            versions=[
                OutsideVersion(number=number, saved=datetime.fromtimestamp(saved, UTC))
                for number, saved, _ in versions
            ],
            changed=latest != draft
            or latest_model != model
            or latest_manover != manover
            or latest_deck != deck
            or latest_fjarr != fjarr,
            station_model=model is not None,
        )

    @staticmethod
    def _model(db: sqlite3.Connection, slot: str) -> str | None:
        row = db.execute("SELECT body FROM station_model WHERE slot=?", (slot,)).fetchone()
        return None if row is None else str(row[0])

    @staticmethod
    def _model_of(db: sqlite3.Connection, slot: str, number: int) -> str | None:
        row = db.execute(
            "SELECT body FROM model_version WHERE slot=? AND number=?", (slot, number)
        ).fetchone()
        return None if row is None else str(row[0])

    @staticmethod
    def _manover(db: sqlite3.Connection, slot: str) -> str | None:
        row = db.execute("SELECT body FROM manover WHERE slot=?", (slot,)).fetchone()
        return None if row is None else str(row[0])

    @staticmethod
    def _manover_of(db: sqlite3.Connection, slot: str, number: int) -> str | None:
        row = db.execute(
            "SELECT body FROM manover_version WHERE slot=? AND number=?", (slot, number)
        ).fetchone()
        return None if row is None else str(row[0])

    @staticmethod
    def _streamdeck(db: sqlite3.Connection, slot: str) -> str | None:
        row = db.execute("SELECT body FROM streamdeck WHERE slot=?", (slot,)).fetchone()
        return None if row is None else str(row[0])

    @staticmethod
    def _streamdeck_of(db: sqlite3.Connection, slot: str, number: int) -> str | None:
        row = db.execute(
            "SELECT body FROM streamdeck_version WHERE slot=? AND number=?", (slot, number)
        ).fetchone()
        return None if row is None else str(row[0])

    @staticmethod
    def _fjarr(db: sqlite3.Connection, slot: str) -> str | None:
        row = db.execute("SELECT body FROM fjarr WHERE slot=?", (slot,)).fetchone()
        return None if row is None else str(row[0])

    @staticmethod
    def _fjarr_of(db: sqlite3.Connection, slot: str, number: int) -> str | None:
        row = db.execute(
            "SELECT body FROM fjarr_version WHERE slot=? AND number=?", (slot, number)
        ).fetchone()
        return None if row is None else str(row[0])

    def _outside(
        self, db: sqlite3.Connection, slot: str, model: StationModel, station_id: str, name: str
    ) -> StationOutside:
        """The outside derived from the model, with the owner's remote control (#36 del b)."""
        body = self._fjarr(db, slot)
        settings = None if body is None else _read_fjarr(body)
        remote = remote_of(plant_of(model), settings)
        return outside_of(model, station_id, name, remote=remote)

    # --- The station's model (#83): kept with the station, versioned with the outside ------

    def station_model(self, slot: str) -> StationModel | None:
        with self._transaction() as db:
            body = self._model(db, slot)
        return None if body is None else StationModel.model_validate_json(body)

    def plan_source(self, slot: str) -> PlanSource:
        with self._transaction() as db:
            return self._plan_source(db, slot)

    def _plan_source(self, db: sqlite3.Connection, slot: str) -> PlanSource:
        # Removing the model also removes the owner's settings. A changed
        # level-0 list counts even though there is no model to compare yet.
        row = db.execute("SELECT draft FROM station WHERE slot=?", (slot,)).fetchone()
        if row is None:
            raise NotSetUp()
        body = self._model(db, slot)
        draft = self._draft(db, slot)
        parts = self._dela_draft(db, slot)
        active, pending = self._cad_links(db, slot)
        included = [
            slot,
            row[0],
            body,
            self._manover(db, slot),
            self._streamdeck(db, slot),
            self._fjarr(db, slot),
            draft.model_dump_json() if draft else None,
            parts.model_dump_json() if parts is not None else None,
            *(
                link.model_dump_json(exclude={"registered"}) if link else None
                for link in (active, pending)
            ),
        ]
        blocked = None
        if parts is not None:
            blocked = (
                "Det finns ett utkast i Dela stationen. Granska och använd eller släng det där."
            )
        elif draft is not None or pending is not None:
            blocked = "Det finns ett utkast i Rita. Granska och använd eller släng det där."
        return PlanSource(
            body,
            body_fingerprint(json.dumps(included)),
            blocked,
            legacy_first_reference=body is None and parts is None and pending is None,
        )

    def wiring_model(self, slot: str, expected: str | None = None) -> StationModel:
        """Check before a learning order as well as when saving the answer."""
        with self._transaction() as db:
            return self._wiring_model(db, slot, expected)

    def _wiring_model(
        self, db: sqlite3.Connection, slot: str, expected: str | None
    ) -> StationModel:
        body = self._model(db, slot)
        if body is None:
            raise NoModel()
        model = StationModel.model_validate_json(body)
        if expected is not None and fingerprint(model) != expected:
            raise WiringChanged(
                "Stationen har ändrats. Granska den nya kopplingen och försök igen.", 412
            )
        if self._draft(db, slot) is not None or self._cad_links(db, slot)[1] is not None:
            raise WiringChanged(
                "Det finns ett utkast i Rita. Granska och använd eller släng utkastet där "
                "innan du ändrar kopplingen."
            )
        return model

    def save_model(
        self,
        slot: str,
        model: StationModel,
        *,
        expected_drawing: TklDrawing | None = None,
        expected_revision: str | None = None,
        expected_plan: str | None = None,
        wiring_from: StationModel | None = None,
    ) -> StationModel:
        """The station's model, with the station's own id and name, and the outside derived
        from it as the draft (STD-08). The station's level follows the model: 1, 2, or 3 once
        the owner has turned it on in Koppla in (#85). The model must give an outside
        (tkl.standard.checks), else OutsideError."""
        with self._transaction() as db:
            if wiring_from is not None:
                # Another window can replace the model or save a draft between
                # reading it and entering this write transaction.
                self._wiring_model(db, slot, fingerprint(wiring_from))
            elif expected_revision is not None:
                source = self._current_drawing(db, slot, expected_revision)
                if self._dela_draft(db, slot) is not None:
                    raise PlanChanged(
                        "Det finns ett utkast i Dela stationen. Granska och använd eller släng "
                        "det där innan du använder ritningen."
                    )
                if source.pending is not None:
                    self._save_cad_links(db, slot, source.pending, None)
            else:
                if expected_plan is not None:
                    self._plan_source(db, slot).check_revision(expected_plan)
                if expected_drawing is not None:
                    self._check_drawing(db, slot, expected_drawing)
                # Importing a model discards Rita's draft and its pending link together.
                active, pending = self._cad_links(db, slot)
                if pending is not None:
                    self._save_cad_links(db, slot, active, None)
            row = db.execute(
                "SELECT station_id, name FROM station WHERE slot=?", (slot,)
            ).fetchone()
            if row is None:
                raise NotSetUp()
            kept = model.model_copy(update={"station_id": row[0], "name": row[1]})
            draft = self._outside(db, slot, kept, row[0], row[1])
            self._new_interlocking(db, slot, kept)
            db.execute("INSERT OR REPLACE INTO station_model VALUES (?, ?)", (slot, to_json(kept)))
            if wiring_from is None:
                db.execute("DELETE FROM rita WHERE slot=?", (slot,))
                db.execute("DELETE FROM dela WHERE slot=?", (slot,))
            db.execute(
                "UPDATE station SET level=?, draft=? WHERE slot=?",
                (kept.level, draft.model_dump_json(), slot),
            )
        return kept

    def forget_model(self, slot: str, *, expected_plan: str | None = None) -> None:
        """Back to level 0: the last outside, derived from the model, is the list again. The
        Manöver settings and the Stream Deck deviations go with the model; the versions keep
        theirs."""
        with self._transaction() as db:
            if expected_plan is not None:
                self._plan_source(db, slot).check_revision(expected_plan)
            self._new_interlocking(db, slot, None)
            db.execute("DELETE FROM station_model WHERE slot=?", (slot,))
            db.execute("DELETE FROM rita WHERE slot=?", (slot,))
            db.execute("DELETE FROM dela WHERE slot=?", (slot,))
            db.execute("DELETE FROM manover WHERE slot=?", (slot,))
            db.execute("DELETE FROM streamdeck WHERE slot=?", (slot,))
            db.execute("DELETE FROM fjarr WHERE slot=?", (slot,))
            db.execute("DELETE FROM cad_link WHERE slot=?", (slot,))
            db.execute("DELETE FROM cad_image WHERE slot=?", (slot,))
            db.execute("UPDATE station SET level=0 WHERE slot=?", (slot,))

    # --- Rita (#85): the drawing, kept as a draft until it is taken into use ----------------

    def drawing(self, slot: str) -> TklDrawing | None:
        """The owner's draft, if there is one. A draft TKL can no longer read is dropped."""
        with self._transaction() as db:
            return self._draft(db, slot)

    @staticmethod
    def _draft(db: sqlite3.Connection, slot: str) -> TklDrawing | None:
        row = db.execute("SELECT body FROM rita WHERE slot=?", (slot,)).fetchone()
        if row is None:
            return None
        try:
            return TklDrawing.model_validate_json(row[0])
        except ValueError:
            db.execute("DELETE FROM rita WHERE slot=?", (slot,))
            return None

    def drawing_source(self, slot: str) -> DrawingSource:
        with self._transaction() as db:
            return self._current_drawing(db, slot)

    def _current_drawing(
        self, db: sqlite3.Connection, slot: str, expected: str | None = None
    ) -> DrawingSource:
        """Check inside the same transaction that writes. A draft can be absent
        both before and after the other screen replaced the station model."""
        row = db.execute("SELECT station_id, name FROM station WHERE slot=?", (slot,)).fetchone()
        if row is None:
            raise NotSetUp()
        body = self._model(db, slot)
        draft = self._draft(db, slot)
        in_use, pending = self._cad_links(db, slot)
        # A retry reporting the use to CAD may change registered without changing
        # the drawing. A new measurement photo can have the same source revision.
        links = [
            link.model_dump_json(exclude={"registered"}) if link else None
            for link in (in_use, pending)
        ]
        revision = body_fingerprint(
            json.dumps([slot, *row, body, draft.model_dump_json() if draft else None, links])
        )
        if expected is not None and revision != expected:
            raise DrawingChanged()
        return DrawingSource(
            row[0],
            row[1],
            StationModel.model_validate_json(body) if body else None,
            draft,
            in_use,
            pending,
            revision,
        )

    @staticmethod
    def _check_drawing(db: sqlite3.Connection, slot: str, expected: TklDrawing | None) -> None:
        """Compare inside the write transaction, including a draft saved before TKL94."""
        row = db.execute("SELECT body FROM rita WHERE slot=?", (slot,)).fetchone()
        actual = TklDrawing.model_validate_json(row[0]) if row is not None else None
        if actual != expected:
            raise DrawingChanged()

    def save_drawing(
        self,
        slot: str,
        drawing: TklDrawing | None,
        *,
        previous: TklDrawing | None = None,
        expected_revision: str | None = None,
        links: tuple[TklCadLink | None, TklCadLink | None] | None = None,
        photos: Sequence[CadPhoto] = (),
    ) -> str:
        with self._transaction() as db:
            source = self._current_drawing(db, slot, expected_revision)
            if expected_revision is None and source.draft != previous:
                raise DrawingChanged()
            if drawing is None:
                db.execute("DELETE FROM rita WHERE slot=?", (slot,))
            else:
                db.execute(
                    "INSERT OR REPLACE INTO rita VALUES (?, ?)", (slot, drawing.model_dump_json())
                )
            if links is not None:
                active, pending = links
                db.executemany(
                    "INSERT OR REPLACE INTO cad_image VALUES (?, ?, ?, ?, ?)",
                    ((slot, p.module, p.version, p.job, p.data) for p in photos),
                )
                if (
                    source.in_use
                    and source.in_use.registered
                    and active
                    and source.in_use == active.model_copy(update={"registered": True})
                ):
                    active = source.in_use
                self._save_cad_links(db, slot, active, pending)
            elif drawing is None and source.pending is not None:
                self._save_cad_links(db, slot, source.in_use, None)
            return self._current_drawing(db, slot).revision

    def forget_drawing(self, slot: str, *, expected_revision: str | None = None) -> None:
        with self._transaction() as db:
            source = self._current_drawing(db, slot, expected_revision)
            db.execute("DELETE FROM rita WHERE slot=?", (slot,))
            if source.pending is not None:
                self._save_cad_links(db, slot, source.in_use, None)

    # --- Från CAD (#89 del d2): the assembly or module the track plan comes from -----------

    def cad_links(self, slot: str) -> tuple[TklCadLink | None, TklCadLink | None]:
        """The link the station's model is from, and the one Rita's draft is from."""
        with self._transaction() as db:
            return self._cad_links(db, slot)

    @staticmethod
    def _cad_links(
        db: sqlite3.Connection, slot: str
    ) -> tuple[TklCadLink | None, TklCadLink | None]:
        row = db.execute("SELECT body FROM cad_link WHERE slot=?", (slot,)).fetchone()
        if row is None:
            return None, None
        try:
            found = json.loads(row[0])
            in_use, pending = found.get("in_use"), found.get("pending")
            return (
                TklCadLink.model_validate(in_use) if in_use else None,
                TklCadLink.model_validate(pending) if pending else None,
            )
        except (ValueError, AttributeError):
            return None, None

    def save_cad_links(
        self, slot: str, in_use: TklCadLink | None, pending: TklCadLink | None
    ) -> None:
        with self._transaction() as db:
            self._save_cad_links(db, slot, in_use, pending)

    def confirm_cad_use(self, slot: str, link: TklCadLink) -> None:
        """A delayed CAD receipt belongs to this link, never to a later proposal."""
        if link.registered:
            with self._transaction() as db:
                active, pending = self._cad_links(db, slot)
                if active and active.model_copy(update={"registered": True}) == link:
                    self._save_cad_links(db, slot, link, pending)

    @staticmethod
    def _save_cad_links(
        db: sqlite3.Connection, slot: str, in_use: TklCadLink | None, pending: TklCadLink | None
    ) -> None:
        body = json.dumps(
            {
                "in_use": in_use.model_dump(mode="json") if in_use else None,
                "pending": pending.model_dump(mode="json") if pending else None,
            }
        )
        used = {
            (str(image.module), image.version, str(image.job))
            for link in (in_use, pending)
            if link is not None
            for image in link.images
        }
        if db.execute("SELECT 1 FROM station WHERE slot=?", (slot,)).fetchone() is None:
            raise NotSetUp()
        db.execute("INSERT OR REPLACE INTO cad_link VALUES (?, ?)", (slot, body))
        # The measuring images go with the last link that shows them.
        kept = db.execute("SELECT module, version, job FROM cad_image WHERE slot=?", (slot,))
        for module, version, job in kept.fetchall():
            if (module, version, job) not in used:
                db.execute(
                    "DELETE FROM cad_image WHERE slot=? AND module=? AND version=? AND job=?",
                    (slot, module, version, job),
                )

    # --- Mätbilden under i Foto (#89 del d4): the images kept with the station --------------

    def cad_images(self, slot: str) -> dict[tuple[str, int, str], int]:
        """Size of each photo retained for the model or Rita's draft."""
        with self._transaction() as db:
            return self._cad_images(db, slot)

    @staticmethod
    def _cad_images(db: sqlite3.Connection, slot: str) -> dict[tuple[str, int, str], int]:
        rows = db.execute(
            "SELECT module, version, job, length(data) FROM cad_image WHERE slot=?", (slot,)
        ).fetchall()
        return {(r[0], int(r[1]), r[2]): int(r[3]) for r in rows}

    def cad_image(
        self, slot: str, module: str, version: int, job: str | None = None
    ) -> bytes | None:
        """Foto shows the station's current image. Never substitute another
        job for the one in a cacheable URL, even while a proposal is pending."""
        with self._transaction() as db:
            active, _ = self._cad_links(db, slot)
            if active is None:
                return None
            current = next(
                (
                    str(i.job)
                    for i in active.images
                    if str(i.module) == module and i.version == version
                ),
                None,
            )
            if current is None or (job is not None and job != current):
                return None
            row = db.execute(
                "SELECT data FROM cad_image WHERE slot=? AND module=? AND version=? AND job=?",
                (slot, module, version, current),
            ).fetchone()
        return None if row is None else bytes(row[0])

    def photo_source(self, slot: str) -> PhotoSource:
        """Only describe the images that belong to this model, even during a new import."""
        with self._transaction() as db:
            row = db.execute("SELECT chosen FROM image_under WHERE slot=?", (slot,)).fetchone()
            active, _ = self._cad_links(db, slot)
            body = self._model(db, slot)
            sizes = self._cad_images(db, slot)
        model = None if body is None else StationModel.model_validate_json(body)
        return PhotoSource(active, model, row is not None and bool(row[0]), sizes)

    def choose_image_under(self, slot: str, on: bool) -> None:
        with self._transaction() as db:
            if db.execute("SELECT 1 FROM station WHERE slot=?", (slot,)).fetchone() is None:
                raise NotSetUp()
            db.execute("INSERT OR REPLACE INTO image_under VALUES (?, ?)", (slot, int(on)))

    # --- Dela stationen (#87 del b): the parts, kept as a draft until Använd ----------------

    @staticmethod
    def _dela_draft(db: sqlite3.Connection, slot: str) -> TklDelaEdit | None:
        row = db.execute("SELECT body FROM dela WHERE slot=?", (slot,)).fetchone()
        if row is None:
            return None
        try:
            return TklDelaEdit.model_validate_json(row[0])
        except ValueError:
            # Drop only the unreadable draft we just saw, under the same lock.
            db.execute("DELETE FROM dela WHERE slot=?", (slot,))
            return None

    def parts_draft(self, slot: str) -> list[StationPart] | None:
        with self._transaction() as db:
            draft = self._dela_draft(db, slot)
        return None if draft is None else list(draft.parts)

    def _current_parts(
        self, db: sqlite3.Connection, slot: str, expected: str | None
    ) -> PartsSource:
        body = self._model(db, slot)
        if body is None:
            if expected is not None:
                raise PartsChanged()
            raise NoModel()
        model = StationModel.model_validate_json(body)
        source = PartsSource.of(slot, model, self._dela_draft(db, slot))
        if expected is not None and source.revision != expected:
            raise PartsChanged()
        return source

    def parts_source(self, slot: str, expected: str | None = None) -> PartsSource:
        with self._transaction() as db:
            return self._current_parts(db, slot, expected)

    def save_parts_draft(
        self,
        slot: str,
        parts: list[StationPart] | None,
        *,
        releases: list[PanelFunction] | None = None,
        expected_revision: str | None = None,
    ) -> PartsSource:
        """Return the snapshot of this write, even if somebody else saves before the reply."""
        with self._transaction() as db:
            source = self._current_parts(db, slot, expected_revision)
            draft = None if parts is None else TklDelaEdit(parts=parts, releases=releases)
            if draft is None:
                db.execute("DELETE FROM dela WHERE slot=?", (slot,))
            else:
                body = draft.model_dump_json()
                db.execute("INSERT OR REPLACE INTO dela VALUES (?, ?)", (slot, body))
            return PartsSource.of(slot, source.model, draft)

    def save_parts(self, slot: str, *, expected_revision: str) -> PartsSource:
        """Använd: the parts become the model's, which gives the interlocking its model and the
        outside its parts, never under set routes or train numbers (InterlockingBusy). So do the
        local releases, when the draft has them. Rita's draft gets the same; the parts' draft is
        gone."""
        with self._transaction() as db:
            source = self._current_parts(db, slot, expected_revision)
            parts = source.draft
            if parts is None:
                return source
            row = db.execute(
                "SELECT station_id, name FROM station WHERE slot=?", (slot,)
            ).fetchone()
            if row is None:
                raise NotSetUp()
            releases = source.releases

            def with_draft(model: StationModel) -> StationModel:
                made = model.model_copy(update={"parts": parts})
                return made if releases is None else with_releases(made, releases)

            kept = with_draft(source.model)
            if releases is not None:
                self._rename_functions(db, slot, renamed(source.model, releases))
            draft = self._outside(db, slot, kept, row[0], row[1])
            self._new_interlocking(db, slot, kept)
            db.execute("INSERT OR REPLACE INTO station_model VALUES (?, ?)", (slot, to_json(kept)))
            db.execute("UPDATE station SET draft=? WHERE slot=?", (draft.model_dump_json(), slot))
            db.execute("DELETE FROM dela WHERE slot=?", (slot,))
            drawn = db.execute("SELECT body FROM rita WHERE slot=?", (slot,)).fetchone()
            if drawn is not None:
                try:
                    drawing = TklDrawing.model_validate_json(drawn[0])
                except ValueError:
                    drawing = None
                if drawing is not None:
                    model = with_draft(drawing.model)
                    db.execute(
                        "UPDATE rita SET body=? WHERE slot=?",
                        (drawing.model_copy(update={"model": model}).model_dump_json(), slot),
                    )
            return PartsSource.of(slot, kept, None)

    @staticmethod
    def _rename_functions(db: sqlite3.Connection, slot: str, names: Mapping[str, str]) -> None:
        """Fjärrstyrning and Stream Deck point at a panel function by its name."""
        if not names:
            return
        for table in ("fjarr", "streamdeck"):
            row = db.execute(f"SELECT body FROM {table} WHERE slot=?", (slot,)).fetchone()
            if row is None:
                continue
            body = json.dumps(_renamed_functions(json.loads(row[0]), names), ensure_ascii=False)
            db.execute(f"UPDATE {table} SET body=? WHERE slot=?", (body, slot))

    def model_fingerprint(self, slot: str) -> str | None:
        """The fingerprint of the station's model as it is kept: what Prova's results belong to."""
        with self._transaction() as db:
            body = self._model(db, slot)
        return None if body is None else body_fingerprint(body)

    # --- Studio's Prova (#85 del c): the results, for one model -----------------------------

    def _tried(self, db: sqlite3.Connection, slot: str) -> bool:
        body = self._model(db, slot)
        row = db.execute("SELECT model, tried FROM prova WHERE slot=?", (slot,)).fetchone()
        return (
            body is not None
            and row is not None
            and bool(row[1])
            and str(row[0]) == body_fingerprint(body)
        )

    def prova(self, slot: str) -> tuple[str, str] | None:
        """Prova's kept results: the fingerprint of the model they tried, and their body."""
        with self._transaction() as db:
            row = db.execute("SELECT model, body FROM prova WHERE slot=?", (slot,)).fetchone()
        return None if row is None else (str(row[0]), str(row[1]))

    def save_prova(self, slot: str, model: str, tried: bool, body: str) -> None:
        with self._transaction() as db:
            # A background test or a late reply from the previous model must
            # not overwrite a result saved for the new station model.
            current = self._model(db, slot)
            if current is None or body_fingerprint(current) != model:
                return
            db.execute(
                "INSERT OR REPLACE INTO prova VALUES (?, ?, ?, ?)", (slot, model, int(tried), body)
            )

    # --- Manöver (STV-46): the owner's settings, with the model ------------------------------

    def manover(self, slot: str) -> TklManover:
        """The station's Manöver settings as the owner left them; the defaults when none."""
        with self._transaction() as db:
            body = self._manover(db, slot)
        return TklManover() if body is None else TklManover.model_validate_json(body)

    def save_manover(self, slot: str, settings: TklManover) -> TklManover:
        """Kept with the station's model, as it is: the caller has checked it against the
        panel. The defaults are not stored, and the same settings are always the same text, so
        that only a real change counts as one since the latest version."""
        with self._transaction() as db:
            if self._model(db, slot) is None:
                raise NoModel()
            if settings == TklManover():
                db.execute("DELETE FROM manover WHERE slot=?", (slot,))
            else:
                body = settings.model_dump(mode="json", exclude_defaults=True)
                db.execute(
                    "INSERT OR REPLACE INTO manover VALUES (?, ?)",
                    (slot, json.dumps(body, ensure_ascii=False, sort_keys=True)),
                )
        return settings

    def manover_of_version(self, slot: str, number: int) -> TklManover | None:
        """The Manöver settings a version of the outside holds, if the owner had any."""
        with self._transaction() as db:
            body = self._manover_of(db, slot, number)
        return None if body is None else TklManover.model_validate_json(body)

    # --- Stream Deck in Studio (#86 del c): the owner's deviations, with the model --------

    def deck_deviations(self, slot: str) -> TklDeckDeviations:
        """The owner's deviations per size (SD40); none when the owner has changed nothing. A
        body TKL can no longer read is none too."""
        with self._transaction() as db:
            body = self._streamdeck(db, slot)
        if body is None:
            return TklDeckDeviations()
        try:
            return TklDeckDeviations.model_validate_json(body)
        except ValueError:
            return TklDeckDeviations()

    def save_deck_deviations(self, slot: str, kept: TklDeckDeviations) -> TklDeckDeviations:
        """Kept with the station's model, as Manöver's settings: the caller has checked them
        (SD43). None at all is not stored, and the same deviations are always the same text, so
        that only a real change counts as one since the latest version."""
        sizes = {size: found for size, found in kept.sizes.items() if found}
        # The shunter's decks (#87 del d): per part and size, kept the same way.
        parts = {
            part: mine
            for part, by_size in kept.parts.items()
            if (mine := {size: found for size, found in by_size.items() if found})
        }
        remote = {size: found for size, found in kept.remote.items() if found}
        made = TklDeckDeviations(sizes=sizes, parts=parts, remote=remote)
        with self._transaction() as db:
            has_model = self._model(db, slot) is not None
            # A station's deviations need its model. A remote interlocking has none, and keeps
            # only the fjärrdeck's changes, on this computer (#36, SD40).
            if not has_model and (sizes or parts):
                raise NoModel()
            if not sizes and not parts and not remote:
                if not has_model and self._streamdeck(db, slot) is None:
                    raise NoModel()
                db.execute("DELETE FROM streamdeck WHERE slot=?", (slot,))
            else:
                body = made.model_dump(mode="json", exclude_defaults=True)
                db.execute(
                    "INSERT OR REPLACE INTO streamdeck VALUES (?, ?)",
                    (slot, json.dumps(body, ensure_ascii=False, sort_keys=True)),
                )
        return made

    def deck_deviations_of_version(self, slot: str, number: int) -> TklDeckDeviations | None:
        """The deviations a version of the outside holds, if the owner had any."""
        with self._transaction() as db:
            body = self._streamdeck_of(db, slot, number)
        return None if body is None else TklDeckDeviations.model_validate_json(body)

    # --- Fjärrstyrning in Studio (#36 del b): the owner's choice, with the model -------------

    def fjarr(self, slot: str) -> TklFjarrChoice | None:
        """The owner's choice of remote control; None before the owner has chosen."""
        with self._transaction() as db:
            body = self._fjarr(db, slot)
        return None if body is None else _read_fjarr(body)

    def save_fjarr(self, slot: str, settings: TklFjarrChoice) -> TklStudio:
        """Kept with the station's model, as Manöver's settings: the caller has checked it. The
        outside is derived again with it, so that the catalogue goes with the next version."""
        with self._transaction() as db:
            row = db.execute(
                "SELECT station_id, name FROM station WHERE slot=?", (slot,)
            ).fetchone()
            body = self._model(db, slot)
            if row is None:
                raise NotSetUp()
            if body is None:
                raise NoModel()
            kept = settings.model_dump(mode="json", exclude_defaults=True)
            db.execute(
                "INSERT OR REPLACE INTO fjarr VALUES (?, ?)",
                (slot, json.dumps(kept, ensure_ascii=False, sort_keys=True)),
            )
            model = StationModel.model_validate_json(body)
            draft = self._outside(db, slot, model, row[0], row[1])
            db.execute("UPDATE station SET draft=? WHERE slot=?", (draft.model_dump_json(), slot))
            return self._studio(db, slot)

    def fjarr_of_version(self, slot: str, number: int) -> TklFjarrChoice | None:
        """The choice a version of the outside holds, if the owner had made one."""
        with self._transaction() as db:
            body = self._fjarr_of(db, slot, number)
        return None if body is None else _read_fjarr(body)

    def outside_of_version(self, slot: str, number: int) -> StationOutside | None:
        """A version of the outside, as it went to the meet with the connection."""
        with self._transaction() as db:
            row = db.execute(
                "SELECT body FROM outside_version WHERE slot=? AND number=?", (slot, number)
            ).fetchone()
        return None if row is None else StationOutside.model_validate_json(row[0])

    # --- The interlocking's state (#84) -----------------------------------------------------

    @staticmethod
    def _interlocking(db: sqlite3.Connection, slot: str) -> tuple[int, str | None]:
        row = db.execute("SELECT revision, body FROM interlocking WHERE slot=?", (slot,)).fetchone()
        return (0, None) if row is None else (int(row[0]), str(row[1]))

    def _new_interlocking(
        self, db: sqlite3.Connection, slot: str, model: StationModel | None
    ) -> None:
        """A new model, or none: the interlocking starts over, but never under set routes or
        train numbers (InterlockingBusy). The same model again changes nothing."""
        revision, body = self._interlocking(db, slot)
        if body is None:
            return
        try:
            saved: TklInterlocking | None = TklInterlocking.model_validate_json(body)
        except ValueError:
            saved = None
        if saved is not None and model is not None and saved.model == fingerprint(model):
            return
        if saved is None or saved.routes or saved.trains:
            raise InterlockingBusy()
        if model is None:
            db.execute("DELETE FROM interlocking WHERE slot=?", (slot,))
            return
        fresh = Interlocking(plant_of(model))
        fresh.revision = revision + 1
        db.execute(
            "UPDATE interlocking SET revision=?, body=? WHERE slot=?",
            (fresh.revision, fresh.view().model_dump_json(), slot),
        )

    def interlocking(self, slot: str) -> tuple[StationModel | None, int, str | None]:
        """The station's model, and the interlocking's revision and saved state, if any."""
        with self._transaction() as db:
            body = self._model(db, slot)
            revision, state = self._interlocking(db, slot)
        model = None if body is None else StationModel.model_validate_json(body)
        return model, revision, state

    @staticmethod
    def _interlocking_revision(db: sqlite3.Connection, slot: str) -> int | None:
        """None without a model, zero before the first change. Don't load either body."""
        row = db.execute(
            "SELECT coalesce(i.revision, 0) FROM station_model m "
            "LEFT JOIN interlocking i ON i.slot=m.slot WHERE m.slot=?",
            (slot,),
        ).fetchone()
        return None if row is None else int(row[0])

    def interlocking_revision(self, slot: str) -> int | None:
        with self._transaction() as db:
            return self._interlocking_revision(db, slot)

    def change_interlocking(
        self,
        slot: str,
        change: Callable[[StationModel | None, int, str | None], tuple[TklInterlocking | None, T]],
    ) -> T:
        """One change to the interlocking, in one transaction: `change` gets the model, the
        revision and the saved state, and gives the new state to keep, or None to keep it as
        it was, and what to answer."""
        with self._transaction() as db:
            body = self._model(db, slot)
            model = None if body is None else StationModel.model_validate_json(body)
            revision, state = self._interlocking(db, slot)
            kept, answer = change(model, revision, state)
            if kept is not None:
                db.execute(
                    "INSERT OR REPLACE INTO interlocking VALUES (?, ?, ?)",
                    (slot, kept.revision, kept.model_dump_json()),
                )
        return answer

    # --- LocoNet (#85): how TKL reached it, and the cards ------------------------------------

    def loconet(self, slot: str) -> dict[str, object]:
        """The LocoNet settings as last kept: empty when none."""
        with self._transaction() as db:
            row = db.execute("SELECT body FROM loconet WHERE slot=?", (slot,)).fetchone()
        if row is None:
            return {}
        found = json.loads(row[0])
        return found if isinstance(found, dict) else {}

    def save_loconet(self, slot: str, settings: dict[str, object]) -> None:
        with self._transaction() as db:
            db.execute(
                "INSERT OR REPLACE INTO loconet VALUES (?, ?)",
                (slot, json.dumps(settings, ensure_ascii=False, sort_keys=True)),
            )

    def save_draft(
        self, slot: str, outside: StationOutside, *, expected: str | None = None
    ) -> TklStudio:
        """The list as it stands, saved on the computer. Its id and name are the station's.
        A station with a model has no list to write: HasModel."""
        with self._transaction() as db:
            if expected is not None and self._studio(db, slot).revision != expected:
                raise OutsideChanged()
            row = db.execute(
                "SELECT station_id, name FROM station WHERE slot=?", (slot,)
            ).fetchone()
            if row is None:
                raise NotSetUp()
            if self._model(db, slot) is not None:
                raise HasModel()
            kept = outside.model_copy(update={"station_id": row[0], "name": row[1]})
            db.execute("UPDATE station SET draft=? WHERE slot=?", (kept.model_dump_json(), slot))
            return self._studio(db, slot)

    def new_version(self, slot: str, *, expected: str | None = None) -> TklStudio:
        """Ny version av utsidan: the list as it is becomes the next version. The same list
        again makes no new one."""
        with self._transaction() as db:
            return self._new_version(db, slot, expected=expected)

    def _new_version(
        self, db: sqlite3.Connection, slot: str, *, expected: str | None = None
    ) -> TklStudio:
        studio = self._studio(db, slot)
        if expected is not None and expected != studio.revision:
            raise OutsideChanged()
        if studio.changed:
            number = (studio.versions[0].number if studio.versions else 0) + 1
            if number > MAX_VERSIONS:
                db.execute(
                    "DELETE FROM outside_version WHERE slot=? AND number<=?",
                    (slot, number - MAX_VERSIONS),
                )
            db.execute(
                "INSERT INTO outside_version VALUES (?, ?, ?, ?)",
                (slot, number, now_utc().timestamp(), studio.draft.model_dump_json()),
            )
            model = self._model(db, slot)
            if model is not None:
                db.execute("INSERT INTO model_version VALUES (?, ?, ?)", (slot, number, model))
            manover = self._manover(db, slot)
            if model is not None and manover is not None:
                db.execute("INSERT INTO manover_version VALUES (?, ?, ?)", (slot, number, manover))
            deck = self._streamdeck(db, slot)
            if model is not None and deck is not None:
                db.execute("INSERT INTO streamdeck_version VALUES (?, ?, ?)", (slot, number, deck))
            fjarr = self._fjarr(db, slot)
            if model is not None and fjarr is not None:
                db.execute("INSERT INTO fjarr_version VALUES (?, ?, ?)", (slot, number, fjarr))
        return self._studio(db, slot)

    def latest_outside(self, slot: str) -> tuple[int, StationOutside]:
        """The latest version, made from the list if there is none yet."""
        number, outside, _ = self.latest_package(slot)
        return number, outside

    def latest_package(self, slot: str) -> tuple[int, StationOutside, StationModel | None]:
        """The latest version: the outside, and the model as it was then, if any."""
        studio = self.studio(slot)
        if not studio.versions:
            studio = self.new_version(slot)
        number = studio.versions[0].number
        with self._transaction() as db:
            body = db.execute(
                "SELECT body FROM outside_version WHERE slot=? AND number=?", (slot, number)
            ).fetchone()[0]
            model = self._model_of(db, slot, number)
        return (
            number,
            StationOutside.model_validate_json(body),
            None if model is None else StationModel.model_validate_json(model),
        )

    # --- TrainMeet ID (TKL18, #78) and the cloud (SYNK-30) -------------------------------------

    def begin_id_login(self, slot: str, state: str, nonce: str, verifier: str) -> str:
        """Keeps a login with ID while the browser is at ID. Returns the browser's key to it."""
        key = token_urlsafe(32)
        now = now_utc().timestamp()
        with self._transaction() as db:
            db.execute("DELETE FROM id_login WHERE expires<=?", (now,))
            db.execute(
                "INSERT INTO id_login VALUES (?, ?, ?, ?, ?, ?)",
                (token_hash(key), slot, state, nonce, verifier, now + 600),
            )
        return key

    def take_id_login(self, key: str | None) -> tuple[str, str, str, str] | None:
        """The slot, state, nonce and verifier of the login this browser started, once."""
        if not key or len(key) > 120:
            return None
        with self._transaction() as db:
            row = db.execute(
                "SELECT slot, state, nonce, verifier FROM id_login WHERE key_hash=? AND expires>?",
                (token_hash(key), now_utc().timestamp()),
            ).fetchone()
            db.execute("DELETE FROM id_login WHERE key_hash=?", (token_hash(key),))
        return (str(row[0]), str(row[1]), str(row[2]), str(row[3])) if row else None

    def keep_account(
        self,
        slot: str,
        person: str,
        name: str,
        access: str,
        refresh: str | None,
        access_until: float,
    ) -> None:
        """The person from ID, with the station. A new person starts over in the cloud."""
        with self._transaction() as db:
            before = db.execute("SELECT person FROM id_account WHERE slot=?", (slot,)).fetchone()
            saved = None
            if before is not None and str(before[0]) == person:
                saved = db.execute("SELECT saved FROM id_account WHERE slot=?", (slot,)).fetchone()[
                    0
                ]
            db.execute(
                "INSERT OR REPLACE INTO id_account VALUES (?, ?, ?, ?, ?, ?, ?)",
                (slot, person, name, access, refresh, access_until, saved),
            )

    def account(self, slot: str) -> IdAccount | None:
        with self._transaction() as db:
            row = db.execute(
                "SELECT person, name, access, refresh, access_until, saved FROM id_account "
                "WHERE slot=?",
                (slot,),
            ).fetchone()
        if row is None:
            return None
        return IdAccount(str(row[0]), str(row[1]), str(row[2]), row[3], float(row[4]), row[5])

    def new_tokens(
        self,
        slot: str,
        account: IdAccount,
        access: str,
        refresh: str | None,
        until: float,
        *,
        bound: bool,
    ) -> None:
        """A refresh that was in flight at logout or login cannot replace the new login."""
        with self._transaction() as db:
            update = (
                "UPDATE cloud_account SET access=?, refresh=?, access_until=?, used=?"
                if bound
                else "UPDATE id_account SET access=?, refresh=?, access_until=?"
            )
            extra = (now_utc().timestamp(),) if bound else ()
            rows = db.execute(
                update + " WHERE slot=? AND person=? AND access=? AND refresh IS ?",
                (
                    access,
                    refresh,
                    until,
                    *extra,
                    slot,
                    account.person,
                    account.access,
                    account.refresh,
                ),
            )
            if rows.rowcount != 1:
                raise CopyChanged()

    def _local_copy(self, db: sqlite3.Connection, slot: str) -> LocalCopy:
        row = db.execute(
            "SELECT person, name, saved FROM id_account WHERE slot=?", (slot,)
        ).fetchone()
        person, name, base = row or (None, None, None)
        studio = self._studio(db, slot)
        local = studio.versions[0] if studio.versions else None
        # A local save takes the published package even if Studio already has newer edits.
        source = [local.number, local.saved.isoformat()] if local else studio.revision
        revision = body_fingerprint(json.dumps([slot, person, base, source]))
        return LocalCopy(person, name, base, local.number if local else None, revision)

    def local_copy(self, slot: str) -> LocalCopy:
        with self._transaction() as db:
            return self._local_copy(db, slot)

    def saved_in_cloud(self, slot: str, version: int, expected: LocalCopy) -> LocalCopy:
        """Advance the base only after a successful save, never after a refusal (H71)."""
        with self._transaction() as db:
            rows = db.execute(
                "UPDATE id_account SET saved=? WHERE slot=? AND person=? AND saved IS ?",
                (version, slot, expected.person, expected.base),
            )
            if rows.rowcount != 1:
                raise CopyChanged()
            return self._local_copy(db, slot)

    def forget_account(self, slot: str, revision: str | None) -> None:
        with self._transaction() as db:
            if revision is not None and self._local_copy(db, slot).revision != revision:
                raise CopyChanged()
            db.execute("DELETE FROM id_account WHERE slot=?", (slot,))

    # --- TKL i molnet with TrainMeet ID (TKL5, TKLMOLN-07, #88): the account and the copy ------

    def keep_cloud_account(
        self,
        slot: str,
        person: str,
        name: str,
        access: str,
        refresh: str | None,
        access_until: float,
    ) -> str | None:
        """Logged in with ID in this browser: one login for everything (TKLMOLN-10). Another
        person's working copy goes first. The same person's is opened again, also after Lås
        (SD30), and a station this browser had before #88 is kept as the working copy. Returns
        a session when the browser has a working copy."""
        now = now_utc()
        stale = (now - SLOT_LIFETIME).timestamp()
        with self._transaction() as db:
            db.execute(
                "DELETE FROM station WHERE slot IN (SELECT slot FROM cloud_account WHERE used<?)",
                (stale,),
            )
            db.execute("DELETE FROM cloud_account WHERE used<?", (stale,))
            before = db.execute(
                "SELECT person, base, synced FROM cloud_account WHERE slot=?", (slot,)
            ).fetchone()
            synced = None
            if before is None:
                count = db.execute("SELECT count(*) FROM cloud_account").fetchone()[0]
                if count >= MAX_SLOTS:
                    raise Full()
                # A station from before #88: the person's own, saved or not.
                had = db.execute(
                    "SELECT saved FROM id_account WHERE slot=? AND person=?", (slot, person)
                ).fetchone()
                base = had[0] if had is not None else None
            elif str(before[0]) != person:
                db.execute("DELETE FROM station WHERE slot=?", (slot,))
                base = None
            else:
                base, synced = before[1], before[2]
            db.execute(
                "INSERT OR REPLACE INTO cloud_account VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (slot, person, name, access, refresh, access_until, base, synced, now.timestamp()),
            )
            if db.execute("SELECT 1 FROM station WHERE slot=?", (slot,)).fetchone() is None:
                return None
            db.execute("DELETE FROM station_lock WHERE slot=?", (slot,))
            return self._new_session(db, slot)

    def cloud_account(self, slot: str | None) -> IdAccount | None:
        """Who is logged in with ID in this browser, and the version in Synk the working copy
        builds on (as saved)."""
        if not slot:
            return None
        with self._transaction() as db:
            row = db.execute(
                "SELECT person, name, access, refresh, access_until, base FROM cloud_account "
                "WHERE slot=?",
                (slot,),
            ).fetchone()
        if row is None:
            return None
        return IdAccount(str(row[0]), str(row[1]), str(row[2]), row[3], float(row[4]), row[5])

    def _cloud_copy(self, db: sqlite3.Connection, slot: str) -> CloudCopy:
        # A browser can reopen the same station and version during a slow call.
        # Include the time of opening. Neither login tokens nor access times
        # belong to this review. Read the draft bodies, not just their presence.
        row = db.execute(
            "SELECT a.person, a.name, a.base, a.synced, s.station_id, s.created, "
            "r.body, d.body, l.at "
            "FROM cloud_account a LEFT JOIN station s USING (slot) "
            "LEFT JOIN rita r USING (slot) LEFT JOIN dela d USING (slot) "
            "LEFT JOIN station_lock l USING (slot) WHERE a.slot=?",
            (slot,),
        ).fetchone()
        if row is None:
            raise CopyChanged()
        person, name, base, synced, station_id, created, drawing, parts, locked = row
        instance = body_fingerprint(json.dumps([slot, person, station_id, created, locked]))
        studio = self._studio(db, slot) if station_id is not None else None
        latest = studio.versions[0].number if studio and studio.versions else None
        return CloudCopy(
            person=person,
            name=name,
            locked=locked is not None,
            instance=instance,
            revision=body_fingerprint(
                json.dumps(
                    [instance, base, synced, studio.revision if studio else None, drawing, parts]
                )
            ),
            base=base,
            local=latest,
            changed=studio is not None and (studio.changed or synced is None or latest != synced),
            drawing=drawing is not None,
            parts=parts is not None,
        )

    def cloud_copy(self, slot: str) -> CloudCopy:
        with self._transaction() as db:
            return self._cloud_copy(db, slot)

    def cloud_view(self, slot: str | None) -> tuple[TklStation | None, CloudCopy | None]:
        """The name in the question and the revision it confirms must be from the same copy."""
        if not slot:
            return None, None
        with self._transaction() as db:
            station = self._station(db, slot)
            try:
                return station, self._cloud_copy(db, slot)
            except CopyChanged:
                return station, None

    def package_to_save(
        self, slot: str, expected: CloudCopy | LocalCopy
    ) -> tuple[int, StationPackage, CloudCopy | LocalCopy]:
        """One transaction for the version, model, settings and copy that owns the save.
        No lock is held while waiting for Synk. Local TKL sends its latest published
        version, as before. In cloud mode save the active station, never a draft."""
        with self._transaction() as db:
            snapshot = self._cloud_copy if isinstance(expected, CloudCopy) else self._local_copy
            if snapshot(db, slot) != expected:
                raise CopyChanged()
            studio = self._studio(db, slot)
            if isinstance(expected, CloudCopy) or not studio.versions:
                studio = self._new_version(db, slot)
            number = studio.versions[0].number
            outside = StationOutside.model_validate_json(
                db.execute(
                    "SELECT body FROM outside_version WHERE slot=? AND number=?", (slot, number)
                ).fetchone()[0]
            )
            model = self._model_of(db, slot, number)
            inside: dict[str, object] = {}
            if model is not None:
                inside["station_model"] = dump(StationModel.model_validate_json(model))
                manover = self._manover_of(db, slot, number)
                deck = self._streamdeck_of(db, slot, number)
                fjarr = self._fjarr_of(db, slot, number)
                choices = (
                    ("manover", TklManover.model_validate_json(manover) if manover else None),
                    ("streamdeck", TklDeckDeviations.model_validate_json(deck) if deck else None),
                    ("fjarrstyrning", _read_fjarr(fjarr) if fjarr else None),
                )
                for key, choice in choices:
                    if choice is not None:
                        inside[key] = choice.model_dump(mode="json", exclude_defaults=True)
            package = StationPackage(station_id=outside.station_id, outside=outside, inside=inside)
            return number, package, snapshot(db, slot)

    def cloud_base(self, slot: str, version: int, local: int, expected: CloudCopy) -> CloudCopy:
        """A receipt marks only its own package. Further edits here remain unsaved."""
        with self._transaction() as db:
            current = self._cloud_copy(db, slot)
            if current.instance != expected.instance or current.base != expected.base:
                raise CopyChanged()
            db.execute(
                "UPDATE cloud_account SET base=?, synced=?, used=? WHERE slot=?",
                (version, local, now_utc().timestamp(), slot),
            )
            return self._cloud_copy(db, slot)

    def forget_cloud(self, slot: str, revision: str | None) -> None:
        """Logga ut: the login and the working copy go, with everything kept for it here."""
        with self._transaction() as db:
            if revision is not None and self._cloud_copy(db, slot).revision != revision:
                raise CopyChanged()
            db.execute("DELETE FROM station WHERE slot=?", (slot,))
            db.execute("DELETE FROM cloud_account WHERE slot=?", (slot,))
            db.execute("DELETE FROM id_login WHERE slot=?", (slot,))

    def open_copy(self, slot: str, package: StationPackage, base: int, expected: CloudCopy) -> str:
        """Öppna (TKLMOLN-02): a version from Synk becomes this browser's working copy, the
        outside and the inside, in place of the one it had. Never while the interlocking has
        set routes or train numbers (InterlockingBusy). Returns a session. The inside is read
        as TKL wrote it; a part TKL cannot read raises ValueError."""
        outside = package.outside
        inside = package.inside
        model = (
            StationModel.model_validate(inside["station_model"])
            if "station_model" in inside
            else None
        )
        manover = TklManover.model_validate(inside["manover"]) if "manover" in inside else None
        deck = (
            TklDeckDeviations.model_validate(inside["streamdeck"])
            if "streamdeck" in inside
            else None
        )
        fjarr = (
            TklFjarrChoice.model_validate(inside["fjarrstyrning"])
            if "fjarrstyrning" in inside
            else None
        )
        name = " ".join(outside.name.split())
        now = now_utc().timestamp()
        with self._transaction() as db:
            if self._cloud_copy(db, slot) != expected:
                raise CopyChanged()
            self._replace_station(db, slot, package.station_id, name, outside)
            if model is not None:
                kept = model.model_copy(update={"station_id": package.station_id, "name": name})
                settings = (("manover", manover), ("streamdeck", deck), ("fjarr", fjarr))
                for table, setting in settings:  # the table names are TKL's own, never given
                    settled = (
                        setting.model_dump(mode="json", exclude_defaults=True) if setting else {}
                    )
                    if settled:  # the defaults are not stored
                        db.execute(
                            f"INSERT INTO {table} VALUES (?, ?)",
                            (slot, json.dumps(settled, ensure_ascii=False, sort_keys=True)),
                        )
                draft = self._outside(db, slot, kept, package.station_id, name)
                db.execute("INSERT INTO station_model VALUES (?, ?)", (slot, to_json(kept)))
                db.execute(
                    "UPDATE station SET level=?, draft=? WHERE slot=?",
                    (kept.level, draft.model_dump_json(), slot),
                )
            made = self._new_version(db, slot)
            local = made.versions[0].number if made.versions else None
            db.execute(
                "UPDATE cloud_account SET base=?, synced=?, used=? WHERE slot=?",
                (base, local, now, slot),
            )
            return self._new_session(db, slot)

    def open_remote(self, slot: str, station_id: str, name: str, expected: CloudCopy) -> str:
        """Fjärrställverk in TKL in the cloud (#36 del c, #88): a remote interlocking in place
        of the browser's working copy, opened by the login. Returns a session."""
        with self._transaction() as db:
            if self._cloud_copy(db, slot) != expected:
                raise CopyChanged()
            self._replace_station(db, slot, station_id, name, first_outside(station_id, name))
            db.execute(
                "UPDATE cloud_account SET base=NULL, synced=NULL, used=? WHERE slot=?",
                (now_utc().timestamp(), slot),
            )
            return self._new_session(db, slot)

    def _replace_station(
        self, db: sqlite3.Connection, slot: str, station_id: str, name: str, draft: StationOutside
    ) -> None:
        """The browser's station anew, and everything kept for the one before gone. Never
        while its interlocking has set routes or train numbers. The cloud has no PIN: the login
        with ID opens TKL (TKLMOLN-10), so the hash is of a PIN nobody knows."""
        _, body = self._interlocking(db, slot)
        if body is not None:
            try:
                running = TklInterlocking.model_validate_json(body)
            except ValueError:
                running = None
            if running is not None and (running.routes or running.trains):
                raise InterlockingBusy()
        db.execute("DELETE FROM station WHERE slot=?", (slot,))
        now = now_utc().timestamp()
        salt = token_bytes(16)
        db.execute(
            "INSERT INTO station VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)",
            (
                slot,
                station_id,
                name,
                salt,
                _hash_pin(token_urlsafe(16), salt),
                draft.model_dump_json(),
                now,
                now,
            ),
        )

    # --- The connection to a meet ------------------------------------------------------------

    def connection(self, slot: str) -> Connection | None:
        with self._transaction() as db:
            row = db.execute(
                "SELECT address, relay, hub_name, client_id, status, places, outside_version, "
                "message, key, preview, wanted, asked FROM connection WHERE slot=?",
                (slot,),
            ).fetchone()
        if row is None:
            return None
        return Connection(
            address=row[0],
            relay=row[1],
            hub_name=row[2],
            client_id=row[3],
            status=station.ApprovalStatus(row[4]),
            places=list(json.loads(row[5])),
            outside_version=row[6],
            message=row[7],
            key=row[8],
            preview=bool(row[9]),
            wanted=[station.ClientPlace.model_validate(w) for w in json.loads(row[10])],
            asked=float(row[11]),
        )

    def connected_slots(self) -> list[str]:
        """The stations with a key for a meet: those that answer for themselves (#36 del b)."""
        with self._transaction() as db:
            rows = db.execute("SELECT slot FROM connection WHERE key IS NOT NULL").fetchall()
        return [str(row[0]) for row in rows]

    def connected(self, slot: str, made: Connection) -> None:
        """A new connection replaces the one before, and what was seen with it."""
        with self._transaction() as db:
            db.execute("DELETE FROM seen WHERE slot=?", (slot,))
            db.execute(
                "INSERT OR REPLACE INTO connection (slot, address, relay, hub_name, client_id, "
                "status, places, key, outside_version, message, preview, wanted, asked) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    slot,
                    made.address,
                    made.relay,
                    made.hub_name,
                    made.client_id,
                    made.status.value,
                    json.dumps(made.places),
                    made.key,
                    made.outside_version,
                    made.message,
                    int(made.preview),
                    _wanted_json(made.wanted),
                    made.asked,
                ),
            )

    def approval(
        self,
        slot: str,
        made: Connection,
        status: station.ApprovalStatus,
        places: list[str],
        key: str | None,
        message: str | None = None,
        wanted: list[station.ClientPlace] | None = None,
    ) -> None:
        """How the approval stands. A key arrives once and is kept; a revoked one is dropped.
        wanted: each place with its answer, as the hub gave it; None keeps what was known."""
        with self._transaction() as db:
            if not self._current(db, slot, made):
                return
            if key is not None:
                db.execute("UPDATE connection SET key=? WHERE slot=?", (key, slot))
            if status in (station.ApprovalStatus.REVOKED, station.ApprovalStatus.REFUSED):
                db.execute("UPDATE connection SET key=NULL WHERE slot=?", (slot,))
            db.execute(
                "UPDATE connection SET status=?, places=?, message=?, asked=? WHERE slot=?",
                (status.value, json.dumps(places), message, now_utc().timestamp(), slot),
            )
            if wanted is not None:
                db.execute(
                    "UPDATE connection SET wanted=? WHERE slot=?", (_wanted_json(wanted), slot)
                )

    def asked(self, slot: str, made: Connection) -> None:
        """TKL asked the hub how the approval stands, and got no answer that changed it."""
        with self._transaction() as db:
            if self._current(db, slot, made):
                db.execute(
                    "UPDATE connection SET asked=? WHERE slot=?", (now_utc().timestamp(), slot)
                )

    def disconnect(self, slot: str) -> None:
        with self._transaction() as db:
            db.execute("DELETE FROM connection WHERE slot=?", (slot,))
            db.execute("DELETE FROM seen WHERE slot=?", (slot,))

    @staticmethod
    def _current(db: sqlite3.Connection, slot: str, made: Connection) -> bool:
        """A new join gets a new client_id, even for the same place on the same hub.
        Check inside the transaction that uses the answer. A revoked key also ends it."""
        return (
            db.execute(
                "SELECT 1 FROM connection WHERE slot=? AND address=? AND client_id=? AND key IS ?",
                (slot, made.address, made.client_id, made.key),
            ).fetchone()
            is not None
        )

    def current(self, slot: str, made: Connection) -> bool:
        with self._transaction() as db:
            return self._current(db, slot, made)

    @staticmethod
    def _last_seen(
        db: sqlite3.Connection, slot: str, place: str
    ) -> tuple[station.Snapshot, datetime] | None:
        row = db.execute(
            "SELECT body, heard FROM seen WHERE slot=? AND place=?", (slot, place)
        ).fetchone()
        if row is None:
            return None
        return station.Snapshot.model_validate_json(row[0]), datetime.fromtimestamp(row[1], UTC)

    def remember(
        self, slot: str, made: Connection, snapshot: station.Snapshot
    ) -> tuple[station.Snapshot, datetime] | None:
        """The newest picture we have for this connection and place, or None if we left it.

        The hub counts changes per place. A former leader must not undo the current
        leader's work, even if its own counter was higher. Equal revisions can carry
        fresh clock readings. A new connection clears the pictures in connected().
        """
        with self._transaction() as db:
            if not self._current(db, slot, made):
                return None
            heard = now_utc()
            # Only decode the previous snapshot when we actually need to return it.
            saved = db.execute(
                "INSERT INTO seen VALUES (?, ?, ?, ?) ON CONFLICT(slot, place) DO UPDATE "
                "SET body=excluded.body, heard=excluded.heard "
                "WHERE (coalesce(json_extract(seen.body, '$.context.epoch'), -1), "
                "coalesce(json_extract(seen.body, '$.place_revision'), -1)) <= (?, ?)",
                (
                    slot,
                    snapshot.place.place,
                    snapshot.model_dump_json(),
                    heard.timestamp(),
                    snapshot.context.epoch,
                    snapshot.place_revision,
                ),
            )
            if not saved.rowcount:
                return self._last_seen(db, slot, snapshot.place.place)
        return snapshot, heard

    def last_seen(
        self, slot: str, made: Connection, place: str
    ) -> tuple[station.Snapshot, datetime] | None:
        with self._transaction() as db:
            if not self._current(db, slot, made):
                return None
            return self._last_seen(db, slot, place)

    # --- Stream Deck (#86): the decks on this computer and TKL's runtime data (SD49) -------

    def deck_source(self, slot: str) -> DeckSource:
        """Read only the timestamps of the current connection's places, including parts (#87).
        A place without a picture still counts. A new connection clears the old pictures."""
        with self._transaction() as db:
            heard = db.execute(
                "SELECT p.value, s.heard FROM connection c CROSS JOIN json_each(c.places) p "
                "LEFT JOIN seen s ON s.slot=c.slot AND s.place=p.value "
                "WHERE c.slot=? ORDER BY p.key",
                (slot,),
            )
            return DeckSource(
                interlocking=self._interlocking_revision(db, slot),
                heard=tuple(heard),
                drift=self._deck_drift(db, slot),
                locked=self._station_locked(db, slot),
                deviations=self._streamdeck(db, slot) or "",
            )

    def decks(self, slot: str) -> list[TklDeckSettings]:
        with self._transaction() as db:
            rows = db.execute(
                "SELECT body FROM deck WHERE slot=? ORDER BY serial", (slot,)
            ).fetchall()
        return [TklDeckSettings.model_validate_json(r[0]) for r in rows]

    def deck(self, slot: str, serial: str) -> TklDeckSettings | None:
        with self._transaction() as db:
            row = db.execute(
                "SELECT body FROM deck WHERE slot=? AND serial=?", (slot, serial)
            ).fetchone()
        return None if row is None else TklDeckSettings.model_validate_json(row[0])

    def save_deck(self, slot: str, settings: TklDeckSettings) -> None:
        """A deck, known by its serial number (SD35). A new one beyond MAX_DECKS takes the
        place of the one seen longest ago."""
        with self._transaction() as db:
            known = db.execute(
                "SELECT 1 FROM deck WHERE slot=? AND serial=?", (slot, settings.serial)
            ).fetchone()
            if known is None:
                count = db.execute("SELECT COUNT(*) FROM deck WHERE slot=?", (slot,)).fetchone()
                if int(count[0]) >= MAX_DECKS:
                    db.execute(
                        "DELETE FROM deck WHERE slot=? AND serial=(SELECT serial FROM deck "
                        "WHERE slot=? ORDER BY seen LIMIT 1)",
                        (slot, slot),
                    )
            db.execute(
                "INSERT OR REPLACE INTO deck VALUES (?, ?, ?, ?)",
                (slot, settings.serial, settings.model_dump_json(), now_utc().timestamp()),
            )

    def forget_deck(self, slot: str, serial: str) -> bool:
        """Glöm deck (SD46): the deck's settings on this computer go; True when there were any."""
        with self._transaction() as db:
            gone = db.execute("DELETE FROM deck WHERE slot=? AND serial=?", (slot, serial))
            return gone.rowcount > 0

    @staticmethod
    def _deck_drift(db: sqlite3.Connection, slot: str) -> dict[str, object]:
        row = db.execute("SELECT body FROM deck_drift WHERE slot=?", (slot,)).fetchone()
        found = json.loads(row[0]) if row is not None else {}
        return found if isinstance(found, dict) else {}

    def deck_drift(self, slot: str) -> dict[str, object]:
        """TKL's runtime data for the decks: counted routes, pinned ones and Dagens vägar."""
        with self._transaction() as db:
            return self._deck_drift(db, slot)

    def change_deck_drift(
        self, slot: str, change: Callable[[dict[str, object]], dict[str, object]]
    ) -> dict[str, object]:
        with self._transaction() as db:
            made = change(self._deck_drift(db, slot))
            db.execute(
                "INSERT OR REPLACE INTO deck_drift VALUES (?, ?)",
                (slot, json.dumps(made, ensure_ascii=False, sort_keys=True)),
            )
        return made

"""Planering's file: the meets with their drafts and the sources as they came.

One SQLite file, shared with Synk (spec 7, SYNK-20). Planering makes the next version of the
draft (freeze); Synk keeps the versions, frozen, with their checksums (SYNK-08, SYNK-09).
"""

from __future__ import annotations

import fcntl
import hashlib
import json
import re
import secrets
import sqlite3
import unicodedata
from collections.abc import Callable, Iterator, Mapping
from contextlib import closing, contextmanager
from datetime import UTC, datetime
from pathlib import Path
from threading import Lock
from typing import Final

from contracts.common import Id, Language, canonical_json, checksum
from contracts.drift import ChangeNames, DriftChange, ProposalStatus, StationProposed
from contracts.meet import (
    About,
    Attachment,
    AttachmentKind,
    Clock,
    CoupledStation,
    DefaultTrack,
    Meet,
    MeetPackage,
    Place,
    PlaceKind,
    RemoteArea,
    Section,
    TrackKind,
    Train,
    hangs_together,
)
from contracts.planning import (
    PLANNER,
    AddSections,
    Alternative,
    Answer,
    AssemblyLayout,
    CallChange,
    Certainty,
    Change,
    Check,
    ClockChange,
    ClockRemove,
    ClockStamp,
    ClockStamps,
    ClockStyleChoice,
    ConfirmChange,
    DefaultTracksChange,
    DoubleTrackAnswer,
    Draft,
    DutyVehicleChange,
    Fact,
    ImportPreview,
    ImportReport,
    ImportResult,
    InstructionsChange,
    LetStand,
    MeetSummary,
    NewMeet,
    Origin,
    PlaceChange,
    Proposal,
    Question,
    RemoteAreaChange,
    SectionChange,
    SectionTracksChange,
    Source,
    SourceKind,
    SourceReview,
    StationChange,
    StationProposal,
    StationVersion,
    TakenChange,
    TrafficWeekChange,
    TrainChange,
    TrainDaysChange,
    YardChange,
)
from contracts.reasons import TEXT_SV
from contracts.station_outside import StationOutside
from core import changes as driftchanges
from core.clock_pack import MAX_FACES, ClockPack, ClockPackError, read_pack, style_id
from core.clock_pack import MEDIA as CLOCK_MEDIA
from core.sqlite import connect, prepare, reading
from core.station_tracks import station_track
from planering import assembly, compare, sides
from planering import sections as routes
from planering.check import review
from planering.sanity import deviations
from planering.sections import PART_SOURCE

RESERVED: Final = {"provbanan"}
PDF: Final = "application/pdf"
MAX_MEETS: Final = 200

_TIME: Final = re.compile(r"^([01][0-9]|2[0-3]):[0-5][0-9]$")
_SCHEMA = """
CREATE TABLE IF NOT EXISTS meet (
    id TEXT PRIMARY KEY, created REAL NOT NULL, summary TEXT NOT NULL, draft TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS source_file (
    meet_id TEXT NOT NULL REFERENCES meet(id) ON DELETE CASCADE,
    source_id TEXT NOT NULL, body BLOB NOT NULL,
    PRIMARY KEY (meet_id, source_id)
);
CREATE TABLE IF NOT EXISTS transcript (
    digest TEXT PRIMARY KEY, model TEXT NOT NULL, text TEXT NOT NULL, made REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS transcript_attempt (
    work TEXT PRIMARY KEY, request_key TEXT NOT NULL, reservation TEXT
);
CREATE TABLE IF NOT EXISTS transcript_page (
    meet_id TEXT NOT NULL REFERENCES meet(id) ON DELETE CASCADE,
    source_id TEXT NOT NULL, page TEXT NOT NULL, basis TEXT NOT NULL, work TEXT NOT NULL,
    PRIMARY KEY (meet_id, source_id, page)
);
CREATE TABLE IF NOT EXISTS transcript_choice (
    basis TEXT PRIMARY KEY, work TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pending (
    meet_id TEXT PRIMARY KEY REFERENCES meet(id) ON DELETE CASCADE,
    source TEXT NOT NULL, body BLOB NOT NULL, result TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS proposal (
    meet_id TEXT NOT NULL REFERENCES meet(id) ON DELETE CASCADE,
    id TEXT NOT NULL, made REAL NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (meet_id, id)
);
CREATE TABLE IF NOT EXISTS station_proposal (
    meet_id TEXT NOT NULL REFERENCES meet(id) ON DELETE CASCADE,
    id TEXT NOT NULL, made REAL NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (meet_id, id)
);
CREATE TABLE IF NOT EXISTS attachment_file (
    sha256 TEXT PRIMARY KEY, media_type TEXT NOT NULL, body BLOB NOT NULL, kept REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS duty_original (
    meet_id TEXT NOT NULL, duty_id TEXT NOT NULL, sha256 TEXT NOT NULL, body BLOB NOT NULL,
    PRIMARY KEY (meet_id, duty_id, sha256)
);
CREATE TABLE IF NOT EXISTS pending_assembly (
    meet_id TEXT PRIMARY KEY REFERENCES meet(id) ON DELETE CASCADE, layout TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS clock_right (
    meet_id TEXT NOT NULL REFERENCES meet(id) ON DELETE CASCADE,
    face_id TEXT NOT NULL, name TEXT NOT NULL, filename TEXT NOT NULL,
    actor TEXT NOT NULL, at TEXT NOT NULL, warnings TEXT NOT NULL,
    PRIMARY KEY (meet_id, face_id)
);
"""


class PlanningError(Exception):
    """Something Planering cannot do. The message is for the planner."""

    status = 409


class UnknownMeet(PlanningError):
    status = 404


class UnknownClockFace(PlanningError):
    status = 404


class StaleDraft(PlanningError):
    """Someone else saved the draft since it was read (PLAN-38)."""

    status = 412


class UnknownProposal(PlanningError):
    status = 404


def slug(name: str) -> str:
    """A meet's id from its name: Värnamo Moduldagar → varnamo-moduldagar."""
    text = name.casefold().replace("ø", "o").replace("æ", "ae").replace("ß", "ss")
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", text).strip("-")[:40].strip("-") or "traff"


class Planning:
    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock = Lock()
        # Ready before any thread uses the file, which Synk's stores share (core/sqlite.py).
        prepare(path, _SCHEMA)

    @contextmanager
    def _transaction(self) -> Iterator[sqlite3.Connection]:
        with self._lock, closing(connect(self.path)) as db, db:
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("BEGIN IMMEDIATE")
            yield db

    @contextmanager
    def _reading(self) -> Iterator[sqlite3.Connection]:
        """A transaction that only reads: it takes no write lock, so a write does not hold it up
        (core/sqlite.py)."""
        with reading(self.path) as db:
            yield db

    # --- Reading -----------------------------------------------------------------------------

    def meets(self) -> list[MeetSummary]:
        """The meets, newest first. Their versions are Synk's: the hub puts them in."""
        with self._reading() as db:
            rows = db.execute("SELECT summary FROM meet ORDER BY created DESC").fetchall()
            return [MeetSummary.model_validate_json(summary) for (summary,) in rows]

    def draft(self, meet_id: str) -> Draft:
        with self._reading() as db:
            return self._draft(db, meet_id)

    def source_file(self, meet_id: str, source_id: str) -> tuple[Source, bytes]:
        with self._reading() as db:
            draft = self._draft(db, meet_id)
            row = db.execute(
                "SELECT body FROM source_file WHERE meet_id=? AND source_id=?",
                (meet_id, source_id),
            ).fetchone()
            source = next((s for s in draft.sources if s.id == source_id), None)
            if row is None or source is None:
                raise UnknownMeet("Underlaget finns inte.")
            return source, bytes(row[0])

    def transcript(self, digest: str) -> str | None:
        """A page's transcription by AI (4c2), by the page's picture: the same page is never
        written down twice (IMPORT-15)."""
        with self._reading() as db:
            row = db.execute("SELECT text FROM transcript WHERE digest=?", (digest,)).fetchone()
        return str(row[0]) if row else None

    @contextmanager
    def writing_page(self, work: str) -> Iterator[None]:
        """One request at a time for the same work, also across processes. The kernel
        releases the lock on crash. Bounded lock files, no SQLite lock across network I/O."""
        folder = self.path.parent / ".transcription-locks"
        folder.mkdir(exist_ok=True, mode=0o700)
        with (folder / hashlib.sha256(work.encode()).hexdigest()[:2]).open("ab") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            yield

    def chosen_transcript(self, basis: str) -> str:
        with self._reading() as db:
            row = db.execute(
                "SELECT work FROM transcript_choice WHERE basis=?", (basis,)
            ).fetchone()
        return str(row[0]) if row else basis

    def source_transcript(self, meet: str, source: str, page: str) -> str | None:
        """An applied file keeps its exact pages. Legacy keys are only used to read
        already applied sources, never to offer another owner's text on a new upload."""
        with self._reading() as db:
            row = db.execute(
                "SELECT work FROM transcript_page WHERE meet_id=? AND source_id=? AND page=?",
                (meet, source, page),
            ).fetchone()
        return self.transcript(str(row[0]) if row else page)

    def page_request(self, work: str) -> str:
        with self._transaction() as db:
            db.execute(
                "INSERT OR IGNORE INTO transcript_attempt VALUES (?, ?, NULL)",
                (work, "hub-import-" + secrets.token_hex(24)),
            )
            row = db.execute(
                "SELECT request_key FROM transcript_attempt WHERE work=?", (work,)
            ).fetchone()
            assert row is not None
            return str(row[0])

    def page_reservation(self, work: str) -> str | None:
        with self._reading() as db:
            row = db.execute(
                "SELECT reservation FROM transcript_attempt WHERE work=?", (work,)
            ).fetchone()
        return str(row[0]) if row and row[0] else None

    def reserve_page(self, work: str, key: str, reservation: str) -> None:
        with self._transaction() as db:
            if not db.execute(
                "UPDATE transcript_attempt SET reservation=? WHERE work=? AND request_key=?",
                (reservation, work, key),
            ).rowcount:
                raise PlanningError("Sidan har ändrats. Hämta priset igen.")

    def release_page(self, work: str) -> None:
        with self._transaction() as db:
            db.execute("DELETE FROM transcript_attempt WHERE work=?", (work,))

    def keep_transcript(self, digest: str, model: str, text: str) -> str:
        with self._transaction() as db:
            db.execute(
                "INSERT OR IGNORE INTO transcript VALUES (?, ?, ?, ?)",
                (digest, model, text, datetime.now(UTC).timestamp()),
            )
            db.execute("DELETE FROM transcript_attempt WHERE work=?", (digest,))
            kept = db.execute("SELECT text FROM transcript WHERE digest=?", (digest,)).fetchone()
            assert kept is not None
            return str(kept[0])

    def sources(self, meet_id: str) -> list[tuple[Source, bytes]]:
        """Every source of the draft as it came, for Underlaget som ZIP (PLAN-07)."""
        with self._reading() as db:
            draft = self._draft(db, meet_id)
            bodies = dict(
                db.execute(
                    "SELECT source_id, body FROM source_file WHERE meet_id=?", (meet_id,)
                ).fetchall()
            )
        return [(s, bytes(bodies[s.id])) for s in draft.sources if s.id in bodies]

    # --- Träffens hem flyttar (H35, SYNK-16) ------------------------------------------------

    def export(
        self, meet_id: str
    ) -> tuple[datetime, Draft, list[tuple[str, bytes]], list[Proposal], list[StationProposal]]:
        """Everything the meet's home takes along: when it was made, the draft, the sources as
        they came and the proposals from Drift."""
        with self._reading() as db:
            row = db.execute("SELECT created FROM meet WHERE id=?", (meet_id,)).fetchone()
            if row is None:
                raise UnknownMeet("Träffen finns inte.")
            draft = self._draft(db, meet_id)
            files = [
                (str(source), bytes(body))
                for source, body in db.execute(
                    "SELECT source_id, body FROM source_file WHERE meet_id=?", (meet_id,)
                )
            ]
            proposals = [
                Proposal.model_validate_json(body)
                for (body,) in db.execute(
                    "SELECT body FROM proposal WHERE meet_id=? ORDER BY made", (meet_id,)
                )
            ]
            stations = self._station_proposals(db, meet_id)
        return datetime.fromtimestamp(row[0], UTC), draft, files, proposals, stations

    def adopt(
        self,
        created: datetime,
        draft: Draft,
        files: list[tuple[str, bytes]],
        proposals: list[Proposal],
        stations: list[StationProposal],
        *,
        claim: Callable[[sqlite3.Connection], None],
    ) -> Draft:
        """Install the incoming draft and its ownership in one transaction."""
        meet_id = draft.meet.id
        with self._transaction() as db:
            claim(db)
            # Updated in place: in a file from step 4 the versions still point at the meet.
            for table in (
                "source_file",
                "proposal",
                "station_proposal",
                "pending",
                "pending_assembly",
            ):
                db.execute(f"DELETE FROM {table} WHERE meet_id=?", (meet_id,))
            db.execute(
                "INSERT INTO meet VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET"
                " created=excluded.created, summary=excluded.summary, draft=excluded.draft",
                (meet_id, created.timestamp(), _summary(draft), draft.model_dump_json()),
            )
            db.executemany(
                "INSERT INTO source_file VALUES (?, ?, ?)",
                ((meet_id, source, body) for source, body in files),
            )
            db.executemany(
                "INSERT INTO proposal VALUES (?, ?, ?, ?)",
                ((meet_id, p.id, p.made.timestamp(), p.model_dump_json()) for p in proposals),
            )
            db.executemany(
                "INSERT INTO station_proposal VALUES (?, ?, ?, ?)",
                ((meet_id, p.id, p.made.timestamp(), p.model_dump_json()) for p in stations),
            )
            # CAD's assembly is also the package's attachment (CAD-12): kept by its checksum.
            bodies = dict(files)
            for source in draft.sources:
                if source.kind == SourceKind.CAD_ASSEMBLY and source.id in bodies:
                    db.execute(
                        "INSERT OR IGNORE INTO attachment_file VALUES (?, ?, ?, ?)",
                        (
                            source.sha256,
                            assembly.MEDIA_TYPE,
                            bodies[source.id],
                            datetime.now(UTC).timestamp(),
                        ),
                    )
        return draft

    def check(self, meet_id: str) -> Check:
        """Trafikkontrollen (PLAN-35): the findings, what stops publishing, and the
        double-track questions."""
        draft = self.draft(meet_id)
        found = review(draft)
        odd = deviations(draft.package, draft.let_stand) if draft.package else []
        return Check(
            revision=draft.revision,
            findings=found.findings,
            blocking=found.blocking,
            double_track=found.double_track,
            line_visits=found.line_visits,
            deviations=odd,
        )

    # --- Changing ----------------------------------------------------------------------------

    def create(self, new: NewMeet) -> Draft:
        if new.first_date and new.last_date and new.last_date < new.first_date:
            raise PlanningError("Sista dagen kommer före första dagen.")
        with self._transaction() as db:
            # ID10. Check after BEGIN IMMEDIATE so two planners cannot both
            # link the same meet, even through separate database connections.
            if (
                new.id_meet is not None
                and db.execute(
                    "SELECT 1 FROM meet WHERE json_extract(summary, '$.meet.id_meet') = ?",
                    (str(new.id_meet),),
                ).fetchone()
            ):
                raise PlanningError("Den träffen i TrainMeet ID finns redan i hubben.")
            if db.execute("SELECT count(*) FROM meet").fetchone()[0] >= MAX_MEETS:
                raise PlanningError(f"Hubben har redan {MAX_MEETS} träffar.")
            base = slug(new.name)
            meet_id, number = base, 1
            while (
                meet_id in RESERVED
                or db.execute("SELECT 1 FROM meet WHERE id=?", (meet_id,)).fetchone()
            ):
                number += 1
                meet_id = f"{base}-{number}"
            meet = Meet(
                id=meet_id,
                name=new.name,
                country=new.country,
                first_date=new.first_date,
                last_date=new.last_date,
                id_meet=new.id_meet,
            )
            draft = Draft(meet=meet)
            db.execute(
                "INSERT INTO meet VALUES (?, ?, ?, ?)",
                (meet_id, datetime.now(UTC).timestamp(), _summary(draft), draft.model_dump_json()),
            )
            return draft

    def preview(
        self,
        meet_id: str,
        source: Source,
        body: bytes,
        result: ImportResult,
        pages: Mapping[str, tuple[str, str]] | None = None,
        *,
        revision: int,
        guard: Callable[[], None] | None = None,
    ) -> ImportPreview:
        """Lägg till underlag, first step: what the source would change. Nothing changes in the
        draft; the source waits until it is laid in (one per meet, the newest)."""
        with self._transaction() as db:
            if guard is not None:
                guard()
            draft = self._draft(db, meet_id)
            _reviewed(draft, revision)
            if pages:
                db.executemany(
                    "INSERT OR IGNORE INTO transcript_page VALUES (?, ?, ?, ?, ?)",
                    (
                        (meet_id, source.id, page, basis, work)
                        for page, (basis, work) in pages.items()
                    ),
                )
            review = _stage(db, draft, source, body, result)
            return compare.preview(draft, _laid_in(draft, source, result), source, result, review)

    def stage_station(
        self,
        meet_id: str,
        source: Source,
        body: bytes,
        *,
        revision: int,
        guard: Callable[[], None] | None = None,
    ) -> SourceReview:
        """Stationens utsida (IMPORT-10) waits to be laid in, as other sources do. It is coupled
        to a place of the plan, so the plan comes first."""
        with self._transaction() as db:
            if guard is not None:
                guard()
            draft = self._draft(db, meet_id)
            _reviewed(draft, revision)
            if draft.package is None:
                raise PlanningError(
                    "Lägg till planeringsfilen eller stationslistorna först. Stationen kopplas "
                    "till en av deras driftplatser."
                )
            report = ImportReport(source=source.id, level=draft.report.level if draft.report else 4)
            result = ImportResult(package=draft.package, report=report)
            return _stage(db, draft, source, body, result)

    def stage_assembly(
        self,
        meet_id: str,
        source: Source,
        body: bytes,
        layout: AssemblyLayout,
        *,
        revision: int,
        guard: Callable[[], None] | None = None,
    ) -> ImportPreview:
        """CAD:s anläggning (CAD-11, K4) waits to be laid in, as other sources do: what it would
        give the plan's places and sections. It is matched to the plan, so the plan comes first."""
        with self._transaction() as db:
            if guard is not None:
                guard()
            draft = self._draft(db, meet_id)
            _reviewed(draft, revision)
            if draft.package is None:
                raise PlanningError(
                    "Lägg till planeringsfilen eller stationslistorna först. Anläggningen ger "
                    "längder och platser till deras sträckor och driftplatser."
                )
            before = draft.assembly
            same = before is not None and any(
                s.id == before.source and s.sha256 == source.sha256 for s in draft.sources
            )
            fresh = draft if same else _with_assembly(draft, source, layout)
            given = len(fresh.lengths)
            matched = sum(1 for f in fresh.facts if f.ref.endswith(".modules"))
            notes = [
                f"Anläggningen {layout.name}, revision {layout.revision}: "
                f"{_count(layout.modules, 'modul', 'moduler')}, "
                f"{_count(len(layout.places), 'plats', 'platser')}. "
                f"{_count(matched, 'driftplats', 'driftplatser')} i planen finns i anläggningen, "
                f"och {_count(given, 'sträcka', 'sträckor')} får sin längd ur den."
            ]
            if same:
                notes.append("Samma anläggning som redan finns; inget ändras.")
            notes += [f"CAD: {problem}" for problem in layout.problems[:5]]
            level = max([s.level for s in draft.sources] or [source.level])
            report = ImportReport(source=source.id, level=level, notes=notes)
            result = ImportResult(package=draft.package, report=report)
            review = _stage(db, draft, source, body, result, layout)
            preview = compare.preview(draft, fresh, source, result, review)
            return preview.model_copy(update={"lengths": 0 if same else given})

    def apply(
        self,
        meet_id: str,
        source_id: str,
        review: SourceReview,
        *,
        guard: Callable[[], None] | None = None,
    ) -> Draft:
        """Lägg in i utkastet only if the comparison is still current (PLAN-38)."""
        with self._transaction() as db:
            if guard is not None:
                guard()
            draft = self._draft(db, meet_id)
            # A different tab may already have applied this preview. Even
            # with no pending row the planner needs to see the new draft.
            _reviewed(draft, review.revision)
            row = db.execute(
                "SELECT p.source, p.body, p.result, a.layout FROM pending p "
                "LEFT JOIN pending_assembly a ON a.meet_id=p.meet_id WHERE p.meet_id=?",
                (meet_id,),
            ).fetchone()
            if row is None:
                raise PlanningError("Underlaget väntar inte längre. Lägg till det igen.")
            source = Source.model_validate_json(row[0])
            expected = _source_review(meet_id, draft.revision, row[0], row[2], row[3] or "")
            if source.id != source_id or review.fingerprint != expected.fingerprint:
                raise PlanningError("Underlaget väntar inte längre. Lägg till det igen.")
            db.execute("DELETE FROM pending WHERE meet_id=?", (meet_id,))
            if source.kind == SourceKind.STATION_OUTSIDE:
                return self._add_station(db, meet_id, source, bytes(row[1]))
            if source.kind == SourceKind.CAD_ASSEMBLY:
                db.execute("DELETE FROM pending_assembly WHERE meet_id=?", (meet_id,))
                if row[3] is None:
                    raise PlanningError("Anläggningen väntar inte längre. Lägg till den igen.")
                layout = AssemblyLayout.model_validate_json(row[3])
                return self._add_assembly(db, meet_id, source, bytes(row[1]), layout)
            result = ImportResult.model_validate_json(row[2])
            # Only applying a reviewed preview makes an explicit new transcription
            # the default for later imports. Previewing it never changes the draft.
            db.execute(
                "INSERT OR REPLACE INTO transcript_choice SELECT basis, work FROM transcript_page "
                "WHERE meet_id=? AND source_id=?",
                (meet_id, source_id),
            )
            return self._add(db, meet_id, source, bytes(row[1]), result)

    def _add_station(
        self, db: sqlite3.Connection, meet_id: str, source: Source, body: bytes
    ) -> Draft:
        """The station's outside among the sources (IMPORT-10). The same outside again changes
        nothing (IMPORT-31); a new one for the same station gets the next number, and a place
        coupled to the station follows it into the next version."""
        draft = self._draft(db, meet_id)
        updated = self._with_station(db, draft, source, body)
        if updated is draft:
            return draft
        answers = {q.id: q.answer for q in draft.questions if q.answer is not None}
        return self._save(db, _replay(updated, answers))

    @staticmethod
    def _with_station(db: sqlite3.Connection, draft: Draft, source: Source, body: bytes) -> Draft:
        """Share source handling with H28. Save the outside and its coupling in one revision."""
        meet_id = draft.meet.id
        outside = StationOutside.model_validate_json(body)
        before = next(
            (s for s in draft.stations if s.outside.station_id == outside.station_id), None
        )
        if before is not None and before.outside == outside:
            return draft
        if before is not None:
            db.execute(
                "DELETE FROM source_file WHERE meet_id=? AND source_id=?", (meet_id, before.source)
            )
        db.execute(
            "INSERT OR REPLACE INTO source_file VALUES (?, ?, ?)", (meet_id, source.id, body)
        )
        kept = StationVersion(
            version=(before.version + 1) if before else 1, source=source.id, outside=outside
        )
        stations = [s for s in draft.stations if s.outside.station_id != outside.station_id]
        sources = [s for s in draft.sources if before is None or s.id != before.source]
        return draft.model_copy(
            update={"stations": [*stations, kept], "sources": [*sources, source]}
        )

    def _add_assembly(
        self,
        db: sqlite3.Connection,
        meet_id: str,
        source: Source,
        body: bytes,
        layout: AssemblyLayout,
    ) -> Draft:
        """CAD:s anläggning among the sources (CAD-11): kept as it came, also beside the package
        as its attachment, so that it goes with the versions to the Pi (CAD-12). The same
        assembly again changes nothing; a new one takes the place of the one before."""
        draft = self._draft(db, meet_id)
        before = draft.assembly
        if before is not None and any(
            s.id == before.source and s.sha256 == source.sha256 for s in draft.sources
        ):
            return draft
        for old in [s for s in draft.sources if s.kind == SourceKind.CAD_ASSEMBLY]:
            db.execute("DELETE FROM source_file WHERE meet_id=? AND source_id=?", (meet_id, old.id))
        db.execute(
            "INSERT OR REPLACE INTO source_file VALUES (?, ?, ?)", (meet_id, source.id, body)
        )
        db.execute(
            "INSERT OR IGNORE INTO attachment_file VALUES (?, ?, ?, ?)",
            (source.sha256, assembly.MEDIA_TYPE, body, datetime.now(UTC).timestamp()),
        )
        return self._save(db, _with_assembly(draft, source, layout))

    def add_source(self, meet_id: str, source: Source, body: bytes, result: ImportResult) -> Draft:
        """A source read by Integrationer comes into the draft at once."""
        with self._transaction() as db:
            return self._add(db, meet_id, source, body, result)

    def _add(
        self,
        db: sqlite3.Connection,
        meet_id: str,
        source: Source,
        body: bytes,
        result: ImportResult,
    ) -> Draft:
        """A new planning file takes the place of the one before; the planner's changes and
        answers stay (principle 7)."""
        draft = self._draft(db, meet_id)
        for old in [s for s in draft.sources if s.kind == source.kind]:
            db.execute("DELETE FROM source_file WHERE meet_id=? AND source_id=?", (meet_id, old.id))
        db.execute(
            "INSERT OR REPLACE INTO source_file VALUES (?, ?, ?)", (meet_id, source.id, body)
        )
        return self._save(db, _laid_in(draft, source, result))

    def add_sections(
        self,
        meet_id: str,
        given: AddSections,
        *,
        guard: Callable[[], None] | None = None,
    ) -> Draft:
        """Validate the whole path before writing any of it, under the revision lock."""
        with self._decision(meet_id, given.revision, guard) as (db, draft):
            if draft.package is None:
                raise PlanningError("Lägg till underlag först.")
            try:
                added = routes.from_path(draft.package, given)
            except routes.InvalidPath as error:
                raise PlanningError(str(error)) from error
            updated = draft.model_copy(update={"added_sections": [*draft.added_sections, *added]})
            answers = {q.id: q.answer for q in draft.questions if q.answer is not None}
            return self._save(db, _replay(updated, answers))

    def change(
        self,
        meet_id: str,
        *changes: Change,
        revision: int | None = None,
        guard: Callable[[], None] | None = None,
    ) -> Draft:
        """The planner's changes, kept in order; the last change per field counts. Made against
        a revision that is no longer the draft's, they are refused (PLAN-38)."""
        with self._transaction() as db:
            if guard is not None:
                guard()
            draft = self._draft(db, meet_id)
            if revision is not None and revision != draft.revision:
                raise StaleDraft(
                    "Någon annan har sparat utkastet under tiden. Det nya utkastet visas, med "
                    "dina ändringar ovanpå. Titta igenom dem och spara igen."
                )
            return self._change(db, draft, changes)

    def set_instructions(
        self, meet_id: str, revision: int, name: str, data: bytes, guard: Callable[[], None]
    ) -> Draft:
        """Save the attachment and the change together. A late upload leaves neither behind."""
        with self._transaction() as db:
            guard()
            draft = self._draft(db, meet_id)
            _reviewed(draft, revision)
            pdf = Attachment(
                id="instruktioner",
                kind=AttachmentKind.INSTRUCTIONS,
                filename=name,
                media_type=PDF,
                size=len(data),
                sha256=_keep_file(db, data, PDF),
            )
            return self._change(db, draft, (InstructionsChange(instructions="pdf", pdf=pdf),))

    def _change(self, db: sqlite3.Connection, draft: Draft, changes: tuple[Change, ...]) -> Draft:
        if draft.package is None:
            raise PlanningError("Lägg till underlag först.")
        known = _things(draft.package)
        known["confirm"] = {fact.ref for fact in draft.facts}
        kept = list(draft.changes)
        for change in changes:
            kind, target = _target(change)
            if isinstance(change, ClockChange):
                _check_clock(change)
            elif isinstance(change, RemoteAreaChange):
                _check_area(draft.package, change)
            elif isinstance(change, DefaultTracksChange):
                _check_defaults(draft.package, change)
            elif isinstance(change, YardChange):
                _check_destinations(draft.package, change)
            elif target not in known[kind]:
                raise PlanningError("Det finns inte i utkastet.")
            _check_value(draft.package, change)
            pool = {s.outside.station_id for s in draft.stations}
            if isinstance(change, StationChange) and change.station not in {None, *pool}:
                raise PlanningError("Stationen finns inte bland underlagen.")
            if isinstance(change, StationChange) and any(
                p.id == change.place and p.part_of for p in draft.package.places
            ):
                raise PlanningError(
                    "Driftplatsen är en del av en station och följer stationens koppling. "
                    "Koppla stationen till sin egen driftplats."
                )
            kept = [c for c in kept if _target(c) != (kind, target)] + [change]
        answers = {q.id: q.answer for q in draft.questions if q.answer is not None}
        draft = _replay(draft.model_copy(update={"changes": kept}), answers)
        assert draft.package is not None
        faces = [a for a in draft.package.attachments if a.kind == AttachmentKind.CLOCK_FACE]
        if len(faces) > MAX_FACES:
            raise PlanningError("Träffen har redan 20 urtavlor. Ta bort några först.")
        touched = {_train_of(draft.package, c) for c in changes} - {None}
        for train in draft.package.trains:
            if train.id in touched and not driftchanges.in_order(train.calls):
                raise PlanningError(f"Tiderna för tåg {train.number} kommer inte i ordning.")
        return self._save(db, draft)

    @contextmanager
    def _decision(
        self, meet_id: str, revision: int, guard: Callable[[], None] | None
    ) -> Iterator[tuple[sqlite3.Connection, Draft]]:
        """Validate the reviewed draft and its home under the same lock as the write."""
        with self._transaction() as db:
            if guard is not None:
                guard()
            draft = self._draft(db, meet_id)
            _reviewed(draft, revision)
            yield db, draft

    def let_stand(
        self,
        meet_id: str,
        deviation: Id,
        given: LetStand,
        *,
        guard: Callable[[], None] | None = None,
    ) -> Draft:
        """Låt stå (PLAN-36): the deviation is put aside until the calls it is about change."""
        with self._decision(meet_id, given.revision, guard) as (db, draft):
            found = next(
                (d for d in deviations(draft.package, {}) if d.id == deviation)
                if draft.package
                else iter(()),
                None,
            )
            if found is None:
                raise PlanningError("Avvikelsen finns inte längre.")
            if found.fingerprint != given.fingerprint:
                raise PlanningError("Tåget har ändrats sedan avvikelsen visades. Titta igen.")
            kept = {**draft.let_stand, deviation: given.fingerprint}
            return self._save(db, draft.model_copy(update={"let_stand": kept}))

    def take_back(
        self,
        meet_id: str,
        deviation: Id,
        given: LetStand,
        *,
        guard: Callable[[], None] | None = None,
    ) -> Draft:
        """Ta tillbaka a Låt stå."""
        with self._decision(meet_id, given.revision, guard) as (db, draft):
            if deviation not in draft.let_stand:
                raise PlanningError("Avvikelsen står inte som lämnad.")
            if draft.let_stand[deviation] != given.fingerprint:
                raise PlanningError("Tåget har ändrats sedan avvikelsen visades. Titta igen.")
            kept = {k: v for k, v in draft.let_stand.items() if k != deviation}
            return self._save(db, draft.model_copy(update={"let_stand": kept}))

    def double_track(
        self,
        meet_id: str,
        section: Id,
        answer: DoubleTrackAnswer,
        *,
        guard: Callable[[], None] | None = None,
    ) -> Draft:
        """Dubbelspårsfrågan (PLAN-35): Ja makes the section double track, as the planner's
        change; Nej is kept with the fingerprint of the trains on it."""
        # Keep the potentially long traffic check outside the writer. Compare
        # its revision again under the lock before either answer is saved.
        seen = self.draft(meet_id)
        _reviewed(seen, answer.revision)
        asked = next((q for q in review(seen).double_track if q.section == section), None)
        if asked is None:
            raise PlanningError("Frågan ställs inte längre.")
        if asked.fingerprint != answer.fingerprint:
            raise PlanningError("Tågen på sträckan har ändrats sedan frågan ställdes. Titta igen.")
        with self._decision(meet_id, answer.revision, guard) as (db, draft):
            if answer.double:
                change = SectionTracksChange(section=section, tracks=TrackKind.DOUBLE)
                return self._change(db, draft, (change,))
            declined = {**draft.double_track_declined, section: answer.fingerprint}
            return self._save(db, draft.model_copy(update={"double_track_declined": declined}))

    def answer(
        self, meet_id: str, answer: Answer, *, guard: Callable[[], None] | None = None
    ) -> Draft:
        with self._transaction() as db:
            if guard is not None:
                guard()
            draft = self._draft(db, meet_id)
            _reviewed(draft, answer.revision)
            question = next((q for q in draft.questions if q.id == answer.question), None)
            if question is None:
                raise PlanningError("Frågan finns inte.")
            if answer.value not in {a.value for a in question.alternatives}:
                raise PlanningError("Svaret är inte ett av alternativen.")
            answers = {q.id: q.answer for q in draft.questions if q.answer is not None}
            answers[question.id] = answer.value
            return self._save(db, _replay(draft, answers))

    def reviewed_changes(self, meet_id: str, revision: int) -> list[str]:
        """Check the frozen revision again with the shared file write-locked by Synk (H81).
        Record exactly which changes were in this draft, even if the home moves later (H4)."""
        draft = self.draft(meet_id)
        _reviewed(draft, revision)
        return [item.id for item in draft.taken if item.applied]

    def freeze(self, meet_id: str, *, revision: int | None = None) -> MeetPackage:
        """The draft as the next version, with the traffic check's findings in it. Synk keeps
        it and gives it its number (SYNK-08)."""
        with self._reading() as db:
            draft = self._draft(db, meet_id)
        if revision is not None:
            _reviewed(draft, revision)
        if draft.package is None:
            raise PlanningError("Lägg till underlag innan du publicerar.")
        found = review(draft)
        if found.blocking:
            raise PlanningError("Rätta det här innan du publicerar: " + " ".join(found.blocking))
        return MeetPackage.model_validate(
            draft.package.model_copy(
                update={"meet": draft.meet, "findings": found.findings}
            ).model_dump(mode="json")
        )

    # --- Förslag från Drift (4.4, PLAN-03) ------------------------------------------------------

    def propose_station(
        self,
        meet_id: str,
        version: int,
        place: str,
        made: datetime,
        given: StationProposed,
        *,
        guard: Callable[[], None] | None = None,
    ) -> None:
        """H28. A redelivery, also after a later answer, never reopens the question."""
        outside = given.outside.for_plan()
        key = checksum(
            {"version": version, "place": place, "outside": outside.model_dump(mode="json")}
        )
        proposal = StationProposal(
            id=f"station-{key[:32]}",
            meet=meet_id,
            version=version,
            place=place,
            place_code=given.place_code,
            place_name=given.place_name,
            made=made,
            outside=outside,
        )
        with self._transaction() as db:
            if guard is not None:
                guard()
            if db.execute("SELECT 1 FROM meet WHERE id=?", (meet_id,)).fetchone():
                db.execute(
                    "INSERT OR IGNORE INTO station_proposal VALUES (?, ?, ?, ?)",
                    (meet_id, proposal.id, made.timestamp(), proposal.model_dump_json()),
                )

    def station_proposals(self, meet_id: str) -> list[StationProposal]:
        with self._reading() as db:
            self._draft(db, meet_id)
            return self._station_proposals(db, meet_id)

    @staticmethod
    def _station_proposals(db: sqlite3.Connection, meet_id: str) -> list[StationProposal]:
        return [
            StationProposal.model_validate_json(body)
            for (body,) in db.execute(
                "SELECT body FROM station_proposal WHERE meet_id=? ORDER BY made DESC, id",
                (meet_id,),
            )
        ]

    def answer_station(
        self,
        meet_id: str,
        proposal_id: str,
        revision: int,
        *,
        take: bool,
        guard: Callable[[], None],
    ) -> Draft | StationProposal:
        """Review and apply against the same draft under one write lock (H28, H81)."""
        with self._transaction() as db:
            guard()
            draft = self._draft(db, meet_id)
            _reviewed(draft, revision)
            row = db.execute(
                "SELECT body FROM station_proposal WHERE meet_id=? AND id=?",
                (meet_id, proposal_id),
            ).fetchone()
            if row is None:
                raise UnknownProposal("Stationsförslaget finns inte.")
            proposal = StationProposal.model_validate_json(row[0])
            if proposal.status != ProposalStatus.WAITING:
                raise PlanningError("Förslaget är redan besvarat.")
            if take:
                draft = self._take_station(db, draft, proposal)
            status = ProposalStatus.TAKEN if take else ProposalStatus.REJECTED
            answer = proposal.model_copy(update={"status": status, "answered": datetime.now(UTC)})
            db.execute(
                "UPDATE station_proposal SET body=? WHERE meet_id=? AND id=?",
                (answer.model_dump_json(), meet_id, proposal_id),
            )
            return draft if take else answer

    def _take_station(
        self, db: sqlite3.Connection, draft: Draft, proposal: StationProposal
    ) -> Draft:
        outside = proposal.outside
        station_id = outside.station_id
        places = draft.package.places if draft.package else []
        place = next((p for p in places if p.id == proposal.place), None)
        if (
            place is None
            or place.part_of is not None
            or place.kind == PlaceKind.HALT
            or (place.name, place.code) != (proposal.place_name, proposal.place_code)
        ):
            raise PlanningError("Driftplatsen har ändrats eller saknas. Kontrollera den i Data.")
        if place.station is not None and place.station.station_id != station_id:
            raise PlanningError("En annan station är redan kopplad till driftplatsen. Se Data.")
        if any(s.outside.station_id == station_id and s.outside != outside for s in draft.stations):
            raise PlanningError("Utkastet har en annan utsida för stationen. Granska den i Data.")
        if any(
            p.id != place.id
            and p.part_of is None
            and p.station
            and p.station.station_id == station_id
            for p in places
        ):
            raise PlanningError("Stationen är redan kopplad till en annan driftplats. Se Data.")
        body = canonical_json(outside.model_dump(mode="json"))
        digest = hashlib.sha256(body).hexdigest()
        source = Source(
            id=f"u-{digest[:12]}",
            kind=SourceKind.STATION_OUTSIDE,
            filename=f"{slug(outside.name)}.station.json",
            size=len(body),
            sha256=digest,
            level=draft.report.level if draft.report else 4,
            added=datetime.now(UTC),
        )
        updated = self._with_station(db, draft, source, body)
        if place.station is not None and updated is draft:
            return draft
        return self._change(db, updated, (StationChange(place=place.id, station=station_id),))

    def propose(
        self,
        meet_id: str,
        version: int,
        change_id: str,
        change: DriftChange,
        train_number: str | None,
        *,
        copied_number: str | None = None,
        names: ChangeNames | None = None,
        guard: Callable[[], None] | None = None,
    ) -> None:
        """A driftändring becomes a proposal for the next version. A meet Planering does not
        have, such as Provbanan, has none; the same change twice is one proposal."""
        with self._transaction() as db:
            if guard is not None:
                guard()
            if db.execute("SELECT 1 FROM meet WHERE id=?", (meet_id,)).fetchone() is None:
                return
            now = datetime.now(UTC)
            proposal = Proposal(
                id=change_id,
                meet=meet_id,
                version=version,
                change=change,
                train_number=train_number,
                copied_number=copied_number,
                names=names,
                made=now,
            )
            db.execute(
                "INSERT OR IGNORE INTO proposal VALUES (?, ?, ?, ?)",
                (meet_id, change_id, now.timestamp(), proposal.model_dump_json()),
            )

    def proposals(self, meet_id: str) -> list[Proposal]:
        """The proposals, newest first."""
        with self._reading() as db:
            self._draft(db, meet_id)
            return [
                Proposal.model_validate_json(body)
                for (body,) in db.execute(
                    "SELECT body FROM proposal WHERE meet_id=? ORDER BY made DESC, id",
                    (meet_id,),
                )
            ]

    def answers(self, meet_id: str) -> dict[str, ProposalStatus]:
        """Planering's answer to each driftändring, for Drift to show (4.4)."""
        try:
            return {p.id: p.status for p in self.proposals(meet_id)}
        except UnknownMeet:
            return {}

    def withdraw(
        self, meet_id: str, change_id: str, *, guard: Callable[[], None] | None = None
    ) -> None:
        """Släppt in Drift before Planering answered: no longer a proposal. One taken stays in
        the draft; the planner decides about it there."""
        with self._transaction() as db:
            if guard is not None:
                guard()
            proposal = self._find(db, meet_id, change_id)
            if proposal is not None and proposal.status == ProposalStatus.WAITING:
                self._answer(db, proposal, ProposalStatus.WITHDRAWN)

    def take(
        self,
        meet_id: str,
        change_id: str,
        revision: int,
        *,
        guard: Callable[[], None] | None = None,
    ) -> Draft:
        """Ta med: the change is laid on the draft, and stays there when the sources are read
        again. It is made the same way as in Drift (core/changes.py)."""
        with self._decision(meet_id, revision, guard) as (db, draft):
            proposal = self._proposal(db, meet_id, change_id)
            if proposal.status != ProposalStatus.WAITING:
                raise PlanningError("Förslaget är redan besvarat.")
            if draft.package is None:
                raise PlanningError("Lägg till underlag först.")
            try:
                package = driftchanges.apply(draft.package, proposal.change, proposal.id)
            except driftchanges.ChangeError as error:
                raise PlanningError(
                    f"Förslaget går inte att ta med i utkastet: {TEXT_SV[error.reason]}"
                ) from error
            draft = draft.model_copy(
                update={
                    "package": package,
                    "taken": [*draft.taken, TakenChange(id=proposal.id, change=proposal.change)],
                }
            )
            saved = self._save(db, draft)
            self._answer(db, proposal, ProposalStatus.TAKEN)
            return saved

    def reject(
        self,
        meet_id: str,
        change_id: str,
        revision: int,
        *,
        guard: Callable[[], None] | None = None,
    ) -> Proposal:
        """Avslå: the next version is made without it. Drift sees the answer."""
        with self._decision(meet_id, revision, guard) as (db, _):
            proposal = self._proposal(db, meet_id, change_id)
            if proposal.status != ProposalStatus.WAITING:
                raise PlanningError("Förslaget är redan besvarat.")
            return self._answer(db, proposal, ProposalStatus.REJECTED)

    @staticmethod
    def _find(db: sqlite3.Connection, meet_id: str, change_id: str) -> Proposal | None:
        row = db.execute(
            "SELECT body FROM proposal WHERE meet_id=? AND id=?", (meet_id, change_id)
        ).fetchone()
        return None if row is None else Proposal.model_validate_json(row[0])

    def _proposal(self, db: sqlite3.Connection, meet_id: str, change_id: str) -> Proposal:
        found = self._find(db, meet_id, change_id)
        if found is None:
            raise UnknownProposal("Förslaget finns inte.")
        return found

    @staticmethod
    def _answer(db: sqlite3.Connection, proposal: Proposal, status: ProposalStatus) -> Proposal:
        answered = proposal.model_copy(update={"status": status, "answered": datetime.now(UTC)})
        db.execute(
            "UPDATE proposal SET body=? WHERE meet_id=? AND id=?",
            (answered.model_dump_json(), proposal.meet, proposal.id),
        )
        return answered

    # --- Files beside the package (Attachment) ------------------------------------------------

    def keep_file(self, body: bytes, media_type: str) -> str:
        """A file the package carries beside it, such as the general instructions as PDF
        (PLAN-40), kept by its checksum. The same file twice is kept once."""
        with self._transaction() as db:
            return _keep_file(db, body, media_type)

    # Originals never go into the public attachment store. A checksum alone cannot
    # address a document. Keep older editions for published versions and linked hubs.
    def original(self, meet: str, duty: str, digest: str) -> bytes | None:
        with self._reading() as db:
            row = db.execute(
                "SELECT body FROM duty_original WHERE meet_id=? AND duty_id=? AND sha256=?",
                (meet, duty, digest),
            ).fetchone()
        if row is None:
            return None
        data = bytes(row[0])
        return data if hashlib.sha256(data).hexdigest() == digest else None

    def keep_original(self, meet: str, duty: str, data: bytes) -> None:
        """A checked original arriving beside a version or draft, also before the Pi is home."""
        with self._transaction() as db:
            db.execute(
                "INSERT OR REPLACE INTO duty_original VALUES (?, ?, ?, ?)",
                (meet, duty, hashlib.sha256(data).hexdigest(), data),
            )

    def set_original(
        self,
        meet_id: str,
        duty_id: str,
        revision: int,
        data: bytes | None,
        *,
        guard: Callable[[], None] | None = None,
    ) -> Draft:
        """The duty, its original and the home must still belong to the same review."""
        with self._decision(meet_id, revision, guard) as (db, draft):
            package = draft.package
            if package is None or sum(d.id == duty_id for d in package.duties) != 1:
                raise UnknownMeet("Tjänsten finns inte i utkastet.")
            digest = None
            if data is not None:
                digest = hashlib.sha256(data).hexdigest()
                db.execute(
                    "INSERT OR REPLACE INTO duty_original VALUES (?, ?, ?, ?)",
                    (meet_id, duty_id, digest, data),
                )
            duties = [
                d.model_copy(update={"original_sha256": digest}) if d.id == duty_id else d
                for d in package.duties
            ]
            changed = package.model_copy(update={"duties": duties})
            return self._save(db, draft.model_copy(update={"package": changed}))

    def add_clock_faces(
        self,
        meet_id: str,
        revision: int,
        chosen: list[tuple[bytes, ClockPack]],
        *,
        single: bool,
        filename: str,
        actor: str,
        guard: Callable[[], None],
    ) -> Draft:
        """F13. File, confirmation and selection are part of the same draft change."""
        with self._decision(meet_id, revision, guard) as (db, draft):
            changes = []
            at = datetime.now(UTC).isoformat()
            for body, pack in chosen:
                use_name = single and filename.lower().endswith(".tmclock")
                face = Attachment(
                    id=pack.id,
                    kind=AttachmentKind.CLOCK_FACE,
                    filename=filename if use_name else f"{pack.id}.tmclock",
                    media_type=CLOCK_MEDIA,
                    size=len(body),
                    sha256=_keep_file(db, body, CLOCK_MEDIA),
                )
                changes.append(ClockChange(clock="add", face=pack.id, attachment=face))
                db.execute(
                    "INSERT OR REPLACE INTO clock_right VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (meet_id, pack.id, pack.name, filename, actor, at, json.dumps(pack.warnings)),
                )
            # _change also checks the total face limit. Any error rolls back all three writes.
            return self._change(db, draft, tuple(changes))

    def clock_choice(
        self,
        meet_id: str,
        given: ClockRemove | ClockStyleChoice,
        guard: Callable[[], None],
    ) -> Draft:
        """A face with the same id may have been replaced by another planner."""
        with self._decision(meet_id, given.revision, guard) as (db, draft):
            if draft.package is None:
                raise PlanningError("Lägg till underlag först.")
            face = given.face if isinstance(given, ClockRemove) else style_id(given.style)
            if face is not None and not any(
                a.id == face and a.kind == AttachmentKind.CLOCK_FACE
                for a in draft.package.attachments
            ):
                raise UnknownClockFace("Urtavlan finns inte.")
            if isinstance(given, ClockStyleChoice):
                return self._change(db, draft, (ClockChange(clock="style", style=given.style),))
            changes = [ClockChange(clock="remove", face=given.face)]
            if f"custom:{given.face}" in draft.package.clock.styles:
                changes.append(ClockChange(clock="style", style="analog"))
            db.execute(
                "DELETE FROM clock_right WHERE meet_id=? AND face_id=?", (meet_id, given.face)
            )
            return self._change(db, draft, tuple(changes))

    def preview_clock(self, meet_id: str, face: str, revision: int) -> ClockPack:
        """Only the approved file in this draft, never a file by its id or digest alone."""
        with self._reading() as db:
            draft = self._draft(db, meet_id)
            _reviewed(draft, revision)
            attachments = draft.package.attachments if draft.package else []
            saved = next(
                (a for a in attachments if a.kind == AttachmentKind.CLOCK_FACE and a.id == face),
                None,
            )
            if (
                not saved
                or not db.execute(
                    "SELECT 1 FROM clock_right WHERE meet_id=? AND face_id=?", (meet_id, face)
                ).fetchone()
            ):
                raise UnknownClockFace("Urtavlan finns inte.")
            row = db.execute(
                "SELECT body FROM attachment_file WHERE sha256=? AND media_type=?",
                (saved.sha256, CLOCK_MEDIA),
            ).fetchone()
        if row is None:
            raise PlanningError("Klockfilen saknas.")
        try:
            pack = read_pack(bytes(row[0]))
        except ClockPackError as error:
            raise PlanningError("Klockfilen gick inte att läsa.") from error
        if pack.id != face or pack.sha256 != saved.sha256:
            raise PlanningError("Klockfilen stämmer inte med utkastet.")
        return pack

    def clock_stamps(self, meet_id: str) -> ClockStamps:
        with self._reading() as db:
            revision = self._draft(db, meet_id).revision
            rows = db.execute(
                "SELECT face_id, name, filename, actor, at, warnings FROM clock_right "
                "WHERE meet_id=? ORDER BY face_id",
                (meet_id,),
            ).fetchall()
        return ClockStamps(
            revision=revision,
            faces=[
                ClockStamp(
                    id=row[0],
                    name=row[1],
                    filename=row[2],
                    by=row[3],
                    at=datetime.fromisoformat(row[4]),
                    warnings=json.loads(row[5]),
                )
                for row in rows
            ],
        )

    def file(self, digest: str) -> tuple[str, bytes] | None:
        """The file with the checksum, as kept: its media type and its bytes."""
        with self._reading() as db:
            row = db.execute(
                "SELECT media_type, body FROM attachment_file WHERE sha256=?", (digest,)
            ).fetchone()
        return None if row is None else (str(row[0]), bytes(row[1]))

    # --- Inside ------------------------------------------------------------------------------

    @staticmethod
    def _draft(db: sqlite3.Connection, meet_id: str) -> Draft:
        row = db.execute("SELECT draft FROM meet WHERE id=?", (meet_id,)).fetchone()
        if row is None:
            raise UnknownMeet("Träffen finns inte.")
        return Draft.model_validate_json(row[0])

    @staticmethod
    def _save(db: sqlite3.Connection, draft: Draft) -> Draft:
        """Save the draft as its next revision (PLAN-38)."""
        saved = draft.model_copy(update={"revision": draft.revision + 1})
        db.execute(
            "UPDATE meet SET summary=?, draft=? WHERE id=?",
            (_summary(saved), saved.model_dump_json(), saved.meet.id),
        )
        return saved


def _source_review(meet: str, revision: int, source: str, result: str, layout: str) -> SourceReview:
    """Bind the comparison to this meet and the exact records waiting in SQLite.
    A file's id alone can be reused by a new read. JSON contains no literal NULs.
    This is an equality check, not an access credential.
    """
    digest = hashlib.sha256()
    for part in (meet, str(revision), source, result, layout):
        digest.update(part.encode())
        digest.update(b"\0")
    return SourceReview(revision=revision, fingerprint=digest.hexdigest())


def _stage(
    db: sqlite3.Connection,
    draft: Draft,
    source: Source,
    body: bytes,
    result: ImportResult,
    layout: AssemblyLayout | None = None,
) -> SourceReview:
    meet = draft.meet.id
    raw, parsed = source.model_dump_json(), result.model_dump_json()
    drawing = layout.model_dump_json() if layout else ""
    db.execute("INSERT OR REPLACE INTO pending VALUES (?, ?, ?, ?)", (meet, raw, body, parsed))
    db.execute("DELETE FROM pending_assembly WHERE meet_id=?", (meet,))
    if drawing:
        db.execute("INSERT INTO pending_assembly VALUES (?, ?)", (meet, drawing))
    return _source_review(meet, draft.revision, raw, parsed, drawing)


def _reviewed(draft: Draft, revision: int) -> None:
    if revision != draft.revision:
        raise StaleDraft("Utkastet har ändrats. Granska det nya underlaget och välj igen.")


def _keep_file(db: sqlite3.Connection, body: bytes, media_type: str) -> str:
    digest = hashlib.sha256(body).hexdigest()
    db.execute(
        "INSERT OR IGNORE INTO attachment_file VALUES (?, ?, ?, ?)",
        (digest, media_type, body, datetime.now(UTC).timestamp()),
    )
    return digest


def _count(n: int, one: str, many: str) -> str:
    return f"{n} {one if n == 1 else many}"


def _summary(draft: Draft) -> str:
    package = draft.package
    return MeetSummary(
        meet=draft.meet,
        level=max((s.level for s in draft.sources), default=None),
        places=len(package.places) if package else 0,
        trains=len(package.trains) if package else 0,
        sources=len(draft.sources),
        questions=sum(q.answer is None for q in draft.questions),
    ).model_dump_json()


def _target(change: Change) -> tuple[str, Id]:
    """Which field of which thing a change sets."""
    if isinstance(change, TrafficWeekChange):
        return "meet", "traffic_week"
    if isinstance(change, ClockChange):
        if change.clock == "style":
            return "clock-style", "style"
        return "clock", change.face or ""
    if isinstance(change, PlaceChange):
        return "place", change.place
    if isinstance(change, DefaultTracksChange):
        return "default_tracks", change.defaults_at
    if isinstance(change, YardChange):
        return "destinations", json.dumps([change.place, change.track])
    if isinstance(change, DutyVehicleChange):
        return f"duty.{change.vehicle_field}", "/".join(
            (change.duty, change.train, change.from_call, change.to_call)
        )
    if isinstance(change, SectionTracksChange):
        return "tracks", change.section
    if isinstance(change, CallChange):
        return f"call.{change.field}", change.call
    if isinstance(change, TrainChange):
        return f"train.{change.field}", change.train
    if isinstance(change, TrainDaysChange):
        return "train.days", change.train
    if isinstance(change, ConfirmChange):
        return "confirm", change.confirm
    if isinstance(change, StationChange):
        return "station", change.place
    if isinstance(change, InstructionsChange):
        return "instructions", _instructions_target(change)
    if isinstance(change, RemoteAreaChange):
        return "remote_area", change.remote_area
    return "section", change.section


def _instructions_target(change: InstructionsChange) -> str:
    """The text in one language, or the PDF: the last change to each counts."""
    return "pdf" if change.instructions == "pdf" else f"text:{change.language.value}"


def _duty_parts(package: MeetPackage) -> dict[str, int]:
    """Only unambiguous legs. Stable IDs cannot contain / and order may change on import."""
    parts: dict[str, int] = {}
    for duty in package.duties:
        for i, leg in enumerate(duty.legs):
            key = "/".join((duty.id, leg.train, leg.from_call, leg.to_call))
            parts[key] = -1 if key in parts else i
    return {key: i for key, i in parts.items() if i >= 0}


def _things(package: MeetPackage) -> dict[str, set[Id]]:
    """What each kind of change may point at in the draft."""
    places = {p.id for p in package.places}
    sections = {s.id for s in package.sections}
    calls = {c.id for t in package.trains for c in t.calls}
    trains = {t.id for t in package.trains}
    kinds: dict[str, set[Id]] = {
        "meet": {"traffic_week"},
        "place": places,
        "station": places,
        "tracks": sections,
        "section": sections,
    }
    kinds.update({f"call.{field}": calls for field in ("arrival", "departure", "track")})
    kinds.update({f"train.{field}": trains for field in ("number", "note", "days")})
    legs = set(_duty_parts(package))
    kinds.update({f"duty.{field}": legs for field in ("locomotive", "dcc_address", "consist")})
    kinds["instructions"] = {"pdf", *(f"text:{language.value}" for language in Language)}
    return kinds


def _check_clock(change: ClockChange) -> None:
    """A clock change names a pack, or a style analog or custom:<id>."""
    if change.clock == "add":
        attachment = change.attachment
        if (
            change.face is None
            or attachment is None
            or attachment.id != change.face
            or attachment.kind != AttachmentKind.CLOCK_FACE
            or attachment.media_type != "application/zip"
        ):
            raise PlanningError("Urtavlan ska vara ett klockpaket.")
    elif change.clock == "style":
        style = change.style or ""
        if style != "analog" and not style.startswith("custom:"):
            raise PlanningError("Klockans stil ska vara analog eller en egen urtavla.")
    elif change.face is None:
        raise PlanningError("Urtavlan saknas.")


def _apply_clock(
    package: MeetPackage, attachments: list[Attachment], changes: list[Change]
) -> tuple[list[Attachment], Clock]:
    """The clock packs come only from the planner's changes, replayed in order. A style that
    points at a face that is gone falls back to the built-in analog clock."""
    others = [a for a in attachments if a.kind != AttachmentKind.CLOCK_FACE]
    faces: dict[str, Attachment] = {}
    style = "analog"
    for change in changes:
        if not isinstance(change, ClockChange):
            continue
        if change.clock == "add" and change.face and change.attachment is not None:
            faces[change.face] = change.attachment
        elif change.clock == "remove" and change.face:
            faces.pop(change.face, None)
            if style == f"custom:{change.face}":
                style = "analog"
        elif change.clock == "style" and change.style:
            style = change.style
    if style.startswith("custom:") and style.removeprefix("custom:") not in faces:
        style = "analog"
    styles = [style]
    if "digital" in package.clock.styles and style != "digital":
        styles.append("digital")
    clock = package.clock.model_copy(update={"styles": styles, "faces": list(faces)})
    return others + list(faces.values()), clock


def _check_defaults(package: MeetPackage, change: DefaultTracksChange) -> None:
    place = next((p for p in package.places if p.id == change.defaults_at), None)
    if place is None:
        raise PlanningError("Driftplatsen finns inte i utkastet.")
    tracks = {t.name for t in place.tracks}
    types = {t.train_type for t in package.trains}
    seen = set()
    for rule in change.default_tracks:
        if rule.track not in tracks:
            raise PlanningError(f"Spåret {rule.track} finns inte på {place.name}.")
        if rule.train_type is not None and rule.train_type not in types:
            raise PlanningError(f"Tågslaget {rule.train_type} finns inte i planen.")
        key = (rule.track, rule.train_type, rule.towards)
        if key in seen:
            raise PlanningError("Välj samma standardspår bara en gång per tågslag och riktning.")
        seen.add(key)


def _check_destinations(package: MeetPackage, change: YardChange) -> None:
    places = {p.id: p for p in package.places}
    place = places.get(change.place)
    if not place or not any(track.name == change.track for track in place.tracks):
        raise PlanningError("Spåret finns inte längre på driftplatsen.")
    if any(goal not in places or goal == change.place for goal in change.destinations):
        raise PlanningError("Välj andra driftplatser i träffen som mål för spåret.")
    if len(set(change.destinations)) != len(change.destinations):
        raise PlanningError("Välj varje mål en gång per spår.")


def _check_value(package: MeetPackage, change: Change) -> None:
    """A time as TT:MM, a track the place has, and a train with a number."""
    if isinstance(change, CallChange) and change.value is not None:
        if change.field in ("arrival", "departure") and not _TIME.match(change.value):
            raise PlanningError("Skriv tiden som TT:MM, till exempel 06:15.")
        if change.field == "track":
            at = next(c.place for t in package.trains for c in t.calls if c.id == change.call)
            place = next(p for p in package.places if p.id == at)
            if place.tracks and change.value not in {t.name for t in place.tracks}:
                raise PlanningError(f"Spåret {change.value} finns inte på {place.name}.")
    if isinstance(change, TrainChange) and change.field == "number" and not change.value:
        raise PlanningError("Ett tåg måste ha ett nummer.")
    pdf = change.pdf if isinstance(change, InstructionsChange) else None
    if pdf is not None and (pdf.kind != AttachmentKind.INSTRUCTIONS or pdf.media_type != PDF):
        raise PlanningError("Instruktionerna läggs in som en PDF.")


def _check_area(package: MeetPackage, change: RemoteAreaChange) -> None:
    """A remote area (PLAN-33, FR2): known driftplatser, no halts, in no other area, that hang
    together along the line. With no name it is taken away."""
    if change.name is None:
        return
    places = {p.id: p for p in package.places}
    if not change.places:
        raise PlanningError("Ett fjärrområde har minst en driftplats.")
    for ref in change.places:
        place = places.get(ref)
        if place is None:
            raise PlanningError("Driftplatsen finns inte i utkastet.")
        if place.kind == PlaceKind.HALT:
            raise PlanningError(f"{place.name} är en hållplats och kan inte fjärrstyras.")
        other = next(
            (a for a in package.remote_areas if a.id != change.remote_area and ref in a.places),
            None,
        )
        if other is not None:
            raise PlanningError(f"{place.name} hör redan till fjärrområdet {other.name}.")
    if len(set(change.places)) != len(change.places):
        raise PlanningError("En driftplats står två gånger i fjärrområdet.")
    if not hangs_together(package, change.places):
        raise PlanningError("Fjärrområdet hänger inte ihop längs linjen.")


def _remote_areas(
    package: MeetPackage, places: dict[Id, Place], changes: list[Change]
) -> list[RemoteArea]:
    """The plan's remote areas after the planner's changes (PLAN-04, PLAN-33, FR49). A place in
    an area is planned as remote-controlled from it, not from another place; one taken out of
    every area is manned again."""
    areas = {area.id: area for area in package.remote_areas}
    for change in changes:
        if not isinstance(change, RemoteAreaChange):
            continue
        if change.name is None:
            areas.pop(change.remote_area, None)
            continue
        areas[change.remote_area] = RemoteArea(
            id=change.remote_area,
            name=change.name,
            places=[ref for ref in change.places if ref in places],
        )
    member = {ref: area.id for area in areas.values() for ref in area.places}
    for place_id, place in list(places.items()):
        if place_id in member:
            places[place_id] = place.model_copy(
                update={
                    "kind": PlaceKind.REMOTE,
                    "remote_area": member[place_id],
                    "remote_from": None,
                }
            )
        elif place.remote_area is not None:
            places[place_id] = place.model_copy(
                update={"kind": PlaceKind.MANNED, "remote_area": None}
            )
    return [area for area in areas.values() if area.places]


def _train_of(package: MeetPackage, change: Change) -> Id | None:
    """The train a call's time changes, whose times must still come in order."""
    if isinstance(change, CallChange) and change.field != "track":
        return next((t.id for t in package.trains for c in t.calls if c.id == change.call), None)
    return None


def _carry_defaults(draft: Draft, package: MeetPackage) -> tuple[list[Change], list[str]]:
    """Keep the order on reimport. Retire a lost target even if its id later returns."""
    before = {p.id: p for p in draft.package.places} if draft.package else {}
    after = {p.id: p for p in package.places}
    types = {t.train_type for t in package.trains}
    kept: list[Change] = []
    lost: list[str] = []
    for change in draft.changes:
        if not isinstance(change, DefaultTracksChange):
            kept.append(change)
            continue
        old = before.get(change.defaults_at)
        place = after.get(change.defaults_at)
        label = old.name[:100] if old else change.defaults_at
        if not place or not old or old.code != place.code:
            lost.append(f"Standardspår i {label} utgår. Platsen saknas eller har ny signatur.")
            continue
        tracks = {t.name for t in place.tracks}
        rules: list[DefaultTrack] = []
        for rule in change.default_tracks:
            if rule.track not in tracks:
                lost.append(
                    f"Standardspår {rule.track[:100]} i {label} följer inte med. Spåret saknas."
                )
            elif rule.train_type is not None and rule.train_type not in types:
                lost.append(
                    f"Standardspår {rule.track[:100]} i {label} följer inte med. "
                    f"Tågslaget {rule.train_type[:100]} saknas."
                )
            else:
                rules.append(rule)
        if rules or not change.default_tracks:
            kept.append(change.model_copy(update={"default_tracks": rules}))
    return kept, lost


def _laid_in(draft: Draft, source: Source, result: ImportResult) -> Draft:
    """The draft with the source in it, the meet's own name and dates kept, and the planner's
    changes and answers on top."""
    if result.checks_only:
        # Stationslistorna prövade mot planeringsfilen (IMPORT-27): the draft stays as it is;
        # the source is kept and its verdicts go with the report.
        report = draft.report or result.report
        if result.report.verdicts:
            report = report.model_copy(update={"verdicts": result.report.verdicts})
        return draft.model_copy(
            update={
                "sources": [s for s in draft.sources if s.kind != source.kind] + [source],
                "report": report,
            }
        )
    meet = draft.meet.model_copy(
        update={
            "traffic_week": result.package.meet.traffic_week,
            "first_date": draft.meet.first_date or result.package.meet.first_date,
            "last_date": draft.meet.last_date or result.package.meet.last_date,
        }
    )
    answers = {q.id: q.answer for q in draft.questions if q.answer is not None}
    # Once the leg is gone, never reattach its address to a later reuse of those IDs.
    parts = _duty_parts(result.package)
    kept, lost = _carry_defaults(draft, result.package)
    report = result.report.model_copy(update={"left_out": [*result.report.left_out, *lost]})
    fresh = Draft(
        meet=meet,
        imported_week=meet.traffic_week,
        revision=draft.revision,
        package=result.package.model_copy(update={"meet": meet}),
        facts=result.facts,
        rulebook=result.rulebook,
        sources=[s for s in draft.sources if s.kind != source.kind] + [source],
        questions=result.questions,
        report=report,
        changes=[c for c in kept if not isinstance(c, DutyVehicleChange) or _target(c)[1] in parts],
        taken=draft.taken,
        added_sections=draft.added_sections,
        double_track_declined=draft.double_track_declined,
        let_stand=draft.let_stand,
        stations=draft.stations,
        assembly=draft.assembly,
        # A newer Hubb may have added fields to this draft before handover (ST21).
        # Keep them when replacing the imported plan, just as on an ordinary edit.
        **(draft.model_extra or {}),
    )
    changed = _lay_taken(_replay(fresh, answers, previous=draft, replacing=draft.package))
    # Keep originals only across an identical duty and its exact referenced trains.
    # Never trust a checksum from a new source or infer a match by the printed number.
    if changed.package is None:
        return changed
    previous = {d.id: d for d in draft.package.duties} if draft.package else {}
    old_trains = {t.id: t for t in draft.package.trains} if draft.package else {}
    trains = {t.id: t for t in changed.package.trains}
    duties = []
    for duty in changed.package.duties:
        clean = duty.model_copy(update={"original_sha256": None})
        old = previous.get(duty.id)
        if (
            old
            and old.original_sha256
            and old.model_copy(update={"original_sha256": None}) == clean
            and all(
                leg.train in trains and old_trains.get(leg.train) == trains[leg.train]
                for leg in duty.legs
            )
        ):
            clean = old
        duties.append(clean)
    return changed.model_copy(
        update={"package": changed.package.model_copy(update={"duties": duties})}
    )


def _with_assembly(draft: Draft, source: Source, layout: AssemblyLayout) -> Draft:
    """The draft with CAD's assembly as its source, in place of any before (CAD-11)."""
    sources = [s for s in draft.sources if s.kind != SourceKind.CAD_ASSEMBLY] + [source]
    answers = {q.id: q.answer for q in draft.questions if q.answer is not None}
    updated = draft.model_copy(
        update={"sources": sources, "assembly": layout.model_copy(update={"source": source.id})}
    )
    return _replay(updated, answers, previous=draft)


def _lay_taken(draft: Draft) -> Draft:
    """The driftändringar taken from Drift, on the draft read anew. One that no longer fits the
    source, because what it pointed at is gone, is left out of the package but kept."""
    package = draft.package
    if package is None:
        return draft
    reviewed: list[TakenChange] = []
    for taken in draft.taken:
        try:
            package = driftchanges.apply(package, taken.change, taken.id)
        except driftchanges.ChangeError:
            applied = False
        else:
            applied = True
        reviewed.append(taken.model_copy(update={"applied": applied}))
    return draft.model_copy(update={"package": package, "taken": reviewed})


def _replay(
    draft: Draft,
    answers: Mapping[str, str],
    *,
    previous: Draft | None = None,
    replacing: MeetPackage | None = None,
) -> Draft:
    """The planner's changes and answers on top of what the sources gave. The stations are
    coupled anew each time, their parts first (PLAN-34), so that a change to a part's place
    counts as one to any other place."""
    package = draft.package
    if package is None:
        return draft
    # What earlier couplings made is undone here and made again from the changes below.
    made = {p.id for p in package.places if PART_SOURCE in p.source_ids}
    facts = {
        fact.ref: fact
        for fact in draft.facts
        if not any(fact.ref == f"place:{i}" or fact.ref.startswith(f"place:{i}.") for i in made)
    }
    planner = [Origin(source=PLANNER, at="Planering")]
    places: dict[Id, Place] = {
        p.id: p.model_copy(update={"part_of": None, "station": None}) if p.part_of else p
        for p in package.places
        if p.id not in made
    }
    sections: dict[Id, Section] = {s.id: s for s in package.sections}
    trains: dict[Id, Train] = {t.id: t for t in package.trains}
    duties = {duty.id: duty for duty in package.duties}
    parts = _duty_parts(package)
    owner = {c.id: t.id for t in package.trains for c in t.calls}
    coupled: dict[Id, Id | None] = {
        change.place: change.station
        for change in draft.changes
        if isinstance(change, StationChange) and change.place in places
    }
    pool = {s.outside.station_id: s for s in draft.stations}
    places, part_questions, part_facts = _parts(places, coupled, pool, answers)
    facts.update({fact.ref: fact for fact in part_facts})
    if draft.added_sections:
        # Recreate a planner's path after the coupled station parts exist and before CAD
        # measures it. Never remove a real source entry just because it reused our ID.
        if replacing is None:
            for item in draft.added_sections:
                sections.pop(item.id, None)
        kept_routes, lost_routes = routes.carry(
            draft.added_sections, replacing or package, places, sections.values()
        )
        if lost_routes:
            if replacing is None:
                raise PlanningError("Kopplingen skulle ändra en egen sträcka. " + lost_routes[0])
            kept_ids = {item.id for item in kept_routes}
            removed = {item.id for item in draft.added_sections if item.id not in kept_ids}
            assert draft.report is not None
            report = draft.report.model_copy(
                update={"left_out": [*draft.report.left_out, *lost_routes]}
            )
            draft = draft.model_copy(
                update={
                    "report": report,
                    "added_sections": kept_routes,
                    "changes": [
                        c
                        for c in draft.changes
                        if not isinstance(c, SectionChange | SectionTracksChange)
                        or c.section not in removed
                    ],
                    "double_track_declined": {
                        k: v for k, v in draft.double_track_declined.items() if k not in removed
                    },
                }
            )
        for item in kept_routes:
            sections[item.id] = item
            for ref in [f"section:{item.id}", *(f"part:{p.id}" for p in item.parts)]:
                facts[ref] = Fact(ref=ref, certainty=Certainty.CONFIRMED, origins=planner)
    # CAD:s anläggning (CAD-11): laid on anew each time, before the planner's changes, so that
    # the planner's own choice of single or double track counts over the answer, and a length
    # can be confirmed.
    # CAD may have replaced the package's reference coordinates. Start from
    # the imported ones on every replay. Older drafts did not retain them.
    source_layout = draft.source_layout
    if source_layout is None:
        source_layout = {} if assembly.MAP in facts else package.display.reference_layout
    facts = {ref: fact for ref, fact in facts.items() if not assembly.is_cad_fact(ref)}
    laid: assembly.Laid | None = None
    if draft.assembly is not None:
        source = next((s for s in draft.sources if s.id == draft.assembly.source), None)
        laid = assembly.lay(places, sections, draft.assembly, answers, source)
        sections = laid.sections
        facts.update({fact.ref: fact for fact in laid.facts})
        # ConfirmChange names the fact, not its value. Retire obsolete confirmations
        # now, so that a later import cannot resurrect them by reusing a section id.
        still_same = assembly.same_lengths(previous or draft, draft.assembly, laid)
        changes = [
            c
            for c in draft.changes
            if not (
                isinstance(c, ConfirmChange)
                and c.confirm.startswith("section:")
                and c.confirm.endswith(".length")
                and c.confirm not in still_same
            )
        ]
        draft = draft.model_copy(update={"changes": changes})
    about = dict(package.about)
    attachments = list(package.attachments)
    meet = draft.meet
    imported_week = draft.imported_week
    for asked_about in draft.questions:
        # Two station lists said different things about a visit (IMPORT-16): the chosen one's.
        answer = answers.get(asked_about.id)
        said = next((a for a in asked_about.alternatives if a.value == answer), None)
        if said is None or said.gives is None:
            continue
        for call_id in (ref.removeprefix("call:") for ref in asked_about.refs):
            if call_id not in owner:
                continue
            given = said.gives.model_dump(include={"track", "arrival", "departure", "stops"})
            train = trains[owner[call_id]]
            calls = [c.model_copy(update=given) if c.id == call_id else c for c in train.calls]
            trains[train.id] = train.model_copy(update={"calls": calls})
            facts[f"call:{call_id}"] = Fact(
                ref=f"call:{call_id}",
                certainty=Certainty.CONFIRMED,
                origins=[*said.origins, *planner],
            )
    for change in draft.changes:
        if isinstance(change, InstructionsChange):
            # De allmänna instruktionerna (PLAN-40): the text in about, the PDF as attachment.
            if change.instructions == "pdf":
                attachments = [a for a in attachments if a.kind != AttachmentKind.INSTRUCTIONS]
                attachments += [change.pdf] if change.pdf is not None else []
            else:
                text = (change.text or "").strip() or None
                kept_about = about.get(change.language) or About()
                about[change.language] = kept_about.model_copy(update={"instructions": text})
            continue
        if isinstance(change, ConfirmChange):
            found = facts.get(change.confirm)
            if found is not None and found.certainty in (Certainty.UNSURE, Certainty.LIKELY):
                kept = [o for o in found.origins if o.source != PLANNER]
                facts[found.ref] = found.model_copy(
                    update={"certainty": Certainty.CONFIRMED, "origins": [*kept, *planner]}
                )
            continue
        if isinstance(change, TrafficWeekChange):
            # Older drafts have no separate copy of the week read from the file.
            imported_week = imported_week or meet.traffic_week
            selected = change.traffic_week
            week = imported_week.model_copy(
                update={
                    "start_weekday": selected.start_weekday,
                    "days": selected.days,
                    "runs_over_midnight": selected.runs_over_midnight,
                }
            )
            meet = meet.model_copy(update={"traffic_week": week})
            ref = "meet.traffic_week"
        elif isinstance(change, CallChange) and change.call in owner:
            train = trains[owner[change.call]]
            trains[train.id] = train.model_copy(
                update={
                    "calls": [
                        c.model_copy(update={change.field: change.value})
                        if c.id == change.call
                        else c
                        for c in train.calls
                    ]
                }
            )
            ref = f"call:{change.call}.{change.field}"
        elif isinstance(change, TrainChange) and change.train in trains:
            trains[change.train] = trains[change.train].model_copy(
                update={change.field: change.value}
            )
            ref = f"train:{change.train}.{change.field}"
        elif isinstance(change, TrainDaysChange) and change.train in trains:
            trains[change.train] = trains[change.train].model_copy(update={"days": change.days})
            ref = f"train:{change.train}.days"
        elif isinstance(change, PlaceChange) and change.place in places:
            places[change.place] = places[change.place].model_copy(update={"phone": change.phone})
            ref = f"place:{change.place}.phone"
        elif isinstance(change, DutyVehicleChange):
            index = parts.get(_target(change)[1])
            if index is None:
                continue
            duty = duties[change.duty]
            legs = list(duty.legs)
            legs[index] = legs[index].model_copy(update={change.vehicle_field: change.value})
            duties[duty.id] = duty.model_copy(update={"legs": legs})
            ref = f"duty:{duty.id}.leg{index + 1}.{change.vehicle_field}"
        elif isinstance(change, DefaultTracksChange) and change.defaults_at in places:
            place = places[change.defaults_at]
            places[place.id] = place.model_copy(update={"default_tracks": change.default_tracks})
            ref = f"place:{place.id}.default_tracks"
        elif isinstance(change, YardChange) and change.place in places:
            place = places[change.place]
            if not any(track.name == change.track for track in place.tracks):
                continue
            # A replacement source can have fewer places. Never publish dangling links.
            goals = [goal for goal in change.destinations if goal in places and goal != place.id]
            tracks = [
                track.model_copy(update={"destinations": goals})
                if track.name == change.track
                else track
                for track in place.tracks
            ]
            places[place.id] = place.model_copy(update={"tracks": tracks})
            ref = f"place:{place.id}.destinations"
        elif isinstance(change, SectionTracksChange) and change.section in sections:
            sections[change.section] = sections[change.section].model_copy(
                update={"tracks": change.tracks}
            )
            ref = f"section:{change.section}.tracks"
        elif isinstance(change, StationChange) and change.place in coupled:
            ref = f"place:{change.place}.station"
        elif isinstance(change, SectionChange) and change.section in sections:
            sections[change.section] = sections[change.section].model_copy(
                update={"clearance_mode": change.clearance_mode}
            )
            ref = f"section:{change.section}.clearance_mode"
        else:
            continue
        facts[ref] = Fact(ref=ref, certainty=Certainty.CONFIRMED, origins=planner)
    questions = [
        q.model_copy(update={"answer": answers.get(q.id)})
        for q in draft.questions
        if q.cause not in (STATION_TRACK, STATION_PART) and q.cause not in assembly.CAUSES
    ] + part_questions
    if laid is not None:
        questions += laid.questions
    for place_id, place in list(places.items()):
        if place_id in coupled:
            entry = pool.get(coupled[place_id] or "")
            if entry is None:
                places[place_id] = place.model_copy(update={"station": None})
                continue
            link = CoupledStation(
                station_id=entry.outside.station_id, version=entry.version, outside=entry.outside
            )
        elif place.part_of is not None and place.station is not None:
            link = place.station
        else:
            continue
        named = [t.name for t in place.tracks] or sorted(
            {c.track for t in trains.values() for c in t.calls if c.place == place_id and c.track}
        )
        described = pool.get(link.station_id)
        track_map, asked = _station_tracks(
            place,
            named,
            link.outside,
            answers,
            described.source if described is not None else None,
        )
        questions += asked
        places[place_id] = place.model_copy(
            update={"station": link.model_copy(update={"track_map": track_map})}
        )
    sides.connect(package, places, sections)
    areas = _remote_areas(package, places, list(draft.changes))
    facts = {ref: fact for ref, fact in facts.items() if not ref.startswith("remote_area:")}
    for area in areas:
        facts[f"remote_area:{area.id}"] = Fact(
            ref=f"remote_area:{area.id}", certainty=Certainty.CONFIRMED, origins=planner
        )
    rules = []
    for rule in draft.rulebook.train_types:
        question = next((q for q in questions if f"train_type:{rule.code}" in q.refs), None)
        if question is not None and question.answer is not None:
            origins = [*[o for o in rule.origins if o.source != PLANNER], *planner]
            rule = rule.model_copy(
                update={
                    "content": question.answer,
                    "certainty": Certainty.CONFIRMED,
                    "origins": origins,
                }
            )
            facts[f"train_type:{rule.code}"] = Fact(
                ref=f"train_type:{rule.code}", certainty=Certainty.CONFIRMED, origins=origins
            )
        rules.append(rule)
    display = package.display.model_copy(update={"reference_layout": source_layout})
    attachments = [a for a in attachments if a.id != assembly.ATTACHMENT]
    if laid is not None:
        if laid.layout is not None:
            display = display.model_copy(update={"reference_layout": laid.layout})
        if laid.attachment is not None:
            attachments.append(laid.attachment)
    attachments, clock = _apply_clock(package, attachments, list(draft.changes))
    return draft.model_copy(
        update={
            "meet": meet,
            "imported_week": imported_week,
            "package": package.model_copy(
                update={
                    "meet": meet,
                    "places": list(places.values()),
                    "sections": list(sections.values()),
                    "trains": list(trains.values()),
                    "duties": list(duties.values()),
                    "about": about,
                    "attachments": attachments,
                    "clock": clock,
                    "remote_areas": areas,
                    "display": display,
                }
            ),
            "facts": list(facts.values()),
            "questions": questions,
            "rulebook": draft.rulebook.model_copy(update={"train_types": rules}),
            "lengths": laid.lengths if laid is not None else [],
            "source_layout": source_layout
            if laid is not None and laid.layout is not None
            else None,
            "cad_places": laid.matched if laid is not None else {},
        }
    )


STATION_TRACK: Final = "station_track"
STATION_PART: Final = "station_part"
NEW_PART: Final = "new"
"""The answer that a place of the plan is not the part: the part gets a place of its own."""
"""source_ids key of a place made from a station's part: the part's id."""


def _parts(
    places: dict[Id, Place],
    coupled: Mapping[Id, Id | None],
    pool: Mapping[Id, StationVersion],
    answers: Mapping[str, str],
) -> tuple[dict[Id, Place], list[Question], list[Fact]]:
    """The parts of the coupled stations that are their own driftplatser (PLAN-34, TKL101).
    A place of the plan with the part's id or name is linked to the station as the part, and
    the planner is asked to confirm it, as with the tracks; a No gives the part a place of its
    own. A part the plan does not have becomes a manned place right after the station's,
    linked to the same station. A place coupled to a station itself is never a part."""
    asked: list[Question] = []
    facts: list[Fact] = []
    taken = {place for place, station in coupled.items() if station}
    for home_id, station_id in coupled.items():
        entry = pool.get(station_id or "")
        if entry is None:
            continue
        outside, home, after = entry.outside, places[home_id], home_id
        for part in outside.parts:
            link = CoupledStation(
                station_id=outside.station_id, version=entry.version, outside=outside, part=part.id
            )
            found = _part_in_plan(places, part.id, part.name, taken)
            question_id = _question_id(f"station-part:{home_id}:", part.id)
            answer = answers.get(question_id)
            if found is not None:
                asked.append(
                    Question(
                        id=question_id,
                        cause=STATION_PART,
                        message=f"Är driftplatsen {found.name} i planen delen {part.name} av "
                        f"stationen {outside.name} i {home.name}?",
                        refs=[f"place:{found.id}", f"place:{home_id}"],
                        alternatives=[
                            Alternative(value=found.id, label=f"Ja, {found.name} är delen"),
                            Alternative(value=NEW_PART, label=f"Nej, en ny driftplats {part.name}"),
                        ],
                        answer=answer if answer in (found.id, NEW_PART) else None,
                    )
                )
                if answer != NEW_PART:
                    taken.add(found.id)
                    places[found.id] = found.model_copy(
                        update={"part_of": home_id, "station": link}
                    )
                    continue
            new = Place(
                id=_free_id(part.id, places),
                code=part.code or part.name,
                name=part.name,
                kind=PlaceKind.MANNED,
                part_of=home_id,
                station=link,
                source_ids={PART_SOURCE: part.id},
            )
            taken.add(new.id)
            places = _after(places, after, new)
            after = new.id
            facts.append(
                Fact(
                    ref=f"place:{new.id}",
                    certainty=Certainty.SURE,
                    origins=[Origin(source=entry.source, at=f"Delen {part.id}")],
                    note=f"En del av stationen {outside.name} som bemannas för sig.",
                )
            )
    return places, asked, facts


def _part_in_plan(
    places: Mapping[Id, Place], part_id: str, name: str, taken: set[Id]
) -> Place | None:
    """The place of the plan that is the part: the same id, else the same name. A halt has no
    clearance and no TKL, so it is never a part."""
    free = [p for p in places.values() if p.id not in taken and p.kind != PlaceKind.HALT]
    by_id = [p for p in free if p.id == part_id]
    by_name = [p for p in free if p.name.casefold() == name.casefold()]
    found = by_id or by_name
    return found[0] if len(found) == 1 else None


def _free_id(wanted: str, places: Mapping[Id, Place]) -> str:
    """The part's id as the place's, or with a number after it when the plan has the id."""
    found, number = wanted, 1
    while found in places:
        number += 1
        found = f"{wanted[: 80 - len(str(number)) - 1]}-{number}"
    return found


def _after(places: dict[Id, Place], after: Id, place: Place) -> dict[Id, Place]:
    """The places in order, with the new one right after the given one (PLAN-34)."""
    ordered: dict[Id, Place] = {}
    for key, value in places.items():
        ordered[key] = value
        if key == after:
            ordered[place.id] = place
    return ordered


def _question_id(prefix: str, name: str) -> str:
    """A question's id: the prefix and the name with only an id's characters, within 80."""
    return (prefix + re.sub(r"[^A-Za-z0-9]+", "-", name)[:40])[:80]


def _station_tracks(
    place: Place,
    named: list[str],
    outside: StationOutside,
    answers: Mapping[str, str],
    source: str | None,
) -> tuple[dict[str, str], list[Question]]:
    """Planens spår mot stationens (IMPORT-18, H27): a name that is the station track's id or
    label is taken as it is; one that differs becomes a question, and the answer is kept. Each
    alternative says where it stands in the station's outside (IMPORT-02)."""
    ids = {t.id for t in outside.tracks}
    found: dict[str, str] = {}
    asked: list[Question] = []
    for name in named:
        match = station_track(name, outside)
        if match is not None:
            found[name] = match
            continue
        question_id = _question_id(f"station-track:{place.id}:", name)
        answer = answers.get(question_id)
        if answer in ids:
            found[name] = answer
        asked.append(
            Question(
                id=question_id,
                cause=STATION_TRACK,
                message=f"Vilket spår i stationen {outside.name} är planens spår {name} i "
                f"{place.name}?",
                refs=[f"place:{place.id}.station"],
                alternatives=[
                    Alternative(
                        value=t.id,
                        label=t.label,
                        origins=[Origin(source=source, at=f"Spår {t.id}")] if source else [],
                    )
                    for t in outside.tracks
                ],
                answer=answer if answer in ids else None,
            )
        )
    return found, asked

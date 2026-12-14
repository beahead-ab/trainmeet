"""Plan names, station track ids and earlier suggestions (H27, TRAFIK-05)."""

from __future__ import annotations

import logging
import sqlite3
from contextlib import closing
from pathlib import Path

from contracts import station
from contracts.common import checksum
from core.sqlite import connect, prepare, reading
from core.station_tracks import station_track, track_name
from drift.engine import Drift

LOG = logging.getLogger(__name__)


class TrackConflict(Exception):
    """The question changed or the two sides did not give the same answer."""


def links(
    drift: Drift,
    request: station.ConnectRequest,
    place: str,
    epoch: str,
    *,
    answering: bool = False,
) -> tuple[dict[str, str], list[station.TrackQuestion]]:
    """Use the current version of the plan, including changes. An explicit link
    in the version takes precedence. An answer only binds this station at this
    place in this run. Reconstruct the question on a retry to check it again."""
    if request.kind != station.ClientKind.TKL:
        return {}, []
    here = next((p for p in drift.package.places if p.id == place), None)
    if here is None:
        return {}, []
    wanted = request.outside.station_id if request.outside else request.station_id
    pinned = here.station
    if pinned and wanted not in (None, pinned.station_id):
        pinned = None
    outside = pinned.outside if pinned else request.outside
    if outside is None:
        return {}, []
    names = [t.name for t in here.tracks] or sorted(
        {c.track for t in drift.package.trains for c in t.calls if c.place == place and c.track}
    )
    choices = {t.id: t.label for t in outside.tracks}
    found: dict[str, str] = {}
    questions: list[station.TrackQuestion] = []
    for name in names:
        # A rejoining TKL may carry another version of the same station. An
        # exact name there must not silently replace an answer already in use.
        first = drift.station_tracks.get((place, outside.station_id, name))
        linked = pinned.track_map.get(name) if pinned else None
        if not linked:
            if first is None:
                linked = station_track(name, outside)
            elif not answering:
                linked = first
        if linked is not None and linked in choices:
            found[name] = linked
            continue
        reference = checksum(
            {
                "run": epoch,
                "version": drift.version,
                "leader": drift.context.epoch,
                "station": outside.station_id,
                "place": place,
                "track": name,
                "choices": choices,
            }
        )[:24]
        questions.append(
            station.TrackQuestion(
                station_id=outside.station_id,
                place=place,
                track=name,
                alternatives=outside.tracks,
                missing_track=first if first is not None and first not in choices else None,
                reference=reference,
            )
        )
    return found, questions


def needs_answer(
    drift: Drift,
    request: station.ConnectRequest,
    place: str,
    epoch: str,
    answer: station.TrackAnswer,
) -> bool:
    """Check inside the writer. A duplicate succeeds without a second event."""
    _, asked = links(drift, request, place, epoch, answering=True)
    for question in asked:
        if (
            answer.station_id != question.station_id
            or answer.track != question.track
            or answer.reference != question.reference
        ):
            continue
        choices = {a.id for a in question.alternatives}
        if answer.track_id not in choices:
            break
        first = drift.station_tracks.get((place, answer.station_id, answer.track))
        if first == answer.track_id:
            return False
        if first is not None:
            raise TrackConflict(f"Planens spår {answer.track} är redan kopplat till {first}.")
        return True
    raise TrackConflict("Frågan om spåret har ändrats. Läs in stationen på nytt.")


class TrackMemory:
    """Suggestions on this hub, never shared between visitors on Provbanan.
    The committed event is the authority. Missing suggestions must not prevent
    a station from working or change an already committed answer."""

    def __init__(self, path: Path) -> None:
        self.path = path
        prepare(
            path,
            "CREATE TABLE IF NOT EXISTS track_answer (station_id TEXT NOT NULL, "
            "part TEXT NOT NULL, name TEXT NOT NULL, track_id TEXT NOT NULL, "
            "PRIMARY KEY (station_id, part, name))",
        )

    def remember(self, answer: station.TrackAnswer, part: str) -> None:
        try:
            with closing(connect(self.path)) as db, db:
                db.execute(
                    "INSERT OR REPLACE INTO track_answer VALUES (?, ?, ?, ?)",
                    (answer.station_id, part, track_name(answer.track), answer.track_id),
                )
        except sqlite3.Error:
            LOG.warning("Kunde inte spara förslaget till nästa träff.")

    def suggest(
        self, questions: list[station.TrackQuestion], part: str
    ) -> list[station.TrackQuestion]:
        try:
            with reading(self.path) as db:
                remembered = dict(
                    db.execute(
                        "SELECT name, track_id FROM track_answer WHERE station_id=? AND part=?",
                        (questions[0].station_id, part),
                    )
                )
        except sqlite3.Error:
            LOG.warning("Kunde inte läsa spårförslagen från förra träffen.")
            return questions
        result = []
        for question in questions:
            prior = remembered.get(track_name(question.track))
            if (
                question.missing_track is None
                and prior is not None
                and any(t.id == prior for t in question.alternatives)
            ):
                question = question.model_copy(update={"suggested": prior})
            result.append(question)
        return result

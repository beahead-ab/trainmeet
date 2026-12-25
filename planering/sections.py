"""H84. The planner chooses a path. Drift clears between its stations, never at a halt."""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from itertools import pairwise
from typing import Final
from uuid import uuid4

from contracts.meet import MeetPackage, Place, PlaceKind, Section, SectionPart
from contracts.planning import PLANNER, AddSections

PART_SOURCE: Final = "station_part"


class InvalidPath(ValueError):
    """The entire route must be reviewed again."""


def _hops(section: Section) -> list[tuple[str, str]]:
    return [(part.from_place, part.to_place) for part in section.parts] or [
        (section.place_a, section.place_b)
    ]


class _Used:
    """Drift looks up an unordered pair. The map also needs a unique physical link."""

    def __init__(self, sections: Iterable[Section]) -> None:
        self.ends: set[frozenset[str]] = set()
        self.links: set[frozenset[str]] = set()
        self.ids: set[str] = set()
        for section in sections:
            self.take(section)

    def take(self, section: Section) -> None:
        self.ends.add(frozenset((section.place_a, section.place_b)))
        self.links.update(frozenset(edge) for edge in _hops(section))
        self.ids.add(section.id)
        self.ids.update(part.id for part in section.parts)

    def conflict(self, section: Section, places: Mapping[str, Place]) -> str | None:
        a, b = section.place_a, section.place_b
        if frozenset((a, b)) in self.ends:
            return f"Sträckan mellan {places[a].name} och {places[b].name} finns redan."
        for x, y in _hops(section):
            if frozenset((x, y)) in self.links:
                return f"Delsträckan mellan {places[x].name} och {places[y].name} används redan."
        if section.id in self.ids or any(part.id in self.ids for part in section.parts):
            return "Underlaget använder samma id."
        return None


def from_path(package: MeetPackage, given: AddSections) -> list[Section]:
    places = {p.id: p for p in package.places}
    path = given.places
    if any(p not in places for p in path):
        raise InvalidPath("Välj platser som finns i utkastet.")
    if len(set(path)) != len(path):
        raise InvalidPath("Välj varje plats bara en gång.")
    ends = [i for i, p in enumerate(path) if places[p].kind != PlaceKind.HALT]
    if not ends or ends[0] != 0 or ends[-1] != len(path) - 1:
        raise InvalidPath("Välj en driftplats med egen klarering i varje ände.")
    if len(given.tracks) != len(ends) - 1:
        raise InvalidPath("Välj spår för varje klareringssträcka och granska vägen igen.")
    used = _Used(package.sections)
    added = []
    for (start, stop), tracks in zip(pairwise(ends), given.tracks, strict=True):
        key = f"bana-{uuid4().hex}"
        section = Section(
            id=key,
            place_a=path[start],
            place_b=path[stop],
            tracks=tracks,
            parts=[
                SectionPart(id=f"{key}-{i}", from_place=a, to_place=b)
                for i, (a, b) in enumerate(pairwise(path[start : stop + 1]), 1)
            ],
            source_ids={PLANNER: key},
        )
        conflict = used.conflict(section, places)
        if conflict:
            raise InvalidPath(conflict)
        used.take(section)
        added.append(section)
    return added


def _same(old: Place | None, new: Place | None) -> bool:
    if not old or not new or (old.code, old.kind) != (new.code, new.kind):
        return False
    # A generated part of a station can reuse a vacant ID after a new coupling.
    if PART_SOURCE in old.source_ids or PART_SOURCE in new.source_ids:
        return bool(
            old.station
            and new.station
            and old.part_of == new.part_of
            and old.station.station_id == new.station.station_id
            and old.station.part == new.station.part
        )
    return True


def carry(
    added: list[Section],
    previous: MeetPackage,
    places: Mapping[str, Place],
    imported: Iterable[Section],
) -> tuple[list[Section], list[str]]:
    """Never turn a reused ID into a new route or overwrite the import's own section."""
    old = {p.id: p for p in previous.places}
    used = _Used(imported)
    kept, lost = [], []
    for section in added:
        a = old.get(section.place_a)
        b = old.get(section.place_b)
        ids = [section.place_a, *(part.to_place for part in section.parts)]
        reason: str | None
        if any(not _same(old.get(p), places.get(p)) for p in ids):
            reason = "En plats saknas eller har ändrats."
        else:
            reason = used.conflict(section, places)
        if reason:
            name = f"{a.name} – {b.name}" if a and b else section.id
            lost.append(f"Egen sträcka {name} togs inte med. {reason}")
        else:
            used.take(section)
            kept.append(section)
    return kept, lost

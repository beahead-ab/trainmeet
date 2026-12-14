"""Stationens utfarter mot träffens sträckor (H26, PLAN-31, TRAFIK-05).

Planering and Drift use the same guesses. Only Drift has this meet's answers and the
memory of earlier meets. A station coupled in advance brings its table from Planering.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence

from contracts import station
from contracts.station_outside import Exit, StationOutside


def neighbour_key(name: str) -> str:
    return " ".join(name.casefold().split())


def _mentions(exit_: Exit, name: str) -> bool:
    """The exit's name or id names the neighbour: Mot Västby, Västby or Vby."""
    said = " ".join(filter(None, (exit_.name, exit_.id))).casefold()
    return re.search(rf"(?<!\w){re.escape(name.casefold())}(?!\w)", said) is not None


def couple(
    outside: StationOutside,
    place: str,
    sections: Sequence[station.SectionHere],
    neighbours: Mapping[str, station.Neighbour],
    *,
    pinned: Mapping[str, str] | None = None,
    answered: Mapping[str, str] | None = None,
    remembered: Mapping[str, str] | None = None,
) -> tuple[dict[str, str], list[station.ExitQuestion]]:
    """The exit of each section at the place, and the questions for those Hubben is not sure
    of. pinned: the table from Planering; answered: this meet's answers, by section;
    remembered: earlier meets' answers, by the neighbour's key."""
    exits = {e.id: e for e in outside.exits}
    found: dict[str, str] = {}
    guessed: dict[str, str] = {}
    unsure: list[tuple[station.SectionHere, list[Exit]]] = []
    for here in sections:
        given = (pinned or {}).get(here.section) or (answered or {}).get(here.section)
        if given in exits:
            found[here.section] = given
            continue
        other = neighbours.get(here.other_place)
        # The station may face the other way from the graph. Look for the neighbour
        # across the whole outside first. Prefer the name over a short exit id.
        named = [e for e in outside.exits if other and _mentions(e, other.name)]
        if not named:
            code = other.code if other else here.other_code
            named = [e for e in outside.exits if _mentions(e, code)]
        if len(named) == 1:
            guessed[here.section] = named[0].id
            continue
        candidates = named or list(outside.exits)
        if here.side is not None:
            candidates = [e for e in candidates if e.side == here.side] or candidates
        memory = (remembered or {}).get(neighbour_key(other.name if other else here.other_code))
        if memory in {e.id for e in candidates}:
            guessed[here.section] = str(memory)
            continue
        if len(candidates) == 1 and (here.side is not None or len(exits) == 1):
            guessed[here.section] = candidates[0].id
            continue
        unsure.append((here, candidates))
    # Two sections guessed onto the same exit: neither guess is sure.
    taken = list(found.values()) + list(guessed.values())
    for section, exit_id in guessed.items():
        if taken.count(exit_id) == 1:
            found[section] = exit_id
        else:
            here = next(s for s in sections if s.section == section)
            # The conflicting guess may come from a named exit across the graph.
            # Filtering by the graph again could leave only the wrong answer.
            unsure.append((here, list(outside.exits)))
    questions = []
    for here, candidates in unsure:
        other = neighbours.get(here.other_place)
        questions.append(
            station.ExitQuestion(
                station_id=outside.station_id,
                place=place,
                section=here.section,
                other_place=here.other_place,
                other_name=other.name if other else here.other_code,
                side=here.side,
                alternatives=[
                    station.ExitChoice(exit=e.id, side=e.side, name=e.name) for e in candidates
                ],
            )
        )
    return found, questions

"""Sträckornas båda ändar i träffpaketet (F3, H26, PLAN-21 och PLAN-31)."""

from __future__ import annotations

from collections import defaultdict

from contracts import station
from contracts.common import Side
from contracts.meet import Display, MeetPackage, Place, Section
from core.station_exits import couple


def _along(
    display: Display, places: dict[str, Place], sections: dict[str, Section]
) -> dict[tuple[str, str], Side]:
    """Direction in the graph, then on sheets that agree, then in the plan's place order.
    The organiser's reference map only governs the drawing, never a box."""
    graph = {p: i for i, p in enumerate(display.graph_order)}
    sheets = [{p: i for i, p in enumerate(page.places)} for page in display.graph_pages]
    plan = {p: i for i, p in enumerate(places)}
    sides = {}
    for section in sections.values():
        a, b = section.place_a, section.place_b
        if a not in plan or b not in plan:
            continue  # An incomplete draft is reported by the package checks.
        if a in graph and b in graph:
            forward = graph[a] < graph[b]
        else:
            directions = {line[a] < line[b] for line in sheets if a in line and b in line}
            forward = directions.pop() if len(directions) == 1 else plan[a] < plan[b]
        sides[a, section.id] = Side.RIGHT if forward else Side.LEFT
        sides[b, section.id] = Side.LEFT if forward else Side.RIGHT
    return sides


def connect(package: MeetPackage, places: dict[str, Place], sections: dict[str, Section]) -> None:
    """Fill the fresh draft's end sides and pinned tables together on each replay.
    An earlier station's sides must not survive a change of outside or a disconnection."""
    sides = _along(package.display, places, sections)
    ends: dict[str, list[station.SectionHere]] = defaultdict(list)
    neighbours: dict[str, station.Neighbour] = {}
    for section in sections.values():
        a, b = section.place_a, section.place_b
        for here, other in ((a, b), (b, a)):
            if (here, section.id) not in sides or places[here].station is None:
                continue
            neighbour = places[other]
            neighbours[other] = station.Neighbour(
                place=other, name=neighbour.name, code=neighbour.code
            )
            ends[here].append(
                station.SectionHere(
                    section=section.id,
                    other_place=other,
                    other_code=neighbour.code,
                    tracks=section.tracks,
                    clearance_mode=section.clearance_mode or package.meet.clearance_mode,
                    side=sides[here, section.id],
                )
            )
    for here, local in ends.items():
        place = places[here]
        link = place.station
        assert link is not None
        found, unsure = couple(link.outside, here, local, neighbours, pinned=link.exit_map)
        by_id = {e.id: e.side for e in link.outside.exits}
        for section_id, exit_id in found.items():
            sides[here, section_id] = by_id[exit_id]
        # Even when several exits are possible their side may be known. Leave the
        # section out of the table so TKL or Klienter can still answer in Drift.
        for question in unsure:
            choices = {e.side for e in question.alternatives}
            if len(choices) == 1:
                sides[here, question.section] = choices.pop()
        places[here] = place.model_copy(
            update={"station": link.model_copy(update={"exit_map": found})}
        )
    for key, section in sections.items():
        sections[key] = section.model_copy(
            update={
                "side_at_a": sides.get((section.place_a, section.id)),
                "side_at_b": sides.get((section.place_b, section.id)),
            }
        )

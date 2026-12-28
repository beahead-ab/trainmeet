"""A turntable on the actual drawing, in both kinds of panel (#971, RS4)."""

import math

import pytest

from contracts.station_model import Point, StationModel
from contracts.tkl import Panel, PanelAngle
from tkl.standard import build, lay_out
from tkl.standard.graph import Graph
from tkl.standard.turntable import drawing_centres
from tkl.tests.referensstationer import STATIONS
from tkl.tests.test_standard_layout import model
from tkl.tests.test_standard_routes import turntable_station


def check_rim(station: StationModel, panel: Panel) -> None:
    pieces = {p.id: p for p in station.pieces}
    for table in station.turntables:
        shown = next(t for t in panel.tables if t.id == table.id)
        node = next(n for n in panel.nodes if n.id == table.node)
        centre = shown.real
        assert centre is not None and node.real == centre
        assert table.diameter is not None and shown.real_radius == table.diameter / 2
        ends = []
        for track in table.tracks:
            piece = pieces[track.piece]
            line = next(line for line in panel.lines if line.piece == track.piece)
            assert line.real == piece.geometry
            end = line.real[0 if piece.start == table.node else -1]
            ends.append(end)
            assert math.dist(end, centre) == pytest.approx(shown.real_radius, abs=1.2)
            angle = math.degrees(math.atan2(centre[1] - end[1], end[0] - centre[0]))
            assert abs(math.remainder(angle - track.angle, 360)) < 1
        if len(ends) == 2:
            assert centre == pytest.approx(tuple((a + b) / 2 for a, b in zip(*ends, strict=True)))


@pytest.mark.parametrize("name", [s for s in STATIONS if model(s).turntables])
def test_the_rays_reach_the_rim_on_proposed_and_saved_plans(name: str) -> None:
    station = model(name)
    before = station.model_dump_json()
    for angle in PanelAngle:
        check_rim(station, lay_out(station, angle))
    if station.panel is not None:
        check_rim(station, build(station))
    assert station.model_dump_json() == before


def radial(**changes: list[Point]) -> StationModel:
    station = turntable_station(2)
    geometry: dict[str, list[Point]] = {
        "b": [(300, 0), (100, 0)],
        "s": [(-100, 0), (-100, 0), (-300, 0)],
        "r": [(0, -100), (0, -300)],
    }
    geometry.update(changes)
    pieces = [
        p.model_copy(update={"geometry": geometry[p.id]}) if p.id in geometry else p
        for p in station.pieces
    ]
    table = station.turntables[0].model_copy(update={"diameter": 200.0})
    return station.model_copy(update={"pieces": pieces, "turntables": [table]})


def test_a_fan_of_rays_is_not_centred_at_the_average_of_their_ends() -> None:
    # One ray on one side and two on the other axes. One piece runs backwards,
    # another starts with a repeated vertex.
    assert drawing_centres(Graph(radial())) == {"T": (0.0, 0.0)}


def test_an_existing_centre_in_a_cad_drawing_is_kept() -> None:
    station = radial(b=[(300, 0), (0, 0)], s=[(0, 0), (-300, 0)], r=[(0, 0), (0, -300)])
    assert drawing_centres(Graph(station)) == {}


@pytest.mark.parametrize(
    "ray",
    [
        [],
        [(0, -100)],
        [(0, -100), (0, -100)],
        [(0, -100), (300, -100)],  # sideways
        [(0, -300), (0, -100)],  # toward the pit instead of away
        [(0, -120), (0, -300)],  # cannot be on the same rim
    ],
)
def test_incomplete_or_inconsistent_geometry_does_not_move_the_pit(ray: list[Point]) -> None:
    assert drawing_centres(Graph(radial(r=ray))) == {}


def test_the_diameter_and_all_the_declared_tracks_must_agree() -> None:
    station = radial()
    table = station.turntables[0]
    wrong = table.tracks[-1].model_copy(update={"angle": 270.0})
    for changed in [
        table.model_copy(update={"diameter": None}),
        table.model_copy(update={"diameter": 240.0}),
        table.model_copy(update={"tracks": table.tracks[:-1]}),
        table.model_copy(update={"tracks": table.tracks + table.tracks[:1]}),
        table.model_copy(update={"tracks": [*table.tracks[:-1], wrong]}),
    ]:
        assert drawing_centres(Graph(station.model_copy(update={"turntables": [changed]}))) == {}

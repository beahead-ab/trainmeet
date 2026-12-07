"""A junction or a halt near a station (TKL78, STUDIO-28).

The station's TKL runs it, in the same panel, and it is its own driftplats. An outward train
route ends on the leg the switches take, or at the halt, and does not go on: clearance applies
further out. A train coming the other way is not cut, and neither is a shunting route.

The reference station that already has the junction in its graph is found from the model files.
Nothing here names a station (RS13).
"""

from __future__ import annotations

from pathlib import Path

from contracts.station_model import (
    LineExit,
    LineLeg,
    LinePlace,
    LinePlaceKind,
    SignalType,
    StationModel,
    StationTrack,
)
from tkl.standard import PointKind, Route, RouteKind, derive, outside_of, problems
from tkl.tests.provstation import MINUS, PLUS, build, signal, switch

TRAIN = RouteKind.TRAIN
HSI = SignalType.HSI
ROOT = Path(__file__).resolve().parents[2]
MODELS = ROOT / "tkl" / "referens"


def _routes(model: StationModel) -> dict[tuple[RouteKind, str, str], Route]:
    return {r.key: r for r in derive(model)}


def junction(*, places: bool = True) -> StationModel:
    """A switch, a leg end, and a signal further out on each leg."""
    place = LinePlace(
        id="gren",
        name="Grenen",
        kind=LinePlaceKind.JUNCTION,
        switch="1",
        legs=[
            LineLeg(name="Rakt", node="E", approach="p", position=PLUS),
            LineLeg(name="Av", node="G", approach="d", position=MINUS),
        ],
    )
    return build(
        "in:T-S t:S-1 p:1-E beyond:E-B after:B-X d:1-G g2:G-H g3:H-Y",
        switches=[switch("1", "t", "p", "d")],
        signals=[
            signal("U", HSI, "S", "in"),
            signal("Far", HSI, "B", "beyond"),
            signal("Far2", HSI, "H", "g2"),
        ],
        exits={"X": "Bortom", "Y": "Bortom"},
        line_exits=[
            LineExit(id="X", node="X", neighbour="Bortom", signals=["Far"]),
            LineExit(id="Y", node="Y", neighbour="Bortom", signals=["Far2"]),
        ],
        station_tracks=[StationTrack(id="1", label="Spår 1", pieces=["in"])],
        line_places=[place] if places else [],
    )


def halt(*, places: bool = True) -> StationModel:
    """A halt between the station signal and a signal further out."""
    place = LinePlace(
        id="hpl",
        name="Hpl",
        kind=LinePlaceKind.HALT,
        node="P",
        approach="a",
    )
    return build(
        "in:T-S a:S-P b:P-Q c:Q-X",
        signals=[signal("U", HSI, "S", "in"), signal("Far", HSI, "Q", "b")],
        exits={"X": "Bortom"},
        line_exits=[LineExit(id="X", node="X", neighbour="Bortom", signals=["Far"])],
        station_tracks=[StationTrack(id="1", label="Spår 1", pieces=["in"])],
        line_places=[place] if places else [],
    )


def test_a_train_route_ends_on_the_leg_and_not_further() -> None:
    """Without the junction the route runs on to the next signal. With it, each leg stops it."""
    free = _routes(junction(places=False))
    assert (TRAIN, "U", "Far") in free
    assert "beyond" in free[(TRAIN, "U", "Far")].pieces
    found = _routes(junction())
    straight = found[(TRAIN, "U", "Rakt")]
    diverging = found[(TRAIN, "U", "Av")]
    assert straight.end.kind == PointKind.LINE_PLACE
    assert straight.switches["1"] == PLUS
    assert "beyond" not in straight.pieces
    assert diverging.switches["1"] == MINUS
    assert "g2" not in diverging.pieces
    assert (TRAIN, "U", "Far") not in found
    assert (TRAIN, "U", "Far2") not in found
    assert problems(junction()) == []


def test_a_train_route_ends_at_the_halt_and_not_further() -> None:
    free = _routes(halt(places=False))
    assert (TRAIN, "U", "Far") in free
    found = _routes(halt())
    ended = found[(TRAIN, "U", "Hpl")]
    assert ended.end.kind == PointKind.LINE_PLACE
    assert "b" not in ended.pieces
    assert (TRAIN, "U", "Far") not in found
    assert problems(halt()) == []


def test_the_outside_lists_the_line_place() -> None:
    model = junction()
    made = outside_of(model, model.station_id, model.name)
    assert [(p.id, p.kind, p.name, p.code) for p in made.line_places] == [
        ("gren", LinePlaceKind.JUNCTION, "Grenen", None)
    ]
    halted = halt()
    made = outside_of(halted, halted.station_id, halted.name)
    assert [(p.id, p.kind) for p in made.line_places] == [("hpl", LinePlaceKind.HALT)]


def test_a_junction_needs_two_legs_and_a_halt_needs_its_node() -> None:
    model = junction()
    place = model.line_places[0]
    one_leg = place.model_copy(update={"legs": place.legs[:1]})
    broken = model.model_copy(update={"line_places": [one_leg]})
    assert any("två ben" in p for p in problems(broken))
    stopped = halt()
    missing = stopped.line_places[0].model_copy(update={"node": None, "approach": None})
    without = stopped.model_copy(update={"line_places": [missing]})
    assert any("saknar plats" in p for p in problems(without))


def _with_places() -> StationModel:
    found = []
    for path in sorted(MODELS.glob("*.tkl.json")):
        model = StationModel.model_validate_json(path.read_text("utf-8"))
        if model.line_places:
            found.append(model)
    assert len(found) == 1
    return found[0]


def test_the_reference_junction_ends_on_the_right_leg() -> None:
    """Twelve switches, the signals that exist, and the engine's routes after the junction.

    The outward route from the station track ends at the signal on the straight leg and at the
    planned signal on the branch, and neither piece beyond those signals is in the route. A
    route from the branch still runs into the station.
    """
    model = _with_places()
    assert len(model.switches) == 12
    assert len(model.levers) == 8
    assert sum(not s.planned for s in model.signals) == 21
    assert sum(s.planned for s in model.signals) == 1
    place = model.line_places[0]
    assert place.kind == LinePlaceKind.JUNCTION
    assert place.switch == "171"
    assert {leg.position for leg in place.legs} == {PLUS, MINUS}
    assert problems(model) == []
    routes = _routes(model)
    straight = routes[(TRAIN, "32", "42")]
    branch = routes[(TRAIN, "32", "44")]
    assert next(s for s in model.signals if s.name == "44").planned
    assert straight.switches["171"] == PLUS
    assert branch.switches["171"] == MINUS
    assert "1.s1w/1" not in straight.pieces
    assert "F.gren/2" not in branch.pieces
    assert not any(r.kind == TRAIN and r.end.kind == PointKind.LINE_EXIT for r in routes.values())
    inward = routes[(TRAIN, "23", "61")]
    assert inward.switches["171"] == MINUS
    train = [r for r in routes.values() if r.kind == TRAIN]
    shunting = [r for r in routes.values() if r.kind == RouteKind.SHUNTING]
    assert (len(train), len(shunting)) == (44, 20)
    made = outside_of(model, model.station_id, model.name)
    assert [(p.id, p.kind, p.name) for p in made.line_places] == [
        (place.id, LinePlaceKind.JUNCTION, place.name)
    ]

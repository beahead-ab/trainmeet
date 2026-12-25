"""Studio, Inställningar, Fjärrstyrning (#36 del b, TKL46, FR10, FR16, FR24, FR31, FR40): the
remote catalogue and the overview from the model, for every reference station, valid against the
outside's own checks; the owner's choice kept with the model and versioned with it; and level 0
with none. The stations are found from the model files; nothing here names one (RS13)."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from contracts.station_model import Position, StationModel, SwitchControl, to_json
from contracts.station_outside import (
    AutomatKind,
    OverviewDrawing,
    RouteDirection,
    StationOutside,
)
from contracts.tkl import TklAutomatSpec, TklFieldMode, TklFjarrChoice, TklFjarrStudio
from tkl.loconet.objects import SwitchReported
from tkl.stallverk import Interlocking, plant_of
from tkl.stallverk.plant import MAINS
from tkl.standard import RouteKind, outside_of
from tkl.standard.outside import Remote
from tkl.station_remote import known_positions
from tkl.studio import fjarr
from tkl.tests.test_app import API, set_up, tkl
from tkl.tests.test_app_stallverk import model as made_up

MODELS = Path(__file__).resolve().parents[2] / "tkl" / "referens"
STATIONS = sorted(p.name.removesuffix(".tkl.json") for p in MODELS.glob("*.tkl.json"))
PROVBANAN = Path(__file__).resolve().parents[2] / "contracts/examples/provbanan.meet.json"
F = API + "/studio/fjarrstyrning"


def reference(station: str) -> StationModel:
    return StationModel.model_validate_json((MODELS / f"{station}.tkl.json").read_text("utf-8"))


@pytest.mark.parametrize("station", STATIONS)
def test_the_catalogue_and_the_overview_of_every_reference_station(station: str) -> None:
    """Every candidate is a train route in or out, laid by the interlocking from a clean state
    to its track; the whole catalogue gives an outside that passes the outside's own checks,
    with an overview whose routes lay only its pieces and links (FR10, FR31)."""
    model = reference(station)
    plant = plant_of(model)
    found = fjarr.candidates(plant)
    assert found, "a station with signals or line exits has routes in and out"
    assert len({c.id for c in found}) == len(found)
    trains = {(w.start, w.end) for w in plant.preferred() if w.kind == RouteKind.TRAIN}
    pieces_of = {t.id: set(t.pieces) for t in model.station_tracks}
    for candidate in found:
        assert all(way.kind == RouteKind.TRAIN for way in candidate.chain)
        assert all((way.start, way.end) in trains for way in candidate.chain)
        laid = Interlocking(plant).lay_route(candidate.start, candidate.end, RouteKind.TRAIN)
        assert laid.accepted, (candidate.id, laid.message)
        pieces = {p for way in candidate.chain for p in way.pieces}
        if candidate.direction == RouteDirection.IN:
            assert pieces & pieces_of[candidate.track], candidate.id
            assert candidate.chain[0].enters == candidate.exit
        else:
            assert candidate.chain[-1].leaves == candidate.exit
    remote = fjarr.remote_of(plant, TklFjarrChoice(routes=[c.id for c in found]))
    outside = outside_of(model, model.station_id, model.name, remote=remote)
    checked = StationOutside.model_validate(outside.model_dump(mode="json"))
    overview = checked.overview
    assert overview is not None and len(checked.remote_routes) == len(found)
    assert set(overview.routes) == {r.id for r in checked.remote_routes}
    assert all(overview.routes[r.id] for r in checked.remote_routes), "each route lays something"
    mains = {s.name for s in model.signals if s.type in MAINS}
    assert {s.name for s in overview.signals} <= mains, "main signals only, never dwarfs (FR36)"
    assert {e.exit for e in overview.exits} == {r.exit for r in checked.remote_routes}
    numbers = {s.number for s in model.switches}
    shown = {t.id for t in overview.tracks} | {link.id for link in overview.links}
    assert not shown & numbers, "no switch numbers in the overview (FR36)"
    assert overview.rows <= 40 and overview.columns <= 400


# --- the overview is a simple drawing (FR31, FR48, TKL88) ----------------------------------------


Point = tuple[int, int]
"""A column and a row in the overview."""


def drawn(station: str) -> OverviewDrawing:
    plant = plant_of(reference(station))
    found = fjarr.candidates(plant)
    remote = fjarr.remote_of(plant, TklFjarrChoice(routes=[c.id for c in found]))
    assert remote.overview is not None
    return remote.overview


def ends_of(overview: OverviewDrawing) -> dict[str, tuple[Point, Point]]:
    """Each piece's and link's two ends."""
    ends = {t.id: ((t.start, t.row), (t.end, t.row)) for t in overview.tracks}
    ends |= {
        link.id: ((link.from_column, link.from_row), (link.to_column, link.to_row))
        for link in overview.links
    }
    return ends


def touching(overview: OverviewDrawing) -> dict[Point, list[str]]:
    """The pieces and links that end at each point."""
    found: dict[Point, list[str]] = {}
    for piece, ends in ends_of(overview).items():
        for end in ends:
            found.setdefault(end, []).append(piece)
    return found


def standing(overview: OverviewDrawing) -> set[Point]:
    """Where a signal stands or a line leaves."""
    return {(s.column, s.row) for s in overview.signals} | {
        (e.column, e.row) for e in overview.exits
    }


@pytest.mark.parametrize("station", STATIONS)
def test_a_track_is_not_cut_where_only_the_track_circuit_changes(station: str) -> None:
    """A stretch between two signals or switches is one piece, so that its number stands once;
    the track circuits are in the station's own picture."""
    overview = drawn(station)
    tracks = {t.id: t for t in overview.tracks}
    signs = standing(overview)
    for point, pieces in touching(overview).items():
        if point in signs or len(pieces) != 2 or not set(pieces) <= set(tracks):
            continue
        one, other = (tracks[p] for p in pieces)
        assert one.track != other.track, (point, one, other)


@pytest.mark.parametrize("station", STATIONS)
def test_a_ladder_is_one_straight_line_between_its_switches(station: str) -> None:
    """Where only two links meet, nothing is there: a joint in the ladder gives no bend and no
    row of its own."""
    overview = drawn(station)
    links = {link.id for link in overview.links}
    signs = standing(overview)
    for point, pieces in touching(overview).items():
        assert point in signs or not (len(pieces) == 2 and set(pieces) <= links), point
    rows = {row for _, row in touching(overview)}
    assert rows == set(range(overview.rows)), "no empty rows"


@pytest.mark.parametrize("station", STATIONS)
def test_a_route_never_climbs_past_its_track_and_back(station: str) -> None:
    """Where a ladder divides, the switch stands on the nearest track's row: a route never goes
    up to a row that begins there and down again, or the other way round, with nothing on it."""
    overview = drawn(station)
    ends = ends_of(overview)
    meets = touching(overview)
    signs = standing(overview)
    named = {t.id for t in overview.tracks if t.track is not None}
    links = {link.id for link in overview.links}
    for route, laid in overview.routes.items():
        for i, piece in enumerate(laid):
            if piece not in links or i + 1 == len(laid) or laid[i + 1] in links:
                continue
            (corner,) = set(ends[piece]) & set(ends[laid[i + 1]])
            if len(meets[corner]) != 2:
                continue
            came = corner[1] - next(row for point in ends[piece] if (row := point[1]) != corner[1])
            for further in laid[i + 1 :]:
                if further in links:
                    row = next(p[1] for p in ends[further] if p[1] != corner[1])
                    assert (row - corner[1]) * came > 0, (route, piece, further)
                    break
                if further in named or set(ends[further]) & signs:
                    break


@pytest.mark.parametrize("station", STATIONS)
def test_every_signal_stands_on_a_level_piece(station: str) -> None:
    """FR48: every signal sits on a horizontal line, never in the middle of a ladder."""
    overview = drawn(station)
    level = {point for t in overview.tracks for point in ((t.start, t.row), (t.end, t.row))}
    for signal in overview.signals:
        assert (signal.column, signal.row) in level, signal


@pytest.mark.parametrize("station", STATIONS)
def test_a_station_track_has_room_for_its_number_and_a_train(station: str) -> None:
    """However few pieces the owner drew a track with, its longest piece has room for a train
    number of five digits; a switch between two rows leans, and is never upright."""
    overview = drawn(station)
    longest: dict[str, int] = {}
    for piece in overview.tracks:
        if piece.track is not None:
            longest[piece.track] = max(longest.get(piece.track, 0), piece.end - piece.start)
    assert longest and min(longest.values()) >= 6, longest
    assert all(link.from_column < link.to_column for link in overview.links)
    assert all(link.from_row != link.to_row for link in overview.links)


def test_level_0_has_no_catalogue() -> None:
    """FR16: no interlocking that locks routes, no catalogue, automats or overview."""
    assert fjarr.remote_of(None, TklFjarrChoice(routes=["In-12"])) == Remote()
    found = fjarr.problems(None, TklFjarrChoice(routes=["In-12"]), 0)
    assert found and "nivå 0" in found[0]


def test_before_the_owner_chooses_the_outside_is_as_before() -> None:
    model = reference(STATIONS[0])
    plant = plant_of(model)
    before = outside_of(model, model.station_id, model.name)
    assert fjarr.remote_of(plant, None) == Remote()
    assert before.remote_routes == [] and before.overview is None and before.automats == []


def test_the_checks_say_no_to_shunting_routes_unknown_routes_and_two_a3() -> None:
    plant = plant_of(made_up())
    trains = {(w.start, w.end) for w in plant.preferred() if w.kind == RouteKind.TRAIN}
    shunting = next(
        w
        for w in plant.preferred()
        if w.kind == RouteKind.SHUNTING and (w.start, w.end) not in trains
    )
    settings = TklFjarrChoice(
        routes=[f"{shunting.start}-{shunting.end}", "X-Y", "In-12"],
        automats=[
            TklAutomatSpec(code="A3", kind=AutomatKind.A3, default=True),
            TklAutomatSpec(code="A3b", kind=AutomatKind.A3, default=True),
            TklAutomatSpec(code="AN", kind=AutomatKind.AN),
        ],
    )
    found = fjarr.problems(plant, settings, 2)
    assert any("växlingsväg" in p and "FR10" in p for p in found)
    assert any("X-Y finns inte" in p for p in found)
    assert any("bara en A3" in p for p in found)
    assert any("Bara en automat kan vara förvald" in p for p in found)
    assert any("välj infartssignalen" in p for p in found)
    assert fjarr.problems(plant, TklFjarrChoice(routes=["In-12"]), 2) == []


def test_the_suggestion_has_a3_as_the_default_and_the_local_release_codes() -> None:
    """FR29, FR39: A3, A2 and A1, the default A3, and one code per local release function, as
    the panel function has it in 95 or 85, else L1."""
    for station in STATIONS:
        model = reference(station)
        suggested = fjarr.suggested(model)
        assert [(a.code, a.default) for a in suggested[:3]] == [
            ("A3", True),
            ("A2", False),
            ("A1", False),
        ]
        locals_ = [a for a in suggested if a.kind == AutomatKind.LOCAL_RELEASE]
        assert [a.function for a in locals_] == fjarr.local_releases(model)
        for local in locals_:
            function = next(f for f in model.functions if f.name == local.function)
            assert local.code == (function.codes.get("95") or function.codes.get("85") or "L1")


# --- Studio's API and the store ------------------------------------------------------------------


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    made = tkl(tmp_path)
    assert set_up(made).status_code == 201
    return made


def page(client: TestClient) -> TklFjarrStudio:
    answer = client.get(F)
    assert answer.status_code == 200, answer.text
    return TklFjarrStudio.model_validate(answer.json())


def test_studio_at_level_0_says_there_is_no_catalogue(client: TestClient) -> None:
    found = page(client)
    assert found.level == 0 and found.candidates == [] and found.note is not None
    assert "FR16" in found.note
    assert client.put(F, json={"routes": ["In-12"]}).status_code == 404


def test_studio_keeps_the_choice_with_the_model_and_versions_it(client: TestClient) -> None:
    assert client.put(API + "/studio/model", content=to_json(made_up())).status_code == 200
    found = page(client)
    assert not found.kept and found.level == 2
    assert {c.id for c in found.candidates} >= {"In-12", "In-22", "12-Ut2"}
    assert found.outside is not None and found.outside.remote_routes == []
    refused = client.put(F, json={"routes": ["In-12", "D-22"]})
    assert refused.status_code == 422
    assert any("växlingsväg" in p for p in refused.json()["detail"]["problems"])
    chosen = {"routes": ["In-12", "12-Ut2"], "automats": [{"code": "A3", "kind": "a3"}]}
    saved = client.put(F, json=chosen)
    assert saved.status_code == 200, saved.text
    kept = TklFjarrStudio.model_validate(saved.json())
    assert kept.kept and [c.id for c in kept.candidates if c.chosen] == ["In-12", "12-Ut2"]
    studio = client.get(API + "/studio").json()
    assert studio["changed"] is True
    draft = StationOutside.model_validate(studio["draft"])
    assert [r.id for r in draft.remote_routes] == ["In-12", "12-Ut2"]
    assert [a.code for a in draft.automats] == ["A3"] and draft.overview is not None
    version = client.post(API + "/studio/version").json()
    assert version["changed"] is False
    store = client.app.state.store  # type: ignore[attr-defined]
    slot = "lokal"
    assert store.fjarr_of_version(slot, version["versions"][0]["number"]).routes == [
        "In-12",
        "12-Ut2",
    ]
    assert client.delete(API + "/studio/model").status_code == 200
    assert store.fjarr(slot) is None, "the choice goes with the model"


def test_provbanan_draws_its_remote_station_as_the_model_does() -> None:
    """Provbanan's station with a remote catalogue has a reference station's outside, written
    into the meet package: its overview is the one Studio makes from the model today, so that
    whoever tries the remote control there sees the same picture as with a station of their own."""
    meet = json.loads(PROVBANAN.read_text("utf-8"))
    outside = next(
        found
        for place in meet["places"]
        if (found := (place.get("station") or {}).get("outside")) and found["remote_routes"]
    )
    chosen = [r["id"] for r in outside["remote_routes"]]
    drawings = []
    for station in STATIONS:
        plant = plant_of(reference(station))
        if set(chosen) <= {c.id for c in fjarr.candidates(plant)}:
            overview = fjarr.remote_of(plant, TklFjarrChoice(routes=chosen)).overview
            assert overview is not None
            drawings.append(overview.model_dump(mode="json"))
    # The meet couples its own sections to the station's exits, so only their names differ.
    unnamed = [{**d, "exits": [{**e, "exit": ""} for e in d["exits"]]} for d in drawings]
    here = outside["overview"]
    assert {**here, "exits": [{**e, "exit": ""} for e in here["exits"]]} in unnamed


@pytest.mark.parametrize("station", STATIONS)
def test_overview_positions_only_use_the_public_drawing(station: str) -> None:
    """FR48, TKL7: all ordinary forks with three visible legs, also two sharing a trunk.
    Gaps are pairs of public stroke and end. No address or switch number leaves the station."""
    model = reference(station)
    plant = plant_of(model)
    routes = fjarr.candidates(plant)
    remote = fjarr.remote_of(plant, TklFjarrChoice(routes=[c.id for c in routes]))
    outside = outside_of(model, model.station_id, model.name, remote=remote)
    overview = outside.overview
    assert overview is not None
    legs = fjarr.overview_legs(plant, outside)
    reached = {p for route in routes for way in route.chain for p in way.pieces}
    reached.update(p for route in routes for p in plant.exits[route.exit].pieces)
    visible = {
        switch.number
        for switch in model.switches
        if switch.control == SwitchControl.TKL
        and switch.trunk in reached
        and switch.straight in reached
        and switch.diverging in reached
    }
    assert {leg.part for leg in legs} == visible
    public = {t.id for t in overview.tracks} | {link.id for link in overview.links}
    assert fjarr.overview_gaps(legs, {}) == {}
    for part in visible:
        straight = fjarr.overview_gaps(legs, {part: Position.PLUS})
        diverging = fjarr.overview_gaps(legs, {part: Position.MINUS})
        assert len(straight) == len(diverging) == 1
        assert straight != diverging and set(straight | diverging) <= public
        assert fjarr.overview_gaps(legs, {part: None}) == {}
    # Do not project a newly edited panel onto an older outside with different geometry.
    other = overview.model_copy(update={"columns": overview.columns + 1})
    assert not fjarr.overview_legs(plant, outside.model_copy(update={"overview": other}))
    assert not fjarr.overview_legs(plant, outside.model_copy(update={"overview": None}))


def test_a_level_three_station_only_shows_confirmed_switches_on_the_overview() -> None:
    it = Interlocking(plant_of(made_up().model_copy(update={"level": 3})))
    part = next(iter(it.positions))
    assert not known_positions(it)
    assert it.field_connect(TklFieldMode.PRETEND).accepted
    assert known_positions(it)[part] is None
    reported = Position.MINUS if it.positions[part] == Position.PLUS else Position.PLUS
    it.field_reports([SwitchReported(part, reported)])
    assert known_positions(it)[part] == reported
    it.field_reports([SwitchReported(part, None)])
    assert known_positions(it)[part] is None
    it.field_connect(None)
    assert not known_positions(it)

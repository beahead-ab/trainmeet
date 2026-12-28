"""The page Skivan (SD33, SD83, TKL72): the turntable's routes on a page of their own, and the
dial for the track that turns the bridge a step per track and lays the route there."""

from __future__ import annotations

import pytest

from contracts.station_model import StationModel
from contracts.tkl import (
    DeckDial,
    DeckKeyType,
    DeckMode,
    DeckModelId,
    DeckPageKind,
    TklDeckFace,
    TklDeckProfile,
    TklFunctionAction,
)
from tkl.deck import logic
from tkl.deck.checks import check
from tkl.deck.deviations import known_of
from tkl.deck.logic import Deck
from tkl.deck.models import MODELS, model_of
from tkl.deck.profile import build, geography_of
from tkl.stallverk import Interlocking, plant_of
from tkl.tests.test_deck_logic import Hands, Station, provbanan
from tkl.tests.test_deck_profile import STATIONS, station
from tkl.tests.test_standard_routes import turntable_station

ARROW = "\N{RIGHTWARDS ARROW}"

# The reference stations with a turntable, by how many tracks it has: the names stay in the
# model files (RS13).
WITH_TURNTABLE = sorted(
    (name for name in STATIONS if station(name)[0].turntables),
    key=lambda name: len(station(name)[0].turntables[0].tracks),
)
SMALL, BIG = WITH_TURNTABLE[0], WITH_TURNTABLE[-1]


def at(model: StationModel) -> Station:
    it = Interlocking(plant_of(model))
    return Station(model, it, Hands(it))


def pages(made: TklDeckProfile) -> list[tuple[str, list[str]]]:
    return [
        (
            p.name,
            [
                f"{k.route.start}{ARROW}{k.route.end}"
                for k in p.keys
                if k is not None and k.type == DeckKeyType.ROUTE and k.route is not None
            ],
        )
        for p in made.pages
        if p.kind == DeckPageKind.TURNTABLE
    ]


def made(name: str, model_id: DeckModelId) -> TklDeckProfile:
    _model, plant, panel = station(name)
    return build(plant, panel, model_of(model_id).grid, model_id)


def on_the_page(s: Station, model_id: DeckModelId = DeckModelId.PLUS) -> Deck:
    deck = s.deck(model_id)
    logic.go_mode(deck, s.world(), DeckMode.PLACES)
    deck.page = next(
        i for i, p in enumerate(deck.profile.pages) if p.kind == DeckPageKind.TURNTABLE
    )
    return deck


def turned(s: Station, deck: Deck, step: int = 0, pushed: bool = False) -> None:
    number = deck.profile.dials[DeckMode.PLACES].index(DeckDial.GOAL)
    logic.dial(deck, s.selection, s.world(), s.hands, number, step, pushed)


def shown(s: Station, deck: Deck) -> tuple[str, str, str]:
    number = deck.profile.dials[DeckMode.PLACES].index(DeckDial.GOAL)
    found = logic.view(deck, s.selection, s.world()).strip[number]
    return found.label, found.value, found.under


# --- the page -----------------------------------------------------------------------------------


def test_the_turntables_routes_have_a_page_of_their_own_to_it_then_from_it_then_over_it() -> None:
    assert pages(made(SMALL, DeckModelId.FIFTEEN)) == [
        (
            "Skivan",
            [
                f"Spår 4{ARROW}Vändskivan",
                f"Stall 1{ARROW}Vändskivan",
                f"Stopp 4{ARROW}Vändskivan",
                f"Vändskivan{ARROW}Spår 4",
                f"Vändskivan{ARROW}Stall 1",
                f"Vändskivan{ARROW}Stopp 4",
                f"Spår 4{ARROW}Stall 1",
                f"Stall 1{ARROW}Spår 4",
                f"Stall 1{ARROW}Stopp 4",
                f"Stopp 4{ARROW}Stall 1",
            ],
        )
    ]


@pytest.mark.parametrize("model_id", [m.id for m in MODELS if m.id != DeckModelId.PEDAL])
def test_every_route_to_and_from_a_big_turntable_is_on_a_page(model_id: DeckModelId) -> None:
    """Fourteen stalls: to the turntable on pages of their own, and from it. The way out has no
    route, since its switches are laid by hand; the small turntable above has one."""
    found = pages(made(BIG, model_id))
    every = [r for _, routes in found for r in routes]
    assert len(every) == len(set(every)) == 28
    for name, routes in found:
        assert routes, name
        if name.startswith("Till skivan"):
            assert all(r.endswith(f"{ARROW}Vändskivan") for r in routes), name
        elif name.startswith("Från skivan"):
            assert all(r.startswith(f"Vändskivan{ARROW}") for r in routes), name
        else:
            assert name == "Skivan"
    stalls = [r.split(ARROW)[0] for r in every if r.endswith("Vändskivan")]
    assert stalls[:3] == ["Stall 1", "Stall 2", "Stall 3"], "in the numbers' order"


def test_a_station_without_a_turntable_has_no_such_page() -> None:
    s = provbanan()
    assert pages(s.deck().profile) == []


def test_a_key_on_the_page_lays_the_route_and_turns_the_bridge() -> None:
    s = at(turntable_station(level=1))
    deck = on_the_page(s, DeckModelId.FIFTEEN)
    page, index = next(
        (p, i)
        for p, made in enumerate(deck.profile.pages)
        if made.kind == DeckPageKind.TURNTABLE
        for i, k in enumerate(made.keys)
        if k is not None and k.route is not None and k.route.end == "Stall2"
    )
    deck.page = page
    s.press(deck, index)
    assert deck.accepted, deck.message
    assert s.it.view().turntables == {"Vändskivan": "r"}


def test_the_key_says_the_track_and_which_way_over_the_whole_width() -> None:
    """Vändskivan in every key left the track too small to read, or cut away."""
    s = at(turntable_station(level=1))
    deck = on_the_page(s, DeckModelId.XL)
    faces = {f.label: (f.top, f.text) for f in s.faces(deck) if f.type == "route"}
    assert faces[f"Stall2{ARROW}Vändskivan"] == ("till skivan", "Stall2")
    assert faces[f"Vändskivan{ARROW}Stall2"] == ("från skivan", "Stall2")
    assert faces[f"4{ARROW}Stall"] == ("", f"4{ARROW}Stall")


def test_the_pages_routes_count_as_reached() -> None:
    """SD44: Studio's check sees the turntable's routes as snabbvägar."""
    _model, plant, panel = station(SMALL)
    profile = made(SMALL, DeckModelId.FIFTEEN)
    geo = geography_of(plant, panel)
    found = check(profile, plant, geo, known_of(plant, geo))
    assert found.quick == 10
    assert not found.problems


# --- the dial -----------------------------------------------------------------------------------


def test_the_dial_turns_the_bridge_a_step_per_track_and_around() -> None:
    s = at(turntable_station(level=1))
    deck = on_the_page(s)
    assert shown(s, deck)[:2] == ("Skivan", "\N{EN DASH}")
    seen = []
    for _ in range(4):
        turned(s, deck, 1)
        assert deck.accepted, deck.message
        seen.append(shown(s, deck)[1])
    assert set(seen) == {"4", "Stall", "Stall2"} and seen[3] == seen[0]
    turned(s, deck, -1)
    assert shown(s, deck)[1] == seen[2], "back a track"


def test_the_tracks_come_in_the_order_around_the_turntable() -> None:
    """Turned to the right the bridge goes clockwise, whatever order the model has the tracks in."""
    s = at(station(BIG)[0])
    table = s.model.turntables[0]
    clockwise = [t.piece for t in sorted(table.tracks, key=lambda t: -(t.angle % 360))]
    deck = on_the_page(s)
    turned(s, deck, 1)
    asked = [c.removeprefix("turn ") for c in s.hands.calls if c.startswith("turn ")]
    for _ in range(3):
        turned(s, deck, 1)
    asked = [c.removeprefix("turn ") for c in s.hands.calls if c.startswith("turn ")]
    first = clockwise.index(asked[0])
    assert asked == [clockwise[(first + n) % len(clockwise)] for n in range(4)]


def test_the_dial_goes_on_from_where_the_bridge_stands() -> None:
    """The panel turned it: the next step is from there, not from the dial's last."""
    s = at(station(BIG)[0])
    table = s.model.turntables[0]
    clockwise = [t.piece for t in sorted(table.tracks, key=lambda t: -(t.angle % 360))]
    deck = on_the_page(s)
    turned(s, deck, 1)
    assert s.it.function("Vändskivan", TklFunctionAction.SET, clockwise[5]).accepted
    turned(s, deck, 1)
    assert s.hands.calls[-1] == f"turn {clockwise[6]}"


def test_a_press_on_the_dial_lays_the_route_there() -> None:
    s = at(turntable_station(level=1))
    deck = on_the_page(s)
    for _ in range(3):
        if shown(s, deck)[1] != "Stall2":
            turned(s, deck, 1)
    assert shown(s, deck)[2] == "tryck: lägg vägen"
    turned(s, deck, pushed=True)
    assert s.hands.calls[-1] == "route Vändskivan Stall2"
    assert [(r.start, r.end) for r in s.it.view().routes] == [("Vändskivan", "Stall2")]


def test_a_route_that_holds_the_bridge_says_no_on_the_deck() -> None:
    s = at(turntable_station(level=1))
    deck = on_the_page(s)
    assert s.it.set_route("Vändskivan", "Stall2").accepted
    turned(s, deck, 1)
    assert deck.accepted is False
    assert deck.message is not None and "låst i vägen" in deck.message
    assert shown(s, deck)[1] == "Stall2", "the bridge stands where it stood"


def test_a_long_reason_stands_whole_on_the_key_for_a_screen_reader() -> None:
    """It used to be longer than a key's label may be, and then the deck had no view at all."""
    s = at(turntable_station(level=1))
    deck = on_the_page(s)
    assert s.it.set_route("Vändskivan", "Stall2").accepted
    refused = next(f for f in s.faces(deck) if f.text == "4")
    assert refused.label == (
        f"4{ARROW}Vändskivan: Vändskivan står mot ett annat spår för vägen "
        f"Vändskivan {ARROW} Stall2."
    )


def test_text_longer_than_a_key_holds_is_cut_not_refused() -> None:
    face = TklDeckFace(text="x" * 61, label="y" * 201)
    assert (len(face.text), face.text[-1]) == (60, "\N{HORIZONTAL ELLIPSIS}")
    assert (len(face.label), face.label[-1]) == (200, "\N{HORIZONTAL ELLIPSIS}")


def test_a_track_without_a_route_says_so() -> None:
    """A track that only crosses under the turntable's edge has no route: nothing is laid."""
    s = at(station(BIG)[0])
    deck = on_the_page(s)
    assert s.it.function("Vändskivan", TklFunctionAction.SET, "p93").accepted
    label = shown(s, deck)[1]
    assert shown(s, deck)[2] == "ingen väg dit"
    turned(s, deck, pushed=True)
    assert deck.message == f"Ingen väg från Vändskivan till {label}."
    assert not s.it.view().routes


def test_before_the_bridge_is_turned_a_press_lays_nothing() -> None:
    s = at(turntable_station(level=1))
    deck = on_the_page(s)
    turned(s, deck, pushed=True)
    assert deck.message == "Vrid Vändskivan till ett spår först."
    assert not s.it.view().routes


def test_on_the_other_pages_the_dial_chooses_a_goal_as_before() -> None:
    s = at(turntable_station(level=1))
    deck = s.deck(DeckModelId.PLUS)
    logic.go_mode(deck, s.world(), DeckMode.PLACES)
    turned(s, deck, 1)
    assert shown(s, deck)[0] == "Mål"
    assert not [c for c in s.hands.calls if c.startswith("turn")]

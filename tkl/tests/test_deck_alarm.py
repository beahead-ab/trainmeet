"""Larmknappen (SD15, SD16, TKL59, TKL76): what waits on the alarm key, the oldest first: the
shunter's request with Godkänn, Neka and Visa i panelen, the neighbour's clearance question, a
ring that a press answers, a station offered and a local area asked for from afar, and faults. The
fjärrtågklarerare's deck has the same on its clock. No code names a station (RS13)."""

from __future__ import annotations

from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from contracts import station
from contracts.station_model import StationModel
from contracts.tkl import (
    DeckModelId,
    ObjectKind,
    TklDeckFace,
    TklDeckSettings,
    TklFault,
    TklField,
    TklFieldMode,
    TklFjarr,
)
from tkl import track_plan
from tkl.deck import alarm, logic, look, remote
from tkl.deck.logic import Deck, Said, Selection, World
from tkl.deck.models import BY_ID, model_of
from tkl.deck.profile import build, geography_of
from tkl.stallverk import Interlocking, plant_of
from tkl.tests import test_deck_logic as station_deck
from tkl.tests.test_deck_yard import PART, two_ends

NOW = datetime(2026, 12, 25, 9, 0, 0, tzinfo=UTC)
CLOCK = station.Clock(time="06:10", seconds=22200, running=True, speed=6, game_day=1)
NEXT = "vby"
ME = station.Receiver(client_id="tkl-1", kind=station.ClientKind.TKL, name="Provby")


class Hands(station_deck.Hands):
    """The station's own functions for its parts, and commands to another place, recorded."""

    def __init__(self, it: Interlocking) -> None:
        super().__init__(it)
        self.afar: list[tuple[str, station.Action, dict[str, object]]] = []
        self.no: str | None = None

    def part_reply(self, request: int, approved: bool) -> Said:
        self.calls.append(f"reply {request} {approved}")
        if self.no is not None:
            return Said(False, self.no)
        return self.said(self.it.part_reply(request, approved))

    def part_show(self, request: int) -> Said:
        self.calls.append(f"show {request}")
        return self.said(self.it.part_show(request))

    def part_ring_answer(self, part: str) -> Said:
        self.calls.append(f"answer {part}")
        return self.said(self.it.part_ring_answer(part))

    def command_at(self, place: str, action: station.Action, payload: dict[str, object]) -> Said:
        self.afar.append((place, action, payload))
        return Said(self.no is None, self.no or "Ja.")


@dataclass
class Rig:
    model: StationModel
    it: Interlocking
    hands: Hands
    snapshot: station.Snapshot | None = None
    fjarr: TklFjarr | None = None
    clock: list[datetime] = field(default_factory=lambda: [NOW])
    now: float = 100.0
    selection: Selection = field(default_factory=Selection)

    def world(self) -> World:
        panel = track_plan.panel_of(self.model)
        return World(
            plant=self.it.plant,
            geo=geography_of(self.it.plant, panel),
            interlocking=self.it,
            snapshot=self.snapshot,
            fjarr=self.fjarr,
            time="06:10",
            station="Provby",
            now=self.now,
            moment=self.clock[0],
        )

    def deck(self, model_id: DeckModelId = DeckModelId.FIFTEEN) -> Deck:
        grid = model_of(model_id).grid
        made = build(self.it.plant, track_plan.panel_of(self.model), grid, model_id)
        given = TklDeckSettings(serial="d-1", model=model_id, grid=grid)
        return logic.open_deck(given, made, self.world())

    def faces(self, deck: Deck) -> list[TklDeckFace]:
        return logic.view(deck, self.selection, self.world()).keys

    def press(self, deck: Deck, key: int) -> None:
        logic.press(deck, self.selection, self.world(), self.hands, key, False)

    def alarm(self, deck: Deck) -> int:
        page = logic.current(deck)
        assert page is not None
        return next(i for i, k in enumerate(page.keys) if k and k.type.value == "alarm")

    def later(self, seconds: float) -> None:
        self.clock[0] += timedelta(seconds=seconds)
        self.now += seconds


@pytest.fixture
def rig() -> Iterator[Rig]:
    model = two_ends()
    clock = [NOW]
    it = Interlocking(plant_of(model), now=lambda: clock[0])
    yield Rig(model, it, Hands(it), clock=clock)


def words(faces: list[TklDeckFace]) -> list[str]:
    return [f.text for f in faces if f.type != "empty"]


# --- the shunter's request (SD16, TKL59) ---------------------------------------------------------


def test_the_shunters_request_is_approved_with_a_second_press(rig: Rig) -> None:
    """SD16: the alarm key says who asks for what. A press opens Godkänn, Neka and Visa i
    panelen, and does nothing itself; Godkänn lays the route as the panel's box does."""
    assert rig.it.part_request(PART, "HUt").accepted
    deck = rig.deck()
    key = rig.alarm(deck)
    name = rig.it.plant.parts[PART].name
    face = rig.faces(deck)[key]
    assert (face.type, face.top, face.text) == ("alarm", "begär väg", name)
    assert face.under == rig.it.view().parts[0].requests[0].said
    rig.press(deck, key)
    assert rig.hands.calls == [], "the alarm key never does anything itself"
    faces = rig.faces(deck)
    assert [f.text for f in faces[1:4]] == ["Godkänn", "Neka", "Visa"]
    assert faces[-1].text == "Tillbaka"
    rig.press(deck, 1)
    [request] = rig.it.view().parts[0].requests
    assert request.state.value == "approved" and rig.it.view().routes
    assert deck.overlay is None and rig.faces(deck)[key].type == "clock"


def test_neka_refuses_the_request(rig: Rig) -> None:
    assert rig.it.part_request(PART, "HUt").accepted
    deck = rig.deck()
    rig.press(deck, rig.alarm(deck))
    rig.press(deck, 2)
    assert rig.it.view().parts[0].requests == []
    assert "nekade" in (deck.message or "") and deck.overlay is None


def test_visa_i_panelen_marks_the_request_for_the_panel(rig: Rig) -> None:
    """SD16: Visa i panelen answers nothing. The interlocking notes it on the request, a new
    revision, and every panel marks the route; the page stays for the answer."""
    assert rig.it.part_request(PART, "HUt").accepted
    deck = rig.deck()
    rig.press(deck, rig.alarm(deck))
    before = rig.it.view().revision
    rig.press(deck, 3)
    [request] = rig.it.view().parts[0].requests
    assert request.shown == NOW and request.state.value == "waiting"
    assert rig.it.view().revision > before
    assert deck.overlay is not None, "the answers are still there"


def test_a_request_that_cannot_be_laid_now_keeps_its_page_with_the_reason(rig: Rig) -> None:
    """The interlocking's no to Godkänn stands on the key, red for three seconds (SD18), and the
    request waits for another answer."""
    assert rig.it.part_request(PART, "HUt").accepted
    rig.hands.no = "Spårledningen v är låst i vägen U1 → B."
    deck = rig.deck()
    rig.press(deck, rig.alarm(deck))
    rig.press(deck, 1)
    [request] = rig.it.view().parts[0].requests
    assert request.state.value == "waiting"
    assert deck.overlay is not None
    assert rig.faces(deck)[1].bg == look.RED and rig.faces(deck)[1].text == "Godkänn"
    rig.later(logic.FLASH_SECONDS + 1)
    assert rig.faces(deck)[1].bg == look.GREEN, "to try again"


def test_a_case_answered_elsewhere_closes_its_page(rig: Rig) -> None:
    """Rutan i ställverket finns kvar: when the panel answers first, the deck's page goes, and a
    late press on Godkänn does nothing."""
    assert rig.it.part_request(PART, "HUt").accepted
    deck = rig.deck()
    rig.press(deck, rig.alarm(deck))
    assert rig.it.part_reply(rig.it.view().parts[0].requests[0].id, False).accepted
    rig.press(deck, 1)
    assert rig.hands.calls == [] and deck.overlay is None
    assert deck.message == alarm.GONE


# --- Ring (TKL76) --------------------------------------------------------------------------------


def test_a_press_answers_a_ring(rig: Rig) -> None:
    assert rig.it.part_ring(PART).accepted
    deck = rig.deck()
    key = rig.alarm(deck)
    face = rig.faces(deck)[key]
    assert (face.top, face.under) == ("ringer", "svara") and face.blink
    rig.press(deck, key)
    assert rig.hands.calls == [f"answer {PART}"]
    assert rig.it.view().parts[0].rings is None
    assert rig.faces(deck)[key].type == "clock"


def test_the_oldest_comes_first_with_how_many_wait(rig: Rig) -> None:
    """SD15: the shunter rang first, then asked for a route: the ring is first, +1; answered,
    the request is there."""
    rig.it.part_ring(PART)
    rig.later(20)
    rig.it.part_request(PART, "HUt")
    deck = rig.deck()
    key = rig.alarm(deck)
    assert rig.faces(deck)[key].top == "ringer +1"
    rig.press(deck, key)
    assert rig.faces(deck)[key].top == "begär väg"


def test_a_clearance_question_is_placed_by_the_game_clock(rig: Rig) -> None:
    """The neighbour's question has the game clock's time: asked two game minutes ago at speed 6
    is 20 seconds ago, before a ring 10 seconds ago and after one 30 seconds ago."""
    asked = station_deck.snapshot(asks=True)
    [question] = asked.clearances
    rig.snapshot = asked.model_copy(
        update={
            "clock": CLOCK,
            "clearances": [question.model_copy(update={"requested_at": "06:08"})],
        }
    )
    deck = rig.deck()
    rig.later(-10)
    rig.it.part_ring(PART)
    rig.later(10)
    assert rig.faces(deck)[rig.alarm(deck)].top == "klarering +1"
    rig.it.part_ring_answer(PART)
    rig.later(-30)
    rig.it.part_ring(PART)
    rig.later(30)
    assert rig.faces(deck)[rig.alarm(deck)].top == "ringer +1"


def test_the_remote_controlled_stations_deck_does_not_answer_the_parts(rig: Rig) -> None:
    """TKL100: while the station is remote-controlled whoever controls it answers, so nothing
    waits for the station's own deck."""
    rig.it.part_ring(PART)
    rig.it.part_request(PART, "HUt")
    rig.it.fjarr = rig.it.fjarr.model_copy(update={"controller": "Fjärr"})
    deck = rig.deck()
    assert rig.faces(deck)[rig.alarm(deck)].type == "clock"


# --- fjärrstyrning (TKL76) -----------------------------------------------------------------------


def picture(**more: Any) -> TklFjarr:
    """The neighbour, controlled from here, with what waits there."""
    offered = more.pop("offers", [])
    there = station.OverviewPlace(
        place=station.Neighbour(place=NEXT, code="Vby", name="Västerby"),
        mode=station.PlaceMode.OFFERED if offered else station.PlaceMode.REMOTE,
        controllable=True,
        **more,
    )
    context = station.MeetContext(meet_id="m1", version=1, game_day=1, epoch=0)
    return TklFjarr(
        overview=station.Overview(context=context, clock=CLOCK, places=[there]),
        client_id=ME.client_id,
        controls=[] if offered else [NEXT],
        offers=offered,
        heard=NOW,
    )


def test_an_offered_station_is_taken_or_declined(rig: Rig) -> None:
    """A station offered (FR8): the alarm key says which and how long the offer stands; a press
    opens Ta emot and Avböj."""
    rig.fjarr = picture(offers=[station.OfferHere(place=NEXT, to=ME, expires_in=45)])
    deck = rig.deck()
    key = rig.alarm(deck)
    face = rig.faces(deck)[key]
    assert (face.top, face.text, face.under) == ("erbjuden", "Västerby", "0:45 kvar")
    rig.press(deck, key)
    assert [f.text for f in rig.faces(deck)[1:3]] == ["Ta emot", "Avböj"]
    rig.press(deck, 1)
    assert rig.hands.afar == [(NEXT, station.Action.PLACE_OFFER_ANSWER, {"accept": True})]


def test_a_local_area_is_given_or_refused(rig: Rig) -> None:
    """A local area the people at a station controlled from here ask for (FR20)."""
    asked = station.LocalRequestHere(code="L1", asked_at="06:09")
    rig.fjarr = picture(local_requests=[asked])
    deck = rig.deck()
    key = rig.alarm(deck)
    face = rig.faces(deck)[key]
    assert (face.top, face.text, face.under) == ("lokalt område", "Västerby", "begär L1")
    rig.press(deck, key)
    assert [f.text for f in rig.faces(deck)[1:3]] == ["Ge", "Neka"]
    rig.press(deck, 2)
    assert rig.hands.afar == [
        (NEXT, station.Action.LOCAL_RELEASE_RESPONSE, {"code": "L1", "give": False})
    ]


def test_an_answer_from_afar_is_not_asked_for_again_until_the_station_has_done_it(
    rig: Rig,
) -> None:
    """The station's picture shows the request until its interlocking has done the answer: the
    alarm key does not ask for it again meanwhile, but does when nothing has come of it."""
    asks = station.PartRequest(
        request_id="7", part="bg", text="Bangården begär.", part_name="Bangården", said="52 → 3"
    )
    rig.fjarr = picture(route_state=station.RouteState(part_requests=[asks]))
    deck = rig.deck()
    key = rig.alarm(deck)
    assert rig.faces(deck)[key].text == "Bangården"
    rig.press(deck, key)
    assert [f.text for f in rig.faces(deck)[1:4]] == ["Godkänn", "Neka", ""], "no panel here"
    rig.press(deck, 1)
    assert rig.hands.afar == [
        (
            NEXT,
            station.Action.PART_ANSWER,
            {"part": "bg", "request_id": "7", "approve": True},
        )
    ]
    assert rig.faces(deck)[key].type == "clock"
    rig.later(alarm.ANSWERED_SECONDS + 1)
    assert rig.faces(deck)[key].type == "alarm"


def test_a_no_from_hubben_keeps_the_case(rig: Rig) -> None:
    rig.hands.no = "Erbjudandet har gått ut."
    rig.fjarr = picture(offers=[station.OfferHere(place=NEXT, to=ME, expires_in=1)])
    deck = rig.deck()
    rig.press(deck, rig.alarm(deck))
    rig.press(deck, 1)
    assert deck.accepted is False and deck.overlay is not None


# --- faults --------------------------------------------------------------------------------------


def test_a_fault_stands_after_what_can_be_answered(rig: Rig) -> None:
    """A fault has no time and nothing to answer: it stands last, and its page has only
    Tillbaka."""
    fault = alarm.Case(kind="fault", top="Fel", text="A", under="växel 2 ligger fel")
    ring = alarm.Case(kind="ring", top="ringer", text="B", under="svara", since=5.0, part="b")
    assert alarm.ordered([fault, ring]) == [ring, fault]
    faces = alarm.page(fault, 6, look.EMPTY)
    assert [f.type for f in faces] == ["case", *["empty"] * 5]


def test_a_signal_or_a_switch_that_shows_something_else_waits_on_the_alarm_key(rig: Rig) -> None:
    """SD15: fel på växel eller signal."""
    state = rig.it.view()
    faults = [
        TklFault(
            kind=ObjectKind.SIGNAL,
            name="In",
            text="Signal In visar kör, men ska visa stopp.",
            since=NOW,
        ),
        TklFault(
            kind=ObjectKind.SWITCH,
            name="1",
            text="Växel 1 rapporterar +, men ska ligga i \N{MINUS SIGN}.",
            since=NOW,
        ),
    ]
    at = TklField(mode=TklFieldMode.LOCONET, since=NOW, faults=faults)
    found = alarm.here(state.model_copy(update={"field": at}), None, NOW)
    assert [(c.kind, c.top, c.text) for c in found] == [
        ("fault", "Fel", "Signal In"),
        ("fault", "Fel", "Växel 1"),
    ]
    assert found[0].under == "visar kör, men ska visa stopp"
    assert found[1].under == "rapporterar +, men ska ligga i \N{MINUS SIGN}"


# --- the fjärrtågklarerare's deck ----------------------------------------------------------------


def test_the_fjarr_decks_clock_has_the_same_cases() -> None:
    """SD15, SD37: the clock on the fjärrtågklarerare's deck is the alarm key: the parts'
    requests and the local areas asked for, with the answers as keys of their own."""
    asked = station.LocalRequestHere(code="L1", asked_at="06:09")
    seen = picture(local_requests=[asked])
    stations = remote.stations(seen)
    grid = BY_ID[DeckModelId.FIFTEEN].grid
    profile = remote.build(grid, DeckModelId.FIFTEEN, stations)
    given = TklDeckSettings(serial="f-1", model=DeckModelId.FIFTEEN, grid=grid)
    deck = remote.open_deck(given, profile)
    here = remote.RemoteWorld(fjarr=seen, time="06:10", name="Fjärr", now=100.0, moment=NOW)
    page = deck.profile.pages[deck.page]
    clock = next(
        i for i, k in enumerate(page.keys) if k and k.action and k.action.value == "klocka"
    )
    assert remote.view(deck, here).keys[clock].under == "begär L1"
    sent: list[tuple[str, station.Action, dict[str, object]]] = []

    class Sends:
        def command(self, place: str, action: station.Action, payload: dict[str, object]) -> Said:
            sent.append((place, action, payload))
            return Said(True, "Ja.")

    remote.press(deck, here, Sends(), clock)
    faces = remote.view(deck, here).keys
    assert sent == [] and [f.text for f in faces[1:3]] == ["Ge", "Neka"]
    remote.press(deck, here, Sends(), 1)
    assert sent == [(NEXT, station.Action.LOCAL_RELEASE_RESPONSE, {"code": "L1", "give": True})]
    assert deck.overlay is None
    assert remote.view(deck, here).keys[clock].type == "clock"


def test_the_fjarr_decks_revision_follows_what_waits() -> None:
    asked = station.LocalRequestHere(code="L1", asked_at="06:09")
    asks = station.PartRequest(request_id="7", part="bg", text="Bangården begär.")
    empty = remote.shown_of(picture())
    assert remote.shown_of(picture(local_requests=[asked])) != empty
    state = station.RouteState(part_requests=[asks])
    assert remote.shown_of(picture(route_state=state)) != empty

"""Lokföraren in Drift (LOK-01–LOK-41), ported from the old Server's test_lokforaren.py where the
behaviour is the same: the duties in a list, search on the paper's number, a service per driver,
the check-in that fades on the meet clock, and the photo icon. New: the first claim wins, the
hand-out, the alarm when a service is released on the line, Framme, the game's settings, the mark
Ändrat and the clock that is always Drift's.

Provbanan has five duties: 1 (Medel) is train 101 Norrby–Sjövik and back as 104; 2 and 4 are
Lätt, 3 is Erfaren and 5 Medel. The clock goes 4× from 06:00.
"""

from __future__ import annotations

import hashlib
import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from importlib.resources import files
from pathlib import Path
from uuid import uuid4

import pytest

from contracts import drift as events
from contracts import station
from contracts.common import Weekday
from contracts.meet import DefaultTrack, DriverLevel, Duty, MeetPackage
from contracts.reasons import Reason
from drift import drivers
from drift.engine import Caller, Drift, Refused
from drift.now import now as nu
from drift.store import PreviewStore, UnknownDriver

START = datetime(2026, 11, 18, 9, 0, tzinfo=UTC)
D1 = events.ServiceRef(kind=events.ServiceKind.DUTY, id="d1")
D2 = events.ServiceRef(kind=events.ServiceKind.DUTY, id="d2")
Action = station.Action


def at(seconds: float) -> datetime:
    """Real time, seconds after the start. The meet clock goes 4× once it runs."""
    return START + timedelta(seconds=seconds)


def provbanan() -> MeetPackage:
    raw = files("contracts").joinpath("examples/provbanan.meet.json").read_bytes()
    return MeetPackage.model_validate_json(raw)


def started(package: MeetPackage | None = None) -> Drift:
    engine = Drift(package or provbanan(), [], now=START)
    engine.start(START)
    return engine


@pytest.fixture
def drift() -> Drift:
    return started()


def send(
    drift: Drift, place: str, action: station.Action, now: datetime, **payload: object
) -> None:
    drift.command(
        station.Command(
            message_id=uuid4().hex,
            client_id=f"tkl-{place}",
            place=place,
            context=drift.context,
            action=action,
            payload=payload,
        ),
        now,
    )


def out_on_the_line(drift: Drift, now: datetime, train: str = "t101") -> None:
    """Norrby asks Åsen, Åsen gives klart, and the train leaves Norrby."""
    clearance = f"clr-{uuid4().hex[:12]}"
    call = f"{train}-nby"
    send(drift, "nby", Action.CLEARANCE_REQUEST, now, call=call, section="s-nby-asn",
         clearance_id=clearance)  # fmt: skip
    send(drift, "asn", Action.CLEARANCE_RESPONSE, now, clearance_id=clearance, approved=True)
    send(drift, "nby", Action.TRAIN_DEPARTED, now, call=call)


def numbers(listed: list[events.DriftEvent]) -> list[str]:
    return [event.kind.value for event in listed]


# --- The list -------------------------------------------------------------------------------


def test_the_duties_in_start_order_with_the_drivers_level_first(drift: Drift) -> None:
    """LOK-17, LOK-19, LOK-32: the meet has duties, so only duties; the front of the paper:
    number, start, end and difficulty; the driver's level first, then the rest in start order."""
    listed = drivers.service_list(drift, level=DriverLevel.EASY)
    assert listed.kind == events.ServiceKind.DUTY
    assert [offer.number for offer in listed.services] == ["2", "4", "1", "3", "5"]
    first = listed.services[0]
    assert (first.start.time, first.start.place_name, first.end.time, first.end.place_name) == (
        "06:05",
        "Sjövik",
        "07:29",
        "Sjövik",
    )
    assert (first.level, first.trains, first.matches_level, first.taken) == (
        DriverLevel.EASY,
        ["102", "103"],
        True,
        False,
    )


@pytest.mark.parametrize(("arrival", "offset"), [("00:02", 1), ("23:58", 0)])
def test_next_service_can_begin_after_midnight(arrival: str, offset: int) -> None:
    """Same stop, departure after midnight, even if the train arrived the night before."""
    plan = provbanan()
    duty = plan.duties[0]
    train = next(t for t in plan.trains if t.id == duty.legs[0].train)
    calls = [
        train.calls[0].model_copy(update={"departure": "23:41"}),
        train.calls[1].model_copy(
            update={"arrival": arrival, "departure": "00:07", "day_offset": offset}
        ),
        *[c.model_copy(update={"day_offset": 1}) for c in train.calls[2:]],
    ]
    leg = duty.legs[0].model_copy(update={"from_call": calls[1].id})
    engine = started(
        plan.model_copy(
            update={
                "trains": [train.model_copy(update={"calls": calls})],
                "duties": [duty.model_copy(update={"legs": [leg]})],
            }
        )
    )
    first = drivers.service_list(engine).services[0]
    assert first.start.time == "00:07"
    assert first.start.model_dump()["day_offset"] == 1
    assert first.end.model_dump()["day_offset"] == 1
    service = drivers.find(engine, first.service)
    assert service and drivers.start(engine, service, START).seconds == 86400 + 7 * 60
    daytime = drivers.service_list(started()).services[0]
    assert "day_offset" not in daytime.start.model_dump()


def test_the_full_list_is_not_cut_and_the_exact_number_comes_first() -> None:
    """The old Server's catalogue was not limited to thirty duties; a search on the number has
    the exact number first and then every number that holds it (LOK-18)."""
    package = provbanan()
    legs = package.duties[0].legs
    many = [Duty(id=f"k{n}", name=str(n), legs=legs) for n in range(1, 143)]
    engine = started(package.model_copy(update={"duties": many}))
    everything = drivers.service_list(engine).services
    assert len(everything) == 142 and everything[-1].number == "142"
    found = drivers.service_list(engine, query="1").services
    assert found[0].number == "1" and found[0].exact
    assert len(found) > 30
    assert [o.number for o in drivers.service_list(engine, query="13").services][:2] == [
        "13",
        "113",
    ]


def test_without_duties_the_trains_are_the_services() -> None:
    """LOK-17, LOK-31: a meet with timetables only has its trains, each with its timetable."""
    engine = started(provbanan().model_copy(update={"duties": []}))
    listed = drivers.service_list(engine)
    assert listed.kind == events.ServiceKind.TRAIN
    assert [o.number for o in listed.services][:4] == ["101", "102", "4501", "103"]
    rows = drivers.korplan(engine, drivers.services(engine)[1][0], at(0), 1).rows
    assert [row.place for row in rows] == ["nby", "asn", "lvh", "mla", "sjv"]


# --- Claiming --------------------------------------------------------------------------------


def test_the_first_to_take_the_service_gets_it(drift: Drift) -> None:
    """LOK-40: one driver at a time; the other is told it is taken."""
    drivers.claim(drift, D1, "anna", at(1))
    with pytest.raises(Refused) as taken:
        drivers.claim(drift, D1, "bo", at(2))
    assert taken.value.reason == Reason.SERVICE_TAKEN
    event = drift.history[-1]
    assert (event.kind, event.actor.kind, event.actor.id, event.train) == (
        events.EventKind.SERVICE_CLAIMED,
        events.ActorKind.DRIVER,
        "anna",
        "t101",
    )
    offer = drivers.service_list(drift).services
    assert next(o for o in offer if o.number == "1").driver == "anna"


def test_a_driver_has_one_service_at_a_time(drift: Drift) -> None:
    drivers.claim(drift, D1, "anna", at(1))
    with pytest.raises(Refused) as one:
        drivers.claim(drift, D2, "anna", at(2))
    assert one.value.reason == Reason.ONE_SERVICE
    size = len(drift.history)
    drivers.claim(drift, D1, "anna", at(3))
    assert len(drift.history) == size, "taking one's own again changes nothing"
    drivers.release(drift, "anna", at(4))
    drivers.claim(drift, D2, "anna", at(5))
    assert drift.drivers.service_of("anna") is not None
    with pytest.raises(Refused) as unknown:
        drivers.claim(
            drift, events.ServiceRef(kind=events.ServiceKind.DUTY, id="nope"), "bo", at(6)
        )
    assert unknown.value.reason == Reason.UNKNOWN_SERVICE


def test_trafikledningen_and_the_lokledare_hand_out_and_take_back(drift: Drift) -> None:
    """LOK-30, LOK-40: handed out, the service is taken from whoever had it, and the driver's
    own goes back first; that is also how a driver gets it again on a new phone."""
    drivers.claim(drift, D1, "anna", at(1))
    drivers.claim(drift, D2, "bo", at(2))
    size = len(drift.history)
    drivers.claim(drift, D1, "bo", at(3), by="dispatcher")
    assert numbers(drift.history[size:]) == [
        "service.released",
        "service.released",
        "service.claimed",
    ]
    assert drift.drivers.service_of("anna") is None
    held = drift.drivers.service_of("bo")
    assert held is not None and held.service == D1 and held.by == "dispatcher"
    assert drift.history[-1].actor == events.Actor(kind=events.ActorKind.DISPATCHER)
    drivers.take_back(drift, "bo", at(4), by="loco_lead")
    assert drift.drivers.service_of("bo") is None
    assert drift.history[-1].actor == events.Actor(kind=events.ActorKind.LOCO_LEAD)
    assert drivers.alarms(drift) == [], "no alarm when they do it themselves"
    with pytest.raises(Refused) as none:
        drivers.take_back(drift, "bo", at(5), by="dispatcher")
    assert none.value.reason == Reason.NO_SERVICE


def test_released_on_the_line_the_train_stands_without_a_driver(drift: Drift) -> None:
    """LOK-25, LOK-35, LOK-40: released anywhere; on the line, Trafikledningen gets an alarm at
    once, in Nu too, and the service comes first in the list for the next driver."""
    drivers.claim(drift, D1, "anna", at(1))
    drivers.release(drift, "anna", at(2))
    assert drivers.alarms(drift) == [], "released in the station: no alarm"
    drivers.claim(drift, D1, "anna", at(3))
    out_on_the_line(drift, at(4))
    drivers.release(drift, "anna", at(5))
    released = events.ServiceReleased.model_validate(drift.history[-1].data)
    assert (released.on_line, released.section, released.from_place, released.to_place) == (
        True,
        "s-nby-asn",
        "nby",
        "asn",
    )
    (alarm,) = nu(drift, at(6)).driver_alarms
    assert (alarm.number, alarm.train_number, alarm.from_place, alarm.to_place) == (
        "1",
        "101",
        "nby",
        "asn",
    )
    first = drivers.service_list(drift, level=DriverLevel.EASY).services[0]
    assert (first.number, first.released_on_line) == ("1", True)
    drivers.claim(drift, D1, "bo", at(7))
    assert nu(drift, at(8)).driver_alarms == [], "someone took over"
    drivers.release(drift, "bo", at(9))
    assert len(drivers.alarms(drift)) == 1
    drivers.clear_alarm(drift, D1, at(10))
    assert nu(drift, at(11)).driver_alarms == []


def test_handover_shows_the_actual_train_and_section_only_with_reality(drift: Drift) -> None:
    drivers.claim(drift, D1, "anna", at(1))
    out_on_the_line(drift, at(2))
    drivers.release(drift, "anna", at(3))

    def first() -> dict[str, object]:
        offers = drivers.service_list(drift, level=DriverLevel.EASY, names={"anna": "Anna"})
        return offers.services[0].model_dump(mode="json")

    assert first()["released_on_line"] and "handover" not in first()
    drivers.set_settings(drift, events.DriverSettings(reality=True), at(4))
    card = first()
    assert card["trains"] == ["101", "104"]
    assert "Anna" not in str(card) and "anna" not in str(card)
    assert card.get("handover") == {
        "train_number": "101",
        "from_name": "Norrby",
        "to_name": "Åsen",
        "released_at": "06:00",
        "next_stops": [
            {"place": "asn", "place_name": "Åsen", "time": "06:08"},
            {"place": "lvh", "place_name": "Lövhult", "time": "06:14"},
        ],
    }
    drivers.clear_alarm(drift, D1, at(5))
    assert first()["handover"] is not None
    send(drift, "asn", Action.TRAIN_ARRIVED, at(6), call="t101-asn")
    assert "handover" not in first(), "the train is no longer on the line"
    drivers.claim(drift, D1, "bo", at(7))
    assert all(o.handover is None for o in drivers.service_list(drift).services)


# --- Framme -----------------------------------------------------------------------------------


def test_framme_is_off_by_default_and_counts_only_where_nobody_works(drift: Drift) -> None:
    """LOK-11, LOK-39: Framme counts as the arrival only when the game has chosen it, and only
    at a place nobody works, where no one presses Ankommit. The app never gives departure."""
    assert drift.drivers.settings == events.DriverSettings()
    drivers.claim(drift, D1, "anna", at(1))
    out_on_the_line(drift, at(2))
    assert drivers.framme(drift, "anna", "t101-asn", at(3)) is False
    assert "t101-nby" not in drift.arrived, "off: the train is still on the line"
    framme = drift.history[-1]
    assert (framme.kind, framme.call, framme.place, framme.data["counted"]) == (
        events.EventKind.DRIVER_ARRIVED,
        "t101-asn",
        "asn",
        False,
    )
    drivers.set_settings(drift, events.DriverSettings(arrival=True), at(4))
    assert drivers.framme(drift, "anna", "t101-asn", at(5)) is True
    assert "t101-nby" in drift.arrived
    arrival = next(e for e in drift.history if e.kind == events.EventKind.TRAIN_ARRIVED)
    assert (arrival.actor.kind, arrival.actor.id, arrival.place) == (
        events.ActorKind.DRIVER,
        "anna",
        "asn",
    )
    # Mellanå is worked by its TKL: there the driver's Framme is only a word.
    drift.man("mla", "tkl-mla", at(6))
    clearance = "clr-asn-mla-1"
    send(drift, "asn", Action.CLEARANCE_REQUEST, at(7), call="t101-asn", section="s-asn-mla",
         clearance_id=clearance)  # fmt: skip
    send(drift, "mla", Action.CLEARANCE_RESPONSE, at(7), clearance_id=clearance, approved=True)
    send(drift, "asn", Action.TRAIN_DEPARTED, at(7), call="t101-asn")
    assert drivers.framme(drift, "anna", "t101-mla", at(8)) is False
    assert "t101-asn" not in drift.arrived
    with pytest.raises(Refused) as elsewhere:
        drivers.framme(drift, "anna", "t102-mla", at(9))
    assert elsewhere.value.reason == Reason.NOT_IN_SERVICE


def remote(drift: Drift, place: str, now: datetime, unseen: list[str]) -> None:
    """The station's TKL hands the place to a remote interlocking, and says in route.state on
    which tracks it cannot see a train come in (#36, beslut 22 november)."""
    tkl, fjarr = f"tkl-{place}", "fjarr-1"
    drift.man(place, tkl, now)
    own = Caller(kind=station.ClientKind.TKL, receivers={fjarr: station.ClientKind.REMOTE},
                 controllable=True)  # fmt: skip

    def command(client: str, action: station.Action, **payload: object) -> station.Command:
        return station.Command(message_id=uuid4().hex, client_id=client, place=place,
                               context=drift.context, action=action, payload=payload)  # fmt: skip

    drift.command(command(tkl, Action.PLACE_OFFER, to=fjarr), now, caller=own)
    drift.command(
        command(fjarr, Action.PLACE_OFFER_ANSWER, accept=True),
        now,
        caller=Caller(own=False, kind=station.ClientKind.REMOTE),
    )
    assert place in drift.remote
    drift.command(command(tkl, Action.ROUTE_STATE, unseen=unseen), now, level=1, caller=own)


def out_on_the_line_to_afar(drift: Drift, now: datetime) -> None:
    """As out_on_the_line, with klart from the remote interlocking that works Åsen."""
    clearance = f"clr-{uuid4().hex[:12]}"
    send(drift, "nby", Action.CLEARANCE_REQUEST, now, call="t101-nby", section="s-nby-asn",
         clearance_id=clearance)  # fmt: skip
    drift.command(
        station.Command(message_id=uuid4().hex, client_id="fjarr-1", place="asn",
                        context=drift.context, action=Action.CLEARANCE_RESPONSE,
                        payload={"clearance_id": clearance, "approved": True}),
        now,
        caller=Caller(own=False, kind=station.ClientKind.REMOTE),
    )  # fmt: skip
    send(drift, "nby", Action.TRAIN_DEPARTED, now, call="t101-nby")


def test_framme_counts_at_a_remote_station_that_cannot_see_the_train_come_in(
    drift: Drift,
) -> None:
    """LOK-39, beslut 22 november: on a remote-controlled station nobody presses Ankommit
    either. Where its interlocking cannot see the train come in on the track, as its route.state
    says, the driver's Framme counts as the arrival; where it can, the interlocking gives it,
    and Framme is only a word. The körplan marks the same."""
    drivers.set_settings(drift, events.DriverSettings(arrival=True), at(1))
    drivers.claim(drift, D1, "anna", at(1))
    track = drift.planned_track(drift.by_arrival["t101-asn"])
    assert track is not None
    remote(drift, "asn", at(2), unseen=[])
    assert not drift.automatic("asn"), "worked from afar"
    service = drivers.find(drift, D1)
    assert service is not None
    rows = drivers.korplan(drift, service, at(2), len(drift.history)).rows
    assert not next(r for r in rows if r.call == "t101-asn").unmanned
    out_on_the_line_to_afar(drift, at(3))
    assert drivers.framme(drift, "anna", "t101-asn", at(4)) is False, "the station sees it"
    assert "t101-nby" not in drift.arrived
    send(drift, "asn", Action.ROUTE_STATE, at(5), unseen=[track])
    rows = drivers.korplan(drift, service, at(5), len(drift.history)).rows
    assert next(r for r in rows if r.call == "t101-asn").unmanned
    assert drivers.framme(drift, "anna", "t101-asn", at(6)) is True
    assert "t101-nby" in drift.arrived
    arrival = next(e for e in drift.history if e.kind == events.EventKind.TRAIN_ARRIVED)
    assert (arrival.actor.kind, arrival.place, arrival.data["track"]) == (
        events.ActorKind.DRIVER,
        "asn",
        track,
    )


@pytest.mark.parametrize(
    ("default", "unseen", "allowed"),
    [
        ("1", ["1"], True),
        ("2", ["1"], False),
        (None, ["1"], False),
        (None, ["1", "2", "3"], True),
        (None, [], False),
    ],
)
def test_framme_and_korplan_use_the_same_arrival_track(
    default: str | None, unseen: list[str], allowed: bool
) -> None:
    """LOK-39, DRIFT-42. A default is picked for arrival, never written into the timetable."""
    plan = provbanan()
    place = next(p for p in plan.places if p.id == "asn")
    if default is not None:
        place.default_tracks.append(DefaultTrack(track=default))
    train = next(t for t in plan.trains if t.id == "t101")
    train.calls[1] = train.calls[1].model_copy(update={"track": None})
    drift = started(plan)
    drivers.set_settings(drift, events.DriverSettings(arrival=True), at(1))
    drivers.claim(drift, D1, "anna", at(1))
    remote(drift, "asn", at(2), unseen)
    out_on_the_line_to_afar(drift, at(3))
    service = drivers.find(drift, D1)
    assert service is not None
    row = drivers.korplan(drift, service, at(4), 1).rows[1]
    assert row.call == "t101-asn" and row.track is None
    assert row.unmanned is allowed
    assert drivers.framme(drift, "anna", row.call, at(5)) is allowed
    assert ("t101-nby" in drift.arrived) is allowed
    if allowed:
        assert drift.tracks.get("t101-nby") == default
    assert train.calls[1].track is None


def remote_action(drift: Drift, action: station.Action, now: datetime, **payload: object) -> None:
    drift.command(
        station.Command(
            message_id=uuid4().hex,
            client_id="fjarr-1",
            place="asn",
            context=drift.context,
            action=action,
            payload=payload,
        ),
        now,
        caller=Caller(own=False, kind=station.ClientKind.REMOTE),
    )


def test_late_framme_uses_the_new_track_and_reserves_the_arrival_for_the_station(
    drift: Drift,
) -> None:
    drivers.set_settings(drift, events.DriverSettings(arrival=True), at(1))
    drivers.claim(drift, D1, "anna", at(1))
    remote(drift, "asn", at(2), ["1"])
    out_on_the_line_to_afar(drift, at(3))
    service = drivers.find(drift, D1)
    assert service is not None
    assert drivers.korplan(drift, service, at(4), 1).rows[1].unmanned
    remote_action(drift, Action.TRAIN_TRACK_CHANGE, at(5), call="t101-asn", track="2")
    assert not drivers.korplan(drift, service, at(6), 2).rows[1].unmanned
    assert not drivers.framme(drift, "anna", "t101-asn", at(7))
    assert "t101-nby" not in drift.arrived
    remote_action(drift, Action.TRAIN_ARRIVED, at(8), call="t101-asn", track="2")
    assert drift.tracks["t101-nby"] == "2"


@pytest.mark.parametrize("driver_first", [False, True])
def test_framme_and_remote_reserve_record_only_one_arrival(
    drift: Drift, driver_first: bool
) -> None:
    drivers.set_settings(drift, events.DriverSettings(arrival=True), at(1))
    drivers.claim(drift, D1, "anna", at(1))
    remote(drift, "asn", at(2), ["1"])
    out_on_the_line_to_afar(drift, at(3))
    if driver_first:
        assert drivers.framme(drift, "anna", "t101-asn", at(4))
        with pytest.raises(Refused) as late:
            remote_action(drift, Action.TRAIN_ARRIVED, at(4), call="t101-asn")
        assert late.value.reason == Reason.INVALID_ARRIVAL
    else:
        remote_action(drift, Action.TRAIN_ARRIVED, at(4), call="t101-asn")
    assert not drivers.framme(drift, "anna", "t101-asn", at(4))
    assert not drivers.framme(drift, "anna", "t101-asn", at(5))
    arrivals = [e for e in drift.history if e.kind == events.EventKind.TRAIN_ARRIVED]
    assert len(arrivals) == 1
    assert (arrivals[0].actor.kind == events.ActorKind.DRIVER) is driver_first
    assert drift.active_case("t101-nby") is None
    assert drift.tracks["t101-nby"] == "1"


@pytest.mark.parametrize("done", [True, False])
def test_daily_service_status_only_belongs_to_that_day(drift: Drift, done: bool) -> None:
    """LOK-25, LOK-40. Same train and call ids next Monday, but a new run."""
    drivers.claim(drift, D1, "anna", at(1))
    drivers.claim(drift, D2, "bo", at(2))
    if done:
        drivers.framme(drift, "anna", "t104-nby", at(3))
    else:
        out_on_the_line(drift, at(3))
        drivers.release(drift, "anna", at(4))
        send(drift, "asn", Action.TRAIN_ARRIVED, at(5), call="t101-asn")
    alarms = drivers.alarms(drift)
    assert len(alarms) == (0 if done else 1)

    def status(engine: Drift) -> tuple[bool, bool, bool]:
        one = next(o for o in drivers.service_list(engine).services if o.number == "1")
        return one.taken, one.done, one.released_on_line

    drift.new_day(events.NewDay(time="05:59"), at(6))
    drift.control_clock(events.ClockControl(action=events.ClockAction.UNDO_JUMP), at(7))
    assert status(drift) == (False, done, not done)
    for day in range(7):
        drift.new_day(events.NewDay(time="05:59"), at(10 + day))
    assert drift.game_day == 8
    replay = Drift(provbanan(), list(drift.history), now=at(19))
    for engine in (drift, replay):
        assert status(engine) == (False, False, False)
        assert drivers.alarms(engine) == alarms
        assert engine.drivers.service_of("bo") is not None
        drivers.claim(engine, D1, "cleo", at(20))
        assert status(engine) == (True, False, False)


def test_undo_day_keeps_the_new_driver_of_a_finished_duty() -> None:
    package = provbanan()
    both = [t.model_copy(update={"days": [Weekday.MON, Weekday.TUE]}) for t in package.trains]
    drift = started(package.model_copy(update={"trains": both}))
    drivers.claim(drift, D1, "anna", at(1))
    drivers.framme(drift, "anna", "t104-nby", at(2))
    drift.new_day(events.NewDay(time="05:59"), at(3))
    drivers.claim(drift, D1, "bo", at(4))
    drift.control_clock(events.ClockControl(action=events.ClockAction.UNDO_JUMP), at(5))
    one = next(o for o in drivers.service_list(drift).services if o.number == "1")
    assert (one.driver, one.done, one.released_on_line) == ("bo", False, False)


def test_framme_at_the_last_call_ends_the_service(drift: Drift) -> None:
    drivers.claim(drift, D1, "anna", at(1))
    drivers.framme(drift, "anna", "t104-nby", at(2))
    released = events.ServiceReleased.model_validate(drift.history[-1].data)
    assert (released.done, released.on_line) == (True, False)
    assert drift.drivers.service_of("anna") is None
    offer = next(o for o in drivers.service_list(drift).services if o.number == "1")
    assert (offer.done, offer.taken) == (True, False)


# --- What the körplan shows -------------------------------------------------------------------


def test_the_games_settings_hide_or_show_reality_and_the_clearances(drift: Drift) -> None:
    """LOK-20, LOK-21: both off by default. On, the körplan has where the train is according to
    the stations, the delay, and the clearance's word: the station waits, klart, the track."""
    drivers.claim(drift, D1, "anna", at(1))
    clearance = "clr-nby-asn-1"
    send(drift, "nby", Action.CLEARANCE_REQUEST, at(2), call="t101-nby", section="s-nby-asn",
         clearance_id=clearance)  # fmt: skip
    service = drivers.find(drift, D1)
    assert service is not None
    plan = drivers.korplan(drift, service, at(3), len(drift.history))
    assert all(row.real is None and row.clearance is None for row in plan.rows)
    assert plan.position is None
    drivers.set_settings(drift, events.DriverSettings(reality=True, clearances=True), at(4))
    plan = drivers.korplan(drift, service, at(5), len(drift.history))
    norrby = plan.rows[0]
    assert norrby.clearance is not None
    assert (norrby.clearance.status, norrby.clearance.to_place, norrby.clearance.track) == (
        "waiting",
        "asn",
        "1",
    )
    assert plan.position is not None and (plan.position.state, plan.position.place) == ("at", "nby")
    send(drift, "asn", Action.CLEARANCE_RESPONSE, at(6), clearance_id=clearance, approved=True)
    send(drift, "nby", Action.TRAIN_DEPARTED, at(6), call="t101-nby")
    plan = drivers.korplan(drift, service, at(7), len(drift.history))
    assert plan.rows[0].real is not None and plan.rows[0].real.passed
    assert plan.rows[0].clearance is not None and plan.rows[0].clearance.status == "approved"
    assert plan.position is not None
    assert (plan.position.state, plan.position.from_place, plan.position.to_place) == (
        "on_the_way",
        "nby",
        "asn",
    )
    assert [row.first_of_train for row in plan.rows].count(True) == 2
    assert plan.rows[-1].last and plan.rows[-1].place == "nby"


def test_the_exit_signal_reaches_the_korplan(drift: Drift) -> None:
    """LOK-08: TKL's signal.exit goes through Drift to the driver's körplan. The app never
    treats proceed as departure (LOK-11)."""
    drivers.claim(drift, D1, "anna", at(1))
    service = drivers.find(drift, D1)
    assert service is not None
    plan = drivers.korplan(drift, service, at(2), len(drift.history))
    assert plan.rows[0].exit_signal is None
    send(
        drift,
        "nby",
        Action.SIGNAL_EXIT,
        at(3),
        exit="o",
        section="s-nby-asn",
        aspect="proceed",
        call="t101-nby",
    )
    plan = drivers.korplan(drift, service, at(4), len(drift.history))
    shown = plan.rows[0].exit_signal
    assert shown is not None
    assert (shown.aspect, shown.to_place) == (station.ExitSignalAspect.PROCEED, "asn")
    send(
        drift,
        "nby",
        Action.SIGNAL_EXIT,
        at(5),
        exit="v",
        section="s-nby-asn",
        aspect="stop",
        call="t103-nby",
    )
    plan = drivers.korplan(drift, service, at(6), len(drift.history))
    shown = plan.rows[0].exit_signal
    assert shown is not None and shown.aspect == station.ExitSignalAspect.PROCEED, (
        "another train's call does not replace this departure's aspect"
    )
    send(drift, "nby", Action.SIGNAL_EXIT, at(7), exit="o", section="s-nby-asn", aspect="stop")
    plan = drivers.korplan(drift, service, at(8), len(drift.history))
    shown = plan.rows[0].exit_signal
    assert shown is not None and shown.aspect == station.ExitSignalAspect.STOP
    again = Drift(drift.package, list(drift.history), now=at(8))
    held = drivers.find(again, D1)
    assert held is not None
    kept = drivers.korplan(again, held, at(8), len(again.history))
    assert kept.rows[0].exit_signal is not None
    assert kept.rows[0].exit_signal.aspect == station.ExitSignalAspect.STOP


def test_a_change_during_the_game_is_marked_for_ten_game_minutes(drift: Drift) -> None:
    """LOK-24, LOK-41: a change shows at once and is marked, with no acknowledgement; the mark
    stays ten game minutes. At 4×, that is two and a half real minutes."""
    drift.control_clock(events.ClockControl(action=events.ClockAction.START), at(0))
    drivers.claim(drift, D1, "anna", at(1))
    change = events.MakeChange(change=events.ChangeTimes(train="t101", minutes=5))
    drift.make_change(change, at(10), "chg-1")
    service = drivers.find(drift, D1)
    assert service is not None

    def marked(when: datetime) -> dict[str, bool]:
        rows = drivers.korplan(drift, service, when, len(drift.history)).rows
        return {row.call: row.changed for row in rows}

    soon = marked(at(11))
    assert soon["t101-asn"] and soon["t101-sjv"], "the train's new times"
    assert not soon["t104-sjv"], "the other train of the duty did not change"
    assert drivers.korplan(drift, service, at(11), 1).rows[1].departure == "06:15"
    assert marked(at(10 + 149))["t101-asn"], "9 game minutes 56 seconds later"
    assert not marked(at(10 + 151))["t101-asn"], "10 game minutes 4 seconds later"


def test_restoring_a_track_is_a_new_change_only_for_that_call(drift: Drift) -> None:
    drift.control_clock(events.ClockControl(action=events.ClockAction.START), at(0))
    drivers.claim(drift, D1, "anna", at(1))

    def marked(second: float) -> set[str]:
        service = drivers.find(drift, D1)
        assert service is not None
        plan = drivers.korplan(drift, service, at(second), len(drift.history))
        return {r.call for r in plan.rows if r.changed}

    def new_track(call: str, second: int) -> None:
        command = events.MakeChange(change=events.ChangeTrack(call=call, track="2"))
        drift.make_change(command, at(second), call)

    new_track("t101-asn", 5)
    assert marked(5) == {"t101-asn"}
    new_track("t101-mla", 100)
    assert marked(154) == {"t101-asn", "t101-mla"}
    assert marked(156) == {"t101-mla"}
    drift.drop_change("t101-asn", at(170))
    assert marked(171) == {"t101-asn", "t101-mla"}
    assert marked(250) == {"t101-asn"}
    assert marked(320) == set()


def test_each_new_time_and_track_has_its_own_previous_value_and_deadline(drift: Drift) -> None:
    drift.control_clock(events.ClockControl(action=events.ClockAction.START), at(0))
    drivers.claim(drift, D1, "anna", at(1))
    call = "t101-asn"

    def changes(engine: Drift, second: int) -> dict[str, tuple[int, str | None]]:
        service = drivers.find(engine, D1)
        assert service is not None
        plan = drivers.korplan(engine, service, at(second), len(engine.history))
        row = next(r for r in plan.rows if r.call == call)
        assert row.changed == bool(row.changes)
        return {c.field: (c.seconds, c.previous) for c in row.changes}

    times = events.ChangeTimes(train="t101", calls=[events.CallTime(call=call, departure="06:12")])
    drift.make_change(events.MakeChange(change=times), at(10), "later")
    send(drift, "asn", Action.TRAIN_TRACK_CHANGE, at(20), call=call, track="2")
    assert changes(drift, 21) == {"departure": (21640, "06:10"), "track": (21680, "1")}
    send(drift, "asn", Action.TRAIN_TRACK_CHANGE, at(130), call=call, track="3")
    send(drift, "asn", Action.TRAIN_TRACK_CHANGE, at(140), call=call, track="3")
    assert changes(drift, 160) == {"track": (22120, "2")}
    # A planned track is hidden by the station's assignment.
    drift.make_change(
        events.MakeChange(change=events.ChangeTrack(call=call, track="2")), at(165), "plan"
    )
    drift.drop_change("later", at(170))
    expected = {"departure": (22280, "06:12"), "track": (22120, "2")}
    assert changes(drift, 171) == expected
    replay = Drift(provbanan(), list(drift.history), now=at(173))
    assert changes(replay, 173) == expected
    assert changes(replay, 280) == {"departure": (22280, "06:12")}
    assert changes(replay, 320) == {}


def test_stopped_clock_holds_the_change_but_a_new_day_does_not() -> None:
    package = provbanan()
    both = [
        train.model_copy(update={"days": [Weekday.MON, Weekday.TUE]}) for train in package.trains
    ]
    drift = started(package.model_copy(update={"trains": both}))
    change = events.MakeChange(change=events.ChangeTrack(call="t101-asn", track="2"))
    drift.make_change(change, at(1), "track")
    service = drivers.find(drift, D1)
    assert service is not None
    plan = drivers.korplan(drift, service, at(900), len(drift.history))
    assert plan.rows[1].changed
    drift.new_day(events.NewDay(time="06:00"), at(901))
    service = drivers.find(drift, D1)
    assert service is not None
    plan = drivers.korplan(drift, service, at(902), len(drift.history))
    assert not plan.rows[1].changed and not plan.rows[1].changes


def test_the_clock_is_always_drifts(drift: Drift) -> None:
    """LOK-12: the drivers get Drift's clock, never the phone's: the count-down to the start, in
    game time and in real time at the clock's speed, and nothing when the clock stands."""
    service = drivers.find(drift, D2)
    assert service is not None
    standing = drivers.start(drift, service, at(100))
    assert (standing.time, standing.in_game_seconds, standing.in_real_seconds) == (
        "06:05",
        300,
        None,
    )
    assert standing.reminders == [20, 10]
    drift.control_clock(events.ClockControl(action=events.ClockAction.START), at(100))
    going = drivers.start(drift, service, at(130))
    assert (going.in_game_seconds, going.in_real_seconds) == (180, 45)
    seen = drivers.clock(drift, at(130))
    assert (seen.time, seen.seconds, seen.running, seen.speed) == ("06:02", 21720, True, 4.0)
    assert drivers.korplan(drift, service, at(130), 1).clock == seen
    assert nu(drift, at(130)).clock == seen


# --- Check-in --------------------------------------------------------------------------------


def test_a_check_in_lasts_fifteen_game_minutes_on_the_meet_clock(drift: Drift) -> None:
    """Spelminuter (Casper 2026-11-01, A8): seen ten game minutes, fading five more. A stopped
    clock holds it; a clock set back past it makes it old; a day of real time ends it."""
    drift.control_clock(events.ClockControl(action=events.ClockAction.START), at(0))
    drivers.check_in(drift, "anna", "asn", "1", at(0))

    def seen(when: datetime) -> float | None:
        found = drivers.checked_in(drift, drift.drivers.checkins.get("anna"), when)
        return None if found is None else found.age_seconds

    assert seen(at(0)) == 0.0
    assert seen(at(149)) == 596.0
    found = drivers.checked_in(drift, drift.drivers.checkins.get("anna"), at(151))
    assert found is not None and found.fading
    assert seen(at(224)) == 896.0
    assert seen(at(226)) is None
    # The clock stops: three real hours later it is still as new as when it stopped.
    stopped = started()
    stopped.control_clock(events.ClockControl(action=events.ClockAction.START), at(0))
    drivers.check_in(stopped, "anna", "asn", None, at(0))
    stopped.control_clock(events.ClockControl(action=events.ClockAction.STOP), at(10))
    later = drivers.checked_in(stopped, stopped.drivers.checkins.get("anna"), at(3 * 3600))
    assert later is not None and later.age_seconds == 40.0
    # A day of real time is the end, whatever the clock does.
    assert drivers.checked_in(stopped, stopped.drivers.checkins.get("anna"), at(86460)) is None
    # Set back past the check-in: no longer where the driver is.
    stopped.control_clock(
        events.ClockControl(action=events.ClockAction.JUMP, time="05:30"), at(3 * 3600)
    )
    assert drivers.checked_in(stopped, stopped.drivers.checkins.get("anna"), at(3 * 3600)) is None


def test_only_the_latest_place_counts_and_it_names_the_train(drift: Drift) -> None:
    drivers.claim(drift, D1, "anna", at(1))
    drivers.check_in(drift, "anna", "nby", None, at(2))
    drivers.check_in(drift, "anna", "asn", "1", at(3))
    found = drivers.checked_in(drift, drift.drivers.checkins.get("anna"), at(4))
    assert found is not None
    assert (found.place, found.place_name, found.track, found.train_number) == (
        "asn",
        "Åsen",
        "1",
        "101",
    )
    with pytest.raises(Refused) as nowhere:
        drivers.check_in(drift, "anna", "  ", None, at(5))
    assert nowhere.value.reason == Reason.UNKNOWN_PLACE


# --- Messages -------------------------------------------------------------------------------


def test_a_message_goes_to_nu_and_to_the_clearers_concerned(drift: Drift) -> None:
    """LOK-23, DRIFT-38: Försenad, Står på linjen, Behöver hjälp, Loket krånglar: an event with
    the driver, the service, the train and the time; in Nu without a name; to the places the
    train is between."""
    drivers.claim(drift, D1, "anna", at(1))
    out_on_the_line(drift, at(2))
    before = dict(drift.place_revision)
    event = drivers.message(drift, "anna", station.DriverMessageKind.STOPPED_ON_LINE, at(3))
    assert event.data["train_number"] == "101"
    assert (event.kind, event.actor.id, event.train, event.data["service"]) == (
        events.EventKind.DRIVER_MESSAGE,
        "anna",
        "t101",
        {"kind": "duty", "id": "d1"},
    )
    seen = nu(drift, at(4))
    (said,) = seen.driver_messages
    assert (said.kind, said.train_number, said.service_number, said.model_time) == (
        station.DriverMessageKind.STOPPED_ON_LINE,
        "101",
        "1",
        "06:00",
    )
    assert "anna" not in seen.model_dump_json()
    assert [m.train_number for m in drivers.messages_here(drift, "asn", at(4))] == ["101"]
    assert drivers.messages_here(drift, "sjv", at(4)) == []
    assert drift.place_revision["asn"] > before.get("asn", 0), "Åsen's TKL reads again"


# --- The store: the drivers beside the events -------------------------------------------------


@pytest.fixture
def store(tmp_path: Path) -> PreviewStore:
    return PreviewStore(tmp_path / "drift.sqlite3", provbanan())


def test_the_key_is_kept_only_as_its_hash(store: PreviewStore, tmp_path: Path) -> None:
    """LOK-16: the phone's key is a random secret; the hub keeps only its hash, and neither the
    key nor the name is in a Drift event."""
    run = store.start()
    anna, key = store.join_driver(run, "Anna Ek", DriverLevel.MEDIUM)
    store.drive(run, lambda drift, now: drivers.claim(drift, D1, anna.id, now))
    assert store.driver_by_key(key) == anna
    with closing(sqlite3.connect(tmp_path / "drift.sqlite3")) as db:
        rows = db.execute("SELECT * FROM driver").fetchall()
        bodies = [body for (body,) in db.execute("SELECT body FROM preview_event")]
    assert key not in repr(rows)
    assert hashlib.sha256(key.encode()).hexdigest() in repr(rows)
    assert all(key not in body and "Anna" not in body for body in bodies)
    assert any(anna.id in body for body in bodies)
    with pytest.raises(UnknownDriver):
        store.driver_by_key("fel-" + key)


def test_driver_map_choice_starts_off_even_after_an_upgrade(
    store: PreviewStore, tmp_path: Path
) -> None:
    run = store.start(replace=True)
    anna, key = store.join_driver(run, "Anna Ek", DriverLevel.EASY, person="anna")
    path = tmp_path / "drift.sqlite3"
    # Reproduce an existing phone on the previous version's database.
    with closing(sqlite3.connect(path)) as db:
        db.execute("ALTER TABLE driver DROP COLUMN show_on_map")
        db.commit()
    upgraded = PreviewStore(path, provbanan())
    assert upgraded.driver_by_key(key) == anna
    assert not anna.show_on_map
    upgraded.change_driver(run, anna.id, show_on_map=True)
    again = PreviewStore(path, provbanan())
    assert again.driver_by_key(key).show_on_map
    assert again.change_driver(run, anna.id, level=DriverLevel.MEDIUM).show_on_map
    new_run = again.start(replace=True)
    returned, _ = again.join_driver(new_run, "Anna Ek", DriverLevel.MEDIUM, person="anna")
    assert not returned.show_on_map


def test_a_driver_stays_for_the_meet_and_a_new_meet_needs_a_new_join(store: PreviewStore) -> None:
    """LOK-41: without an account the driver is kept as long as the meet runs. Byt träff lets the
    drivers go, as it does the boxes (B14)."""
    run = store.start(replace=True)
    anna, key = store.join_driver(run, "Anna", DriverLevel.EASY)
    store.drive(run, lambda drift, now: drivers.claim(drift, D1, anna.id, now))
    assert store.driver_by_key(key).run_id == run
    code = store.driver_code(run)
    assert store.driver_code(run) == code and store.driver_run(code) == run
    store.start(replace=True)
    with pytest.raises(UnknownDriver):
        store.driver_by_key(key)


def test_the_messages_go_to_tkl_and_not_to_the_tmbox_app(store: PreviewStore) -> None:
    """DRIFT-38, KLAR-27: TKL's snapshot has the drivers' messages; the TMBox app's has none."""
    run = store.start(replace=True)
    keys = {}
    for kind in (station.ClientKind.TKL, station.ClientKind.TMBOX_APP):
        reply = store.connect(
            station.ConnectRequest(kind=kind, name=f"{kind} Åsen", software="prov 1"), here=True
        )
        store.approve(run, events.Approve(client_id=reply.client_id, places=["asn"]))
        key = store.connection(reply.client_id).key
        assert key is not None
        keys[kind] = key
    anna, _ = store.join_driver(run, "Anna", DriverLevel.EASY)
    store.drive(run, lambda drift, now: drivers.claim(drift, D1, anna.id, now))
    store.drive(
        run,
        lambda drift, now: drivers.message(
            drift, anna.id, station.DriverMessageKind.ENGINE_TROUBLE, now
        ),
    )
    tkl = store.place_snapshot(keys[station.ClientKind.TKL], "asn")
    assert [(m.kind, m.train_number) for m in tkl.driver_messages] == [
        (station.DriverMessageKind.ENGINE_TROUBLE, "101")
    ]
    assert store.place_snapshot(keys[station.ClientKind.TMBOX_APP], "asn").driver_messages == []


def test_the_korplan_says_where_nobody_works(drift: Drift) -> None:
    """LOK-39, for Lokföraren's Framme: a place nobody works is marked; one worked by its TKL is
    not."""
    drivers.claim(drift, D1, "anna", at(1))
    drift.man("mla", "tkl-mla", at(2))
    service = drivers.find(drift, D1)
    assert service is not None
    rows = drivers.korplan(drift, service, at(3), len(drift.history)).rows
    assert {row.place for row in rows if not row.unmanned} == {"mla", "lvh"}
    assert {row.place for row in rows if row.unmanned} == {"nby", "asn", "sjv"}


@pytest.mark.parametrize("reality", [False, True])
def test_framme_is_not_offered_for_a_halt_inside_the_section(drift: Drift, reality: bool) -> None:
    drivers.claim(drift, D1, "anna", at(1))
    drivers.set_settings(drift, events.DriverSettings(arrival=True, reality=reality), at(2))
    service = drivers.find(drift, D1)
    assert service is not None
    plan = drivers.korplan(drift, service, at(3), len(drift.history))
    halt = next(r for r in plan.rows if r.call == "t101-lvh")
    assert (halt.arrival, halt.departure) == ("06:14", "06:15")
    assert not halt.unmanned
    assert not drivers.framme(drift, "anna", halt.call, at(4))
    assert not drift.arrived
    assert next(r for r in plan.rows if r.call == "t101-mla").unmanned

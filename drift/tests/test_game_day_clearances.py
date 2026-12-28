"""An answer concerns one game day, even for the same train and traffic day (A7)."""

from uuid import uuid4

import pytest

from contracts import drift as events
from contracts import station
from contracts.driver import KorplanRow
from contracts.reasons import Reason
from core.changes import apply
from drift import drivers
from drift.automatik import Automatik
from drift.engine import Drift, Refused
from drift.tests.provbanan import send
from drift.tests.test_day import Action, at, package, run_101, started


def refused(drift: Drift) -> None:
    send(
        drift,
        "nby",
        Action.CLEARANCE_REQUEST,
        at(1),
        call="t101-nby",
        section="s-nby-asn",
        clearance_id="clr-101",
    )
    send(drift, "asn", Action.CLEARANCE_RESPONSE, at(2), clearance_id="clr-101", approved=False)


def first_row(drift: Drift, second: int) -> KorplanRow:
    service = next(s for s in drivers.services(drift)[1] if s.parts[0].train.id == "t101")
    return drivers.korplan(drift, service, at(second), len(drift.history)).rows[0]


@pytest.mark.parametrize("days", [1, 7])
def test_one_no_lasts_this_day_only(days: int) -> None:
    drift = started(package(None if days == 1 else set()))
    drift.man("asn", "box-asn", at(0))
    auto = Automatik(now=lambda: 0.0)
    auto.observe("box-asn", "asn")
    auto.tick(drift, at(1))
    first = drift.active_case("t101-nby")
    assert first is not None
    send(drift, "asn", Action.CLEARANCE_RESPONSE, at(2), clearance_id=first.id, approved=False)
    auto.tick(drift, at(3))
    assert "nekad" in auto.blocked["t101-nby"]
    assert drift.active_case("t101-nby") is None
    for step in range(days):
        drift.new_day(events.NewDay(time="05:59"), at(10 + step))
    auto.tick(drift, at(20))
    today = drift.active_case("t101-nby")
    assert today is not None and today.id != first.id
    assert today.status == station.ClearanceStatus.WAITING
    assert [
        e.game_day
        for e in drift.history
        if e.kind == events.EventKind.CLEARANCE_REQUESTED and e.call == "t101-nby"
    ] == [1, 1 + days]
    restored = Drift(drift.base, drift.history, now=at(21))
    assert restored.active_case("t101-nby") == today


def test_a_driver_sees_the_answer_on_its_own_day_including_after_undo() -> None:
    drift = started()
    drivers.set_settings(drift, events.DriverSettings(clearances=True), at(0))
    refused(drift)
    first = first_row(drift, 3).clearance
    assert first is not None and first.status == "rejected"
    drift.new_day(events.NewDay(time="05:59"), at(4))
    again = Drift(drift.base, drift.history, now=at(5))
    assert first_row(again, 5).clearance is None
    assert not again.preview(at(5))["cases"]
    again.control_clock(events.ClockControl(action=events.ClockAction.UNDO_JUMP), at(6))
    assert first_row(again, 7).clearance == first
    assert again.game_day == 1
    again.new_day(events.NewDay(time="05:59"), at(8))
    assert first_row(again, 9).clearance is None


def test_yesterdays_departure_does_not_hold_todays_small_correction() -> None:
    first = package()
    second = apply(first, events.ChangeTimes(train="t101", minutes=5), "p1")
    versions = {1: first, 2: second}
    drift = Drift(first, [], now=at(0), packages=versions.__getitem__)
    drift.start(at(0))
    run_101(drift, at(1))
    send(drift, "asn", Action.TRAIN_ARRIVED, at(2), call="t101-asn")
    assert not drift.small_correction(2)
    drift.new_day(events.NewDay(time="05:59"), at(3))
    assert drift.small_correction(2)
    again = Drift(first, drift.history, now=at(4), packages=versions.__getitem__)
    assert again.small_correction(2)
    again.control_clock(events.ClockControl(action=events.ClockAction.UNDO_JUMP), at(5))
    assert not again.small_correction(2)


def test_the_old_context_and_identifier_cannot_create_a_second_request() -> None:
    drift = started()
    old = drift.context
    refused(drift)
    drift.new_day(events.NewDay(time="05:59"), at(3))
    with pytest.raises(Refused) as late:
        drift.command(
            station.Command(
                message_id=uuid4().hex,
                client_id="tkl-asn",
                place="asn",
                context=old,
                action=Action.CLEARANCE_RESPONSE,
                payload={"clearance_id": "clr-101", "approved": True},
            ),
            at(4),
        )
    assert late.value.reason == Reason.STALE_MEET_CONTEXT
    with pytest.raises(Refused) as duplicate:
        send(
            drift,
            "nby",
            Action.CLEARANCE_REQUEST,
            at(5),
            call="t101-nby",
            section="s-nby-asn",
            clearance_id="clr-101",
        )
    assert duplicate.value.reason == Reason.CALL_ALREADY_REQUESTED
    assert drift.active_case("t101-nby") is None


@pytest.mark.parametrize("day", [False, True])
def test_undo_restores_the_trains_but_never_reuses_a_clearance_id(day: bool) -> None:
    drift = started(package(None))

    if day:
        drift.new_day(events.NewDay(time="05:59"), at(0))
    else:
        drift.control_clock(
            events.ClockControl(action=events.ClockAction.JUMP, time="05:59"), at(0)
        )
    refused(drift)
    drift.control_clock(events.ClockControl(action=events.ClockAction.UNDO_JUMP), at(3))
    assert not drift.cases
    if day:
        drift.new_day(events.NewDay(time="05:59"), at(4))
    again = Drift(drift.base, drift.history, now=at(5))
    for engine in (drift, again):
        with pytest.raises(Refused) as duplicate:
            send(
                engine,
                "nby",
                Action.CLEARANCE_REQUEST,
                at(6),
                call="t101-nby",
                section="s-nby-asn",
                clearance_id="clr-101",
            )
        assert duplicate.value.reason == Reason.CALL_ALREADY_REQUESTED
        assert not engine.cases
        send(
            engine,
            "nby",
            Action.CLEARANCE_REQUEST,
            at(7),
            call="t101-nby",
            section="s-nby-asn",
            clearance_id="another-101",
        )
        with pytest.raises(Refused) as late:
            send(
                engine,
                "asn",
                Action.CLEARANCE_RESPONSE,
                at(8),
                clearance_id="clr-101",
                approved=True,
            )
        assert late.value.reason == Reason.UNKNOWN_CLEARANCE
        assert engine.cases["another-101"].status == station.ClearanceStatus.WAITING

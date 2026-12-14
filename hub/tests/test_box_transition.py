"""An unfinished action belongs to the train visit the operator saw (A7, H37, #713)."""

from pathlib import Path

import pytest

from contracts import drift as events
from core.changes import apply
from drift.engine import Drift
from drift.tests.test_changes import change
from hub.tests.test_box_restart import assigned, send
from hub.tests.test_drift_api import API, nu
from hub.tests.test_tmbox_terminal import Lab


@pytest.mark.parametrize("operation", ["next_monday", "jump", "undo"])
def test_new_frame_cannot_submit_old_digits_even_at_the_same_place(
    tmp_path: Path, operation: str
) -> None:
    a, b = assigned(tmp_path)
    before = a.frame()
    if operation == "jump":
        a.hub.post(API + "/clock", json={"action": "jump", "time": "05:59"}).raise_for_status()
    else:
        for _ in range(7 if operation == "next_monday" else 1):
            a.hub.post(API + "/day", json={"time": "05:59"}).raise_for_status()
        if operation == "undo":
            a.hub.post(API + "/clock", json={"action": "undo_jump"}).raise_for_status()
    fresh = a.frame()
    stale = send(
        a,
        {
            "command_id": "old-entry",
            "key": "#",
            "view_token": fresh["view_token"],
            "entry_context": before["entry"]["context"],
            "train_number": "101",
        },
    )
    assert stale["status"] == "rejected"
    assert not nu(a.hub).clearances
    assert fresh["entry"]["context"] != before["entry"]["context"]
    assert a.frame()["entry"]["context"] == fresh["entry"]["context"]
    a.number("101")
    assert len(nu(a.hub).clearances) == 1
    assert "Nby?101" in b.frame()["lines"][0]


@pytest.mark.parametrize("operation", ["next_monday", "jump", "undo", "version", "take_over"])
@pytest.mark.parametrize("screen", ["move", "tracks", "automation"])
def test_old_confirmation_is_gone_even_if_the_next_train_looks_identical(
    operation: str, screen: str
) -> None:
    lab = Lab()
    if operation == "version":
        second = apply(lab.package, events.TrainNote(train="t101", text="Ånglok"), "p1")
        lab.drift = Drift(lab.package, [], now=lab.now, packages=lambda _: second)
        lab.drift.start(lab.now)
    box = lab.boxes["asn"]
    box.kind = "tmbox"
    if screen == "automation":
        lab.accept("asn", "*")
    else:
        lab.lookup("101", "asn")
        if screen == "tracks":
            lab.accept("asn", "B")
            lab.accept("asn", "D")
    before = lab.frame("asn")
    assert before["keys"]["#"]["acts"]
    if operation == "version":
        lab.drift.switch_version(events.SwitchVersion(version=2), [], lab.now)
    elif operation == "take_over":
        lab.drift.take_over("Ny Hubb", lab.now)
    elif operation == "next_monday":
        for _ in range(7):
            lab.drift.new_day(events.NewDay(time="05:59"), lab.now)
    else:
        lab.drift.control_clock(
            events.ClockControl(action=events.ClockAction.JUMP, time="05:59"), lab.now
        )
        if operation == "undo":
            lab.drift.control_clock(
                events.ClockControl(action=events.ClockAction.UNDO_JUMP), lab.now
            )
    after = lab.frame("asn")
    assert after["station"] == "Åsen"
    assert not after["keys"]["#"]["acts"]
    assert box.screen == "overview" and box.selected is None and box.track == 0
    assert before["entry"]["context"] != after["entry"]["context"]
    history = lab.kinds()
    assert lab.send("asn", "#", view_token=before["view_token"])["status"] == "rejected"
    lab.accept("asn", "#")
    assert lab.kinds() == history


def test_a_number_reused_for_another_train_cannot_retarget_a_request() -> None:
    lab = Lab()
    old = lab.frame("nby")["entry"]["context"]
    change(lab.drift, events.ChangeNumber(train="t101", number="111"), lab.now)
    change(lab.drift, events.ChangeNumber(train="t103", number="101"), lab.now)
    stale = lab.send("nby", "#", train_number="101", entry_context=old)
    assert stale["status"] == "rejected"
    assert not lab.drift.cases
    lab.lookup("101")
    (case,) = lab.drift.cases.values()
    assert case.leg.train.id == "t103"


def test_reverting_a_change_does_not_bring_the_old_question_back() -> None:
    lab = Lab()
    old = lab.lookup("101", "asn")["frame"]
    assert "FLYTTA 101 HIT?" in old["lines"][0]
    cid = change(lab.drift, events.ChangeNumber(train="t101", number="111"), lab.now)
    lab.drift.drop_change(cid, lab.now)
    after = lab.frame("asn")
    assert not after["keys"]["#"]["acts"]
    assert old["entry"]["context"] != after["entry"]["context"]


def test_an_incoming_request_and_a_clock_tick_keep_the_digits() -> None:
    lab = Lab()
    old = lab.frame("asn")["entry"]["context"]
    lab.drift.control_clock(events.ClockControl(action=events.ClockAction.START), lab.now)
    lab.wait(15)
    change(lab.drift, events.TrainNote(train="t101", text="Ånglok"), lab.now)
    lab.lookup("101")
    assert lab.frame("asn")["entry"]["context"] == old
    assert lab.send("asn", "#", train_number="101", entry_context=old)["status"] == "accepted"
    lab.accept("asn", "#")
    assert "101>" in lab.lines("nby")[0]


def test_undo_restores_the_case_without_the_old_rejection() -> None:
    lab = Lab()
    lab.lookup("101")
    assert "NEKA 101?" in lab.accept("asn", "*")["frame"]["lines"][0]
    lab.drift.control_clock(
        events.ClockControl(action=events.ClockAction.JUMP, time="05:59"), lab.now
    )
    lab.drift.control_clock(events.ClockControl(action=events.ClockAction.UNDO_JUMP), lab.now)
    assert "Nby?101" in lab.lines("asn")[0]
    assert lab.frame("asn")["keys"]["#"]["label"] == "Ge klart"
    lab.accept("asn", "#")
    assert "101>" in lab.lines("nby")[0]


def test_receipts_from_yesterday_do_not_announce_arrival_today() -> None:
    lab = Lab()
    lab.departure()
    lab.accept("asn", "#")
    assert "101 MOTTAGET" in lab.lines("nby")[0]
    lab.drift.new_day(events.NewDay(time="05:59"), lab.now)
    assert "MOTTAGET" not in lab.lines("nby")[0]
    assert not lab.boxes["nby"].receipts


def test_a_track_changed_in_the_plan_only_interrupts_the_affected_place() -> None:
    lab = Lab()
    lab.lookup("101", "asn")
    lab.accept("asn", "B")
    untouched = lab.frame("nby")["entry"]["context"]
    affected = lab.frame("asn")["entry"]["context"]
    change(lab.drift, events.ChangeTrack(call="t101-asn", track="2"), lab.now)
    assert lab.frame("nby")["entry"]["context"] == untouched
    assert lab.frame("asn")["entry"]["context"] != affected
    assert lab.boxes["asn"].screen == "overview"
    assert lab.lookup("101", "asn")["frame"]["keys"]["#"]["label"] == "Flytta hit"
    lab.accept("asn", "#")
    assert lab.drift.tracks["t101-nby"] == "2"


def test_an_old_ack_after_a_jump_stays_idempotent() -> None:
    lab = Lab()
    old = lab.frame("nby")
    body = dict(
        command_id="first",
        view_token=old["view_token"],
        entry_context=old["entry"]["context"],
        train_number="101",
    )
    assert lab.send("nby", "#", **body)["status"] == "accepted"
    lab.drift.control_clock(
        events.ClockControl(action=events.ClockAction.JUMP, time="05:59"), lab.now
    )
    retry = lab.send("nby", "#", **body)
    assert retry["status"] == "duplicate"
    assert retry["frame"]["entry"]["context"] != old["entry"]["context"]
    assert lab.kinds().count("clearance.requested") == 1
    assert lab.drift.active_case("t101-nby") is None


def test_a_shared_box_keeps_the_place_and_side_after_a_jump() -> None:
    lab = Lab()
    box = lab.boxes["asn"]
    lab.view().assign(box, ["asn", "nby"], side="right")
    before = lab.accept("asn", "D")["frame"]
    assert before["station"] == "Norrby"
    lab.drift.control_clock(
        events.ClockControl(action=events.ClockAction.JUMP, time="05:59"), lab.now
    )
    after = lab.frame("asn")
    assert after["station"] == "Norrby"
    assert box.assigned == ["asn", "nby"] and box.side == "right"
    assert before["entry"]["context"] != after["entry"]["context"]

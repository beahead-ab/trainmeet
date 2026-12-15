"""Station and train filters for an older plan with reused ids (#524)."""

from datetime import UTC, datetime
from importlib.resources import files

from contracts import drift as events
from contracts.meet import MeetPackage
from drift.engine import Drift
from drift.store import PreviewStore


def test_recorded_leg_takes_precedence_over_current_call_and_train() -> None:
    now = datetime(2026, 12, 13, tzinfo=UTC)
    raw = files("contracts").joinpath("examples/provbanan.meet.json").read_bytes()
    drift = Drift(MeetPackage.model_validate_json(raw), [], now=now)
    drift.start(now)
    leg = events.LogLeg(
        from_place="old",
        to_place="asn",
        departure="Västby",
        arrival="Åsen",
        section="old-asn",
        train_number="41",
        ends_here=False,
    )
    row = events.DriftEvent(
        seq=12,
        epoch=0,
        meet_id="provbanan",
        version=1,
        game_day=1,
        model_time="06:00",
        wall_time=now,
        kind=events.EventKind.CLEARANCE_REMINDED,
        train="t101",
        call="t101-nby",
        place="asn",
        actor=events.Actor(kind=events.ActorKind.SYSTEM),
        data={"clearance_id": "clr", "count": 1, "leg_at_event": leg.model_dump()},
    )
    assert PreviewStore._matches_number(row, "41")
    assert not PreviewStore._matches_number(row, "101")
    assert PreviewStore._touches(drift, row, "old")
    assert PreviewStore._touches(drift, row, "asn")
    assert not PreviewStore._touches(drift, row, "nby")
    unknown = row.model_copy(update={"version": 2, "data": {"clearance_id": "clr", "count": 1}})
    assert not PreviewStore._matches_number(unknown, "101")
    assert not PreviewStore._touches(drift, unknown, "nby")
    # Updating a number while a clearance is pending keeps the version.
    old = unknown.model_copy(update={"version": drift.version})
    assert not PreviewStore.matches_log(drift, old, None, None, "101")
    assert PreviewStore.matches_log(drift, old, None, "t101", None)


def test_a_recorded_change_still_has_its_number_after_the_plan_changes() -> None:
    now = datetime(2026, 12, 14, tzinfo=UTC)
    raw = files("contracts").joinpath("examples/provbanan.meet.json").read_bytes()
    drift = Drift(MeetPackage.model_validate_json(raw), [], now=now)
    drift.start(now)
    row = events.DriftEvent(
        seq=4,
        epoch=0,
        meet_id="provbanan",
        version=1,
        game_day=1,
        model_time="06:00",
        wall_time=now,
        kind=events.EventKind.CHANGE_MADE,
        train="t101",
        actor=events.Actor(kind=events.ActorKind.DISPATCHER),
        data={
            "change_id": "cancelled",
            "change": {"kind": "cancel", "train": "t101"},
            "train_number": "7123",
        },
    )
    for version in (1, 2):
        change = row.model_copy(update={"version": version})
        assert PreviewStore.matches_log(None, change, None, None, "7123")
        assert not PreviewStore.matches_log(drift, change, None, None, "101")
        assert not PreviewStore.matches_log(drift, change, "nby", None, "7123")
    # The number at the time, not the new number, identifies a renumbering.
    renumber = row.model_copy(
        update={
            "data": {**row.data, "change": {"kind": "number", "train": "t101", "number": "101"}}
        }
    )
    assert PreviewStore._matches_number(renumber, "7123")
    assert not PreviewStore._matches_number(renumber, "101")
    # No number on an older change: neither the target id nor today's plan is evidence.
    legacy = renumber.model_copy(update={"data": {**renumber.data, "train_number": None}})
    assert not PreviewStore._matches_number(legacy, "101")


def test_an_extra_train_has_its_own_number_not_that_of_the_copied_train() -> None:
    now = datetime(2026, 12, 14, tzinfo=UTC)
    added = events.DriftEvent(
        seq=4,
        epoch=0,
        meet_id="provbanan",
        version=1,
        game_day=1,
        model_time="06:00",
        wall_time=now,
        kind=events.EventKind.CHANGE_MADE,
        actor=events.Actor(kind=events.ActorKind.DISPATCHER),
        data={
            "change_id": "extra",
            "change": {"kind": "extra", "copy_of": "t101", "number": "90123", "departure": "18:20"},
        },
    )
    assert PreviewStore.matches_log(None, added, None, None, "90123")
    assert not PreviewStore.matches_log(None, added, None, None, "101")
    assert not PreviewStore.matches_log(None, added, None, "t101", None)

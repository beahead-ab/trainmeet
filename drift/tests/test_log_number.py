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
    assert PreviewStore._matches_number(drift, row, "41", set())
    assert not PreviewStore._matches_number(drift, row, "101", {"t101"})
    assert PreviewStore._touches(drift, row, "old")
    assert PreviewStore._touches(drift, row, "asn")
    assert not PreviewStore._touches(drift, row, "nby")
    unknown = row.model_copy(update={"version": 2, "data": {"clearance_id": "clr", "count": 1}})
    assert not PreviewStore._matches_number(drift, unknown, "101", {"t101"})
    assert not PreviewStore._touches(drift, unknown, "nby")

"""Model time in Logg (#527). Seconds are recorded once, never inferred on replay."""

import json
import sqlite3
from datetime import UTC, datetime, timedelta
from importlib.resources import files
from pathlib import Path

import pytest

from contracts import drift, station
from contracts.meet import MeetPackage
from drift.store import PreviewStore


@pytest.mark.parametrize("speed", [1, 4])
def test_old_and_new_log_entries_survive_a_restart(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, speed: int
) -> None:
    package = MeetPackage.model_validate_json(
        files("contracts").joinpath("examples/provbanan.meet.json").read_bytes()
    )
    clock = datetime(2026, 12, 13, tzinfo=UTC)
    monkeypatch.setattr("drift.store.now_utc", lambda: clock)
    path = tmp_path / "run.db"
    store = PreviewStore(path, package)
    run = store.start()
    with sqlite3.connect(path) as db:
        # A file saved before seconds were introduced, including an old refusal.
        original = json.loads(db.execute("SELECT body FROM preview_event").fetchone()[0])
        del original["model_second"]
        db.execute("UPDATE preview_event SET body=?", (json.dumps(original),))
        db.execute("ALTER TABLE drift_refusal DROP COLUMN model_second")
        db.execute("ALTER TABLE drift_refusal DROP COLUMN train_number")
        db.execute(
            "INSERT INTO drift_refusal VALUES (?, ?, '06:00', 'box', 'nby', '#', NULL, 'Nej')",
            (run, clock.timestamp()),
        )
    store = PreviewStore(path, package)
    store.clock(run, drift.ClockControl(action=drift.ClockAction.SPEED, speed=speed))
    store.clock(run, drift.ClockControl(action=drift.ClockAction.START))
    clock += timedelta(seconds=1.1)
    store.clock(run, drift.ClockControl(action=drift.ClockAction.STOP))
    clock += timedelta(seconds=27)
    client = store.connect(
        station.ConnectRequest(kind=station.ClientKind.TKL, name="TKL Norrby", software="prov 1"),
        here=True,
    )
    store.approve(run, drift.Approve(client_id=client.client_id, places=["nby"]))
    key = store.connection(client.client_id).key
    assert key
    context = store.state(run).context
    for i in [1, 2]:
        reply = store.station_command(
            key,
            station.Command(
                message_id=f"message-{i}",
                client_id=client.client_id,
                place="nby",
                context=context,
                action=station.Action.TRAIN_DEPARTED if i == 1 else station.Action.TRAIN_ARRIVED,
                payload={"call": "t101-nby"},
            ),
        )
        assert reply.status == station.ReplyStatus.REJECTED
    again = PreviewStore(path, package)
    stopped, started, _, old = again.log(run)[-4:]
    assert (stopped.model_time, stopped.model_second, started.model_second) == ("06:00", speed, 0)
    assert old.model_dump(mode="json") == original
    assert [(r.what, r.model_second) for r in again.refusals(run)] == [
        ("train.arrived", speed),
        ("train.departed", speed),
        ("#", None),
    ]
    assert "model_second" not in again.refusals(run)[-1].model_dump()
    for invalid in [-1, 60]:
        with pytest.raises(ValueError):
            drift.DriftEvent.model_validate({**original, "model_second": invalid})

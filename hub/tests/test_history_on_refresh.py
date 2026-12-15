"""What can be shared by box and station polls between traffic events (#675)."""

import sqlite3
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from contracts import drift
from core.sqlite import connect
from drift import store as storage
from drift.engine import Drift, now_utc
from drift.store import PreviewStore
from hub.tests.start import start_meet
from hub.tests.test_drift_api import API, code_of, hub, running
from hub.tests.test_station_api import Client
from hub.tests.test_tmbox_web import Tab

__all__ = ["hub", "running"]


def station(running: TestClient) -> tuple[PreviewStore, str]:
    client = Client(running, code_of(running), ["nby", "asn"])
    assert running.post(
        API + "/clients/approve", json={"client_id": client.client_id, "places": ["nby", "asn"]}
    ).is_success
    key = client.poll().key
    assert key
    store: PreviewStore = running.app.state.running.store  # type: ignore[attr-defined]
    return store, key


def test_one_replay_for_many_frames_even_when_the_clock_runs(
    running: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    store, key = station(running)
    box = Tab(running, "Box", code_of(running))
    assert running.post(
        API + "/clients/assign", json={"client_id": box.client_id, "places": ["nby"]}
    ).is_success
    box.frame()
    run = store.current()
    unassigned = Tab(running, "Reserv", code_of(running))
    with store._transaction() as db:
        now = now_utc()
        state = store._load(db, run, now)
        size = len(state.history)
        for i in range(100):
            state.set_phone(drift.PlacePhone(place="asn", phone=str(300 + i)), now)
        store._save(db, run, state.history[size:])
    assert running.post(API + "/clock", json={"action": "start"}).is_success
    applied: list[int] = []
    original = Drift._apply

    def counted(self: Drift, event: drift.DriftEvent) -> None:
        applied.append(event.seq)
        original(self, event)

    stamp = now_utc()
    monkeypatch.setattr(Drift, "_apply", counted)
    monkeypatch.setattr(storage, "now_utc", lambda: stamp)
    before = store.place_snapshot(key, "nby")
    shown = running.get(API + "/now").raise_for_status().json()
    assert shown["clock"]["seconds"] == before.clock.seconds
    for _ in range(3):
        box.frame()
        assert unassigned.frame()["waiting"]
        store.place_revision(key, "nby")
        assert (
            running.get(API + "/package").headers["X-TrainMeet-Revision"]
            == shown["switch_revision"]
        )
        stamp += timedelta(seconds=3)
    after = store.place_snapshot(key, "nby")
    latest = running.get(API + "/now").raise_for_status().json()
    assert latest["clock"]["seconds"] == after.clock.seconds
    assert latest["switch_revision"] == shown["switch_revision"]
    assert after.clock.seconds > before.clock.seconds
    assert applied == [event.seq for event in store.events_after(run, 0)]


def test_waiting_boxes_only_share_the_clock_for_an_identical_history(
    running: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    store, _ = station(running)
    run = store.current()
    code = code_of(running)
    a = Tab(running, "Box Norrby", code)
    b = Tab(running, "Box Åsen", code, {"rows": 4, "cols": 20})
    # Two boxes waiting for assignment. Both must keep their own identity, entry
    # context, display and revision, and must read again after a history change.
    assert running.post(API + "/clock", json={"action": "start"}).is_success
    stamp = now_utc()
    monkeypatch.setattr(storage, "now_utc", lambda: stamp)
    original = store._replay
    calls: list[int] = []

    def counted(*args: Any, **kwargs: Any) -> Drift:
        state = original(*args, **kwargs)
        calls.append(len(state.history))
        return state

    monkeypatch.setattr(store, "_replay", counted)
    first, other = a.frame(), b.frame()
    assert first["waiting"] and other["waiting"]
    assert first["device_id"] != other["device_id"]
    assert first["entry"]["context"] != other["entry"]["context"]
    assert first["view_token"] != other["view_token"]
    assert len(first["lines"]) == 2 and len(other["lines"]) == 4
    stamp += timedelta(minutes=2)
    later = a.frame()
    assert later["entry"]["lines"] != first["entry"]["lines"]
    assert later["view_token"] == first["view_token"]
    assert calls == [first["revision"]]
    assert running.post(API + "/clock", json={"action": "stop"}).is_success
    after = a.frame()
    assert after["revision"] > first["revision"]
    assert after["view_token"] != first["view_token"]
    assert b.frame()["revision"] == after["revision"]
    assert calls[-1] == after["revision"]
    assert store.current() == run


def test_unchanged_polls_do_not_read_the_log_again_even_across_writes_to_other_tables(
    running: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    store, key = station(running)
    code = code_of(running)
    box = Tab(running, "Tilldelad", code)
    assert running.post(
        API + "/clients/assign", json={"client_id": box.client_id, "places": ["nby"]}
    ).is_success
    waiting = Tab(running, "Väntande", code)
    store.place_snapshot(key, "nby")
    store.place_snapshot(key, "nby")
    assert not box.frame().get("waiting")
    before = waiting.frame()
    scans: list[str] = []

    def counted(path: Any) -> sqlite3.Connection:
        db = connect(path)

        def trace(sql: str) -> None:
            if "FROM preview_event " in sql:
                scans.append("event")

        db.set_trace_callback(trace)
        return db

    monkeypatch.setattr(storage, "connect", counted)
    # Updating other tables must not trigger another scan. Polls still use
    # the current client rows and must not reuse a revoked assignment.
    with sqlite3.connect(store.path) as db:
        db.execute("UPDATE station_client SET status=status")
    assert store.place_snapshot(key, "nby").clock.time == "06:00"
    assert not box.frame().get("waiting")
    assert waiting.frame()["revision"] == before["revision"]
    assert not scans
    assert running.post(API + "/clock", json={"action": "speed", "speed": 5}).is_success
    scans.clear()
    assert store.place_snapshot(key, "nby").clock.speed == 5
    assert waiting.frame()["revision"] > before["revision"]
    assert len(scans) == 1


def test_polls_observe_a_committed_replacement_but_not_uncommitted_or_rolled_back_events(
    running: TestClient,
) -> None:
    store, key = station(running)
    run = store.current()
    box = Tab(running, "Väntande", code_of(running))
    store.place_snapshot(key, "nby")
    assert store.place_snapshot(key, "nby").clock.time == "06:00"
    first = box.frame()
    assert first["entry"]["lines"][-1].endswith("06:00")
    with sqlite3.connect(store.path) as db:
        db.execute("DELETE FROM preview_event WHERE run_id=? AND seq=1", (run,))
        assert box.frame()["revision"] == first["revision"]
        db.rollback()
        assert box.frame()["entry"]["lines"][-1].endswith("06:00")
        body = db.execute(
            "SELECT json_set(body,'$.model_time','07:13') FROM preview_event "
            "WHERE run_id=? AND seq=1",
            (run,),
        ).fetchone()[0]
        db.execute("DELETE FROM preview_event WHERE run_id=? AND seq=1", (run,))
        db.execute("INSERT INTO preview_event VALUES (?, 1, ?)", (run, body))
    # The last event and event count have not changed.
    assert store.place_snapshot(key, "nby").clock.time == "07:13"
    after = box.frame()
    assert after["revision"] == first["revision"]
    assert after["entry"]["lines"][-1].endswith("07:13")


def test_open_a_log_without_stamps_and_pick_up_a_deletion_from_another_process(
    running: TestClient,
) -> None:
    store, _ = station(running)
    run = store.current()
    store.clock(run, drift.ClockControl(action=drift.ClockAction.START))
    assert store.now_picture(run).clock.running
    with sqlite3.connect(store.path) as db:
        rows = db.execute("SELECT body FROM preview_event ORDER BY seq").fetchall()
        db.executescript(
            "DROP TRIGGER picture_log_INSERT;"
            "DROP TRIGGER picture_log_UPDATE;"
            "DROP TRIGGER picture_log_DELETE;"
            "DROP TABLE picture_log;"
        )

    again = PreviewStore(store.path, store.package, package_key=store.package_key)
    # The first poll after a restart pauses the clock and keeps the original log.
    before = again.now_picture(run).clock
    assert not before.running
    with sqlite3.connect(store.path) as db:
        saved = db.execute("SELECT body FROM preview_event ORDER BY seq").fetchall()
        assert saved[: len(rows)] == rows
        assert len(saved) > len(rows)

    again.clock(run, drift.ClockControl(action=drift.ClockAction.SPEED, speed=7))
    assert again.now_picture(run).clock.speed == 7
    with sqlite3.connect(store.path) as db:
        db.execute("DELETE FROM preview_event WHERE run_id=? AND seq>?", (run, len(saved)))
    assert again.now_picture(run).clock.speed == before.speed


def test_a_replacement_with_the_same_length_and_last_event_is_not_the_same_history(
    running: TestClient,
) -> None:
    store, key = station(running)
    run = store.current()
    store.place_snapshot(key, "nby")
    assert len(store.events_after(run, 0)) >= 2
    assert store.place_snapshot(key, "nby").clock.time == "06:00"
    unassigned = Tab(running, "Åsen", code_of(running))
    assert unassigned.frame()["entry"]["lines"][-1].endswith("06:00")
    # Change an earlier event from another connection. Sync can replace a suffix.
    with sqlite3.connect(store.path) as db:
        db.execute(
            "UPDATE preview_event SET body=json_set(body, '$.model_time','08:20') "
            "WHERE run_id=? AND seq=1",
            (run,),
        )
    assert running.get(API + "/now").json()["clock"]["time"] == "08:20"
    assert store.place_snapshot(key, "nby").clock.time == "08:20"
    assert unassigned.frame()["entry"]["lines"][-1].endswith("08:20")
    assert running.post(API + "/clock", json={"action": "speed", "speed": 6}).is_success
    assert store.place_snapshot(key, "nby").clock.speed == 6
    assert start_meet(running).is_success
    with pytest.raises(storage.UnknownClient):
        store.place_snapshot(key, "nby")


def test_a_failed_poll_cannot_leave_a_place_manned_in_memory(
    running: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    store, key = station(running)
    run = store.current()
    store.place_snapshot(key, "nby")
    store.place_snapshot(key, "nby")
    original = store.events_after(run, 0)

    def interrupted(*args: object, **kwargs: object) -> None:
        raise RuntimeError("Avbruten vid visning")

    with monkeypatch.context() as patch:
        patch.setattr(store, "_dressed", interrupted)
        with pytest.raises(RuntimeError, match="Avbruten"):
            store.place_snapshot(key, "asn")
    assert store.events_after(run, 0) == original
    store.place_snapshot(key, "asn")
    after = store.events_after(run, len(original))
    assert [(e.kind, e.place) for e in after] == [(drift.EventKind.PLACE_MANNED, "asn")]


@pytest.mark.parametrize("limit", ["_PICTURE_EVENTS", "_PICTURE_CHARS"])
def test_a_long_log_is_read_in_full_but_not_kept_between_frames(
    running: TestClient, monkeypatch: pytest.MonkeyPatch, limit: str
) -> None:
    store, key = station(running)
    store.place_snapshot(key, "nby")
    monkeypatch.setattr(storage, limit, 1, raising=False)
    assert running.post(API + "/clock", json={"action": "speed", "speed": 6}).is_success
    assert store.place_snapshot(key, "nby").clock.speed == 6
    assert running.post(API + "/clock", json={"action": "speed", "speed": 3}).is_success
    assert store.place_snapshot(key, "nby").clock.speed == 3
    assert running.get(API + "/now").json()["clock"]["speed"] == 3
    assert running.get(API + "/package").is_success
    assert store._last_picture is None
    assert store._last_clock is None
    box = Tab(running, "Utan plats", code_of(running))
    assert box.frame()["revision"] == len(store.events_after(store.current(), 0))
    assert store._last_clock is None


def test_now_and_package_share_only_a_replay_for_identical_events(
    running: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store: PreviewStore = running.app.state.running.store  # type: ignore[attr-defined]
    run = store.current()
    original = store._replay
    calls: list[int] = []

    def counted(*args: Any, **kwargs: Any) -> Drift:
        result = original(*args, **kwargs)
        calls.append(len(result.history))
        return result

    # Start with a changed train. Reading its line, callers and revision
    # must not apply the same change afresh for every spectator.
    reply = running.post(
        API + "/changes", json={"change": {"kind": "number", "train": "t101", "number": "19981"}}
    )
    assert reply.is_success, reply.text
    monkeypatch.setattr(store, "_replay", counted)
    first = running.get(API + "/now").raise_for_status().json()
    assert any(item["train_number"] == "19981" for item in first["legs"])
    assert len(calls) == 1
    for _ in range(2):
        response = running.get(API + "/package").raise_for_status()
        assert response.headers["X-TrainMeet-Revision"] == first["switch_revision"]
        assert response.headers["X-TrainMeet-Traffic-Day"] == first["traffic_day"]
        trains = response.json()["trains"]
        assert next(t["number"] for t in trains if t["id"] == "t101") == "19981"
        assert running.get(API + "/now").json()["changes"] == first["changes"]
    assert len(calls) == 1
    # A writable state returned to a command remains independent.
    isolated = store.state(run)
    isolated.changes.clear()
    assert running.get(API + "/now").json()["changes"] == first["changes"]
    assert len(calls) == 2
    key = first["changes"][0]["change_id"]
    assert running.post(API + "/changes/" + key + "/drop", json={}).is_success
    before = len(calls)
    updated = running.get(API + "/package").raise_for_status()
    assert updated.headers["X-TrainMeet-Revision"] != first["switch_revision"]
    assert next(t["number"] for t in updated.json()["trains"] if t["id"] == "t101") == "101"
    second = running.get(API + "/now").raise_for_status().json()
    assert second["switch_revision"] == updated.headers["X-TrainMeet-Revision"]
    assert second["changes"][0]["status"] == "dropped"
    assert len(calls) == before + 1

"""What can be shared by box and station polls between traffic events (#675)."""

import sqlite3
from datetime import timedelta

import pytest
from fastapi.testclient import TestClient

from contracts import drift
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
    for _ in range(3):
        box.frame()
        store.place_revision(key, "nby")
        stamp += timedelta(seconds=3)
    after = store.place_snapshot(key, "nby")
    assert after.clock.seconds > before.clock.seconds
    assert applied == [event.seq for event in store.events_after(run, 0)]


def test_a_replacement_with_the_same_length_and_last_event_is_not_the_same_history(
    running: TestClient,
) -> None:
    store, key = station(running)
    run = store.current()
    store.place_snapshot(key, "nby")
    assert len(store.events_after(run, 0)) >= 2
    assert store.place_snapshot(key, "nby").clock.time == "06:00"
    # Change an earlier event from another connection. Sync can replace a suffix.
    with sqlite3.connect(store.path) as db:
        db.execute(
            "UPDATE preview_event SET body=json_set(body, '$.model_time','08:20') "
            "WHERE run_id=? AND seq=1",
            (run,),
        )
    assert store.place_snapshot(key, "nby").clock.time == "08:20"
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
    assert store._last_picture is None

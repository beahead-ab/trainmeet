"""An interrupted transition is read-only until the dispatcher unlocks Drift (A11, DRIFT-47)."""

import sqlite3
from contextlib import closing
from datetime import timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from contracts import drift, station
from contracts.reasons import TEXT_SV, Reason
from drift.engine import Refused
from drift.store import PreviewStore
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.clock_source import ClockSource
from hub.tests.test_clock_source import Pretend
from hub.tests.test_drift_api import API, PIN, code_of, nu
from hub.tests.test_station_api import Client
from hub.tests.test_tmbox_web import Tab
from integrationer.fastclock import ExternalClock, Settings


def app(path: Path) -> TestClient:
    return TestClient(create_app(BuildInfo(version="0.1.0"), preview_db=path / "preview.db"))


def events(path: Path) -> list[drift.DriftEvent]:
    with closing(sqlite3.connect(path / "traff.sqlite3")) as db:
        return [
            drift.DriftEvent.model_validate_json(body)
            for (body,) in db.execute("SELECT body FROM preview_event ORDER BY seq")
        ]


def interrupted(path: Path, kind: str = "jump", *, running: bool = False) -> tuple[TestClient, Tab]:
    original = app(path)
    original.post("/api/hub/setup", json={"name": "Test", "pin": PIN}).raise_for_status()
    original.post(API + "/start", json={"version": 1}).raise_for_status()
    box = Tab(original, "A", code_of(original))
    original.post(
        API + "/clients/assign", json={"client_id": box.client_id, "places": ["nby"]}
    ).raise_for_status()
    if running:
        original.post(API + "/clock", json={"action": "start"}).raise_for_status()
    original.post(API + "/clock", json={"action": "jump", "time": "10:00"}).raise_for_status()
    if kind == "day":
        original.post(API + "/day", json={"time": "05:15"}).raise_for_status()
    if kind == "undo":
        original.post(API + "/clock", json={"action": "undo_jump"}).raise_for_status()
    # A severed copy, ending with the transition's work but missing its final marker.
    last = events(path)[-1]
    assert last.kind == drift.EventKind.TRANSITION_DONE and last.data["kind"] == kind
    with closing(sqlite3.connect(path / "traff.sqlite3")) as db, db:
        db.execute("DELETE FROM preview_event WHERE seq=?", (last.seq,))
    restarted = app(path)
    restarted.post("/api/hub/login", json={"pin": PIN}).raise_for_status()
    box.hub = restarted
    assert nu(restarted).locked == kind
    return restarted, box


@pytest.mark.parametrize(
    ("path", "change"),
    [
        ("/automation", {"answer_seconds": 0}),
        ("/automation/place", {"place": "asn", "action": "leave"}),
    ],
)
def test_automation_cannot_change_while_locked(
    tmp_path: Path, path: str, change: dict[str, object]
) -> None:
    hub, _ = interrupted(tmp_path)
    saved = events(tmp_path)
    response = hub.post(API + path, json=change)
    assert response.status_code == 409
    assert response.json()["detail"] == TEXT_SV[Reason.DRIFT_LOCKED]
    assert events(tmp_path) == saved
    assert TestClient(hub.app).post(API + "/unlock").status_code == 401
    hub.post(API + "/unlock").raise_for_status()
    assert nu(hub).locked is None
    hub.post(API + path, json=change).raise_for_status()


def test_a_frame_is_readable_without_manning_a_new_place_while_locked(tmp_path: Path) -> None:
    hub, box = interrupted(tmp_path, "day")
    saved = events(tmp_path)
    assert box.frame()["station"] == "Norrby"
    assert events(tmp_path) == saved
    hub.post(API + "/unlock").raise_for_status()
    assert box.frame()["station"] == "Norrby"
    assert events(tmp_path)[-1].kind == drift.EventKind.PLACE_MANNED


def test_a_station_can_still_poll_but_neither_man_nor_control_the_place(tmp_path: Path) -> None:
    hub, _ = interrupted(tmp_path, "undo")  # Back at 06:00, before 101 has left.
    saved = events(tmp_path)
    tkl = Client(hub, code_of(hub), ["nby"])
    hub.post(
        API + "/clients/approve", json={"client_id": tkl.client_id, "places": ["nby"]}
    ).raise_for_status()
    assert tkl.poll().key
    assert tkl.snapshot("nby").place.place == "nby"
    assert (
        tkl.command(station.Action.TRAIN_LOOKUP, train_number="101").reason == Reason.DRIFT_LOCKED
    )
    assert events(tmp_path) == saved
    hub.post(API + "/unlock").raise_for_status()
    result = tkl.command(station.Action.TRAIN_LOOKUP, train_number="101").result
    assert result is not None and [call.call for call in result] == ["t101-nby"]
    assert events(tmp_path)[-1].kind == drift.EventKind.PLACE_MANNED


def test_repeated_restarts_stop_the_clock_once_and_keep_the_lock(tmp_path: Path) -> None:
    hub, _ = interrupted(tmp_path, "undo", running=True)
    saved = events(tmp_path)
    assert saved[-1].kind == drift.EventKind.CLOCK_STOPPED
    assert not nu(hub).clock.running
    again = app(tmp_path)
    again.post("/api/hub/login", json={"pin": PIN}).raise_for_status()
    assert nu(again).locked == "undo"
    assert again.post(API + "/clock", json={"action": "start"}).status_code == 409
    assert events(tmp_path) == saved
    again.post(API + "/unlock").raise_for_status()
    assert not nu(again).clock.running
    again.post(API + "/clock", json={"action": "start"}).raise_for_status()
    assert nu(again).clock.running


def test_a_mirror_taking_over_cannot_bypass_the_lock(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    hub, _ = interrupted(tmp_path)
    store: PreviewStore = hub.app.state.running.store  # type: ignore[attr-defined]
    store.receive("copy", "Pi", events(tmp_path))
    leader = store.leader("copy")
    assert leader
    monkeypatch.setattr("drift.store.now_utc", lambda: leader[1] + timedelta(seconds=45))
    state = store.take_over("copy", "Molnet")
    assert state.locked == "jump" and state.epoch == 1
    setting = drift.AutomationSettings(answer_seconds=0)
    with pytest.raises(Refused) as refused:
        store.set_automation("copy", setting)
    assert refused.value.reason == Reason.DRIFT_LOCKED
    store.unlock("copy")
    assert store.set_automation("copy", setting).settings == setting


def test_locked_drift_cannot_send_start_or_stop_to_fastclock(tmp_path: Path) -> None:
    hub, _ = interrupted(tmp_path)
    source: ClockSource = hub.app.state.clock  # type: ignore[attr-defined]
    fc = Pretend()
    source.clock = ExternalClock(fc.transport, lambda: fc.now)
    source.login.set_clock_source(
        "provbanan", Settings(source="fastclock", clock_name="Träffen", user="Trafikledning")
    )
    saved = events(tmp_path)
    source.round()
    for action in ("start", "stop"):
        response = hub.post(API + "/clock", json={"action": action})
        assert response.status_code == 409
        assert response.json()["detail"] == TEXT_SV[Reason.DRIFT_LOCKED]
    assert fc.calls and all(action == "time" for action, _ in fc.calls)
    assert events(tmp_path) == saved
    hub.post(API + "/unlock").raise_for_status()
    hub.post(API + "/clock", json={"action": "start"}).raise_for_status()
    assert [action for action, _ in fc.calls].count("start") == 1

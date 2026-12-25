"""An organizer of run A reads A while B runs. Same train and station ids on both."""

from pathlib import Path
from typing import Any

import httpx
from fastapi.testclient import TestClient

from contracts import drift, station
from drift.tests.test_reminders import request
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.running import Running, run_key
from hub.tests.test_id_login import PIN, PUBLIC, back, to_id
from hub.tests.test_id_roles import AUTUMN, OTHER, SETTINGS, PretendIdApi
from hub.tests.test_version_switch import move

BASE = "/api/drift/1"
ARCHIVE = BASE + "/archives"


def make_app(path: Path, identity: PretendIdApi) -> Any:
    return create_app(
        BuildInfo(version="0.1.0"),
        preview_db=path / "hub.db",
        id_settings=SETTINGS,
        id_http=httpx.Client(transport=httpx.MockTransport(identity.handle)),
    )


def publish(running: Running, meet: str, station: str, number: str) -> None:
    pkg = running.provbanan
    identity = AUTUMN if meet == "a" else OTHER
    copy = pkg.model_copy(
        update={
            "meet": pkg.meet.model_copy(
                update={"id": meet, "id_meet": identity, "name": "Träff " + meet}
            ),
            "places": [
                p.model_copy(update={"name": station}) if p.id == "nby" else p for p in pkg.places
            ],
            "trains": [
                t.model_copy(update={"number": number}) if t.number == "101" else t
                for t in pkg.trains
            ],
        }
    )
    running.versions.publish(meet, copy.model_dump_json().encode())


def test_organizers_archive_survives_restart_without_mutating_the_clock(tmp_path: Path) -> None:
    identity = PretendIdApi()
    app = make_app(tmp_path, identity)
    owner = TestClient(app, base_url=PUBLIC)
    assert owner.post("/api/hub/setup", json={"name": "Test", "pin": PIN}).status_code == 201
    running = app.state.running
    publish(running, "a", "Äppelby", "41")
    publish(running, "b", "Björkås", "116")
    old, run = running.start("a", 1, None, 1, expected_run=None)
    old.clock(run, drift.ClockControl(action=drift.ClockAction.START))

    old.drive(run, request)
    assert owner.get(ARCHIVE).json() == []
    event = old.log(run)[0]
    state = old.state(run)
    with old._transaction() as db:
        old._refused(db, run, state, event.wall_time, "box", "nby", "a", None, "A nekad")
        old._refused(db, run, state, event.wall_time, "tkl", "nby", "b", None, "B nekad", "41")
    before = old.log(run)
    running.start("b", 1, None, 1, expected_run=run_key(run))
    # The current file is B after restart. A is never opened for writing, even on first read.
    restarted = make_app(tmp_path, identity)
    client = TestClient(restarted, base_url=PUBLIC, follow_redirects=False)
    assert client.get(ARCHIVE).status_code == 401
    assert back(client, to_id(client, identity)).status_code == 303
    identity.roles = {str(AUTUMN): ["organizer"]}
    identity.asked.clear()
    index = client.get(ARCHIVE)
    assert identity.asked == ["/api/id/1/apps/meets"]
    assert index.status_code == 200 and index.headers["cache-control"] == "no-store"
    (summary,) = index.json()
    assert summary["name"] == "Träff a" and summary["version"] == 1
    key = summary["key"]
    url = f"{ARCHIVE}/{key}"
    result = client.get(url)
    assert result.status_code == 200 and result.headers["cache-control"] == "no-store"
    assert run not in result.text and "Björkås" not in result.text
    data = drift.ArchivedLog.model_validate(result.json())
    assert data.events == before
    assert data.context.meet_id == "a" and data.context.version == 1
    assert any(p.name == "Äppelby" for p in data.context.places)
    assert any(leg.train_number == "41" for leg in data.context.legs)
    refused = [(r.message, r.train_number) for r in data.refusals]
    assert refused == [("B nekad", "41"), ("A nekad", None)]
    for end in ("nby", "asn"):
        filtered = client.get(url, params={"place": end, "number": "41"}).json()
        assert [e["kind"] for e in filtered["events"]] == ["clearance.requested"]
        # A command that names the train goes with it (#372), at the place it was made for.
        named = [r["message"] for r in filtered["refusals"]]
        assert named == (["B nekad"] if end == "nby" else [])
    other = client.get(url, params={"number": "116"}).json()
    assert other["events"] == [] and other["refusals"] == []
    assert client.post(url, json={"action": "undo_jump"}).status_code == 405
    assert client.get(BASE + "/log").status_code == 403
    assert ("a", 1) not in restarted.state.running._stores
    assert old.log(run) == before and restarted.state.running.meet == "b"

    identity.roles = {str(OTHER): ["organizer"], str(AUTUMN): ["dispatcher"]}
    assert client.get(ARCHIVE).json() == []
    assert client.get(url).status_code == 404
    identity.roles = {str(AUTUMN): ["organizer"]}
    assert client.get(url).is_success
    identity.roles = {}
    assert client.get(url).status_code == 404
    identity.club_admin = True
    assert len(client.get(ARCHIVE).json()) == 1
    assert client.get(url).is_success
    with old._transaction() as db:
        db.execute("DELETE FROM preview_run WHERE id=?", (run,))
    assert client.get(url).status_code == 404
    assert client.get(ARCHIVE).json() == []


def test_new_run_of_same_plan_and_old_file_without_seconds(tmp_path: Path) -> None:
    app = make_app(tmp_path, PretendIdApi())
    owner = TestClient(app, base_url=PUBLIC)
    assert owner.post("/api/hub/setup", json={"name": "Test", "pin": PIN}).is_success
    running = app.state.running
    store, run = running.start("provbanan", 1, None, 1, expected_run=None)
    saved = store.state(run)
    with store._transaction() as db:
        store._refused(db, run, saved, saved.history[-1].wall_time, "box", "nby", "x", None, "Nej")
    running.start("provbanan", 1, None, 2, expected_run=run_key(run))
    with store._transaction() as db:
        db.execute("ALTER TABLE drift_refusal DROP COLUMN model_second")
        db.execute("ALTER TABLE drift_refusal DROP COLUMN train_number")
    (choice,) = owner.get(ARCHIVE).json()
    report = owner.get(ARCHIVE + "/" + choice["key"])
    assert report.is_success and report.json()["context"]["game_day"] == 1
    assert "model_second" not in report.json()["refusals"][0]
    assert report.json()["refusals"][0]["train_number"] is None
    assert (
        owner.get(ARCHIVE + "/" + choice["key"], params={"number": "101"}).json()["refusals"] == []
    )
    with store._reading() as db:
        assert "model_second" not in {r[1] for r in db.execute("PRAGMA table_info(drift_refusal)")}


def test_a_changes_number_in_log_and_archive_after_renumbering_and_restart(tmp_path: Path) -> None:
    app = make_app(tmp_path, PretendIdApi())
    owner = TestClient(app, base_url=PUBLIC)
    owner.post("/api/hub/setup", json={"name": "Test", "pin": PIN}).raise_for_status()
    running = app.state.running
    _, run = running.start("provbanan", 1, None, 1, expected_run=None)
    changes = [
        {"kind": "note", "train": "t101", "text": "Besked vid ankomst"},
        {"kind": "number", "train": "t101", "number": "8112"},
        {"kind": "note", "train": "t101", "text": "Nytt nummer"},
        {"kind": "cancel", "train": "t102"},
        {"kind": "extra", "copy_of": "t103", "departure": "18:20", "number": "90123"},
        {"kind": "number", "train": "t103", "number": "8051"},
    ]
    made = [
        owner.post(BASE + "/changes", json={"change": change}).raise_for_status().json()
        for change in changes
    ]
    assert made[4]["data"]["copied_number"] == "103"
    assert made[4]["data"]["train_number"] is None
    # Same id on both sides of the change, no longer in the list at all, and copied.
    expected = {
        "101": [made[1], made[0]],
        "8112": [made[2]],
        "102": [made[3]],
        "90123": [made[4]],
        "103": [made[5]],
        "8051": [],
    }
    for number, rows in expected.items():
        result = owner.get(BASE + "/log", params={"number": number}).raise_for_status().json()
        assert result == rows
    running.start("provbanan", 1, None, 2, expected_run=run_key(run))
    other = TestClient(make_app(tmp_path, PretendIdApi()), base_url=PUBLIC)
    other.post("/api/hub/login", json={"pin": PIN}).raise_for_status()
    (saved,) = other.get(ARCHIVE).raise_for_status().json()
    for number, rows in expected.items():
        params = {"number": number}
        archive = other.get(ARCHIVE + "/" + saved["key"], params=params).raise_for_status().json()
        assert archive["events"] == rows
        assert other.get(BASE + "/log", params=params).raise_for_status().json() == []


def test_track_and_flags_keep_the_number_before_a_dispatcher_renumbered_the_train(
    tmp_path: Path,
) -> None:
    app = make_app(tmp_path, PretendIdApi())
    owner = TestClient(app, base_url=PUBLIC)
    owner.post("/api/hub/setup", json={"name": "Test", "pin": PIN}).raise_for_status()
    running = app.state.running
    store, run = running.start("provbanan", 1, None, 1, expected_run=None)
    move(store, run, "nby", station.Action.TRAIN_POSITION_SET, call="t101-nby", value=True)
    move(store, run, "nby", station.Action.TRAIN_CREW_READY_SET, call="t101-nby", value=True)
    move(store, run, "nby", station.Action.TRAIN_TRACK_CHANGE, call="t101-nby", track="3")
    log = BASE + "/log"
    before = owner.get(log, params={"number": "101"}).raise_for_status().json()
    assert [row["kind"] for row in before] == [
        "train.track_changed",
        "train.crew_ready",
        "train.positioned",
    ]
    change = {"kind": "number", "train": "t101", "number": "8112"}
    made = owner.post(BASE + "/changes", json={"change": change}).raise_for_status().json()
    move(store, run, "nby", station.Action.TRAIN_CREW_READY_SET, call="t101-nby", value=False)
    after = owner.get(log, params={"number": "8112"}).raise_for_status().json()
    assert [row["kind"] for row in after] == ["train.crew_ready"]
    assert owner.get(log, params={"number": "101"}).json() == [made, *before]
    assert owner.get(log, params={"number": "101", "place": "asn"}).json() == before

    running.start("provbanan", 1, None, 2, expected_run=run_key(run))
    other = TestClient(make_app(tmp_path, PretendIdApi()), base_url=PUBLIC)
    other.post("/api/hub/login", json={"pin": PIN}).raise_for_status()
    (saved,) = other.get(ARCHIVE).raise_for_status().json()
    for number, expected in [("101", [made, *before]), ("8112", after)]:
        archive = other.get(ARCHIVE + "/" + saved["key"], params={"number": number})
        assert archive.raise_for_status().json()["events"] == expected

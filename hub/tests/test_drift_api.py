"""The hub's own meet through Driftens API (5.4, steg 3): only the logged-in administrator runs
it; everyone may read Nu (S1). Boxes and TKL join the meet with its code, as on Provbanan."""

from __future__ import annotations

import io
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pytest
import segno
from fastapi.testclient import TestClient
from numpy.typing import NDArray

from contracts import drift, station
from contracts.reasons import TEXT_SV, Reason
from hub import drift_api
from hub.app import create_app, tick_once
from hub.build_info import BuildInfo
from hub.tests.start import start_meet
from hub.tests.test_station_api import Client
from hub.tests.test_tmbox_web import Tab

PIN = "482915"
API = "/api/drift/1"


@pytest.fixture
def hub(tmp_path: Path) -> TestClient:
    client = TestClient(create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "prov.db"))
    assert client.post("/api/hub/setup", json={"name": "Hubben", "pin": PIN}).status_code == 201
    return client


@pytest.fixture
def running(hub: TestClient) -> TestClient:
    response = hub.post(API + "/start", json={"version": 1})
    assert response.status_code == 201, response.text
    return hub


def nu(client: TestClient) -> drift.Now:
    response = client.get(API + "/now")
    assert response.status_code == 200, response.text
    return drift.Now.model_validate(response.json())


def code_of(hub: TestClient) -> str:
    joining = drift.Joining.model_validate(hub.get(API + "/connect").json())
    assert joining.url.endswith("/box#kod=" + joining.code)
    return joining.code


def test_only_the_administrator_starts_the_meet(hub: TestClient) -> None:
    anonymous = TestClient(hub.app)
    assert anonymous.post(API + "/start", json={"version": 1}).status_code == 401
    assert anonymous.get(API + "/now").status_code == 404, "no meet yet"
    assert hub.post(API + "/start", json={"version": 2}).status_code == 409
    started = hub.post(API + "/start", json={"version": 1, "traffic_day": "tue"})
    event = drift.DriftEvent.model_validate(started.json())
    assert event.kind == drift.EventKind.MEET_STARTED
    assert event.data["traffic_day"] == "tue"


def test_everyone_may_read_nu_and_it_names_no_one(running: TestClient) -> None:
    seen = nu(TestClient(running.app))
    assert (seen.name, seen.traffic_day, seen.clock.time, seen.clock.running) == (
        "Provbanan",
        "mon",
        "06:00",
        False,
    )
    assert [p.code for p in seen.places] == ["Nby", "Ån", "Mlå", "Sjv"]
    first = seen.legs[0]
    assert (first.train_number, first.from_place, first.to_place, first.state) == (
        "101",
        "nby",
        "asn",
        "planned",
    )
    text = TestClient(running.app).get(API + "/now").text
    assert "phone" not in text and code_of(running) not in text


def test_the_administrator_runs_the_clock(running: TestClient) -> None:
    anonymous = TestClient(running.app)
    assert anonymous.post(API + "/clock", json={"action": "start"}).status_code == 401
    started = running.post(API + "/clock", json={"action": "start"})
    assert drift.DriftEvent.model_validate(started.json()).kind == drift.EventKind.CLOCK_STARTED
    assert nu(running).clock.running is True
    faster = running.post(API + "/clock", json={"action": "speed", "speed": 6})
    assert faster.status_code == 200 and nu(running).clock.speed == 6
    running.post(API + "/clock", json={"action": "stop"})
    assert nu(running).clock.running is False
    # Tidshopp and Ångra (H37, F6): one event each; Nu offers the undo until it is used.
    jumped = running.post(API + "/clock", json={"action": "jump", "time": "08:00"})
    assert drift.DriftEvent.model_validate(jumped.json()).kind == drift.EventKind.TIME_JUMP
    seen = nu(running)
    assert seen.jump is not None
    assert (seen.clock.time, seen.jump.from_time, seen.jump.to_time) == ("08:00", "06:00", "08:00")
    assert anonymous.post(API + "/clock", json={"action": "undo_jump"}).status_code == 401
    other = running.post(API + "/clock", json={"action": "undo_jump", "jump": seen.jump.seq + 1})
    assert (other.status_code, other.json()["detail"]) == (409, TEXT_SV[Reason.NO_JUMP_TO_UNDO])
    undone = running.post(API + "/clock", json={"action": "undo_jump", "jump": seen.jump.seq})
    kind = drift.DriftEvent.model_validate(undone.json()).kind
    assert kind == drift.EventKind.TIME_JUMP_UNDONE
    assert (nu(running).clock.time, nu(running).jump) == ("06:00", None)
    assert running.post(API + "/clock", json={"action": "undo_jump"}).status_code == 409
    other_day = running.post(
        API + "/clock", json={"action": "jump", "time": "08:00", "game_day": 2}
    )
    assert other_day.json()["detail"] == TEXT_SV[Reason.OTHER_GAME_DAY]


def test_the_administrator_starts_the_next_day(running: TestClient) -> None:
    """Dygnsskiftet (F7): by hand by default, automatic as a choice, and Starta ny dag."""
    anonymous = TestClient(running.app)
    day = nu(running).day
    assert day is not None
    assert (day.mode, day.next_game_day, day.next_traffic_day) == ("manual", 2, "tue")
    automatic = {"mode": "automatic", "time": "04:30"}
    assert anonymous.post(API + "/day/settings", json=automatic).status_code == 401
    status = drift.DayStatus.model_validate(
        running.post(API + "/day/settings", json=automatic).json()
    )
    assert (status.mode, status.time, status.fixed) == ("automatic", "04:30", True)
    assert anonymous.post(API + "/day", json={}).status_code == 401
    code = code_of(running)
    box = Tab(running, "Box Norrby", code)
    running.post(API + "/clients/assign", json={"client_id": box.client_id, "places": ["nby"]})
    box.number("101")  # An open request: the day still runs.
    refused = running.post(API + "/day", json={})
    assert (refused.status_code, refused.json()["detail"]) == (
        409,
        TEXT_SV[Reason.DAY_STILL_RUNNING],
    )
    running.post(API + "/clock", json={"action": "jump", "time": "10:00"})  # Closes it.
    started = running.post(API + "/day", json={"time": "05:15"})
    assert drift.DriftEvent.model_validate(started.json()).kind == drift.EventKind.DAY_CHANGED
    seen = nu(running)
    assert (seen.game_day, seen.traffic_day, seen.clock.time) == (2, "tue", "05:15")
    assert seen.jump is not None and seen.jump.kind == "day"


def test_boxes_join_the_meet_with_its_code_and_are_assigned(running: TestClient) -> None:
    code = code_of(running)
    box = Tab(running, "Box Norrby", code)
    (waiting,) = running.get(API + "/clients").json()
    assert (waiting["client_id"], waiting["status"]) == (box.client_id, "waiting")
    assigned = running.post(
        API + "/clients/assign",
        json={"client_id": box.client_id, "places": ["nby"], "language": "en"},
    )
    assert assigned.status_code == 200
    client = drift.Client.model_validate(assigned.json())
    assert (client.status, client.places, client.language) == ("approved", ["nby"], "en")
    box.number("101")
    seen = nu(running)
    assert seen.legs[0].state == "requested"
    assert [c.train_number for c in seen.clearances] == ["101"]


def test_the_next_mondays_request_has_its_own_answer(running: TestClient, tmp_path: Path) -> None:
    """DRIFT-45. The two Mondays share the timetable and station client, not the decision."""
    tkl = Client(running, code_of(running), ["asn"])
    assert running.post(
        API + "/clients/approve", json={"client_id": tkl.client_id, "places": ["asn"]}
    ).is_success
    assert tkl.poll().key
    tkl.snapshot("asn")
    assert running.post(API + "/clock", json={"action": "start"}).is_success
    tick_once(running.app.state.running)  # type: ignore[attr-defined]
    (first,) = tkl.snapshot("asn").clearances
    assert first.train_number == "101"
    answer = station.Action.CLEARANCE_RESPONSE
    denied = tkl.command(answer, "asn", clearance_id=first.clearance_id, approved=False)
    assert denied.status == station.ReplyStatus.ACCEPTED
    tick_once(running.app.state.running)  # type: ignore[attr-defined]
    assert not tkl.snapshot("asn").clearances
    assert running.post(API + "/clock", json={"action": "stop"}).is_success
    for _ in range(7):
        assert running.post(API + "/day", json={"time": "05:59"}).is_success

    again = TestClient(create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "prov.db"))
    tkl.hub = again
    assert again.post("/api/hub/login", json={"pin": PIN}).is_success
    now = nu(again)
    assert (now.game_day, now.traffic_day, now.clock.time, now.clock.running) == (
        8,
        "mon",
        "05:59",
        False,
    )
    assert not tkl.snapshot("asn").clearances
    assert again.post(API + "/clock", json={"action": "start"}).is_success
    tick_once(again.app.state.running)  # type: ignore[attr-defined]
    (second,) = tkl.snapshot("asn").clearances
    assert second.train_number == "101" and second.clearance_id != first.clearance_id
    late = tkl.command(answer, "asn", clearance_id=first.clearance_id, approved=True)
    assert late.reason == Reason.UNKNOWN_CLEARANCE
    assert tkl.snapshot("asn").clearances == [second]
    accepted = tkl.command(answer, "asn", clearance_id=second.clearance_id, approved=True)
    assert accepted.status == station.ReplyStatus.ACCEPTED
    log = again.get(API + "/log", params={"train": "101"}).json()
    assert [
        (e["game_day"], e["kind"])
        for e in log
        if e["kind"] in {"clearance.answered", "clearance.requested"}
    ] == [
        (8, "clearance.answered"),
        (8, "clearance.requested"),
        (1, "clearance.answered"),
        (1, "clearance.requested"),
    ]


def test_a_tkl_joins_the_meet_and_is_approved_through_the_api(running: TestClient) -> None:
    tkl = Client(running, code_of(running), ["asn"])
    response = running.post(
        API + "/clients/approve", json={"client_id": tkl.client_id, "places": ["asn"]}
    )
    assert response.status_code == 200 and response.json()["status"] == "approved"
    assert tkl.poll().key is not None
    assert tkl.snapshot("asn").place.name == "Åsen"
    revoked = running.post(API + "/clients/revoke", json={"client_id": tkl.client_id})
    assert revoked.json()["status"] == "revoked"
    assert (
        running.post(
            API + "/clients/approve", json={"client_id": "tkl-none", "places": ["asn"]}
        ).status_code
        == 404
    )


def test_the_meet_and_provbanan_never_mix(running: TestClient) -> None:
    """A box with a Provbanan code joins that run, not the meet (H51)."""
    trial = running.post("/api/provbanan/start", json={"version": 1}).json()
    provbana_code = running.get("/api/provbanan/clients").json()["code"]
    assert provbana_code != code_of(running)
    box = Tab(running, "Provbox", provbana_code)
    assert running.get(API + "/clients").json() == []
    listed = running.get("/api/provbanan/clients").json()["clients"]
    assert [c["client_id"] for c in listed] == [box.client_id]
    assert trial["context"]["meet_id"] == "provbanan"


def test_the_log_lists_the_meet_newest_first_for_a_place_or_train(running: TestClient) -> None:
    box = Tab(running, "Box Norrby", code_of(running))
    running.post(API + "/clients/assign", json={"client_id": box.client_id, "places": ["nby"]})
    box.number("101")
    events = [drift.DriftEvent.model_validate(e) for e in running.get(API + "/log").json()]
    assert [e.kind for e in events][:1] == [drift.EventKind.CLEARANCE_REQUESTED]
    assert events[-1].kind == drift.EventKind.MEET_STARTED
    by_place = running.get(API + "/log", params={"place": "asn"}).json()
    assert [e["kind"] for e in by_place] == ["clearance.requested"]
    assert running.get(API + "/log", params={"train": "102"}).json() == []
    assert running.get(API + "/log", params={"place": "asn", "number": "101"}).json() == by_place
    assert running.get(API + "/log", params={"number": "t101"}).json() == []
    assert running.get(API + "/log", params={"train": "t101"}).json() == by_place
    assert TestClient(running.app).get(API + "/log").status_code == 401


QR_SCALE = 8
QR_BORDER = 4


def _connect_pixels(url: str, content: bytes) -> NDArray[np.uint8]:
    # Compare the returned SVG exactly, then decode the very same module matrix.
    qr = segno.make(url, error="m")
    svg = io.BytesIO()
    qr.save(svg, kind="svg", scale=6, border=2, dark="#0e1114", light="#ffffff")
    assert content == svg.getvalue()
    rows = qr.matrix_iter(scale=QR_SCALE, border=QR_BORDER)
    pixels = np.array([list(row) for row in rows], np.uint8)
    image: NDArray[np.uint8] = (1 - pixels) * 255
    return image


def test_the_qr_code_opens_the_box_with_the_code(
    running: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Exercise detection on a reproducible picture, including leading zeroes.
    monkeypatch.setattr("drift.store.randbelow", lambda limit: 42)
    response = running.get(API + "/connect.svg")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("image/svg+xml")
    url = "http://testserver/box#kod=000042"
    decoded, _, _ = cv2.QRCodeDetector().detectAndDecode(_connect_pixels(url, response.content))
    assert decoded == url
    assert TestClient(running.app).get(API + "/connect.svg").status_code == 401
    assert TestClient(running.app).get(API + "/connect").status_code == 401


def test_connect_picture_is_bound_to_the_same_run(running: TestClient) -> None:
    answer = running.get(API + "/connect")
    joining = drift.Joining.model_validate(answer.json())
    marker = answer.headers["X-TrainMeet-Run"]
    assert len(marker) == 64
    path = API + "/connect.svg"
    response = running.get(path, params={"run": marker})
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-store"
    # OpenCV sometimes misses the square on a perfect grid, depending on the
    # random code. Its corners are known here. Still decode every random payload.
    image = _connect_pixels(joining.url, response.content)
    lo = QR_SCALE * QR_BORDER
    hi = image.shape[0] - lo - 1
    corners = np.array([[(lo, lo), (hi, lo), (hi, hi), (lo, hi)]], np.float32)
    decoded, _ = cv2.QRCodeDetector().decode(image, corners)
    assert decoded == f"http://testserver/box#kod={joining.code}"
    assert decoded == joining.url
    assert TestClient(running.app).get(path, params={"run": marker}).status_code == 401
    assert start_meet(running).status_code == 201
    assert running.get(path, params={"run": marker}).status_code == 409
    fresh = running.get(API + "/connect").headers["X-TrainMeet-Run"]
    assert fresh != marker
    assert running.get(path, params={"run": fresh}).status_code == 200


def test_a_new_meet_takes_the_place_of_the_old(running: TestClient) -> None:
    box = Tab(running, "Box", code_of(running))
    start_meet(running, traffic_day="wed")
    assert nu(running).traffic_day == "wed"
    assert running.get(API + "/clients").json() == [], "the new meet starts with no clients"
    gone = running.get("/api/terminal/frame", headers=box.headers)
    assert gone.status_code in {401, 404}


def test_the_meet_survives_a_restart_with_the_clock_stopped(tmp_path: Path) -> None:
    def app() -> TestClient:
        return TestClient(create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "p.db"))

    first = app()
    first.post("/api/hub/setup", json={"name": "Hubben", "pin": PIN})
    first.post(API + "/start", json={"version": 1})
    first.post(API + "/clock", json={"action": "start"})
    box = Tab(first, "Box Norrby", code_of(first))
    first.post(API + "/clients/assign", json={"client_id": box.client_id, "places": ["nby"]})
    box.number("101")
    again = app()  # A new process: the hub was restarted.
    seen = nu(again)
    assert seen.clock.running is False, "the clock never runs on by itself after a restart"
    assert [c.train_number for c in seen.clearances] == ["101"]
    assert box.frame()["lines"][0].strip().endswith("101?Ån")


def test_the_event_stream_needs_the_administrator(
    running: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(drift_api, "STREAM_SECONDS", 0)
    with running.stream("GET", API + "/events") as response:
        assert response.status_code == 200
        text: Any = "".join(response.iter_text())
    assert text.startswith(": hubben lyssnar")
    assert TestClient(running.app).get(API + "/events").status_code == 401


def test_the_administrator_changes_a_places_number(running: TestClient) -> None:
    """The telephone number during the meet (TRAFIK-06, H30): only for the dispatcher."""
    anonymous = TestClient(running.app)
    assert anonymous.get(API + "/phones").status_code == 401
    assert anonymous.post(API + "/phones", json={"place": "asn", "phone": "9"}).status_code == 401
    listed = [drift.PlacePhone.model_validate(item) for item in running.get(API + "/phones").json()]
    assert {item.place: item.phone for item in listed}["asn"] == "102"
    changed = running.post(API + "/phones", json={"place": "asn", "phone": "202"})
    assert {item["place"]: item["phone"] for item in changed.json()}["asn"] == "202"
    unknown = running.post(API + "/phones", json={"place": "lvh", "phone": "9"})
    assert (unknown.status_code, unknown.json()["detail"]) == (409, TEXT_SV[Reason.UNKNOWN_PLACE])


def test_the_administrator_makes_and_lets_go_a_drift_change(running: TestClient) -> None:
    """Driftändringar (TRAFIK-02, DRIFT-41): made from Nu, seen by everyone in Nu and in the
    package Drift goes by, and let go again."""
    anonymous = TestClient(running.app)
    cancel = {"change": {"kind": "cancel", "train": "t102"}}
    assert anonymous.post(API + "/changes", json=cancel).status_code == 401
    made = drift.DriftEvent.model_validate(running.post(API + "/changes", json=cancel).json())
    assert made.kind == drift.EventKind.CHANGE_MADE
    seen = nu(running)
    assert "102" not in {leg.train_number for leg in seen.legs}
    (listed,) = seen.changes
    assert (listed.status, listed.change.kind) == ("applied", "cancel")
    package = anonymous.get(API + "/package").json()
    assert "t102" not in {train["id"] for train in package["trains"]}
    unknown = running.post(API + "/changes", json={"change": {"kind": "cancel", "train": "t9"}})
    assert (unknown.status_code, unknown.json()["detail"]) == (409, TEXT_SV[Reason.UNKNOWN_TRAIN])
    drop = API + f"/changes/{listed.change_id}/drop"
    assert anonymous.post(drop).status_code == 401
    assert running.post(drop).status_code == 200
    assert "102" in {leg.train_number for leg in nu(running).legs}
    assert running.post(drop).status_code == 409

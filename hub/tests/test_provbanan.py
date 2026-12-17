"""Provbanan through the Hub, including the old Server's shared clearance cases."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from httpx import Response

from contracts import drift
from drift import store
from hub import provbanan
from hub.app import create_app
from hub.tests.test_station_api import API as STATION
from hub.tests.test_station_api import Client, approve
from hub.tests.test_tmbox_web import Tab, assign

API = "/api/provbanan"


def start(client: TestClient) -> dict[str, Any]:
    response = client.post(API + "/start", json={"version": 1})
    assert response.status_code == 201
    return response.json()  # type: ignore[no-any-return]


def command(
    client: TestClient,
    state: dict[str, Any],
    place: str,
    action: str,
    payload: dict[str, object],
    message_id: str | None = None,
) -> Response:
    response = client.post(
        API + "/command",
        json={
            "message_id": message_id or uuid4().hex,
            "client_id": f"box-{place}",
            "place": place,
            "context": state["context"],
            "action": action,
            "payload": payload,
        },
    )
    return cast(Response, response)


def request(
    client: TestClient,
    state: dict[str, Any],
    call: str,
    case: str,
    message_id: str | None = None,
) -> Response:
    leg = next(leg for leg in state["legs"] if leg["departure"]["id"] == call)
    return command(
        client,
        state,
        leg["departure"]["place"],
        "clearance.request",
        {"call": call, "section": leg["section"], "clearance_id": case},
        message_id,
    )


def reply(
    client: TestClient,
    state: dict[str, Any],
    case: str,
    place: str,
    approved: bool,
) -> Response:
    return command(
        client,
        state,
        place,
        "clearance.response",
        {
            "clearance_id": case,
            "approved": approved,
        },
    )


def test_each_browser_has_its_own_run_by_the_contract(tmp_path: Path) -> None:
    app = create_app(preview_db=tmp_path / "drift.sqlite3")
    a, b = TestClient(app), TestClient(app)
    assert a.get("/static/provbanan.js").status_code == 404  # the page is apps/trafikledning
    assert a.get(API).status_code == 404
    first = start(a)
    second = start(b)
    assert len({leg["train"] for leg in first["legs"]}) == 10
    assert drift.Preview.model_validate(first).context.meet_id == "provbanan"
    listed = drift.PreviewClients.model_validate(a.get(API + "/clients").json())
    assert len(listed.code) == 6 and listed.clients == []
    assert first["traffic_day"] == "mon"
    assert not first["clock"]["running"]
    assert request(a, first, "t101-nby", "norrby-1").status_code == 200
    assert b.get(API).json()["cases"] == second["cases"] == []
    assert a.get(API).headers["cache-control"] == "no-store"


def test_map_and_controls_follow_only_the_same_private_exercise(tmp_path: Path) -> None:
    app = create_app(preview_db=tmp_path / "drift.sqlite3")
    first, other = TestClient(app), TestClient(app)
    state = start(first)
    start(other)

    def on_map(data: dict[str, Any]) -> str:
        preview = drift.Preview.model_validate(data)
        picture = preview.picture
        assert picture is not None
        assert picture.meet_id == preview.context.meet_id == "provbanan"
        assert picture.traffic_day == preview.traffic_day
        assert picture.game_day == preview.context.game_day
        assert picture.clock.time == preview.clock.time
        assert picture.clock.seconds == int(preview.clock.seconds)
        assert picture.clock.running == preview.clock.running
        assert picture.run_key is None
        assert picture.run_started is None
        assert {leg.leg for leg in picture.legs} == {leg.departure.id for leg in preview.legs}
        return next(leg.state for leg in picture.legs if leg.leg == "t101-nby")

    assert on_map(state) == "planned"
    asked = request(first, state, "t101-nby", "to-asn").json()
    assert on_map(asked) == "requested"
    assert [c["clearance_id"] for c in asked["picture"]["clearances"]] == ["to-asn"]
    assert on_map(reply(first, state, "to-asn", "asn", True).json()) == "cleared"
    departed = command(first, state, "nby", "train.departed", {"call": "t101-nby"})
    assert on_map(departed.json()) == "on_the_way"
    assert on_map(first.get(API).json()) == "on_the_way"
    assert on_map(other.get(API).json()) == "planned"
    assert first.get("/api/drift/1/now").status_code == 404
    arrived = command(first, state, "asn", "train.arrived", {"call": "t101-asn"})
    assert on_map(arrived.json()) == "arrived"
    assert arrived.json()["picture"]["clearances"] == []
    # Older responses stay readable, without substituting the shared meet.
    del state["picture"]
    assert drift.Preview.model_validate(state).picture is None


def test_requested_clearance_waits_for_the_neighbour_and_arrival_releases_section(
    tmp_path: Path,
) -> None:
    client = TestClient(create_app(preview_db=tmp_path / "drift.sqlite3"))
    state = start(client)
    assert request(client, state, "t101-nby", "case-1", "same-message").status_code == 200
    before = client.get(API).json()
    assert before["cases"][0]["status"] == "waiting"
    assert request(client, state, "t101-nby", "case-1", "same-message").json() == before
    assert request(client, state, "t101-nby", "another-case").status_code == 409
    assert request(client, state, "t103-nby", "case-3").status_code == 409
    assert reply(client, state, "case-1", "nby", True).status_code == 409
    assert command(client, state, "nby", "train.departed", {"call": "t101-nby"}).status_code == 409
    assert reply(client, state, "case-1", "asn", True).json()["cases"][0]["status"] == "approved"
    departure = command(client, state, "nby", "train.departed", {"call": "t101-nby"})
    assert departure.json()["cases"][0]["departed"]
    assert (
        command(client, state, "nby", "clearance.cancel", {"clearance_id": "case-1"}).status_code
        == 409
    )
    arrival = command(client, state, "asn", "train.arrived", {"call": "t101-asn"})
    assert arrival.json()["cases"][0]["arrived"]
    assert request(client, state, "t103-nby", "case-4").status_code == 200


def test_direct_clearance_does_not_wait_for_confirmation(tmp_path: Path) -> None:
    client = TestClient(create_app(preview_db=tmp_path / "drift.sqlite3"))
    state = start(client)
    result = request(client, state, "t102-sjv", "case-direct")
    assert result.json()["cases"][0]["status"] == "approved"
    assert command(client, state, "sjv", "train.departed", {"call": "t102-sjv"}).status_code == 200
    assert command(client, state, "mla", "train.arrived", {"call": "t102-mla"}).status_code == 200


def test_denial_and_cancellation_release_the_section(tmp_path: Path) -> None:
    client = TestClient(create_app(preview_db=tmp_path / "drift.sqlite3"))
    state = start(client)
    assert request(client, state, "t101-nby", "denied").status_code == 200
    assert reply(client, state, "denied", "asn", False).json()["cases"][0]["status"] == "rejected"
    assert request(client, state, "t101-nby", "cancelled").status_code == 200
    cancelled = command(client, state, "nby", "clearance.cancel", {"clearance_id": "cancelled"})
    assert cancelled.json()["cases"][1]["status"] == "cancelled"
    assert request(client, state, "t103-nby", "available").status_code == 200


def test_two_simultaneous_requests_on_one_channel_have_one_winner(tmp_path: Path) -> None:
    client = TestClient(create_app(preview_db=tmp_path / "drift.sqlite3"))
    state = start(client)
    with ThreadPoolExecutor(2) as executor:
        first = executor.submit(request, client, state, "t101-nby", "first")
        second = executor.submit(request, client, state, "t103-nby", "second")
    assert sorted((first.result().status_code, second.result().status_code)) == [200, 409]
    assert len(client.get(API).json()["cases"]) == 1


def test_restart_restores_the_case_and_leaves_the_clock_stopped(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = datetime(2026, 11, 6, 10, tzinfo=UTC)

    def current_time() -> datetime:
        return now

    monkeypatch.setattr(store, "now_utc", current_time)
    monkeypatch.setattr(provbanan, "now_utc", current_time)
    db = tmp_path / "drift.sqlite3"
    client = TestClient(create_app(preview_db=db))
    state = start(client)
    assert client.post(API + "/clock", json={"action": "start"}).json()["clock"]["running"]
    now += timedelta(seconds=30)
    result = client.post(API + "/clock", json={"action": "speed", "speed": 2})
    assert result.json()["clock"]["time"] == "06:02"
    now += timedelta(seconds=30)
    assert request(client, state, "t101-nby", "keep", "remember-message").status_code == 200
    now += timedelta(hours=1)
    restarted = TestClient(create_app(preview_db=db), cookies=client.cookies)
    restored = restarted.get(API).json()
    assert restored["cases"][0]["status"] == "waiting"
    assert restored["clock"]["time"] == "06:03"
    assert not restored["clock"]["running"]
    assert request(restarted, state, "t101-nby", "keep", "remember-message").json() == restored
    assert reply(restarted, state, "keep", "asn", True).status_code == 200


def test_opposite_trains_can_use_the_double_track_at_the_same_time(tmp_path: Path) -> None:
    client = TestClient(create_app(preview_db=tmp_path / "drift.sqlite3"))
    state = start(client)
    assert request(client, state, "t101-nby", "west-in").status_code == 200
    assert reply(client, state, "west-in", "asn", True).status_code == 200
    assert command(client, state, "nby", "train.departed", {"call": "t101-nby"}).status_code == 200
    assert command(client, state, "asn", "train.arrived", {"call": "t101-asn"}).status_code == 200
    assert request(client, state, "t102-sjv", "east-in").status_code == 200
    assert command(client, state, "sjv", "train.departed", {"call": "t102-sjv"}).status_code == 200
    assert command(client, state, "mla", "train.arrived", {"call": "t102-mla"}).status_code == 200
    assert request(client, state, "t101-asn", "eastbound").status_code == 200
    assert request(client, state, "t102-mla", "westbound").status_code == 200


def test_a_run_lasts_exactly_one_day_even_for_connected_boxes_and_stations(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """DRIFT-37. Keep the cookie and keys past expiry to check the server too."""
    now = datetime(2026, 12, 14, 9, tzinfo=UTC)

    def clock() -> datetime:
        return now

    monkeypatch.setattr(store, "now_utc", clock)
    monkeypatch.setattr(provbanan, "now_utc", clock)
    app = create_app(preview_db=tmp_path / "drift.sqlite3")
    a, b = (TestClient(app, base_url="https://testserver") for _ in range(2))
    response = a.post(API + "/start", json={"version": 1})
    assert response.status_code == 201
    for part in ("Max-Age=86400", "HttpOnly", "Secure", "SameSite=strict", "Path=/api/provbanan"):
        assert part in response.headers["set-cookie"]
    assert b.get(API).status_code == 404
    code = a.get(API + "/clients").json()["code"]
    box = Tab(a, "Norrby", code)
    assign(a, box, "nby")
    waiting = Tab(a, "Reserv", code)
    tkl = Client(a, code, ["asn"])
    approve(a, tkl, ["asn"])
    assert tkl.poll().key
    now += timedelta(days=1, seconds=-1)
    start(b)
    assert a.get(API).status_code == 200
    before = box.frame()
    assert before["station"] == "Norrby"
    assert waiting.frame()["waiting"]
    tkl.snapshot("asn")
    now += timedelta(seconds=1)
    assert a.get(API).status_code == 404
    assert a.get(API + "/clients").status_code == 404
    assert b.get(API).status_code == 200
    assert a.post("/api/terminal/session", json={"code": code, "name": "Ny"}).status_code == 404
    for tab in (box, waiting):
        assert a.get("/api/terminal/frame", headers=tab.headers).status_code == 401
    assert a.get(STATION + "/places/asn", headers=tkl.headers).status_code == 401
    assert (
        a.post(
            "/api/terminal/keys",
            headers=box.headers,
            json={
                "command_id": "late",
                "key": "#",
                "entry_context": before["entry"]["context"],
                "view_token": before["view_token"],
                "train_number": "101",
            },
        ).status_code
        == 401
    )
    start(a)
    for client in (a, b):
        assert client.get(API + "/clients").json()["clients"] == []
    assert a.get("/api/terminal/frame", headers=box.headers).status_code == 401

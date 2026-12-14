"""DRIFT-13, DRIFT-20: one LCD must not rework every other box on each poll."""

import asyncio
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event, Lock
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from contracts import station
from drift.store import PreviewStore, StationClient
from drift.terminal import Box
from hub.tests.start import start_meet
from hub.tests.test_drift_api import API, PIN, code_of, hub, running
from hub.tests.test_planering import new_hub
from hub.tests.test_station_api import Client
from hub.tests.test_tmbox_web import Tab

__all__ = ["hub", "running"]


def test_a_burst_of_screen_refreshes_leaves_room_for_a_command(
    running: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    store: PreviewStore = running.app.state.running.store  # type: ignore[attr-defined]
    code = code_of(running)
    tab = Tab(running, "Box Norrby", code)
    reader = Client(running, code, ["nby"])
    assert running.post(
        API + "/clients/approve", json={"client_id": reader.client_id, "places": ["nby"]}
    ).is_success
    assert reader.poll().key
    body = {
        "message_id": "prov-med-bildko",
        "client_id": reader.client_id,
        "place": "nby",
        "context": reader.snapshot("nby").context.model_dump(mode="json"),
        "action": "train.lookup",
        "payload": {"train_number": "101"},
    }
    release, full, lock = Event(), Event(), Lock()
    entered = 0

    def wait() -> None:
        nonlocal entered
        with lock:
            entered += 1
            if entered >= 3:
                full.set()
        assert release.wait(10)

    frame, snapshot = store.box_frame, store.place_snapshot

    def slow_box(key: str) -> dict[str, Any]:
        wait()
        return frame(key)

    def slow_station(key: str, place: str) -> station.Snapshot:
        wait()
        return snapshot(key, place)

    monkeypatch.setattr(store, "box_frame", slow_box)
    monkeypatch.setattr(store, "place_snapshot", slow_station)

    async def dispatch() -> None:
        transport = httpx.ASGITransport(app=running.app)
        async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
            pictures = asyncio.gather(
                *(
                    client.get("/api/terminal/frame", headers=tab.headers)
                    if i % 2
                    else client.get("/api/station/1/places/nby", headers=reader.headers)
                    for i in range(44)
                )
            )
            try:
                assert await asyncio.to_thread(full.wait, 3)
                command = client.post("/api/station/1/commands", json=body, headers=reader.headers)
                result = await asyncio.wait_for(command, timeout=3)
                assert result.is_success and result.json()["status"] == "accepted"
                assert entered == 3
            finally:
                release.set()
                replies = await pictures
            assert entered == 44
            assert all(response.is_success for response in replies)

    asyncio.run(dispatch())


def test_a_waiting_box_can_read_while_the_writer_is_busy(running: TestClient) -> None:
    store: PreviewStore = running.app.state.running.store  # type: ignore[attr-defined]
    reader = Tab(running, "Box Norrby", code_of(running))
    before = reader.frame()
    assert before["waiting"]
    with ThreadPoolExecutor(max_workers=1) as pool, store._transaction():
        assert pool.submit(reader.frame).result(timeout=3) == before
    assert running.post(
        API + "/clients/assign", json={"client_id": reader.client_id, "places": ["nby"]}
    ).is_success
    assert not reader.frame().get("waiting")
    assert start_meet(running).is_success
    assert running.get("/api/terminal/frame", headers=reader.headers).status_code == 401


@pytest.mark.parametrize("assigned", [False, True])
def test_refresh_only_opens_the_requested_idle_box(
    running: TestClient, monkeypatch: pytest.MonkeyPatch, assigned: bool
) -> None:
    code = code_of(running)
    boxes = [Tab(running, f"Box {i}", code) for i in range(12)]
    first = boxes[0]
    if assigned:
        for i, place in enumerate(["nby", "asn"]):
            assert running.post(
                API + "/clients/assign", json={"client_id": boxes[i].client_id, "places": [place]}
            ).is_success
            boxes[i].frame()
    expected = first.frame()
    first.frame()
    opened: list[str] = []
    original = Box.from_json

    def counted(text: str) -> Box:
        box = original(text)
        opened.append(box.client_id)
        return box

    monkeypatch.setattr(Box, "from_json", staticmethod(counted))
    assert first.frame() == expected
    assert opened == [first.client_id]


def test_an_unassigned_box_after_reboot_still_stops_the_clock(
    running: TestClient, tmp_path: Path
) -> None:
    box = Tab(running, "Norrby", code_of(running))
    assert running.post(API + "/clock", json={"action": "start"}).is_success
    other = new_hub(tmp_path)
    assert other.post("/api/hub/login", json={"pin": PIN}).is_success
    reply = other.get("/api/terminal/frame", headers=box.headers)
    assert reply.is_success and reply.json()["waiting"]
    store: PreviewStore = other.app.state.running.store  # type: ignore[attr-defined]
    assert reply.json()["revision"] == len(store.events_after(store.current(), 0))
    assert not other.get(API + "/now").json()["clock"]["running"]


def test_each_snapshot_and_command_reads_the_client_list_only_once(
    running: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    store: PreviewStore = running.app.state.running.store  # type: ignore[attr-defined]
    reader = Client(running, code_of(running), ["nby"])
    assert running.post(
        API + "/clients/approve", json={"client_id": reader.client_id, "places": ["nby"]}
    ).is_success
    assert reader.poll().key
    opened = []
    original = store._run_clients

    def counted(db: sqlite3.Connection, run_id: str) -> dict[str, StationClient]:
        opened.append(run_id)
        return original(db, run_id)

    monkeypatch.setattr(store, "_run_clients", counted)
    run = store.current()
    reader.snapshot("nby")
    assert opened == [run]
    for status in (station.ReplyStatus.ACCEPTED, station.ReplyStatus.DUPLICATE):
        opened.clear()
        answer = reader.command(
            station.Action.TRAIN_LOOKUP, message_id="prov-101", train_number="101"
        )
        assert answer.status == status
        # The test client fetches the latest context before every command.
        assert opened == [run, run]


def test_a_client_list_can_be_reused_only_for_identical_rows(
    running: TestClient, tmp_path: Path
) -> None:
    store: PreviewStore = running.app.state.running.store  # type: ignore[attr-defined]
    reader = Client(running, code_of(running), ["nby", "asn"])
    other = new_hub(tmp_path)
    assert other.post("/api/hub/login", json={"pin": PIN}).is_success
    run = store.current()

    def listed() -> StationClient:
        with store._reading() as db:
            return store._run_clients(db, run)[reader.client_id]

    assert not listed().approved
    for place in ["nby", "asn"]:
        assert other.post(
            API + "/clients/approve", json={"client_id": reader.client_id, "places": [place]}
        ).is_success
        if place == "nby":
            assert reader.poll().key
        reader.snapshot(place)
        current = listed()
        assert current.approved and place in current.places
        assert listed() is current
    assert other.post(API + "/clients/revoke", json={"client_id": reader.client_id}).is_success
    assert not listed().approved
    assert running.get("/api/station/1/places/nby", headers=reader.headers).status_code == 401

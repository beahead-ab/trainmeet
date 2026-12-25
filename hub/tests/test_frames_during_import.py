"""DRIFT-13, DRIFT-20: one LCD must not rework every other box on each poll."""

import asyncio
import sqlite3
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from threading import Event, Lock
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from contracts import station
from drift import store as storage
from drift.engine import Drift
from drift.snapshot import snapshot as station_snapshot
from drift.store import NotApproved, PreviewStore, StationClient, UnknownBox, UnknownClient
from drift.terminal import Box
from hub.tests.start import start_meet
from hub.tests.test_drift_api import API, PIN, code_of, hub, running
from hub.tests.test_planering import new_hub
from hub.tests.test_remote_control import Remote, approve, tkl_with_catalogue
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


def test_a_picture_does_not_read_an_unchanged_roster_again(running: TestClient) -> None:
    store: PreviewStore = running.app.state.running.store  # type: ignore[attr-defined]
    run = store.current()
    reader = Client(running, code_of(running), ["nby"])
    with store._reading() as db:
        clients = store._run_clients(db, run)
    assert reader.client_id in clients
    scans = []
    with store._reading() as db:
        db.set_trace_callback(lambda sql: scans.append("FROM station_client " in sql))
        assert store._run_clients(db, run) is clients
        assert not any(scans)
        assert not store._run_clients(db, "another-run")

    # An insert from another connection and an uncommitted delete in our own transaction
    # are visible immediately, but the cached deletion must not survive the rollback.
    second = Client(running, code_of(running), ["asn"])
    with store._reading() as db:
        assert second.client_id in store._run_clients(db, run)
    with pytest.raises(RuntimeError, match="rollback"), store._transaction() as db:
        db.execute("DELETE FROM station_client WHERE client_id=?", (reader.client_id,))
        assert reader.client_id not in store._run_clients(db, run)
        raise RuntimeError("rollback")
    with store._reading() as db:
        assert reader.client_id in store._run_clients(db, run)

    with sqlite3.connect(store.path) as db:
        db.execute("DELETE FROM station_client WHERE client_id=?", (second.client_id,))
    with store._reading() as db:
        assert second.client_id not in store._run_clients(db, run)


def test_open_a_hub_without_a_roster_stamp_and_keep_the_existing_approval(
    running: TestClient,
) -> None:
    store: PreviewStore = running.app.state.running.store  # type: ignore[attr-defined]
    reader = Client(running, code_of(running), ["nby"])
    running.post(
        API + "/clients/approve", json={"client_id": reader.client_id, "places": ["nby"]}
    ).raise_for_status()
    assert reader.poll().key
    run = store.current()
    with sqlite3.connect(store.path) as db:
        db.executescript(
            "DROP TRIGGER roster_log_INSERT;"
            "DROP TRIGGER roster_log_UPDATE;"
            "DROP TRIGGER roster_log_DELETE;"
            "DROP TABLE roster_log;"
        )
    again = PreviewStore(store.path, store.package, package_key=store.package_key)
    with again._reading() as db:
        client = again._run_clients(db, run)[reader.client_id]
        assert client.approved and client.places == ("nby",)
    running.post(API + "/clients/revoke", json={"client_id": reader.client_id}).raise_for_status()
    with again._reading() as db:
        assert not again._run_clients(db, run)[reader.client_id].approved


def test_refresh_without_events_does_not_prepare_an_insert(running: TestClient) -> None:
    store: PreviewStore = running.app.state.running.store  # type: ignore[attr-defined]
    run = store.current()
    writes: list[str | None] = []

    def watch(op: int, table: str | None, *_: object) -> int:
        if op == sqlite3.SQLITE_INSERT:
            writes.append(table)
        return sqlite3.SQLITE_OK

    with store._transaction() as db:
        db.set_authorizer(watch)
        store._save(db, run, [])
        assert not writes


def test_refresh_opens_the_store_once_even_for_an_assigned_box(
    running: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    store: PreviewStore = running.app.state.running.store  # type: ignore[attr-defined]
    reader = Tab(running, "Box Norrby", code_of(running))
    running.post(
        API + "/clients/assign", json={"client_id": reader.client_id, "places": ["nby"]}
    ).raise_for_status()
    key = reader.headers["Authorization"].removeprefix("Bearer ")
    expected = store.box_frame(key)
    opened = []
    original = sqlite3.connect

    def counted(path: Path, **options: Any) -> sqlite3.Connection:
        opened.append(path)
        result: sqlite3.Connection = original(path, **options)
        return result

    monkeypatch.setattr(sqlite3, "connect", counted)
    assert store.box_frame(key) == expected
    assert opened == [store.path]


@pytest.mark.parametrize("restart", [True, False])
def test_refresh_sees_a_new_run_or_reassignment_while_waiting_for_the_writer(
    running: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, restart: bool
) -> None:
    store: PreviewStore = running.app.state.running.store  # type: ignore[attr-defined]
    reader = Tab(running, "Box Norrby", code_of(running))
    key = reader.headers["Authorization"].removeprefix("Bearer ")
    running.post(
        API + "/clients/assign", json={"client_id": reader.client_id, "places": ["nby"]}
    ).raise_for_status()
    assert store.box_frame(key)["station"] == "Norrby"
    other = new_hub(tmp_path)
    other.post("/api/hub/login", json={"pin": PIN}).raise_for_status()
    waiting, resume = Event(), Event()
    writer = store._writer

    @contextmanager
    def pause() -> Iterator[None]:
        waiting.set()
        assert resume.wait(20)
        with writer:
            yield

    monkeypatch.setattr(store, "_writer", pause())
    with ThreadPoolExecutor(max_workers=1) as pool:
        answer = pool.submit(store.box_frame, key)
        try:
            assert waiting.wait(5)
            if restart:
                start_meet(other).raise_for_status()
            else:
                other.post(
                    API + "/clients/assign",
                    json={"client_id": reader.client_id, "places": ["asn"]},
                ).raise_for_status()
        finally:
            resume.set()
        if restart:
            with pytest.raises(UnknownBox):
                answer.result(timeout=5)
        else:
            assert answer.result(timeout=5)["station"] == "Åsen"


@pytest.mark.parametrize("remote", [False, True])
def test_revision_checks_this_client_without_opening_the_whole_list(
    running: TestClient, monkeypatch: pytest.MonkeyPatch, remote: bool
) -> None:
    store: PreviewStore = running.app.state.running.store  # type: ignore[attr-defined]
    reader = (Remote if remote else Client)(running, code_of(running), ["nby"])
    approve(running, reader, ["nby"])
    key = reader.headers["Authorization"].removeprefix("Bearer ")
    run = store.current()
    contact = store.automatik(run)
    assert contact.last_contact(reader.client_id) is None
    opened = []
    original = store._run_clients

    def counted(db: sqlite3.Connection, run_id: str) -> dict[str, StationClient]:
        opened.append(run_id)
        return original(db, run_id)

    monkeypatch.setattr(store, "_run_clients", counted)
    with pytest.raises(NotApproved):
        store.place_revision(key, "asn")
    assert contact.last_contact(reader.client_id) is None
    assert store.place_revision(key, "nby") >= 0
    assert contact.last_contact(reader.client_id) is not None
    assert contact.present("nby") == ([] if remote else [reader.client_id])
    assert opened == []
    running.post(API + "/clients/revoke", json={"client_id": reader.client_id}).raise_for_status()
    with pytest.raises(UnknownClient):
        store.place_revision(key, "nby")


def test_a_station_with_exits_builds_just_one_snapshot(
    running: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    reader = tkl_with_catalogue(running, code_of(running), "mla")
    approve(running, reader, ["mla"])
    expected = reader.snapshot("mla")
    assert expected.sections and expected.remote.controllable
    seen = []
    original = station_snapshot

    def counted(drift: Drift, place: str, now: datetime) -> station.Snapshot:
        seen.append(place)
        return original(drift, place, now)

    monkeypatch.setattr(storage, "snapshot", counted)
    delivered = reader.snapshot("mla")
    assert delivered.sections == expected.sections
    assert delivered.questions == expected.questions
    assert seen == ["mla"]


def test_the_working_tkl_wins_then_the_last_approved_station_in_connection_order(
    running: TestClient,
) -> None:
    code = code_of(running)
    here = tkl_with_catalogue(running, code, "mla")
    approve(running, here, ["mla"])
    later = Client(running, code, ["mla"])
    approve(running, later, ["mla"])
    remote = Remote(running, code, ["mla"])
    approve(running, remote, ["mla"])
    waiting = tkl_with_catalogue(running, code, "mla")
    # The most recent approved TKL has no catalogue. A remote and a waiting
    # TKL are not candidates.
    assert not remote.snapshot("mla").remote.controllable
    # The older TKL takes up work. It has its own level and catalogue.
    assert here.snapshot("mla").remote.controllable
    assert remote.snapshot("mla").remote.controllable
    # The latest approved TKL for this place takes precedence once the
    # original has been revoked. Neither the remote nor the waiter counts.
    running.post(API + "/clients/revoke", json={"client_id": here.client_id}).raise_for_status()
    assert not remote.snapshot("mla").remote.controllable
    approve(running, waiting, ["mla"])
    assert remote.snapshot("mla").remote.controllable

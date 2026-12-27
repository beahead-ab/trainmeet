"""Keep a saved Provbanan across the change to Åsen's diagram (#1094)."""

from __future__ import annotations

import json
from datetime import timedelta
from importlib.resources import files
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from contracts.common import checksum
from contracts.drift import Assign
from contracts.meet import DriverLevel, MeetPackage
from contracts.reasons import Reason
from contracts.terminal import DisplaySize
from drift import store
from drift.engine import Refused, now_utc
from drift.store import MissingRun, PreviewStore, UnknownDriver
from hub import provbanan
from hub.tests.test_box_restart import app, assigned, send
from hub.tests.test_drift_api import API, code_of, nu
from hub.tests.test_driver_api import API as DRIVERS
from hub.tests.test_driver_api import CLOUD, D1, phone
from hub.tests.test_provbanan import API as PRIVATE
from hub.tests.test_provbanan import start
from hub.tests.test_remote_control import STATION, Remote, approve
from hub.tests.test_single_start import ARCHIVES, START, current, signed_in
from hub.tests.test_tmbox_web import Tab, assign


def original() -> bytes:
    """Check the entire input against the file shipped in #1024, before opening any DB."""
    data = json.loads(provbanan._fixture())
    drawing = files("drift").joinpath("provbanan_asen_1024.json")
    data["places"][1]["station"]["outside"]["overview"] = json.loads(drawing.read_bytes())
    assert checksum(data) == "91d8e1848b07611e1c8f5efd29333bccaf2ae76352b8c3832d7305276e06eb96"
    return json.dumps(data).encode()


def test_upgrade_keeps_both_phones_and_boxes_until_an_explicit_restart(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = original()
    with monkeypatch.context() as before:
        before.setattr(provbanan, "_fixture", lambda: old)
        a, b = assigned(tmp_path)
        admin = a.hub
        run, code = current(admin), code_of(admin)
        phones = [phone(admin.app, admin, name) for name in ("Prov A", "Prov B")]
        phones[0].post(DRIVERS + "/claim", json=D1).raise_for_status()
        ids = [p.get(DRIVERS + "/me").json()["driver"]["id"] for p in phones]
        a.number("101")
        pending = nu(admin).clearances
        assert len(pending) == 1
        token = b.press("*")["frame"]["view_token"]

    # A fresh app, same files. No new join, assignment, or driver login.
    upgraded = signed_in(app(tmp_path))
    a.hub = b.hub = upgraded
    returning = [TestClient(upgraded.app, client=CLOUD, cookies=p.cookies) for p in phones]
    assert current(upgraded) == run and code_of(upgraded) == code
    assert upgraded.post(START, json={"version": 1}).status_code == 412
    assert nu(upgraded).clearances == pending
    assert not nu(upgraded).clock.running
    clients = upgraded.get(API + "/clients").json()
    assert {c["client_id"]: c["places"] for c in clients} == {
        a.client_id: ["nby"],
        b.client_id: ["asn"],
    }
    assert a.frame()["station"] == "Norrby" and b.frame()["station"] == "Åsen"
    stale = send(b, {"command_id": "old", "key": "#", "view_token": token})
    assert stale["status"] == "rejected" and nu(upgraded).clearances == pending
    assert "Nby?101" in b.frame()["lines"][0]
    b.press("#")
    assert "101>Ån" in a.frame()["lines"][0]
    me = [p.get(DRIVERS + "/me").raise_for_status().json() for p in returning]
    assert [m["driver"]["id"] for m in me] == ids
    assert me[0]["service"]["service"] == D1 and me[1]["service"] is None
    assert returning[1].post(DRIVERS + "/claim", json=D1).status_code == 409
    places = upgraded.get(API + "/package").json()["places"]
    assert places[1]["station"]["outside"]["overview"]["columns"] == 43
    remote = Remote(upgraded, code, ["mla"])
    approve(upgraded, remote, ["mla"])
    seen = upgraded.get(STATION + "/overview", params={"places": "asn"}, headers=remote.headers)
    assert seen.raise_for_status().json()["places"][0]["outside"]["overview"]["columns"] == 43

    # Reopening with only the old package must still find the very same credentials.
    with monkeypatch.context() as rollback:
        rollback.setattr(provbanan, "_fixture", lambda: old)
        back = signed_in(app(tmp_path))
        a.hub = b.hub = back
        assert current(back) == run
        assert "101>Ån" in a.frame()["lines"][0] and b.frame()["station"] == "Åsen"
        for p, identity in zip(phones, ids, strict=True):
            client = TestClient(back.app, client=CLOUD, cookies=p.cookies)
            assert client.get(DRIVERS + "/me").json()["driver"]["id"] == identity

    # B14 still applies to an intentional new run. The old one remains in the archive.
    restarted = signed_in(app(tmp_path))
    assert current(restarted) == run
    assert restarted.post(START, json={"version": 1, "expected_run": run}).status_code == 201
    assert current(restarted) != run
    places = restarted.get(API + "/package").json()["places"]
    assert places[1]["station"]["outside"]["overview"]["columns"] == 24
    for tab in (a, b):
        assert restarted.get("/api/terminal/frame", headers=tab.headers).status_code == 401
    for p in phones:
        other = TestClient(restarted.app, client=CLOUD, cookies=p.cookies)
        assert other.get(DRIVERS + "/me").status_code == 401
    (saved,) = restarted.get(ARCHIVES).json()
    assert restarted.get(ARCHIVES + "/" + saved["key"]).json()["events"]


def test_known_devices_keep_their_ids_places_and_displays(tmp_path: Path) -> None:
    """The device path used by MQTT, including a reconnect in the opposite order."""
    path = tmp_path / "devices.sqlite3"
    old = json.loads(original())
    first = PreviewStore(
        path, MeetPackage.model_validate(old), package_key=checksum(old), preview=True
    )
    run = first.start()
    devices = {
        "tmbox-norrby": ("nby", "Norrby", DisplaySize()),
        "tmbox-asen": ("asn", "Åsen", DisplaySize(cols=20, rows=4)),
    }
    for device, (_, _, size) in devices.items():
        assert first.device_hello(run, device, device, size)["waiting"]
    ids = {c["name"]: c["client_id"] for c in first.clients(run)}
    for device, (place, _, _) in devices.items():
        first.assign(run, Assign(client_id=ids[device], places=[place]))

    upgraded = PreviewStore(
        path, provbanan.package(), package_key=provbanan.package_key(), preview=True
    )
    assert upgraded.current() == run
    frames = upgraded.device_frames(run, devices)
    for device in reversed(devices):
        _, name, size = devices[device]
        assert frames[device]["station"] == name
        frame = upgraded.device_hello(run, device, device, size)
        assert (frame["station"], frame["cols"], frame["rows"]) == (name, size.cols, size.rows)
    clients = upgraded.clients(run)
    assert len(clients) == len(devices)
    assert {c["name"]: c["client_id"] for c in clients} == ids
    assert all(c["kind"] == "tmbox" and c["status"] == "approved" for c in clients)


def test_private_runs_coexist_and_expire_at_the_original_time(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    old = original()
    at = now_utc()
    monkeypatch.setattr(store, "now_utc", lambda: at)
    monkeypatch.setattr(provbanan, "now_utc", lambda: at)
    with monkeypatch.context() as before:
        before.setattr(provbanan, "_fixture", lambda: old)
        first = app(tmp_path)
        start(first)
        code = first.get(PRIVATE + "/clients").json()["code"]
        box = Tab(first, "Norrby", code)
        assign(first, box, "nby")
        first.post(PRIVATE + "/clock", json={"action": "start"}).raise_for_status()

    at += timedelta(hours=2)
    second = app(tmp_path)
    assert second.get(PRIVATE).status_code == 404
    start(second)
    box.hub = TestClient(second.app, cookies=first.cookies)
    assert not box.hub.get(PRIVATE).json()["clock"]["running"]
    assert box.frame()["station"] == "Norrby"
    assert Tab(box.hub, "Reserv", code).frame()["waiting"]
    assert second.get(PRIVATE + "/clients").json()["clients"] == []
    at += timedelta(hours=22)
    assert box.hub.get(PRIVATE).status_code == 404
    assert box.hub.get("/api/terminal/frame", headers=box.headers).status_code == 401
    assert second.get(PRIVATE).status_code == 200


def test_model_keys_survive_reopening_in_both_directions(tmp_path: Path) -> None:
    path = tmp_path / "model.sqlite3"
    earlier = MeetPackage.model_validate_json(original())
    first = PreviewStore(path, earlier, automation=False)
    run = first.start()
    driver, key = first.join_driver(run, "Prov A", DriverLevel.MEDIUM)
    code = first.driver_code(run)
    with first._transaction() as db:
        db.execute("ALTER TABLE driver DROP COLUMN show_on_map")

    upgraded = PreviewStore(path, provbanan.package(), automation=False)
    assert upgraded.current() == run
    assert upgraded.state(run).package == earlier
    assert upgraded.driver_run(code) == run
    assert upgraded.events_after(run, 0) and upgraded.log(run)
    person = upgraded.driver_by_key(key)
    assert (person.id, person.run_id, person.show_on_map) == (driver.id, run, False)
    upgraded.change_driver(run, person.id, show_on_map=True)
    added, second = upgraded.join_driver(run, "Prov B", DriverLevel.EASY)

    back = PreviewStore(path, earlier, automation=False)
    assert back.current() == run and back.driver_by_key(second).id == added.id
    back.change_driver(run, driver.id, name="Prov C")
    for _ in range(2):
        again = PreviewStore(path, provbanan.package(), automation=False)
        found = again.driver_by_key(key)
        assert (found.id, found.name, found.show_on_map) == (driver.id, "Prov C", True)
        assert again.driver_by_key(second).id == added.id


def test_unrelated_package_cannot_adopt_or_erase_the_run(tmp_path: Path) -> None:
    path = tmp_path / "other.sqlite3"
    old = json.loads(original())
    first = PreviewStore(
        path, MeetPackage.model_validate(old), package_key=checksum(old), preview=True
    )
    run = first.start()
    person, key = first.join_driver(run, "Prov A", DriverLevel.EASY)
    package, compact = provbanan.package(), provbanan.package_key()
    changed = package.model_copy(update={"meet": package.meet.model_copy(update={"name": "B"})})
    edited = PreviewStore(path, package, package_key=compact, preview=True)
    assert edited.current() == run
    edited.package = changed
    for other in (
        edited,
        PreviewStore(path, package, package_key=compact),  # A published version.
        PreviewStore(path, changed, package_key=compact, preview=True),
        PreviewStore(path, package, package_key="f" * 64, preview=True),
        PreviewStore(path, package, package_key=compact, preview=True, version=2),
    ):
        with pytest.raises(MissingRun):
            other.current()
        with pytest.raises(UnknownDriver):
            other.driver_by_key(key)
        with pytest.raises(Refused) as refused:
            other.start(replace=True)
        assert refused.value.reason == Reason.STALE_MEET_CONTEXT
        assert first.current() == run and first.driver_by_key(key).id == person.id
        assert first.events_after(run, 0)

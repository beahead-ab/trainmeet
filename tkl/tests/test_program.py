"""KLAR-21 / #470. Actual TKL store, session, API and process handover, offline releases."""

from __future__ import annotations

import hashlib
import io
import sqlite3
import subprocess
import sys
import tarfile
import threading
from collections.abc import Iterator
from pathlib import Path
from unittest.mock import Mock, patch

import httpx
import pytest
from fastapi.testclient import TestClient

from contracts.pi_remote import PiRemote
from contracts.pi_stations import PiStations
from contracts.tkl import TklMode
from tkl import hemma, launcher, program
from tkl.tests.provstation import bangard
from tkl.tests.test_app import API, PIN, set_up, tkl
from tkl.tests.test_app_hub_parts import HOME, PartsHub
from tkl.tests.test_app_stallverk import with_model

OLD = "abc123abc123"
NEW = "def456def456"
CHANGE = {"build": OLD, "latest": NEW}
UPDATE = API + "/program"
CONNECT = API + "/connection"
HUB = {"address": "http://hubben.invalid"}


def test_pi_service_launches_a_separate_updater_for_each_station_and_remote(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    unit = Path(__file__).resolve().parents[2] / "deploy/pi/trainmeet-stallverk.service"
    text = unit.read_text(encoding="utf-8")
    assert "EnvironmentFile=/opt/trainmeet/current/build.env" in text
    assert "Environment=TKL_PROGRAM_UPDATE=1" in text
    plan = hemma.plan_for(
        PiStations(stations=["alfa", "beta"]), data_root=tmp_path, remote=PiRemote(area="vast")
    )
    assert plan.remote is not None
    items: list[hemma.Instance | hemma.RemoteInstance] = [*plan.instances, plan.remote]
    assert len({item.data_dir for item in items}) == 3
    for item in items:
        monkeypatch.delenv("TKL_PROGRAM_UPDATE", raising=False)
        default = hemma.argv(item)
        monkeypatch.setenv("TKL_PROGRAM_UPDATE", "1")
        managed = hemma.argv(item)
        assert managed == [sys.executable, "-m", "tkl.launcher", *default[1:]]
        assert managed[managed.index("--port") + 1] == str(item.port)


@pytest.fixture
def local(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[launcher.Station, TestClient]:
    monkeypatch.setenv("TRAINMEET_COMMIT", OLD)
    monkeypatch.setenv("TKL_LAUNCHER", "1")
    monkeypatch.setattr(program, "latest", lambda: NEW)
    station = launcher.Station(tmp_path, OLD, 8090, [])
    assert station.recover() == OLD
    hub = PartsHub()
    hub.approve(HOME)
    client = tkl(tmp_path, http=lambda: httpx.Client(transport=httpx.MockTransport(hub.handle)))
    assert client.get(UPDATE).status_code == 401
    assert set_up(client).status_code == 201
    with_model(client, bangard())
    return station, client


def test_only_the_seen_version_from_unlocked_local_settings(
    local: tuple[launcher.Station, TestClient],
) -> None:
    station, client = local
    seen = client.get(UPDATE)
    assert seen.headers["cache-control"] == "no-store"
    assert seen.json()["build"] == OLD and seen.json()["latest"] == NEW
    assert seen.json()["installation"] == "managed"
    wrong = {"Origin": "https://not-tkl.invalid"}
    assert client.post(UPDATE, json=CHANGE, headers=wrong).status_code == 403
    for key in CHANGE:
        assert client.post(UPDATE, json={**CHANGE, key: "9" * 12}).status_code == 409
        assert client.post(UPDATE, json={**CHANGE, key: "../outside"}).status_code == 422
    assert client.post(UPDATE, json={**CHANGE, "url": "file:///tmp"}).status_code == 422
    assert client.post(API + "/lock").status_code == 200
    assert client.post(UPDATE, json=CHANGE).status_code == 401
    assert program.read(station.root)["state"] == "idle"


def test_connection_and_update_exclude_each_other_even_from_an_old_tab(
    local: tuple[launcher.Station, TestClient],
) -> None:
    station, client = local
    assert client.get(UPDATE).json()["connected"] is False
    joined = client.post(CONNECT, json=HUB)
    assert joined.status_code == 200 and joined.json()["status"] == "approved", joined.text
    assert client.post(UPDATE, json=CHANGE).status_code == 409
    assert station.disconnected() is False
    assert client.delete(CONNECT).status_code == 200
    assert client.post(UPDATE, json=CHANGE).json()["state"] == "requested"
    assert client.post(UPDATE, json=CHANGE).status_code == 409
    assert client.post(CONNECT, json=HUB).status_code == 409
    assert client.post(API + "/fjarr/connection", json=HUB).status_code == 409
    assert station.disconnected()


def test_a_pending_approval_also_blocks_and_no_internet_is_needed(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("TRAINMEET_COMMIT", OLD)
    monkeypatch.setenv("TKL_LAUNCHER", "1")
    hub = PartsHub()
    client = tkl(tmp_path, http=lambda: httpx.Client(transport=httpx.MockTransport(hub.handle)))
    assert set_up(client).status_code == 201
    with_model(client, bangard())
    assert client.post(CONNECT, json=HUB).json()["status"] == "waiting"
    with patch.object(program, "latest", side_effect=AssertionError):
        assert client.get(UPDATE).json()["connected"]
        assert client.post(UPDATE, json=CHANGE).status_code == 409


@pytest.mark.parametrize("cloud", [True, False])
def test_unmanaged_and_cloud_servers_do_not_install(
    tmp_path: Path,
    cloud: bool,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("TRAINMEET_COMMIT", OLD)
    monkeypatch.setenv("TKL_LAUNCHER", "1" if cloud else "0")
    client = tkl(tmp_path, mode=TklMode.CLOUD if cloud else TklMode.LOCAL)
    assert set_up(client).status_code == 201
    with patch.object(program, "latest", return_value=NEW) as fetch:
        state = client.get(UPDATE).json()
        assert state["installation"] == ("cloud" if cloud else "manual")
        assert client.post(UPDATE, json=CHANGE).status_code == 409
        assert fetch.call_count == (0 if cloud else 1)
    assert not (tmp_path / ".program").exists()


@pytest.fixture
def child() -> Iterator[subprocess.Popen[bytes]]:
    proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
    try:
        yield proc
    finally:
        launcher.stop(proc)


def test_launcher_rechecks_the_database_before_stopping(
    local: tuple[launcher.Station, TestClient],
    child: subprocess.Popen[bytes],
) -> None:
    station, client = local
    assert client.post(UPDATE, json=CHANGE).status_code == 200

    def late_connection(build: str, where: Path) -> None:
        # Simulate another server holding a different process lock.
        hub = PartsHub()
        with patch.dict("os.environ", {"TKL_LAUNCHER": "0"}):
            second = tkl(
                station.data, http=lambda: httpx.Client(transport=httpx.MockTransport(hub.handle))
            )
            second.cookies.update(client.cookies)
            assert second.post(CONNECT, json=HUB).status_code == 200

    with patch.object(launcher, "download", late_connection):
        assert station.apply(child, program.read(station.root), threading.Event()) is child
    assert child.poll() is None
    status = client.get(UPDATE).json()
    assert status["state"] == "failed" and status["message"] == program.CONNECTED


@pytest.mark.parametrize("outcome", ["succeed", "fail", "interrupt"])
def test_failed_or_interrupted_boot_goes_back_with_station_and_pin(
    local: tuple[launcher.Station, TestClient],
    child: subprocess.Popen[bytes],
    outcome: str,
) -> None:
    station, client = local
    assert client.post(API + "/studio/version").status_code == 200
    before = client.get(API + "/studio").json()
    assert client.post(UPDATE, json=CHANGE).status_code == 200
    started: list[str] = []
    processes: list[subprocess.Popen[bytes]] = []

    def start(build: str) -> subprocess.Popen[bytes]:
        started.append(build)
        proc = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(120)"])
        processes.append(proc)
        return proc

    def check(port: int, build: str) -> bool:
        assert port == 8090 and build == NEW
        assert program.read(station.root)["state"] == "testing"
        with patch.dict("os.environ", {"TRAINMEET_COMMIT": NEW}):
            candidate = tkl(station.data)
            candidate.cookies.update(client.cookies)
            assert candidate.post(CONNECT, json=HUB).status_code == 503
            assert candidate.get("/api/version").json()["commit"] == NEW
        if outcome != "succeed":
            # A migration in a bad build must not leave the old TKL without its data.
            for name in launcher.DATABASES:
                db = sqlite3.connect(station.data / name)
                db.execute("CREATE TABLE failed_migration(n)")
                db.commit()
                db.close()
            if outcome == "interrupt":
                raise KeyboardInterrupt
            raise launcher.Failed(launcher.FAILED)
        return True

    try:
        with (
            patch.object(launcher, "download"),
            patch.object(station, "start", start),
            patch.object(launcher, "answers", check),
        ):
            try:
                station.apply(child, program.read(station.root), threading.Event())
            except KeyboardInterrupt:
                assert outcome == "interrupt"
                launcher.stop(processes[-1])
        assert child.poll() is not None
        assert started == ([NEW, OLD] if outcome == "fail" else [NEW])
        active = station.recover()
        assert active == (NEW if outcome == "succeed" else OLD)
        assert not any((station.root / name).exists() for name in launcher.DATABASES)
        assert program.read(station.root)["state"] == ("done" if outcome == "succeed" else "failed")
        for name in launcher.DATABASES:
            db = sqlite3.connect(station.data / name)
            assert not db.execute(
                "SELECT 1 FROM sqlite_master WHERE name='failed_migration'"
            ).fetchall()
            db.close()
        with patch.dict("os.environ", {"TRAINMEET_COMMIT": active}):
            restarted = tkl(station.data)
            assert restarted.get("/api/version").json()["commit"] == active
            assert restarted.post(API + "/unlock", json={"pin": PIN}).status_code == 200
            assert restarted.get(API + "/studio").json() == before
    finally:
        for proc in processes:
            launcher.stop(proc)


def test_no_install_if_checksum_or_release_changed(tmp_path: Path) -> None:
    archive = io.BytesIO()
    with tarfile.open(fileobj=archive, mode="w:gz") as packed:
        member = tarfile.TarInfo("package/BUILD")
        member.size = len(OLD)
        packed.addfile(member, io.BytesIO(OLD.encode()))
    raw = archive.getvalue()
    for checksum in ["0" * 64, hashlib.sha256(raw).hexdigest()]:
        files = [io.BytesIO(f"{checksum}  {launcher.ARCHIVE}".encode()), io.BytesIO(raw)]
        with (
            patch.object(program, "latest", return_value=NEW),
            patch.object(launcher, "urlopen", side_effect=files),
            patch.object(subprocess, "run", Mock(side_effect=AssertionError)),
            pytest.raises(launcher.Failed),
        ):
            launcher.download(NEW, tmp_path)

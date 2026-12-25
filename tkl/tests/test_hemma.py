"""The Pi starts one local TKL per station in the file (STV-40, TKL54).

Two stations share one LocoNet and get one kiosk window each. An empty list and a missing
file start nothing. A station id the file does not accept starts nothing either.
"""

from __future__ import annotations

import os
import socket
import subprocess
import sys
import threading
import time
from collections.abc import Mapping
from pathlib import Path

import httpx
import pytest

from contracts.pi_remote import PiRemote
from contracts.pi_remote import save as save_remote
from contracts.pi_stations import PiStations, save
from contracts.tkl import LoconetType
from tkl.app import from_environment
from tkl.hemma import (
    BAD_ID,
    LOCAL_HUB,
    REMOTE_PORT,
    Child,
    autostart,
    launch,
    main,
    plan_for,
    supervise,
    window_rules,
    write_layout,
)
from tkl.hub_client import find_hubs
from tkl.loconet.share import ShareMode, ShareServer, ShareStatus, TcpTransport
from tkl.loconet.transports import Transport, TransportError

PI = Path(__file__).resolve().parents[2] / "deploy" / "pi"
ROOT = Path(__file__).resolve().parents[2]


class Finished:
    def poll(self) -> int | None:
        return 0

    def wait(self, timeout: float | None = None) -> int:
        del timeout
        return 0

    def terminate(self) -> None:
        return None

    def kill(self) -> None:
        return None


def _started(
    tmp_path: Path, text: str, remote: str | None = None
) -> tuple[int, list[dict[str, str]]]:
    path = tmp_path / "stationer"
    if text is not None:
        path.write_text(text, encoding="utf-8")
    remote_path = tmp_path / "fjarr-saknas"
    if remote is not None:
        remote_path = tmp_path / "fjarr"
        remote_path.write_text(remote, encoding="utf-8")
    seen: list[dict[str, str]] = []

    def spawn(args: list[str], env: Mapping[str, str]) -> Child:
        del args
        seen.append(dict(env))
        return Finished()

    done = launch(
        path,
        data_root=tmp_path / "data",
        spawn=spawn,
        share_port=0,
        web_dir=str(tmp_path / "web"),
        remote_path=remote_path,
    )
    try:
        return done.code, seen
    finally:
        done.close()


def test_two_stations_start_on_one_loconet(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("TRAINMEET_LOCONET", raising=False)
    code, seen = _started(
        tmp_path,
        '{"stations":["alfa","beta"],"loconet":"shared"}\n',
    )
    assert code == 0
    assert [item["TKL_STATION"] for item in seen] == ["alfa", "beta"]
    assert seen[0]["TKL_DATA_DIR"] != seen[1]["TKL_DATA_DIR"]
    assert seen[0]["TKL_DATA_DIR"].endswith("/alfa")
    assert seen[1]["TKL_DATA_DIR"].endswith("/beta")
    assert seen[0]["TKL_LOCONET_SHARE"] == seen[1]["TKL_LOCONET_SHARE"]
    assert seen[0]["TKL_LOCONET_SHARE"].startswith("127.0.0.1:")
    assert seen[0]["TKL_LOCONET_STATUS"] == seen[1]["TKL_LOCONET_STATUS"]
    assert seen[0]["TKL_LOCONET_STATUS"].startswith("127.0.0.1:")
    assert seen[0]["TKL_LOCONET_STATUS"] != seen[0]["TKL_LOCONET_SHARE"]
    assert "TRAINMEET_LOCONET" not in seen[0]
    assert (tmp_path / "data" / "alfa").is_dir()
    assert (tmp_path / "data" / "beta").is_dir()
    plan = plan_for(PiStations(stations=["alfa", "beta"]), data_root=tmp_path / "data")
    assert [item.port for item in plan.instances] == [8090, 8091]
    assert [item.output for item in plan.instances] == [1, 2]
    assert plan.share and plan.loconet.value == "shared"
    text = autostart(plan)
    assert "trainmeet-stallverk alfa 8090 1 1 &" in text
    assert "trainmeet-stallverk beta 8091 2 2 &" in text
    assert "trainmeet-fjarr" not in text
    assert "trainmeet-skarm" not in text


def test_one_station_opens_loconet_itself(tmp_path: Path) -> None:
    code, seen = _started(tmp_path, '{"stations":["alfa"],"loconet":"shared"}\n')
    assert code == 0 and len(seen) == 1
    assert "TKL_LOCONET_SHARE" not in seen[0]
    assert "TKL_LOCONET_STATUS" not in seen[0]
    plan = plan_for(PiStations(stations=["alfa"]), data_root=tmp_path / "data")
    text = autostart(plan)
    assert "trainmeet-stallverk alfa 8090 1 1 &" in text
    assert "trainmeet-skarm 2 &" in text
    assert "trainmeet-skarm 1" not in text


def test_an_empty_list_starts_nothing(tmp_path: Path) -> None:
    code, seen = _started(tmp_path, '{"stations":[],"loconet":"shared"}\n')
    assert code == 0 and seen == []
    assert not (tmp_path / "data").exists()
    missing = tmp_path / "saknas"
    again = launch(
        missing,
        data_root=tmp_path / "data",
        spawn=_boom,
        share_port=0,
        remote_path=tmp_path / "fjarr-saknas",
    )
    try:
        assert again.code == 0 and again.held == []
    finally:
        again.close()


def test_a_bad_id_starts_nothing(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    code, seen = _started(tmp_path, '{"stations":["alfa reboot"],"loconet":"shared"}\n')
    assert code == 1 and seen == []
    assert BAD_ID in capsys.readouterr().err
    assert not (tmp_path / "data").exists()
    path = tmp_path / "stationer"
    assert main(["--check", str(path)]) == 1
    empty = tmp_path / "tom"
    save(empty, PiStations())
    assert main(["--check", str(empty)]) == 0
    assert main(["--check", str(tmp_path / "finns-inte")]) == 0


def test_the_layout_gives_each_station_a_screen_and_leaves_an_empty_list(
    tmp_path: Path,
) -> None:
    root = tmp_path / "root"
    kept = root / "var/lib/trainmeet-skarm/.config/labwc/autostart"
    kept.parent.mkdir(parents=True)
    kept.write_text("#!/bin/sh\n/usr/local/bin/trainmeet-skarm 1 &\n", encoding="utf-8")
    save(root / "etc/trainmeet/stationer", PiStations())
    assert write_layout(root) == 0
    assert kept.read_text(encoding="utf-8").startswith("#!/bin/sh")
    assert "stallverk" not in kept.read_text(encoding="utf-8")

    save(root / "etc/trainmeet/stationer", PiStations(stations=["alfa", "beta"]))
    (root / "etc/trainmeet/skarmar").write_text(
        "UTGANG_1=HDMI-A-1\nUTGANG_2=HDMI-A-2\n", encoding="utf-8"
    )
    assert write_layout(root) == 0
    text = kept.read_text(encoding="utf-8")
    assert "trainmeet-stallverk alfa 8090 1 1 &" in text
    assert "trainmeet-stallverk beta 8091 2 2 &" in text
    assert "trainmeet-fjarr" not in text
    rules = (kept.parent / "rc.xml").read_text(encoding="utf-8")
    assert 'identifier="trainmeet-stallverk-s1"' in rules
    assert 'identifier="trainmeet-stallverk-s2"' in rules
    assert 'output="HDMI-A-1"' in rules and 'output="HDMI-A-2"' in rules
    assert 'identifier="trainmeet-skarm-1"' in rules

    (root / "etc/trainmeet/inga-skarmar").write_text("av\n", encoding="utf-8")
    kept.write_text("orörd\n", encoding="utf-8")
    assert write_layout(root) == 0
    assert kept.read_text(encoding="utf-8") == "orörd\n"

    (root / "etc/trainmeet/inga-skarmar").unlink()
    (root / "etc/trainmeet/stationer").write_text(
        '{"stations":["nej id"],"loconet":"shared"}\n', encoding="utf-8"
    )
    assert write_layout(root) == 1
    assert kept.read_text(encoding="utf-8") == "orörd\n"


def test_a_closed_interlocking_is_started_again(tmp_path: Path) -> None:
    path = tmp_path / "stationer"
    save(path, PiStations(stations=["alfa"]))
    stop = threading.Event()
    count = 0

    def spawn(args: list[str], env: Mapping[str, str]) -> Child:
        nonlocal count
        del args, env
        count += 1
        if count >= 2:
            stop.set()
        return Finished()

    code = supervise(
        path,
        data_root=tmp_path / "data",
        spawn=spawn,
        stop=stop,
        pause=0,
        share_port=0,
    )
    assert code == 0 and count >= 2


def test_two_clients_share_one_loconet() -> None:
    server = ShareServer(0)
    address = server.start()
    one: TcpTransport | None = None
    two: TcpTransport | None = None
    try:
        one = TcpTransport(address)
        two = TcpTransport(address)
        one.write(b"\xa0\x01")
        assert _wait(one) == b"\xa0\x01"
        assert _wait(two) == b"\xa0\x01"
    finally:
        if one is not None:
            one.close()
        if two is not None:
            two.close()
        server.close()


def test_the_device_echo_is_what_both_stations_see() -> None:
    class Echo:
        label = "eko"

        def __init__(self) -> None:
            self.seen = bytearray()
            self._inbox = bytearray()

        def write(self, data: bytes) -> None:
            self.seen += data
            self._inbox += data

        def read(self, timeout: float) -> bytes:
            del timeout
            data = bytes(self._inbox)
            self._inbox.clear()
            return data

        def close(self) -> None:
            return None

    echo = Echo()
    server = ShareServer(0, echo)
    address = server.start()
    one: TcpTransport | None = None
    two: TcpTransport | None = None
    try:
        one = TcpTransport(address)
        two = TcpTransport(address)
        one.write(b"XY")
        assert _wait(one) == b"XY"
        assert _wait(two) == b"XY"
        assert bytes(echo.seen) == b"XY"
        assert one.read(0.1) == b""
    finally:
        if one is not None:
            one.close()
        if two is not None:
            two.close()
        server.close()


def test_a_missing_locobuffer_at_start_is_not_the_local_bus(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    """A named port that cannot be opened starts the stations and does not echo."""

    def boom(device: str) -> Transport:
        raise TransportError(f"{device} kan inte öppnas: finns inte.")

    monkeypatch.setattr("tkl.hemma.open_device", boom)
    monkeypatch.setenv("TRAINMEET_LOCONET", "/dev/ttyACM0")
    path = tmp_path / "stationer"
    path.write_text('{"stations":["alfa","beta"],"loconet":"shared"}\n', encoding="utf-8")
    done = launch(
        path,
        data_root=tmp_path / "data",
        spawn=_hold,
        share_port=0,
        remote_path=tmp_path / "fjarr-saknas",
    )
    one: TcpTransport | None = None
    two: TcpTransport | None = None
    try:
        assert done.code == 0 and done.server is not None and len(done.held) == 2
        assert done.held[0].env["TKL_LOCONET_STATUS"] == done.held[1].env["TKL_LOCONET_STATUS"]
        said = capsys.readouterr()
        assert "finns inte" in said.err
        assert "ekar inte lokalt" in said.out
        status = _status(done.server.status_address)
        again = _status(done.server.status_address)
        assert status.mode == again.mode == ShareMode.MISSING
        assert status.device == "/dev/ttyACM0"
        assert status.fault is not None and "ekar inte lokalt" in status.fault
        one = TcpTransport(done.server.address)
        two = TcpTransport(done.server.address)
        one.write(b"\xa0\x01")
        assert _wait(one, 0.3) == b""
        assert _wait(two, 0.3) == b""
    finally:
        if one is not None:
            one.close()
        if two is not None:
            two.close()
        done.close()


def test_a_shared_address_is_how_that_tkl_reaches_loconet(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("TKL_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("TKL_LOCONET_SHARE", "127.0.0.1:9")
    monkeypatch.setenv("TKL_MODE", "local")
    monkeypatch.delenv("TKL_CAD", raising=False)
    app = from_environment()
    service = app.state.loconet
    ports = service.ports()
    assert [port.port for port in ports if port.type == LoconetType.LOCOBUFFER] == ["gemensamt"]
    assert any(port.type == LoconetType.PRETEND for port in ports)


def test_the_kiosk_opens_the_station_and_refuses_a_bad_id(tmp_path: Path) -> None:
    script = PI / "trainmeet-stallverk"
    refused = subprocess.run(
        ["sh", str(script), "alfa reboot", "8090", "1", "1"],
        check=False,
        capture_output=True,
        text=True,
    )
    assert refused.returncode != 0 and "bindestreck" in refused.stderr

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log = tmp_path / "log"
    state = tmp_path / "curl-count"
    state.write_text("0", encoding="utf-8")
    curl = bin_dir / "curl"
    curl.write_text(
        "#!/bin/sh\n"
        f"n=$(cat {state})\n"
        "n=$((n + 1))\n"
        f"printf '%s\\n' \"$n\" > {state}\n"
        f"printf '%s\\n' \"curl $*\" >> {log}\n"
        'test "$n" -ge 2\n',
        encoding="utf-8",
    )
    browser = bin_dir / "chromium"
    browser.write_text(
        f"#!/bin/sh\nprintf '%s\\n' \"$*\" >> {log}\n",
        encoding="utf-8",
    )
    curl.chmod(0o755)
    browser.chmod(0o755)
    home = tmp_path / "home"
    env = {
        **os.environ,
        "PATH": f"{bin_dir}:/usr/bin:/bin",
        "TRAINMEET_CHROMIUM": str(browser),
        "TRAINMEET_SKARM_HOME": str(home),
        "TRAINMEET_SKARM_RETRY": "0",
        "TRAINMEET_SKARM_WATCH": "0",
        "TRAINMEET_SKARM_LAUNCHES": "1",
    }
    subprocess.run(
        ["sh", str(script), "alfa", "8090", "1", "1"],
        check=True,
        env=env,
    )
    lines = log.read_text(encoding="utf-8").splitlines()
    assert lines[0].startswith("curl ") and "http://127.0.0.1:8090/healthz" in lines[0]
    opened = [line for line in lines if "--kiosk" in line]
    # A Pi without a language of its own would show TKL in English (ST10).
    assert all("--accept-lang=sv-SE,sv" in line for line in opened)
    assert len(opened) == 1
    assert "--app=http://127.0.0.1:8090/" in opened[0]
    assert "--class=trainmeet-stallverk-s1" in opened[0]
    assert f"--user-data-dir={home}/stallverk-1" in opened[0]


def test_setup_writes_the_kiosk_only_when_stations_are_chosen(tmp_path: Path) -> None:
    root = tmp_path / "root"
    (root / "etc/trainmeet").mkdir(parents=True)
    save(root / "etc/trainmeet/stationer", PiStations())
    env = {
        **os.environ,
        "TRAINMEET_PREFIX": str(root),
        "TRAINMEET_PYTHON": sys.executable,
        "PYTHONPATH": str(ROOT),
        "PATH": "/usr/bin:/bin",
    }
    subprocess.run(
        ["sh", "-c", '. "$1" && setup_stallverk "$2"', "sh", str(PI / "stallverk.sh"), str(PI)],
        check=True,
        env=env,
    )
    assert (root / "usr/local/bin/trainmeet-stallverk").is_file()
    assert (root / "usr/local/bin/trainmeet-fjarr").is_file()
    assert (root / "etc/systemd/system/trainmeet-stallverk.service").is_file()
    assert not (root / "var/lib/trainmeet-skarm/.config/labwc/autostart").exists()

    save(root / "etc/trainmeet/stationer", PiStations(stations=["alfa", "beta"]))
    subprocess.run(
        ["sh", "-c", '. "$1" && setup_stallverk "$2"', "sh", str(PI / "stallverk.sh"), str(PI)],
        check=True,
        env=env,
    )
    text = (root / "var/lib/trainmeet-skarm/.config/labwc/autostart").read_text(encoding="utf-8")
    assert "alfa" in text and "beta" in text
    assert "trainmeet-fjarr" not in text
    assert (root / "usr/local/bin/trainmeet-fjarr").is_file()


def test_the_remote_interlocking_uses_the_same_loconet_and_the_local_hub(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("TRAINMEET_LOCONET", raising=False)
    code, seen = _started(
        tmp_path,
        '{"stations":["alfa","beta"],"loconet":"shared"}\n',
        remote='{"area":"vast"}\n',
    )
    assert code == 0
    assert [item.get("TKL_STATION") for item in seen[:2]] == ["alfa", "beta"]
    remote = seen[2]
    assert "TKL_STATION" not in remote
    assert remote["TKL_ROLE"] == "remote"
    assert remote["TKL_REMOTE_AREA"] == "vast"
    assert remote["TKL_LOCAL_HUB"] == LOCAL_HUB
    assert remote["TKL_LOCONET_SHARE"] == seen[0]["TKL_LOCONET_SHARE"]
    assert remote["TKL_LOCONET_STATUS"] == seen[0]["TKL_LOCONET_STATUS"]
    assert remote["TKL_DATA_DIR"].endswith("/.fjarr")
    assert (tmp_path / "data" / ".fjarr").is_dir()
    plan = plan_for(
        PiStations(stations=["alfa", "beta"]),
        data_root=tmp_path / "data",
        remote=PiRemote(area="vast"),
    )
    assert plan.remote is not None and plan.share
    assert plan.remote.port == REMOTE_PORT == 8190
    assert plan.remote.output == 1
    text = autostart(plan)
    assert "trainmeet-fjarr 8190 1 &" in text
    assert "trainmeet-stallverk alfa 8090 1 1 &" in text
    rules = window_rules(plan, ("HDMI-A-1", "HDMI-A-2"))
    assert 'identifier="trainmeet-fjarr"' in rules
    assert 'output="HDMI-A-1"' in rules


def test_one_station_shares_loconet_only_when_the_remote_interlocking_is_on(
    tmp_path: Path,
) -> None:
    off, seen = _started(tmp_path, '{"stations":["alfa"],"loconet":"shared"}\n')
    assert off == 0 and "TKL_LOCONET_SHARE" not in seen[0]
    on, both = _started(
        tmp_path,
        '{"stations":["alfa"],"loconet":"shared"}\n',
        remote='{"area":"vast"}\n',
    )
    assert on == 0 and len(both) == 2
    assert both[0]["TKL_LOCONET_SHARE"] == both[1]["TKL_LOCONET_SHARE"]
    assert both[1]["TKL_ROLE"] == "remote"
    plan = plan_for(
        PiStations(stations=["alfa"]),
        data_root=tmp_path / "data",
        remote=PiRemote(area="vast"),
    )
    assert plan.remote is not None and plan.remote.output == 2
    text = autostart(plan)
    assert "trainmeet-fjarr 8190 2 &" in text
    assert "trainmeet-skarm" not in text


def test_the_remote_interlocking_stays_off_without_an_area(tmp_path: Path) -> None:
    code, seen = _started(
        tmp_path,
        '{"stations":["alfa"],"loconet":"shared"}\n',
        remote='{"area":null}\n',
    )
    assert code == 0 and len(seen) == 1
    assert seen[0]["TKL_STATION"] == "alfa"
    assert "TKL_ROLE" not in seen[0]
    assert "TKL_LOCONET_SHARE" not in seen[0]
    assert not (tmp_path / "data" / ".fjarr").exists()
    alone, started = _started(tmp_path, '{"stations":[],"loconet":"shared"}\n')
    assert alone == 0 and started == []


def test_the_remote_interlocking_alone_uses_the_hub_and_no_loconet(tmp_path: Path) -> None:
    code, seen = _started(
        tmp_path,
        '{"stations":[],"loconet":"shared"}\n',
        remote='{"area":"vast"}\n',
    )
    assert code == 0 and len(seen) == 1
    assert seen[0]["TKL_REMOTE_AREA"] == "vast"
    assert seen[0]["TKL_LOCAL_HUB"] == LOCAL_HUB
    assert "TKL_LOCONET_SHARE" not in seen[0]
    plan = plan_for(PiStations(), data_root=tmp_path / "data", remote=PiRemote(area="vast"))
    assert plan.share is False and plan.remote is not None and plan.remote.output == 1
    text = autostart(plan)
    assert "trainmeet-fjarr 8190 1 &" in text
    assert "trainmeet-skarm 2 &" in text
    assert "trainmeet-stallverk" not in text


def test_a_bad_remote_area_does_not_start_the_remote_interlocking(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    code, seen = _started(
        tmp_path,
        '{"stations":["alfa","beta"],"loconet":"shared"}\n',
        remote='{"area":"nej id"}\n',
    )
    assert code == 0
    assert [item.get("TKL_STATION") for item in seen] == ["alfa", "beta"]
    assert "bindestreck" in capsys.readouterr().err
    assert not (tmp_path / "data" / ".fjarr").exists()

    broken, still = _started(
        tmp_path,
        '{"stations":["alfa"],"loconet":"shared"}\n',
        remote="inte json\n",
    )
    assert broken == 0 and [item.get("TKL_STATION") for item in still] == ["alfa"]
    assert "går inte att läsa" in capsys.readouterr().err


def test_the_layout_gives_the_remote_interlocking_its_own_window(tmp_path: Path) -> None:
    root = tmp_path / "root"
    kept = root / "var/lib/trainmeet-skarm/.config/labwc/autostart"
    kept.parent.mkdir(parents=True)
    kept.write_text("orörd\n", encoding="utf-8")
    save(root / "etc/trainmeet/stationer", PiStations())
    save_remote(root / "etc/trainmeet/fjarr", PiRemote(area="vast"))
    (root / "etc/trainmeet/skarmar").write_text(
        "UTGANG_1=HDMI-A-1\nUTGANG_2=HDMI-A-2\n", encoding="utf-8"
    )
    assert write_layout(root) == 0
    text = kept.read_text(encoding="utf-8")
    assert "trainmeet-fjarr 8190 1 &" in text
    assert "trainmeet-skarm 2 &" in text
    rules = (kept.parent / "rc.xml").read_text(encoding="utf-8")
    assert 'identifier="trainmeet-fjarr"' in rules
    assert 'output="HDMI-A-1"' in rules

    (root / "etc/trainmeet/inga-skarmar").write_text("av\n", encoding="utf-8")
    kept.write_text("orörd\n", encoding="utf-8")
    assert write_layout(root) == 0
    assert kept.read_text(encoding="utf-8") == "orörd\n"

    (root / "etc/trainmeet/inga-skarmar").unlink()
    (root / "etc/trainmeet/fjarr").write_text('{"area":"nej id"}\n', encoding="utf-8")
    assert write_layout(root) == 1
    assert kept.read_text(encoding="utf-8") == "orörd\n"


def test_a_closed_remote_interlocking_is_started_again(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    path = tmp_path / "stationer"
    save(path, PiStations())
    remote = tmp_path / "fjarr"
    save_remote(remote, PiRemote(area="vast"))
    stop = threading.Event()
    count = 0

    def spawn(args: list[str], env: Mapping[str, str]) -> Child:
        nonlocal count
        del args, env
        count += 1
        if count >= 2:
            stop.set()
        return Finished()

    code = supervise(
        path,
        data_root=tmp_path / "data",
        spawn=spawn,
        stop=stop,
        pause=0,
        share_port=0,
        remote_path=remote,
    )
    assert code == 0 and count >= 2
    assert "Fjärrställverket för vast startas om." in capsys.readouterr().out


def test_the_local_hub_is_offered_when_it_does_not_answer_yet() -> None:
    class Silent:
        def request(
            self,
            method: str,
            url: str,
            json: object = None,
            headers: dict[str, str] | None = None,
        ) -> httpx.Response:
            del method, url, json, headers
            raise httpx.ConnectError("nej")

    found = find_hubs(Silent(), lambda: [], [], ["http://127.0.0.1"])  # type: ignore[arg-type]
    assert [(hub.address, hub.nearby, hub.name) for hub in found] == [
        ("http://127.0.0.1", True, "Hubben")
    ]


def test_a_bad_local_hub_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TKL_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("TKL_LOCAL_HUB", "inte-en-adress")
    monkeypatch.delenv("TKL_CAD", raising=False)
    with pytest.raises(ValueError, match="TKL_LOCAL_HUB"):
        from_environment()


def test_the_remote_kiosk_opens_its_window_and_refuses_a_bad_port(tmp_path: Path) -> None:
    script = PI / "trainmeet-fjarr"
    refused = subprocess.run(
        ["sh", str(script), "port", "1"],
        check=False,
        capture_output=True,
        text=True,
    )
    assert refused.returncode != 0 and "tal" in refused.stderr

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log = tmp_path / "log"
    state = tmp_path / "curl-count"
    state.write_text("0", encoding="utf-8")
    curl = bin_dir / "curl"
    curl.write_text(
        "#!/bin/sh\n"
        f"n=$(cat {state})\n"
        "n=$((n + 1))\n"
        f"printf '%s\\n' \"$n\" > {state}\n"
        f"printf '%s\\n' \"curl $*\" >> {log}\n"
        'test "$n" -ge 2\n',
        encoding="utf-8",
    )
    browser = bin_dir / "chromium"
    browser.write_text(
        f"#!/bin/sh\nprintf '%s\\n' \"$*\" >> {log}\n",
        encoding="utf-8",
    )
    curl.chmod(0o755)
    browser.chmod(0o755)
    home = tmp_path / "home"
    env = {
        **os.environ,
        "PATH": f"{bin_dir}:/usr/bin:/bin",
        "TRAINMEET_CHROMIUM": str(browser),
        "TRAINMEET_SKARM_HOME": str(home),
        "TRAINMEET_SKARM_RETRY": "0",
        "TRAINMEET_SKARM_WATCH": "0",
        "TRAINMEET_SKARM_LAUNCHES": "1",
    }
    subprocess.run(["sh", str(script), "8190", "1"], check=True, env=env)
    lines = log.read_text(encoding="utf-8").splitlines()
    assert lines[0].startswith("curl ") and "http://127.0.0.1:8190/healthz" in lines[0]
    opened = [line for line in lines if "--kiosk" in line]
    # A Pi without a language of its own would show TKL in English (ST10).
    assert all("--accept-lang=sv-SE,sv" in line for line in opened)
    assert len(opened) == 1
    assert "--app=http://127.0.0.1:8190/" in opened[0]
    assert "--class=trainmeet-fjarr" in opened[0]
    assert f"--user-data-dir={home}/fjarr" in opened[0]


def _hold(args: list[str], env: Mapping[str, str]) -> Child:
    del args, env
    return Finished()


def _status(address: str) -> ShareStatus:
    host, _, port = address.rpartition(":")
    sock = socket.create_connection((host, int(port)), timeout=2)
    sock.settimeout(2)
    buf = b""
    try:
        while b"\n" not in buf:
            buf += sock.recv(1024)
    finally:
        sock.close()
    return ShareStatus.parse(buf.split(b"\n", 1)[0].decode())


def _boom(args: list[str], env: Mapping[str, str]) -> Child:
    del args, env
    raise AssertionError("inget skulle startas")


def _wait(transport: Transport, timeout: float = 2.0) -> bytes:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        got = transport.read(0.05)
        if got:
            return got
    return b""

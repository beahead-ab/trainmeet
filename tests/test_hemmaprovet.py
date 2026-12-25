"""Hemmaprovet (#77): omstarten mitt i träffen och spärren mot produktionen, utan hårdvara.

The hub runs here as a process of its own, as on the Pi, and is killed as when the power goes:
no shutdown of any kind. Then it starts again on the same files, and `efter` finds the meet as
`fore` left it."""

from __future__ import annotations

import json
import os
import signal
import socket
import subprocess
import sys
import time
from collections.abc import Iterator
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from threading import Thread
from typing import Any
from unittest.mock import patch

import pytest

from deploy import belastning, hemmaprovet
from deploy.belastning import Hub, Tally, _must, on_the_meets_network

PIN = "482915"
ROOT = Path(__file__).resolve().parents[1]


def test_only_a_hub_on_the_meets_network_or_this_computer() -> None:
    for near in (
        "http://trainmeet.local",
        "http://trainmeet.local:8080/",
        "https://trainmeet.local.:8443/",
        "http://localhost:8080",
        "http://127.0.0.1:8097",
        "http://192.168.1.20",
        "http://10.0.0.5",
        "http://172.20.0.2",
        "http://[::1]:8080",
        "http://[fe80::1]",
    ):
        assert on_the_meets_network(near), near
    for far in (
        "https://hub.trainmeet.se",
        "https://test.hub.trainmeet.app",
        "https://hub.trainmeet.app",
        "https://trainmeet.app",
        "http://51.15.20.30",
        "http://8.8.8.8",
        "http://trainmeet.local.example.com",
        "file://trainmeet.local/",
        "ftp://127.0.0.1",
        "http://name@localhost",
        "http://localhost:99999",
        "http://localhost:",
        "http://localhost:0/",
        "http://.local/",
        "http://trainmeet .local",
        "http://localhost?",
        "http://[::1",
        "http://trainmeet.local/?next=elsewhere",
        "http://localhost/#part",
        "",
    ):
        assert not on_the_meets_network(far), far


@pytest.mark.parametrize("code", [301, 302, 303, 307, 308])
def test_both_tools_stop_at_the_first_reply_when_the_pi_redirects(code: int) -> None:
    seen: list[str] = []

    class Detour(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            pass

        def do_GET(self) -> None:
            self.rfile.read(int(self.headers.get("Content-Length", "0")))
            seen.append(self.path)
            if self.path == "/elsewhere":
                self.send_response(200)
            else:
                self.send_response(code)
                self.send_header(
                    "Location",
                    "/elsewhere"
                    if code in (301, 302, 303)
                    else f"http://127.0.0.1:{server.server_port}/elsewhere",
                )
            self.end_headers()

        do_POST = do_GET

    with HTTPServer(("127.0.0.1", 0), Detour) as server:
        thread = Thread(target=server.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        try:
            client = Hub(f"http://127.0.0.1:{server.server_port}", Tally())
            with pytest.raises(SystemExit, match="omdirigering"):
                hemmaprovet.wait_for(client, 5)
            with pytest.raises(SystemExit, match="omdirigering"):
                hemmaprovet.login(client, PIN)
            response = client.call("GET", "/api/terminal/frame", kind="boxens bild")
            assert response[0] == code
            assert client.tally.errors == {f"boxens bild {code}": 1}
            assert seen == ["/healthz", "/api/hub/login", "/api/terminal/frame"]
        finally:
            server.shutdown()
            thread.join(timeout=5)


def test_a_mistyped_address_does_not_get_printed_with_its_credentials() -> None:
    with pytest.raises(SystemExit, match=r"trainmeet\.local") as stopped:
        belastning.must_be_on_the_meets_network(f"http://prov:{PIN}@localhost", "Provet")
    assert PIN not in str(stopped.value)


@pytest.mark.parametrize("main", [belastning.main, hemmaprovet.main])
def test_no_load_and_no_restart_check_against_production(main: Any) -> None:
    with pytest.raises(SystemExit) as stopped:
        main(
            ["--hub", "https://test.hub.trainmeet.app", "--pin", PIN]
            + (["efter"] if main is hemmaprovet.main else [])
        )
    said = str(stopped.value.code)
    assert "aldrig mot molnet eller produktionen" in said and "test.hub.trainmeet.app" in said
    assert PIN not in said


def test_the_guide_has_the_pi_online_before_the_phones_notice() -> None:
    """A Pi has no key to Apple's push: its notices go through the cloud hub (synk/push.py), so
    the phone's notice in C comes only once the Pi has internet again. The guide once put the
    internet back first in D, after C."""
    guide = (ROOT / "deploy" / "pi" / "HEMMAPROVET.md").read_text(encoding="utf-8")
    c = guide.index("### C.")
    d = guide.index("### D.")
    online = guide.index("Sätt i internet till Pi:n igen")
    notice = guide.index("Notisen kommer på låsskärmen")
    assert c < online < notice < d
    assert "/api/hub/push" in guide[: guide.index("## Provet")]


def test_what_must_be_the_same_after_the_restart() -> None:
    before: dict[str, Any] = {
        "run_digest": "a" * 64,
        "meet": "provbanan",
        "version": 1,
        "traffic_day": "mon",
        "game_day": 1,
        "clock": {"time": "06:10", "seconds": 22200, "running": False},
        "clearances": ["c-101"],
        "clients": [["c1", "tkl", ["nby"]], ["c2", "tmbox_app", ["asn"]]],
    }
    after = {**before, "clock": {**before["clock"]}}
    assert all(ok for ok, _ in hemmaprovet.compare(before, after))
    running = {**after, "clock": {**after["clock"], "running": True}}
    assert [line for ok, line in hemmaprovet.compare(before, running) if not ok] == [
        "Klockan går på 06:10 men ska stå still efter omstarten."
    ]
    lost = {**after, "clients": [["c1", "tkl", ["nby"]], ["c2", "tmbox_app", ["nby"]]]}
    assert [line for ok, line in hemmaprovet.compare(before, lost) if not ok] == [
        "0 godkända klienter saknas och 1 har bytt driftplats."
    ]
    other = {**after, "version": 2, "clearances": []}
    assert len([ok for ok, _ in hemmaprovet.compare(before, other) if not ok]) == 2
    # A clock that ran before stops at Drift's last event: its time and the clearances may
    # differ, and are only told.
    ran = {**before, "clock": {**before["clock"], "running": True}}
    later = {**after, "clock": {**after["clock"], "seconds": 22000}, "clearances": []}
    assert all(ok for ok, _ in hemmaprovet.compare(ran, later))
    assert not all(ok for ok, _ in hemmaprovet.compare(ran, {**later, "run_digest": "b" * 64}))


def test_stopped_clock_requires_the_same_clearance_states_too() -> None:
    saved: dict[str, Any] = {
        "run_digest": "a" * 64,
        "meet": "provbanan",
        "version": 1,
        "traffic_day": "mon",
        "game_day": 1,
        "clock": {"time": "06:10", "seconds": 22200, "running": False},
        "clearances": ["c-101", "c-102"],
        "clearance_states": {"c-101": ["waiting", False], "c-102": ["approved", False]},
        "clients": [],
    }
    assert all(ok for ok, _ in hemmaprovet.compare(saved, saved))
    for change in (
        {"c-101": ["approved", False]},
        {"c-102": ["approved", True]},
        {"c-101": ["approved", False], "c-102": ["waiting", False]},
    ):
        changed = saved | {"clearance_states": saved["clearance_states"] | change}
        errors = [line for ok, line in hemmaprovet.compare(saved, changed) if not ok]
        assert len(errors) == 1
        assert f"{len(change)} har ändrat läge" in errors[0]
        assert "c-101" not in errors[0]

    replaced = saved | {
        "clearances": ["c-101", "c-103"],
        "clearance_states": {"c-101": ["waiting", False], "c-103": ["approved", False]},
    }
    errors = [line for ok, line in hemmaprovet.compare(saved, replaced) if not ok]
    assert len(errors) == 1 and "1 saknas" in errors[0] and "1 har tillkommit" in errors[0]
    assert "finns kvar" not in errors[0]
    # An older capture knows the ids but cannot attest to their states.
    old = dict(saved)
    old.pop("clearance_states")
    checks = hemmaprovet.compare(old, saved)
    assert all(ok for ok, _ in checks)
    assert "bara id" in checks[-1][1]


def test_while_running_changes_are_shown_without_assuming_why(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    old: dict[str, Any] = {
        "run_digest": "a" * 64,
        "meet": "provbanan",
        "version": 1,
        "traffic_day": "mon",
        "game_day": 1,
        "clock": {"time": "06:10", "seconds": 22207, "running": True},
        "clearances": ["c-101"],
        "clearance_states": {"c-101": ["waiting", False]},
        "clients": [],
    }
    out = tmp_path / "före.json"
    out.write_text(json.dumps(old), encoding="utf-8")
    new = old | {
        "clock": {"time": "06:10", "seconds": 22202, "running": False},
        "clearance_states": {"c-101": ["approved", False]},
    }
    args = ["efter", "--hub", "http://localhost", "--pin", PIN, "--fil", str(out)]
    with (
        patch.object(hemmaprovet, "wait_for", return_value=0),
        patch.object(hemmaprovet, "login", return_value="test"),
        patch.object(hemmaprovet, "state", return_value=new),
    ):
        assert hemmaprovet.main(args) == 0
        message = capsys.readouterr().out
        assert "5 modellsekunder tidigare" in message
        assert "1 har ändrat läge" in message and "Logg" in message
        assert "c-101" not in message and PIN not in message
        new["clock"]["seconds"] = 22210
        assert hemmaprovet.main(args) == 0
        assert "3 modellsekunder senare" in capsys.readouterr().out
        new["run_digest"] = "b" * 64
        assert hemmaprovet.main(args) == 1
        message = capsys.readouterr().out
        assert "annan körning" in message and "ändrat läge" not in message


def test_an_old_file_does_not_count_as_a_pass(tmp_path: Path) -> None:
    saved = tmp_path / "gammal.json"
    saved.write_text('{"meet":"provbanan","version":1}', encoding="utf-8")
    assert hemmaprovet.compare({}, {}) == [(False, hemmaprovet.NO_RUN)]
    with patch.object(Hub, "call") as request, pytest.raises(SystemExit, match="fore"):
        hemmaprovet.main(["efter", "--hub", "http://localhost", "--pin", PIN, "--fil", str(saved)])
    request.assert_not_called()


def test_both_reads_must_describe_one_known_run() -> None:
    hub = Hub("http://localhost", Tally())
    replies = [(200, {"run_key": "a" * 64}), (200, []), (200, {"run_key": "b" * 64})]
    with patch.object(hub, "call", side_effect=replies), pytest.raises(SystemExit, match="byttes"):
        hemmaprovet.state(hub, "test")
    with (
        patch.object(hub, "call", return_value=(200, {})),
        pytest.raises(SystemExit, match="version"),
    ):
        hemmaprovet.state(hub, "test")


def free_port() -> int:
    with socket.socket() as found:
        found.bind(("127.0.0.1", 0))
        return int(found.getsockname()[1])


@contextmanager
def pi_hub(data: Path, port: int) -> Iterator[subprocess.Popen[bytes]]:
    """The hub as on the Pi (deploy/pi/hub.env), without Mosquitto."""
    env = {
        **os.environ,
        "TRAINMEET_PREVIEW_DB": str(data / "provbanan.sqlite3"),
        "TRAINMEET_HUB_NAME": "Pi:n",
        "TRAINMEET_TMBOX_ANNOUNCE": "0",
        "PYTHONUNBUFFERED": "1",
    }
    env.pop("TRAINMEET_MQTT_HOST", None)
    log = (data / "hubb.log").open("ab")
    process = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "hub.app:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
        ],
        cwd=ROOT,
        env=env,
        stdout=log,
        stderr=log,
    )
    try:
        hub = Hub(f"http://127.0.0.1:{port}", Tally())
        hemmaprovet.wait_for(hub, 60)
        yield process
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=10)
        log.close()


def power_cut(process: subprocess.Popen[bytes]) -> None:
    """As when the plug is pulled: SIGKILL, nothing gets to finish."""
    process.send_signal(signal.SIGKILL)
    process.wait(timeout=10)


def command(hub: Hub, key: str, client: str, place: str, action: str, **payload: Any) -> None:
    snapshot = _must(hub.call("GET", f"/api/station/1/places/{place}", key=key), "Bilden")
    sent = {
        "message_id": f"{action}-{place}",
        "client_id": client,
        "place": place,
        "context": snapshot["context"],
        "action": action,
        "payload": payload,
    }
    reply = _must(hub.call("POST", "/api/station/1/commands", sent, key), action)
    assert reply["status"] == "accepted", reply


def test_a_new_run_of_the_same_version_is_not_a_restored_run(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    port = free_port()
    address = f"http://127.0.0.1:{port}"
    saved = tmp_path / "omstart.json"
    args = ["--hub", address, "--pin", PIN, "--fil", str(saved)]
    hub = Hub(address, Tally())
    with pi_hub(tmp_path, port):
        _must(hub.call("POST", "/api/hub/setup", {"name": "Pi:n", "pin": PIN}), "Hubben")
        admin = hemmaprovet.login(hub, PIN)
        _must(hub.call("POST", "/api/drift/1/start", {"version": 1}, admin), "Träffen")
        for moving in (False, True):
            if moving:
                _must(hub.call("POST", "/api/drift/1/clock", {"action": "start"}, admin), "Start")
            assert hemmaprovet.main(["fore", *args]) == 0
            previous = _must(hub.call("GET", "/api/drift/1/now"), "Nu")["run_key"]
            text = saved.read_text(encoding="utf-8")
            assert previous not in text and admin not in text
            before = json.loads(text)
            assert before["clock"]["running"] is moving
            start = {"version": 1, "expected_run": previous}
            _must(hub.call("POST", "/api/drift/1/start", start, admin), "Börja om")
            after = hemmaprovet.state(hub, admin)
            assert before["meet"] == after["meet"] and before["version"] == after["version"]
            assert not after["clock"]["running"]
            assert hemmaprovet.main(["efter", *args]) == 1
            output = capsys.readouterr().out
            assert "✗" in output and "annan körning" in output
            assert previous not in output and "Träffen står kvar" not in output


def test_the_meet_stands_after_a_power_cut_in_the_middle(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    port = free_port()
    address = f"http://127.0.0.1:{port}"
    saved = tmp_path / "omstart.json"
    hub = Hub(address, Tally())
    with pi_hub(tmp_path, port) as first:
        _must(hub.call("POST", "/api/hub/setup", {"name": "Pi:n", "pin": PIN}), "Hubben")
        admin = hemmaprovet.login(hub, PIN)
        _must(hub.call("POST", "/api/drift/1/start", {"version": 1}, admin), "Träffen")
        code = _must(hub.call("GET", "/api/drift/1/connect", key=admin), "Koden")["code"]
        [tkl] = belastning.station_clients(hub, admin, code, ["nby"], 1, "tkl", "TKL")
        [phone] = belastning.station_clients(hub, admin, code, ["asn"], 1, "tmbox_app", "Telefon")
        request = {"call": "t101-nby", "section": "s-nby-asn", "clearance_id": "c-101"}
        command(hub, tkl.key, tkl.client_id, "nby", "clearance.request", **request)
        _must(hub.call("POST", "/api/drift/1/clock", {"action": "start"}, admin), "Klockan")
        time.sleep(1.5)
        assert hemmaprovet.main(["fore", "--hub", address, "--pin", PIN, "--fil", str(saved)]) == 0
        power_cut(first)
    with pi_hub(tmp_path, port) as second:
        assert hemmaprovet.main(["efter", "--hub", address, "--pin", PIN, "--fil", str(saved)]) == 0
        said = capsys.readouterr().out
        assert "✗" not in said and "✓ Klockan står still" in said, said
        assert "✓ Samma körning som före omstarten." in said
        assert "✓ Alla 2 godkända klienter finns kvar med sina driftplatser." in said
        assert "Träffen står kvar efter omstarten." in said and PIN not in said
        # The phone comes back by itself: its key is good after the restart.
        seen = hub.call("GET", f"/api/station/1/places/{phone.place}", key=phone.key)
        assert seen[0] == 200 and "c-101" in str(seen[1])
        observed = next(c for c in seen[1]["clearances"] if c["clearance_id"] == "c-101")
        # Again with the clock stopped: then the time and the clearance stand exactly.
        assert hemmaprovet.main(["fore", "--hub", address, "--pin", PIN, "--fil", str(saved)]) == 0
        power_cut(second)
    with pi_hub(tmp_path, port):
        assert hemmaprovet.main(["efter", "--hub", address, "--pin", PIN, "--fil", str(saved)]) == 0
        said = capsys.readouterr().out
        assert "✓ Samma klockslag som före omstarten" in said, said
        assert "✓ Samma körning som före omstarten." in said
        assert "✓ Alla öppna klareringar finns kvar (1)." in said
    assert json.loads(saved.read_text(encoding="utf-8"))["clearance_states"] == {
        "c-101": [observed["status"], observed["departed"]]
    }
    assert phone.key not in saved.read_text(encoding="utf-8")

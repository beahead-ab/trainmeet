"""Pi:ns två HDMI-utgångar (S4, SKARM-10, SKARM-14): each output joins the hub's meet as its
own screen and waits under Väntar, and the installation can add labwc and Chromium in kiosk
mode, one browser per output, as the old Server did."""

from __future__ import annotations

import os
import signal
import subprocess
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from contracts import drift, screen
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.tests.start import start_meet

PIN = "482915"
API = "/api/drift/1"
PI = Path(__file__).resolve().parents[2] / "deploy" / "pi"
ON_THE_PI = ("127.0.0.1", 9)


@pytest.fixture
def hub(tmp_path: Path) -> TestClient:
    client = TestClient(create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "prov.db"))
    assert client.post("/api/hub/setup", json={"name": "Pi:n", "pin": PIN}).status_code == 201
    assert client.post(API + "/start", json={"version": 1}).status_code == 201
    return client


def on_the_pi(hub: TestClient) -> TestClient:
    return TestClient(hub.app, client=ON_THE_PI)


def test_the_two_outputs_are_two_screens_under_vantar(hub: TestClient) -> None:
    """SKARM-14: HDMI 1 and 2 join on the Pi, wait, and keep a view when the browser restarts."""
    local = on_the_pi(hub)
    far = TestClient(hub.app, client=("192.168.1.20", 9))
    assert far.post("/api/screen/output", json={"output": 1}).status_code == 403
    proxied = local.post(
        "/api/screen/output",
        json={"output": 1},
        headers={"X-Forwarded-For": "203.0.113.7"},
    )
    assert proxied.status_code == 403
    cross = local.post(
        "/api/screen/output", json={"output": 1}, headers={"Sec-Fetch-Site": "cross-site"}
    )
    assert cross.status_code == 403
    assert local.post("/api/screen/output", json={"output": 3}).status_code == 422

    first = local.post(
        "/api/screen/output", json={"output": 1}, headers={"Sec-Fetch-Site": "same-origin"}
    )
    second = local.post("/api/screen/output", json={"output": 2})
    assert first.status_code == 201 and second.status_code == 201, (first.text, second.text)
    one = screen.ScreenSession.model_validate(first.json())
    two = screen.ScreenSession.model_validate(second.json())
    assert (one.client_id, two.client_id) == ("screen-utgang-1", "screen-utgang-2")
    listed = {
        row["client_id"]: drift.Client.model_validate(row)
        for row in hub.get(API + "/clients").json()
    }
    shown = listed[one.client_id]
    assert (shown.kind, shown.status, shown.name) == ("screen", "waiting", "Pi:ns skärm 1")
    other = listed[two.client_id]
    assert (other.status, other.name) == ("waiting", "Pi:ns skärm 2")

    given = hub.post(API + "/clients/view", json={"client_id": one.client_id, "view": "clock"})
    assert given.status_code == 200
    again = screen.ScreenSession.model_validate(
        local.post("/api/screen/output", json={"output": 1}).json()
    )
    assert again.client_id == one.client_id and again.session_key != one.session_key
    picture = local.get(
        "/api/screen/picture", headers={"Authorization": "Bearer " + again.session_key}
    )
    assert picture.status_code == 200 and picture.json()["view"] == "clock"
    assert picture.json()["name"] == "Pi:ns skärm 1"
    old = local.get("/api/screen/picture", headers={"Authorization": "Bearer " + one.session_key})
    assert old.status_code == 401, "the key from before the restart is done"


@pytest.mark.parametrize(
    ("origin", "name", "expected"),
    [
        ("http://127.0.0.1", "klubb-pi", "http://klubb-pi.local/"),
        ("http://localhost:8123", "Klubb-Pi.local", "http://klubb-pi.local:8123/"),
        ("http://[::1]", "sal-2", "http://sal-2.local/"),
        ("http://192.168.4.22", "annan", "http://192.168.4.22/"),
        ("http://sal.local", "klubb-pi", "http://sal.local/"),
        ("http://127.0.0.1", "fel/namn", "http://127.0.0.1/"),
        ("http://127.0.0.1", "localhost", "http://127.0.0.1/"),
    ],
)
def test_clock_link_is_for_the_visitors_phone(
    hub: TestClient, monkeypatch: pytest.MonkeyPatch, origin: str, name: str, expected: str
) -> None:
    """The kiosk opens loopback. A phone scanning its clock must reach the Pi instead (#896)."""
    monkeypatch.setattr("socket.gethostname", lambda: name)
    local = TestClient(hub.app, base_url=origin, client=ON_THE_PI)
    session = screen.ScreenSession.model_validate(
        local.post("/api/screen/output", json={"output": 1}).json()
    )
    headers = {"Authorization": "Bearer " + session.session_key}
    for view in ("clock", "clock_digital"):
        assert hub.post(
            API + "/clients/view", json={"client_id": session.client_id, "view": view}
        ).is_success
        share = local.get("/api/screen/picture", headers=headers).json()["share"]
        assert share == {"link": expected, "wifi": False}


def test_clock_link_keeps_the_host_off_the_pi(
    hub: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A proxy or another machine cannot learn the computer's name through a Host header."""
    local = on_the_pi(hub)
    session = screen.ScreenSession.model_validate(
        local.post("/api/screen/output", json={"output": 1}).json()
    )
    assert hub.post(
        API + "/clients/view", json={"client_id": session.client_id, "view": "clock"}
    ).is_success
    monkeypatch.setattr("socket.gethostname", lambda: "klubb-pi")
    headers = {"Authorization": "Bearer " + session.session_key}
    far = TestClient(hub.app, base_url="http://localhost", client=("192.168.4.30", 9))
    assert (
        far.get("/api/screen/picture", headers=headers).json()["share"]["link"]
        == "http://localhost/"
    )
    for extra, scheme in (
        ({"x-forwarded-for": "192.0.2.20"}, "http"),
        ({"x-forwarded-proto": "https"}, "https"),
        ({"sec-fetch-site": "cross-site"}, "http"),
    ):
        proxy = {**headers, "host": "localhost", **extra}
        assert local.get("/api/screen/picture", headers=proxy).json()["share"] == {
            "link": f"{scheme}://localhost/",
            "wifi": False,
        }


def test_an_output_waits_until_a_meet_runs_and_a_new_meet_starts_it_again(
    tmp_path: Path,
) -> None:
    hub = TestClient(create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "prov.db"))
    assert hub.post("/api/hub/setup", json={"name": "Pi:n", "pin": PIN}).status_code == 201
    local = on_the_pi(hub)
    early = local.post("/api/screen/output", json={"output": 1})
    assert early.status_code == 404 and "träff" in early.json()["detail"]
    assert hub.post(API + "/start", json={"version": 1}).status_code == 201
    first = screen.ScreenSession.model_validate(
        local.post("/api/screen/output", json={"output": 1}).json()
    )
    assert (
        hub.post(
            API + "/clients/view", json={"client_id": first.client_id, "view": "tracks"}
        ).status_code
        == 200
    )
    assert start_meet(hub).status_code == 201
    gone = local.get(
        "/api/screen/picture", headers={"Authorization": "Bearer " + first.session_key}
    )
    assert gone.status_code == 401
    again = screen.ScreenSession.model_validate(
        local.post("/api/screen/output", json={"output": 1}).json()
    )
    assert again.client_id == "screen-utgang-1"
    waiting = local.get(
        "/api/screen/picture", headers={"Authorization": "Bearer " + again.session_key}
    )
    assert waiting.json()["view"] is None and waiting.json()["name"] == "Pi:ns skärm 1"


# --- The installation's choice ----------------------------------------------------------------


def test_the_screens_are_on_unless_someone_turns_them_off() -> None:
    """The install turns the screens on. --inga-skarmar is remembered, so an update stays off."""
    script = (PI / "install.sh").read_text(encoding="utf-8")
    for name in ("install.sh", "skarmar.sh", "trainmeet-skarm"):
        subprocess.run(["sh", "-n", str(PI / name)], check=True)
    assert "--skarmar" in script and "--inga-skarmar" in script
    assert "skarmar.sh" in script
    assert "[ ! -f /etc/trainmeet/inga-skarmar ]" in script
    assert script.index('"$INGA_SKARMAR" = true') < script.index("setup_screens")
    wanted = script.split('WANTED="', 1)[1].split('"', 1)[0]
    assert "labwc" not in wanted and "chromium" not in wanted


def _setup(root: Path) -> subprocess.CompletedProcess[str]:
    env = {**os.environ, "TRAINMEET_PREFIX": str(root), "PATH": "/usr/bin:/bin"}
    return subprocess.run(
        ["sh", "-c", '. "$1" && setup_screens "$2"', "sh", str(PI / "skarmar.sh"), str(PI)],
        check=False,
        env=env,
        capture_output=True,
        text=True,
    )


def test_the_choice_adds_labwc_and_a_browser_per_output(tmp_path: Path) -> None:
    root = tmp_path / "root"
    done = _setup(root)
    assert done.returncode == 0, done.stderr
    asked = (root / "packages").read_text(encoding="utf-8")
    assert "labwc chromium" in asked and "user trainmeet-skarm" in asked
    home = root / "var/lib/trainmeet-skarm"
    autostart = (home / ".config/labwc/autostart").read_text(encoding="utf-8")
    assert "/usr/local/bin/trainmeet-skarm 1" in autostart
    assert "/usr/local/bin/trainmeet-skarm 2" in autostart
    rules = (home / ".config/labwc/rc.xml").read_text(encoding="utf-8")
    assert 'output="HDMI-A-1"' in rules and 'output="HDMI-A-2"' in rules
    assert "trainmeet-skarm-1" in rules and "Pi:ns skärm 2" in rules
    getty = (root / "etc/systemd/system/getty@tty1.service.d/trainmeet-skarm.conf").read_text(
        encoding="utf-8"
    )
    assert "--autologin trainmeet-skarm" in getty
    assert "exec labwc" in (home / ".profile").read_text(encoding="utf-8")
    copied = root / "usr/local/bin/trainmeet-skarm"
    assert copied.stat().st_mode & 0o111
    assert "utgang=" in copied.read_text(encoding="utf-8")
    assert "UTGANG_1=HDMI-A-1" in (root / "etc/trainmeet/skarmar").read_text(encoding="utf-8")

    # A name changed in the file stays, and is what labwc uses.
    (root / "etc/trainmeet/skarmar").write_text(
        "UTGANG_1=HDMI-A-2\nUTGANG_2=HDMI-A-1\n", encoding="utf-8"
    )
    assert _setup(root).returncode == 0
    rules = (home / ".config/labwc/rc.xml").read_text(encoding="utf-8")
    first = rules.split("trainmeet-skarm-1", 1)[1].split('output="', 1)[1]
    assert first.startswith("HDMI-A-2")


def test_a_bad_output_name_is_refused_and_turning_screens_off_stops_them(tmp_path: Path) -> None:
    root = tmp_path / "root"
    (root / "etc/trainmeet").mkdir(parents=True)
    (root / "etc/trainmeet/skarmar").write_text(
        "UTGANG_1=HDMI-A-1;reboot\nUTGANG_2=HDMI-A-2\n", encoding="utf-8"
    )
    refused = _setup(root)
    assert refused.returncode != 0 and "bindestreck" in refused.stderr
    assert not (root / "usr/local/bin/trainmeet-skarm").exists()

    (root / "etc/trainmeet/skarmar").unlink()
    assert _setup(root).returncode == 0
    env = {**os.environ, "TRAINMEET_PREFIX": str(root), "PATH": "/usr/bin:/bin"}
    subprocess.run(
        ["sh", "-c", '. "$1" && remove_screens', "sh", str(PI / "skarmar.sh")],
        check=True,
        env=env,
    )
    assert not (root / "etc/trainmeet/skarmar").exists()
    assert (root / "etc/trainmeet/inga-skarmar").is_file()
    home = root / "var/lib/trainmeet-skarm"
    assert not (home / ".config/labwc/autostart").exists()
    assert "av" in (home / ".profile").read_text(encoding="utf-8")
    # Turning them on again forgets the off switch.
    assert _setup(root).returncode == 0
    assert not (root / "etc/trainmeet/inga-skarmar").exists()
    assert (root / "etc/trainmeet/skarmar").is_file()


def test_the_kiosk_waits_for_the_hub_opens_both_outputs_and_restarts(tmp_path: Path) -> None:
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
        f"printf '%s\\n' curl >> {log}\n"
        'test "$n" -ge 3\n',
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
        "TRAINMEET_SKARM_LAUNCHES": "2",
        "TRAINMEET_HUB": "http://127.0.0.1",
    }
    subprocess.run(["sh", str(PI / "trainmeet-skarm"), "1"], check=True, env=env)
    lines = log.read_text(encoding="utf-8").splitlines()
    assert lines[:3] == ["curl", "curl", "curl"], "the browser waits until the hub answers"
    opened = [line for line in lines if "--kiosk" in line]
    # A Pi without a language of its own would show the screens in English (ST10).
    assert all("--accept-lang=sv-SE,sv" in line for line in opened)
    assert len(opened) == 2, "a closed browser is started again"
    assert "--app=http://127.0.0.1/skarm?utgang=1" in opened[0]
    assert "--class=trainmeet-skarm-1" in opened[0]
    assert f"--user-data-dir={home}/skarm-1" in opened[0]
    assert "--ozone-platform=wayland" in opened[0]

    env["TRAINMEET_SKARM_LAUNCHES"] = "1"
    log.write_text("", encoding="utf-8")
    subprocess.run(["sh", str(PI / "trainmeet-skarm"), "2"], check=True, env=env)
    second = log.read_text(encoding="utf-8")
    assert "--app=http://127.0.0.1/skarm?utgang=2" in second
    assert "--class=trainmeet-skarm-2" in second
    other = subprocess.run(
        ["sh", str(PI / "trainmeet-skarm"), "3"], check=False, capture_output=True
    )
    assert other.returncode != 0


def test_a_second_start_on_the_same_output_leaves_the_browser(tmp_path: Path) -> None:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    log = tmp_path / "log"
    (bin_dir / "curl").write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    (bin_dir / "chromium").write_text(
        f"#!/bin/sh\nprintf '%s\\n' started >> {log}\nsleep 30\n",
        encoding="utf-8",
    )
    (bin_dir / "curl").chmod(0o755)
    (bin_dir / "chromium").chmod(0o755)
    env = {
        **os.environ,
        "PATH": f"{bin_dir}:/usr/bin:/bin",
        "TRAINMEET_CHROMIUM": str(bin_dir / "chromium"),
        "TRAINMEET_SKARM_HOME": str(tmp_path / "home"),
        "TRAINMEET_SKARM_RETRY": "0",
        "TRAINMEET_SKARM_WATCH": "1",
    }
    first = subprocess.Popen(
        ["sh", str(PI / "trainmeet-skarm"), "1"],
        env=env,
        start_new_session=True,
    )
    try:
        for _ in range(50):
            if log.exists() and "started" in log.read_text(encoding="utf-8"):
                break
            time.sleep(0.05)
        else:
            raise AssertionError("the first browser did not start")
        second = subprocess.run(
            ["sh", str(PI / "trainmeet-skarm"), "1"],
            check=False,
            env=env,
            timeout=5,
        )
        assert second.returncode == 0
        assert log.read_text(encoding="utf-8").count("started") == 1
    finally:
        os.killpg(first.pid, signal.SIGTERM)
        first.wait(timeout=5)

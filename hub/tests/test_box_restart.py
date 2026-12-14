"""A process restart recovers the case, never unfinished input (DRIFT-23, H34, BOX-11)."""

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from drift.terminal import Box
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.tests.test_drift_api import API, PIN, code_of, nu
from hub.tests.test_tmbox_terminal import Lab
from hub.tests.test_tmbox_web import Tab


def app(path: Path) -> TestClient:
    return TestClient(create_app(BuildInfo(version="0.1.0"), preview_db=path / "preview.db"))


def assigned(path: Path) -> tuple[Tab, Tab]:
    hub = app(path)
    hub.post("/api/hub/setup", json={"name": "Övning", "pin": PIN}).raise_for_status()
    hub.post(API + "/start", json={"version": 1}).raise_for_status()
    code = code_of(hub)
    a, b = Tab(hub, "A", code), Tab(hub, "B", code)
    for box, place in [(a, "nby"), (b, "asn")]:
        hub.post(
            API + "/clients/assign", json={"client_id": box.client_id, "places": [place]}
        ).raise_for_status()
        box.frame()
    return a, b


def send(tab: Tab, body: dict[str, Any]) -> dict[str, Any]:
    r = tab.hub.post("/api/terminal/keys", headers=tab.headers, json=body)
    r.raise_for_status()
    result: dict[str, Any] = r.json()
    return result


@pytest.mark.parametrize("recipient", [False, True])
def test_a_confirmation_in_transit_cannot_cancel_or_refuse_after_restart(
    tmp_path: Path, recipient: bool
) -> None:
    a, b = assigned(tmp_path)
    a.number("101")
    box = b if recipient else a
    before = box.press("*")["frame"]
    assert before["lines"][0].strip() == ("NEKA 101?" if recipient else "ÅTER 101?")
    cases = nu(a.hub).clearances
    assert len(cases) == 1
    # The clock was already stopped. There is no clock event to invalidate this key.
    a.hub = b.hub = app(tmp_path)
    stale = send(box, {"command_id": "sent-before", "key": "#", "view_token": before["view_token"]})
    assert stale["status"] == "rejected"
    assert nu(a.hub).clearances == cases
    assert "101?Ån" in a.frame()["lines"][0]
    assert "Nby?101" in b.frame()["lines"][0]
    # The receiver can still accept the very same request.
    b.press("#")
    assert "101>Ån" in a.frame()["lines"][0]


@pytest.mark.parametrize("running", [False, True])
def test_a_number_begun_before_restart_needs_to_be_entered_again(
    tmp_path: Path, running: bool
) -> None:
    a, b = assigned(tmp_path)
    if running:
        a.hub.post(API + "/clock", json={"action": "start"}).raise_for_status()
    entry = a.frame()["entry"]["context"]
    a.hub = b.hub = app(tmp_path)
    fresh = a.frame()
    assert not nu(a.hub).clock.running
    # A new frame with the old entry must not make a request on the operator's behalf.
    stale = send(
        a,
        {
            "command_id": "old-entry",
            "key": "#",
            "view_token": fresh["view_token"],
            "entry_context": entry,
            "train_number": "101",
        },
    )
    assert stale["status"] == "rejected"
    assert not nu(a.hub).clearances
    assert entry != fresh["entry"]["context"]
    a.number("101")
    assert len(nu(a.hub).clearances) == 1
    assert "Nby?101" in b.frame()["lines"][0]


def test_an_ack_lost_at_restart_is_still_idempotent(tmp_path: Path) -> None:
    a, b = assigned(tmp_path)
    view = a.frame()
    command = {
        "command_id": "lost-ack",
        "key": "#",
        "view_token": view["view_token"],
        "entry_context": view["entry"]["context"],
        "train_number": "101",
    }
    assert send(a, command)["status"] == "accepted"
    cases = nu(a.hub).clearances
    assert len(cases) == 1
    a.hub = b.hub = app(tmp_path)
    assert send(a, command)["status"] == "duplicate"
    assert send(a, {**command, "train_number": "103"})["status"] == "rejected"
    assert nu(a.hub).clearances == cases
    assert "Nby?101" in b.frame()["lines"][0]


def test_a_shared_box_returns_to_the_current_place_with_the_same_question(tmp_path: Path) -> None:
    a, b = assigned(tmp_path)
    a.hub.post(
        API + "/clients/assign",
        json={"client_id": b.client_id, "places": ["sjv", "asn"], "language": "de", "side": "left"},
    ).raise_for_status()
    assert b.frame()["station"] == "Sjövik"
    a.number("101")
    request = b.press("A")["frame"]
    assert request["station"] == "Åsen"
    before = b.press("*")["frame"]
    a.hub = b.hub = app(tmp_path)
    # A different client's poll must not leave the second box on the confirmation.
    a.frame()
    again = b.frame()
    assert again["station"] == "Åsen" and again["language"] == "de"
    assert again["attention"] == request["attention"]
    assert again["lines"] == request["lines"]
    assert again["entry"]["context"] != before["entry"]["context"]
    assert b.frame()["view_token"] == again["view_token"]
    b.press("B")
    assert b.press("C")["frame"]["station"] == "Sjövik"
    assert b.frame()["requests"]["count"] == 1


def test_track_choice_expires_but_the_train_and_receipt_survive() -> None:
    lab = Lab()
    lab.departure()
    lab.accept("asn", "B")
    before = lab.accept("asn", "D")["frame"]
    assert "SPÅR 2" in before["lines"][0]
    lab.view().restart()
    assert "Nby▶101" in lab.lines("asn")[0]
    assert lab.send("asn", "#", view_token=before["view_token"])["status"] == "rejected"
    assert lab.kinds()[-1] == "train.departed"
    lab.lookup("101", "asn")
    lab.accept("asn", "#")
    assert lab.drift.tracks["t101-nby"] == "1"
    lab.view().restart()
    assert "101 MOTTAGET" in lab.lines("nby")[0]
    lab.wait(6)
    assert "101 MOTTAGET" not in lab.lines("nby")[0]


@pytest.mark.parametrize("automatic", [True, False])
def test_restart_cannot_give_the_station_to_or_take_it_from_automation(automatic: bool) -> None:
    lab = Lab()
    if automatic:
        lab.accept("asn", "*")
        lab.accept("asn", "#")
        lab.lookup("101")
        before = lab.accept("asn", "#")["frame"]
    else:
        before = lab.accept("asn", "*")["frame"]
    assert "?" in before["lines"][0]
    lab.view().restart()
    assert "?" not in lab.lines("asn")[0]
    assert lab.send("asn", "#", view_token=before["view_token"])["status"] == "rejected"
    assert lab.drift.left_here("asn") == automatic


def test_two_cleared_departures_after_restart_never_retarget_hash() -> None:
    """Old Server test_terminal16_runtime, two cleared departures from Åsen."""
    lab = Lab()
    lab.add("mla")
    for name, side, number, receiver in (
        ("asn-right", "right", "101", "mla"),
        ("asn-left", "left", "102", "nby"),
    ):
        lab.boxes[name] = Box(client_id="box-" + name, name=name)
        lab.view().assign(lab.boxes[name], "asn", side)
        lab.lookup(number, name)
        lab.accept(receiver, "#")
    lab.view().restart()
    assert lab.frame("asn")["active"] == {"count": 2, "position": 0}
    before = lab.kinds()
    assert "101>Mlå" in lab.accept("asn", "B")["frame"]["lines"][0]
    assert "Nby<102" in lab.accept("asn", "D")["frame"]["lines"][0]
    assert lab.kinds() == before
    departed = lab.accept("asn", "#")["frame"]
    assert "Nby◀102" in departed["lines"][0]
    assert "#" not in departed["keys"]
    assert lab.send("asn", "#")["status"] == "rejected"
    lab.view().restart()
    assert lab.send("asn", "#", view_token=departed["view_token"])["status"] == "rejected"
    assert lab.kinds().count("train.departed") == 1
    assert "101>Mlå" in lab.accept("asn", "B")["frame"]["lines"][0]
    assert "101▶Mlå" in lab.accept("asn", "#")["frame"]["lines"][0]
    assert lab.kinds().count("train.departed") == 2

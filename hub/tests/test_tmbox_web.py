"""TMBox web through the Hub: two tabs join one Provbanan run and drive train 101 together."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from contracts.terminal import Ack, Frame, WebSession
from hub import tmbox_web
from hub.app import create_app
from hub.build_info import BuildInfo


@pytest.fixture
def hub(tmp_path: Path) -> TestClient:
    return TestClient(create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "prov.db"))


def started(hub: TestClient) -> str:
    assert hub.post("/api/provbanan/start", json={"version": 1}).status_code == 201
    answer = hub.get("/api/provbanan/clients").json()
    assert answer["clients"] == []
    code = answer["code"]
    assert isinstance(code, str) and len(code) == 6 and code.isdigit()
    return code


class Tab:
    """One browser tab: its own session key, sent as Authorization: Bearer."""

    def __init__(
        self, hub: TestClient, name: str, code: str, display: dict[str, int] | None = None
    ) -> None:
        login: dict[str, Any] = {"name": name, "code": code}
        if display is not None:
            login["display"] = display
        response = hub.post("/api/terminal/session", json=login)
        assert response.status_code == 201, response.text
        session = WebSession.model_validate(response.json())
        self.hub = hub
        self.client_id = session.client_id
        self.headers = {"Authorization": "Bearer " + session.session_key}

    def frame(self) -> dict[str, Any]:
        response = self.hub.get("/api/terminal/frame", headers=self.headers)
        assert response.status_code == 200, response.text
        frame: dict[str, Any] = response.json()
        return frame

    def press(self, key: str, **extra: Any) -> dict[str, Any]:
        body = {"command_id": uuid4().hex, "view_token": self.frame()["view_token"], "key": key}
        response = self.hub.post("/api/terminal/keys", json={**body, **extra}, headers=self.headers)
        assert response.status_code == 200, response.text
        answer: dict[str, Any] = response.json()
        Ack.model_validate(answer)
        assert answer["status"] == "accepted", answer
        return answer

    def number(self, number: str) -> dict[str, Any]:
        context = self.frame()["entry"]["context"]
        return self.press("#", train_number=number, entry_context=context)


def assign(hub: TestClient, tab: Tab, place: str) -> dict[str, Any]:
    response = hub.post(
        "/api/provbanan/clients/assign",
        json={"client_id": tab.client_id, "places": [place], "side": "both"},
    )
    assert response.status_code == 200, response.text
    answer: dict[str, Any] = response.json()
    return answer


def test_a_box_announces_its_size_and_the_dispatcher_picks_side_and_language(
    hub: TestClient,
) -> None:
    code = started(hub)
    tall = Tab(hub, "Box 20×4", code, {"rows": 4, "cols": 20})
    small = Tab(hub, "Box 16×2", code)
    assert (tall.frame()["rows"], tall.frame()["cols"]) == (4, 20)
    assert len(tall.frame()["lines"]) == 4
    assert (small.frame()["rows"], small.frame()["cols"]) == (2, 16)
    listed = {c["client_id"]: c for c in hub.get("/api/provbanan/clients").json()["clients"]}
    assert listed[tall.client_id]["display"] == {"rows": 4, "cols": 20}
    assert listed[small.client_id]["language"] == "sv", "the meet's country decides at first"
    response = hub.post(
        "/api/provbanan/clients/assign",
        json={"client_id": tall.client_id, "places": ["asn"], "side": "left", "language": "en"},
    )
    assert response.status_code == 200, response.text
    listed = {c["client_id"]: c for c in response.json()["clients"]}
    assert (listed[tall.client_id]["side"], listed[tall.client_id]["language"]) == ("left", "en")
    frame = tall.frame()
    Frame.model_validate(frame)
    assert frame["language"] == "en"
    assert frame["web"]["side"] == "left"
    assert {row["other"] for row in frame["web"]["upcoming"]} == {"Norrby"}
    assert frame["lines"][3].startswith("No# A:Q")
    for wrong in ({"side": "middle"}, {"language": "xx"}):
        body = {"client_id": small.client_id, "places": ["nby"], **wrong}
        assert hub.post("/api/provbanan/clients/assign", json=body).status_code == 422
    # A size the Hub does not know is a 16×2; the box is never turned away (old Server).
    for odd in ("4x20", {"rows": 4, "cols": 16}, {"rows": "4", "cols": "20"}, [4, 20]):
        response = hub.post(
            "/api/terminal/session", json={"name": "B", "code": code, "display": odd}
        )
        assert response.status_code == 201, odd
        other = Tab.__new__(Tab)
        other.hub, other.client_id = hub, response.json()["client_id"]
        other.headers = {"Authorization": "Bearer " + response.json()["session_key"]}
        assert (other.frame()["rows"], other.frame()["cols"]) == (2, 16), odd


@pytest.mark.parametrize(("rows", "cols"), [(2, 16), (4, 20)])
def test_one_box_serves_two_places(hub: TestClient, rows: int, cols: int) -> None:
    code = started(hub)
    tab = Tab(hub, "Flera", code, {"rows": rows, "cols": cols})
    peer = Tab(hub, "Norrby", code)
    assign(hub, peer, "nby")
    assignment = {"client_id": tab.client_id, "places": ["sjv", "asn"]}
    url = "/api/provbanan/clients/assign"
    response = hub.post(url, json=assignment)
    assert response.status_code == 200
    places = {c["client_id"]: c["places"] for c in response.json()["clients"]}
    assert places == {peer.client_id: ["nby"], tab.client_id: ["sjv", "asn"]}
    before = tab.frame()
    assert "C/D" in before["lines"][-1]
    assert not before["keys"]["D"]["acts"]
    assert tab.press("D")["frame"]["station"] == "Åsen"
    assert tab.press("C")["frame"]["station"] == "Sjövik"

    # A previous picture, even after going round to the same place, cannot perform a command.
    def stale(**fields: str) -> None:
        body = {"command_id": uuid4().hex, "view_token": tab.frame()["view_token"], "key": "#"}
        reply = hub.post("/api/terminal/keys", json={**body, **fields}, headers=tab.headers)
        assert reply.json()["status"] == "rejected"

    stale(view_token=before["view_token"])
    stale(train_number="101", entry_context=before["entry"]["context"])
    peer.number("101")
    # Nothing changes the current place without a key press. A opens the shared queue.
    waiting = tab.frame()
    assert waiting["station"] == "Sjövik"
    assert waiting["requests"]["count"] == 1
    assert waiting["attention"]["kind"] == "incoming_request"
    request = tab.press("A")["frame"]
    assert request["station"] == "Åsen" and "Nby?101" in request["lines"][0]
    assert "Ån" in request["lines"][-1] and "#Ja" in request["lines"][-1]
    assert "Ån" in request["entry"]["lines"][-1]
    assert [len(row) for row in request["lines"]] == [cols] * rows
    stale(view_token=waiting["view_token"])
    assert tab.frame()["requests"]["count"] == 1
    tab.press("#")
    peer.press("#")
    tab.number("101")
    tab.press("#")
    assert "MOTTAGET" in peer.frame()["lines"][0]
    assert hub.post(url, json={**assignment, "places": ["nby", "okand"]}).status_code >= 400
    assert tab.frame()["station"] == "Åsen"
    assign(hub, tab, "sjv")
    stale(view_token=request["view_token"])
    assert tab.frame()["station"] == "Sjövik"
    assert "C/D" not in tab.frame()["lines"][-1]


def test_two_tabs_run_train_101_from_request_to_arrival(hub: TestClient) -> None:
    code = started(hub)
    norrby, asen = Tab(hub, "Box 1", code), Tab(hub, "Box 2", code)
    assert norrby.client_id != asen.client_id
    waiting = hub.get("/api/provbanan/clients").json()["clients"]
    assert [c["status"] for c in waiting] == ["waiting", "waiting"]
    assert norrby.frame()["waiting"] is True
    assert "web" not in norrby.frame() and "web_time" not in norrby.frame()

    # 1. The dispatcher gives one box Norrby and the other Åsen.
    assign(hub, norrby, "nby")
    listed = assign(hub, asen, "asn")["clients"]
    assert {c["client_id"]: c["places"] for c in listed} == {
        norrby.client_id: ["nby"],
        asen.client_id: ["asn"],
    }
    first = norrby.frame()
    Frame.model_validate(first)
    assert first["web_time"] == "06:00:00"
    assert first["web"]["side"] == "both" and not first["web"]["running"]
    assert first["web"]["upcoming"] == [
        {"kind": "departure", "time": "06:00", "number": "101", "other": "Åsen", "track": "1"},
        {"kind": "arrival", "time": "06:34", "number": "102", "other": "Åsen", "track": "2"},
    ]
    assert tmbox_web._changed(first, {**first, "web_time": "06:00:01"})
    assert norrby.frame()["lines"][0].strip() == "Norrby"
    assert asen.frame()["lines"][0].strip() == "Åsen"

    # 2. 101# at Norrby asks for clearance; the request shows in Åsen's box.
    norrby.number("101")
    assert "101?Ån" in norrby.frame()["lines"][0]
    assert asen.frame()["lines"][0] == "Nby?101      1/1"

    # 3. Åsen gives clearance, Norrby reports the departure: Åsen sees the train on its way.
    asen.press("#")
    assert "101>Ån" in norrby.frame()["lines"][0]
    norrby.press("#")
    assert "Nby▶101" in asen.frame()["lines"][0]
    assert norrby.frame()["web"]["upcoming"][0]["number"] == "102"
    assert asen.frame()["web"]["upcoming"][0]["kind"] == "arrival"

    # 4. Åsen reports the arrival: both boxes say the case is over, and the section is free.
    asen.press("#")
    assert asen.frame()["lines"][0].startswith("101 ANK SP1")
    assert norrby.frame()["lines"][0].startswith("101 MOTTAGET")
    state = hub.get("/api/provbanan").json()
    case = state["cases"][0]
    assert (case["train"], case["departed"], case["arrived"]) == ("101", True, True)
    leg = next(leg for leg in state["legs"] if leg["departure"]["id"] == "t101-nby")
    assert leg["complete"] is True
    assert state["clock"]["running"] is False


def test_the_provbanan_view_and_the_boxes_share_one_run(hub: TestClient) -> None:
    code = started(hub)
    asen = Tab(hub, "Box Åsen", code)
    assign(hub, asen, "asn")
    state = hub.get("/api/provbanan").json()
    hub.post(
        "/api/provbanan/command",
        json={
            "message_id": uuid4().hex,
            "client_id": "prov-nby",
            "place": "nby",
            "context": state["context"],
            "action": "clearance.request",
            "payload": {"call": "t101-nby", "section": "s-nby-asn", "clearance_id": "c-101"},
        },
    )
    assert asen.frame()["lines"][0] == "Nby?101      1/1"


def test_a_box_needs_its_key(hub: TestClient) -> None:
    started(hub)
    assert hub.get("/api/terminal/frame").status_code == 401
    bad = {"Authorization": "Bearer " + "x" * 40}
    assert hub.get("/api/terminal/frame", headers=bad).status_code == 401


def test_a_wrong_code_finds_no_run(hub: TestClient) -> None:
    code = started(hub)
    wrong = f"{(int(code) + 1) % 10**6:06d}"
    response = hub.post("/api/terminal/session", json={"name": "Box", "code": wrong})
    assert response.status_code == 404


def test_a_box_can_only_be_given_a_place_of_the_run(hub: TestClient) -> None:
    code = started(hub)
    tab = Tab(hub, "Box", code)
    response = hub.post(
        "/api/provbanan/clients/assign",
        json={"client_id": tab.client_id, "places": ["okand"], "side": "both"},
    )
    assert response.status_code == 409


def test_another_browsers_run_cannot_assign_the_box(hub: TestClient, tmp_path: Path) -> None:
    code = started(hub)
    tab = Tab(hub, "Box", code)
    stranger = TestClient(hub.app)
    assert stranger.post("/api/provbanan/start", json={"version": 1}).status_code == 201
    response = stranger.post(
        "/api/provbanan/clients/assign",
        json={"client_id": tab.client_id, "places": ["nby"], "side": "both"},
    )
    assert response.status_code == 404


def test_the_event_stream_sends_the_picture(
    hub: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tmbox_web, "STREAM_SECONDS", 0)
    code = started(hub)
    tab = Tab(hub, "Box", code)
    assign(hub, tab, "nby")
    with hub.stream("GET", "/api/terminal/events", headers=tab.headers) as response:
        assert response.status_code == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        text = "".join(response.iter_text())
    event, data = text.strip().split("\n", 1)
    assert event == "event: frame"
    frame = json.loads(data.removeprefix("data: "))
    assert frame["lines"][0].strip() == "Norrby"


ROOT = Path(__file__).resolve().parents[2]
FROZEN_START = "/* ===== FRUSET: TMBox-skalet. Ändra inte. ===== */"
FROZEN_END = "/* ===== slut FRUSET ===== */"


def test_the_tmbox_case_is_the_old_servers_frozen_block() -> None:
    """The pink case, the blue display and the keypad look exactly like the physical TMBox.
    The block is the old Server's (terminal16_web/style.css), checked against the same
    golden file. Change it only on a deliberate change to the hardware."""
    css = (ROOT / "apps" / "tmbox-webb" / "src" / "tmbox.css").read_text(encoding="utf-8")
    start, end = css.index(FROZEN_START), css.index(FROZEN_END)
    golden = (ROOT / "hub" / "tests" / "tmbox_case_golden.css").read_text(encoding="utf-8")
    assert css[start:end].strip() == golden.strip()
    for selector in ("tmbox-case", "lcd-frame", "lcd", "lcd-row", "lcd-cell", "keypad", "key"):
        assert re.search(rf"\.{selector}(?![\w-])", css[end:]) is None, selector


def test_the_old_palette() -> None:
    golden = (ROOT / "hub" / "tests" / "tmbox_case_golden.css").read_text(encoding="utf-8")
    palette = dict(re.findall(r"--([\w-]+):\s*(#[0-9a-f]+)", golden))
    assert palette == {
        "case": "#b76f80",
        "lcd-blue": "#0c4fe5",
        "lcd-text": "#b9d8ff",
        "key-panel": "#171a21",
        "key": "#090b10",
    }


def test_the_box_keeps_its_key_out_of_addresses() -> None:
    """The tab keeps the key in sessionStorage and sends it as Authorization: Bearer for the
    picture, the keys and the stream; never in an address (apps/tmbox-webb)."""
    source = "".join(
        path.read_text(encoding="utf-8")
        for path in (ROOT / "apps" / "tmbox-webb" / "src").glob("*.ts*")
        if ".test." not in path.name
    )
    assert "sessionStorage" in source and "Authorization" in source
    assert "?key=" not in source and "session_key=" not in source


def test_the_box_is_the_app_on_both_addresses(tmp_path: Path) -> None:
    """/box joins the hub's meet and /provbanan/box a Provbanan run (BOXWEB-10); both are the
    app apps/tmbox-webb, which tells them apart by the address."""
    built = tmp_path / "web" / "tmbox-webb"
    built.mkdir(parents=True)
    (built / "index.html").write_text("<!doctype html><title>TrainMeet Hub · TMBox</title>")
    hub = TestClient(
        create_app(
            BuildInfo(version="0.1.0"), preview_db=tmp_path / "p.db", web_root=tmp_path / "web"
        )
    )
    for address in ("/box", "/provbanan/box"):
        page = hub.get(address)
        assert page.status_code == 200 and "TMBox" in page.text, address
        assert "script-src 'self'" in page.headers["content-security-policy"]
    assert hub.get("/static/tmbox.js").status_code == 404  # the old page is gone

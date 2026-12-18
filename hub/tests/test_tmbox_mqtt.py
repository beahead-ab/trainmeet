"""The physical TMBoxes over MQTT (BOX-07, BOX-10, DRIFT-22, H73), ported from the old Server's
tests (test_mqtt_transport, test_terminal_liveness, test_terminal16_runtime, test_local_server):
presence is answered at the edge, stale work is skipped, and each box has a queue of its own,
so one box's hiccup never holds the others."""

from __future__ import annotations

import json
import logging
import shutil
import socket
import subprocess
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any
from unittest.mock import Mock, call
from uuid import uuid4

import paho.mqtt.client as mqtt
import pytest
from fastapi.testclient import TestClient
from paho.mqtt.enums import CallbackAPIVersion

from contracts.terminal import MAX_PAYLOAD_BYTES, SESSION_IDLE_SECONDS, Ack, DisplaySize, Frame
from drift.store import MissingRun
from hub import tmbox_mqtt
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.tests.test_tmbox_web import Tab
from hub.tmbox_mqtt import BOX_QUEUE, BoxError, Bridge, Gateway, MeetBoxes, topic

PIN = "482915"
PI = Path(__file__).resolve().parents[2] / "deploy" / "pi"


def until(check: Callable[[], object], timeout: float = 3.0) -> None:
    deadline = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < deadline, "it never happened"
        time.sleep(0.01)


class FakeTerminals:
    """Drift as a box sees it, with a gate that can hold one box's work."""

    def __init__(self) -> None:
        self.known: set[str] = set()
        self.revision = 0
        self.presses: list[tuple[str, str]] = []
        self.hellos: list[str] = []
        self.gates: dict[str, threading.Event] = {}
        self.refuse = False

    def _frame(self, device: str) -> dict[str, Any]:
        return {"device_id": device, "revision": self.revision}

    def hello(self, device: str, name: str, display: DisplaySize | None) -> dict[str, Any]:
        if self.refuse:
            raise BoxError("full")
        self.hellos.append(device)
        self.known.add(device)
        return self._frame(device)

    def frames(self, devices: list[str], heard: set[str]) -> dict[str, dict[str, Any]]:
        return {device: self._frame(device) for device in devices if device in self.known}

    def press(self, device: str, body: dict[str, Any]) -> dict[str, Any]:
        gate = self.gates.get(device)
        if gate is not None:
            assert gate.wait(5)
        self.presses.append((device, body["command_id"]))
        self.revision += 1
        return {
            "status": "accepted",
            "message": "",
            "command_id": body["command_id"],
            "frame": self._frame(device),
        }


class Wire:
    """What the hub published, in order."""

    def __init__(self) -> None:
        self.sent: list[tuple[str, dict[str, Any]]] = []
        self._lock = threading.Lock()

    def publish(self, topic_name: str, body: dict[str, Any]) -> None:
        with self._lock:
            self.sent.append((topic_name, body))

    def to(self, device: str, leaf: str) -> list[dict[str, Any]]:
        with self._lock:
            return [body for name, body in self.sent if name == topic(device, leaf)]


def say(gateway: Gateway, device: str, leaf: str, **body: Any) -> None:
    gateway.on_message(topic(device, leaf), json.dumps(body).encode())


def hello(gateway: Gateway, device: str, boot: str = "b1", **extra: Any) -> None:
    say(gateway, device, "hello", device_code=device, model="TMBox", boot=boot, **extra)


def command(gateway: Gateway, device: str, n: int, boot: str = "b1") -> None:
    say(gateway, device, "command", command_id=f"{boot}-{n}", view_token="v", key="1", boot=boot)


@pytest.fixture
def wire() -> Wire:
    return Wire()


@pytest.fixture
def terminals() -> FakeTerminals:
    return FakeTerminals()


@pytest.fixture
def gateway(terminals: FakeTerminals, wire: Wire) -> Iterator[Gateway]:
    made = Gateway(terminals, wire.publish)
    yield made
    for gate in terminals.gates.values():
        gate.set()
    made.close()


def test_a_box_says_hello_gets_its_frame_and_its_presses_are_answered(
    gateway: Gateway, wire: Wire, terminals: FakeTerminals
) -> None:
    hello(gateway, "box-a1")
    until(lambda: wire.to("box-a1", "frame"))
    assert wire.to("box-a1", "frame")[0] == {"boot": "b1", "frame": terminals._frame("box-a1")}
    say(gateway, "box-a1", "presence", nonce="b1-p1", boot="b1")
    assert wire.to("box-a1", "alive") == [{"boot": "b1", "nonce": "b1-p1"}]
    command(gateway, "box-a1", 1)
    until(lambda: wire.to("box-a1", "ack"))
    ack = wire.to("box-a1", "ack")[0]
    assert (ack["status"], ack["boot"], ack["command_id"]) == ("accepted", "b1", "b1-1")
    assert terminals.presses == [("box-a1", "b1-1")]


def test_the_edge_drops_what_is_not_a_box_message(gateway: Gateway, wire: Wire) -> None:
    hello(gateway, "box-a1")
    until(lambda: wire.to("box-a1", "frame"))
    before = list(wire.sent)
    presence = {"nonce": "n", "boot": "b1"}

    def ignored(topic_name: str, payload: bytes, retained: bool = False) -> None:
        assert gateway.receive(topic_name, payload, retained=retained) is None, topic_name

    ignored(topic("box-a1", "presence"), json.dumps(presence).encode(), retained=True)
    ignored(topic("x", "presence"), json.dumps(presence).encode())
    ignored(topic("box a1", "presence"), json.dumps(presence).encode())
    ignored(topic("box-a1", "status"), json.dumps(presence).encode())
    ignored(topic("box-a1", "presence/extra"), json.dumps(presence).encode())
    ignored("tmbox/v2/box-a1/presence", json.dumps(presence).encode())
    ignored(topic("box-a1", "presence"), b"not json")
    ignored(topic("box-a1", "presence"), b"[1, 2]")
    ignored(topic("box-a1", "presence"), json.dumps({"nonce": "n"}).encode())
    ignored(topic("box-a1", "presence"), json.dumps({"boot": "b" * 65}).encode())
    # The size limit is the old Server's: 4096 bytes passes, 4097 does not.
    padded = {"nonce": "", "boot": "b1"}
    room = MAX_PAYLOAD_BYTES - len(json.dumps(padded).encode())
    padded["nonce"] = "n" * room
    assert len(json.dumps(padded).encode()) == MAX_PAYLOAD_BYTES
    assert gateway.receive(topic("box-a1", "presence"), json.dumps(padded).encode()) is not None
    padded["nonce"] += "n"
    ignored(topic("box-a1", "presence"), json.dumps(padded).encode())
    assert [name for name, _ in wire.sent[len(before) :]] == [topic("box-a1", "alive")]


def test_presence_is_answered_while_the_box_is_busy(
    gateway: Gateway, wire: Wire, terminals: FakeTerminals
) -> None:
    hello(gateway, "box-a1")
    until(lambda: wire.to("box-a1", "frame"))
    terminals.gates["box-a1"] = threading.Event()
    command(gateway, "box-a1", 1)
    started = time.monotonic()
    say(gateway, "box-a1", "presence", nonce="p", boot="b1")
    assert wire.to("box-a1", "alive") == [{"boot": "b1", "nonce": "p"}]
    assert time.monotonic() - started < 0.5
    assert wire.to("box-a1", "ack") == []
    terminals.gates["box-a1"].set()
    until(lambda: wire.to("box-a1", "ack"))


def test_a_hiccup_in_one_box_does_not_hold_the_others(
    gateway: Gateway, wire: Wire, terminals: FakeTerminals
) -> None:
    """H73, BOX-17: each box has a queue of its own. The old Server had one for all boxes."""
    for device in ("box-a1", "box-b2"):
        hello(gateway, device)
    until(lambda: wire.to("box-a1", "frame") and wire.to("box-b2", "frame"))
    terminals.gates["box-a1"] = threading.Event()
    command(gateway, "box-a1", 1)
    for n in range(1, 4):
        command(gateway, "box-b2", n)
    until(lambda: len(wire.to("box-b2", "ack")) == 3)
    assert wire.to("box-a1", "ack") == [], "box A is still stuck"
    terminals.gates["box-a1"].set()
    until(lambda: wire.to("box-a1", "ack"))


def test_key_presses_keep_their_order(gateway: Gateway, terminals: FakeTerminals) -> None:
    hello(gateway, "box-a1")
    for n in range(1, 26):
        command(gateway, "box-a1", n)
    until(lambda: len(terminals.presses) == 25)
    assert [cid for _, cid in terminals.presses] == [f"b1-{n}" for n in range(1, 26)]


def test_an_unknown_or_replaced_session_gets_no_answer(
    gateway: Gateway, wire: Wire, terminals: FakeTerminals, caplog: pytest.LogCaptureFixture
) -> None:
    say(gateway, "box-a1", "presence", nonce="p", boot="b1")
    assert wire.to("box-a1", "alive") == [], "after a restart the box must say hello again"
    hello(gateway, "box-a1", boot="b1")
    until(lambda: wire.to("box-a1", "frame"))
    late = gateway.receive(
        topic("box-a1", "command"),
        json.dumps({"command_id": "b1-9", "view_token": "v", "key": "1", "boot": "b1"}).encode(),
    )
    assert late is not None
    hello(gateway, "box-a1", boot="b2")
    say(gateway, "box-a1", "presence", nonce="old", boot="b1")
    assert wire.to("box-a1", "alive") == []
    # A press from the replaced session is never carried out afterwards.
    with caplog.at_level(logging.WARNING, logger="trainmeet.tmbox"):
        assert gateway.handle(late) is False
    assert "b1-9" in caplog.text
    assert terminals.presses == []


@pytest.mark.parametrize("lost", ["silent", "gave-up", "disconnected"])
def test_a_key_still_in_the_local_queue_when_the_box_has_moved_on(
    terminals: FakeTerminals, wire: Wire, lost: str
) -> None:
    clock = [0.0]
    gateway = Gateway(terminals, wire.publish, now=lambda: clock[0])
    try:
        hello(gateway, "box-a1")
        until(lambda: wire.to("box-a1", "frame"))
        late = gateway.receive(
            topic("box-a1", "command"),
            json.dumps(
                {"command_id": "b1-9", "view_token": "v", "key": "#", "boot": "b1"}
            ).encode(),
        )
        assert late is not None
        if lost == "silent":
            clock[0] += 15
        elif lost == "gave-up":
            # Alive answers keep the link up, but waiting for one key has its own limit.
            for n in range(6):
                clock[0] += 5
                say(gateway, "box-a1", "presence", nonce=f"p{n}", boot="b1")
        else:
            gateway.disconnected()
        assert not gateway.handle(late)
        assert not terminals.presses
        assert not wire.to("box-a1", "ack")
        hello(gateway, "box-a1", boot="b2")
        command(gateway, "box-a1", 1, boot="b2")
        until(lambda: wire.to("box-a1", "ack"))
        assert terminals.presses == [("box-a1", "b2-1")]
    finally:
        gateway.close()


def test_only_the_latest_presence_is_worked(gateway: Gateway, wire: Wire) -> None:
    hello(gateway, "box-a1")
    until(lambda: wire.to("box-a1", "frame"))
    works = []
    for n in range(3):
        payload = json.dumps({"nonce": f"p{n}", "boot": "b1"}).encode()
        work = gateway.receive(topic("box-a1", "presence"), payload)
        assert work is not None
        works.append(work)
    assert len(wire.to("box-a1", "alive")) == 3, "every presence is answered at the edge"
    assert [gateway.handle(work) for work in works] == [False, False, True]


def test_a_full_queue_is_said_out_loud_not_silently_blocking(
    gateway: Gateway, terminals: FakeTerminals, caplog: pytest.LogCaptureFixture
) -> None:
    hello(gateway, "box-a1")
    terminals.gates["box-a1"] = threading.Event()
    command(gateway, "box-a1", 0)
    until(lambda: gateway.pending("box-a1") == 0)
    with caplog.at_level(logging.ERROR, logger="trainmeet.tmbox"):
        started = time.monotonic()
        for n in range(1, BOX_QUEUE + 2):
            command(gateway, "box-a1", n)
        assert time.monotonic() - started < 0.5
    assert gateway.pending("box-a1") == BOX_QUEUE
    assert "kön är full" in caplog.text


def test_frames_go_out_when_they_change_and_a_press_tells_the_other_boxes(
    gateway: Gateway, wire: Wire
) -> None:
    for device in ("box-a1", "box-b2"):
        hello(gateway, device)
    until(lambda: wire.to("box-a1", "frame") and wire.to("box-b2", "frame"))
    gateway.tick()
    assert len(wire.to("box-a1", "frame")) == 1, "nothing changed: no frame"
    command(gateway, "box-a1", 1)
    until(lambda: wire.to("box-a1", "ack"))
    assert gateway.woken.is_set(), "the other boxes are told at once"
    gateway.tick()
    assert len(wire.to("box-b2", "frame")) == 2
    assert wire.to("box-b2", "frame")[-1]["frame"]["revision"] == 1
    assert len(wire.to("box-a1", "frame")) == 1, "box A has the new frame in its ack"


def test_a_box_not_in_the_meet_any_more_joins_the_one_that_runs(
    gateway: Gateway, wire: Wire, terminals: FakeTerminals
) -> None:
    hello(gateway, "box-a1")
    until(lambda: wire.to("box-a1", "frame"))
    terminals.known.clear()  # Byt träff: the box is not in the new meet
    gateway.tick()
    assert terminals.hellos == ["box-a1", "box-a1"]
    assert len(wire.to("box-a1", "frame")) == 2


def test_a_box_the_meet_cannot_take_is_let_go(
    gateway: Gateway, wire: Wire, terminals: FakeTerminals
) -> None:
    terminals.refuse = True
    hello(gateway, "box-a1")
    until(lambda: gateway.pending("box-a1") == 0 and terminals.refuse)
    time.sleep(0.05)
    assert wire.to("box-a1", "frame") == []
    say(gateway, "box-a1", "presence", nonce="p", boot="b1")
    assert wire.to("box-a1", "alive") == [], "silence makes the box say hello again"


def test_a_quiet_box_stops_getting_frames_until_it_is_heard_again(
    terminals: FakeTerminals, wire: Wire
) -> None:
    clock = [1000.0]
    gateway = Gateway(terminals, wire.publish, now=lambda: clock[0])
    try:
        hello(gateway, "box-a1")
        until(lambda: wire.to("box-a1", "frame"))
        clock[0] += SESSION_IDLE_SECONDS + 1
        terminals.revision += 1
        gateway.tick()
        assert len(wire.to("box-a1", "frame")) == 1, "a box gone quiet gets nothing"
        say(gateway, "box-a1", "presence", nonce="p", boot="b1")
        until(lambda: gateway.pending("box-a1") == 0)
        time.sleep(0.05)
        gateway.tick()
        assert len(wire.to("box-a1", "frame")) == 2, "heard again: a picture at the next tick"
    finally:
        gateway.close()


# --- With the hub's own meet -------------------------------------------------------------------


@pytest.fixture
def hub(tmp_path: Path) -> TestClient:
    client = TestClient(create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "p.db"))
    assert client.post("/api/hub/setup", json={"name": "Pi:n", "pin": PIN}).status_code == 201
    assert client.post("/api/drift/1/start", json={"version": 1}).status_code == 201
    return client


def test_a_physical_box_waits_gets_its_place_and_asks_for_a_train(
    hub: TestClient, wire: Wire
) -> None:
    """BOX-04, BOX-10, BOX-12: no code and no key; under Väntar until the dispatcher gives it
    a place; then the same screens as TMBox web, from Drift."""
    gateway = Gateway(MeetBoxes(hub.app.state.running), wire.publish)  # type: ignore[attr-defined]
    try:
        hello(gateway, "tmbox-norrby", display={"rows": 4, "cols": 20})
        hello(gateway, "tmbox-asen")
        until(lambda: wire.to("tmbox-norrby", "frame") and wire.to("tmbox-asen", "frame"))
        first = wire.to("tmbox-norrby", "frame")[0]["frame"]
        assert (first["rows"], first["cols"]) == (4, 20)
        listed = {c["name"]: c for c in hub.get("/api/drift/1/clients").json()}
        assert listed["tmbox-norrby"]["kind"] == "tmbox"
        assert listed["tmbox-norrby"]["status"] == "waiting"
        for name, place in (("tmbox-norrby", "nby"), ("tmbox-asen", "asn")):
            response = hub.post(
                "/api/drift/1/clients/assign",
                json={"client_id": listed[name]["client_id"], "places": [place], "side": "both"},
            )
            assert response.status_code == 200, response.text
        gateway.tick()
        frame = wire.to("tmbox-norrby", "frame")[-1]["frame"]
        Frame.model_validate(frame)
        assert frame["lines"][0].strip() == "Norrby"
        # 101# at Norrby asks for clearance; Åsen's box is told without asking.
        say(
            gateway,
            "tmbox-norrby",
            "command",
            command_id="b1-1",
            view_token=frame["view_token"],
            key="#",
            train_number="101",
            entry_context=frame["entry"]["context"],
            boot="b1",
        )
        until(lambda: wire.to("tmbox-norrby", "ack"))
        ack = wire.to("tmbox-norrby", "ack")[0]
        Ack.model_validate(ack)
        assert ack["status"] == "accepted", ack
        gateway.tick()
        assert wire.to("tmbox-asen", "frame")[-1]["frame"]["lines"][0] == "Nby?101      1/1"
        # The same command again is a duplicate, not a second request.
        say(
            gateway,
            "tmbox-norrby",
            "command",
            command_id="b1-1",
            view_token=frame["view_token"],
            key="#",
            train_number="101",
            entry_context=frame["entry"]["context"],
            boot="b1",
        )
        until(lambda: len(wire.to("tmbox-norrby", "ack")) == 2)
        assert wire.to("tmbox-norrby", "ack")[1]["status"] == "duplicate"
        # A reconnect keeps the place.
        hello(gateway, "tmbox-norrby", boot="b2")
        until(lambda: any(m["boot"] == "b2" for m in wire.to("tmbox-norrby", "frame")))
        again = next(m for m in wire.to("tmbox-norrby", "frame") if m["boot"] == "b2")["frame"]
        assert (again["station"], again["station_code"]) == (
            frame["station"],
            frame["station_code"],
        )
        listed = {c["name"]: c for c in hub.get("/api/drift/1/clients").json()}
        assert listed["tmbox-norrby"]["places"] == ["nby"]
        assert len(listed) == 2
    finally:
        gateway.close()


# --- Over a real Mosquitto, as on the Pi --------------------------------------------------------


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


@pytest.fixture
def broker(tmp_path: Path) -> Iterator[int]:
    """A Mosquitto of its own, as the old Server's tests started it: a port and no config file
    (without one Mosquitto 2 listens on localhost only and lets anyone in). Ubuntu's AppArmor
    keeps Mosquitto from reading a config file in a test's own folder."""
    binary = shutil.which("mosquitto")
    if binary is None:
        pytest.skip("mosquitto saknas här; CI installerar den")
    port = free_port()
    said = tmp_path / "mosquitto.log"
    with said.open("wb") as log:
        process = subprocess.Popen([binary, "-p", str(port)], stdout=log, stderr=log)
    try:
        deadline = time.monotonic() + 10
        while True:
            try:
                socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
                break
            except OSError:
                if process.poll() is not None or time.monotonic() > deadline:
                    pytest.fail("mosquitto startade inte: " + said.read_text(errors="replace"))
                time.sleep(0.05)
        yield port
    finally:
        process.terminate()
        process.wait(timeout=5)


class FakeBox:
    """A box as the firmware is: MQTT 3.1.1, clean session, its device id as client id."""

    def __init__(self, port: int, device: str) -> None:
        self.device = device
        self.got: dict[str, list[dict[str, Any]]] = {"alive": [], "frame": [], "ack": []}
        self.client = mqtt.Client(
            callback_api_version=CallbackAPIVersion.VERSION2,
            client_id=device,
            protocol=mqtt.MQTTv311,
            clean_session=True,
        )
        self.client.on_message = self._message
        self.client.connect("127.0.0.1", port, keepalive=10)
        self.client.loop_start()
        for leaf in self.got:
            self.client.subscribe(topic(device, leaf), qos=1)
        time.sleep(0.2)

    def _message(self, _client: Any, _data: Any, message: mqtt.MQTTMessage) -> None:
        self.got[message.topic.rsplit("/", 1)[1]].append(json.loads(message.payload))

    def send(self, leaf: str, **body: Any) -> None:
        self.client.publish(topic(self.device, leaf), json.dumps(body), qos=1)

    def rejoin_at_norrby(self, code: str, display: dict[str, int] | None = None) -> Frame:
        # The assignment itself must arrive without another hello.
        until(lambda: self.got["frame"][-1]["frame"]["station"] == "Norrby", timeout=5)
        # The first contact after assignment mans the place, changing the token.
        # Take that picture even when the hello while waiting was already consumed.
        self.send("hello", device_code=code, model="TMBox", boot="b1", display=display)
        until(lambda: self.got["frame"][-1]["boot"] == "b1", timeout=5)
        first = Frame.model_validate(self.got["frame"][-1]["frame"])
        assert first.station == "Norrby"
        return first

    def close(self) -> None:
        self.client.disconnect()
        self.client.loop_stop()


def test_shared_box_switches_place_over_mqtt_and_refuses_a_late_key(
    broker: int, hub: TestClient
) -> None:
    terminals = MeetBoxes(hub.app.state.running)  # type: ignore[attr-defined]
    bridge = Bridge(terminals, "127.0.0.1", broker, client_id=f"trainmeet-hub-{uuid4().hex[:6]}")
    bridge.start()
    box = FakeBox(broker, "box-h44")
    try:
        until(lambda: bridge.client.is_connected(), timeout=10)
        box.send("hello", device_code="H44", model="TMBox", boot="b0")
        until(lambda: box.got["frame"], timeout=5)
        [client] = hub.get("/api/drift/1/clients").json()
        places = ["nby", "asn"]
        response = hub.post(
            "/api/drift/1/clients/assign",
            json={"client_id": client["client_id"], "places": places},
        )
        assert response.status_code == 200
        first = box.rejoin_at_norrby("H44")
        box.send("command", command_id="b1-1", view_token=first.view_token, key="D", boot="b1")
        until(lambda: box.got["ack"], timeout=5)
        reply = Ack.model_validate(box.got["ack"][0])
        assert reply.status == "accepted" and reply.frame.station == "Åsen"
        assert first.entry is not None
        box.send(
            "command",
            command_id="b1-2",
            view_token=first.view_token,
            key="#",
            boot="b1",
            train_number="101",
            entry_context=first.entry.context,
        )
        until(lambda: len(box.got["ack"]) == 2, timeout=5)
        assert box.got["ack"][1]["status"] == "rejected"
        box.send("hello", device_code="H44", model="TMBox", boot="b2")
        until(lambda: box.got["frame"][-1]["boot"] == "b2", timeout=5)
        assert box.got["frame"][-1]["frame"]["station"] == "Åsen"
        [connected] = hub.get("/api/drift/1/clients").json()
        assert connected["places"] == places and connected["client_id"] == client["client_id"]
    finally:
        box.close()
        bridge.stop()


def test_old_digits_with_a_new_mqtt_picture_cannot_make_a_request(
    broker: int, hub: TestClient
) -> None:
    terminals = MeetBoxes(hub.app.state.running)  # type: ignore[attr-defined]
    bridge = Bridge(terminals, "127.0.0.1", broker, client_id=f"trainmeet-hub-{uuid4().hex[:6]}")
    bridge.start()
    box = FakeBox(broker, "box-713")
    try:
        until(lambda: bridge.client.is_connected(), timeout=10)
        box.send("hello", device_code="713", model="TMBox", boot="b0")
        until(lambda: box.got["frame"], timeout=5)
        [client] = hub.get("/api/drift/1/clients").json()
        hub.post(
            "/api/drift/1/clients/assign",
            json={"client_id": client["client_id"], "places": ["nby"]},
        ).raise_for_status()
        first = box.rejoin_at_norrby("713")
        assert first.entry is not None
        old_context = first.entry.context
        hub.post("/api/drift/1/clock", json={"action": "jump", "time": "05:59"}).raise_for_status()
        until(
            lambda: box.got["frame"][-1]["frame"]["entry"]["context"] != old_context,
            timeout=5,
        )
        latest = Frame.model_validate(box.got["frame"][-1]["frame"])
        assert latest.station == first.station
        assert latest.entry is not None

        def enter(n: int, picture: Frame, digits: Frame) -> Ack:
            assert digits.entry is not None
            box.send(
                "command",
                command_id=f"b1-{n}",
                boot="b1",
                key="#",
                view_token=picture.view_token,
                train_number="101",
                entry_context=digits.entry.context,
            )
            until(lambda: len(box.got["ack"]) >= n, timeout=5)
            return Ack.model_validate(box.got["ack"][n - 1])

        stale = enter(1, latest, first)
        assert stale.status == "rejected" and stale.message == "Ogiltig eller gammal inmatning"
        assert stale.frame.entry is not None and stale.frame.entry.context == latest.entry.context
        assert not hub.get("/api/drift/1/now").json()["clearances"]
        assert enter(2, stale.frame, stale.frame).status == "accepted"
        assert len(hub.get("/api/drift/1/now").json()["clearances"]) == 1
    finally:
        box.close()
        bridge.stop()


@pytest.mark.parametrize(("rows", "cols"), [(2, 16), (4, 20)])
def test_mqtt_and_web_run_one_train_when_the_first_answer_is_lost(
    broker: int, hub: TestClient, rows: int, cols: int
) -> None:
    """BOXWEB-05. One end speaks MQTT, the other HTTP. Keep the first command
    until after the web box answers and deliver it again, as with QoS 1."""
    api = "/api/drift/1"
    size = {"rows": rows, "cols": cols}
    terminals = MeetBoxes(hub.app.state.running)  # type: ignore[attr-defined]
    bridge = Bridge(terminals, "127.0.0.1", broker, client_id=f"trainmeet-hub-{uuid4().hex[:6]}")
    bridge.start()
    norrby = FakeBox(broker, "box-mixed")
    try:
        until(lambda: bridge.client.is_connected(), timeout=10)
        norrby.send("hello", device_code="Nby", model="TMBox", boot="b0", display=size)
        until(lambda: norrby.got["frame"], timeout=5)
        # The real ServerTerminal checks the raw profile and entry coordinates
        # before accepting even the first frame. Model defaults cannot help it.
        waiting = norrby.got["frame"][-1]["frame"]
        assert waiting["profile"] == "server-16x2"
        assert waiting["waiting"] and waiting["entry"] is None and not waiting["keys"]
        Frame.model_validate(waiting)
        [client] = hub.get(api + "/clients").json()
        asen = Tab(hub, "Åsen web", hub.get(api + "/connect").json()["code"], size)
        for target, place in ((client["client_id"], "nby"), (asen.client_id, "asn")):
            hub.post(
                api + "/clients/assign", json={"client_id": target, "places": [place]}
            ).raise_for_status()
        web = asen.frame()
        assert web["station"] == "Åsen" and web["profile"] == "server-16x2"
        first = norrby.rejoin_at_norrby("Nby", size)
        raw = norrby.got["frame"][-1]["frame"]
        assert raw["profile"] == "server-16x2"
        assert [raw["entry"][k] for k in ("row", "column", "max_length")] == [0, 5, 5]
        assert (first.rows, first.cols) == (rows, cols)

        def press(command: str, picture: Frame, **extra: str) -> Ack:
            replies = norrby.got["ack"]
            index = len(replies)
            norrby.send(
                "command",
                command_id=command,
                boot="b1",
                key="#",
                view_token=picture.view_token,
                **extra,
            )
            until(lambda: len(replies) > index, timeout=5)
            assert replies[index]["frame"]["profile"] == "server-16x2"
            ack = Ack.model_validate(replies[index])
            assert (ack.boot, ack.command_id) == ("b1", command)
            return ack

        assert first.entry is not None
        entry = {"train_number": "101", "entry_context": first.entry.context}
        reply = press("b1-1", first, **entry)
        assert reply.status == "accepted", reply.message
        assert "Nby?101" in asen.frame()["lines"][0]
        asen.press("#")
        # Neither a new hello nor a retry is needed to see the answer from Åsen.
        until(lambda: "101>Ån" in norrby.got["frame"][-1]["frame"]["lines"][0], timeout=5)
        again = press("b1-1", first, **entry)
        assert again.status == "duplicate"
        assert "101>Ån" in again.frame.lines[0]
        assert press("b1-2", again.frame).status == "accepted"
        assert "Nby▶101" in asen.frame()["lines"][0]
        asen.press("#")
        assert asen.frame()["lines"][0].startswith("101 ANK SP1")
        until(
            lambda: norrby.got["frame"][-1]["frame"]["lines"][0].startswith("101 MOTTAGET"),
            timeout=5,
        )
        events = hub.get(api + "/log").json()
        assert [e["kind"] for e in reversed(events) if e.get("train")] == [
            "clearance.requested",
            "clearance.answered",
            "train.departed",
            "train.arrived",
        ]
    finally:
        norrby.close()
        bridge.stop()


def test_mosquitto_does_not_deliver_a_key_pressed_during_a_hub_outage(
    broker: int, terminals: FakeTerminals
) -> None:
    """BOX-24. The box still reaches Mosquitto while the hub is away. Even when the hub
    returns before the box can say hello again, the old press must not reach Drift."""
    bridge = Bridge(terminals, "127.0.0.1", broker, client_id=f"trainmeet-hub-{uuid4().hex[:6]}")
    listening = threading.Event()
    bridge.client.on_subscribe = lambda *_: listening.set()
    offline = threading.Event()
    resume = threading.Event()

    def on_close(*_args: Any) -> None:
        offline.set()
        resume.wait(5)

    bridge.client.on_socket_close = on_close
    bridge.start()
    box = FakeBox(broker, "box-a1")
    try:
        assert listening.wait(5)
        box.send("hello", device_code="A1", model="TMBox", boot="b1")
        until(lambda: box.got["frame"], timeout=5)

        # One key is already in the hub's queue. A second will arrive at Mosquitto
        # in the interruption. Neither may be carried out on reconnect.
        waiting = bridge.gateway.receive(
            topic("box-a1", "command"),
            json.dumps(
                {"command_id": "b1-0", "view_token": "v", "key": "#", "boot": "b1"}
            ).encode(),
        )
        assert waiting is not None
        sock = bridge.client.socket()
        assert isinstance(sock, socket.socket)
        sock.shutdown(socket.SHUT_RDWR)
        assert offline.wait(5)
        listening.clear()
        old = {"command_id": "b1-1", "view_token": "v", "key": "#", "boot": "b1"}
        sent = box.client.publish(topic("box-a1", "command"), json.dumps(old), qos=1)
        sent.wait_for_publish(timeout=5)
        assert sent.is_published(), "Mosquitto has received the button press"

        resume.set()
        assert listening.wait(5)
        assert not bridge.gateway.handle(waiting)
        # A short outage need not force every box in the room to reconnect.
        box.send("presence", nonce="b1-p2", boot="b1")
        until(lambda: box.got["alive"], timeout=5)
        box.send("command", **(old | {"command_id": "b1-3"}))
        until(lambda: any(ack["command_id"] == "b1-3" for ack in box.got["ack"]), timeout=5)
        assert terminals.presses == [("box-a1", "b1-3")]
        assert [ack["command_id"] for ack in box.got["ack"]] == ["b1-3"]

        box.send("hello", device_code="A1", model="TMBox", boot="b2")
        until(lambda: box.got["frame"][-1]["boot"] == "b2", timeout=5)
        box.send("command", **old)
        box.send("command", command_id="b2-1", view_token="v", key="#", boot="b2")
        until(lambda: box.got["ack"][-1]["command_id"] == "b2-1", timeout=5)
        assert terminals.presses == [("box-a1", "b1-3"), ("box-a1", "b2-1")]
    finally:
        resume.set()
        box.close()
        bridge.stop()


def test_a_box_is_answered_over_a_real_broker(broker: int, terminals: FakeTerminals) -> None:
    bridge = Bridge(terminals, "127.0.0.1", broker, client_id=f"trainmeet-hub-{uuid4().hex[:6]}")
    bridge.start()
    box = FakeBox(broker, "box-a1")
    try:
        until(lambda: bridge.client.is_connected(), timeout=10)
        time.sleep(0.3)  # the hub's subscriptions
        box.send("hello", device_code="A1", model="TMBox", boot="b1")
        until(lambda: box.got["frame"], timeout=5)
        assert box.got["frame"][0]["boot"] == "b1"
        box.send("presence", nonce="b1-p1", boot="b1")
        until(lambda: box.got["alive"], timeout=5)
        assert box.got["alive"][0] == {"boot": "b1", "nonce": "b1-p1"}
        box.send("command", command_id="b1-1", view_token="v", key="1", boot="b1")
        until(lambda: box.got["ack"], timeout=5)
        assert box.got["ack"][0]["status"] == "accepted"
    finally:
        box.close()
        bridge.stop()


# --- On the Pi -----------------------------------------------------------------------------------


def test_the_boxes_find_the_hub_with_dns_sd() -> None:
    """BOX-08: what the firmware looks for, as the old Server announced it."""
    command_line = tmbox_mqtt.Announce("hub-abc123", 1883, 80).command()
    assert command_line[:4] == ["avahi-publish-service", "TrainMeet TMBox", "_tmbox._tcp", "1883"]
    assert {"protocol=2", "server_id=hub-abc123", "http=80"} <= set(command_line)


def test_only_a_started_meet_is_announced(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TRAINMEET_MQTT_HOST", "127.0.0.1")
    monkeypatch.setenv("TRAINMEET_TMBOX_ANNOUNCE", "1")
    running = Mock()
    running.store.current.side_effect = [MissingRun(), "A", "A", "B", MissingRun(), "C"]
    service = Mock(alive=True)
    monkeypatch.setattr(tmbox_mqtt, "Announce", lambda *_: service)
    monkeypatch.setattr(tmbox_mqtt, "Bridge", lambda *args, **kwargs: Mock())
    boxes = tmbox_mqtt.from_environment(running, lambda: "hub-x")
    assert boxes is not None and boxes.announce is not None
    boxes.announce.refresh()
    assert not service.mock_calls
    for _ in range(3):
        boxes.announce.refresh()
    assert service.mock_calls == [call.start()]
    boxes.announce.refresh()
    assert service.mock_calls == [call.start(), call.stop()]
    restarted = tmbox_mqtt.from_environment(running, lambda: "hub-x")
    assert restarted is not None and restarted.announce is not None
    restarted.announce.refresh()
    assert service.mock_calls == [call.start(), call.stop(), call.start()]
    monkeypatch.setenv("TRAINMEET_TMBOX_ANNOUNCE", "0")
    disabled = tmbox_mqtt.from_environment(running, lambda: "hub-x")
    assert disabled is not None and disabled.announce is None


def test_announcement_recovers_during_a_meet(monkeypatch: pytest.MonkeyPatch) -> None:
    now = 100.0
    monkeypatch.setattr(tmbox_mqtt, "time", Mock(monotonic=lambda: now))
    monkeypatch.setattr(shutil, "which", Mock(side_effect=[None, "avahi", "avahi", "avahi"]))
    early, first, second = Mock(), Mock(), Mock()
    early.poll.return_value = 1
    first.poll.return_value = second.poll.return_value = None
    spawn = Mock(side_effect=[early, first, second])
    monkeypatch.setattr(subprocess, "Popen", spawn)
    running = Mock()
    service = tmbox_mqtt.Announce("hub-x")
    watcher = tmbox_mqtt.MeetAnnouncement(running, service)
    watcher.refresh()  # No Avahi yet.
    now += 29
    watcher.refresh()
    spawn.assert_not_called()
    now += 1
    watcher.refresh()  # Avahi exits at startup.
    assert not service.alive
    now += 30
    watcher.refresh()
    assert service.alive
    watcher.refresh()
    first.poll.return_value = 1  # Lost after a successful start.
    now += 1
    watcher.refresh()
    assert not service.alive
    assert spawn.call_count == 2
    now += 29
    watcher.refresh()
    assert service.alive
    now += 60
    watcher.refresh()
    assert spawn.call_count == 3
    running.store.current.side_effect = MissingRun()
    watcher.refresh()
    second.terminate.assert_called_once_with()
    assert not service.alive


def test_no_retry_after_meet_ends_or_shutdown(monkeypatch: pytest.MonkeyPatch) -> None:
    running = Mock()
    service = Mock(alive=False)
    watcher = tmbox_mqtt.MeetAnnouncement(running, service)
    monkeypatch.setattr(tmbox_mqtt, "time", Mock(monotonic=Mock(side_effect=[10, 50])))
    watcher.refresh()
    running.store.current.side_effect = MissingRun()
    watcher.refresh()
    service.start.assert_called_once_with()
    running.store.current.side_effect = None
    watcher._stop.set()
    watcher.refresh()
    service.start.assert_called_once_with()


def test_stop_during_start_cleans_up_the_announcement() -> None:
    starting = threading.Event()
    release = threading.Event()
    service = Mock(alive=True)

    def start() -> None:
        starting.set()
        release.wait(timeout=5)

    service.start.side_effect = start
    watcher = tmbox_mqtt.MeetAnnouncement(Mock(), service)
    watcher.start()
    try:
        assert starting.wait(timeout=5)
        watcher._stop.set()
    finally:
        release.set()
        watcher.stop()
    service.stop.assert_called_once_with()
    assert not watcher._thread.is_alive()


def test_missing_avahi_leaves_no_process(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(shutil, "which", lambda _: None)
    service = tmbox_mqtt.Announce("hub-x")
    service.start()
    service.stop()
    assert service._process is None


def test_no_physical_boxes_without_a_broker(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("TRAINMEET_MQTT_HOST", raising=False)
    assert tmbox_mqtt.from_environment(None, lambda: "hub-x") is None  # type: ignore[arg-type]


def test_mosquitto_runs_on_the_pi_beside_the_hub() -> None:
    """DRIFT-22: Mosquitto on the Pi, anonymous on the meet's network as today (BOX-10)."""
    conf = (PI / "mosquitto.conf").read_text()
    assert "listener 1883 0.0.0.0" in conf and "allow_anonymous true" in conf
    script = (PI / "install.sh").read_text()
    assert "mosquitto" in script and "/etc/mosquitto/conf.d/trainmeet.conf" in script
    assert "avahi-utils" in script, "avahi-publish-service announces the hub to the boxes"
    settings = dict(
        line.split("=", 1)
        for line in (PI / "hub.env").read_text().splitlines()
        if line and not line.startswith("#")
    )
    assert settings["TRAINMEET_MQTT_HOST"] == "127.0.0.1"
    unit = (PI / "trainmeet-hub.service").read_text()
    assert "mosquitto.service" in unit

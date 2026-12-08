"""Two local TKLs on one LocoNet (STV-40).

A local test bus, an open LocoBuffer and a named port that is missing or broken stay apart.
In hardware mode a missing echo is not filled in locally. Both panels read the fresh line.
Nothing here names a station (RS13).
"""

from __future__ import annotations

import socket
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

from fastapi.testclient import TestClient

from tkl.app import create_app
from tkl.loconet.service import Settings
from tkl.loconet.share import (
    ShareMode,
    ShareServer,
    ShareStatus,
    TcpTransport,
    settings_for,
)
from tkl.loconet.transports import Transport, TransportError
from tkl.tests.test_app import API, set_up
from tkl.tests.test_app_stallverk import with_model

K = API + "/studio/koppla-in"
NOWHERE: list[str] = []
ViewReady = Callable[[Any, Any], bool]


class Port:
    """A LocoBuffer the test owns. ``fail`` is "write" or "read" once it should break."""

    label = "port"

    def __init__(self) -> None:
        self.seen = bytearray()
        self._inbox = bytearray()
        self.fail: str | None = None

    def write(self, data: bytes) -> None:
        if self.fail == "write":
            raise TransportError("skrivfel")
        self.seen += data
        self._inbox += data

    def read(self, timeout: float) -> bytes:
        del timeout
        if self.fail == "read":
            raise TransportError("läsfel")
        data = bytes(self._inbox)
        self._inbox.clear()
        return data

    def close(self) -> None:
        return None


class Sink:
    """An open port that never echoes. Hardware mode must not fill that in."""

    label = "tyst"

    def __init__(self) -> None:
        self.seen = bytearray()

    def write(self, data: bytes) -> None:
        self.seen += data

    def read(self, timeout: float) -> bytes:
        del timeout
        return b""

    def close(self) -> None:
        return None


class Lines:
    """One panel's status socket: the line on connect, then each change."""

    def __init__(self, address: str) -> None:
        host, _, port = address.rpartition(":")
        self._sock = socket.create_connection((host, int(port)), timeout=2)
        self._sock.settimeout(2)
        self._buf = b""

    def next(self) -> ShareStatus:
        while b"\n" not in self._buf:
            chunk = self._sock.recv(4096)
            if not chunk:
                break
            self._buf += chunk
        line, _, rest = self._buf.partition(b"\n")
        self._buf = rest
        return ShareStatus.parse(line.decode())

    def close(self) -> None:
        self._sock.close()


def test_the_local_bus_echoes_and_says_so() -> None:
    server = ShareServer(0)
    one: TcpTransport | None = None
    two: TcpTransport | None = None
    panels: list[Lines] = []
    try:
        address = server.start()
        panels = [Lines(server.status_address), Lines(server.status_address)]
        found = [panel.next() for panel in panels]
        assert [item.mode for item in found] == [ShareMode.LOCAL, ShareMode.LOCAL]
        assert all(item.fault is None for item in found)
        one = TcpTransport(address)
        two = TcpTransport(address)
        one.write(b"\xa0\x01")
        assert _bytes(one) == b"\xa0\x01"
        assert _bytes(two) == b"\xa0\x01"
    finally:
        _close_all(server, one, two, panels)


def test_an_open_port_that_does_not_echo_is_not_filled_in() -> None:
    """Hardware mode: local echo does not stand in for a missing physical echo."""
    sink = Sink()
    server = ShareServer(0, sink, device="/dev/ttyACM0")
    one: TcpTransport | None = None
    two: TcpTransport | None = None
    panels: list[Lines] = []
    try:
        server.start()
        panels = [Lines(server.status_address), Lines(server.status_address)]
        opened = [panel.next() for panel in panels]
        assert [item.mode for item in opened] == [ShareMode.OPEN, ShareMode.OPEN]
        assert all(item.fault is None and item.device == "/dev/ttyACM0" for item in opened)
        one = TcpTransport(server.address)
        two = TcpTransport(server.address)
        one.write(b"\xa0\x01")
        assert _bytes(one, 0.3) == b""
        assert _bytes(two, 0.3) == b""
        assert bytes(sink.seen) == b"\xa0\x01"
    finally:
        _close_all(server, one, two, panels)


def test_a_missing_port_at_start_is_not_echoed_to_either_panel() -> None:
    server = ShareServer(
        0,
        device="/dev/ttyACM0",
        fault="/dev/ttyACM0 kan inte öppnas: finns inte.",
    )
    one: TcpTransport | None = None
    two: TcpTransport | None = None
    panels: list[Lines] = []
    try:
        server.start()
        panels = [Lines(server.status_address), Lines(server.status_address)]
        found = [panel.next() for panel in panels]
        assert [item.mode for item in found] == [ShareMode.MISSING, ShareMode.MISSING]
        assert all(
            item.fault is not None and "ekar inte lokalt" in item.fault and item.seq == found[0].seq
            for item in found
        )
        one = TcpTransport(server.address)
        two = TcpTransport(server.address)
        one.write(b"\xa0\x01")
        two.write(b"\xa0\x02")
        assert _bytes(one, 0.3) == b""
        assert _bytes(two, 0.3) == b""
    finally:
        _close_all(server, one, two, panels)


def test_a_write_error_with_both_panels_connected_is_not_echoed() -> None:
    port = Port()
    server = ShareServer(0, port, device="/dev/ttyACM0")
    one: TcpTransport | None = None
    two: TcpTransport | None = None
    panels: list[Lines] = []
    try:
        server.start()
        panels = [Lines(server.status_address), Lines(server.status_address)]
        assert all(panel.next().mode == ShareMode.OPEN for panel in panels)
        one = TcpTransport(server.address)
        two = TcpTransport(server.address)
        one.write(b"AB")
        assert _bytes(one) == b"AB"
        assert _bytes(two) == b"AB"
        port.fail = "write"
        one.write(b"CD")
        assert _bytes(one, 0.4) == b""
        assert _bytes(two, 0.4) == b""
        assert bytes(port.seen) == b"AB"
        broken = [panel.next() for panel in panels]
        assert [item.mode for item in broken] == [ShareMode.BROKEN, ShareMode.BROKEN]
        assert all(item.fault is not None and "skrivfel" in item.fault for item in broken)
        two.write(b"EF")
        assert _bytes(one, 0.3) == b""
        assert _bytes(two, 0.3) == b""
    finally:
        _close_all(server, one, two, panels)


def test_a_read_error_with_both_panels_connected_is_not_echoed() -> None:
    port = Port()
    server = ShareServer(0, port, device="/dev/ttyACM0")
    one: TcpTransport | None = None
    two: TcpTransport | None = None
    panels: list[Lines] = []
    try:
        server.start()
        panels = [Lines(server.status_address), Lines(server.status_address)]
        assert all(panel.next().mode == ShareMode.OPEN for panel in panels)
        one = TcpTransport(server.address)
        two = TcpTransport(server.address)
        one.write(b"AB")
        assert _bytes(one) == b"AB"
        assert _bytes(two) == b"AB"
        port.fail = "read"
        broken = [panel.next() for panel in panels]
        assert [item.mode for item in broken] == [ShareMode.BROKEN, ShareMode.BROKEN]
        assert all(item.fault is not None and "läsfel" in item.fault for item in broken)
        two.write(b"EF")
        assert _bytes(one, 0.3) == b""
        assert _bytes(two, 0.3) == b""
        assert b"EF" not in port.seen
    finally:
        _close_all(server, one, two, panels)


def test_reconnecting_does_not_send_what_was_dropped() -> None:
    """The port comes back empty. Bytes from the break are not written, and the line is new."""
    fresh = Port()
    ready = {"go": False}

    def opener() -> Transport:
        if not ready["go"]:
            raise TransportError("borta")
        return fresh

    server = ShareServer(0, device="/dev/ttyACM0", fault="saknas", opener=opener, retry=0.05)
    one: TcpTransport | None = None
    panels: list[Lines] = []
    try:
        server.start()
        panels = [Lines(server.status_address), Lines(server.status_address)]
        assert all(panel.next().mode == ShareMode.MISSING for panel in panels)
        one = TcpTransport(server.address)
        one.write(b"OLD")
        assert _bytes(one, 0.2) == b""
        ready["go"] = True
        opened = [_wait_mode(panel, ShareMode.OPEN) for panel in panels]
        assert opened[0].seq > 0 and opened[1].seq == opened[0].seq
        assert bytes(fresh.seen) == b""
        one.write(b"NEW")
        assert _bytes(one) == b"NEW"
        assert bytes(fresh.seen) == b"NEW"
    finally:
        _close_all(server, one, None, panels)


def test_both_panels_show_missing_broken_and_the_return(tmp_path: Path) -> None:
    """Both TKLs read the line. A command is not what puts the text on the panel."""
    port = Port()
    server = ShareServer(0, port, device="/dev/ttyACM0")
    clients: list[TestClient] = []
    try:
        server.start()
        clients = [
            _panel(tmp_path / "a", server.address, server.status_address),
            _panel(tmp_path / "b", server.address, server.status_address),
        ]
        for client in clients:
            _wait_share(client, ShareMode.OPEN)
            answer = client.post(K + "/connect", json={"type": "locobuffer", "port": "gemensamt"})
            assert answer.status_code == 200, answer.text
            _until_idle(client)
        live = [client.get(K).json() for client in clients]
        assert all(item["loconet"]["connected"] is True for item in live)
        assert all("/dev/ttyACM0" in (item["loconet"]["label"] or "") for item in live)
        assert all(_layout(client) for client in clients)
        port.fail = "write"
        gone = TcpTransport(server.address)
        try:
            gone.write(b"\xa0\x09")
            assert _bytes(gone, 0.3) == b""
        finally:
            gone.close()
        broken = [
            _view(
                client,
                lambda loc, _whole: (
                    loc.get("connected") is False and "skrivfel" in str(loc.get("error") or "")
                ),
            )
            for client in clients
        ]
        assert all("ekar inte lokalt" in item["loconet"]["error"] for item in broken)
        assert all(not _layout(client) for client in clients)
        arrived = Port()
        server.attach(arrived)
        back = [
            _view(client, lambda _loc, whole: "är tillbaka" in str(whole.get("message") or ""))
            for client in clients
        ]
        assert all(item["loconet"]["connected"] is False for item in back)
        assert all("Inget gammalt kommando" in (item["message"] or "") for item in back)
        for client in clients:
            _service(client).pump()
        assert bytes(arrived.seen) == b""
    finally:
        _close_panels(clients, server)


def test_both_panels_show_a_missing_buffer_before_any_command(tmp_path: Path) -> None:
    server = ShareServer(
        0,
        device="/dev/ttyACM0",
        fault="/dev/ttyACM0 kan inte öppnas: finns inte.",
    )
    clients: list[TestClient] = []
    try:
        server.start()
        clients = [
            _panel(tmp_path / "a", server.address, server.status_address),
            _panel(tmp_path / "b", server.address, server.status_address),
        ]
        shown = [
            _view(
                client,
                lambda loc, _whole: (
                    loc.get("connected") is False
                    and "ekar inte lokalt" in str(loc.get("error") or "")
                ),
            )
            for client in clients
        ]
        assert shown[0]["loconet"]["error"] == shown[1]["loconet"]["error"]
        assert all(not _layout(client) for client in clients)
        refused = clients[0].post(K + "/connect", json={"type": "locobuffer", "port": "gemensamt"})
        assert refused.status_code == 409
        assert "ekar inte lokalt" in refused.json()["detail"]
        one = TcpTransport(server.address)
        try:
            one.write(b"\xa0\x01")
            assert _bytes(one, 0.3) == b""
        finally:
            one.close()
    finally:
        _close_panels(clients, server)


def test_prova_still_connects_when_the_buffer_is_missing(tmp_path: Path) -> None:
    """The pretend LocoNet is Prova. A missing LocoBuffer does not take its place."""
    server = ShareServer(0, device="/dev/ttyACM0", fault="saknas")
    clients: list[TestClient] = []
    try:
        server.start()
        clients = [_panel(tmp_path / "a", server.address, server.status_address)]
        _view(
            clients[0],
            lambda loc, _whole: "ekar inte lokalt" in str(loc.get("error") or ""),
        )
        answer = clients[0].post(K + "/connect", json={"type": "pretend"})
        assert answer.status_code == 200, answer.text
        body = answer.json()
        assert body["loconet"]["connected"] is True
        assert body["loconet"]["type"] == "pretend"
        assert body["loconet"]["label"] == "LocoNet ej ansluten · låtsas-LocoNet"
        assert not _layout(clients[0])
    finally:
        _close_panels(clients, server)


def test_both_panels_call_the_shared_bus_local_until_a_buffer_is_open(tmp_path: Path) -> None:
    server = ShareServer(0)
    clients: list[TestClient] = []
    try:
        server.start()
        clients = [
            _panel(tmp_path / "a", server.address, server.status_address),
            _panel(tmp_path / "b", server.address, server.status_address),
        ]
        for client in clients:
            _wait_share(client, ShareMode.LOCAL)
            answer = client.post(K + "/connect", json={"type": "locobuffer", "port": "gemensamt"})
            assert answer.status_code == 200, answer.text
            _until_idle(client)
        shown = [client.get(K).json() for client in clients]
        assert all((item["loconet"]["label"] or "").startswith("Lokal provbuss") for item in shown)
        assert all(item["loconet"]["connected"] is True for item in shown)
        assert all(not _layout(client) for client in clients)
    finally:
        _close_panels(clients, server)


def _panel(path: Path, address: str, status: str) -> TestClient:
    base = settings_for(address, status)
    settings = Settings(
        background=False,
        opener=base.opener,
        listing=base.listing,
        share=base.share,
        stop_share=base.stop_share,
        discover_seconds=0.05,
        reply_seconds=0.05,
        movement=0.0,
    )
    client = TestClient(create_app(path, loconet_settings=settings, discover=lambda: NOWHERE))
    assert set_up(client).status_code == 201
    with_model(client)
    return client


def _service(client: TestClient) -> Any:
    return cast(Any, client).app.state.loconet


def _layout(client: TestClient) -> bool:
    return bool(_service(client).on_layout)


def _wait_share(client: TestClient, mode: ShareMode) -> None:
    end = time.monotonic() + 3
    last: Any = None
    share = _service(client).settings.share
    while time.monotonic() < end:
        last = share() if share is not None else None
        if last is not None and last.mode == mode:
            return
        time.sleep(0.02)
    raise AssertionError(last)


def _view(client: TestClient, ready: ViewReady) -> Any:
    end = time.monotonic() + 3
    last: Any = None
    while time.monotonic() < end:
        response = client.get(K)
        assert response.status_code == 200, response.text
        body = response.json()
        last = body
        loconet = body.get("loconet")
        if isinstance(loconet, dict) and ready(loconet, body):
            return body
        time.sleep(0.02)
    raise AssertionError(last)


def _until_idle(client: TestClient) -> None:
    service = _service(client)
    end = time.monotonic() + 2
    while time.monotonic() < end:
        service.pump()
        link = service.link
        if link is None or link.idle:
            return
        time.sleep(0.01)
    raise AssertionError("ekot kom inte")


def _bytes(transport: TcpTransport, timeout: float = 2.0) -> bytes:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        got = transport.read(0.05)
        if got:
            return got
    return b""


def _wait_mode(panel: Lines, mode: ShareMode) -> ShareStatus:
    end = time.monotonic() + 3
    last: ShareStatus | None = None
    while time.monotonic() < end:
        last = panel.next()
        if last.mode == mode:
            return last
    raise AssertionError(last)


def _close_panels(clients: list[TestClient], server: ShareServer) -> None:
    for client in clients:
        _service(client).close()
        client.close()
    server.close()


def _close_all(
    server: ShareServer,
    one: TcpTransport | None,
    two: TcpTransport | None,
    panels: list[Lines],
) -> None:
    if one is not None:
        one.close()
    if two is not None:
        two.close()
    for panel in panels:
        panel.close()
    server.close()

"""One LocoNet for every local TKL on this Pi (STV-40).

The stations talk to this process on 127.0.0.1. What one of them sends, the others see.
Three states stay apart, because a connection to this process is not contact with the layout:

- local: no LocoBuffer is named. The bytes are a test bus between the stations, and the
  sender's echo is made here.
- open: a LocoBuffer is named and the port is open. A station's bytes go only to the port.
  The port's echo is what every station waits for. Nothing is echoed here.
- missing or broken: a LocoBuffer is named but the port could not be opened, or a later read
  or write failed. The bytes are dropped. They are not echoed locally, and they are not kept
  to be sent when the port comes back.

A second socket on this computer tells every station which of those it is, as a fresh line.
The line moves when the port does, not when a station sends a command. No station is named
here (RS13).
"""

from __future__ import annotations

import contextlib
import json
import select
import socket
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from enum import StrEnum

from contracts.tkl import LoconetType
from tkl.loconet.service import BusState, Settings
from tkl.loconet.transports import (
    CHUNK,
    Port,
    Transport,
    TransportError,
    open_port,
)

SHARE_PORT = 8210
"""The shared bus on this computer. The station processes use 8090 and up."""

LOCAL_LABEL = "Lokal provbuss mellan ställverken. Ingen LocoBuffer är ansluten."
RETRY_SECONDS = 2.0
"""How often a missing or broken LocoBuffer is opened again. Nothing queued is sent."""


class ShareMode(StrEnum):
    """What the stations are sharing. A connection to this process is not a mode of its own."""

    LOCAL = "local"
    OPEN = "open"
    MISSING = "missing"
    BROKEN = "broken"


def missing_text(device: str, reason: str) -> str:
    """The port was named and could not be opened. Shown on both panels."""
    lead = reason.strip() or f"LocoBuffern på {device} saknas."
    return f"{lead} Den fysiska bussen är inte ansluten, och ställverken ekar inte lokalt."


def broken_text(device: str | None, reason: str) -> str:
    """A later read or write failed. Shown on both panels."""
    where = f" på {device}" if device else ""
    detail = f": {reason.strip()}" if reason.strip() else ""
    return (
        f"LocoNet bröts{where}{detail}. "
        "Den fysiska bussen är inte ansluten, och ställverken ekar inte lokalt."
    )


def back_text(device: str | None) -> str:
    """The port is open again. Nothing from before the break is sent."""
    where = f" på {device}" if device else ""
    return (
        f"LocoBuffern{where} är tillbaka. Anslut igen i Koppla in. "
        "Inget gammalt kommando skickas, och ställverket väntar på ny återkoppling."
    )


@dataclass(frozen=True)
class ShareStatus(BusState):
    """One fresh line. ``seq`` moves when the port does, not when a command is sent."""

    @classmethod
    def parse(cls, line: str) -> ShareStatus:
        body = json.loads(line)
        device = body.get("device")
        fault = body.get("fault")
        return cls(
            int(body["seq"]),
            ShareMode(str(body["mode"])),
            device if isinstance(device, str) else None,
            fault if isinstance(fault, str) else None,
        )


class TcpTransport:
    """A station's side of the shared bus: bytes in, bytes out, nothing framed here."""

    label = "Gemensamt LocoNet"

    def __init__(self, address: str) -> None:
        host, separator, port = address.rpartition(":")
        if separator != ":" or not host or not port.isdigit():
            raise TransportError("Det gemensamma LocoNet har ingen adress.")
        try:
            self._sock = socket.create_connection((host, int(port)), timeout=5)
        except OSError as error:
            raise TransportError(f"Det gemensamma LocoNet på {address} svarar inte.") from error
        self._sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        self._sock.setblocking(False)

    def write(self, data: bytes) -> None:
        if not _send(self._sock, data):
            raise TransportError("Det gemensamma LocoNet bröts.")

    def read(self, timeout: float) -> bytes:
        readable, _, _ = select.select([self._sock], [], [], timeout)
        if not readable:
            return b""
        try:
            data = self._sock.recv(CHUNK)
        except BlockingIOError:
            return b""
        except OSError as error:
            raise TransportError(f"Det gemensamma LocoNet: {error}.") from error
        if not data:
            raise TransportError("Det gemensamma LocoNet bröts.")
        return data

    def close(self) -> None:
        with contextlib.suppress(OSError):
            self._sock.close()


class StatusWatch:
    """The latest line from the share process. Read this, not the commands a panel sent."""

    def __init__(self, address: str) -> None:
        self._address = address
        self._lock = threading.Lock()
        self._latest: ShareStatus | None = None
        self._stop = threading.Event()
        self._sock: socket.socket | None = None
        self._thread = threading.Thread(target=self._run, name="loconet-status", daemon=True)
        self._thread.start()

    def latest(self) -> ShareStatus | None:
        with self._lock:
            return self._latest

    def close(self) -> None:
        self._stop.set()
        sock = self._sock
        if sock is not None:
            with contextlib.suppress(OSError):
                sock.close()
        self._thread.join(timeout=2)

    def _run(self) -> None:
        while not self._stop.is_set():
            host, separator, port = self._address.rpartition(":")
            if separator != ":" or not port.isdigit():
                return
            try:
                sock = socket.create_connection((host, int(port)), timeout=2)
            except OSError:
                if self._stop.wait(0.2):
                    return
                continue
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            sock.setblocking(False)
            self._sock = sock
            buf = bytearray()
            try:
                while not self._stop.is_set():
                    try:
                        readable, _, _ = select.select([sock], [], [], 0.2)
                    except (OSError, ValueError):
                        break
                    if not readable:
                        continue
                    try:
                        data = sock.recv(CHUNK)
                    except BlockingIOError:
                        continue
                    except OSError:
                        break
                    if not data:
                        break
                    buf += data
                    while b"\n" in buf:
                        line, _, rest = bytes(buf).partition(b"\n")
                        buf = bytearray(rest)
                        self._keep(line)
            finally:
                self._sock = None
                with contextlib.suppress(OSError):
                    sock.close()

    def _keep(self, line: bytes) -> None:
        text = line.decode("utf-8", errors="replace").strip()
        if not text:
            return
        try:
            found = ShareStatus.parse(text)
        except (ValueError, KeyError, json.JSONDecodeError):
            return
        with self._lock:
            if self._latest is None or found.seq >= self._latest.seq:
                self._latest = found


def settings_for(address: str, status: str | None = None) -> Settings:
    """Koppla in reaches the shared bus, and still offers the pretend LocoNet for Prova.

    Without a status address the bus is the local test bus: it is not reported as a
    LocoBuffer that is open. ``hemma`` always passes the status address.
    """
    watch = StatusWatch(status) if status else None

    def opener(kind: LoconetType, port: str, channel: int) -> Transport:
        del kind, port, channel
        return TcpTransport(address)

    def listing() -> list[Port]:
        return [Port(LoconetType.LOCOBUFFER, "gemensamt", "Gemensamt LocoNet")]

    def share() -> ShareStatus | None:
        if watch is None:
            return ShareStatus(0, ShareMode.LOCAL, None, None)
        return watch.latest()

    def stop() -> None:
        if watch is not None:
            watch.close()

    return Settings(opener=opener, listing=listing, share=share, stop_share=stop)


def open_device(device: str) -> Transport:
    """The one LocoBuffer. TransportError when the port cannot be opened."""
    return open_port(LoconetType.LOCOBUFFER, device)


class ShareServer:
    """Fans bytes out between the stations, and to the LocoBuffer when one is open.

    With an open port, a station's bytes go only to the port. The port's echo is then sent
    to every station, so the sender sees the echo once and the others see the bus. Without a
    named port, the bytes are sent back to the sender as that echo, and to the others. A
    named port that is missing, or that fails a read or a write, does not fall back to that
    echo, and the bytes are not kept for later.
    """

    def __init__(
        self,
        port: int = SHARE_PORT,
        upstream: Transport | None = None,
        *,
        device: str | None = None,
        opener: Callable[[], Transport] | None = None,
        fault: str | None = None,
        retry: float = RETRY_SECONDS,
    ) -> None:
        self.port = port
        self._device = device or None
        self._opener = opener
        self._retry = retry
        self._tried = time.monotonic()
        self._upstream = upstream
        self._clients: list[socket.socket] = []
        self._status_clients: list[socket.socket] = []
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._server: socket.socket | None = None
        self._status: socket.socket | None = None
        self.address = ""
        self.status_address = ""
        if upstream is not None:
            self._mode = ShareMode.OPEN
            self._fault: str | None = None
        elif self._device:
            self._mode = ShareMode.MISSING
            self._fault = missing_text(self._device, fault or "")
        else:
            self._mode = ShareMode.LOCAL
            self._fault = None
        self._seq = 0

    def start(self) -> str:
        data = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        status = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            for sock in (data, status):
                sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            data.bind(("127.0.0.1", self.port))
            status.bind(("127.0.0.1", 0))
            data.listen(64)
            status.listen(64)
            data.setblocking(False)
            status.setblocking(False)
        except OSError:
            data.close()
            status.close()
            raise
        self._server = data
        self._status = status
        host, bound = data.getsockname()
        self.address = f"{host}:{bound}"
        status_host, status_bound = status.getsockname()
        self.status_address = f"{status_host}:{status_bound}"
        self._thread = threading.Thread(target=self._run, name="loconet-share", daemon=True)
        self._thread.start()
        return self.address

    def close(self) -> None:
        self._stop.set()
        for sock in (self._server, self._status):
            if sock is not None:
                with contextlib.suppress(OSError):
                    sock.close()
        thread = self._thread
        if thread is not None:
            thread.join(timeout=2)
        with self._lock:
            clients = [*self._clients, *self._status_clients]
            self._clients.clear()
            self._status_clients.clear()
            upstream = self._upstream
            self._upstream = None
        for client in clients:
            _drop(client)
        if upstream is not None:
            upstream.close()

    def attach(self, upstream: Transport) -> None:
        """The port is open again. Bytes from before this are not written."""
        self._adopt(upstream)

    def _run(self) -> None:
        server = self._server
        status = self._status
        if server is None or status is None:
            return
        while not self._stop.is_set():
            self._retry_open()
            with self._lock:
                clients = list(self._clients)
            watch: list[socket.socket] = [server, status, *clients]
            try:
                readable, _, _ = select.select(watch, [], [], 0.2)
            except (OSError, ValueError):
                break
            if server in readable:
                self._accept(server)
            if status in readable:
                self._accept_status(status)
            for sock in readable:
                if sock is not server and sock is not status:
                    self._from_client(sock)
            self._from_upstream()

    def _retry_open(self) -> None:
        with self._lock:
            mode = self._mode
            opener = self._opener
        if mode not in (ShareMode.MISSING, ShareMode.BROKEN) or opener is None:
            return
        now = time.monotonic()
        if now - self._tried < self._retry:
            return
        self._tried = now
        try:
            opened = opener()
        except TransportError:
            return
        self._adopt(opened)

    def _adopt(self, upstream: Transport) -> None:
        with self._lock:
            previous = self._mode
            old = self._upstream
            self._upstream = upstream
            self._mode = ShareMode.OPEN
            self._fault = None
            self._seq += 1
            payload = self._line()
            clients = list(self._status_clients)
            device = self._device
        if old is not None and old is not upstream:
            old.close()
        self._tell(clients, payload)
        if previous in (ShareMode.MISSING, ShareMode.BROKEN):
            where = f" på {device}" if device else ""
            print(f"LocoBuffern{where} är tillbaka.", flush=True)

    def _accept(self, server: socket.socket) -> None:
        while True:
            try:
                conn, _ = server.accept()
            except BlockingIOError:
                return
            except OSError:
                return
            conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            conn.setblocking(False)
            with self._lock:
                self._clients.append(conn)

    def _accept_status(self, server: socket.socket) -> None:
        while True:
            try:
                conn, _ = server.accept()
            except BlockingIOError:
                return
            except OSError:
                return
            conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            conn.setblocking(False)
            with self._lock:
                self._status_clients.append(conn)
                payload = self._line()
            if not _send(conn, payload):
                with self._lock:
                    self._status_clients = [
                        item for item in self._status_clients if item is not conn
                    ]
                _drop(conn)

    def _from_client(self, sock: socket.socket) -> None:
        try:
            data = sock.recv(CHUNK)
        except BlockingIOError:
            return
        except OSError:
            data = b""
        if not data:
            with self._lock:
                self._clients = [item for item in self._clients if item is not sock]
            _drop(sock)
            return
        with self._lock:
            mode = self._mode
            upstream = self._upstream
        if mode != ShareMode.OPEN or upstream is None:
            if mode == ShareMode.LOCAL:
                self._broadcast(data)
            return
        try:
            upstream.write(data)
        except TransportError as error:
            self._lose(upstream, broken_text(self._device, str(error)))

    def _from_upstream(self) -> None:
        with self._lock:
            upstream = self._upstream
            mode = self._mode
        if upstream is None or mode != ShareMode.OPEN:
            return
        try:
            data = upstream.read(0)
        except TransportError as error:
            self._lose(upstream, broken_text(self._device, str(error)))
            return
        if data:
            self._broadcast(data)

    def _lose(self, upstream: Transport, fault: str) -> None:
        with self._lock:
            if self._upstream is not upstream:
                return
            self._upstream = None
            self._mode = ShareMode.BROKEN
            self._fault = fault
            self._seq += 1
            payload = self._line()
            clients = list(self._status_clients)
        upstream.close()
        self._tell(clients, payload)
        print(fault, flush=True)

    def _broadcast(self, data: bytes) -> None:
        with self._lock:
            clients = list(self._clients)
        dead: list[socket.socket] = []
        for client in clients:
            if not _send(client, data):
                dead.append(client)
        if not dead:
            return
        with self._lock:
            self._clients = [item for item in self._clients if item not in dead]
        for client in dead:
            _drop(client)

    def _line(self) -> bytes:
        body = {
            "seq": self._seq,
            "mode": self._mode.value,
            "device": self._device,
            "fault": self._fault,
        }
        return (json.dumps(body, ensure_ascii=False) + "\n").encode()

    def _tell(self, clients: list[socket.socket], payload: bytes) -> None:
        dead: list[socket.socket] = []
        for client in clients:
            if not _send(client, payload):
                dead.append(client)
        if not dead:
            return
        with self._lock:
            self._status_clients = [item for item in self._status_clients if item not in dead]
        for client in dead:
            _drop(client)


def _send(sock: socket.socket, data: bytes) -> bool:
    view = memoryview(data)
    while view:
        try:
            sent = sock.send(view)
        except BlockingIOError:
            try:
                _, writable, _ = select.select([], [sock], [], 1)
            except OSError:
                return False
            if not writable:
                return False
            continue
        except OSError:
            return False
        if sent == 0:
            return False
        view = view[sent:]
    return True


def _drop(sock: socket.socket) -> None:
    with contextlib.suppress(OSError):
        sock.close()

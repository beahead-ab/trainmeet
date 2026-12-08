"""One LocoNet for every local TKL on this Pi (STV-40).

The stations talk to this process on 127.0.0.1. What one of them sends, the others see.
When a LocoBuffer is named, this process is the only one that opens the serial port, and
its echo is what every station waits for. No station is named here (RS13).
"""

from __future__ import annotations

import contextlib
import select
import socket
import threading

from contracts.tkl import LoconetType
from tkl.loconet.service import Settings
from tkl.loconet.transports import (
    CHUNK,
    Port,
    Transport,
    TransportError,
    open_port,
)

SHARE_PORT = 8210
"""The shared bus on this computer. The station processes use 8090 and up."""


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


def settings_for(address: str) -> Settings:
    """Koppla in reaches the shared bus, and still offers the pretend LocoNet for Prova."""

    def opener(kind: LoconetType, port: str, channel: int) -> Transport:
        del kind, port, channel
        return TcpTransport(address)

    def listing() -> list[Port]:
        return [Port(LoconetType.LOCOBUFFER, "gemensamt", "Gemensamt LocoNet")]

    return Settings(opener=opener, listing=listing)


def open_device(device: str) -> Transport:
    """The one LocoBuffer. TransportError when the port cannot be opened."""
    return open_port(LoconetType.LOCOBUFFER, device)


class ShareServer:
    """Fans bytes out between the stations, and to the LocoBuffer when one is open.

    With a device, a station's bytes go only to the device. The device's echo is then
    sent to every station, so the sender sees the echo once and the others see the bus.
    Without a device, the bytes are sent back to the sender as that echo, and to the others.
    """

    def __init__(self, port: int = SHARE_PORT, upstream: Transport | None = None) -> None:
        self.port = port
        self._upstream = upstream
        self._clients: list[socket.socket] = []
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._server: socket.socket | None = None
        self.address = ""

    def start(self) -> str:
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind(("127.0.0.1", self.port))
            sock.listen(64)
            sock.setblocking(False)
        except OSError:
            sock.close()
            raise
        self._server = sock
        host, bound = sock.getsockname()
        self.address = f"{host}:{bound}"
        self._thread = threading.Thread(target=self._run, name="loconet-share", daemon=True)
        self._thread.start()
        return self.address

    def close(self) -> None:
        self._stop.set()
        server = self._server
        if server is not None:
            with contextlib.suppress(OSError):
                server.close()
        thread = self._thread
        if thread is not None:
            thread.join(timeout=2)
        for client in list(self._clients):
            _drop(client)
        self._clients.clear()
        upstream = self._upstream
        if upstream is not None:
            upstream.close()
            self._upstream = None

    def _run(self) -> None:
        server = self._server
        if server is None:
            return
        while not self._stop.is_set():
            watch: list[socket.socket] = [server, *self._clients]
            try:
                readable, _, _ = select.select(watch, [], [], 0.2)
            except (OSError, ValueError):
                break
            if server in readable:
                self._accept(server)
            for sock in readable:
                if sock is not server:
                    self._from_client(sock)
            self._from_upstream()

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
            self._clients.append(conn)

    def _from_client(self, sock: socket.socket) -> None:
        try:
            data = sock.recv(CHUNK)
        except BlockingIOError:
            return
        except OSError:
            data = b""
        if not data:
            self._clients = [item for item in self._clients if item is not sock]
            _drop(sock)
            return
        upstream = self._upstream
        if upstream is not None:
            try:
                upstream.write(data)
            except TransportError:
                self._upstream = None
                upstream.close()
                self._broadcast(data)
            return
        self._broadcast(data)

    def _from_upstream(self) -> None:
        upstream = self._upstream
        if upstream is None:
            return
        try:
            data = upstream.read(0)
        except TransportError:
            self._upstream = None
            upstream.close()
            return
        if data:
            self._broadcast(data)

    def _broadcast(self, data: bytes) -> None:
        dead: list[socket.socket] = []
        for client in self._clients:
            if not _send(client, data):
                dead.append(client)
        if dead:
            self._clients = [item for item in self._clients if item not in dead]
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

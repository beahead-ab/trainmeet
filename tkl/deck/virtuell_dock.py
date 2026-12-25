"""A virtual Network Dock with a Stream Deck XL, for tests and the browser check (SD57, SD58).

It speaks the dock's own protocol: DNS-SD when asked, CORA on the dock's port, and on the
deck's port the XL's own USB reports wrapped in CORA. TKL's client and python-elgato-streamdeck
run as they do against a real dock. What this cannot show is how the text reads on a real XL
and how the keys feel; that waits for a real deck (SD58).

    python -m tkl.deck.virtuell_dock --kontroll 8791 --mdns

prints `klar <port>` when the dock is listening. `--kontroll` is a small page on this computer
only: the check presses a key, unplugs the deck and reads what the XL shows.
"""

from __future__ import annotations

import argparse
import contextlib
import io
import json
import socket
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from PIL import Image

from tkl.deck import cora

XL = 0x008F
VENDOR = 0x0FD9
KEYS = 32
PACKET = 1024


class Dock:
    """One Network Dock and the XL plugged into it, on this computer."""

    def __init__(self, serial: str = "VIRTUELLT-DOCK", product: int = XL, keys: int = KEYS) -> None:
        self.serial = serial
        self.product = product
        self.vendor = VENDOR
        self.keys = keys
        self.plugged = True
        self.silent = False
        """Without power: the connections stand open, and nothing comes."""
        self.brightness: int | None = None
        self.resets = 0
        self.ritade = 0
        self.fel: list[str] = []
        self.images: dict[int, Image.Image] = {}
        self.primary_port = 0
        self.secondary_port = 0
        self._parts: dict[int, dict[str, Any]] = {}
        self._down = bytearray(keys)
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._primaries: list[_Peer] = []
        self._secondaries: list[_Peer] = []
        self._servers: list[socket.socket] = []
        self._http: ThreadingHTTPServer | None = None
        self._zc: Any = None

    def start(self, *, announce: bool = False) -> None:
        primary = _listen()
        secondary = _listen()
        self._servers = [primary, secondary]
        self.primary_port = primary.getsockname()[1]
        self.secondary_port = secondary.getsockname()[1]
        self._accept(primary, "primary")
        self._accept(secondary, "secondary")
        if announce:
            self._announce()

    def stop(self) -> None:
        self._stop.set()
        for peer in self._primaries + self._secondaries:
            peer.close()
        for server in self._servers:
            with contextlib.suppress(OSError):
                server.close()
        if self._http is not None:
            self._http.shutdown()
            self._http = None
        if self._zc is not None:
            with contextlib.suppress(Exception):
                self._zc.close()
            self._zc = None

    def child(self) -> cora.Child:
        with self._lock:
            present = self.plugged
        return cora.Child(present, self.vendor, self.product, self.serial, self.secondary_port)

    def press(self, key: int, down: bool) -> None:
        """A key down or up, as the XL reports it."""
        with self._lock:
            if not 0 <= key < self.keys:
                return
            self._down[key] = 1 if down else 0
            state = bytes(self._down)
        report = bytearray(4 + self.keys)
        report[0] = 0x01
        report[2] = self.keys & 0xFF
        report[4 : 4 + self.keys] = state
        frame = cora.Frame(cora.VERBATIM, cora.WRITE, 0, bytes(report))
        for peer in list(self._secondaries):
            peer.send(frame)

    def unplug(self) -> None:
        """The deck leaves the dock: TKL is told, and the deck's port closes."""
        with self._lock:
            self.plugged = False
        self._tell()
        for peer in list(self._secondaries):
            peer.close()

    def plug(self) -> None:
        with self._lock:
            self.plugged = True
        self._tell()

    def image(self, key: int) -> Image.Image | None:
        with self._lock:
            found = self.images.get(key)
            return found.copy() if found is not None else None

    def clients(self) -> int:
        """How many have the deck's own port open: one TKL at a time (#359)."""
        with self._lock:
            return len(self._secondaries)

    def drawn(self) -> int:
        with self._lock:
            return self.ritade

    def status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "serial": self.serial,
                "plugged": self.plugged,
                "brightness": self.brightness,
                "ritade": self.ritade,
                "resets": self.resets,
                "fel": list(self.fel),
                "primar": self.primary_port,
                "sekundar": self.secondary_port,
            }

    def serve(self, port: int) -> None:
        """A page on this computer only, so a check can press the XL and see its keys."""
        dock = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                if self.path == "/status":
                    _send_json(self, dock.status())
                    return
                if self.path.startswith("/nyckel/") and self.path.endswith(".png"):
                    number = self.path.removeprefix("/nyckel/").removesuffix(".png")
                    if number.isdigit():
                        image = dock.image(int(number))
                        if image is not None:
                            out = io.BytesIO()
                            image.save(out, "PNG")
                            body = out.getvalue()
                            self.send_response(200)
                            self.send_header("Content-Type", "image/png")
                            self.send_header("Content-Length", str(len(body)))
                            self.end_headers()
                            self.wfile.write(body)
                            return
                self.send_error(404)

            def do_POST(self) -> None:
                length = int(self.headers.get("Content-Length", "0") or 0)
                raw = self.rfile.read(length) if length else b""
                try:
                    given = json.loads(raw.decode() or "{}")
                except json.JSONDecodeError:
                    given = {}
                if self.path == "/knapp":
                    dock.press(int(given.get("i", -1)), bool(given.get("ned")))
                elif self.path == "/ur":
                    dock.unplug()
                elif self.path == "/i":
                    dock.plug()
                else:
                    self.send_error(404)
                    return
                _send_json(self, dock.status())

            def log_message(self, fmt: str, *args: Any) -> None:
                del fmt, args

        server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
        self._http = server
        threading.Thread(target=server.serve_forever, name="tkl-virtuell-dock", daemon=True).start()

    def feature(self, report_id: int) -> bytes:
        """Serial number and firmware, as the XL answers a feature report."""
        out = bytearray(32)
        out[0] = report_id & 0xFF
        if report_id == 0x06:
            raw = self.serial.encode("ascii")
            out[1] = len(raw)
            out[2 : 2 + len(raw)] = raw
        elif report_id == 0x05:
            firmware = b"1.01.000"
            out[6 : 6 + len(firmware)] = firmware
        return bytes(out)

    def hid(self, report: bytes) -> None:
        """One USB report from TKL: a key's picture, the brightness, or a reset."""
        if not report:
            return
        if report[0] == 0x03 and len(report) >= 2:
            if report[1] == 0x08 and len(report) >= 3:
                with self._lock:
                    self.brightness = report[2]
            elif report[1] == 0x02:
                with self._lock:
                    self.resets += 1
                    self.images.clear()
                    self._parts.clear()
            return
        if report[0] != 0x02 or len(report) < 8 or report[1] != 0x07:
            return
        key = report[2]
        last = report[3] == 1
        length = report[4] | (report[5] << 8)
        part = report[6] | (report[7] << 8)
        if key >= self.keys:
            self._fail(f"knapp {key} finns inte på XL:et")
            return
        if length > len(report) - 8:
            self._fail(f"knapp {key}: delen säger {length} byte")
            return
        chunk = bytes(report[8 : 8 + length])
        with self._lock:
            got = self._parts.get(key)
            if part == 0 or got is None:
                got = {"next": 0, "chunks": []}
            if part != got["next"]:
                self.fel.append(f"knapp {key}: del {part} kom i fel ordning")
                self._parts.pop(key, None)
                return
            got["chunks"].append(chunk)
            got["next"] = part + 1
            if not last:
                self._parts[key] = got
                return
            self._parts.pop(key, None)
            jpeg = b"".join(got["chunks"])
        if jpeg[:2] != b"\xff\xd8":
            self._fail(f"knapp {key}: bilden är inte en JPEG")
            return
        try:
            opened = Image.open(io.BytesIO(jpeg))
            opened.load()
            # The library turns the picture both ways, because the XL's screen sits upside down.
            image = opened.transpose(Image.Transpose.FLIP_LEFT_RIGHT).transpose(
                Image.Transpose.FLIP_TOP_BOTTOM
            )
        except Exception as error:
            self._fail(f"knapp {key}: bilden går inte att läsa ({error})")
            return
        with self._lock:
            self.images[key] = image
            self.ritade += 1

    def _fail(self, text: str) -> None:
        with self._lock:
            self.fel.append(text)

    def _tell(self) -> None:
        frame = cora.Frame(0, cora.GET_REPORT, 0, cora.child_payload(self.child()))
        for peer in list(self._primaries):
            peer.send(frame)

    def _announce(self) -> None:
        from zeroconf import ServiceInfo, Zeroconf

        info = ServiceInfo(
            "_elg._tcp.local.",
            "Virtuellt Network Dock._elg._tcp.local.",
            addresses=[socket.inet_aton("127.0.0.1")],
            port=self.primary_port,
            properties={b"dt": b"215", b"sn": self.serial.encode("ascii")},
            server="virtuellt-network-dock.local.",
        )
        self._zc = Zeroconf()
        self._zc.register_service(info)

    def _accept(self, server: socket.socket, kind: str) -> None:
        def run() -> None:
            while not self._stop.is_set():
                try:
                    server.settimeout(0.5)
                    conn, _ = server.accept()
                except TimeoutError:
                    continue
                except OSError:
                    return
                peer = _Peer(self, conn, kind)
                with self._lock:
                    (self._primaries if kind == "primary" else self._secondaries).append(peer)
                peer.start()

        threading.Thread(target=run, name=f"tkl-dock-{kind}", daemon=True).start()

    def _drop(self, peer: _Peer) -> None:
        with self._lock:
            for group in (self._primaries, self._secondaries):
                if peer in group:
                    group.remove(peer)


class _Peer:
    """One TCP client of the dock, or of the XL behind it."""

    def __init__(self, dock: Dock, sock: socket.socket, kind: str) -> None:
        self.dock = dock
        self.sock = sock
        self.kind = kind
        self.alive = True
        self._buf = bytearray()
        self._write = threading.Lock()
        self._stop = threading.Event()

    def start(self) -> None:
        with contextlib.suppress(OSError):
            self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        threading.Thread(target=self._read, name="tkl-dock-peer", daemon=True).start()
        threading.Thread(target=self._ping, name="tkl-dock-ping", daemon=True).start()

    def close(self) -> None:
        self.alive = False
        self._stop.set()
        with contextlib.suppress(OSError):
            self.sock.shutdown(socket.SHUT_RDWR)
        with contextlib.suppress(OSError):
            self.sock.close()
        self.dock._drop(self)

    def send(self, frame: cora.Frame) -> None:
        data = cora.encode(frame)
        with self._write:
            if not self.alive:
                return
            try:
                self.sock.sendall(data)
            except OSError:
                self.alive = False

    def _ping(self) -> None:
        """The dock speaks first and keeps speaking. A client that never answers is dropped
        by a real dock after about five seconds; here the keepalive is what tells the client
        the socket is a dock."""
        number = 0
        while self.alive and not self._stop.is_set():
            body = bytearray(32)
            body[0] = 0x01
            body[1] = 0x0A
            body[5] = 1
            if not self.dock.silent:
                self.send(cora.Frame(0, 0, number & 0xFFFFFF, bytes(body)))
            number += 1
            if self._stop.wait(1.0):
                break

    def _read(self) -> None:
        try:
            while self.alive:
                try:
                    chunk = self.sock.recv(4096)
                except OSError:
                    break
                if not chunk:
                    break
                self._buf.extend(chunk)
                while self.alive:
                    frame = cora.take(self._buf)
                    if frame is None:
                        break
                    self._on(frame)
        except cora.Broken:
            self.dock._fail("en klient talade inte CORA")
        finally:
            self.close()

    def _on(self, frame: cora.Frame) -> None:
        if self.dock.silent:
            return
        payload = frame.payload
        if cora.keepalive_of(payload) is not None or payload[:2] == b"\x03\x1a":
            return
        if self.kind == "primary":
            if payload[:2] == bytes((0x03, cora.CHILD)):
                self.send(
                    cora.Frame(
                        0, cora.GET_REPORT, frame.message_id, cora.child_payload(self.dock.child())
                    )
                )
            elif payload[:2] == b"\x03\x80":
                self.send(cora.Frame(0, cora.GET_REPORT, frame.message_id, cora.identity_payload()))
            return
        if frame.hid_op == cora.GET_REPORT and frame.flags & cora.VERBATIM and payload:
            answer = self.dock.feature(payload[0])
            self.send(cora.Frame(cora.VERBATIM, cora.GET_REPORT, frame.message_id, answer))
            return
        if frame.hid_op in (cora.WRITE, cora.SEND_REPORT):
            self.dock.hid(payload)


def _listen() -> socket.socket:
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(("0.0.0.0", 0))
    server.listen(4)
    return server


def _send_json(handler: BaseHTTPRequestHandler, body: dict[str, Any]) -> None:
    raw = json.dumps(body).encode()
    handler.send_response(200)
    handler.send_header("Content-Type", "application/json")
    handler.send_header("Content-Length", str(len(raw)))
    handler.end_headers()
    handler.wfile.write(raw)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        description="Ett virtuellt Network Dock med ett Stream Deck XL."
    )
    parser.add_argument("--kontroll", type=int, default=0, help="Port för provets sida, bara här.")
    parser.add_argument("--mdns", action="store_true", help="Annonsera dockan på nätverket.")
    parser.add_argument("--serie", default="VIRTUELLT-DOCK")
    args = parser.parse_args(argv)
    dock = Dock(serial=args.serie)
    dock.start(announce=args.mdns)
    if args.kontroll:
        dock.serve(args.kontroll)
    print(f"klar {dock.primary_port}", flush=True)
    try:
        threading.Event().wait()
    finally:
        dock.stop()


if __name__ == "__main__":
    main()

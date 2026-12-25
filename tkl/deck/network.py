"""A local TKL finds a Stream Deck plugged into Elgato's Network Dock (SD57).

The dock puts the deck on the network instead of USB, so the deck can stand at the station
while TKL runs on another computer on the same network. TKL finds the dock the way Elgato's
own software does, by DNS-SD for `_elg._tcp` with `dt=215`, and an address in
`TKL_NETWORK_DOCK` when multicast does not cross (a container, another segment). It then
speaks the dock's CORA framing (tkl/deck/cora.py): the dock says which deck is plugged in and
on which port, and that port carries the deck's own USB HID reports. The deck is opened
through python-elgato-streamdeck's class for its product id, the same classes as over USB, so
Studio, Deck binds it by its serial number like a deck over USB (SD35, SD50).

Finding a deck is not having it: another local TKL on the same network sees the same docks, and
one TKL at a time steers a deck (#359, tkl/deck/binding.py).

TKL in the cloud never looks. Nothing here is tried with a real dock yet (SD58).
"""

from __future__ import annotations

import contextlib
import logging
import os
import queue
import socket
import threading
from collections.abc import Callable, Container
from dataclasses import dataclass
from typing import Any, NoReturn

from contracts.tkl import DeckModelId
from tkl.deck import cora, usb
from tkl.deck.binding import Binding

LOGGER = logging.getLogger("tkl.deck.network")
SERVICE = "_elg._tcp.local."
DOCK_KIND = b"215"
"""The TXT `dt` a Network Dock announces. A Stream Deck Studio announces itself another way."""
DEFAULT_PORT = 5343
"""The port a Network Dock listens on when nobody says otherwise."""
ENV = "TKL_NETWORK_DOCK"
UNREACHABLE = "TKL når inte Network Dock på nätverket: mDNS gick inte att läsa ({error})."
CONNECT_TIMEOUT = 2.0
QUIET = 5.0
"""A dock says that it lives about every second. One that has been silent this long is gone:
without power, or behind a broken cable. The same limit as Elgato's own library family has."""
READ_WAIT = 0.05
"""How long a deck read waits for a key before saying there was none, so closing can return."""


def addresses_from(text: str) -> list[tuple[str, int]]:
    """`värd:port` and `[ipv6]:port`, separated by commas. A missing port is 5343."""
    found: list[tuple[str, int]] = []
    for part in text.split(","):
        item = part.strip()
        if not item:
            continue
        try:
            found.append(_one_address(item))
        except ValueError:
            LOGGER.warning("Network Dock: %s är inte en adress", item)
    return found


def _one_address(item: str) -> tuple[str, int]:
    if item.startswith("["):
        end = item.find("]")
        if end < 1:
            raise ValueError(item)
        host = item[1:end]
        rest = item[end + 1 :]
        number = int(rest[1:]) if rest.startswith(":") and rest[1:].isdigit() else DEFAULT_PORT
        if not host:
            raise ValueError(item)
        return host, number
    host, sep, number_text = item.rpartition(":")
    if sep and number_text.isdigit():
        return host, int(number_text)
    return item, DEFAULT_PORT


@dataclass
class _Wait:
    match: Callable[[cora.Frame], bool]
    box: queue.Queue[bytes]


class CoraSocket:
    """One TCP connection to a dock or to the deck behind it. The dock speaks first, with a
    keepalive; this answers it. A request waits for the frame that matches it."""

    def __init__(self, host: str, port: int) -> None:
        self.host = host
        self.port = port
        self.alive = False
        self._sock: socket.socket | None = None
        self._buf = bytearray()
        self._write = threading.Lock()
        self._state = threading.Lock()
        self._pending: list[_Wait] = []
        self.inputs: queue.Queue[bytes] = queue.Queue()
        self.notes: queue.Queue[bytes] = queue.Queue()
        self.seen = threading.Event()
        self._ids = 1
        self._thread: threading.Thread | None = None

    def open(self) -> None:
        if self.alive:
            return
        sock = socket.create_connection((self.host, self.port), timeout=CONNECT_TIMEOUT)
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        sock.settimeout(QUIET)
        self._sock = sock
        self._buf.clear()
        self.alive = True
        self.seen.clear()
        self._thread = threading.Thread(
            target=self._read, name=f"tkl-network-dock-{self.port}", daemon=True
        )
        self._thread.start()

    def close(self) -> None:
        self.alive = False
        sock = self._sock
        self._sock = None
        if sock is not None:
            with contextlib.suppress(OSError):
                sock.shutdown(socket.SHUT_RDWR)
            with contextlib.suppress(OSError):
                sock.close()
        with self._state:
            for pending in self._pending:
                pending.box.put(b"")
            self._pending.clear()
        self.inputs.put(b"")
        thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout=1)
            self._thread = None

    def __del__(self) -> None:
        # A socket left to the garbage collector warns in whichever test collects it.
        with contextlib.suppress(Exception):
            self.close()

    def next_id(self) -> int:
        with self._state:
            self._ids = (self._ids + 1) & 0xFFFFFF
            return self._ids

    def send(self, frame: cora.Frame) -> None:
        data = cora.encode(frame)
        with self._write:
            sock = self._sock
            if sock is None or not self.alive:
                raise OSError("Network Dock är inte ansluten.")
            sock.sendall(data)

    def request(
        self, frame: cora.Frame, match: Callable[[cora.Frame], bool], timeout: float
    ) -> bytes:
        """Send `frame` and return the payload of the first frame `match` accepts."""
        box: queue.Queue[bytes] = queue.Queue()
        pending = _Wait(match, box)
        with self._state:
            self._pending.append(pending)
        try:
            self.send(frame)
            payload = box.get(timeout=timeout)
        except queue.Empty as error:
            raise TimeoutError("Network Dock svarade inte.") from error
        finally:
            with self._state:
                if pending in self._pending:
                    self._pending.remove(pending)
        if not self.alive and not payload:
            raise OSError("Network Dock stängde.")
        return payload

    def _read(self) -> None:
        sock = self._sock
        try:
            while self.alive and sock is not None:
                try:
                    chunk = sock.recv(4096)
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
            LOGGER.warning("Network Dock: %s:%s talade inte CORA", self.host, self.port)
        finally:
            self.alive = False
            self.seen.set()
            with self._state:
                for pending in self._pending:
                    pending.box.put(b"")
                self._pending.clear()
            self.inputs.put(b"")

    def _on(self, frame: cora.Frame) -> None:
        number = cora.keepalive_of(frame.payload)
        if number is not None:
            self.seen.set()
            try:
                self.send(cora.keepalive_ack(number, frame.message_id, frame.hid_op))
            except OSError:
                self.alive = False
            return
        with self._state:
            for index, pending in enumerate(self._pending):
                if pending.match(frame):
                    pending.box.put(frame.payload)
                    del self._pending[index]
                    return
        if frame.payload[:2] == b"\x01\x0b":
            self.notes.put(frame.payload)
        elif cora.is_input(frame.payload):
            self.inputs.put(frame.payload)


class CoraHid:
    """The deck behind a dock, as python-elgato-streamdeck's transport device: its USB reports
    go and come wrapped in CORA, and the library's own class for the product id does the rest."""

    def __init__(self, host: str, port: int, vendor: int, product: int, path: str) -> None:
        self._host = host
        self._port = port
        self._vendor = vendor
        self._product = product
        self._path = path
        self._socket: CoraSocket | None = None
        self._open = False

    def open(self) -> None:
        if self._open and self._socket is not None and self._socket.alive:
            return
        link = CoraSocket(self._host, self._port)
        link.open()
        if not link.seen.wait(CONNECT_TIMEOUT):
            link.close()
            raise TimeoutError("Network Dock hälsade inte.")
        self._socket = link
        self._open = True

    def close(self) -> None:
        self._open = False
        link = self._socket
        self._socket = None
        if link is not None:
            link.close()

    def is_open(self) -> bool:
        return self._open

    def connected(self) -> bool:
        link = self._socket
        return self._open and link is not None and link.alive

    def path(self) -> str:
        return self._path

    def vendor_id(self) -> int:
        return self._vendor

    def product_id(self) -> int:
        return self._product

    def write(self, payload: bytes | bytearray) -> int:
        self._send(cora.VERBATIM, cora.WRITE, bytes(payload))
        return len(payload)

    def write_feature(self, payload: bytes | bytearray) -> int:
        self._send(cora.VERBATIM, cora.SEND_REPORT, bytes(payload))
        return len(payload)

    def read_feature(self, report_id: int, length: int) -> bytes:
        link = self._need()
        frame = cora.Frame(
            cora.VERBATIM, cora.GET_REPORT, link.next_id(), bytes((report_id & 0xFF,))
        )

        def match(found: cora.Frame) -> bool:
            return (
                bool(found.flags & cora.VERBATIM)
                and bool(found.payload)
                and found.payload[0] == (report_id & 0xFF)
            )

        payload = link.request(frame, match, CONNECT_TIMEOUT)
        if len(payload) < length:
            payload = payload + bytes(length - len(payload))
        return payload[:length]

    def read(self, length: int) -> bytes | None:
        """The next input report, or None when the deck was quiet. None is what the library
        waits on; a dead socket raises its transport error so the reader stops."""
        link = self._socket
        if not self._open or link is None or not link.alive:
            self._dead()
        assert link is not None
        try:
            payload = link.inputs.get(timeout=READ_WAIT)
        except queue.Empty:
            if not link.alive:
                self._dead()
            return None
        if not payload or not link.alive:
            self._dead()
        if len(payload) < length:
            payload = payload + bytes(length - len(payload))
        return payload[:length]

    def _send(self, flags: int, hid_op: int, payload: bytes) -> None:
        link = self._need()
        link.send(cora.Frame(flags, hid_op, link.next_id(), payload))

    def _need(self) -> CoraSocket:
        link = self._socket
        if not self._open or link is None or not link.alive:
            self._dead()
        assert link is not None
        return link

    def _dead(self) -> NoReturn:
        from StreamDeck.Transport.Transport import TransportError

        raise TransportError("Network Dock svarar inte.")


class _Session:
    """One dock: its primary port, and the deck plugged into it, if any. With a binding the
    deck is opened only when this TKL has it (#359)."""

    def __init__(self, host: str, port: int, binding: Binding | None = None) -> None:
        self.host = host
        self.port = port
        self.binding = binding
        self.deck: str | None = None
        """The deck in the dock by its serial number, whoever steers it."""
        self.model: DeckModelId | None = None
        self.known: dict[str, str] = {}
        """Which deck each path has led to."""
        self.primary: CoraSocket | None = None
        self.device: Any = None
        self.key: tuple[int, int] | None = None
        self._said = False

    def poll(self, others: Container[str] = ()) -> Any | None:
        """The deck in the dock, if this TKL steers it. others: the decks another address has
        already led to; the same dock may be found under two."""
        self._ensure()
        assert self.primary is not None
        payload = self._child(self.primary)
        child = cora.parse_child(payload)
        if child is None or not child.present or not child.port:
            self._away()
            return None
        if child.product not in usb.PRODUCTS:
            if not self._said:
                self._said = True
                LOGGER.warning(
                    "Network Dock: produkt %04x känns inte igen och kopplas inte in", child.product
                )
            self._away()
            return None
        if not self._ours(child, others):
            self._drop()
            return None
        key = (child.product, child.port)
        if self.device is not None and self.key == key:
            return self.device
        self._drop()
        kind = usb.kinds().get(child.product)
        if kind is None:
            return None
        hid = CoraHid(self.host, child.port, usb.VENDOR, child.product, self._path(child.port))
        self.device = kind(hid)
        self.key = key
        return self.device

    def _path(self, port: int) -> str:
        """What the driver calls the deck."""
        return f"network-dock://{self.host}:{port}"

    def _ours(self, child: cora.Child, others: Container[str]) -> bool:
        """Says which deck the dock has, and whether this TKL steers it."""
        deck = usb.SERIAL.sub("", child.serial)[:64]
        if not deck:
            deck = f"dock-{child.product:04x}-" + usb.SERIAL.sub("", self.host)[-24:]
        if deck in others:
            self._drop()
            self.deck = None
            return False
        if deck != self.deck:
            self._away()
            self.deck = deck
        self.model = usb.PRODUCTS[child.product]
        self.known[self._path(child.port)] = deck
        if self.binding is None:
            return True
        self.binding.see(deck)
        return self.binding.holds(deck)

    def _away(self) -> None:
        """No deck in the dock, or another one."""
        self._drop()
        deck = self.deck
        self.deck = None
        self.model = None
        if deck is not None and self.binding is not None:
            self.binding.lost(deck)

    def close(self) -> None:
        self._away()
        primary = self.primary
        self.primary = None
        if primary is not None:
            primary.close()

    def _ensure(self) -> None:
        if self.primary is not None and self.primary.alive:
            return
        self.close()
        link = CoraSocket(self.host, self.port)
        link.open()
        if not link.seen.wait(CONNECT_TIMEOUT):
            link.close()
            raise TimeoutError("Network Dock hälsade inte.")
        self.primary = link

    def _child(self, link: CoraSocket) -> bytes:
        """The newest note the dock sent on its own, or the answer to asking it."""
        latest = b""
        while True:
            try:
                latest = link.notes.get_nowait()
            except queue.Empty:
                break
        if latest:
            return latest
        frame = cora.child_request(link.next_id())
        return link.request(frame, lambda found: found.payload[:2] == b"\x01\x0b", CONNECT_TIMEOUT)

    def _drop(self) -> None:
        device = self.device
        self.device = None
        self.key = None
        if device is not None:
            try:
                device.close()
            except Exception:
                LOGGER.debug("Network Dock: decket gick inte att stänga", exc_info=True)


class Docks:
    """The Network Docks TKL knows: those announced on the network, and those named in
    `TKL_NETWORK_DOCK`. `devices` is the finder's list of decks plugged into them, those this
    TKL steers when there is a `binding` (#359)."""

    def __init__(
        self,
        extra: list[tuple[str, int]] | None = None,
        *,
        browse: bool = True,
        binding: Binding | None = None,
    ) -> None:
        self.binding = binding
        self.extra = list(extra) if extra is not None else addresses_from(os.environ.get(ENV, ""))
        self.browse = browse
        self.problem: str | None = None
        self._sessions: dict[tuple[str, int], _Session] = {}
        self._known: dict[str, str] = {}
        self._names: set[str] = set()
        self._announced: dict[str, tuple[str, int]] = {}
        self._lock = threading.Lock()
        self._zc: Any = None
        self._browser: Any = None
        self._logged = False

    def start(self) -> None:
        """Begin listening for docks. The driver's first look does this too."""
        if not self.browse:
            return
        try:
            self._listen()
        except Exception as error:
            self.problem = UNREACHABLE.format(error=type(error).__name__)
            if not self._logged:
                self._logged = True
                LOGGER.warning("Network Dock: %s", self.problem)

    def stop(self) -> None:
        for session in list(self._sessions.values()):
            session.close()
        self._sessions.clear()
        browser = self._browser
        self._browser = None
        found = self._zc
        self._zc = None
        if browser is not None:
            try:
                browser.cancel()
            except Exception:
                LOGGER.debug("Network Dock: sökningen gick inte att stänga", exc_info=True)
        if found is not None:
            try:
                found.close()
            except Exception:
                LOGGER.debug("Network Dock: mDNS gick inte att stänga", exc_info=True)

    def devices(self) -> list[Any]:
        """Every deck plugged into a dock TKL can see, each the library's own class for it."""
        where = self._where()
        wanted = {(host, port) for host, port in where}
        for key, known in list(self._sessions.items()):
            if key not in wanted:
                known.close()
                self._sessions.pop(key, None)
        decks: list[Any] = []
        seen: set[str] = set()
        for host, port in where:
            current = self._sessions.get((host, port))
            if current is None:
                current = _Session(host, port, self.binding)
                current.known = self._known
                self._sessions[(host, port)] = current
            try:
                device = current.poll(seen)
            except Exception:
                LOGGER.info("Network Dock: %s:%s nås inte just nu", host, port, exc_info=False)
                current.close()
                self._sessions.pop((host, port), None)
                continue
            if current.deck is not None:
                seen.add(current.deck)
            if device is not None:
                decks.append(device)
        # A dock that answered is enough: mDNS failing beside a named address is not what
        # Studio shows, and a quiet network with no dock is not an error either.
        if decks or self.extra:
            self.problem = None
        return decks

    def deck_at(self, path: str) -> str | None:
        """The serial number of the deck the driver knows by its path."""
        return self._known.get(path)

    def model_of(self, deck: str) -> DeckModelId | None:
        for session in list(self._sessions.values()):
            if session.deck == deck:
                return session.model
        return None

    def _where(self) -> list[tuple[str, int]]:
        found = list(self.extra)
        if not self.browse:
            self.problem = None
            return _unique(found)
        try:
            found.extend(self._announcements())
        except Exception as error:
            self.problem = UNREACHABLE.format(error=type(error).__name__)
            if not self._logged:
                self._logged = True
                LOGGER.warning("Network Dock: %s", self.problem)
            return _unique(found)
        self.problem = None
        self._logged = False
        return _unique(found)

    def _listen(self) -> None:
        if self._zc is not None:
            return
        from zeroconf import ServiceBrowser, ServiceStateChange, Zeroconf

        def changed(
            zeroconf: Any, service_type: str, name: str, state_change: ServiceStateChange
        ) -> None:
            del zeroconf, service_type
            with self._lock:
                if state_change == ServiceStateChange.Removed:
                    self._names.discard(name)
                    self._announced.pop(name, None)
                else:
                    self._names.add(name)

        self._zc = Zeroconf()
        self._browser = ServiceBrowser(self._zc, SERVICE, handlers=[changed])

    def _announcements(self) -> list[tuple[str, int]]:
        self._listen()
        with self._lock:
            names = list(self._names)
        assert self._zc is not None
        for name in names:
            info = self._zc.get_service_info(SERVICE, name, timeout=1000)
            if info is None:
                continue
            props = info.properties or {}
            if props.get(b"dt") != DOCK_KIND:
                continue
            addresses = info.parsed_addresses()
            if not addresses or not info.port:
                continue
            with self._lock:
                self._announced[name] = (addresses[0], int(info.port))
        with self._lock:
            return list(self._announced.values())


def _unique(found: list[tuple[str, int]]) -> list[tuple[str, int]]:
    seen: dict[tuple[str, int], None] = {}
    for item in found:
        seen.setdefault(item, None)
    return list(seen)


def listen() -> Docks:
    """The docks for this process: mDNS, plus `TKL_NETWORK_DOCK` when it is set, and the other
    TKLs on the network."""
    return Docks(binding=Binding())

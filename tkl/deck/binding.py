"""One TKL at a time steers a deck in a Network Dock (SD57, #359).

Every local TKL on the network sees the same docks. Seeing a deck is not having it: before a TKL
opens one it asks the others, and only one of them gets it. The others say in Studio, Deck which
station has it, and there it can be taken over, never by itself.

Who gets the deck:

- A TKL that finds a deck no one has takes it, as a deck over USB (SD57). When two find it at the
  same moment both ask, and the one with the lower id goes first.
- A TKL that has seen the deck with another keeps its hands off it from then on, also after a
  restart and also when it is free: the other computer may just be starting again. Someone at
  the station says Använd här.
- Ta över asks the one that has it to let go. It has closed the deck when it answers, so that a
  press never reaches two stations. The one that lost it does not take it back by itself.

How they ask: each TKL announces itself with mDNS and answers one question per connection, a line
of JSON each way, on the station's own network, as open as the dock itself. A TKL that does not
answer is gone, for a dock lets go of a computer it cannot reach. One that takes the question
but says nothing may still have the deck, and keeps it. Two that were cut off from each other and
took the same deck agree when they meet again: the lower id keeps it.

Where multicast does not cross (a container, another segment) the TKLs cannot see each other, and
the dock's address belongs in one TKL only (tkl/README.md).
"""

from __future__ import annotations

import contextlib
import logging
import socket
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Final, Literal, Protocol
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, ValidationError

LOGGER = logging.getLogger("tkl.deck.binding")
SERVICE: Final = "_trainmeet-deck._tcp.local."
LINE: Final = 2048
"""A question or an answer is at most this long, in bytes."""
CONNECT: Final = 0.5
ANSWER: Final = 8.0
"""Seconds the one that has a deck gets to close it and say so."""
SETTLE: Final = 3.0
"""Seconds TKL listens for the others before it takes its first deck."""
ROUND: Final = 2.0
"""Seconds between looks at who has the decks TKL sees but does not have."""
AT_ONCE: Final = 8

State = Literal["free", "wants", "holds"]
Kind = Literal["who", "may", "take"]
At = tuple[str, int]


class Question(BaseModel):
    """who: who has the deck. may: may I have it. take: someone here takes it over."""

    model_config = ConfigDict(extra="ignore")

    tkl: str = Field(min_length=1, max_length=64)
    name: str = Field(max_length=120)
    deck: str = Field(min_length=1, max_length=64)
    ask: Kind


class Reply(BaseModel):
    model_config = ConfigDict(extra="ignore")

    tkl: str = Field(min_length=1, max_length=64)
    name: str = Field(max_length=120)
    state: State
    ok: bool


class Peers(Protocol):
    """How the TKLs on the network find each other."""

    def start(self, me: str, port: int) -> None: ...
    def stop(self) -> None: ...
    def others(self) -> dict[str, list[At]]: ...


@dataclass(frozen=True)
class Elsewhere:
    """A deck TKL sees but does not have: whether another has it now, and which."""

    deck: str
    busy: bool
    by: str


class Binding:
    """Which of the decks in the docks this TKL has. The dock's side says what it sees (`see`,
    `lost`) and asks `holds` before it opens anything; `step` does one round of asking, so that
    a test can drive it without a thread, and `start` runs it in the background."""

    def __init__(
        self,
        peers: Peers | None = None,
        *,
        settle: float = SETTLE,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.id = uuid4().hex
        self.peers: Peers = peers if peers is not None else MdnsPeers()
        self.settle = settle
        self.clock = clock
        self.name: Callable[[], str | None] = lambda: None
        self.kept: Callable[[], dict[str, str]] = dict
        self.keep: Callable[[dict[str, str]], object] = lambda now: None
        self.release: Callable[[str], object] = lambda deck: None
        self.changed: Callable[[], object] = lambda: None
        self._from = 0.0
        self._present: set[str] = set()
        self._state: dict[str, State] = {}
        self._taking: set[str] = set()
        self._agreed: dict[str, set[str]] = {}
        """Per deck TKL has, the others it has asked about it."""
        self._elsewhere: dict[str, Elsewhere] = {}
        self._lock = threading.Lock()
        self._asking = threading.Lock()
        """One round, or one take-over, at a time. Never held while another TKL is answered."""
        self._answering = threading.BoundedSemaphore(AT_ONCE)
        self._server: socket.socket | None = None
        self._stop = threading.Event()
        self._poke = threading.Event()
        self._threads: list[threading.Thread] = []

    def attach(
        self,
        *,
        name: Callable[[], str | None],
        kept: Callable[[], dict[str, str]],
        keep: Callable[[dict[str, str]], object],
        release: Callable[[str], object],
        changed: Callable[[], object],
    ) -> None:
        """name: the station here, or None before it is set up, and then no deck is taken.
        kept and keep: the decks another TKL has, with its station, over a restart. release:
        close the deck at once. changed: TKL got a deck or let one go."""
        self.name = name
        self.kept = kept
        self.keep = keep
        self.release = release
        self.changed = changed

    # --- running ---------------------------------------------------------------------------

    def listen(self) -> None:
        """Answer the others, and let them find this TKL."""
        if self._server is not None:
            return
        self._stop.clear()
        server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        server.bind(("", 0))
        server.listen(AT_ONCE)
        self._server = server
        self._run(lambda: self._serve(server), "svarar")
        try:
            self.peers.start(self.id, int(server.getsockname()[1]))
        except Exception as error:
            LOGGER.warning(
                "Network Dock: andra TKL på nätverket syns inte (%s)", type(error).__name__
            )
        self._from = self.clock() + self.settle

    def start(self) -> None:
        def run() -> None:
            self.listen()
            while not self._stop.is_set():
                try:
                    self.step()
                except Exception:  # never stop TKL
                    LOGGER.exception("Network Dock: frågan om vem som styr decket gick inte")
                self._poke.wait(ROUND)
                self._poke.clear()

        self._run(run, "vem")

    def stop(self) -> None:
        """TKL stops: the decks are free, and the others hear it."""
        self._stop.set()
        self._poke.set()
        with contextlib.suppress(Exception):
            self.peers.stop()
        server = self._server
        self._server = None
        if server is not None:
            with contextlib.suppress(OSError):
                server.shutdown(socket.SHUT_RDWR)
            server.close()
        for thread in self._threads:
            if thread is not threading.current_thread():
                thread.join(timeout=2)
        self._threads.clear()
        with self._lock:
            self._state.clear()

    def _run(self, target: Callable[[], None], what: str) -> None:
        thread = threading.Thread(target=target, name=f"tkl-dock-{what}", daemon=True)
        self._threads.append(thread)
        thread.start()

    # --- the dock's side ---------------------------------------------------------------------

    def see(self, deck: str) -> None:
        """The deck is in a dock TKL reaches."""
        with self._lock:
            if deck in self._present:
                return
            self._present.add(deck)
        self._poke.set()

    def lost(self, deck: str) -> None:
        """The deck is out of its dock, or the dock is gone."""
        with self._lock:
            self._present.discard(deck)
            self._state.pop(deck, None)
            self._elsewhere.pop(deck, None)

    def closed(self, deck: str) -> None:
        """TKL's connection to the deck ended, or could not be opened. At the next round the
        others are asked again: one of them may have it by now."""
        with self._lock:
            self._state.pop(deck, None)

    def holds(self, deck: str) -> bool:
        with self._lock:
            return self._state.get(deck) == "holds"

    def elsewhere(self) -> list[Elsewhere]:
        """The decks in the docks that another TKL has, or had last."""
        with self._lock:
            return [
                self._elsewhere[deck]
                for deck in sorted(self._present)
                if deck in self._elsewhere and self._state.get(deck) != "holds"
            ]

    # --- one round -------------------------------------------------------------------------

    def step(self) -> None:
        if self.name() is None or self.clock() < self._from:
            return
        with self._lock:
            present = sorted(self._present)
        for deck in present:
            with self._asking:
                if self.holds(deck):
                    self._meet(deck)
                elif (by := self.kept().get(deck)) is not None:
                    self._look(deck, by)
                else:
                    self._get(deck, "may")

    def take(self, deck: str) -> bool:
        """Someone here takes the deck over, or uses it again. False when another TKL took it
        at the same moment. LookupError when it is not in a dock TKL sees."""
        with self._lock:
            if deck not in self._present:
                raise LookupError(deck)
        with self._asking:
            return self.holds(deck) or self._get(deck, "take")

    def _get(self, deck: str, how: Kind) -> bool:
        """Asks everyone. The deck is ours when no one says no, and we gave way to no one
        while asking. When the one we gave way to had it already and handed it over all the
        same, no one has it, and everyone is asked again."""
        got, handed_over = self._round(deck, how)
        if not got and handed_over:
            got, _ = self._round(deck, how)
        return got

    def _round(self, deck: str, how: Kind) -> tuple[bool, bool]:
        handed_over = False
        with self._lock:
            self._state[deck] = "wants"
            if how == "take":
                self._taking.add(deck)
        asked: set[str] = set()
        no: Reply | None = None
        for tkl, at in self.peers.others().items():
            answer = self._ask(at, deck, how)
            if answer is None:
                continue
            asked.add(tkl)
            if not answer.ok:
                no = answer
                break
            handed_over = handed_over or answer.state == "holds"
        with self._lock:
            self._taking.discard(deck)
            got = no is None and self._state.get(deck) == "wants" and deck in self._present
            if got:
                self._state[deck] = "holds"
                self._agreed[deck] = asked
                self._elsewhere.pop(deck, None)
            elif self._state.get(deck) == "wants":
                self._state.pop(deck)
        if got:
            self._forget(deck)
            self.changed()
        elif no is not None and no.state == "holds":
            self._theirs(deck, no.name)
        return got, handed_over and no is None

    def _look(self, deck: str, by: str) -> None:
        """Another TKL has the deck, or had it last: which, for Studio."""
        for at in self.peers.others().values():
            answer = self._ask(at, deck, "who")
            if answer is not None and answer.state == "holds":
                self._theirs(deck, answer.name)
                return
        with self._lock:
            self._elsewhere[deck] = Elsewhere(deck, False, by)

    def _meet(self, deck: str) -> None:
        """A TKL that was not there when the deck was taken may have it too."""
        with self._lock:
            agreed = set(self._agreed.get(deck, ()))
        for tkl, at in self.peers.others().items():
            if tkl in agreed:
                continue
            answer = self._ask(at, deck, "who")
            if answer is None:
                continue
            if answer.state == "holds" and answer.tkl < self.id:
                self._yield(deck, answer.name)
                return
            with self._lock:
                self._agreed.setdefault(deck, set()).add(tkl)

    def _yield(self, deck: str, name: str) -> None:
        with self._lock:
            self._state.pop(deck, None)
        self._theirs(deck, name)
        self.release(deck)
        self.changed()

    def _theirs(self, deck: str, name: str) -> None:
        """Another TKL has the deck: it is not taken from here until someone says so."""
        with self._lock:
            self._elsewhere[deck] = Elsewhere(deck, True, name)
        now = self.kept()
        if now.get(deck) != name:
            self.keep({**now, deck: name})

    def _forget(self, deck: str) -> None:
        now = self.kept()
        if now.pop(deck, None) is not None:
            self.keep(now)

    # --- asking and answering ----------------------------------------------------------------

    def _ask(self, at: list[At], deck: str, how: Kind) -> Reply | None:
        """One question. None when no TKL answers there."""
        asked = Question(tkl=self.id, name=(self.name() or "")[:120], deck=deck, ask=how)
        for where in at:
            try:
                sock = socket.create_connection(where, timeout=CONNECT)
            except OSError:
                continue
            try:
                with sock:
                    sock.settimeout(ANSWER)
                    sock.sendall(asked.model_dump_json().encode() + b"\n")
                    return Reply.model_validate_json(_line(sock))
            except TimeoutError:
                return Reply(tkl="?", name="", state="wants", ok=False)
            except (OSError, ValidationError):
                continue
        return None

    def _serve(self, server: socket.socket) -> None:
        while not self._stop.is_set():
            try:
                sock, _ = server.accept()
            except OSError:
                return
            if not self._answering.acquire(timeout=ANSWER):
                sock.close()
                continue
            threading.Thread(
                target=self._one, args=(sock,), name="tkl-dock-svar", daemon=True
            ).start()

    def _one(self, sock: socket.socket) -> None:
        try:
            with sock:
                sock.settimeout(CONNECT * 4)
                asked = Question.model_validate_json(_line(sock))
                sock.sendall(self._answer(asked).model_dump_json().encode() + b"\n")
        except (OSError, ValidationError):
            pass  # not a TKL, or gone again
        except Exception:
            LOGGER.exception("Network Dock: en annan TKL fick inget svar")
        finally:
            self._answering.release()

    def _answer(self, asked: Question) -> Reply:
        deck = asked.deck
        gives = False
        with self._lock:
            state = self._state.get(deck, "free")
            ok = True
            if asked.ask != "who" and state != "free":
                if state == "holds":
                    ok = gives = asked.ask == "take"
                else:
                    # Both want it: a take-over before a deck that was only found, else the
                    # lower id. The one that gives way stops wanting it at once.
                    theirs = (asked.ask != "take", asked.tkl)
                    ok = theirs < (deck not in self._taking, self.id)
                if ok:
                    self._state.pop(deck, None)
        if gives:
            # Closed before the answer: a press reaches one station.
            self._yield(deck, asked.name)
            LOGGER.info("Network Dock: en annan TKL tog över ett deck")
        return Reply(tkl=self.id, name=(self.name() or "")[:120], state=state, ok=ok)


def _line(sock: socket.socket) -> bytes:
    """One line, or what came before the other end stopped."""
    got = bytearray()
    while b"\n" not in got and len(got) <= LINE:
        chunk = sock.recv(LINE)
        if not chunk:
            break
        got.extend(chunk)
    return bytes(got[: LINE + 1]).split(b"\n", 1)[0]


# --- finding the others ----------------------------------------------------------------------


class MdnsPeers:
    """The local TKLs on the network, announced and found with mDNS as the hub and the docks
    are. A TKL that went down without a goodbye is still listed for a while; it does not
    answer, and that is what counts. One whose address did not come is asked for it again every
    time, for mDNS loses packets. The questions ask for an answer to everyone: several programs
    on a computer share mDNS's port, and an answer to one address reaches only one of them."""

    TTL: Final = 60

    def __init__(self) -> None:
        self._zc: Any = None
        self._browser: Any = None
        self._found: dict[str, list[At]] = {}
        """Every TKL that is announced, with its address once it is known."""
        self._lock = threading.Lock()

    def start(self, me: str, port: int) -> None:
        from zeroconf import (
            DNSQuestionType,
            ServiceBrowser,
            ServiceInfo,
            ServiceStateChange,
            Zeroconf,
        )

        def changed(
            zeroconf: Any, service_type: str, name: str, state_change: ServiceStateChange
        ) -> None:
            del zeroconf, service_type
            tkl = name.removesuffix("." + SERVICE)
            if tkl == me:
                return
            with self._lock:
                if state_change == ServiceStateChange.Removed:
                    self._found.pop(tkl, None)
                else:
                    self._found[tkl] = []

        self._zc = Zeroconf()
        self._zc.register_service(
            ServiceInfo(
                SERVICE,
                f"{me}.{SERVICE}",
                parsed_addresses=_addresses(),
                port=port,
                server=f"{me}.local.",
                host_ttl=self.TTL,
                other_ttl=self.TTL,
            )
        )
        self._browser = ServiceBrowser(
            self._zc, SERVICE, handlers=[changed], question_type=DNSQuestionType.QM
        )

    def stop(self) -> None:
        found = self._zc
        self._zc = None
        self._browser = None
        if found is not None:
            found.close()  # says goodbye, and stops the browser too

    def others(self) -> dict[str, list[At]]:
        from zeroconf import DNSQuestionType

        with self._lock:
            unknown = [tkl for tkl, at in self._found.items() if not at]
        for tkl in unknown:
            zc = self._zc
            if zc is None:
                break
            info = zc.get_service_info(
                SERVICE, f"{tkl}.{SERVICE}", timeout=1000, question_type=DNSQuestionType.QM
            )
            if info is not None and info.port:
                with self._lock:
                    if tkl in self._found:
                        self._found[tkl] = [
                            (address, int(info.port)) for address in info.parsed_addresses()
                        ]
        with self._lock:
            return {tkl: at for tkl, at in self._found.items() if at}


def _addresses() -> list[str]:
    """This computer's IPv4 addresses on its networks; only its own when it has no other."""
    import ifaddr

    found = [str(ip.ip) for adapter in ifaddr.get_adapters() for ip in adapter.ips if ip.is_IPv4]
    return [ip for ip in found if not ip.startswith("127.")] or found

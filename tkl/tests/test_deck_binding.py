"""One TKL at a time for a deck in a Network Dock (SD57, #359): two local TKLs on the same
network see the same dock, and a press goes to one station, once.

The first TKL has the deck. The other says who does, and takes it over only when someone there
says so. Nothing half done follows the deck: a key that was down when it moved, or when the
connection broke, does nothing. Virtual docks and made-up stations; with a real dock it is still
to be tried whether the dock itself refuses a second connection (SD58).
"""

from __future__ import annotations

import contextlib
import socket
import time
from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from threading import Barrier, Event, Thread

import pytest
from fastapi.testclient import TestClient

from contracts.tkl import DeckConnection, DeckModelId, TklDecks, TklDockUse
from tkl.app import create_app, from_environment
from tkl.deck import binding, network, usb, virtuell_dock
from tkl.tests.test_app import API, set_up
from tkl.tests.test_app_stallverk import with_model

SERIAL = "VIRTUELLT-DOCK"


@dataclass
class Network:
    """The station's network, where the TKLs find each other: each one's id and address."""

    seen: dict[str, tuple[str, int]] = field(default_factory=dict)

    def peers(self) -> Peers:
        return Peers(self)


@dataclass
class Peers:
    network: Network
    me: str = ""

    def start(self, me: str, port: int) -> None:
        self.me = me
        self.network.seen[me] = ("127.0.0.1", port)

    def stop(self) -> None:
        self.network.seen.pop(self.me, None)

    def others(self) -> dict[str, list[tuple[str, int]]]:
        return {tkl: [at] for tkl, at in self.network.seen.items() if tkl != self.me}


@dataclass
class Station:
    """A local TKL at a station, with its own data, that looks at the dock."""

    client: TestClient
    driver: usb.Driver
    docks: network.Docks
    binding: binding.Binding

    def round(self) -> None:
        """What the threads do every few seconds: look at the dock, agree, open or let go."""
        self.look()
        self.binding.step()
        self.look()

    def look(self) -> None:
        self.driver.scan_at = 0
        self.driver.step()

    def decks(self) -> TklDecks:
        return TklDecks.model_validate(self.client.get(API + "/decks").json())

    def has_it(self) -> bool:
        return any(
            d.serial == SERIAL and d.connection == DeckConnection.NETWORK_DOCK
            for d in self.decks().decks
        )

    def routes(self) -> list[str]:
        return [r["enters"] for r in self.client.get(API + "/stallverk").json()["routes"]]

    def key(self, label: str) -> int:
        keys = self.client.get(API + f"/deck/{SERIAL}").json()["keys"]
        return next(i for i, face in enumerate(keys) if str(face["label"]).startswith(label))

    def stop(self) -> None:
        self.binding.stop()
        self.driver.stop()
        self.docks.stop()


def station(
    data: Path, name: str, dock: virtuell_dock.Dock, on: Network, *, running: bool = False
) -> Station:
    """running: the client is entered by the test, and the threads do the rounds."""
    bound = binding.Binding(on.peers(), settle=0.0)
    docks = network.Docks(extra=[("127.0.0.1", dock.primary_port)], browse=False, binding=bound)
    app = create_app(
        data,
        discover=lambda: [],
        usb_finder=lambda: [],
        network_finder=docks.devices,
        network_docks=docks,
    )
    client = TestClient(app)
    if client.get(API + "/state").json()["set_up"]:
        assert client.post(API + "/unlock", json={"pin": "4711"}).status_code == 200
    else:
        assert set_up(client, name, name.lower()).status_code == 201
        with_model(client)
    if not running:
        bound.listen()
    return Station(client, app.state.deck_network, docks, bound)


@pytest.fixture
def dock() -> Iterator[virtuell_dock.Dock]:
    made = virtuell_dock.Dock()
    made.start()
    yield made
    made.stop()


@pytest.fixture
def on() -> Network:
    return Network()


@pytest.fixture
def two(tmp_path: Path, dock: virtuell_dock.Dock, on: Network) -> Iterator[tuple[Station, Station]]:
    """Norrby has the deck, and Sörby sees that it does."""
    north = station(tmp_path / "norr", "Norrby", dock, on)
    south = station(tmp_path / "soder", "Sorby", dock, on)
    north.round()
    south.round()
    assert (north.has_it(), south.has_it()) == (True, False)
    yield north, south
    north.stop()
    south.stop()


def tap(dock: virtuell_dock.Dock, key: int, *stations: Station) -> None:
    for down in (True, False):
        dock.press(key, down)
        time.sleep(0.15)
        for each in stations:
            each.driver.step()


def test_the_other_tkl_sees_who_has_the_deck_and_gets_no_presses(
    two: tuple[Station, Station], dock: virtuell_dock.Dock
) -> None:
    north, south = two
    assert dock.clients() == 1, "only the TKL that has the deck opens it"
    [seen] = south.decks().docked
    assert (seen.serial, seen.model, seen.use, seen.by) == (
        SERIAL,
        DeckModelId.XL,
        TklDockUse.BUSY,
        "Norrby",
    )
    assert north.decks().docked == []
    tap(dock, north.key("Plats O"), north, south)
    tap(dock, north.key("Mål 2"), north, south)
    assert (north.routes(), south.routes()) == (["O"], [])
    # Nothing changes by itself, however long they both look.
    for _ in range(3):
        south.round()
        north.round()
    assert (north.has_it(), south.has_it(), dock.clients()) == (True, False, 1)


def test_the_deck_is_taken_over_on_purpose_and_a_key_held_down_does_nothing(
    two: tuple[Station, Station], dock: virtuell_dock.Dock
) -> None:
    north, south = two
    tap(dock, north.key("Plats O"), north, south)
    goal = north.key("Mål 2")
    # Someone holds the goal on the deck when Sörby takes it over.
    dock.press(goal, True)
    time.sleep(0.15)
    north.driver.step()
    taken = south.client.post(API + f"/deck/{SERIAL}/ta-over")
    assert taken.status_code == 200, taken.text
    assert TklDecks.model_validate(taken.json()).docked == []
    assert (north.has_it(), dock.clients()) == (False, 0), "let go before the other opens it"
    south.look()
    north.round()
    assert (north.has_it(), south.has_it(), dock.clients()) == (False, True, 1)
    [seen] = north.decks().docked
    assert (seen.use, seen.by) == (TklDockUse.BUSY, "Sorby")
    # The key comes up, and another goes down while it was still held: no old press is played.
    place = south.key("Plats O")
    dock.press(place, True)
    time.sleep(0.15)
    south.driver.step()
    dock.press(goal, False)
    dock.press(place, False)
    time.sleep(0.15)
    south.driver.step()
    north.driver.step()
    assert (north.routes(), south.routes()) == ([], [])
    assert south.key("Plats O") == place, "the deck still waits for its start"
    # From now on the deck is Sörby's, once per press.
    tap(dock, place, north, south)
    tap(dock, south.key("Mål 2"), north, south)
    assert (north.routes(), south.routes()) == ([], ["O"])


def test_a_connection_that_breaks_in_a_press_plays_nothing_afterwards(
    two: tuple[Station, Station], dock: virtuell_dock.Dock
) -> None:
    north, south = two
    tap(dock, north.key("Plats O"), north, south)
    goal = north.key("Mål 2")
    dock.press(goal, True)
    time.sleep(0.15)
    north.driver.step()
    dock.unplug()
    time.sleep(0.3)
    north.round()
    south.round()
    assert (north.has_it(), south.has_it()) == (False, False)
    assert south.decks().docked == [], "a deck that is not in the dock is not shown"
    dock.press(goal, False)
    dock.plug()
    south.round()
    north.round()
    south.round()
    assert (north.has_it(), south.has_it()) == (True, False), "it comes back where it was"
    north.driver.step()
    assert (north.routes(), south.routes()) == ([], [])


def test_a_tkl_that_starts_again_has_its_deck_and_no_one_took_it_meanwhile(
    two: tuple[Station, Station], dock: virtuell_dock.Dock, on: Network, tmp_path: Path
) -> None:
    """Norrby's computer starts again. Sörby does not take the deck because it is free for a
    moment: it says so, and someone there may use it."""
    north, south = two
    port = on.seen[north.binding.id]
    north.stop()
    on.seen[north.binding.id] = port  # it went down without a goodbye
    south.round()
    [seen] = south.decks().docked
    assert (south.has_it(), seen.use, seen.by) == (False, TklDockUse.FREE, "Norrby")
    again = station(tmp_path / "norr", "Norrby", dock, on)
    try:
        again.round()
        south.round()
        assert (again.has_it(), south.has_it()) == (True, False)
    finally:
        again.stop()
    # Used here, it stays here, also when Norrby is back.
    assert south.client.post(API + f"/deck/{SERIAL}/ta-over").status_code == 200
    south.look()
    back = station(tmp_path / "norr", "Norrby", dock, on)
    try:
        back.round()
        south.round()
        assert (back.has_it(), south.has_it()) == (False, True)
        [seen] = back.decks().docked
        assert (seen.use, seen.by) == (TklDockUse.BUSY, "Sorby")
    finally:
        back.stop()


def test_a_deck_taken_over_is_still_the_others_after_a_restart(
    two: tuple[Station, Station], dock: virtuell_dock.Dock, on: Network, tmp_path: Path
) -> None:
    north, south = two
    assert south.client.post(API + f"/deck/{SERIAL}/ta-over").status_code == 200
    north.stop()
    south.stop()
    again = station(tmp_path / "norr", "Norrby", dock, on)
    try:
        again.round()
        [seen] = again.decks().docked
        assert (again.has_it(), seen.use, seen.by) == (False, TklDockUse.FREE, "Sorby")
    finally:
        again.stop()


def test_a_tkl_without_a_station_takes_no_deck(
    tmp_path: Path, dock: virtuell_dock.Dock, on: Network
) -> None:
    bound = binding.Binding(on.peers(), settle=0.0)
    docks = network.Docks(extra=[("127.0.0.1", dock.primary_port)], browse=False, binding=bound)
    app = create_app(
        tmp_path,
        discover=lambda: [],
        usb_finder=lambda: [],
        network_finder=docks.devices,
        network_docks=docks,
    )
    bound.listen()
    try:
        app.state.deck_network.step()
        bound.step()
        app.state.deck_network.scan_at = 0
        app.state.deck_network.step()
        assert dock.clients() == 0
    finally:
        bound.stop()
        app.state.deck_network.stop()
        docks.stop()


def test_taking_over_a_deck_that_is_not_in_a_dock(two: tuple[Station, Station]) -> None:
    _, south = two
    assert south.client.post(API + "/deck/FINNS-INTE/ta-over").status_code == 404
    south.client.post(API + "/lock")
    assert south.client.post(API + f"/deck/{SERIAL}/ta-over").status_code == 401


# --- who has it, without a dock ------------------------------------------------------------------


def pair(on: Network) -> tuple[binding.Binding, binding.Binding]:
    made = []
    for name in ("Norrby", "Sorby"):
        one = binding.Binding(on.peers(), settle=0.0)
        kept: dict[str, str] = {}
        one.attach(
            name=lambda name=name: name,  # type: ignore[misc]
            kept=lambda kept=kept: dict(kept),  # type: ignore[misc]
            keep=lambda now, kept=kept: (kept.clear(), kept.update(now)),  # type: ignore[misc]
            release=lambda deck: None,
            changed=lambda: None,
        )
        one.listen()
        made.append(one)
    return made[0], made[1]


def test_two_that_start_at_the_same_time_agree_on_one(on: Network) -> None:
    for attempt in range(20):
        first, second = pair(on)
        barrier = Barrier(2)

        def begin(one: binding.Binding, barrier: Barrier = barrier) -> None:
            one.see("D1")
            barrier.wait()
            one.step()

        try:
            with ThreadPoolExecutor(2) as pool:
                list(pool.map(begin, (first, second)))
            held = [one.holds("D1") for one in (first, second)]
            assert held.count(True) <= 1, attempt
            for one in (first, second, first, second):
                one.step()
            held = [one.holds("D1") for one in (first, second)]
            assert held.count(True) == 1, attempt
        finally:
            first.stop()
            second.stop()


def test_two_that_take_over_at_the_same_time_leave_it_with_one(on: Network) -> None:
    for attempt in range(20):
        first, second = pair(on)
        barrier = Barrier(2)

        def take(one: binding.Binding, barrier: Barrier = barrier) -> bool:
            one.see("D1")
            barrier.wait()
            return one.take("D1")

        try:
            with ThreadPoolExecutor(2) as pool:
                answers = list(pool.map(take, (first, second)))
            held = [one.holds("D1") for one in (first, second)]
            assert held.count(True) == 1, (attempt, answers)
        finally:
            first.stop()
            second.stop()


def test_two_that_could_not_see_each_other_agree_when_they_can(on: Network) -> None:
    """The network was split when they took the same deck: one of them lets go."""
    let_go: list[str] = []
    first, second = pair(on)
    for one in (first, second):
        one.release = let_go.append
    at = dict(on.seen)
    try:
        on.seen.clear()
        for one in (first, second):
            one.see("D1")
            one.step()
        assert first.holds("D1") and second.holds("D1")
        on.seen.update(at)
        first.step()
        second.step()
        assert [first.holds("D1"), second.holds("D1")].count(True) == 1
        assert let_go == ["D1"]
    finally:
        first.stop()
        second.stop()


def test_a_tkl_that_says_nothing_may_still_have_the_deck(
    on: Network, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One that is gone refuses the call, and the deck is free. One that takes the question and
    does not answer may still have it: the deck is not taken from it, not even on purpose."""
    monkeypatch.setattr(binding, "ANSWER", 0.3)
    one, other = pair(on)
    other.stop()
    try:
        with socket.create_server(("127.0.0.1", 0)) as quiet:
            on.seen["0"] = ("127.0.0.1", quiet.getsockname()[1])
            one.see("D1")
            one.step()
            assert not one.holds("D1") and not one.take("D1")
        one.step()
        assert one.holds("D1")
    finally:
        one.stop()


def test_two_running_tkls_hand_the_deck_back_and_forth(
    tmp_path: Path, dock: virtuell_dock.Dock, on: Network, monkeypatch: pytest.MonkeyPatch
) -> None:
    """With their own threads, as at a meet: each take-over reaches the dock, and never do two
    have the deck open at once, however someone plays on it meanwhile."""
    monkeypatch.setattr(binding, "ROUND", 0.1)
    monkeypatch.setattr(usb, "RESCAN", 0.2)
    stations = [
        station(tmp_path / name, name, dock, on, running=True) for name in ("Norrby", "Sorby")
    ]
    done = Event()
    both: list[float] = []

    def play() -> None:
        key = 0
        while not done.wait(0.01):
            dock.press(key % 32, key % 2 == 0)
            key += 1

    def watch() -> None:
        first, second = (one.driver for one in stations)
        while not done.wait(0.002):
            if first.connected() and second.connected() and first.connected():
                both.append(time.monotonic())

    hands = [Thread(target=play), Thread(target=watch)]
    try:
        with stations[0].client, stations[1].client:
            assert until(lambda: any(one.has_it() for one in stations))
            for hand in hands:
                hand.start()
            for _ in range(6):
                has, wants = stations if stations[0].has_it() else reversed(stations)
                answer = wants.client.post(API + f"/deck/{SERIAL}/ta-over")
                assert answer.status_code == 200, answer.text
                assert until(wants.has_it) and not has.has_it()
                assert until(lambda has=has: bool(has.decks().docked))  # type: ignore[misc]
            done.set()
            for hand in hands:
                hand.join()
    finally:
        done.set()
    assert both == []
    assert until(lambda: dock.clients() == 0)


def until(true: Callable[[], bool], seconds: float = 8) -> bool:
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if true():
            return True
        time.sleep(0.02)
    return False


def test_what_is_not_a_tkl_gets_no_answer(on: Network) -> None:
    first, second = pair(on)
    try:
        for junk in (b"GET / HTTP/1.1\r\n\r\n", b"{}\n", b"x" * 5000, b""):
            with socket.create_connection(on.seen[first.id], timeout=2) as sock:
                sock.settimeout(3)
                got = b""
                with contextlib.suppress(ConnectionError, OSError):  # hung up on
                    sock.sendall(junk)
                    sock.shutdown(socket.SHUT_WR)
                    got = sock.recv(100)
                assert got == b""
        second.see("D1")
        second.step()
        assert second.holds("D1")
    finally:
        first.stop()
        second.stop()


def test_the_tkls_find_each_other_on_the_network() -> None:
    first, second = binding.MdnsPeers(), binding.MdnsPeers()
    try:
        first.start("a" * 32, 40001)
        second.start("b" * 32, 40002)
        # Each other, not just anyone: another TKL may run on the same network.
        end = time.monotonic() + 10
        while time.monotonic() < end and not (
            "b" * 32 in first.others() and "a" * 32 in second.others()
        ):
            time.sleep(0.1)
        assert [port for _, port in first.others()["b" * 32]][:1] == [40002]
        assert [port for _, port in second.others()["a" * 32]][:1] == [40001]
        assert "a" * 32 not in first.others()
    finally:
        first.stop()
        second.stop()


def test_a_tkl_whose_address_did_not_come_at_once_is_found_all_the_same(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """mDNS loses packets. A TKL that is announced, but whose address did not come the first
    time, would otherwise never be asked, and two would open the same deck."""
    from zeroconf import Zeroconf

    lost: list[str] = []
    asked = Zeroconf.get_service_info

    def info(self: Zeroconf, kind: str, name: str, *args: object, **more: object) -> object:
        if len(lost) < 3:
            lost.append(name)
            return None
        return asked(self, kind, name, *args, **more)  # type: ignore[arg-type]

    monkeypatch.setattr(Zeroconf, "get_service_info", info)
    first, second = binding.MdnsPeers(), binding.MdnsPeers()
    try:
        first.start("a" * 32, 4001)
        second.start("b" * 32, 4002)
        assert until(lambda: "b" * 32 in first.others() and "a" * 32 in second.others(), 12)
        assert len(lost) == 3
    finally:
        first.stop()
        second.stop()


def test_a_local_tkl_asks_the_others_and_the_cloud_does_not(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The TKL that is started at a station, not only the one a test puts together."""
    monkeypatch.setenv("TKL_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("TKL_MODE", "local")
    docks = from_environment().state.network_docks
    assert isinstance(docks.binding, binding.Binding)
    monkeypatch.setenv("TKL_MODE", "cloud")
    assert from_environment().state.network_docks is None

"""A deck plugged into a Network Dock (SD57), tried without a real dock: a virtual dock speaks
the dock's own protocol, TKL finds it and opens the library's own XL over that socket, and
Studio, Deck binds it by its serial number the way it binds a deck over USB.

A press reaches the interlocking (SD1); the pictures are the ones TKL draws, turned back from
the XL's own JPEG (SD3); without the interlocking every key says Ingen kontakt (SD21); the
deck stands as Inte provad until a real one has been tried (SD58); and TKL in the cloud never
looks. A made-up station (provby); nothing here names a real one (RS13).
"""

from __future__ import annotations

import io
import time
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

from contracts.tkl import DeckConnection, DeckModelId, TklDecks, TklMode
from tkl.app import create_app
from tkl.deck import cora, look, network, render, usb, virtuell_dock
from tkl.tests.test_app import API, set_up
from tkl.tests.test_app_stallverk import with_model

SERIAL = "VIRTUELLT-DOCK"


def test_framing_round_trip_and_the_child_note() -> None:
    """The header the library reads, and the note that says which deck is plugged in."""
    payload = bytes((0x02, 0x07, 0x00, 0x01, 0x10, 0x00, 0x00, 0x00))
    frame = cora.Frame(cora.VERBATIM, cora.WRITE, 0x11223344, payload)
    buf = bytearray(b"\x00\x00" + cora.encode(frame) + cora.encode(frame))
    first = cora.take(buf)
    assert first is not None and first.flags == cora.VERBATIM and first.payload == payload
    assert cora.take(buf) == frame and cora.take(buf) is None
    child = cora.Child(True, usb.VENDOR, 0x008F, SERIAL, 20001)
    assert cora.parse_child(cora.child_payload(child)) == child
    absent = cora.parse_child(cora.child_payload(cora.Child(False, 0, 0, "", 0)))
    assert absent is not None and absent.present is False
    assert cora.keepalive_of(bytes((0x01, 0x0A, 0, 0, 0, 7))) == 7
    assert network.addresses_from("dock.local, [2001:db8::1]:5343, bara") == [
        ("dock.local", 5343),
        ("2001:db8::1", 5343),
        ("bara", 5343),
    ]


@pytest.fixture
def dock() -> Iterator[virtuell_dock.Dock]:
    made = virtuell_dock.Dock()
    made.start()
    yield made
    made.stop()


@pytest.fixture
def opened(tmp_path: Path, dock: virtuell_dock.Dock) -> Iterator[tuple[TestClient, usb.Driver]]:
    """A local TKL bound to the virtual dock. The sockets are closed before the test ends, so
    a later test in the same process is not blamed for them."""
    docks = network.Docks(extra=[("127.0.0.1", dock.primary_port)], browse=False)
    app = create_app(
        tmp_path, discover=lambda: [], usb_finder=lambda: [], network_finder=docks.devices
    )
    client = TestClient(app)
    assert set_up(client).status_code == 201
    with_model(client)
    driver = app.state.deck_network
    assert isinstance(driver, usb.Driver)
    driver.step()
    try:
        yield client, driver
    finally:
        driver.stop()
        docks.stop()


def _wait_drawn(dock: virtuell_dock.Dock, count: int) -> None:
    end = time.monotonic() + 3
    while time.monotonic() < end:
        if dock.drawn() >= count and not dock.fel:
            return
        time.sleep(0.02)
    raise AssertionError(f"ritade {dock.drawn()}, fel {dock.fel}")


def _rgb(pixel: float | tuple[int, ...]) -> tuple[int, int, int]:
    assert isinstance(pixel, tuple)
    return (int(pixel[0]), int(pixel[1]), int(pixel[2]))


def _near(got: Image.Image, want: Image.Image) -> tuple[float, float]:
    """Mean and worst 8×8-block colour difference, as the virtual XL's check measures it."""
    left = got.convert("RGB")
    right = want.convert("RGB")
    assert left.size == right.size, (left.size, right.size)
    width, height = left.size
    pa, pb = left.load(), right.load()
    assert pa is not None and pb is not None
    total = 0.0
    worst = 0.0
    blocks = 0
    for y in range(0, height, 8):
        for x in range(0, width, 8):
            acc = 0.0
            many = 0
            for dy in range(8):
                for dx in range(8):
                    if x + dx >= width or y + dy >= height:
                        continue
                    ca, cb = _rgb(pa[x + dx, y + dy]), _rgb(pb[x + dx, y + dy])
                    acc += sum(abs(ca[channel] - cb[channel]) for channel in range(3))
                    many += 1
            if not many:
                continue
            mean = acc / (many * 3)
            total += mean
            worst = max(worst, mean)
            blocks += 1
    return (total / blocks if blocks else 0.0), worst


def _same(dock: virtuell_dock.Dock, client: TestClient, index: int) -> tuple[float, float]:
    """The XL shows the picture TKL's server draws for that key, and not upside down (SD3)."""
    answer = client.get(f"{API}/deck/{SERIAL}/key/{index}.png?size=96&height=96")
    assert answer.status_code == 200, answer.text
    shown = dock.image(index)
    assert shown is not None, index
    want = Image.open(io.BytesIO(answer.content))
    mean, worst = _near(shown, want)
    assert mean <= 3 and worst <= 12, (index, round(mean, 2), round(worst, 2))
    turned = shown.transpose(Image.Transpose.FLIP_LEFT_RIGHT).transpose(
        Image.Transpose.FLIP_TOP_BOTTOM
    )
    upside, _ = _near(turned, want)
    return mean, upside


def test_a_dock_is_found_and_bound_like_a_deck_over_usb(
    opened: tuple[TestClient, usb.Driver], dock: virtuell_dock.Dock
) -> None:
    """SD35, SD57, SD58: the XL is opened by its serial number, drawn, and Inte provad. The
    browser cannot open it a second time, and Studio's brightness reaches the deck."""
    client, driver = opened
    _wait_drawn(dock, 32)
    decks = TklDecks.model_validate(client.get(API + "/decks").json())
    assert decks.network is True and decks.network_problem is None
    [status] = decks.decks
    assert (status.serial, status.model, status.connection, status.tried) == (
        SERIAL,
        DeckModelId.XL,
        DeckConnection.NETWORK_DOCK,
        False,
    )
    upside = 0
    for index in range(32):
        _straight, turned = _same(dock, client, index)
        if turned >= _straight + 5:
            upside += 1
    assert upside >= 8, (
        "vända bilder skiljer sig inte: jämförelsen ser inte om XL:et står på huvudet"
    )
    again = client.post(API + f"/deck/{SERIAL}", json={"model": "xl", "connection": "webhid"})
    assert again.status_code == 409 and "Network Dock" in again.json()["detail"]
    changed = client.put(API + f"/deck/{SERIAL}", json={"brightness": 30})
    assert changed.status_code == 200 and changed.json()["connection"] == "network-dock"
    end = time.monotonic() + 2
    while dock.brightness != 30 and time.monotonic() < end:
        driver.step()
        time.sleep(0.05)
    assert dock.brightness == 30


def test_a_press_on_the_dock_lays_a_route_and_unplugging_lets_go(
    opened: tuple[TestClient, usb.Driver], dock: virtuell_dock.Dock
) -> None:
    """SD1, SD57: a start and a goal on the XL lay the route. Unplugged, the deck is no longer
    connected; plugged in again, it is bound once more."""
    client, driver = opened
    _wait_drawn(dock, 32)

    def press(label: str) -> None:
        view = client.get(API + f"/deck/{SERIAL}").json()
        index = next(
            i for i, face in enumerate(view["keys"]) if str(face["label"]).startswith(label)
        )
        dock.press(index, True)
        time.sleep(0.15)
        driver.step()
        dock.press(index, False)
        time.sleep(0.15)
        driver.step()

    press("Plats O")
    press("Mål 2")
    routes = client.get(API + "/stallverk").json()["routes"]
    assert [route["enters"] for route in routes] == ["O"]
    dock.unplug()
    time.sleep(0.3)
    driver.scan_at = 0
    driver.step()
    listed = TklDecks.model_validate(client.get(API + "/decks").json())
    assert listed.decks[0].connection is None
    before = dock.drawn()
    dock.plug()
    driver.scan_at = 0
    driver.step()
    _wait_drawn(dock, before + 32)
    again = TklDecks.model_validate(client.get(API + "/decks").json())
    assert again.decks[0].connection == DeckConnection.NETWORK_DOCK


def test_ingen_kontakt_when_the_interlocking_does_not_answer(
    opened: tuple[TestClient, usb.Driver], dock: virtuell_dock.Dock
) -> None:
    """SD21: without the interlocking every key says Ingen kontakt, never an old picture."""
    client, driver = opened
    _wait_drawn(dock, 32)
    assert client.delete(API + "/studio/model").status_code == 200
    now = [time.monotonic()]
    driver.clock = lambda: now[0]
    now[0] += usb.POLL + 1
    driver.step()
    _wait_drawn(dock, 64)
    nothing = render.key(look.no_contact(), 96, 96)
    for index in range(32):
        shown = dock.image(index)
        assert shown is not None
        mean, worst = _near(shown, nothing)
        assert mean <= 1.5 and worst <= 8, (index, round(mean, 2), round(worst, 2))


def test_a_dock_is_found_by_its_announcement(tmp_path: Path) -> None:
    """SD57: the dock is found on the network, the way Elgato announces it (`dt=215`)."""
    del tmp_path
    made = virtuell_dock.Dock(serial="MDNSDOCK1")
    made.start(announce=True)
    docks = network.Docks(extra=[], browse=True)
    try:
        docks.start()
        found: list[object] = []
        end = time.monotonic() + 5
        while time.monotonic() < end and not found:
            found = [device for device in docks.devices() if device.product_id() == 0x008F]
            time.sleep(0.25)
        assert found, "TKL hittade inte Network Dock på nätverket"
    finally:
        docks.stop()
        made.stop()


def test_a_dock_that_goes_silent_is_let_go(
    dock: virtuell_dock.Dock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A dock that loses its power says nothing: neither reads nor writes may wait for it for
    longer than its own keepalive, or TKL would hold on to a deck that is gone."""
    monkeypatch.setattr(network, "QUIET", 1.5)
    link = network.CoraSocket("127.0.0.1", dock.primary_port)
    link.open()
    try:
        assert link.seen.wait(2)
        time.sleep(2)
        assert link.alive, "en docka som säger att den lever är kvar"
        dock.silent = True
        end = time.monotonic() + 4
        while link.alive and time.monotonic() < end:
            time.sleep(0.05)
        assert not link.alive
        with pytest.raises(OSError, match="inte ansluten"):
            link.send(cora.child_request(1))
    finally:
        link.close()


def test_the_same_dock_twice_is_one_deck(dock: virtuell_dock.Dock) -> None:
    """The dock is named in TKL_NETWORK_DOCK and announces itself too, under another address."""
    docks = network.Docks(
        extra=[("127.0.0.1", dock.primary_port), ("localhost", dock.primary_port)], browse=False
    )
    try:
        for _ in range(2):
            assert len(docks.devices()) == 1
    finally:
        docks.stop()


def test_tkl_in_the_cloud_never_looks_for_a_dock(tmp_path: Path) -> None:
    """SD57 follows SD50: the cloud never opens a deck on the station's network."""
    looked: list[int] = []

    def finder() -> list[usb.Device]:
        looked.append(1)
        return []

    app = create_app(
        tmp_path,
        mode=TklMode.CLOUD,
        over_internet=["https://hub.invalid"],
        discover=lambda: [],
        network_finder=finder,
    )
    assert app.state.deck_network is None
    with TestClient(app) as client:
        set_up(client)
        decks = TklDecks.model_validate(client.get(API + "/decks").json())
    assert looked == [] and decks.network is False and decks.usb is False

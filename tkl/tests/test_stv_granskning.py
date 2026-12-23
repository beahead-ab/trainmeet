"""Spec review of Ställverket (#321): decided STV behaviour that the other interlocking tests
did not pin down on its own. Nothing here names a station (RS13).
"""

from __future__ import annotations

import ast
import json
import sqlite3
from datetime import UTC, datetime
from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from contracts import station
from contracts.station_model import (
    PanelFunctionType,
    SignalType,
    StationModel,
    StationPart,
    TrackCircuit,
)
from contracts.tkl import LoconetType, TklAspect, TklInterlocking
from tkl.app import create_app
from tkl.loconet.messages import SvCommand, decode_sv
from tkl.loconet.service import Settings
from tkl.stallverk import Interlocking, plant_of
from tkl.stallverk.parts import resolve
from tkl.standard import RouteKind
from tkl.store import LOCAL, Connection
from tkl.tests.provstation import build, provby, signal
from tkl.tests.test_app import API, PIN, set_up, tkl
from tkl.tests.test_app_koppla_in import K, pump
from tkl.tests.test_app_stallverk import PLACE, PretendHub, with_model
from tkl.tests.test_stallverk_functions import station as functions_station
from tkl.track_plan import REFERENCES

S = API + "/stallverk"
ROOT = Path(__file__).resolve().parents[2]
WRITE = {SvCommand.WRITE, SvCommand.MASKED_WRITE, SvCommand.WRITE4}
LEFT_OUT = (
    "driftbindning",
    "aktiveringsvillkor",
    "orter och telefon",
)
NOON = datetime(2026, 11, 18, 12, 0, tzinfo=UTC)


def test_the_saved_state_is_the_moment_never_the_model_or_the_clearance(tmp_path: Path) -> None:
    """STV-08, STV-09: a restart keeps routes, locks, switches and signals. The saved body is
    the interlocking's view: a fingerprint of the model, never the model, the clearance or
    the timetable."""
    client = tkl(tmp_path)
    assert set_up(client).status_code == 201
    with_model(client)
    laid = client.post(S + "/route", json={"start": "In", "end": "12"})
    assert laid.status_code == 200 and laid.json()["accepted"]
    with sqlite3.connect(tmp_path / "tkl.sqlite3") as db:
        body = db.execute("SELECT body FROM interlocking WHERE slot=?", (LOCAL,)).fetchone()[0]
    saved = json.loads(body)
    view = TklInterlocking.model_validate(saved)
    assert view.routes and view.switches and view.signals
    assert isinstance(saved["model"], str) and len(saved["model"]) == 64
    for forbidden in ("clearances", "timetable", "snapshot", "clock"):
        assert forbidden not in saved
    again = tkl(tmp_path)
    assert again.post(API + "/unlock", json={"pin": PIN}).status_code == 200
    after = TklInterlocking.model_validate(again.get(S).json())
    assert after.routes == view.routes
    assert after.switches == view.switches
    assert after.signals == view.signals


def test_the_hubs_timetable_never_lays_a_route(tmp_path: Path) -> None:
    """STV-25: automatic route setting from the timetable is a later option. A connected TKL
    that reads Hubben's snapshot, with a clearance and a clock, still has no set route."""
    hub = PretendHub()
    hub.cleared = True
    app = create_app(
        tmp_path,
        http=lambda: httpx.Client(transport=httpx.MockTransport(hub.handle)),
        discover=lambda: [],
    )
    client = TestClient(app)
    assert set_up(client).status_code == 201
    with_model(client)
    app.state.store.connected(
        LOCAL,
        Connection(
            address="http://hubben.invalid",
            relay=None,
            hub_name="Hubben",
            client_id="tkl-1",
            status=station.ApprovalStatus.APPROVED,
            places=[PLACE],
            outside_version=1,
            message=None,
            key="hemlig-nyckel",
        ),
    )
    place = client.get(API + f"/places/{PLACE}")
    assert place.status_code == 200, place.text
    snapshot = place.json()["snapshot"]
    assert snapshot["clock"]["running"] is True
    assert snapshot["clearances"]
    state = TklInterlocking.model_validate(client.get(S).json())
    assert state.routes == []
    assert hub.commands == []


def test_sv2_is_read_only_when_the_layout_is_connected(tmp_path: Path) -> None:
    """STV-29: SV2 is read-only. Connecting and Discover send Discover, Identify and reads,
    never a write."""
    client = tkl(tmp_path, loconet_settings=Settings(background=False, discover_seconds=0.05))
    assert set_up(client).status_code == 201
    with_model(client)
    assert client.post(K + "/connect", json={"type": LoconetType.PRETEND}).status_code == 200
    pump(client)
    assert client.post(K + "/discover").status_code == 200
    pump(client)
    layout = client.app.state.loconet.pretend  # type: ignore[attr-defined]
    writes = []
    for raw in layout.received():
        found = decode_sv(raw)
        if found is not None and found.cmd in WRITE:
            writes.append(found)
    assert writes == []


def test_local_release_and_a_part_share_the_same_area() -> None:
    """STV-51: local release and a part rest on the same area: the same track circuits give
    the same sections."""
    model_ = functions_station(
        parts=[
            StationPart(
                id="spar2",
                name="Spår 2",
                track_circuits=["Spår 2"],
                switches=["2"],
                signals=["D", "21", "22"],
            )
        ]
    )
    plant = plant_of(model_)
    release = plant.functions["Lokal frigivning"]
    part = resolve(plant)["spar2"]
    assert release.sections == part.sections
    assert set(release.pieces) == set(part.pieces)


def test_the_old_installation_features_were_not_carried_over() -> None:
    """STV-31: the interlocking table, the activation conditions, places-and-telephone as
    TKL's own directory, and a user or AI key per installation were left behind."""
    hits: list[str] = []
    skip = {Path(__file__).resolve()}
    for folder in (ROOT / "tkl", ROOT / "apps" / "tkl" / "src"):
        for path in folder.rglob("*"):
            if path.suffix not in {".py", ".ts", ".tsx"} or path.resolve() in skip:
                continue
            if "tests" in path.parts:
                continue
            text = path.read_text("utf-8").lower()
            for word in LEFT_OUT:
                if word in text:
                    hits.append(f"{path.relative_to(ROOT)}: {word}")
    assert hits == []


def test_the_programming_track_note_follows_the_decided_rule() -> None:
    """STV-53: the button only switches the track over. The leftover 'not decided' note on
    the reference station is gone."""
    found = 0
    for path in sorted(REFERENCES.glob("*.tkl.json")):
        station_model = StationModel.model_validate_json(path.read_text("utf-8"))
        for function in station_model.functions:
            if function.type != PanelFunctionType.PROGRAMMING_TRACK:
                continue
            found += 1
            note = (function.note or "").lower()
            assert "inte bestämt" not in note
            assert "kopplar bara om" in note
    assert found >= 1


def test_tkl_is_a_new_code_base() -> None:
    """STV-28: cda-tkl and tk-tkl are reference. TKL does not import them."""
    banned = {"cda_tkl", "cda-tkl", "tk_tkl", "tk-tkl"}
    hits: list[str] = []
    for path in (ROOT / "tkl").rglob("*.py"):
        tree = ast.parse(path.read_text("utf-8"), filename=str(path))
        for node in ast.walk(tree):
            names: list[str] = []
            if isinstance(node, ast.Import):
                names = [alias.name for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.module:
                names = [node.module]
            for name in names:
                if name.split(".")[0].replace("-", "_") in {b.replace("-", "_") for b in banned}:
                    hits.append(f"{path.relative_to(ROOT)}: {name}")
    assert hits == []


def test_a_shunting_route_on_a_combined_signal_shows_shunt() -> None:
    """STV-24: a second click makes the route a shunting route; the combined signal shows
    shunt, so the dwarf proceeds and the main signal stays at stop."""
    model_ = build(
        "a:P-Q b:Q-R c:R-Stopp",
        signals=[signal("H", SignalType.HDVSI, "Q", "a")],
        track_circuits=[
            TrackCircuit(name="T1", pieces=["a"]),
            TrackCircuit(name="T2", pieces=["b", "c"]),
        ],
    )
    it = Interlocking(plant_of(model_), now=lambda: NOON)
    assert it.set_route("H", "Stopp", RouteKind.SHUNTING).accepted
    assert it.view().signals["H"].aspect == TklAspect.SHUNT
    assert it.view().routes[0].kind.value == RouteKind.SHUNTING.value


def test_the_catalogue_still_has_the_examples_in_the_requirement() -> None:
    """STV-04: signal stop, local release, traction current and the turntable are in the
    catalogue the panel uses."""
    kinds = {f.type for f in functions_station().functions}
    assert PanelFunctionType.SIGNAL_STOP in kinds
    assert PanelFunctionType.LOCAL_RELEASE in kinds
    assert PanelFunctionType.TRACTION_CURRENT in kinds
    assert PanelFunctionType.TURNTABLE in PanelFunctionType
    assert provby().functions == []

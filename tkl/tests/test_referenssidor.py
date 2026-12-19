"""The reference pages' routes as the engine derives them, and their drawing as the model holds
it (RS14, TKL126).

The export is what the spec lays into the reference pages (tools/vagar.py and tools/ritning.py
in trainmeet-spec).
Here it is checked against the engine itself; where the spec is checked out beside the repo, its
files are checked against the model files too, so that a changed model shows that the pages
must be built again.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import pytest

from contracts.station_model import StationModel
from tkl import referenssidor
from tkl.standard import derive
from tkl.standard.outside import panel_of

STATIONS = referenssidor.stations()


def text(station: str) -> str:
    return (referenssidor.MODELS / f"{station}.tkl.json").read_text("utf-8")


def test_every_model_file_is_a_station() -> None:
    assert len(STATIONS) == 4


@pytest.mark.parametrize("station", STATIONS)
def test_the_export_draws_the_model(station: str) -> None:
    """Every piece and node of the model, and what the page draws, as the model holds them."""
    model = StationModel.model_validate_json(text(station))
    data = referenssidor.export(text(station))
    assert data["pieces"] == {p.id: [list(q) for q in p.geometry or []] for p in model.pieces}
    assert data["piece_nodes"] == {p.id: [p.start, p.end] for p in model.pieces}
    assert {k: v[0] for k, v in data["nodes"].items()} == {n.id: n.type.value for n in model.nodes}
    centres = {t.node for t in model.turntables}
    for p in model.pieces:
        if not p.geometry or p.geometry[0] == p.geometry[-1]:
            continue  # a piece without a length does not say where the node is
        for node, end in ((p.start, p.geometry[0]), (p.end, p.geometry[-1])):
            if node not in centres:
                # Where the pieces meet the node; one CAD switch is a few millimetres apart.
                assert math.dist(data["nodes"][node][1], end) < 3, (station, p.id, node)
    for table in model.turntables:
        centre = data["nodes"][table.node][1]
        for track in table.tracks:
            p = next(p for p in model.pieces if p.id == track.piece)
            rim = p.geometry[0] if p.start == table.node else p.geometry[-1]
            assert math.dist(centre, rim) == pytest.approx((table.diameter or 0) / 2, rel=0.03)
    for key in referenssidor.DRAWN:
        items = getattr(model, key)
        assert len(data[key]) == len(items)
        for out, item in zip(data[key], items, strict=True):
            assert type(item).model_validate(out).model_dump(exclude_defaults=True).items() <= (
                item.model_dump(exclude_defaults=True).items()
            )


def _keys(value: Any) -> set[str]:
    if isinstance(value, dict):
        return set(value).union(*(_keys(v) for v in value.values()))
    if isinstance(value, list):
        return set().union(*(_keys(v) for v in value))
    return set()


@pytest.mark.parametrize("station", STATIONS)
def test_the_export_has_the_panel_tkl_draws(station: str) -> None:
    """The panel on its grid, as TKL draws it: the station's own plan, else the engine's."""
    model = StationModel.model_validate_json(text(station))
    data = referenssidor.export(text(station))["panel"]
    panel = panel_of(model).model_dump(mode="json", exclude_defaults=True)
    assert not any(k.startswith("real") for k in _keys(data))
    assert data["source"] == panel["source"]
    assert (data["width"], data["height"], data["cell"]) == (
        panel["width"],
        panel["height"],
        panel["cell"],
    )
    for key in ("lines", "nodes", "switches", "signals", "labels", "track_names"):
        assert data.get(key, []) == [
            {k: v for k, v in item.items() if not k.startswith("real")}
            for item in panel.get(key, [])
        ], key


@pytest.mark.parametrize("station", STATIONS)
def test_the_hardware_on_the_bus_stays_in_the_model(station: str) -> None:
    """The spec is open to all (W11): addresses and detection are not part of the drawing."""
    data = referenssidor.export(text(station))
    drawn = _keys([data[k] for k in referenssidor.DRAWN])
    assert not drawn & {"address", "feedback", "detection"}


@pytest.mark.parametrize("station", STATIONS)
def test_the_export_is_the_engine_s_routes(station: str) -> None:
    model = StationModel.model_validate_json(text(station))
    data = referenssidor.export(text(station))
    routes = derive(model)
    assert [(r["kind"], r["start"], r["end"]) for r in data["routes"]] == [
        (r.kind.value, r.start.name, r.end.name) for r in routes
    ]
    pieces = {p.id: p for p in model.pieces}
    signals = {s.name: s.node for s in model.signals}
    for out, route in zip(data["routes"], routes, strict=True):
        assert out["pieces"] == [[s.piece, s.forward] for s in route.steps]
        assert all(piece in data["pieces"] for piece, _ in out["pieces"])
        # The page lays the route's own switches and their levers; the flank protection is
        # laid beside them, as TKL does (STV-20), and together they are what TKL lays.
        assert not out["switches"].keys() & out["flank"].keys()
        assert {**out["switches"], **out["flank"]} == {
            p: v.value for p, v in route.positions.items()
        }
        assert out["levers"].items() <= {k: v.value for k, v in route.levers.items()}.items()
        for signal, index in out["passed"]:
            step = route.steps[index]
            piece = pieces[step.piece]
            assert (piece.start if step.forward else piece.end) == signals[signal]
        assert out["length"] == round(route.length)


@pytest.mark.parametrize("station", STATIONS)
def test_the_export_is_the_same_every_time(station: str) -> None:
    first = referenssidor.dumps(referenssidor.export(text(station)))
    assert first == referenssidor.dumps(referenssidor.export(text(station)))
    assert json.loads(first) == referenssidor.export(text(station))


def test_it_writes_into_the_spec_s_folders_only(tmp_path: Path) -> None:
    (tmp_path / "ref" / STATIONS[0]).mkdir(parents=True)
    assert referenssidor.main(["--spec", str(tmp_path)]) == 0
    assert sorted(p.relative_to(tmp_path).as_posix() for p in tmp_path.rglob("*.json")) == [
        f"ref/{STATIONS[0]}/{referenssidor.FILE}"
    ]
    with pytest.raises(SystemExit):
        referenssidor.main(["--spec", str(tmp_path / "ingen")])


@pytest.mark.parametrize("station", STATIONS)
def test_the_spec_s_pages_come_from_the_model_files(station: str) -> None:
    """Only where the spec is checked out beside the repo: its routes are the engine's."""
    saved = referenssidor.SPEC / "ref" / station / referenssidor.FILE
    if not saved.exists():
        pytest.skip("specen är inte utcheckad bredvid repot")
    assert saved.read_text("utf-8") == referenssidor.dumps(referenssidor.export(text(station))), (
        "Modellfilen har ändrats: kör uv run python -m tkl.referenssidor och "
        "python tools/vagar.py i specen."
    )

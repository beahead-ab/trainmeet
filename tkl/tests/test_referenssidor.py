"""The reference pages' routes as the engine derives them (RS14, TKL126).

The export is what the spec lays into the reference pages (tools/vagar.py in trainmeet-spec).
Here it is checked against the engine itself; where the spec is checked out beside the repo, its
files are checked against the model files too, so that a changed model shows that the pages
must be built again.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from contracts.station_model import StationModel
from tkl import referenssidor
from tkl.standard import derive

STATIONS = referenssidor.stations()


def text(station: str) -> str:
    return (referenssidor.MODELS / f"{station}.tkl.json").read_text("utf-8")


def test_every_model_file_is_a_station() -> None:
    assert len(STATIONS) == 4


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

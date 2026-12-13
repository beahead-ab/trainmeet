"""CAD-01: export -> import under another account and read the private drawing back."""

import json
from typing import Any

import pytest

from cad import dxf, export, graph, module_files
from cad.dxf_import import read_module
from cad.tests.conftest import API, A, B, World, curve, straight
from cad.tests.test_export import module_of, trapezoid_graph
from cad.tests.test_library import make, save
from contracts.cad import Curve, CurveSides, EdgeSide, Gable, GableEnd, Scale

FILES = API + "/module-files"


def load(world: World, data: bytes, kind: str = "trainmeet") -> Any:
    params = {"kind": kind}
    if kind == "dxf":
        params.update(name="Kopia", scale="N")
    return world.as_(B.id).post(FILES, params=params, files={"file": ("fil", data)})


def test_portable(world: World) -> None:
    original = make(world, straight("Ägarens modul", visibility="all"))
    first = world.as_(A.id)
    base = f"{API}/modules/{original['id']}"
    assert save(world, original, name="Nytt namn").status_code == 200
    assert first.post(base + "/approve", json={"version": 2}).status_code == 200
    summary = first.get(base + "/export").json()
    item = next(f for f in summary["files"] if f["kind"] == "module")
    assert item["file"].endswith("-v2.tm-modul.json")
    download = first.get(item["url"])
    assert download.status_code == 200
    assert item["file"] in download.headers["content-disposition"]
    data = download.json()
    assert data["format"] == "trainmeet.cad.modul/1" and data["source_version"] == 2
    assert data["draft"] is False
    assert all(
        v not in download.text for v in (str(A.id), original["id"], "owner", "photo", "approval")
    )
    assert first.get(base + "/export/1/tm-modul.json").json()["draft"]
    response = load(world, download.content)
    assert response.status_code == 201, response.text
    result = response.json()
    assert result["graph"] == original["graph"] and result["shape"] == original["shape"]
    assert result["id"] != original["id"] and result["owner"]["id"] == str(B.id)
    assert result["visibility"] == "me" and result["name"] == "Nytt namn"
    assert result["approved_version"] is None and not result["drawing"]["plan_approved"]
    assert (result["version"], result["latest"], result["status"]) == (1, 1, "draft")
    private = f"{API}/modules/{result['id']}"
    assert first.get(private).status_code == 404
    assert first.get(private + "/export/1/tm-modul.json").status_code == 404
    assert world.as_(B.id).get(private).json() == result
    assert first.get(base).json()["latest"] == 2
    assert (
        world.browser()
        .post(FILES + "?kind=trainmeet", files={"file": download.content})
        .status_code
        == 401
    )
    for changes in (
        {"format": "trainmeet.cad.modul/2"},
        {"name": "Banan\x00"},
        {"owner": str(A.id)},
        {"id": result["id"]},
        {"graph": {**data["graph"], "pieces": [{"id": "fel"}]}},
        {"shape": {**data["shape"], "width": 20}},
        {"graph": {**data["graph"], "geometry": "schema"}},
        {
            "graph": {
                **data["graph"],
                "nodes": [{**n, "at": [1, 1]} for n in data["graph"]["nodes"]],
            }
        },
    ):
        assert load(world, json.dumps({**data, **changes}).encode()).status_code == 422
    assert load(world, b"x" * (module_files.MAX_BYTES + 1)).status_code == 413
    assert len(world.as_(B.id).get(API + "/modules").json()["modules"]) == 1


@pytest.mark.parametrize("body", [straight(a=[100, 160]), curve()])
def test_dxf_export(world: World, body: dict[str, Any]) -> None:
    original = make(world, body)
    base = f"{API}/modules/{original['id']}/export/1/modul.dxf"
    data = world.as_(A.id).get(base + "?rails=true").content
    response = load(world, data, "dxf")
    assert response.status_code == 201, response.text
    result = response.json()
    assert result["version"] == 1 and result["scale"] == "N" and result["name"] == "Kopia"
    assert result["track_length"] == pytest.approx(original["track_length"], abs=0.01)
    assert result["shape"]["kind"] == original["shape"]["kind"]
    assert result["gables"][0]["tracks"] == pytest.approx(body["gables"][0]["tracks"], abs=0.01)
    for bad in [
        data[:-8],
        b"bad",
        data.replace(b"TRAINMEET UNITS=MM", b"unknown"),
        data.replace(b"SPARMITT", b"RALS"),
        data.replace(b"MODUL", b"FEL"),
    ]:
        result = load(world, bad, "dxf")
        assert result.status_code == 422, result.text
    assert len(world.as_(B.id).get(API + "/modules").json()["modules"]) == 1


@pytest.mark.parametrize("edge", list(EdgeSide))
@pytest.mark.parametrize("sides", list(CurveSides))
def test_round_trip_curve(edge: EdgeSide, sides: CurveSides) -> None:
    made = module_of(
        Curve(width=500, radius=2000, angle=30, edge=edge, sides=sides),
        [Gable(end=end, tracks=[130, 190]) for end in GableEnd],
    )
    new, built = read_module(export.module_dxf(made, None), "Kurva", Scale.H0)
    assert isinstance(new.shape, Curve)
    assert new.shape.edge == edge and new.shape.sides == sides
    assert new.shape.radius == pytest.approx(2000, abs=0.01)
    assert graph.track_length(built) == pytest.approx(made.track_length, abs=0.01)


def test_trapezoid() -> None:
    made = module_of(*trapezoid_graph())
    new, built = read_module(export.module_dxf(made, None), "Trapets", Scale.H0)
    assert new.shape == made.shape
    assert graph.track_length(built) == pytest.approx(made.track_length, abs=0.01)
    assert sum(seg.kind == "arc" for piece in built.pieces for seg in piece.segments) == 2


def test_outline_and_junction(world: World) -> None:
    doc = dxf.Dxf()
    doc.polyline(dxf.OUTLINE, [(100, 100), (1100, 100), (1100, 600), (100, 600)], closed=True)
    for p in [(100, 300), (1100, 300), (1100, 360)]:
        doc.line(dxf.CENTRES, (550, 300), p)
    doc.line(dxf.RAILS, (0, 10), (10, 100))
    data = doc.write().replace(b"999\r\nTRAINMEET UNITS=MM", b"  9\r\n$INSUNITS\r\n 70\r\n4")
    answer = load(world, data, "dxf")
    assert answer.status_code == 201, answer.text
    result = answer.json()
    assert result["gables"][1]["tracks"] == [200, 260]
    assert len(result["graph"]["switches"]) == 1
    assert any(item["kind"] == "switch_assumed" for item in result["checks"])
    doc.circle(dxf.TURNTABLES, (400, 300), 100)
    response = load(world, doc.write(), "dxf")
    assert response.status_code == 422 and "vändskiva" in response.text
    assert len(world.as_(B.id).get(API + "/modules").json()["modules"]) == 1

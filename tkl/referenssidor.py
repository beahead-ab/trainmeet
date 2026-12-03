"""The routes of the reference pages in the spec, as the engine derives them (RS14, TKL126).

The reference interlockings in the spec (trainmeet-spec, ref/<station>/stallverk.html) are built
from the same model files as TKL: for every model file in tkl/referens/ this writes
ref/<station>/motorn.json in the spec's checkout beside the repo, with every route the engine
derives. The spec's own tool lays them into the page (tools/vagar.py in trainmeet-spec), so the
pages set the same routes, with the same switches, levers and flank protection, as TKL does.

    uv run python -m tkl.referenssidor                       # ../trainmeet-spec
    uv run python -m tkl.referenssidor --spec <spec checkout>

Nothing here names a station: the stations are the model files (RS13).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from contracts.station_model import StationModel
from tkl.standard import Route, derive
from tkl.standard.levers import Levers

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "tkl" / "referens"
SPEC = ROOT.parent / "trainmeet-spec"
FILE = "motorn.json"


def stations() -> list[str]:
    """The reference stations: one model file each, named as the station's folder in the spec."""
    return sorted(p.name.removesuffix(".tkl.json") for p in MODELS.glob("*.tkl.json"))


def _route(route: Route, model: StationModel, levers: Levers) -> dict[str, Any]:
    own = {p: v.value for p, v in route.positions.items() if p not in route.flank}
    laid = levers.lay({p: route.positions[p] for p in own})
    if laid is None:  # pragma: no cover - the engine laid them together already
        raise ValueError(f"{route.name}: the route's own switches cannot be laid")
    return {
        "kind": route.kind.value,
        "start": route.start.name,
        "start_kind": route.start.kind.value,
        "end": route.end.name,
        "end_kind": route.end.kind.value,
        "pieces": [[s.piece, s.forward] for s in route.steps],
        "switches": own,
        "levers": {lever: v.value for lever, v in laid.levers.items()},
        "flank": {p: route.positions[p].value for p in sorted(route.flank)},
        "track_circuits": list(route.track_circuits),
        "passed": _passed(route, model),
        "turntable": route.turntable,
        "length": round(route.length),
    }


def _passed(route: Route, model: StationModel) -> list[list[str | int]]:
    """Each signal the route passes, with the index of the step that leaves it."""
    pieces = {p.id: p for p in model.pieces}
    at = {s.name: s.node for s in model.signals}
    starts = [pieces[s.piece].start if s.forward else pieces[s.piece].end for s in route.steps]
    return [[signal, starts.index(at[signal])] for signal in route.passed]


def export(text: str) -> dict[str, Any]:
    """The page data for one model file, given as its text."""
    model = StationModel.model_validate_json(text)
    levers = Levers(model)
    routes = derive(model)
    used = {s.piece for r in routes for s in r.steps}
    return {
        "about": (
            "Vägarna som TKL:s motor räknar fram ur modellfilen i trainmeet (RS14, TKL126). "
            "Görs med uv run python -m tkl.referenssidor och läggs in i sidan med "
            "python tools/vagar.py; ändra aldrig för hand."
        ),
        "model_sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
        "pieces": {
            p.id: [list(point) for point in p.geometry or []] for p in model.pieces if p.id in used
        },
        "routes": [_route(r, model, levers) for r in routes],
    }


def dumps(data: dict[str, Any]) -> str:
    """One piece and one route a line, so that a change in the model reads as a short diff."""

    def line(value: Any) -> str:
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))

    pieces = ",\n".join(f"  {line(k)}:{line(v)}" for k, v in data["pieces"].items())
    routes = ",\n".join(f"  {line(r)}" for r in data["routes"])
    return (
        f'{{\n "about":{line(data["about"])},\n "model_sha256":{line(data["model_sha256"])},\n'
        f' "pieces":{{\n{pieces}\n }},\n "routes":[\n{routes}\n ]\n}}\n'
    )


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Referenssidornas vägar ur motorn (RS14).")
    parser.add_argument("--spec", type=Path, default=SPEC, help="Specens utcheckning.")
    args = parser.parse_args(argv)
    if not (args.spec / "ref").is_dir():
        raise SystemExit(f"Hittar inte specens ref/ i {args.spec}.")
    for station in stations():
        folder = args.spec / "ref" / station
        if not folder.is_dir():
            print(f"{station}: ingen mapp i specen, hoppar över.")
            continue
        data = export((MODELS / f"{station}.tkl.json").read_text("utf-8"))
        (folder / FILE).write_text(dumps(data), encoding="utf-8")
        print(f"{station}: {len(data['routes'])} vägar i ref/{station}/{FILE}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())

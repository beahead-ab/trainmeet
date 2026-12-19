"""The reference pages in the spec, drawn and laid as the engine and the model say (RS14, TKL126).

The reference interlockings in the spec (trainmeet-spec, ref/<station>/stallverk.html) are built
from the same model files as TKL: for every model file in tkl/referens/ this writes
ref/<station>/motorn.json in the spec's checkout beside the repo, with every route the engine
derives and what the page draws: the track pieces, the nodes where they meet, the switches,
levers, signals, track circuits, station tracks, line exits and the turntable, and the panel TKL
draws for the station (its own track plan, else the engine's layout on the grid). The spec's own
tools lay them into the page (tools/vagar.py and tools/ritning.py in trainmeet-spec), so the
pages draw the model's tracks and set the same routes, with the same switches, levers and flank
protection, as TKL does. The owners' addresses and detection on the bus stay in the model.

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
from tkl.standard.graph import Graph
from tkl.standard.levers import Levers
from tkl.standard.outside import OutsideError, panel_of
from tkl.standard.turntable import drawing_centres

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "tkl" / "referens"
SPEC = ROOT.parent / "trainmeet-spec"
FILE = "motorn.json"

# What the page draws, as the model holds it; the hardware on the bus stays in the model.
DRAWN: dict[str, Any] = {
    "switches": {"address": True, "feedback": True, "parts": {"__all__": {"address", "feedback"}}},
    "derailers": {"address": True, "feedback": True},
    "levers": None,
    "signals": {"address": True},
    "track_circuits": {"detection": True, "drop_delay": True},
    "station_tracks": None,
    "line_exits": None,
    "turntables": None,
}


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


def _nodes(model: StationModel) -> dict[str, list[Any]]:
    """Each node's type and where it is: the end of the first piece with a length that meets it
    (a piece without one only where no other piece does), and a turntable's centre where its
    rays end on the rim, as Foto shows it. A node no piece draws has no place, and the page
    cannot draw it."""
    at: dict[str, list[float]] = {}
    drawn = [p for p in model.pieces if p.geometry]
    for p in sorted(drawn, key=lambda p: p.geometry[0] == p.geometry[-1]):
        at.setdefault(p.start, list(p.geometry[0]))
        at.setdefault(p.end, list(p.geometry[-1]))
    for node, centre in drawing_centres(Graph(model)).items():
        at[node] = [round(c, 1) for c in centre]
    return {n.id: [n.type.value, at.get(n.id)] for n in model.nodes}


def _without_real(value: Any) -> Any:
    """The panel on its grid only: the real geometry is in the pieces and nodes already."""
    if isinstance(value, dict):
        return {k: _without_real(v) for k, v in value.items() if not k.startswith("real")}
    if isinstance(value, list):
        return [_without_real(v) for v in value]
    return value


def _panel(model: StationModel) -> dict[str, Any] | None:
    """The panel TKL draws: the station's own track plan, else the engine's; none when neither
    can be made."""
    try:
        panel = panel_of(model)
    except OutsideError:
        return None
    return dict(_without_real(panel.model_dump(mode="json", exclude_defaults=True)))


def export(text: str) -> dict[str, Any]:
    """The page data for one model file, given as its text."""
    model = StationModel.model_validate_json(text)
    levers = Levers(model)
    routes = derive(model)
    return {
        "about": (
            "Vägarna som TKL:s motor räknar fram ur modellfilen i trainmeet, och det som sidan "
            "ritar ur samma modellfil (RS14, TKL126). Görs med uv run python -m tkl.referenssidor "
            "och läggs in i sidan med python tools/vagar.py och python tools/ritning.py; ändra "
            "aldrig för hand."
        ),
        "model_sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
        "source": model.origin.source.value if model.origin else None,
        "pieces": {p.id: [list(point) for point in p.geometry or []] for p in model.pieces},
        "piece_nodes": {p.id: [p.start, p.end] for p in model.pieces},
        "nodes": _nodes(model),
        "routes": [_route(r, model, levers) for r in routes],
        **{
            key: [
                item.model_dump(mode="json", exclude_defaults=True, exclude=exclude)
                for item in getattr(model, key)
            ]
            for key, exclude in DRAWN.items()
        },
        "panel": _panel(model),
    }


def dumps(data: dict[str, Any]) -> str:
    """One piece, node, route, switch or signal a line, so that a change in the model reads as a
    short diff."""

    def line(value: Any) -> str:
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))

    def block(key: str, value: Any, indent: str = " ") -> str:
        if isinstance(value, dict) and value and key == "panel":
            rows = ",\n".join(block(k, v, indent + " ") for k, v in value.items())
            return f"{indent}{line(key)}:{{\n{rows}\n{indent}}}"
        if isinstance(value, dict) and value:
            rows = ",\n".join(f"{indent} {line(k)}:{line(v)}" for k, v in value.items())
            return f"{indent}{line(key)}:{{\n{rows}\n{indent}}}"
        if isinstance(value, list) and value:
            rows = ",\n".join(f"{indent} {line(v)}" for v in value)
            return f"{indent}{line(key)}:[\n{rows}\n{indent}]"
        return f"{indent}{line(key)}:{line(value)}"

    return "{\n" + ",\n".join(block(k, v) for k, v in data.items()) + "\n}\n"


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

"""Private, independent copies of geometry (CAD-01). No file can name its owner or destination."""

from __future__ import annotations

import math
import re
from typing import Final

from fastapi import Request
from pydantic import ValidationError

from cad import checks, editor, geometry, graph, profiles
from cad.errors import Refused, invalid
from cad.library import Modules, Who
from cad.photos_api import parts
from contracts.cad import (
    ArcSegment,
    Curve,
    DrawingSource,
    DrawingState,
    Gable,
    Module,
    ModuleStatus,
    NewModule,
    PortableModule,
    ProblemCode,
    Scale,
    TrackGraph,
)
from contracts.station_model import NodeType

MAX_BYTES: Final = 4 * 1024 * 1024


def portable(module: Module) -> PortableModule:
    return PortableModule(
        format="trainmeet.cad.modul/1",
        source_version=module.version,
        draft=module.status != ModuleStatus.APPROVED,
        name=module.name,
        scale=module.scale,
        shape=module.shape,
        gables=[
            Gable(
                end=g.end,
                norm=g.norm,
                tracks=g.tracks,
                profile=g.profile if g.profile in profiles.SEEDED_BY_ID else None,
            )
            for g in module.gables
        ],
        graph=module.graph,
    )


async def upload(request: Request) -> bytes:
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_BYTES + 16_384:
            raise Refused(413, ProblemCode.INVALID, "Modulfilen får vara högst 4 MB.")
        data.extend(chunk)
    files = parts(request.headers.get("content-type", ""), bytes(data))
    if len(files) != 1 or files[0][0] != "file" or not files[0][1]:
        raise invalid("Välj en modulfil som innehåller en ritning.")
    if len(files[0][1]) > MAX_BYTES:
        raise Refused(413, ProblemCode.INVALID, "Modulfilen får vara högst 4 MB.")
    return files[0][1]


def _validate(new: NewModule, built: TrackGraph, state: DrawingState) -> None:
    # PostgreSQL text and jsonb cannot store NUL, including escaped characters in labels.
    if "\x00" in new.name or any("\\u0000" in obj.model_dump_json() for obj in (new, built)):
        raise invalid("Ritningen innehåller ett ogiltigt tecken i text eller namn.")
    if built.geometry != "mm" or built.symbols:
        raise invalid("Välj en modulritning i millimeter.")
    if (
        len(built.nodes) > 2000
        or len(built.labels) > 2000
        or sum(len(p.segments) for p in built.pieces) > 3000
    ):
        raise invalid("Ritningen är för stor. Exportera en modul i taget.")
    if any(g.profile and g.profile not in profiles.SEEDED_BY_ID for g in new.gables):
        raise invalid("Exportera egna gavelprofiler som mått.")
    if isinstance(new.shape, Curve) and not new.gables[0].tracks:
        raise invalid("En kurvmodul behöver spår 1 vid gavel A.")
    track1 = geometry.track1_of(new.gables[0].tracks)
    positions = {
        (g.end, i): graph.gable_point(new.shape, new.gables, g.end, d)
        for g in new.gables
        for i, d in enumerate(g.tracks, 1)
    }
    for node in built.nodes:
        if node.gable is not None:
            point = positions.pop((node.gable, node.track or 0), None)
            if point is None or math.dist(node.at, point) > 0.5:
                raise invalid("Spårens lägen stämmer inte med gavelmåtten.")
    if positions:
        raise invalid("Det saknas spår i en gavel.")
    ids = {x.id for x in built.nodes} | {p.id for p in built.pieces}
    ids.update(s.id for s in built.switches)
    ids.update(label.id for label in built.labels)
    if any(label.ref and label.ref not in ids for label in built.labels):
        raise invalid("En etikett hänvisar till en del som saknas.")
    if built.issued > 10**9 or any(
        re.fullmatch(r"[a-z][0-9]+", i) and int(i[1:]) > built.issued for i in ids
    ):
        raise invalid("Ritningens id-serie är ogiltig.")
    if sorted(s.node for s in built.switches) != sorted(
        n.id for n in built.nodes if n.type == NodeType.SWITCH
    ):
        raise invalid("En växel saknar koppling till sina spår.")
    points = [n.at for n in built.nodes] + [label.at for label in built.labels]
    length = 0.0
    for piece in built.pieces:
        for seg in piece.segments:
            points.extend((seg.start, seg.end))
            if isinstance(seg, ArcSegment):
                points.append(seg.center)
            length += graph.segment_length(seg)
    if (
        not math.isfinite(length)
        or length > 500_000
        or any(not math.isfinite(v) or abs(v) > 100_000 for p in points for v in p)
    ):
        raise invalid("Ritningens koordinater eller spårlängder är ogiltiga.")
    for piece in built.pieces:
        for seg in piece.segments:
            if not all(geometry.inside(new.shape, track1, p) for p in graph.sample(seg, step=25)):
                raise invalid("Ett spår ligger utanför modulramen.")
    drawing = editor.Drawing.of(new.scale, new.shape, new.gables, built, state)
    drawing.validate()
    if len(drawing.nodes) != len(built.nodes) or drawing.graph().complete != built.complete:
        raise invalid("Ritningen har lösa noder eller oklara spår mellan gavlarna.")
    checks.find(drawing)


def import_module(
    modules: Modules, who: Who, kind: str, data: bytes, name: str | None, scale: Scale | None
) -> Module:
    state = DrawingState(source=DrawingSource.FILE)
    try:
        if kind == "trainmeet":
            file = PortableModule.model_validate_json(data, extra="forbid", strict=True)
            new = NewModule(name=file.name, scale=file.scale, shape=file.shape, gables=file.gables)
            built = file.graph
            source = f"TrainMeet-modul, version {file.source_version}"
        elif kind == "dxf":
            from cad.dxf_import import read_module

            if not scale or not name or not name.strip():
                raise invalid("Ange modulens namn och modellskala.")
            new, built = read_module(data, name, scale)
            source = "DXF"
        else:
            raise invalid("Välj en TrainMeet-modul eller en DXF-ritning.")
        _validate(new, built, state)
    except ValidationError as error:
        if any(e["loc"] == ("format",) for e in error.errors(include_input=False)):
            raise invalid(
                "Välj en TrainMeet-modul i filformat version 1 från Exportera."
            ) from error
        raise invalid("Filen saknar giltiga modulmått eller en sammanhängande spårgraf.") from error
    except editor.EditError as error:
        raise invalid(str(error)) from error
    except (ValueError, KeyError, IndexError, ArithmeticError, RecursionError) as error:
        raise invalid("Ritningen kunde inte läsas. Kontrollera filens format och mått.") from error
    return modules.create(who, new, made_from=f"Privat kopia ur {source}", drawn=(built, state))

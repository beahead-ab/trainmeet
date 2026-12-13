"""One module from a bounded 2-D ASCII DXF (CAD-01). Read actual centre lines, never rails.
All math after parsing uses CAD coordinates, y down. No blocks, scripts or external references.
"""

from __future__ import annotations

import math
from collections import defaultdict
from collections.abc import Iterator
from dataclasses import dataclass

from cad import curves, dxf, geometry
from cad.errors import invalid
from contracts.cad import (
    ArcSegment,
    Curve,
    CurveSides,
    EdgeSide,
    Gable,
    GableEnd,
    GraphNode,
    GraphPiece,
    GraphSwitch,
    LineSegment,
    NewModule,
    Scale,
    Segment,
    Shape,
    Straight,
    TrackGraph,
    Trapezoid,
)
from contracts.station_model import NodeType, Point, SwitchType

EPS = 0.05
FRAME = {"MODUL", "MODULRAM", "KANT1"}
CENTRE = {"SPARMITT", "SPÅRMITT"}


def _entities(data: bytes) -> Iterator[dxf.Entity]:
    if b"\x00" in data or data.count(b"\n") > 240_000:
        raise invalid("Välj en DXF i textformat med en enda modul.")
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = data.decode("cp1252")
    lines = text.replace("\r\n", "\n").replace("\r", "\n").rstrip("\n").split("\n")
    if not lines or len(lines) % 2 or len(lines) > 240_000:
        raise invalid("DXF-filen är ofullständig.")
    pairs = [
        (int(code), value.strip()) for code, value in zip(lines[::2], lines[1::2], strict=True)
    ]
    if pairs[-1] != (0, "EOF"):
        raise invalid("DXF-filen saknar filslut.")
    section = ""
    seen = set()
    units: list[str] = []
    current: dxf.Entity | None = None
    for i, (code, value) in enumerate(pairs):
        if code == 0:
            if current is not None:
                yield current
                current = None
            if value == "SECTION":
                if section or pairs[i + 1][0] != 2 or pairs[i + 1][1] in seen:
                    raise invalid("Ogiltiga DXF-avsnitt.")
                section = pairs[i + 1][1]
                seen.add(section)
            elif value == "ENDSEC":
                section = ""
            elif section == "ENTITIES":
                current = dxf.Entity(value, "")
        elif section == "HEADER" and (code, value) == (9, "$INSUNITS"):
            units.append(pairs[i + 1][1] if pairs[i + 1][0] == 70 else "?")
        elif section == "HEADER" and (code, value) == (999, "TRAINMEET UNITS=MM"):
            units.append("4")
        elif current is not None:
            current.values.setdefault(code, []).append(value)
            if code == 8:
                current.layer = value.upper().replace(" ", "").replace("_", "").replace("-", "")
    if section or "ENTITIES" not in seen:
        raise invalid("DXF-filen saknar ett helt ritningsavsnitt.")
    if not units or set(units) != {"4"}:
        raise invalid(
            "DXF-filen saknar millimeter som längdenhet. Exportera i millimeter och försök igen."
        )


def _paths(data: bytes) -> Iterator[tuple[str, Segment]]:
    poly: dxf.Entity | None = None
    for entity in _entities(data):
        e = entity
        if e.layer in {dxf.TURNTABLES.name, "VÄNDSKIVA"}:
            raise invalid(
                "Ritningen har en vändskiva. Använd en TrainMeet-modul så att bron följer med."
            )
        if poly and e.kind == "SEQEND":
            e, poly = poly, None
        elif poly and e.kind != "VERTEX":
            raise invalid("En linje i modulritningen är ofullständig.")
        elif not poly and e.layer not in FRAME | CENTRE:
            continue
        if any(
            float(v) != 0 for code in (30, 31, 38, 42, 67, 210, 220) for v in e.values.get(code, [])
        ) or any(float(v) != 1 for v in e.values.get(230, [])):
            raise invalid("Välj en plan ritning. Spara böjda spår som ARC.")
        if poly:
            if int(e.values.get(70, ["0"])[0]) != 0:
                raise invalid("Spara linjens hörn som plana punkter utan kurvanpassning.")
            poly.vertices.append(e.point())
            continue
        layer = e.layer
        if e.kind == "LINE":
            yield layer, LineSegment(start=e.point(), end=e.point(11))
        elif e.kind == "ARC":
            start, end = dxf.arc_ends(e)
            yield (
                layer,
                ArcSegment(
                    start=start, end=end, center=e.point(), radius=e.number(40), clockwise=False
                ),
            )
        elif e.kind in ("POLYLINE", "LWPOLYLINE"):
            if int(e.values.get(70, ["0"])[0]) & ~129:
                raise invalid("Spara ramen som en plan linje.")
            if e.kind == "LWPOLYLINE":
                e.vertices = [
                    (float(x), -float(y)) for x, y in zip(e.values[10], e.values[20], strict=True)
                ]
                if e.number(90) != len(e.vertices):
                    raise invalid("Fel antal hörn i DXF-filen.")
            elif not e.vertices:
                poly = e
                continue
            if len(e.vertices) < 2:
                raise invalid("Ofullständig linje i DXF-filen.")
            if int(e.values.get(70, ["0"])[0]) & 1 and e.vertices[-1] != e.vertices[0]:
                e.vertices.append(e.vertices[0])
            for a, b in zip(e.vertices, e.vertices[1:], strict=False):
                yield layer, LineSegment(start=a, end=b)
        elif e.kind not in ("TEXT", "MTEXT", "DIMENSION", "POINT"):
            raise invalid("Spara ram och spårmitt som LINE, ARC eller plan POLYLINE utan bågar.")
    if poly:
        raise invalid("En linje i modulritningen är ofullständig.")


def _near(a: Point, b: Point) -> bool:
    return math.dist(a, b) <= EPS


@dataclass(frozen=True)
class Local:
    origin: Point
    across: Point

    def point(self, p: Point) -> Point:
        a, b = self.across
        x, y = curves.sub(p, self.origin)
        return (round(x * b - y * a, 6), round(x * a + y * b, 6))

    def convert(self, seg: Segment) -> Segment:
        start, end = self.point(seg.start), self.point(seg.end)
        if isinstance(seg, ArcSegment):
            return ArcSegment(
                start=start,
                end=end,
                center=self.point(seg.center),
                radius=seg.radius,
                clockwise=False,
            )
        return LineSegment(start=start, end=end)


def _matches(want: curves.Seg, actual: Segment) -> bool:
    if isinstance(want, curves.Arc):
        if not isinstance(actual, ArcSegment) or not _near(want.center, actual.center):
            return False
        start, end = (want.end, want.start) if want.clockwise else (want.start, want.end)
        return _near(start, actual.start) and _near(end, actual.end)
    return isinstance(actual, LineSegment) and (
        (_near(want.start, actual.start) and _near(want.end, actual.end))
        or (_near(want.end, actual.start) and _near(want.start, actual.end))
    )


def _frame(
    outline: list[tuple[str, Segment]], tracks: list[Segment]
) -> tuple[Shape, list[Segment]]:
    """Take a possible gable A and check all four edges against CAD's forward model.
    Prefer the marked Kant 1, otherwise the frame with the most track ends at its gables."""
    if len(outline) != 4:
        raise invalid("Välj en modul med en sluten ram av fyra sidor på lagret MODUL.")
    choices: list[tuple[int, float, Shape, list[Segment]]] = []
    for layer, side in outline:
        if layer == "KANT1" or not isinstance(side, LineSegment):
            continue
        for start, end in [(side.start, side.end), (side.end, side.start)]:
            width = math.dist(start, end)
            angle = curves.heading(start, end)
            local = Local(start, curves.unit(angle))
            frames = [(k, local.convert(seg)) for k, seg in outline]
            edges = [
                s
                for k, s in frames
                if (_near(s.start, (0, 0)) or _near(s.end, (0, 0)))
                and not (_near(s.start, (0, width)) or _near(s.end, (0, width)))
            ]
            if len(edges) != 1:
                continue
            front = edges[0]
            corner = front.end if _near(front.start, (0, 0)) else front.start
            if corner[0] <= EPS:
                continue
            other = [
                s
                for k, s in frames
                if s is not front
                and isinstance(s, LineSegment)
                and (_near(s.start, corner) or _near(s.end, corner))
            ]
            if len(other) != 1:
                continue
            back = other[0].end if _near(other[0].start, corner) else other[0].start
            pieces = [local.convert(s) for s in tracks]
            ends = [p for s in pieces for p in (s.start, s.end)]
            a = [p[1] for p in ends if abs(p[0]) <= EPS and 0 < p[1] < width]
            first = min(a, default=0.0)
            x, y = corner
            shape: Shape
            if abs(back[0] - x) <= EPS and back[1] > y and isinstance(front, LineSegment):
                if abs(back[1] - width) <= EPS and abs(y) <= EPS:
                    shape = Straight(length=x, width=width)
                else:
                    shape = Trapezoid(length=x, width_a=width, width_b=back[1] - y, offset=y)
            elif first and abs(y) > EPS:
                phi = math.atan2(x - back[0], back[1] - y)
                if abs(math.sin(phi)) < 1e-6 or abs(phi) >= math.pi or y * phi <= 0:
                    continue
                radius = x / abs(math.sin(phi)) - math.copysign(first, phi)
                if not 0 < radius <= 20000:
                    continue
                shape = Curve(
                    radius=radius,
                    width=width,
                    angle=math.degrees(abs(phi)),
                    edge=EdgeSide.OUTER if phi > 0 else EdgeSide.INNER,
                    sides=CurveSides.BENT if isinstance(front, ArcSegment) else CurveSides.STRAIGHT,
                )
            else:
                continue
            edge, rest = dxf.outline_segments(shape, first)
            expected = edge + rest
            if not all(any(_matches(w, s) for _, s in frames) for w in expected):
                continue
            if any(k == "KANT1" and not _matches(edge[0], s) for k, s in frames):
                continue
            b = geometry.gable_line(shape, first, GableEnd.B)
            count = len(a) + sum(abs(b.depth(p)) <= EPS for p in ends)
            choices.append((count, local.across[1], shape, pieces))
    if not choices:
        raise invalid(
            "Ramen är öppen eller har en form som CAD inte kan läsa. Kontrollera MODUL och KANT1."
        )
    _, _, shape, pieces = max(choices, key=lambda ch: ch[:2])
    return shape, pieces


def _graph(shape: Shape, pieces: list[Segment]) -> tuple[list[Gable], TrackGraph]:
    positions: list[Point] = []
    legs: dict[int, list[GraphPiece]] = defaultdict(list)

    def index(point: Point) -> int:
        for i, p in enumerate(positions):
            if _near(p, point):
                return i
        positions.append(point)
        return len(positions) - 1

    paths: list[GraphPiece] = []
    for i, seg in enumerate(pieces, 1):
        a, b = index(seg.start), index(seg.end)
        if a == b:
            raise invalid("En spårbit i DXF-filen saknar längd.")
        path = GraphPiece(id=f"s{i}", start=f"n{a + 1}", end=f"n{b + 1}", segments=[seg])
        legs[a].append(path)
        legs[b].append(path)
        paths.append(path)
    gables: list[Gable] = []
    nodes: list[GraphNode] = []
    switches: list[GraphSwitch] = []
    joints: dict[int, tuple[GableEnd, int]] = {}
    for end in (GableEnd.A, GableEnd.B):
        first = geometry.track1_of(gables[0].tracks) if gables else 0.0
        line = geometry.gable_line(shape, first, end)
        hits = sorted(
            (round(line.offset(p), 5), i)
            for i, p in enumerate(positions)
            if abs(line.depth(p)) <= EPS and 0 < line.offset(p) < line.width
        )
        for t, (_, i) in enumerate(hits, 1):
            joints[i] = end, t
        gables.append(Gable(end=end, tracks=[distance for distance, _ in hits]))
    for i, p in enumerate(positions):
        ident = f"n{i + 1}"
        linked = legs[i]
        if i in joints:
            gable, track = joints[i]
            nodes.append(
                GraphNode(id=ident, type=NodeType.MODULE_JOINT, at=p, gable=gable, track=track)
            )
            continue
        if len(linked) > 3:
            raise invalid(
                "Flera spår möts i samma punkt. Använd en TrainMeet-modul för korsningar."
            )
        if len(linked) == 3:
            # Choose the closest pair of outgoing legs. CAD's normal Att kolla blocks an
            # unknown turnout until the owner confirms it or selects its actual design.
            def direction(piece: GraphPiece, node: str = ident) -> float:
                seg = curves.from_segment(piece.segments[0])
                return curves.start_heading(seg if piece.start == node else curves.reverse(seg))

            dirs = [direction(leg) for leg in linked]
            trunk = max(range(3), key=lambda j: math.cos(dirs[(j + 1) % 3] - dirs[(j + 2) % 3]))
            straight, diverging = sorted(
                (j for j in range(3) if j != trunk), key=lambda j: math.cos(dirs[j] - dirs[trunk])
            )
            switches.append(
                GraphSwitch(
                    id=f"v{len(switches) + 1}",
                    node=ident,
                    type=SwitchType.ORDINARY,
                    trunk=linked[trunk].id,
                    straight=linked[straight].id,
                    diverging=linked[diverging].id,
                )
            )
        nodes.append(
            GraphNode(id=ident, type=NodeType.SWITCH if len(linked) == 3 else NodeType.JOINT, at=p)
        )
    return gables, TrackGraph(
        nodes=nodes, pieces=paths, switches=switches, issued=len(nodes) + len(paths) + len(switches)
    )


def read_module(data: bytes, name: str, scale: Scale) -> tuple[NewModule, TrackGraph]:
    frame: list[tuple[str, Segment]] = []
    tracks: list[Segment] = []
    for layer, seg in _paths(data):
        if not all(math.isfinite(n) for n in (*seg.start, *seg.end)):
            raise invalid("DXF-filen har ogiltiga koordinater.")
        if layer in FRAME:
            frame.append((layer, seg))
        else:
            tracks.append(seg)
        if len(frame) > 4 or len(tracks) > 1500:
            raise invalid("Välj en enda modul med fyra ramsidor och högst 1 500 spårdelar.")
    if not tracks:
        raise invalid("Spårmitt saknas. Lägg spårens mittlinjer på lagret SPARMITT.")
    shape, pieces = _frame(frame, tracks)
    gables, built = _graph(shape, pieces)
    return NewModule(name=name, scale=scale, shape=shape, gables=gables), built

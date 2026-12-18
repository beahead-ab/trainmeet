"""Where a turntable in the track drawing is shown in Foto (RS4).

The graph joins every ray at a single node. A CAD drawing may extend the
rays to that node, while a drawing of the pit may end them on the rim.
This affects display only, never the graph or the order of the tracks.
"""

import math

from contracts.station_model import Point, Turntable
from tkl.standard.graph import Graph


def drawing_centres(graph: Graph) -> dict[str, Point]:
    """Only override the panel's usual node position for an unambiguous rim."""
    return {
        t.node: centre
        for t in graph.model.turntables
        if (centre := _rim_centre(graph, t)) is not None
    }


def _rim_centre(graph: Graph, table: Turntable) -> Point | None:
    radius = (table.diameter or 0) / 2
    if not math.isfinite(radius) or radius <= 0 or len(table.tracks) < 2:
        return None
    tracks = {t.piece for t in table.tracks}
    if len(tracks) != len(table.tracks) or tracks != set(graph.touching.get(table.node, [])):
        return None

    # Endpoints and angles in the drawings are rounded independently.
    # Allow two percent of the radius (roughly one degree) of disagreement.
    tolerance = 0.02 * radius
    candidates: list[Point] = []
    ends: list[Point] = []
    for track in table.tracks:
        piece = graph.pieces[track.piece]
        path = piece.geometry if piece.start == table.node else piece.geometry[::-1]
        if len(path) < 2 or not math.isfinite(track.angle):
            return None
        end = path[0]
        other = next((p for p in path[1:] if p != end), None)
        if other is None:
            return None

        # Follow each ray one radius back towards the pit. A track remapped to
        # another node may still carry its previous geometry: check its bearing.
        scale = radius / math.dist(end, other)
        dx, dy = (other[0] - end[0]) * scale, (other[1] - end[1]) * scale
        angle = math.radians(track.angle)
        expected = (radius * math.cos(angle), -radius * math.sin(angle))
        if not math.dist((dx, dy), expected) <= tolerance:
            return None
        candidates.append((end[0] - dx, end[1] - dy))
        ends.append(end)

    if all(math.dist(p, ends[0]) <= tolerance for p in ends):
        return None
    n = len(candidates)
    centre = (math.fsum(x for x, _ in candidates) / n, math.fsum(y for _, y in candidates) / n)
    return centre if all(math.dist(p, centre) <= tolerance for p in candidates) else None

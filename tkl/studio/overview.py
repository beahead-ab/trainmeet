"""The overview's drawing (FR31, FR48, TKL88): the tracks, switches and main signals a station's
catalogue reaches, as a simple drawing on a grid read from left to right.

The panel is the station's own picture: a piece for each track circuit, and a ladder with a joint
wherever the owner's drawing has one. The overview shows several stations at a time and needs
only what a remote dispatcher reads: one line for each track, one straight line from switch to
switch, and the rows close together. The panel's runs become the overview in four steps:

1. Joints go. Where only two flat runs of the same track meet, or two leaning ones, and nothing
   stands there, they become one. So do the two lines through a crossing, when no route turns
   in it.
2. A switch stands on its nearest track's row. The panel may lead a ladder up to the farthest
   track and let the nearer one fall back from there. The overview puts the switch where the
   nearer track lies, and the ladder goes on from it to the farther one, so that no route climbs
   past its track and down again. A way round that only dips below its tracks is drawn level,
   and a signal in the middle of a ladder moves to the row at its nearest end (FR48).
3. The rows are the tracks' own, numbered from the top, with none for a bend.
4. The columns leave room: a station track holds its number and a train's, a switch leans the
   same way everywhere, and what stands above each other on the panel still does.

Pure geometry without I/O. No code here names a station (RS13).
"""

from __future__ import annotations

from collections.abc import Collection, Iterable, Sequence
from dataclasses import dataclass, field
from typing import Final

EPSILON: Final = 1e-6
LEAN: Final = 2
"""How many columns a switch leans for each row it crosses."""
TRACK: Final = 6
"""The fewest columns of a station track: its number and a train's five digits over it."""


@dataclass(eq=False)
class Point:
    """Where stretches meet, a signal stands or a line leaves, with its place on the panel. The
    step that numbers the rows and the columns fills in the grid's."""

    x: float
    y: float
    kept: bool = False
    """A signal stands here or a line leaves: the point stays."""
    row: int = 0
    column: int = 0


@dataclass(frozen=True)
class Run:
    """A straight run of a piece on the panel, from one corner to the next."""

    piece: str
    index: int
    a: tuple[float, float]
    b: tuple[float, float]
    track: str | None = None
    platform: bool = False


@dataclass(eq=False)
class Stretch:
    """A line in the overview, from its left end to its right: a flat one is a track, a leaning
    one a switch between two rows."""

    left: Point
    right: Point
    runs: tuple[tuple[str, int], ...]
    track: str | None = None
    platform: bool = False

    @property
    def flat(self) -> bool:
        return abs(self.left.y - self.right.y) < EPSILON

    @property
    def ends(self) -> tuple[Point, Point]:
        return self.left, self.right

    def other(self, point: Point) -> Point:
        return self.right if point is self.left else self.left


@dataclass
class Drawing:
    """The runs as stretches between points, and the way back from a run to its stretches."""

    stretches: list[Stretch] = field(default_factory=list)
    points: list[Point] = field(default_factory=list)
    stands: list[Point] = field(default_factory=list)
    """Where each of the kept places came to stand, in the order they were given."""

    @property
    def rows(self) -> int:
        return max((p.row for p in self.points), default=0) + 1

    @property
    def columns(self) -> int:
        return max((p.column for p in self.points), default=0)

    def at(self, point: Point) -> list[Stretch]:
        return [s for s in self.stretches if point in s.ends]

    def nearest(self, x: float, y: float) -> Point:
        return min(self.points, key=lambda p: (p.x - x) ** 2 + (p.y - y) ** 2)

    def of(self, run: tuple[str, int]) -> list[Stretch]:
        """The stretches a run is in, from left to right."""
        found = [s for s in self.stretches if run in s.runs]
        return sorted(found, key=lambda s: s.left.x)


Turn = frozenset[tuple[str, int]]
"""Two runs that follow each other in a route."""


def draw(
    runs: Sequence[Run], turns: Collection[Turn], kept: Iterable[tuple[float, float]]
) -> Drawing:
    """The overview's drawing of the runs: `turns` are the runs that follow each other in the
    routes, and `kept` is where the signals stand and the lines leave, on the panel."""
    drawing = _gathered(runs)
    if not drawing.points:
        return drawing
    for x, y in kept:
        drawing.stands.append(drawing.nearest(x, y))
        drawing.stands[-1].kept = True
    _join(drawing, turns)
    while _lower(drawing) or _level(drawing) or _stand(drawing):
        _join(drawing, turns)
    _number_rows(drawing)
    _number_columns(drawing)
    return drawing


def _gathered(runs: Sequence[Run]) -> Drawing:
    """The runs as stretches, with one point wherever they meet."""
    drawing = Drawing()

    def point(cell: tuple[float, float]) -> Point:
        for found in drawing.points:
            if abs(found.x - cell[0]) < EPSILON and abs(found.y - cell[1]) < EPSILON:
                return found
        made = Point(*cell)
        drawing.points.append(made)
        return made

    for run in runs:
        left, right = sorted((run.a, run.b))
        drawing.stretches.append(
            Stretch(point(left), point(right), ((run.piece, run.index),), run.track, run.platform)
        )
    return drawing


# --- 1. the joints -------------------------------------------------------------------------------


def _join(drawing: Drawing, turns: Collection[Turn]) -> None:
    """Two stretches that go on into each other become one, wherever nothing else is."""
    for point in list(drawing.points):
        if point.kept:
            continue
        pairs = _pairs(drawing.at(point), point, turns)
        if pairs is None:
            continue
        for one, other in pairs:
            left, right = (one, other) if one.right is point else (other, one)
            drawing.stretches[drawing.stretches.index(left)] = Stretch(
                left.left,
                right.right,
                (*left.runs, *(r for r in right.runs if r not in left.runs)),
                left.track,
                left.platform or right.platform,
            )
            drawing.stretches.remove(right)
        drawing.points.remove(point)


def _pairs(
    here: list[Stretch], point: Point, turns: Collection[Turn]
) -> list[tuple[Stretch, Stretch]] | None:
    """The stretches at the point that go on into each other, or None when it must stay."""
    if len(here) == 2:
        one, other = here
        return [(one, other)] if _goes_on(one, other, point) else None
    if len(here) != 4 or any(s.flat for s in here):
        return None
    first = here[0]
    across = next((s for s in here[1:] if _goes_on(first, s, point)), None)
    if across is None:
        return None
    one, other = (s for s in here if s is not first and s is not across)
    if not _goes_on(one, other, point):
        return None
    turned = any(
        frozenset((a, b)) in turns
        for s in (first, across)
        for t in (one, other)
        for a in s.runs
        for b in t.runs
    )
    return None if turned else [(first, across), (one, other)]


def _goes_on(one: Stretch, other: Stretch, point: Point) -> bool:
    """The same line on both sides of the point: a flat one with the same track, or a leaning
    one that keeps on the same way."""
    if (one.right is point) == (other.right is point) or one.flat != other.flat:
        return False
    if one.flat:
        return one.track == other.track
    return (one.right.y > one.left.y) == (other.right.y > other.left.y)


# --- 2. the nearest row --------------------------------------------------------------------------


def _free(drawing: Drawing, y: float, left: float, right: float) -> bool:
    """Nothing else lies on the row between the two places."""
    return not any(
        s.flat
        and abs(s.left.y - y) < EPSILON
        and s.left.x < right - EPSILON
        and s.right.x > left + EPSILON
        for s in drawing.stretches
    )


def _stand(drawing: Drawing) -> bool:
    """Move one signal from the middle of a ladder to the row at the ladder's nearest end. True
    when one moved."""
    for point in drawing.points:
        here = drawing.at(point)
        if not point.kept or len(here) != 2 or any(s.flat for s in here):
            continue
        for end in sorted((s.other(point) for s in here), key=lambda p: abs(p.y - point.y)):
            if _free(drawing, end.y, *sorted((point.x, end.x))):
                point.y = end.y
                return True
    return False


def _level(drawing: Drawing) -> bool:
    """Lift one level bit without a track that a way only dips down to, or climbs up to, up to
    the nearest row it came from. True when one moved."""
    for bit in drawing.stretches:
        if not bit.flat or bit.track is not None or any(p.kept for p in bit.ends):
            continue
        sides = [[s for s in drawing.at(p) if s is not bit] for p in bit.ends]
        if any(len(side) != 1 or side[0].flat for side in sides):
            continue
        near, far = (side[0].other(p) for side, p in zip(sides, bit.ends, strict=True))
        if (near.y - bit.left.y) * (far.y - bit.left.y) < 0:
            continue
        for y in sorted((near.y, far.y), key=lambda y: abs(y - bit.left.y)):
            left = near.x if abs(near.y - y) < EPSILON else bit.left.x
            right = far.x if abs(far.y - y) < EPSILON else bit.right.x
            if _free(drawing, y, left, right):
                bit.left.y = bit.right.y = y
                return True
    return False


def _lower(drawing: Drawing) -> bool:
    """Move one switch that a ladder passes the nearer track's row to reach down to that row.
    True when one moved."""
    for fork in drawing.points:
        here = drawing.at(fork)
        if fork.kept or len(here) != 3:
            continue
        for back in here:
            if not back.flat and _lowered(drawing, fork, here, back):
                return True
    return False


def _lowered(drawing: Drawing, fork: Point, here: list[Stretch], back: Stretch) -> bool:
    """The switch at the fork with the nearer track behind `back`. From the ladder's side comes
    a flat lead or the ladder itself, and on the far side the farther track goes on."""
    near = back.other(fork)
    onward = fork is back.left
    ahead = next((s for s in here if s is not back and (s.left is fork) == onward and s.flat), None)
    lead = next((s for s in here if s is not back and s is not ahead), None)
    if ahead is None or lead is None or (lead.right is fork) != onward:
        return False
    ladder, top = lead, fork
    if lead.flat:
        top = lead.other(fork)
        up = [s for s in drawing.at(top) if s is not lead]
        if lead.track is not None or top.kept or len(up) != 1:
            return False
        ladder = up[0]
    if ladder.flat or (ladder.right is top) != onward:
        return False
    foot = ladder.other(top)
    if not min(foot.y, fork.y) < near.y < max(foot.y, fork.y) or ahead.other(fork) is top:
        return False
    if not _free(drawing, near.y, *sorted((top.x, near.x))):
        return False
    # The ladder ends at the nearer track's row, with the switch there; from it goes a leaning
    # line on to the farther track, which begins above where the nearer one did.
    begins = Point(near.x, fork.y)
    if not min(fork.x, ahead.other(fork).x) < begins.x < max(fork.x, ahead.other(fork).x):
        begins.x = (fork.x + ahead.other(fork).x) / 2
    drawing.points.append(begins)
    fork.y = top.y = near.y
    ends = (fork, begins) if onward else (begins, fork)
    drawing.stretches.append(Stretch(*ends, ahead.runs))
    if onward:
        ahead.left = begins
    else:
        ahead.right = begins
    return True


# --- 3. the rows ---------------------------------------------------------------------------------


def _number_rows(drawing: Drawing) -> None:
    levels: list[float] = []
    for y in sorted(p.y for p in drawing.points):
        if not levels or y - levels[-1] > EPSILON:
            levels.append(y)
    for point in drawing.points:
        point.row = min(range(len(levels)), key=lambda i: abs(levels[i] - point.y))


# --- 4. the columns ------------------------------------------------------------------------------


def _room(stretch: Stretch) -> int:
    """The fewest columns the stretch needs."""
    if stretch.left.row != stretch.right.row:
        return LEAN * abs(stretch.left.row - stretch.right.row)
    return TRACK if stretch.track is not None else 1


def _number_columns(drawing: Drawing) -> None:
    """Each point as far to the left as what stands before it allows. A bend, where a track
    turns into a switch, follows its switch and is in nobody's way on the other rows."""
    bends = {
        id(p): s
        for p in drawing.points
        if not p.kept and len(here := drawing.at(p)) == 2
        for s in here
        if not s.flat
    }
    placed: list[Point] = []
    reached = 0
    for point in sorted(drawing.points, key=lambda p: (p.x, p.y)):
        before = [s for s in drawing.at(point) if s.right is point]
        least = max((s.left.column + _room(s) for s in before), default=0)
        beside = [p for p in placed if p.row == point.row]
        least = max(least, *(p.column + 1 for p in beside)) if beside else least
        if id(point) not in bends:
            same = [p.column for p in placed if id(p) not in bends and abs(p.x - point.x) < EPSILON]
            least = max(least, reached, *same)
            reached = least
        point.column = least
        placed.append(point)
    for point in reversed(placed):
        lean = bends.get(id(point))
        if lean is None or lean.left is not point or id(lean.right) in bends:
            continue
        point.column = max(point.column, lean.right.column - _room(lean))

"""The dial for the track on the page Skivan (SD33, SD83, TKL72): turning it turns the bridge, a
step per track around the turntable, and pressing it lays the route from the turntable to the
track it stands on.

The bridge is the interlocking's: the dial turns it with the same panel function as the panel, so
a route that holds the bridge says no, and a bridge turned from the panel is where the next step
starts. The deck only remembers which end of the bridge the dial stands on, for the tracks that
lie opposite each other.

No code here names a station (RS13).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Final

from contracts.station_model import PanelFunctionType, Turntable
from contracts.tkl import (
    RouteKind,
    TklDeckPage,
    TklDeckRoute,
    TklDeckStrip,
    TklFunctionShown,
)
from tkl.deck import look

if TYPE_CHECKING:
    from tkl.deck.logic import Deck, World
    from tkl.stallverk import Plant

LABEL: Final = "Skivan"
NOWHERE: Final = "\N{EN DASH}"


@dataclass(frozen=True)
class Stand:
    """The track the dial stands on, and the route a press would lay to it."""

    piece: str
    name: str
    end: str | None = None
    kind: RouteKind | None = None
    reason: str | None = None
    """Why the route cannot be laid now; None when it can."""


def named(plant: Plant, route: TklDeckRoute) -> tuple[str, str] | None:
    """A route to or from a turntable as its key says it: which way, and the track. None for
    the other routes."""
    tables = [t.id for t in plant.model.turntables]
    for table in tables:
        word = LABEL.lower() if len(tables) == 1 else table
        if route.end == table:
            return f"till {word}", route.start
        if route.start == table:
            return f"från {word}", route.end
    return None


def _table(world: World, page: TklDeckPage) -> Turntable | None:
    return next((t for t in world.plant.model.turntables if t.id == page.turntable), None)


def function_of(world: World, page: TklDeckPage) -> TklFunctionShown | None:
    """The turntable's panel function, which turns the bridge."""
    return next(
        (
            f
            for f in world.state.functions
            if f.type == PanelFunctionType.TURNTABLE and f.at == page.turntable
        ),
        None,
    )


def _piece(deck: Deck, world: World, table: Turntable) -> str | None:
    """Where the dial stands: its own last track while the bridge still lies along it, else the
    track the interlocking says."""
    at = world.state.turntables.get(table.id)
    chosen = deck.bridge.get(table.id)
    if at is None:
        return None
    return chosen if chosen in world.plant.alignment(table.id, at) else at


def after(deck: Deck, world: World, page: TklDeckPage, step: int) -> str | None:
    """The track so many steps on: to the right is clockwise, as the hand turns."""
    table = _table(world, page)
    if table is None or not table.tracks:
        return None
    around = [t.piece for t in sorted(table.tracks, key=lambda t: -(t.angle % 360))]
    here = _piece(deck, world, table)
    if here not in around:
        return around[0] if step > 0 else around[-1]
    return around[(around.index(here) + step) % len(around)]


def stand(deck: Deck, world: World, page: TklDeckPage) -> Stand | None:
    """The track the dial stands on; None until the bridge has been turned."""
    table = _table(world, page)
    function = function_of(world, page)
    piece = _piece(deck, world, table) if table is not None else None
    if table is None or function is None or piece is None:
        return None
    label = next((m.label for m in function.modes if m.value == piece), piece)
    ways = {
        (RouteKind(w.kind.value), w.end)
        for w in world.plant.preferred()
        if w.start == table.id and w.turntable == (table.id, piece)
    }
    targets = world.targets(table.id)
    found = [t for t in (targets.targets if targets else []) if (t.kind, t.end) in ways]
    found.sort(key=lambda t: (not t.possible, len(t.pieces), t.end))
    if not found:
        return Stand(piece, label)
    best = found[0]
    return Stand(piece, best.end, best.end, best.kind, None if best.possible else best.reason or "")


def strip(deck: Deck, world: World, page: TklDeckPage) -> TklDeckStrip:
    here = stand(deck, world, page)
    if here is None:
        return TklDeckStrip(label=LABEL, value=NOWHERE, under="vrid till ett spår")
    if here.end is None:
        return TklDeckStrip(label=LABEL, value=here.name, under="ingen väg dit")
    under = "tryck: lägg vägen" if here.reason is None else look.short(here.reason)
    return TklDeckStrip(label=LABEL, value=here.name, under=under)


__all__ = ["Stand", "after", "function_of", "named", "stand", "strip"]

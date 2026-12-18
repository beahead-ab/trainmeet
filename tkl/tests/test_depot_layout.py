"""The crossing beside a turntable in the depot sketch (STD-10, STD-11, STD-26)."""

from __future__ import annotations

import pytest

from contracts.station_model import (
    NodeType,
    StationModel,
    Switch,
    SwitchPath,
    SwitchType,
    Turntable,
    TurntableTrack,
)
from contracts.tkl import PanelAngle
from tkl.standard.layout import TABLE_RAY, lay_out, panel_hits
from tkl.tests.provstation import drawn, switch


def depot() -> StationModel:
    r"""The part around the crossing, with a joint on the ray to the water tower.

    A7 -- 1 -- 7 --------- 8 ---- E
           \     \      /
            \      K ---- 11 ---- F
             \   /     /
    A8 ------ T ------/    (T also has a stall track just above the horizontal)
    """
    points: dict[str, tuple[float, float]] = {
        "A7": (0, 495),
        "1": (330, 495),
        "7": (1004, 495),
        "8": (1230, 457),
        "A8": (0, 551),
        "T": (826, 674),
        "K": (1099, 502),
        "11": (1400, 549),
        "E": (2310, 324),
        "F": (2400, 610),
        "J": (1070, 659),
        "Water": (1256, 648),
    }
    table = Turntable(
        id="Vändskivan",
        node="T",
        diameter=230,
        tracks=[
            TurntableTrack(piece=k, angle=a)
            for k, a in [("tk", 34), ("t11", 15), ("t1", 156), ("a8", 171), ("water", 4)]
        ],
    )
    return drawn(
        points,
        "a7:A7-1 main:1-7 mid:7-8 e:8-E down:7-K up:K-8 low:K-11 f:11-F "
        "t1:1-T tk:T-K t11:T-11 a8:A8-T water:T-J tail:J-Water",
        switches=[
            switch("1", "a7", "main", "t1"),
            switch("7", "main", "mid", "down"),
            switch("8", "e", "mid", "up"),
            switch("11", "f", "low", "t11"),
            Switch(
                number="K",
                type=SwitchType.CROSSING,
                node="K",
                paths=[SwitchPath(between=("down", "low")), SwitchPath(between=("tk", "up"))],
            ),
        ],
        types={"T": NodeType.TURNTABLE},
        turntables=[table],
        exits=["A7", "A8", "E", "F"],
    )


@pytest.mark.parametrize("angle", list(PanelAngle))
@pytest.mark.parametrize("shortened", [False, True])
def test_the_exit_cannot_jump_past_the_table_and_the_diagonal_clears_the_stall(
    angle: PanelAngle, shortened: bool
) -> None:
    station = depot()
    panel = lay_out(station, angle, shortened)
    assert not panel_hits(panel, station)
    cells = {node.id: node.cell for node in panel.nodes}
    assert cells["7"][1] < cells["K"][1] == cells["F"][1] < cells["T"][1]
    lines = {line.piece: line.cells for line in panel.lines}
    assert set(lines) == {p.id for p in station.pieces}
    centre, bend, end = lines["t11"]
    assert centre == cells["T"] and end == cells["11"]
    assert centre[1] == bend[1] and bend[0] - centre[0] > TABLE_RAY
    assert lines["water"][-1] == lines["tail"][0] == cells["J"]

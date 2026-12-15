"""Från CAD in Studio as pure Python (#89 del d2, STUDIO-03, CAD-10, CAD-20): CAD's track graph of
an assembly becomes a proposal, everything yellow, and a re-import shows the difference while the
owner's additions on pieces whose ids are kept stay. The graph is the contract's example, made by
CAD's own code (contracts/examples/exempel.studio-graph.json). Nothing here names a station."""

from __future__ import annotations

from pathlib import Path
from uuid import UUID

from contracts.cad import (
    GableEnd,
    GraphNode,
    GraphPiece,
    LineSegment,
    StudioGraph,
    StudioModule,
)
from contracts.station_model import (
    Address,
    Derailer,
    Lever,
    LinePlace,
    LinePlaceKind,
    Node,
    NodeType,
    PanelFunction,
    PanelFunctionType,
    Position,
    Signal,
    SignalType,
    StationModel,
    TrackCircuit,
)
from contracts.tkl import TklDrawingState
from tkl.standard import derive, lay_out, problems
from tkl.studio import fran_cad, rita

EXAMPLE = (
    Path(__file__).resolve().parents[2] / "contracts" / "examples" / "exempel.studio-graph.json"
)
THIRD = UUID("7b0c1d2e-3f40-4a51-8b62-9c7d8e9f0a1b")


def before() -> StudioGraph:
    return StudioGraph.model_validate_json(EXAMPLE.read_text(encoding="utf-8"))


def line(graph: StudioGraph) -> GraphPiece:
    """The line module's piece, the one the owner numbered 1 in CAD."""
    return next(p for p in graph.graph.pieces if p.track == "1")


def after(graph: StudioGraph) -> StudioGraph:
    """The line 300 mm shorter at its next version, ids kept, and a third module behind it."""
    piece = line(graph)
    end = piece.end
    x = piece.segments[-1].end[0] - 300
    nodes = [
        n.model_copy(update={"at": (x, n.at[1])}) if n.id == end else n for n in graph.graph.nodes
    ]
    third_end = GraphNode(
        id=f"{THIRD}:n2", type=NodeType.MODULE_JOINT, at=(x + 1000, 140), gable=GableEnd.B, track=1
    )
    pieces = [
        p.model_copy(update={"segments": [LineSegment(start=p.segments[0].start, end=(x, 140))]})
        if p.id == piece.id
        else p
        for p in graph.graph.pieces
    ]
    pieces.append(
        GraphPiece(
            id=f"{THIRD}:s3",
            start=end,
            end=third_end.id,
            segments=[LineSegment(start=(x, 140), end=(x + 1000, 140))],
            track="1",
        )
    )
    modules = [
        *graph.source.modules,
        StudioModule(id=THIRD, number="M-003", name="Linje bortom", version=1),
    ]
    return StudioGraph(
        source=graph.source.model_copy(update={"revision": 3, "modules": modules}),
        graph=graph.graph.model_copy(update={"nodes": [*nodes, third_end], "pieces": pieces}),
    )


def confirmed(model: StationModel) -> StationModel:
    return model.model_copy(
        update={
            key: [
                i.model_copy(update={"origin": i.origin.model_copy(update={"confirmed": True})})
                if i.origin is not None
                else i
                for i in getattr(model, key)
            ]
            for key in ("pieces", "switches", "line_exits")
        }
    )


def test_the_proposal_is_cads_graph_with_its_ids_yellow_until_confirmed() -> None:
    graph = before()
    model = fran_cad.proposal(graph, "exb", "Exempelby")
    assert {p.id for p in model.pieces} == {p.id for p in graph.graph.pieces}
    assert all(
        p.origin
        and p.origin.note == rita.FROM_CAD
        and not p.origin.confirmed
        and p.origin.ref == p.id
        for p in model.pieces
    )
    kinds = sorted(n.type.value for n in model.nodes)
    assert kinds == ["buffer_stop", "line_exit", "line_exit", "module_joint", "switch"]
    assert [e.id for e in model.line_exits] == ["Väst 1", "Öst 1"]
    assert [s.number for s in model.switches] == ["1"] and model.switches[
        0
    ].design == "R 830 · 11,4°"
    assert [(t.id, t.label) for t in model.station_tracks] == [("1", "Spår 1")]
    # The real shape for Foto, the arc as points.
    stub = next(p for p in model.pieces if p.end == "Stoppbock 1")
    assert len(stub.geometry) > 5
    view = rita.view(rita.drawing_of(model), TklDrawingState.DRAFT)
    assert [f.text for f in view.findings if f.problem] == [
        "7 saker ur TrainMeet CAD är inte bekräftade. Bekräfta dem en och en, eller alla med "
        "Bekräfta förslaget."
    ]
    assert problems(rita.model_of(rita.drawing_of(confirmed(model)))) == []


def test_a_reimport_shows_the_difference_and_keeps_the_owners_additions() -> None:
    graph = before()
    first = rita.model_of(rita.drawing_of(confirmed(fran_cad.proposal(graph, "exb", "Exempelby"))))
    # The owner's additions in Studio: a signal on the switch module's first piece, the west exit
    # renamed, and the line exit at the line's far end, which the third module will run on from.
    trunk = next(p for p in first.pieces if p.id == first.switches[0].trunk)
    owned = first.model_copy(
        update={
            "signals": [
                Signal(name="A1", type=SignalType.HSI, lamps=2, node=trunk.end, approach=trunk.id)
            ],
            "line_exits": [
                e.model_copy(update={"id": "Mot Väster"}) if e.id == "Väst 1" else e
                for e in first.line_exits
            ],
        }
    )
    changed = after(graph)
    merged, diff = fran_cad.reimport(owned, fran_cad.proposal(changed, "exb", "Exempelby"), changed)
    assert not diff.first
    assert [p.text for p in diff.added] == ["M-003 Linje bortom · spår 1"]
    assert [p.text for p in diff.moved] == ["M-002 Linje · spår 1"]
    assert diff.removed == [] and diff.lost == []
    assert diff.kept == ["en signal", "en linjeutfart med ditt namn", "3 bekräftade spårbitar"]
    assert [s.name for s in merged.signals] == ["A1"]
    assert {e.id for e in merged.line_exits} == {"Mot Väster", "Öst 1"}
    moved = next(p for p in merged.pieces if p.id == line(graph).id)
    assert moved.origin is not None and not moved.origin.confirmed
    assert moved.geometry[-1][0] == line(graph).segments[-1].end[0] - 300
    kept = next(p for p in merged.pieces if p.id == trunk.id)
    assert kept.origin is not None and kept.origin.confirmed
    assert rita.unconfirmed(merged) == 3
    # Back again: the third module's piece is gone, and the exit moves back with its name.
    again, back = fran_cad.reimport(
        confirmed(merged),
        fran_cad.proposal(graph, "exb", "Exempelby"),
        graph,
        fran_cad.modules_of(changed),
    )
    assert [p.text for p in back.removed] == ["M-003 Linje bortom · spår 1"]
    assert [p.text for p in back.moved] == ["M-002 Linje · spår 1"]
    assert {e.id for e in again.line_exits} == {"Mot Väster", "Öst 1"}


def test_what_hung_on_a_piece_that_is_gone_is_lost_and_said() -> None:
    graph = before()
    first = rita.model_of(rita.drawing_of(confirmed(fran_cad.proposal(graph, "exb", "Exempelby"))))
    stub = next(p for p in first.pieces if p.end == "Stoppbock 1")
    owned = first.model_copy(
        update={
            "signals": [Signal(name="S9", type=SignalType.DVSI, node=stub.start, approach=stub.id)]
        }
    )
    gone = graph.model_copy(
        update={
            "graph": graph.graph.model_copy(
                update={
                    "pieces": [p for p in graph.graph.pieces if p.id != stub.id],
                    "nodes": [n for n in graph.graph.nodes if n.type != NodeType.JOINT],
                    "switches": [],
                }
            )
        }
    )
    merged, diff = fran_cad.reimport(owned, fran_cad.proposal(gone, "exb", "Exempelby"), gone)
    assert [p.id for p in diff.removed] == [stub.id]
    assert diff.lost == ["Signal S9"] and merged.signals == []
    assert diff.panel is False


def test_reimport_lists_the_wiring_and_controls_on_a_vanished_branch() -> None:
    graph = before()
    first = confirmed(fran_cad.proposal(graph, "exb", "Exempelby"))
    stub = next(p for p in first.pieces if p.end == "Stoppbock 1")
    switch = first.switches[0].model_copy(update={"number": "27", "address": Address(number=17)})
    detector = TrackCircuit(name="Spår 9", pieces=[stub.id], detection=Address(number=42))
    function = PanelFunction(
        name="Häva 9",
        type=PanelFunctionType.EMERGENCY_RELEASE,
        pieces=[stub.id],
        track_circuits=[detector.name],
    )
    owner = first.model_copy(
        update={"switches": [switch], "track_circuits": [detector], "functions": [function]}
    )
    # A second line that goes away as a whole, including a derailer and a halt.
    extended = after(graph)
    larger, _ = fran_cad.reimport(owner, fran_cad.proposal(extended, "exb", "Exempelby"), extended)
    branch = next(p for p in larger.pieces if p.id.startswith(str(THIRD)))
    start, end = branch.geometry[0], branch.geometry[-1]
    a, b = (start[0] + 300, start[1]), (start[0] + 700, start[1])
    split = [
        branch.model_copy(update={"end": "D81", "geometry": [start, a]}),
        branch.model_copy(update={"id": "b", "start": "D81", "end": "Sk", "geometry": [a, b]}),
        branch.model_copy(update={"id": "c", "start": "Sk", "geometry": [b, end]}),
    ]
    stop = LinePlace(id="sk", name="Skogen", kind=LinePlaceKind.HALT, node="Sk", approach="b")
    larger = confirmed(
        larger.model_copy(
            update={
                "nodes": [
                    *larger.nodes,
                    Node(id="D81", type=NodeType.JOINT),
                    Node(id="Sk", type=NodeType.STOP_POINT),
                ],
                "pieces": [p for p in larger.pieces if p.id != branch.id] + split,
                "derailers": [Derailer(number="81", node="D81")],
                "line_places": [stop],
            }
        )
    )
    assert not problems(larger)
    same, unchanged = fran_cad.reimport(
        larger, fran_cad.proposal(extended, "exb", "Exempelby"), extended
    )
    assert unchanged.lost == []
    assert same.switches == [switch] and same.track_circuits == [detector]
    assert same.functions == [function] and same.line_places == [stop]
    assert same.derailers == larger.derailers
    gone = graph.model_copy(
        update={
            "graph": graph.graph.model_copy(
                update={
                    "pieces": [p for p in graph.graph.pieces if p.id != stub.id],
                    "nodes": [n for n in graph.graph.nodes if n.type != NodeType.JOINT],
                    "switches": [],
                }
            )
        }
    )
    fresh = fran_cad.proposal(gone, "exb", "Exempelby")
    merged, diff = fran_cad.reimport(larger, fresh, gone)
    assert {
        "Växel 27",
        "Spårledning Spår 9",
        "Spårspärr 81",
        "Hållplats Skogen",
        "Panelfunktion Häva 9",
    } <= set(diff.lost)
    assert not merged.derailers and not merged.line_places
    assert not merged.functions and not merged.track_circuits
    assert not problems(rita.model_of(rita.drawing_of(confirmed(merged))))


def test_a_new_cad_switch_with_an_old_number_does_not_inherit_the_lever() -> None:
    graph = before()
    first = confirmed(fran_cad.proposal(graph, "exb", "Exempelby"))
    switch = first.switches[0]
    n = switch.number
    lever = Lever(id="L1", plus={n: Position.PLUS}, minus={n: Position.MINUS})
    owned = first.model_copy(update={"levers": [lever]})
    keeping, same = fran_cad.reimport(owned, first, graph)
    assert not same.lost and keeping.levers == [lever]
    cad_switch = graph.graph.switches[0]
    new_switch = cad_switch.model_copy(update={"id": cad_switch.id + "-ny"})
    changed = graph.model_copy(
        update={"graph": graph.graph.model_copy(update={"switches": [new_switch]})}
    )
    fresh = fran_cad.proposal(changed, "exb", "Exempelby")
    merged, diff = fran_cad.reimport(owned, fresh, changed)
    assert merged.switches[0].number == n
    assert merged.levers == [] and "Spak L1" in diff.lost


def test_the_first_import_over_a_drawn_station_replaces_it() -> None:
    graph = before()
    drawn = StationModel(station_id="exb", name="Exempelby", level=1, nodes=[], pieces=[])
    model, diff = fran_cad.reimport(drawn, fran_cad.proposal(graph, "exb", "Exempelby"), graph)
    assert diff.first and not diff.replaced and len(diff.added) == len(graph.graph.pieces)
    assert model.pieces[0].origin is not None


# --- a turntable from CAD (#91, rule 7 in the AnyRail import, RS4) ------------------------------

TABLE_MODULE = UUID("3c4d5e6f-7081-4a92-8b3c-4d5e6f708192")


def with_turntable(stalls: int = 2) -> StudioGraph:
    """A module with a line exit west, the track in to a turntable 250 mm across, and its stalls
    east and north as CAD sends them: every radial track runs on over the bridge to the centre."""
    m = str(TABLE_MODULE)
    nodes = [
        GraphNode(id=f"{m}:n1", type=NodeType.MODULE_JOINT, at=(0, 400), gable=GableEnd.A, track=1),
        GraphNode(id=f"{m}:n2", type=NodeType.TURNTABLE, at=(900, 400), diameter=250),
        GraphNode(id=f"{m}:n3", type=NodeType.JOINT, at=(1400, 400)),
        GraphNode(id=f"{m}:n4", type=NodeType.JOINT, at=(900, 50)),
        GraphNode(id=f"{m}:n5", type=NodeType.JOINT, at=(1250, 50)),
    ]
    rays = [
        (f"{m}:s1", f"{m}:n1", f"{m}:n2", (0.0, 400.0), (900.0, 400.0)),
        (f"{m}:s2", f"{m}:n2", f"{m}:n3", (900.0, 400.0), (1400.0, 400.0)),
        (f"{m}:s3", f"{m}:n2", f"{m}:n4", (900.0, 400.0), (900.0, 50.0)),
        (f"{m}:s4", f"{m}:n2", f"{m}:n5", (900.0, 400.0), (1250.0, 50.0)),
    ][: 1 + stalls]
    pieces = [
        GraphPiece(
            id=i,
            start=a,
            end=b,
            segments=[LineSegment(start=p, end=q)],
            track="1" if i.endswith(":s1") else None,
        )
        for i, a, b, p, q in rays
    ]
    used = {e for p in pieces for e in (p.start, p.end)}
    example = before()
    return StudioGraph(
        source=example.source.model_copy(
            update={
                "modules": [
                    StudioModule(id=TABLE_MODULE, number="M-007", name="Lokstall", version=1)
                ]
            }
        ),
        graph=example.graph.model_copy(
            update={"nodes": [n for n in nodes if n.id in used], "pieces": pieces, "switches": []}
        ),
    )


def test_a_turntable_from_cad_has_a_track_for_each_ray_at_its_angle() -> None:
    graph = with_turntable()
    model = fran_cad.proposal(graph, "exb", "Exempelby")
    m = str(TABLE_MODULE)
    assert {n.id: n.type for n in model.nodes}["Vändskivan"] == NodeType.TURNTABLE
    [table] = model.turntables
    assert (table.id, table.node, table.diameter) == ("Vändskivan", "Vändskivan", 250)
    assert {t.piece: t.angle for t in table.tracks} == {
        f"{m}:s1": 180.0,
        f"{m}:s2": 0.0,
        f"{m}:s3": 90.0,
    }
    assert table.origin is not None and table.origin.note == rita.FROM_CAD
    assert [e.id for e in model.line_exits] == ["Väst 1"]
    assert sorted(n.id for n in model.nodes if n.type == NodeType.BUFFER_STOP) == [
        "Stoppbock 1",
        "Stoppbock 2",
    ]
    station = rita.model_of(rita.drawing_of(confirmed(model)))
    assert problems(station) == []
    assert [t.node for t in station.turntables] == ["Vändskivan"]
    # The panel has the turntable, at its real centre and with its real size.
    panel = lay_out(station)
    [laid] = panel.tables
    assert laid.node == "Vändskivan" and laid.real == (900, 400) and laid.real_radius == 125
    # Routes go over it as over any turntable (RS4): straight on to the stall opposite, with the
    # bridge turned to the track it is entered from, and to the other stall from the bridge.
    found = {(a, b): r.turntable for (_, a, b), r in ((r.key, r) for r in derive(station))}
    assert found == {
        ("Väst 1", "Vändskivan"): f"{m}:s1",
        ("Väst 1", "Stoppbock 2"): f"{m}:s1",
        ("Vändskivan", "Väst 1"): f"{m}:s1",
        ("Vändskivan", "Stoppbock 1"): f"{m}:s3",
        ("Vändskivan", "Stoppbock 2"): f"{m}:s2",
        ("Stoppbock 1", "Vändskivan"): f"{m}:s3",
        ("Stoppbock 2", "Vändskivan"): f"{m}:s2",
        ("Stoppbock 2", "Väst 1"): f"{m}:s2",
    }


def test_a_reimport_keeps_the_turntable_and_gives_it_the_new_ray() -> None:
    graph = with_turntable(stalls=2)
    proposed = rita.drawing_of(confirmed(fran_cad.proposal(graph, "exb", "Exempelby")))
    # Taken into use with the engine's panel, the turntable on it.
    first = rita.model_of(proposed.model_copy(update={"proposal": False}))
    assert first.panel is not None and first.panel.turntable is not None
    assert first.panel.turntable.node == "Vändskivan"
    same, diff = fran_cad.reimport(first, fran_cad.proposal(graph, "exb", "Exempelby"), graph)
    assert diff.added == diff.removed == diff.moved == [] and diff.lost == []
    assert diff.panel and same.panel == first.panel
    assert same.turntables == first.turntables
    m = str(TABLE_MODULE)
    wider = with_turntable(stalls=3)
    merged, diff = fran_cad.reimport(first, fran_cad.proposal(wider, "exb", "Exempelby"), wider)
    assert [p.text for p in diff.added] == ["M-007 Lokstall · spårbit s4"]
    assert diff.lost == [] and diff.panel is False
    [table] = merged.turntables
    assert table.diameter == 250
    assert {t.piece: t.angle for t in table.tracks} == {
        f"{m}:s1": 180.0,
        f"{m}:s2": 0.0,
        f"{m}:s3": 90.0,
        f"{m}:s4": 45.0,
    }
    assert problems(rita.model_of(rita.drawing_of(confirmed(merged)))) == []


def test_an_import_from_before_the_turntable_gets_it_on_the_next_import() -> None:
    """Before #91 the radial tracks ended at the pit as buffer stops: the next import makes
    them the turntable's tracks, and the pieces that ran to the pit are moved."""
    graph = with_turntable()
    m = str(TABLE_MODULE)
    pit = [
        GraphNode(id=f"{m}:p{k}", type=NodeType.JOINT, at=at)
        for k, at in enumerate([(775.0, 400.0), (1025.0, 400.0), (900.0, 275.0)])
    ]
    shorter = {
        f"{m}:s1": (f"{m}:n1", pit[0].id, (0.0, 400.0), (775.0, 400.0)),
        f"{m}:s2": (pit[1].id, f"{m}:n3", (1025.0, 400.0), (1400.0, 400.0)),
        f"{m}:s3": (pit[2].id, f"{m}:n4", (900.0, 275.0), (900.0, 50.0)),
    }
    old_graph = graph.model_copy(
        update={
            "graph": graph.graph.model_copy(
                update={
                    "nodes": [n for n in graph.graph.nodes if n.type != NodeType.TURNTABLE] + pit,
                    "pieces": [
                        GraphPiece(
                            id=i,
                            start=a,
                            end=b,
                            segments=[LineSegment(start=p, end=q)],
                            track="1" if i.endswith(":s1") else None,
                        )
                        for i, (a, b, p, q) in shorter.items()
                    ],
                }
            )
        }
    )
    old = rita.model_of(
        rita.drawing_of(confirmed(fran_cad.proposal(old_graph, "exb", "Exempelby")))
    )
    assert old.turntables == []
    merged, diff = fran_cad.reimport(old, fran_cad.proposal(graph, "exb", "Exempelby"), graph)
    assert len(diff.moved) == 3 and diff.added == diff.removed == []
    assert [t.node for t in merged.turntables] == ["Vändskivan"]
    assert sorted(t.angle for t in merged.turntables[0].tracks) == [0.0, 90.0, 180.0]
    assert problems(rita.model_of(rita.drawing_of(confirmed(merged)))) == []


def test_a_stall_track_that_runs_on_over_a_joint_is_still_a_ray() -> None:
    """AnyRail's parts meet at joints on the radial tracks: a stall track is the same ray on the
    panel, its pieces after each other, and needs no row of its own (TKL16, RS4)."""
    graph = with_turntable()
    m = str(TABLE_MODULE)
    joint = GraphNode(id=f"{m}:n6", type=NodeType.JOINT, at=(1150, 400))
    pieces = []
    for p in graph.graph.pieces:
        if p.id == f"{m}:s2":
            pieces += [
                p.model_copy(
                    update={
                        "end": joint.id,
                        "segments": [LineSegment(start=(900, 400), end=(1150, 400))],
                    }
                ),
                GraphPiece(
                    id=f"{m}:s5",
                    start=joint.id,
                    end=p.end,
                    segments=[LineSegment(start=(1150, 400), end=(1400, 400))],
                ),
            ]
        else:
            pieces.append(p)
    split = graph.model_copy(
        update={
            "graph": graph.graph.model_copy(
                update={"nodes": [*graph.graph.nodes, joint], "pieces": pieces}
            )
        }
    )
    whole = lay_out(rita.model_of(rita.drawing_of(confirmed(fran_cad.proposal(graph, "e", "E")))))
    station = rita.model_of(rita.drawing_of(confirmed(fran_cad.proposal(split, "e", "E"))))
    panel = lay_out(station)
    assert [t.node for t in panel.tables] == ["Vändskivan"]
    assert (panel.width, panel.height) == (whole.width, whole.height)
    lines = {line.piece: line for line in panel.lines}
    assert lines[f"{m}:s2"].free and lines[f"{m}:s5"].free
    assert lines[f"{m}:s2"].cells[-1] == lines[f"{m}:s5"].cells[0], "one ray, piece after piece"
    assert (
        lines[f"{m}:s5"].cells[-1]
        == {line.piece: line for line in whole.lines}[f"{m}:s2"].cells[-1]
    )
    routes = {(a, b) for (_, a, b) in (r.key for r in derive(station))}
    assert ("Väst 1", "Stoppbock 2") in routes and ("Vändskivan", "Stoppbock 1") in routes

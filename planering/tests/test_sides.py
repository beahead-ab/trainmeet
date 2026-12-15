"""Boxarnas sidor (F3, PLAN-21)."""

from contracts.common import Side
from contracts.meet import Display, GraphPage, MapPoint
from planering.sides import connect
from planering.tests.test_planning import package


def test_graph_before_sheets_before_place_order_and_never_drawing_positions() -> None:
    plan = package()
    places = {p.id: p for p in plan.places}
    sections = {s.id: s for s in plan.sections}
    here = "s-mla-sjv"
    reverse = GraphPage(id="p1", name="Tillbaka", places=["sjv", "mla"])
    forward = GraphPage(id="p2", name="Dit", places=["mla", "sjv"])

    def sides(display: Display) -> tuple[Side | None, Side | None]:
        connect(plan.model_copy(update={"display": display}), places, sections)
        return sections[here].side_at_a, sections[here].side_at_b

    assert sides(Display(graph_order=["mla", "sjv"], graph_pages=[reverse])) == ("right", "left")
    assert sides(Display(graph_order=["sjv"], graph_pages=[reverse])) == ("left", "right")
    # Conflicting sheets and incomplete graph order give no direction. The drawing
    # and the result of an earlier replay must not influence the answer.
    assert sides(
        Display(
            graph_order=["sjv"],
            graph_pages=[reverse, forward],
            reference_layout={"sjv": MapPoint(x=0, y=0), "mla": MapPoint(x=10, y=0)},
        )
    ) == ("right", "left")


def test_a_table_already_in_the_source_beats_the_graph() -> None:
    plan = package()
    places = {p.id: p for p in plan.places}
    sections = {s.id: s for s in plan.sections}
    before = places["asn"].station
    assert before is not None
    connect(
        plan.model_copy(update={"display": Display(graph_order=["mla", "asn", "nby"])}),
        places,
        sections,
    )
    assert places["asn"].station == before
    assert sections["s-nby-asn"].side_at_b == "left"
    assert sections["s-asn-mla"].side_at_a == "right"

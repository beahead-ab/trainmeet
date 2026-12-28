"""The checks before a model file may run (STD-04, §6), each with a broken copy of Provby."""

from __future__ import annotations

from typing import Any

from contracts.station_model import (
    WITHOUT,
    Address,
    Derailer,
    FeedbackType,
    Lever,
    SignalType,
    StationModel,
    Switch,
    SwitchControl,
    SwitchFeedback,
    SwitchPath,
    SwitchType,
    TrackCircuit,
)
from contracts.tkl import ObjectKind
from tkl.loconet.objects import changed as wired
from tkl.standard import RouteKind, checks, derive, notes, problems
from tkl.tests.niva3 import level_3 as addressed
from tkl.tests.provstation import MINUS, PLUS, provby, signal, switch


def changed(model: StationModel, field: str, index: int, **update: Any) -> StationModel:
    items = list(getattr(model, field))
    items[index] = items[index].model_copy(update=update)
    return model.model_copy(update={field: items})


def test_a_whole_station_passes_every_check() -> None:
    assert problems(provby()) == []


def test_every_switch_has_trunk_straight_and_diverging_legs() -> None:
    model = provby()
    assert problems(changed(model, "switches", 0, diverging=None)) == [
        "Växel 1 saknar avvikande ben."
    ]
    assert problems(changed(model, "switches", 0, trunk=None)) == ["Växel 1 saknar stam."]
    assert problems(changed(model, "switches", 0, straight="j")) == [
        "Växel 1: benet j når inte växeln."
    ]
    assert "Växel 1 har samma spårbit på två ben." in problems(
        changed(model, "switches", 0, straight="b")
    )


def test_a_crossing_s_paths_go_through_it() -> None:
    crossing = Switch(
        number="k1",
        type=SwitchType.CROSSING,
        node="1",
        paths=[SwitchPath(between=("b", "x"))],
    )
    model = provby().model_copy(update={"switches": [crossing, provby().switches[1]]})
    assert "Korsningen k1: vägen b–x går inte genom korsningen." in problems(model)
    assert "Korsningen k1 ska ha fyra spårbitar men har 3." in problems(model)


def test_every_train_route_ends_at_a_signal_or_a_buffer_stop() -> None:
    """Without the exit signal Ut, the train routes towards the west run out onto the line."""
    model = provby()
    without = model.model_copy(update={"signals": [s for s in model.signals if s.name != "Ut"]})
    assert problems(without) == [
        "Tågvägen från 11 slutar inte vid en signal eller en stoppbock: den når linjeutfarten V.",
        "Tågvägen från 21 slutar inte vid en signal eller en stoppbock: den når linjeutfarten V.",
    ]


def test_an_exit_past_a_dwarf_signal_is_for_shunting_and_a_note() -> None:
    """An exit without signals of its own, where the last signal facing the train is a dwarf
    signal: no train route is derived there and shunting routes end at the dwarf signal. The
    panel may run, and the note says why no train can be sent out that way."""
    model = provby()
    shunting = [s for s in model.signals if s.name not in ("In", "Ut")]
    shunting.append(signal("V1", SignalType.DVSI, "W", "b"))
    exits = [e.model_copy(update={"signals": []}) for e in model.line_exits[:1]]
    west = model.model_copy(
        update={"signals": shunting, "line_exits": [*exits, *model.line_exits[1:]]}
    )
    assert checks(west) == (
        [],
        ["Linjeutfarten V nås bara med växling: sista signalen dit är dvärgsignalen V1."],
    )
    assert not [r for r in derive(west) if r.kind == RouteKind.TRAIN and r.end.name == "V1"]
    forgotten = west.model_copy(update={"signals": [s for s in shunting if s.name != "V1"]})
    assert problems(forgotten) == [
        "Tågvägen från 11 slutar inte vid en signal eller en stoppbock: den når linjeutfarten V.",
        "Tågvägen från 21 slutar inte vid en signal eller en stoppbock: den når linjeutfarten V.",
    ], "without the dwarf signal the exit signal is forgotten"
    line = west.model_copy(update={"line_exits": model.line_exits})
    assert len(problems(line)) == 2, "an exit with signals of its own is the line's"


def test_an_exit_signal_leads_onto_the_line() -> None:
    """Ut faces the line exit V and stands at its boundary: no problem."""
    model = provby()
    assert [e.signals for e in model.line_exits] == [["In", "Ut"], ["Ut2", "In2"]]
    assert problems(model) == []


def test_every_track_circuit_has_a_name_and_a_piece() -> None:
    model = provby()
    assert problems(changed(model, "track_circuits", 2, pieces=[])) == [
        "Spårledningen Spår 1 har ingen spårbit."
    ]
    assert problems(changed(model, "track_circuits", 2, pieces=["e", "q"])) == [
        "Spårledningen Spår 1: spårbiten q finns inte."
    ]
    twice = model.model_copy(
        update={"track_circuits": [*model.track_circuits, TrackCircuit(name="Ny", pieces=["e"])]}
    )
    assert problems(twice) == ["Spårbiten e ligger i två spårledningar: Spår 1 och Ny."]


def test_levers_have_unambiguous_positions() -> None:
    model = provby()

    def with_levers(*levers: Lever) -> list[str]:
        return problems(model.model_copy(update={"levers": list(levers)}))

    good = Lever(id="1/2", plus={"1": PLUS, "2": MINUS}, minus={"1": MINUS, "2": PLUS})
    assert with_levers(good) == [], "a reversed switch is unambiguous"
    same = Lever(id="1/2", plus={"1": PLUS, "2": PLUS}, minus={"1": MINUS, "2": PLUS})
    assert with_levers(same) == ["Spaken 1/2: växel 2 får samma läge i + och -."]
    one = Lever(id="1", plus={"1": PLUS}, minus={"1": MINUS})
    assert with_levers(good, one) == ["Växel 1 ligger på två spakar: 1/2 och 1."]
    ghost = Lever(id="9", plus={"9": PLUS}, minus={"9": MINUS})
    assert with_levers(ghost) == ["Spaken 9: växel 9 finns inte."]
    dragging = Lever(id="1", plus={"2": PLUS}, minus={"1": MINUS})
    assert with_levers(dragging) == [
        "Spaken 1 har ingen egen växel: ingen växel står i både + och -."
    ]
    # 1 straight drags 2 straight, and 2 straight drags 1 diverging: lever 1's + is impossible.
    first = Lever(id="1", plus={"1": PLUS, "2": PLUS}, minus={"1": MINUS})
    second = Lever(id="2", plus={"2": PLUS, "1": MINUS}, minus={"2": MINUS})
    assert with_levers(first, second) == ["Spaken 1 i läget + kräver en växel i två lägen."]


def test_a_lever_cannot_lay_a_switch_that_tkl_does_not_lay() -> None:
    model = changed(provby(), "switches", 1, control=SwitchControl.MANUAL)
    lever = Lever(id="1/2", plus={"1": PLUS, "2": PLUS}, minus={"1": MINUS, "2": MINUS})
    assert problems(model.model_copy(update={"levers": [lever]})) == [
        "Spaken 1/2: växel 2 läggs inte av TKL."
    ]


def test_no_number_or_name_is_used_twice() -> None:
    model = provby()
    assert problems(changed(model, "switches", 1, number="1")) == ["Två växlar har numret 1."]
    assert problems(changed(model, "signals", 1, name="In")) == ["Två signaler heter In."]
    pieces = [*model.pieces, model.pieces[0]]
    assert "Två spårbitar heter a." in problems(model.model_copy(update={"pieces": pieces}))
    circuits = [*model.track_circuits, model.track_circuits[0].model_copy()]
    assert "Två spårledningar heter Infart V." in problems(
        model.model_copy(update={"track_circuits": circuits})
    )


def test_a_derailer_lies_between_two_pieces_with_a_number_of_its_own() -> None:
    """TKL129: a derailer at a node on a track, numbered apart from the switches."""
    model = provby()

    def with_derailers(*derailers: Derailer) -> StationModel:
        return model.model_copy(update={"derailers": list(derailers)})

    assert problems(with_derailers(Derailer(number="5", node="M"))) == []
    assert problems(with_derailers(Derailer(number="1", node="M"))) == [
        "Spårspärren 1 har samma nummer som en växel."
    ]
    assert problems(
        with_derailers(Derailer(number="5", node="M"), Derailer(number="5", node="Z"))
    ) == ["Två spårspärrar har numret 5."]
    assert problems(with_derailers(Derailer(number="5", node="Q"))) == [
        "Spårspärren 5 ligger i noden Q, som inte finns."
    ]
    assert problems(with_derailers(Derailer(number="5", node="1"))) == [
        "Spårspärren 5 ska ligga mellan två spårbitar, inte i noden 1."
    ]


def test_a_line_exit_without_a_neighbour_is_a_note_not_a_problem() -> None:
    """An exit is tied to a section per meet (H26), so the station file need not know the
    neighbour: it is shown, but the model may run."""
    model = changed(provby(), "line_exits", 1, neighbour=None)
    assert problems(model) == []
    assert notes(model) == ["Linjeutfarten O saknar grannstation."]
    assert checks(model) == ([], ["Linjeutfarten O saknar grannstation."])


def test_a_track_without_a_sensor_at_level_3_is_a_note() -> None:
    """STV-16, beslut 22 november (#251): at level 3, the train routes that end on a station
    track whose track circuit is Utan givare get a note, one per circuit. The interlocking
    cannot see the passage there, so the arrival is given with Ankommit; the model may run."""
    model = wired(addressed(provby()), ObjectKind.TRACK_CIRCUIT, "Spår 1", address="without")
    assert checks(model) == (
        [],
        [
            "Spårledningen Spår 1 saknar givare, och tågvägarna In → 12 och In2 → 11 slutar "
            "där. På nivå 3 kan ställverket inte se när tåget har kommit in, så ankomsten ges "
            "med Ankommit. Med en givare på spåret blir den automatisk."
        ],
    )
    vx1 = wired(addressed(provby()), ObjectKind.TRACK_CIRCUIT, "Vx1", address="without")
    assert notes(vx1) == [], "only where a route ends on a station track"
    assert notes(wired(provby(), ObjectKind.TRACK_CIRCUIT, "Spår 1", address="without")) == []


def test_the_graph_holds_together() -> None:
    model = provby()
    assert problems(changed(model, "pieces", 0, start="Ingenstans")) == [
        "Spårbiten a börjar i noden Ingenstans, som inte finns.",
        "Noden V ska ha en spårbit men har 0.",
    ]
    assert problems(changed(model, "signals", 0, approach="e")) == [
        "Signalen In: spårbiten e når inte signalen."
    ]


def level_3(**update: Any) -> StationModel:
    """Provby with every address and feedback in place."""
    model = provby(level=3)
    switches = [
        s.model_copy(
            update={
                "address": Address(number=n),
                "feedback": SwitchFeedback(type=FeedbackType.NONE),
            }
        )
        for n, s in zip((1, 2), model.switches, strict=True)
    ]
    signals = [
        s.model_copy(update={"address": Address(number=100 + n)})
        for n, s in enumerate(model.signals)
    ]
    circuits = [
        c.model_copy(update={"detection": Address(number=500 + n)})
        for n, c in enumerate(model.track_circuits)
    ]
    return model.model_copy(
        update={"switches": switches, "signals": signals, "track_circuits": circuits, **update}
    )


def test_level_3_addresses_are_unique_per_bus() -> None:
    model = level_3()
    assert problems(model) == []
    clash = changed(model, "signals", 1, address=Address(number=100))
    assert problems(clash) == ["Adressen LocoNet 100 används av både signal In och signal Ut."]
    other_bus = changed(model, "signals", 1, address=Address(bus="DCC", number=100))
    assert problems(other_bus) == []
    two = SwitchFeedback(
        type=FeedbackType.SENSORS, straight=Address(number=500), diverging=Address(number=600)
    )
    sensor = changed(model, "switches", 0, feedback=two)
    assert problems(sensor) == [
        "Givaren LocoNet 500 används av både växel 1 (rakt) och spårledningen Infart V."
    ]
    by_number = changed(model, "switches", 0, address=None)
    clash = changed(by_number, "signals", 0, address=Address(number=1))
    assert problems(clash) == ["Adressen LocoNet 1 används av både växel 1 och signal In."], (
        "the switch's number is its address by default (STUDIO-19)"
    )


def test_level_3_every_switch_has_feedback_or_without() -> None:
    """STD-17, §6 and STUDIO-24: every switch has its feedback, from the card, two sensors,
    none or manual, and an address, its number by default (STUDIO-19)."""
    model = level_3()
    assert problems(changed(model, "switches", 0, feedback=None)) == [
        "Växel 1 saknar återrapport: välj från kortet, två givare, ingen eller manuell."
    ]
    card = SwitchFeedback(type=FeedbackType.CARD)
    assert problems(changed(model, "switches", 0, feedback=card)) == []
    half = SwitchFeedback(type=FeedbackType.SENSORS, straight=Address(number=700))
    assert problems(changed(model, "switches", 0, feedback=half)) == [
        "Växel 1 saknar givaren för avvikande."
    ]
    manual_feedback = SwitchFeedback(type=FeedbackType.MANUAL)
    assert problems(changed(model, "switches", 0, feedback=manual_feedback)) == [
        "Växel 1 har manuell återrapport men läggs av ställverket: välj Utan adress för en "
        "manuell växel."
    ]
    assert problems(changed(model, "switches", 0, address=None)) == [], "its number"
    manual = changed(model, "switches", 0, address=None, feedback=None)
    manual = changed(manual, "switches", 0, control=SwitchControl.MANUAL)
    assert problems(manual) == [], "a manual switch has no address (TKL26)"
    assert problems(changed(model, "track_circuits", 0, detection=None)) == [
        "Spårledningen Infart V saknar givare: ange en givare eller utan."
    ]
    assert problems(changed(model, "track_circuits", 0, detection=WITHOUT)) == []
    assert problems(changed(model, "signals", 0, address=WITHOUT)) == [], "a virtual signal"


def test_level_3_a_derailer_is_wired_as_a_switch() -> None:
    """TKL129: a derailer TKL lays has an address, its number by default, and feedback."""
    model = level_3().model_copy(update={"derailers": [Derailer(number="5", node="M")]})
    assert problems(model) == [
        "Spårspärr 5 saknar återrapport: välj från kortet, två givare, ingen eller manuell."
    ]
    none = SwitchFeedback(type=FeedbackType.NONE)
    fed = changed(model, "derailers", 0, feedback=none)
    assert problems(fed) == []
    assert problems(changed(fed, "derailers", 0, address=Address(number=1))) == [
        "Adressen LocoNet 1 används av både växel 1 och spårspärr 5."
    ]
    manual = SwitchFeedback(type=FeedbackType.MANUAL)
    assert problems(changed(model, "derailers", 0, feedback=manual)) == [
        "Spårspärr 5 har manuell återrapport men läggs av ställverket: välj Utan adress för en "
        "manuell spårspärr."
    ]
    by_hand = changed(model, "derailers", 0, control=SwitchControl.MANUAL)
    assert problems(by_hand) == [], "a derailer laid by hand has no address"
    assert wired(model, ObjectKind.SWITCH, "5", feedback=none) == fed


def test_level_2_does_not_ask_for_addresses() -> None:
    assert problems(provby()) == []
    assert all(s.address is None for s in provby().switches)


def test_a_model_with_problems_can_still_be_saved() -> None:
    """Studio keeps a station that is not finished; it only may not run."""
    broken = changed(provby(), "switches", 0, diverging=None)
    again = StationModel.model_validate_json(broken.model_dump_json())
    assert problems(again) == ["Växel 1 saknar avvikande ben."]


def test_the_stop_lamp_is_in_the_signal_catalogue() -> None:
    assert SignalType.STOP_LAMP.value == "stop_lamp"
    assert switch("9", "a", "b", "c").type == SwitchType.ORDINARY

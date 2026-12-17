"""STV-29. A live connection does not prove that every input is still reporting."""

from pathlib import Path

from fastapi.testclient import TestClient

from contracts.station_model import Address, FeedbackType, Position, SwitchFeedback
from contracts.tkl import LoconetType, ObjectKind, TklAspect, TklInterlocking
from tkl.loconet.messages import interrogation
from tkl.loconet.objects import SectionReported, changed
from tkl.loconet.service import Service, Settings
from tkl.loconet.simulator import PretendLoconet
from tkl.tests.niva3 import Rig, level_3, with_drop_delay
from tkl.tests.provstation import provby
from tkl.tests.test_app import set_up, tkl
from tkl.tests.test_app_koppla_in import S, pump
from tkl.tests.test_app_stallverk import model, with_model


class Bench:
    """The actual service, not a second implementation of its polling loop."""

    def __init__(self, path: Path, *, pair: bool = False, delay: float = 0):
        self.seconds = 0.0
        self.client: TestClient = tkl(
            path, loconet_settings=Settings(background=False, clock=lambda: self.seconds)
        )
        assert set_up(self.client).status_code == 201
        wired = level_3(model())
        if delay:
            wired = with_drop_delay(wired, delay)
        if pair:
            wired = changed(
                wired,
                ObjectKind.SWITCH,
                "1",
                feedback=SwitchFeedback(
                    type=FeedbackType.SENSORS,
                    straight=Address(number=701),
                    diverging=Address(number=702),
                ),
            )
        with_model(self.client, wired)
        self.service: Service = self.client.app.state.loconet  # type: ignore[attr-defined]
        self.service.connect(LoconetType.PRETEND, None)
        self.at(0)

    @property
    def layout(self) -> PretendLoconet:
        assert self.service.pretend is not None
        return self.service.pretend

    def at(self, seconds: float) -> TklInterlocking:
        self.seconds = seconds
        pump(self.client)
        return TklInterlocking.model_validate(self.client.get(S).json())

    def questions(self) -> list[bytes]:
        return [f for f in self.layout.received() if f in interrogation()]


def test_unchanged_replies_are_fresh_without_an_event_or_revision(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    initial = bench.at(0)
    assert initial.field and initial.field.sections["Spår 1"] is False
    bench.at(14.99)
    assert bench.questions() == interrogation()
    for n in range(1, 6):
        now = bench.at(15 * n)
        assert bench.questions() == interrogation() * (n + 1)
        assert now.field and now.field.sections["Spår 1"] is False
        assert now.revision == initial.revision


def test_silence_on_one_input_only_and_the_next_answer(tmp_path: Path) -> None:
    bench = Bench(tmp_path)
    x = bench.layout.wiring.circuits["Spår 1"].address
    del bench.layout.inputs[x]
    for when in (15, 30, 39.99):
        state = bench.at(when)
        assert state.field and state.field.sections["Spår 1"] is False
    lost = bench.at(40)
    assert lost.field and lost.field.sections["Spår 1"] is None
    assert lost.field.sections["Spår 2"] is False
    assert bench.at(44).revision == lost.revision
    bench.layout.inputs[x] = True  # No spontaneous message.
    back = bench.at(45)
    assert back.field and back.field.sections["Spår 1"] is True
    assert back.field.sections["Spår 2"] is False


def test_a_switch_needs_fresh_reports_from_both_inputs(tmp_path: Path) -> None:
    bench = Bench(tmp_path, pair=True)
    old = bench.at(0)
    assert old.field and old.field.switches["1"] == Position.PLUS
    passive = bench.layout.inputs.pop(702)
    for when in (15, 30):
        bench.at(when)
    lost = bench.at(40)
    assert lost.field and lost.field.switches["1"] is None
    again = bench.at(45)
    assert again.field and again.field.switches["1"] is None
    bench.layout.inputs[702] = passive
    back = bench.at(60)
    assert back.field and back.field.switches["1"] == Position.PLUS


def test_free_repeats_do_not_restart_a_long_release_delay() -> None:
    r = Rig(with_drop_delay(level_3(provby()), 45))
    r.connect()
    r.layout.occupy("Spår 1")
    r.run(0.1)
    r.layout.occupy("Spår 1", False)
    r.run(0.1)
    assert r.it.field
    since = r.it.field.dropping["Spår 1"]
    revision = r.it.revision
    for _i in range(2):
        r.seconds += 15
        r.it.field_reports([SectionReported("Spår 1", False)])
        assert r.it.field.dropping["Spår 1"] == since and r.it.revision == revision
    r.seconds += 15
    r.it.field_tick()
    assert r.it.field.sections["Spår 1"] is False


def test_reconnecting_must_not_reuse_the_other_half_of_a_switch_pair(tmp_path: Path) -> None:
    bench = Bench(tmp_path, pair=True)
    before = bench.at(7)
    assert before.field and before.field.switches["1"] == Position.PLUS
    bench.service.disconnect()
    # A new transport that currently only knows one of the two inputs.
    wired = bench.service.store.station_model(bench.service.slot)
    assert wired is not None
    wire = PretendLoconet.from_model(wired, clock=lambda: bench.seconds)
    del wire.inputs[702]
    bench.service.settings = Settings(
        background=False,
        opener=lambda kind, port, channel: wire,
        clock=lambda: bench.seconds,
    )
    bench.service.connect(LoconetType.LOCOBUFFER, "simulated")
    state = bench.at(8)
    assert state.field and state.field.switches["1"] is None
    wire.touch_sensor(702, False)
    active = bench.at(9)
    assert active.field and active.field.switches["1"] == Position.PLUS
    assert [f for f in wire.received() if f in interrogation()] == interrogation()


def test_stale_circuit_holds_the_signal_and_does_not_clear_by_itself() -> None:
    r = Rig(level_3(provby()))
    r.connect()
    assert r.it.set_route("In", "12").accepted
    r.send(r.it.take_orders())
    r.run(0.7)
    assert r.layout.proceed("In")
    lost = r.it.field_reports([SectionReported("Spår 1", None)])
    assert lost.accepted
    r.send(r.it.take_orders())
    r.run(0.1)
    assert not r.layout.proceed("In")
    route = r.it.view().routes[0]
    assert route.held and "okänd" in route.held and route.aspect == TklAspect.STOP
    assert not any(s.released for s in route.sections)
    assert not r.it.set_route("In", "12").accepted
    r.it.field_reports([SectionReported("Spår 1", True)])
    assert not r.it.set_route("In", "12").accepted
    r.it.field_reports([SectionReported("Spår 1", False)])
    assert r.it.view().routes[0].aspect == TklAspect.STOP
    assert r.it.set_route("In", "12").accepted
    assert r.it.view().routes[0].aspect == TklAspect.PROCEED


def test_silence_is_no_train_movement_and_no_release_after_a_gap() -> None:
    r = Rig(with_drop_delay(level_3(provby()), 45))
    r.connect()
    r.it.put_train("102", exit="V")
    r.do(r.it.set_route("In", "12"))
    r.run(0.6)
    r.it.field_reports([SectionReported("Infart V", True), SectionReported("Vx1", True)])
    r.it.field_reports([SectionReported("Spår 1", True), SectionReported("Vx1", False)])
    before = r.it.view()
    assert before.field and "Vx1" in before.field.dropping
    gone = r.it.field_reports([SectionReported("Vx1", None), SectionReported("Infart V", None)])
    assert gone.accepted and not gone.reports
    r.seconds += 61
    assert not r.it.field_tick().reports
    after = r.it.view()
    assert after.field and after.field.sections["Vx1"] is None and not after.field.dropping
    assert after.trains == before.trains and after.routes == before.routes
    assert not r.it.arrive(after.routes[0].id).accepted


def test_unknown_occupation_on_a_switch_is_not_permission_to_move_it() -> None:
    r = Rig(level_3(provby()))
    r.connect()
    r.it.field_reports([SectionReported("Vx1", None)])
    refused = r.it.lay_lever("1", Position.MINUS)
    assert not refused.accepted and "okänd" in refused.message
    assert not r.it.take_orders()


def test_a_free_reply_after_silence_needs_a_full_unbroken_delay(tmp_path: Path) -> None:
    bench = Bench(tmp_path, delay=45)
    name = "Spår 1"
    x = bench.layout.wiring.circuits[name].address
    bench.layout.occupy(name)
    busy = bench.at(1)
    assert busy.field and busy.field.sections[name] is True
    bench.layout.occupy(name, False)
    leaving = bench.at(2)
    assert leaving.field and name in leaving.field.dropping
    del bench.layout.inputs[x]
    for when in (15, 30):
        bench.at(when)
    lost = bench.at(42)
    assert lost.field and lost.field.sections[name] is None and name not in lost.field.dropping
    bench.layout.inputs[x] = False
    back = bench.at(45)
    assert back.field and back.field.sections[name] is None and name in back.field.dropping
    more = bench.at(60)
    assert more.field and more.field.dropping == back.field.dropping
    bench.layout.occupy(name)
    occupied = bench.at(61)
    assert occupied.field and occupied.field.sections[name] is True and not occupied.field.dropping


def test_silence_at_the_destination_is_not_permission_to_report_arrival() -> None:
    r = Rig(level_3(provby()))
    r.connect()
    r.it.put_train("102", exit="V")
    r.do(r.it.set_route("In", "12"))
    r.run(0.6)
    for name in ("Infart V", "Vx1", "Spår 1"):
        r.it.field_reports([SectionReported(name, True)])
    r.it.field_reports([SectionReported("Spår 1", None)])
    for name in ("Infart V", "Vx1"):
        r.it.field_reports([SectionReported(name, False)])
    route = r.it.view().routes[0]
    refusal = r.it.arrive(route.id)
    assert not refusal.accepted and "okänd" in refusal.message
    assert r.it.view().routes[0] == route


def test_resetting_a_chain_checks_the_next_route_after_the_train_has_entered() -> None:
    r = Rig(level_3(provby()))
    r.connect()
    r.it.put_train("102", exit="V")
    r.do(r.it.set_route("In", "Ut2"))
    r.run(0.6)
    r.it.field_reports([SectionReported("Infart V", True), SectionReported("Vx1", True)])
    r.it.field_reports([SectionReported("Vx2", None)])
    before = r.it.view()
    assert before.routes[1].held
    refused = r.it.set_route("In", "Ut2")
    assert not refused.accepted and "okänd" in refused.message
    assert r.it.view().routes == before.routes
    r.it.field_reports([SectionReported("Vx2", False)])
    assert r.it.view().routes[1].aspect == TklAspect.STOP
    assert r.it.set_route("In", "Ut2").accepted
    assert r.it.view().routes[0].aspect == TklAspect.STOP
    assert r.it.view().routes[1].aspect == TklAspect.PROCEED

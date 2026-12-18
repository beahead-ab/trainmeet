"""A spårledning may have several inputs, with one common släpptid (STV-29, STUDIO-35)."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from contracts.station_model import Address, SensorGroup, StationModel
from contracts.tkl import LoconetType, ObjectKind, TklFieldMode, TklInterlocking, TklKopplaIn
from tkl.loconet.listen import meaning
from tkl.loconet.messages import SensorReport
from tkl.loconet.objects import RUNNING, Bus, SectionReported, changed, confirmed, objects
from tkl.loconet.service import Service, Settings
from tkl.loconet.simulator import PretendLoconet
from tkl.standard import problems
from tkl.tests.niva3 import Rig, level_3
from tkl.tests.provstation import provby
from tkl.tests.test_app import set_up, tkl
from tkl.tests.test_app_koppla_in import QUICK, K, S, pump, row, shown
from tkl.tests.test_app_stallverk import model, with_model

CIRCUIT = {"kind": "track_circuit", "name": "Spår 1"}
NORMAL = {"address": 301, "reversed": False}
INVERTED = {"address": 302, "reversed": True}
BOTH = {**CIRCUIT, "sensors": [NORMAL, INVERTED], "drop_delay": 2.5}


def revision(view: TklKopplaIn) -> dict[str, str]:
    assert view.model_revision
    return {"X-TrainMeet-Model": view.model_revision}


def wired(tmp_path: Path) -> TestClient:
    made = tkl(tmp_path, loconet_settings=QUICK)
    assert set_up(made).status_code == 201
    with_model(made)
    return made


def test_several_sensors_survive_an_old_editor_stale_row_and_restart(tmp_path: Path) -> None:
    c = wired(tmp_path)
    before = revision(shown(c.get(K)))
    saved = shown(c.put(K + "/object", headers=before, json=BOTH))
    track = row(saved, "track_circuit", "Spår 1")
    assert (track.address, track.state.value, track.drop_delay) == (None, "yellow", 2.5)
    assert [(s.address, s.reversed, s.confirmed) for s in track.sensors] == [
        (301, False, False),
        (302, True, False),
    ]
    latest = revision(saved)
    assert latest != before
    for legacy in ({"address": 301}, {"address": None}, {"without": True}, {"drop_delay": 1}):
        for headers in ({}, latest):
            r = c.put(K + "/object", headers=headers, json={**CIRCUIT, **legacy})
            assert r.status_code == 409
            assert "flera givare" in r.text
    change = {**CIRCUIT, "sensors": [NORMAL]}
    assert c.put(K + "/object", headers=before, json=change).status_code == 412
    assert revision(shown(c.get(K))) == latest
    rebooted = tkl(tmp_path, loconet_settings=QUICK)
    rebooted.cookies.update(c.cookies)
    assert row(shown(rebooted.get(K)), "track_circuit", "Spår 1") == track
    single = shown(rebooted.put(K + "/object", headers=latest, json=change))
    track = row(single, "track_circuit", "Spår 1")
    assert (track.address, track.reversed, track.drop_delay) == (301, False, 2.5)
    assert len(track.sensors) == 1
    old = shown(rebooted.put(K + "/object", json={**CIRCUIT, "address": 7}))
    assert row(old, "track_circuit", "Spår 1").address == 7


def test_without_is_still_an_explicit_choice(tmp_path: Path) -> None:
    c = wired(tmp_path)
    group = shown(c.put(K + "/object", headers=revision(shown(c.get(K))), json=BOTH))
    empty = {**CIRCUIT, "sensors": []}
    manual = shown(c.put(K + "/object", headers=revision(group), json={**empty, "without": True}))
    obj = row(manual, "track_circuit", "Spår 1")
    assert obj.state.value == "without" and not obj.sensors
    grey = shown(c.put(K + "/object", headers=revision(manual), json=empty))
    obj = row(grey, "track_circuit", "Spår 1")
    assert obj.state.value == "grey" and not obj.sensors


@pytest.mark.parametrize(
    "change",
    [
        {**BOTH, "address": 301},
        {**BOTH, "without": True},
        {**BOTH, "sensors": [NORMAL, {**NORMAL, "reversed": True}]},
        {**BOTH, "sensors": [NORMAL, {"address": 4097, "reversed": False}]},
        {**BOTH, "kind": "signal", "name": "In"},
    ],
)
def test_ambiguous_or_invalid_inputs_do_not_change_the_station(
    tmp_path: Path, change: dict[str, object]
) -> None:
    c = wired(tmp_path)
    headers = revision(shown(c.get(K)))
    assert c.put(K + "/object", headers=headers, json=change).status_code == 422
    assert revision(shown(c.get(K))) == headers


def paired(m: StationModel, delay: float = 0, *, green: bool = True) -> StationModel:
    second = Address(number=302, reversed=True)
    group = SensorGroup(
        inputs=[
            confirmed(Address(number=301)),
            confirmed(second) if green else second,
        ]
    )
    return changed(level_3(m), ObjectKind.TRACK_CIRCUIT, "Spår 1", address=group, drop_delay=delay)


def test_both_polarities_and_full_contact_before_any_free_report() -> None:
    now = 0.0
    bus = Bus(paired(model()), RUNNING[TklFieldMode.LOCONET], clock=lambda: now)
    assert bus.reports(SensorReport(301, False)) == []
    assert bus.reports(SensorReport(302, True)) == [SectionReported("Spår 1", False, True)]
    assert bus.reports(SensorReport(301, True)) == [SectionReported("Spår 1", True)]
    assert bus.reports(SensorReport(302, False)) == [SectionReported("Spår 1", True)]
    assert bus.reports(SensorReport(301, False)) == [SectionReported("Spår 1", True)]
    now = 39.9
    assert bus.expired_inputs() == []
    bus.reports(SensorReport(301, False))
    now = 40
    assert bus.expired_inputs() == [SectionReported("Spår 1", None)]
    assert bus.reports(SensorReport(301, False)) == []
    assert bus.expired_inputs() == []
    assert bus.reports(SensorReport(302, False)) == [SectionReported("Spår 1", True, True)]
    now = 80
    assert bus.expired_inputs() == [SectionReported("Spår 1", None)]
    assert bus.reports(SensorReport(302, True)) == []
    assert bus.reports(SensorReport(301, False)) == [SectionReported("Spår 1", False, True)]


def test_a_partial_confirmation_is_never_enough_for_the_layout() -> None:
    m = paired(model(), green=False)
    bus = Bus(m, RUNNING[TklFieldMode.LOCONET])
    assert bus.reports(SensorReport(301, False)) == []
    assert bus.reports(SensorReport(302, True)) == []
    r = Rig(m)
    r.connect()
    assert r.it.field and "Spår 1" not in r.it.field.sections
    refused = r.it.set_route("In", "12")
    assert not refused.accepted and "Spår 1 är gul" in refused.message
    p = Rig(m, mode=TklFieldMode.PRETEND)
    p.connect()
    assert p.it.field and p.it.field.sections["Spår 1"] is False


def test_delay_after_the_last_input_and_again_after_an_interruption() -> None:
    m = paired(model(), 2.5)
    r = Rig(m)
    bus = Bus(m, RUNNING[r.mode], clock=lambda: r.seconds)
    assert r.it.field_connect(r.mode).accepted

    def at(t: float, *messages: tuple[int, bool]) -> bool | None:
        r.seconds = t
        r.it.field_reports(bus.expired_inputs())
        for n, value in messages:
            r.it.field_reports(bus.reports(SensorReport(n, value)))
        r.it.field_tick()
        assert r.it.field
        return r.it.field.sections["Spår 1"]

    assert at(0, (301, False), (302, True)) is None
    assert at(2.49) is None and at(2.5) is False
    assert at(3, (301, True)) is True
    assert at(4, (302, False), (301, False)) is True and at(7) is True
    assert at(8, (302, True)) is True
    assert at(10, (301, True)) is True
    assert at(11, (301, False)) is True
    assert at(13.49) is True and at(13.5) is False
    # Lose sensor 302 just as the common release timer is counting down.
    assert at(46, (301, True)) is True
    assert at(47, (301, False)) is True
    assert at(48) is None and at(51, (301, False)) is None
    assert at(52, (302, True)) is None
    assert at(54.49) is None and at(54.5) is False


def test_refresh_from_only_one_input_and_reconnecting_to_the_other(tmp_path: Path) -> None:
    now = 0.0
    c = tkl(tmp_path, loconet_settings=Settings(background=False, clock=lambda: now))
    assert set_up(c).status_code == 201
    m = paired(model())
    with_model(c, m)
    service: Service = c.app.state.loconet  # type: ignore[attr-defined]
    service.connect(LoconetType.PRETEND, None)
    wire = service.pretend
    assert wire is not None

    def at(t: float) -> bool | None:
        nonlocal now
        now = t
        pump(c)
        field = TklInterlocking.model_validate(c.get(S).json()).field
        assert field
        return field.sections["Spår 1"]

    assert at(0) is False
    wire.touch_sensor(301, True)
    assert at(3) is True
    wire.touch_sensor(302, False)
    wire.touch_sensor(301, False)
    assert at(4) is True and at(7) is True
    wire.touch_sensor(302, True)
    assert at(8) is False
    del wire.inputs[302]
    for t in (15, 30, 45, 47.99):
        assert at(t) is False
    assert at(48) is None and at(60) is None
    wire.touch_sensor(302, True)
    assert at(61) is False

    service.disconnect()
    other = PretendLoconet.from_model(m, clock=lambda: now)
    del other.inputs[301]
    service.settings = Settings(
        background=False, opener=lambda kind, port, channel: other, clock=lambda: now
    )
    service.connect(LoconetType.LOCOBUFFER, "simulated")
    assert at(64) is None and at(69) is None
    other.touch_sensor(301, False)
    assert at(70) is False


def test_a_second_sensor_is_checked_for_sharing_and_locks_the_other_route() -> None:
    m = changed(
        paired(provby()), ObjectKind.TRACK_CIRCUIT, "Spår 2", address=confirmed(Address(number=302))
    )
    assert any("302" in text and "Spår 1" in text and "Spår 2" in text for text in problems(m))
    # Planning a station at level 2 still has to take account of shared detectors.
    r = Rig(m.model_copy(update={"level": 2}))
    assert r.it.set_route("In", "12").accepted
    other = r.it.set_route("In2", "21")
    assert not other.accepted and "låst" in other.message


def test_the_last_axle_between_two_inputs_in_one_read_is_not_an_arrival() -> None:
    m = changed(
        level_3(provby()),
        ObjectKind.TRACK_CIRCUIT,
        "Vx1",
        address=SensorGroup(
            inputs=[
                confirmed(Address(number=301)),
                confirmed(Address(number=302, reversed=True)),
            ]
        ),
    )
    r = Rig(m)
    r.connect()
    assert r.it.put_train("102", exit="V").accepted
    assert r.it.set_route("In", "12").accepted
    r.send(r.it.take_orders())
    r.run(0.6)
    r.it.field_reports(
        [
            SectionReported("Infart V", True),
            *r.bus.reports(SensorReport(301, True)),
            SectionReported("Spår 1", True),
            SectionReported("Infart V", False),
        ]
    )
    before = r.it.view().routes
    assert before
    # The tail leaves sensor 301 and reaches inverted 302 in the same batch.
    result = r.it.field_reports(
        [*r.bus.reports(SensorReport(301, False)), *r.bus.reports(SensorReport(302, False))]
    )
    assert not result.reports
    assert r.it.view().routes == before
    assert r.it.field and r.it.field.sections["Vx1"] is True
    r.it.field_reports(r.bus.reports(SensorReport(302, True)))
    assert not r.it.view().routes


def test_silence_of_only_the_second_input_does_not_allow_a_false_arrival() -> None:
    m = paired(provby())
    r = Rig(m)
    r.bus = Bus(m, RUNNING[r.mode], clock=lambda: r.seconds)
    r.connect()
    assert r.it.put_train("102", exit="V").accepted
    assert r.it.set_route("In", "12").accepted
    r.send(r.it.take_orders())
    r.run(0.6)
    for name in ("Infart V", "Vx1"):
        r.it.field_reports([SectionReported(name, True)])
    r.it.field_reports(r.bus.reports(SensorReport(302, False)))
    r.seconds += 30
    r.it.field_reports(r.bus.reports(SensorReport(301, False)))
    r.seconds += 10
    # Refresh every other input, leaving only 302 silent.
    for n in r.bus.inputs:
        if n not in (301, 302):
            r.bus.reports(SensorReport(n, False))
    lost = r.bus.expired_inputs()
    assert lost == [SectionReported("Spår 1", None)]
    assert not r.it.field_reports(lost).reports
    assert not r.bus.reports(SensorReport(301, False))
    for name in ("Infart V", "Vx1"):
        r.it.field_reports([SectionReported(name, False)])
    route = r.it.view().routes[0]
    refused = r.it.arrive(route.id)
    assert not refused.accepted and "okänd" in refused.message
    assert r.it.view().routes[0] == route


def test_listen_describes_an_input_without_declaring_the_whole_circuit_free() -> None:
    wired_objects = objects(paired(model()))
    assert meaning(SensorReport(302, True), wired_objects) == ["Spår 1: givare 302 fri"]
    assert meaning(SensorReport(301, True), wired_objects) == ["Spår 1: givare 301 belagd"]
    assert meaning(SensorReport(302, False), wired_objects) == ["Spår 1: givare 302 belagd"]


def test_teach_each_input_keep_the_right_confirmation_and_never_replace_a_group(
    tmp_path: Path,
) -> None:
    c = wired(tmp_path)
    initial = revision(shown(c.get(K)))
    group = shown(c.put(K + "/object", headers=initial, json=BOTH))
    h = revision(group)
    shown(c.post(K + "/connect", json={"type": "pretend"}))
    wagon = {"track_circuit": "Spår 1"}
    assert c.post(K + "/latsas", headers=h, json={**wagon, "sensor": 401}).status_code == 409
    assert c.post(K + "/latsas", headers=initial, json={**wagon, "sensor": 301}).status_code == 412
    for sensor, answer in ((302, "reversed"), (301, "yes")):
        shown(c.post(K + "/learn", json=CIRCUIT, headers=h))
        contact = shown(c.post(K + "/latsas", headers=h, json={**wagon, "sensor": sensor}))
        q = contact.question
        assert q is not None and q.object == "Spår 1" and q.address == sensor
        assert not q.choices
        accept = {"question": q.id, "answer": answer}
        # An old page may still have another destination selected.
        move = c.post(K + "/answer", headers=h, json={**accept, "object": "Spår 2"})
        assert move.status_code == 409
        # A confirmation of the opposite polarity was not among the offered answers.
        wrong = "yes" if answer == "reversed" else "reversed"
        assert c.post(K + "/answer", headers=h, json={**accept, "answer": wrong}).status_code == 409
        assert (
            c.post(
                K + "/answer", headers=h, json={**accept, "object": "Spår 1", "answer": "no"}
            ).status_code
            == 409
        )
        assert revision(shown(c.get(K))) == h
        view = shown(c.post(K + "/answer", headers=h, json=accept))
        h = revision(view)
        track = row(view, "track_circuit", "Spår 1")
        assert track.state.value == ("green" if sensor == 301 else "yellow")
        assert [(s.address, s.reversed, s.confirmed) for s in track.sensors] == [
            (301, False, sensor == 301),
            (302, True, True),
        ]
        lifted = shown(
            c.post(K + "/latsas", headers=h, json={**wagon, "sensor": sensor, "occupied": False})
        )
        assert lifted.question is None

    change = {**BOTH, "sensors": [INVERTED, NORMAL], "drop_delay": 7}
    new = shown(c.put(K + "/object", headers=h, json=change))
    track = row(new, "track_circuit", "Spår 1")
    assert track.state.value == "green" and track.drop_delay == 7
    changed_polarity = {**NORMAL, "reversed": True, "confirmed": True}
    altered = {**BOTH, "sensors": [INVERTED, changed_polarity]}
    last = shown(c.put(K + "/object", headers=revision(new), json=altered))
    track = row(last, "track_circuit", "Spår 1")
    assert track.state.value == "yellow"
    assert [(s.address, s.confirmed) for s in track.sensors] == [(302, True), (301, False)]

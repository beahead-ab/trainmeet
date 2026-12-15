"""An owner's Layout Editor drawing in Studio (TKL41, STUDIO-15)."""

from __future__ import annotations

import io
import os
import zipfile
from collections import Counter
from pathlib import Path

import pytest

from contracts.station_model import Source, StationModel
from contracts.tkl import TklDrawingState
from tkl.studio import jmri, jmri_file, rita

XML = """<?xml version="1.0" encoding="UTF-8"?>
<layout-config>
  <LayoutEditor name=" Station A ">
    <positionablepoint ident="EC1" type="EDGE_CONNECTOR" linkedpanel="Väst-sida" x="0" y="12"/>
    <positionablepoint ident="EC2" type="EDGE_CONNECTOR" linkedpanel="Öst-sida" x="70" y="12"/>
    <tracksegment ident="T1" type1="POS_POINT" type2="POS_POINT"
                  connect1name="EC1" connect2name="EC2" blockname="Spår 1"/>
  </LayoutEditor>
  <LayoutEditor name="Ritram"/>
  <LogixNGs><script>STYRNING-SOM-INTE-FÅR-FÖLJA-MED</script></LogixNGs>
  <turnouts><turnout><systemName>LT2048</systemName><userName>Vx 19</userName></turnout></turnouts>
</layout-config>""".encode()


def archive(content: bytes, *, extra: bool = False) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("__MACOSX/._Panel.xml", b"")
        z.writestr("station/Panel.xml", content)
        if extra:
            z.writestr("Panel2.xml", content)
    return buf.getvalue()


@pytest.mark.parametrize("file", [XML, archive(XML)])
def test_review_does_not_name_the_station_or_run_the_layout(file: bytes) -> None:
    first, empty = jmri.panels(file, "exb", "Exempelby").panels
    assert first.key != empty.key and first.name == "Station A"
    assert (first.pieces, first.tracks, first.exits) == (1, ["1"], ["Väst", "Öst"])
    assert empty.problem == "Panelen saknar spårbitar."
    with pytest.raises(jmri_file.Unreadable, match="saknar spårbitar"):
        jmri.drawing(file, empty.key, "exb", "Exempelby")
    with pytest.raises(jmri_file.Unreadable, match="ändrats"):
        jmri.drawing(XML.replace(b"EC2", b"EC3"), first.key, "exb", "Exempelby")
    draft = jmri.drawing(file, first.key, "exb", "Exempelby")
    model = draft.model
    assert model.station_id == "exb" and model.name == "Exempelby"
    assert model.panel and not model.pieces[0].geometry
    assert not model.switches and not model.levers
    assert rita.unconfirmed(model) == 3
    for origin in [model.pieces[0].origin, *(e.origin for e in model.line_exits)]:
        assert origin and origin.source == Source.JMRI and not origin.confirmed
    assert "STYRNING" not in draft.model_dump_json()
    assert "LT2048" not in draft.model_dump_json()


JUNCTION = b"""<layout-config>
  <LayoutEditor name="Gren">
    <layoutturnout ident="TO1" type="LH_TURNOUT" continuing="4" turnoutname="LT2048"
      xcen="50" ycen="20" xa="40" ya="20" xb="60" yb="20" xc="60" yc="10"
      connectaname="T1" connectbname="T2" connectcname="T3">
      <signalAMast>11</signalAMast>
      <sensorC>LS0012</sensorC>
    </layoutturnout>
    <positionablepoint ident="EC1" type="EDGE_CONNECTOR" x="0" y="20"/>
    <positionablepoint ident="EB1" type="END_BUMPER" x="100" y="20"/>
    <positionablepoint ident="EB2" type="END_BUMPER" x="100" y="10"/>
    <tracksegment ident="T1" type1="TURNOUT_A" connect1name="TO1" connect2name="EC1"/>
    <tracksegment ident="T2" type1="TURNOUT_B" connect1name="TO1"
                  connect2name="EB1" blockname="SI"/>
    <tracksegment ident="T3" type1="TURNOUT_C" connect1name="TO1"
                  connect2name="EB2" blockname="SII"/>
  </LayoutEditor>
  <turnouts><turnout><systemName>LT2048</systemName><userName>Vx 19</userName></turnout></turnouts>
  <signalmasts>
    <turnoutsignalmast><userName>11</userName><systemName>IF$tsm:SE:hsi_3(012)</systemName></turnoutsignalmast>
  </signalmasts>
</layout-config>"""


@pytest.mark.parametrize("internal", [False, True])
def test_named_switch_without_equipment_address_and_a_mast_on_its_leg(internal: bool) -> None:
    data = JUNCTION.replace(b"LT2048", b"IT12") if internal else JUNCTION
    first = jmri.panels(data, "exb", "Exempelby").panels[0]
    assert not first.problem
    assert (first.pieces, first.switches, first.signals, first.tracks) == (6, 1, 1, ["I", "II"])
    assert first.manual == (["19"] if internal else [])
    result = jmri.drawing(data, first.key, "exb", "Exempelby")
    switch = result.model.switches[0]
    assert switch.number == "19" and switch.trunk == "TO1.a"
    assert (switch.straight, switch.diverging) == ("TO1.c", "TO1.b")
    assert switch.address is None
    signal = result.model.signals[0]
    assert (signal.node, signal.approach, signal.name, signal.lamps) == ("TO1.a", "T1", "11", 3)
    assert rita.unconfirmed(result.model) == 9
    for value in ["LT2048", "IT12", "LS0012", "IF$tsm"]:
        assert value not in result.model_dump_json()


def test_incomplete_leg_and_system_address_without_user_name_are_not_guessed() -> None:
    for xml, reason in [
        (JUNCTION.replace(b'connectaname="T1"', b'connectaname="T2"'), "stämmer inte"),
        (JUNCTION.replace(b"TURNOUT_A", b"TURNOUT_B"), "stämmer inte"),
        (JUNCTION.replace(b"<userName>Vx 19</userName>", b""), "eget namn"),
    ]:
        first = jmri.panels(xml, "exb", "Exempelby").panels[0]
        assert first.problem and reason in first.problem
        assert "LT2048" not in first.problem


@pytest.mark.parametrize(
    ("bad", "why"),
    [
        (b"", "XML-filen"),
        (b"<layout/>", "AnyRail"),
        (b"<layout-config/>", "Ingen panel"),
        (b"<other/>", "JMRI Layout Editor"),
        (b"<!DOCTYPE layout-config><layout-config/>", "DTD"),
        (b'<?xml version="1.0" encoding="Unknown"?><layout-config/>', "XML-filen"),
        (b'<?xml version="1.0" encoding="Shift_JIS"?><layout-config/>', "XML-filen"),
        (b"PK", "Zip-filen"),
        (archive(XML, extra=True), "en enda XML-fil"),
        (b"<layout-config>" + b"<a>" * 101, "nivåer"),
        (b"<layout-config>" + b"<LayoutEditor/>" * 33, "32 paneler"),
        (XML.replace(b"EC1", b"A" * 1025), "för långa uppgifter"),
        (XML.replace(b"LT2048", b"A" * 1025), "för långa uppgifter"),
    ],
)
def test_unreadable_files(bad: bytes, why: str) -> None:
    with pytest.raises(jmri_file.Unreadable, match=why):
        jmri_file.read(bad)


def test_limit_before_and_after_unpacking(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(jmri_file, "LIMIT", 1000)
    big = b" " * 1001
    for content in (big, archive(big)):
        with pytest.raises(jmri_file.Unreadable, match="för stort"):
            jmri_file.read(content)


@pytest.mark.parametrize(
    ("bad", "why"),
    [
        (XML.replace(b'connect1name="EC1"', b'connect1name="X"'), "okänt"),
        (XML.replace(b'connect2name="EC2"', b'connect2name="EC1"'), "slutar"),
        (XML.replace(b"EC2", b"EC1"), "samma id"),
        (XML.replace(b'x="0"', b'x="nan"'), "läget"),
        (XML.replace(b"EDGE_CONNECTOR", b"OTHER"), "Okänd punkt"),
        (XML.replace(b"EC1", b"T1"), "samma id"),
    ],
)
def test_bad_panel_does_not_invalidate_its_neighbour(bad: bytes, why: str) -> None:
    data = bad.replace(
        b'<LayoutEditor name="Ritram"/>',
        XML[XML.index(b"<LayoutEditor") : XML.index(b"</LayoutEditor>") + 15],
    )
    first, second = jmri.panels(data, "exb", "Exempelby").panels
    assert first.problem and why in first.problem
    assert not second.problem and second.pieces == 1


def test_unknown_signal_is_reported_instead_of_guessing_its_type() -> None:
    data = XML.replace(b'ident="EC1"', b'ident="EC1" westboundsignalmast="A1"')
    first = jmri.panels(data, "exb", "Exempelby").panels[0]
    assert first.signals == 0 and "Okänd signaltyp" in first.notes[0]


@pytest.mark.skipif(
    not os.environ.get("TKL_JMRI_FIL"), reason="Tillval med referensfilen ur specen"
)
def test_reference_station_from_its_own_layout_editor_file() -> None:
    content = Path(os.environ["TKL_JMRI_FIL"]).read_bytes()
    panels = jmri.panels(content, "exb", "Exempelby").panels
    assert [p.name for p in panels[1:]] == ["A-sida", "B-sida", "C-sida"]
    main = panels[0]
    assert (main.pieces, main.switches, main.signals) == (85, 12, 25)
    assert set(main.exits) == {"A", "B", "C"}
    assert set(main.tracks) == {"I", "II", "III", "IIIa", "IIIc", "IV"}
    assert set(main.manual) == {"10", "11", "12", "13"}
    assert main.levers == {"21": ["21a", "21b"], "22": ["22a", "22b", "22c"]}
    assert not jmri.drawing(content, main.key, "exb", "Exempelby").model.levers
    proposal = jmri.drawing(content, main.key, "exb", "Exempelby", group=True)
    assert rita.unconfirmed(proposal.model) == 125
    model = rita.model_of(proposal)
    assert len(model.track_circuits) == 33 and all(not p.geometry for p in proposal.model.pieces)
    directory = Path(__file__).parents[1] / "referens"
    models = (
        StationModel.model_validate_json(p.read_bytes()) for p in directory.glob("*.tkl.json")
    )
    (old,) = [station for station in models if station.name == main.name]
    original = rita.view(rita.drawing_of(old), TklDrawingState.DRAFT, old)
    made = rita.view(proposal, TklDrawingState.DRAFT, model)
    assert len(made.route_list) == 54 and made.lever_count == 6
    assert Counter((s.name, s.type, s.approach) for s in made.model.signals) == Counter(
        (s.name, s.type, s.approach) for s in original.model.signals
    )
    assert Counter(
        (r.kind, r.start, r.end, tuple(sorted(r.positions.items()))) for r in made.route_list
    ) == Counter(
        (r.kind, r.start, r.end, tuple(sorted(r.positions.items()))) for r in original.route_list
    )

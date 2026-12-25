"""A long station code must never displace a train number, an arrow or the clock."""

import pytest

from contracts.meet import MeetPackage
from contracts.terminal import Frame
from drift.engine import Drift
from hub.tests.test_tmbox_terminal import Lab


def route(code: str, cols: int, language: str = "sv") -> Lab:
    lab = Lab()
    for i, place in enumerate(lab.package.places):
        if place.id in {"nby", "asn"}:
            suffix = "X" if place.id == "nby" else ""
            lab.package.places[i] = place.model_copy(update={"code": code + suffix})
    lab.package = MeetPackage.model_validate_json(lab.package.model_dump_json())
    lab.drift = Drift(lab.package, [], now=lab.now)
    lab.drift.start(lab.now)
    for box in lab.boxes.values():
        box.cols, box.rows = cols, 2 if cols == 16 else 4
        box.language = language
    return lab


def picture(lab: Lab, place: str) -> str:
    raw = lab.frame(place)
    frame = Frame.model_validate(raw)
    lines: list[str] = raw["lines"]
    assert len(lines) == frame.rows
    assert all(len(line) == frame.cols for line in lines)
    assert lines[-1].endswith("06:00")
    return lines[0]


@pytest.mark.parametrize("cols", [16, 20])
@pytest.mark.parametrize("language", ["sv", "en", "de", "da", "nb"])
@pytest.mark.parametrize("code", ["Överlämningsstationen", "Utǒland", "ÅÖÄöÜåéä"])
def test_clearance_in_both_directions_and_receipt(cols: int, language: str, code: str) -> None:
    lab = route(code, cols, language)
    lab.lookup("101")
    assert "101?" in picture(lab, "nby")
    assert "?101" in picture(lab, "asn")
    assert lab.send("asn", "#")["status"] == "accepted"
    assert "101>" in picture(lab, "nby")
    assert ">101" in picture(lab, "asn")
    assert lab.send("nby", "#")["status"] == "accepted"
    assert "101▶" in picture(lab, "nby")
    assert "▶101" in picture(lab, "asn")
    assert lab.send("asn", "#")["status"] == "accepted"
    assert "101" in picture(lab, "asn")
    assert "101" in picture(lab, "nby")
    assert lab.frame("asn")["station_code"] == code
    assert lab.kinds() == [
        "clearance.requested",
        "clearance.answered",
        "train.departed",
        "train.arrived",
    ]


def test_a_whole_code_that_just_fits_is_not_shortened() -> None:
    lab = route("HÖGSKOGSBYEN", 16)
    lab.lookup("101")
    assert picture(lab, "nby") == "101?HÖGSKOGSBYEN"
    lab.accept("asn", "#")
    lab.accept("nby", "#")
    lab.accept("asn", "#")
    assert lab.lines("nby") == ["101 HÖGSKOGSBYEN", "MOTTAGET   06:00"]


def test_long_codes_show_the_omission_instead_of_making_up_a_new_identity() -> None:
    lab = route("Långskogsbyberg", 16)
    lab.lookup("101")
    assert picture(lab, "nby") == "101?Långskogs..."
    assert picture(lab, "asn") == "Långskogs...?101"
    lab.accept("asn", "#")
    lab.accept("nby", "B")
    assert picture(lab, "nby") == "101>Långskogs..."
    lab.accept("nby", "B")
    assert picture(lab, "nby") == "101>Långskogs..."
    assert "#Avg" in lab.lines("nby")[-1]


def test_an_unprintable_code_in_an_automatic_station_or_a_notice() -> None:
    lab = route("Utǒland", 16)
    lab.lookup("101")
    lab.accept("asn", "*")
    lab.accept("asn", "#")
    assert "NEKAT" in picture(lab, "nby")
    assert "..." in lab.lines("nby")[-1]
    lab.wait(6)
    lab.accept("nby", "*")
    lab.accept("nby", "#")
    assert "AUTOMATIK" in picture(lab, "nby")

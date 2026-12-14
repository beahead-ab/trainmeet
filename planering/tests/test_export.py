"""Exporten (PLAN-07, F25): stationstidtabeller to print, the whole timetable and the duties as
CSV for a spreadsheet, and the sources as a ZIP."""

from __future__ import annotations

import csv
import io
import zipfile

from contracts.meet import Duty, DutyLeg
from planering import export
from planering.tests.test_planning import package


def rows(data: bytes) -> list[list[str]]:
    assert data.startswith("﻿".encode()), "Excel reads å, ä and ö"
    return list(csv.reader(io.StringIO(data.decode("utf-8-sig")), delimiter=";"))


def test_the_whole_timetable_one_row_per_call() -> None:
    plan = package()
    table = rows(export.timetable_csv(plan))
    assert table[0][:8] == [
        "Tåg",
        "Tågslag",
        "Bolag",
        "Dagar",
        "Nr",
        "Driftplats",
        "Ankomst",
        "Avgång",
    ]
    assert len(table) == 1 + sum(len(t.calls) for t in plan.trains)
    first = table[1]
    assert (first[0], first[3], first[5], first[7], first[9]) == (
        "101",
        "Mån",
        "Norrby",
        "06:00",
        "1",
    )


def test_the_duties_leg_by_leg() -> None:
    plan = package()
    table = rows(export.duties_csv(plan))
    assert table[0] == ["Köruppdrag", "Del", "Tåg", "Dagar", "Från", "Avgång", "Till", "Ankomst"]
    assert len(table) == 1 + sum(len(d.legs) for d in plan.duties)
    assert table[1][2:] and table[1][4] and table[1][5]


def test_station_timetables_one_table_per_place_in_time_order_and_escaped() -> None:
    plan = package()
    trains = [
        t.model_copy(update={"note": "<script>alert(1)</script>"}) if t.id == "t101" else t
        for t in plan.trains
    ]
    page = export.station_timetables(
        plan.model_copy(update={"trains": trains}), "Provbanan · Stationstidtabeller", "Version 1"
    ).decode()
    assert page.count("<section>") == len(plan.places)
    assert "<h2>Åsen</h2>" in page
    assert "<script>" not in page and "&lt;script&gt;" in page, "every text is escaped"
    norrby = page.split("<h2>Norrby</h2>")[1].split("</section>")[0]
    times = [cell.split("</td>")[0] for cell in norrby.split('<td class="tid">')[1:]]
    departures = [t for t in times[1::2] if t]
    assert departures == sorted(departures), "in time order"


def test_the_night_train_shows_each_time_on_its_own_day() -> None:
    plan = package()
    train = next(t for t in plan.trains if t.id == "t101")
    train.calls[:] = [
        train.calls[0].model_copy(update={"departure": "23:16"}),
        train.calls[1].model_copy(update={"arrival": "23:55", "departure": "00:02"}),
        train.calls[2].model_copy(update={"arrival": "00:08", "departure": "00:08"}),
        train.calls[-1].model_copy(update={"arrival": "00:20", "day_offset": 2}),
    ]
    plan.trains[:] = [train]
    plan.duties[:] = [
        Duty(
            id="natt",
            name="Natt",
            legs=[
                DutyLeg(train=train.id, from_call=train.calls[0].id, to_call=train.calls[1].id),
                DutyLeg(train=train.id, from_call=train.calls[1].id, to_call=train.calls[2].id),
                DutyLeg(train=train.id, from_call=train.calls[2].id, to_call=train.calls[3].id),
            ],
        )
    ]
    page = export.station_timetables(plan, "Natt", "Version 1").decode()
    assert '23:55</td><td class="tid">00:02 +1<' in page
    assert page.count("00:08 +1") == 2 and "00:20 +2" in page
    table = rows(export.timetable_csv(plan))
    assert table[2][6:9] == ["23:55", "00:02", "Ank +0, avg +1"]
    assert table[3][8] == "+1" and table[4][8] == "+2"
    duty = rows(export.duties_csv(plan))
    assert [(row[5], row[7]) for row in duty[1:]] == [
        ("23:16", "23:55"),
        ("00:02 +1", "00:08 +1"),
        ("00:08 +1", "00:20 +2"),
    ]


def test_next_day_comes_after_the_evening_and_unset_times_stay_empty() -> None:
    plan = package()
    first, second, third = plan.trains[:3]
    base = first.calls[0]
    plan.trains[:] = [
        train.model_copy(
            update={
                "calls": [
                    base.model_copy(
                        update={
                            "id": train.id + "-call",
                            "arrival": None,
                            "departure": dep,
                            "day_offset": offset,
                        }
                    )
                ]
            }
        )
        for train, dep, offset in ((first, "00:31", 1), (second, "23:53", 0), (third, None, 1))
    ]
    page = export.station_timetables(plan, "Natt", "Utkast").decode()
    assert page.index("23:53") < page.index("00:31 +1")
    table = rows(export.timetable_csv(plan))
    assert [(row[0], row[7]) for row in table[1:]] == [
        (second.number, "23:53"),
        (first.number, "00:31"),
        (third.number, ""),
    ]


def test_printed_continuation_pages_keep_the_place_and_version_in_the_table_header() -> None:
    plan = package()
    for subtitle in ("Version 1", "Utkastet, inte publicerat"):
        page = export.station_timetables(plan, "Provet & <Vänner>", subtitle).decode()
        sections = page.split("<section>")[1:]
        assert len(sections) == len(plan.places)
        for place, section in zip(plan.places, sections, strict=True):
            header = section.partition("<thead>")[2].partition("</thead>")[0]
            assert f"<h2>{place.name}</h2>" in header
            assert "Provet &amp; &lt;Vänner&gt;" in header and subtitle in header
            assert "<th>Tåg</th>" in header and "<th>Anmärkning</th>" in header
        assert "table-header-group" in page


def test_an_empty_station_printout_keeps_its_heading() -> None:
    plan = package().model_copy(update={"trains": []})
    page = export.station_timetables(plan, "Vår träff", "Utkast").decode()
    assert "<section>" not in page
    assert "<h1>Vår träff</h1>" in page and "<p>Utkast</p>" in page
    assert "Inga tågbesök att skriva ut." in page


def test_a_file_name_is_plain() -> None:
    assert export.filename("Värnamo Moduldagar", "tidtabell", "csv", 2) == (
        "varnamo-moduldagar-v2-tidtabell.csv"
    )
    assert export.filename("Å", "paket", "json", None) == "a-utkast-paket.json"


def test_the_sources_zip_is_the_files_as_they_came() -> None:
    data = export.sources_zip([("plan.json", b"1"), ("plan.json", b"2"), ("../x", b"3")])
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        assert archive.namelist() == ["plan.json", "2-plan.json", ".._x"]
        assert archive.read("2-plan.json") == b"2"
    assert export.sources_zip([("a", b"1")]) == export.sources_zip([("a", b"1")]), "the same ZIP"


def test_days_read_as_in_planering() -> None:
    assert [
        export.days(d) for d in (["mon"], ["mon", "tue", "wed"], ["mon", "fri"], export.WEEK)
    ] == [
        "Mån",
        "Mån–Ons",
        "Mån, Fre",
        "Dagl",
    ]

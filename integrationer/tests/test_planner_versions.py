"""Tellurian Planner's plan file in every form it has had, read the same way (level 4).

Up to 1.4.7 the program saved .NET's reference-preserving JSON (schema 0); 1.5.0–1.7.1 save a
tree in an envelope with schema version 5, and 1.8.0–1.10.0 with schema version 7. The files in
fixtures/planner were written by each version's own model code from one invented plan
(fixtures/planner/README.md, ursprung.json), and Värnamo was opened and saved by 1.10.0's. Every
form must give the same import: places, tracks, sections, calls over midnight, traffic days,
duties and turns, and never the people.
"""

from __future__ import annotations

import gzip
import hashlib
import importlib.util
import json
import re
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

import pytest

from contracts.common import Language, Weekday
from contracts.meet import DriverLevel, Meet, PlaceKind, TrackKind, Train
from contracts.planning import ImportResult, Source, SourceKind
from integrationer.planning_json import NEWEST_SCHEMA, PlanError, read

FIXTURES = Path(__file__).parent / "fixtures"
PLANNER = FIXTURES / "planner"
OLD = PLANNER / "planner-1.4.7.json"
EXPORTS = sorted(PLANNER.glob("planner-*.json"))
VARNAMO_OLD = FIXTURES / "varnamo.json.gz"
VARNAMO_NEW = PLANNER / "varnamo-1.10.0.json.gz"
#: Planner 1.10.0's own file with one timetabled track marked as a parking track.
PARKING = PLANNER / "parkering-1.10.0.json"
MON_WED_FRI = [Weekday.MON, Weekday.WED, Weekday.FRI]
#: Everything personal in the invented plan: participants, the owner, vehicle contributions.
PEOPLE = ("Provperson", "Provägare", "motorvagnen", "Egen X11", "1101", "Lånas av")


def imported(data: bytes, name: str = "plan.json") -> ImportResult:
    source = Source(
        id="planner",
        kind=SourceKind.PLANNING_JSON,
        filename=name,
        size=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
        level=4,
        added=datetime(2026, 12, 5, tzinfo=UTC),
    )
    return read(data, meet=Meet(id="provbanan", name="Provbanan"), source=source)


def from_file(path: Path) -> ImportResult:
    return imported(path.read_bytes(), path.name)


def without_version(result: ImportResult) -> dict[str, Any]:
    """The result with the one note that says which form the file had taken out."""
    dumped = result.model_dump(mode="json")
    notes = dumped["report"]["notes"]
    dumped["report"]["notes"] = [n for n in notes if "schemaversion" not in n]
    return dumped


@pytest.fixture(scope="module", params=[path.name for path in EXPORTS])
def result(request: pytest.FixtureRequest) -> ImportResult:
    return from_file(PLANNER / request.param)


def by_number(result: ImportResult, number: str, operator: str | None = None) -> Train:
    return next(
        train
        for train in result.package.trains
        if train.number == number and (operator is None or train.operator == operator)
    )


def codes(result: ImportResult, ids: list[str]) -> list[str]:
    names = {place.id: place.code for place in result.package.places}
    return [names[place] for place in ids]


# --- Where the files came from ------------------------------------------------------------------


def test_the_files_are_what_the_program_wrote_from_the_source() -> None:
    """The exports are the program's, not edited by hand, and the source is the one they were
    written from: change kalla.py and the exports are made again (exportera/exportera.sh)."""
    origin = json.loads((PLANNER / "ursprung.json").read_text(encoding="utf-8"))
    spec = importlib.util.spec_from_file_location("kalla", PLANNER / "kalla.py")
    assert spec is not None and spec.loader is not None
    source = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(source)
    written = json.dumps(source.preserve(source.plan()), ensure_ascii=False, indent=1) + "\n"
    assert hashlib.sha256(written.encode()).hexdigest() == origin["kalla"]["sha256"]
    for export in origin["exporter"]:
        data = (PLANNER / export["fil"]).read_bytes()
        if export["fil"].endswith(".gz"):
            data = gzip.decompress(data)
        assert hashlib.sha256(data).hexdigest() == export["sha256"], export["fil"]
        envelope = json.loads(data)
        assert envelope.get("schemaVersion", 0) == export["schemaversion"]
        if export["schemaversion"]:
            assert envelope["format"] == "tellurian-plan"
    assert {e["fil"] for e in origin["exporter"]} >= {path.name for path in EXPORTS}


# --- The same import from every version ---------------------------------------------------------


@pytest.mark.parametrize("path", [p for p in EXPORTS if p != OLD], ids=lambda p: p.name)
def test_every_version_gives_the_same_import(path: Path) -> None:
    old, new = from_file(OLD), from_file(path)
    assert without_version(new) == without_version(old)
    version = json.loads(path.read_bytes())["schemaVersion"]
    assert f"schemaversion {version}" in " ".join(new.report.notes)


def test_varnamo_saved_by_planner_1_10_gives_the_same_import() -> None:
    old = imported(VARNAMO_OLD.read_bytes(), "Värnamo.json.gz")
    new = imported(VARNAMO_NEW.read_bytes(), "Värnamo.json.gz")
    assert without_version(new) == without_version(old)
    report = new.report
    assert (report.trains, report.calls, report.sections, report.parts, report.shunting) == (
        228,
        1366,
        17,
        22,
        3,
    )
    assert (report.duties, report.turns, report.train_types, sum(report.places.values())) == (
        141,
        46,
        12,
        31,
    )


def test_a_parking_track_is_read_as_the_track_it_is() -> None:
    """Planner 1.10.0 marked Sörvik's track 3, which trains already use, as a parking track
    (Uppställningsspår?) and saved: the file differs only by the mark, and the import is the
    same as without it. The track and the calls on it are kept; the mark itself is not read."""
    plain = json.loads((PLANNER / "planner-1.10.0.json").read_bytes())
    parked = json.loads(PARKING.read_bytes())
    marks = parked["plan"]["timetable"].pop("stationTrackPlanning")
    assert marks == [{"locationId": 5, "trackId": 13, "isParking": True}]
    assert plain["plan"]["timetable"].pop("stationTrackPlanning") == []
    assert parked == plain
    result, without = from_file(PARKING), from_file(PLANNER / "planner-1.10.0.json")
    assert without_version(result) == without_version(without)
    sorvik = next(place for place in result.package.places if place.code == "Svk")
    assert [track.name for track in sorvik.tracks] == ["1", "2", "3"]
    on_it = sorted(
        (train.number, train.operator)
        for train in result.package.trains
        for call in train.calls
        if call.place == sorvik.id and call.track == "3"
    )
    assert on_it == [("201", "GB"), ("202", "GB"), ("301", "GB")]
    assert "park" not in result.model_dump_json().casefold()


# --- What the import gives, from each file ------------------------------------------------------


def test_places_kinds_and_tracks(result: ImportResult) -> None:
    places = {place.code: place for place in result.package.places}
    kinds = {code: place.kind for code, place in places.items()}
    assert kinds == {
        "Skg": PlaceKind.SHADOW_YARD,
        "Nby": PlaceKind.MANNED,
        "Mlå": PlaceKind.REMOTE,
        "Ekh": PlaceKind.HALT,
        "Svk": PlaceKind.MANNED,
        "Fab": PlaceKind.HALT,
    }
    assert places["Mlå"].remote_from == places["Nby"].id
    # Track 4 in Norrby is not scheduled: a storage track, not one of the place's tracks.
    assert [track.name for track in places["Nby"].tracks] == ["1", "2", "3"]
    assert [track.name for track in places["Fab"].tracks] == ["A", "B"]
    assert (places["Nby"].phone, places["Svk"].phone, places["Skg"].phone) == ("201", "202", None)
    assert places["Nby"].instructions == {
        Language.SV: "Ring tågklareraren före avgång.",
        Language.DA: "Ring før afgang.",
    }
    assert "Ekhult: ligger inne i klareringssträckan Mellanå–Sörvik och klarerar inte själv." in (
        result.report.notes
    )


def test_sections_are_the_clearance_sections(result: ImportResult) -> None:
    sections = {tuple(codes(result, [s.place_a, s.place_b])): s for s in result.package.sections}
    assert set(sections) == {("Skg", "Nby"), ("Nby", "Mlå"), ("Mlå", "Svk")}
    assert sections[("Skg", "Nby")].tracks == TrackKind.DOUBLE
    assert sections[("Mlå", "Svk")].tracks == TrackKind.SINGLE
    parts = sections[("Mlå", "Svk")].parts
    assert [codes(result, [p.from_place, p.to_place]) for p in parts] == [
        ["Mlå", "Ekh"],
        ["Ekh", "Svk"],
    ]
    assert any(
        "utanför planens klareringssträckor" in n and "Sörvik–Fabriken" in n
        for n in result.report.notes
    )


def test_calls_passages_and_notes(result: ImportResult) -> None:
    train = by_number(result, "101")
    assert codes(result, [c.place for c in train.calls]) == ["Skg", "Nby", "Mlå", "Ekh", "Svk"]
    first, norrby, passage, _ekhult, last = train.calls
    assert (first.arrival, first.departure, first.track) == (None, "05:10", "11")
    assert (norrby.arrival, norrby.departure) == ("05:18", "05:20")
    assert norrby.note == "Möte med 102 i Norrby."
    assert (passage.stops, passage.arrival, passage.departure) == (False, "05:28", "05:28")
    assert (last.arrival, last.departure, last.track) == ("05:40", None, "1")
    assert (train.train_type, train.operator) == ("Rt", "NTA")


def test_times_over_midnight(result: ImportResult) -> None:
    night = by_number(result, "201").calls
    assert [(c.arrival, c.departure, c.day_offset) for c in night] == [
        (None, "23:40", 0),
        ("23:55", "00:02", 0),
        ("00:08", "00:08", 1),
        ("00:20", None, 1),
    ]
    assert "Tåg 201 går från ett uppehåll först nästa dygn; dygnet gäller ankomsten." in (
        result.report.notes
    )
    # The program keeps a train on the day it starts: one that starts after midnight has no day.
    back = by_number(result, "202").calls
    assert [(c.arrival, c.departure, c.day_offset) for c in back] == [
        (None, "01:00", 0),
        ("01:15", "01:18", 0),
        ("01:35", None, 0),
    ]


def test_traffic_days_and_the_same_number_twice(result: ImportResult) -> None:
    assert by_number(result, "101").days == list(Weekday)
    assert by_number(result, "102").days == [
        Weekday.MON,
        Weekday.TUE,
        Weekday.WED,
        Weekday.THU,
        Weekday.FRI,
    ]
    assert by_number(result, "201").days == MON_WED_FRI == by_number(result, "202").days
    weekend, daily = by_number(result, "301", "NTA"), by_number(result, "301", "GB")
    assert weekend.days == [Weekday.SAT, Weekday.SUN] and daily.days == list(Weekday)
    assert (weekend.service_key, daily.service_key) == ("NTA Rt", "GB Gt")


def test_shunting_is_tasks_not_a_train(result: ImportResult) -> None:
    assert "901" not in {train.number for train in result.package.trains}
    tasks = result.package.shunting
    assert codes(result, [task.place for task in tasks]) == ["Svk", "Fab", "Svk"]
    assert {task.name for task in tasks} == {"GB 901"}


def test_duties_and_turns(result: ImportResult) -> None:
    trains = {train.id: (train.number, train.operator) for train in result.package.trains}
    duties = {duty.name: duty for duty in result.package.duties}
    assert {name: duty.level for name, duty in duties.items()} == {
        "1": DriverLevel.EASY,
        "2": DriverLevel.EXPERIENCED,
        "3": DriverLevel.MEDIUM,
    }
    # Duties 1 and 2 drive parts of the vehicles' turns, the same parts as the turns hold.
    legs = {name: [trains[leg.train] for leg in duty.legs] for name, duty in duties.items()}
    assert legs == {
        "1": [("101", "NTA"), ("102", "NTA")],
        "2": [("201", "GB"), ("202", "GB")],
        "3": [("301", "NTA")],
    }
    for duty in result.package.duties:
        for leg in duty.legs:
            calls = [c.id for t in result.package.trains if t.id == leg.train for c in t.calls]
            assert (leg.from_call, leg.to_call) == (calls[0], calls[-1])
    turns = {turn.name: [trains[t] for t in turn.trains] for turn in result.package.turns}
    assert turns == {
        "1": [("101", "NTA"), ("102", "NTA")],
        "2": [("301", "GB"), ("201", "GB"), ("202", "GB")],
    }


def test_settings_lines_map_and_texts(result: ImportResult) -> None:
    package = result.package
    assert (package.clock.start_time, package.clock.speed) == ("05:00", 4.0)
    week = package.meet.traffic_week
    assert (week.start_weekday, week.days, week.runs_over_midnight) == (Weekday.MON, 2, True)
    assert (package.meet.first_date, package.meet.last_date) == (
        date(2027, 3, 12),
        date(2027, 3, 14),
    )
    [line] = package.display.graph_pages
    assert (line.name, line.number, line.color) == ("Nordbanan", "1", "#1f6fb2")
    assert codes(result, line.places) == ["Skg", "Nby", "Mlå", "Ekh", "Svk"]
    assert line.distances == [0.0, 4.0, 10.5, 13.5, 17.0]
    layout = {
        code: (point.x, point.y)
        for code, point in zip(
            codes(result, list(package.display.reference_layout)),
            package.display.reference_layout.values(),
            strict=True,
        )
    }
    assert layout == {"Nby": (100.0, 40.0), "Svk": (300.0, 40.0)}
    about = package.about[Language.SV]
    assert (about.instructions, about.program) == (
        "Kör försiktigt i Ekhult.",
        "Fredag 18:00: banan öppnar.",
    )
    rules = {rule.code: rule.content for rule in result.rulebook.train_types}
    assert rules == {"Gt": "goods", "Rt": "passengers"} and result.questions == []


def test_personal_data_never_comes_in(result: ImportResult) -> None:
    text = result.model_dump_json()
    assert not [word for word in PEOPLE if word in text]


# --- The envelope -------------------------------------------------------------------------------


def envelope(version: Any, **more: Any) -> bytes:
    plan = json.loads((PLANNER / "planner-1.10.0.json").read_bytes())
    plan["schemaVersion"] = version
    plan.update(more)
    return json.dumps(plan).encode()


@pytest.mark.parametrize(
    ("data", "message"),
    [
        (envelope(NEWEST_SCHEMA + 1), "nyare version av planeringsprogrammet (schemaversion 8)"),
        (envelope(7, format="tellurian-drawing"), "utan en annan sorts fil (tellurian-drawing)"),
        (envelope("7"), "schemaversion går inte att läsa"),
        (envelope(0), "schemaversion går inte att läsa"),
        (envelope(7, plan=[]), "omslag men ingen plan"),
        (envelope(7, plan={"name": "x"}), "timetable.layout saknas"),
    ],
    ids=["newer", "other-kind", "text", "zero", "no-plan", "no-layout"],
)
def test_an_envelope_that_cannot_be_read_is_refused(data: bytes, message: str) -> None:
    with pytest.raises(PlanError, match=re.escape(message)):
        imported(data)


def test_a_newer_schema_is_refused_not_read_in_part() -> None:
    with pytest.raises(PlanError) as refused:
        imported(envelope(8))
    assert "till och med 7 (Planner 1.8–1.10)" in str(refused.value)


def test_schemas_between_are_raised_as_the_program_does() -> None:
    """No released version wrote schemas 1–4 or 6, but the program reads them, and so does this:
    5 made into 6 (which only dropped drawings) and into 1 (before kind and designation)."""
    old = without_version(from_file(OLD))
    five = json.loads((PLANNER / "planner-1.7.1.json").read_bytes())
    for location in five["plan"]["timetable"]["layout"]["operationLocations"]:
        assert "phoneNumber" in location or "instructions" in location
    six = {**five, "schemaVersion": 6}
    assert without_version(imported(json.dumps(six).encode())) == old
    one = json.loads(json.dumps(five))
    one["schemaVersion"] = 1
    for location in one["plan"]["timetable"]["layout"]["operationLocations"]:
        location["$type"] = location.pop("kind")
        for track in location["tracks"]:
            track["number"] = track.pop("designation")
    assert without_version(imported(json.dumps(one).encode())) == old


def test_a_sunday_start_is_sunday() -> None:
    """The first day of the game week is .NET's DayOfWeek, Sunday 0, in both forms."""
    new = json.loads((PLANNER / "planner-1.10.0.json").read_bytes())
    new["plan"]["timetable"]["settings"]["general"]["startDay"] = "Sunday"
    week = imported(json.dumps(new).encode()).package.meet.traffic_week
    assert week.start_weekday == Weekday.SUN
    old = OLD.read_text(encoding="utf-8").replace('"StartDay": 1', '"StartDay": 0')
    assert '"StartDay": 0' in old
    assert imported(old.encode()).package.meet.traffic_week.start_weekday == Weekday.SUN


def test_a_note_in_several_languages_is_read_in_the_meets() -> None:
    new = json.loads((PLANNER / "planner-1.10.0.json").read_bytes())
    call = new["plan"]["timetable"]["trains"][0]["calls"][1]
    call["notes"][0]["texts"] = [
        {"text": "Mød 102 i Norrby.", "languageCode": "da"},
        {"text": "Möte med 102 i Norrby.", "languageCode": "sv"},
    ]
    train = by_number(imported(json.dumps(new).encode()), "101")
    assert train.calls[1].note == "Möte med 102 i Norrby."


@pytest.mark.parametrize("filename", ["planner-1.7.1.json", "planner-1.10.0.json"])
@pytest.mark.parametrize("bad_id", [None, "", " ", True, {}, [], 1, "1"])
def test_location_identity_is_checked_before_indexing(filename: str, bad_id: Any) -> None:
    data = json.loads((PLANNER / filename).read_bytes())
    locations = data["plan"]["timetable"]["layout"]["operationLocations"]
    if bad_id is None:
        del locations[1]["id"]
    else:
        locations[1]["id"] = bad_id
    with pytest.raises(PlanError, match="Driftplats 2"):
        imported(json.dumps(data).encode())

"""Steg 4a through the hub: a meet in Planering, Tellurian's file as its source, the check, a
version, and Drift running that version with web boxes (Caspers prov, as a test).

Värnamo Moduldagar is the key (H54).
"""

from __future__ import annotations

import gzip
import io
import json
import re
import zipfile
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from itertools import pairwise
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from contracts import drift, planning
from contracts.common import checksum
from contracts.meet import MapPoint, Meet, MeetPackage
from drift.store import PreviewStore
from hub import provbanan
from hub.app import create_app, tick_once
from hub.build_info import BuildInfo
from hub.running import Running
from hub.tests.start import start_meet
from hub.tests.test_tmbox_web import Tab
from integrationer import planning_json
from integrationer.tests.test_planner_versions import PEOPLE
from integrationer.tests.test_station_lists import lists_pdf, lists_zip, odt, rows_for
from integrationer.tests.test_track_picture import picture_pdf
from planering.store import Planning
from synk.store import Versions

PIN = "482915"
API = "/api/planering/1"
DRIFT = "/api/drift/1"
FIXTURE = Path(__file__).resolve().parents[2] / "integrationer" / "tests" / "fixtures"
VARNAMO = (FIXTURE / "varnamo.json.gz").read_bytes()
MEET = "varnamo-moduldagar"


def new_hub(tmp_path: Path) -> TestClient:
    return TestClient(create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "prov.db"))


@pytest.fixture
def hub(tmp_path: Path) -> TestClient:
    client = new_hub(tmp_path)
    assert client.post("/api/hub/setup", json={"name": "Hubben", "pin": PIN}).status_code == 201
    return client


def upload(
    hub: TestClient, data: bytes = VARNAMO, name: str = "Värnamo.json.gz", meet: str = MEET
) -> Any:
    return hub.post(
        f"{API}/meets/{meet}/sources",
        params={"name": name},
        content=data,
        headers={"Content-Type": "application/octet-stream"},
    )


def revision(hub: TestClient) -> int:
    """The draft's revision, which Spara carries (PLAN-38)."""
    return int(hub.get(f"{API}/meets/{MEET}").json()["revision"])


def publish_draft(hub: TestClient, plan: str = f"{API}/meets/{MEET}") -> Any:
    """Publish the draft this client has just read (H81)."""
    seen = hub.get(plan)
    assert seen.status_code == 200, seen.text
    return hub.post(f"{plan}/versions", json={"revision": seen.json()["revision"]})


def save(hub: TestClient, *changes: dict[str, Any], at: int | None = None) -> Any:
    """Spara in Data: the changes, against the draft as it is unless told otherwise."""
    given = {"revision": revision(hub) if at is None else at, "changes": list(changes)}
    return hub.post(f"{API}/meets/{MEET}/changes", json=given)


@pytest.fixture
def planned(hub: TestClient) -> TestClient:
    return plan_varnamo(hub, VARNAMO)


def plan_varnamo(hub: TestClient, data: bytes) -> TestClient:
    created = hub.post(
        API + "/meets",
        json={"name": "Värnamo Moduldagar", "first_date": "2026-10-30", "last_date": "2026-11-01"},
    )
    assert created.status_code == 201, created.text
    response = upload(hub, data)
    assert response.status_code == 201, response.text
    source = response.json()["source"]["id"]
    applied = hub.post(f"{API}/meets/{MEET}/sources/{source}/apply", json=response.json()["review"])
    assert applied.status_code == 200, applied.text
    return hub


def test_only_the_administrator_changes_and_everyone_may_look(planned: TestClient) -> None:
    anonymous = TestClient(planned.app)
    assert anonymous.post(API + "/meets", json={"name": "X"}).status_code == 401
    assert anonymous.post(f"{API}/meets/{MEET}/versions", json={"revision": 0}).status_code == 401
    assert save(anonymous, {"place": "p2", "phone": "1"}).status_code == 401
    assert (
        anonymous.post(
            f"{API}/meets/{MEET}/sources/u-x/apply", json={"revision": 0, "fingerprint": "0" * 64}
        ).status_code
        == 401
    )
    [summary] = anonymous.get(API + "/meets").json()
    assert (summary["meet"]["id"], summary["level"], summary["trains"]) == (MEET, 4, 228)
    draft = planning.Draft.model_validate(anonymous.get(f"{API}/meets/{MEET}").json())
    source = draft.sources[0]
    path = f"{API}/meets/{MEET}/sources/{source.id}"
    assert anonymous.get(path).status_code == 401, "the file itself only for the administrator"
    assert planned.get(path).content == VARNAMO


def test_the_file_gives_the_draft_and_the_report(planned: TestClient) -> None:
    draft = planning.Draft.model_validate(planned.get(f"{API}/meets/{MEET}").json())
    assert draft.package is not None and draft.report is not None
    assert (draft.meet.name, str(draft.meet.first_date)) == ("Värnamo Moduldagar", "2026-10-30")
    assert draft.meet.traffic_week.days == 6
    assert (draft.report.trains, draft.report.calls, draft.report.sections) == (228, 1366, 17)
    assert draft.sources[0].filename == "Värnamo.json.gz" and draft.questions == []


def test_files_that_are_not_a_plan_are_refused(planned: TestClient) -> None:
    assert upload(planned, b"{not json", "plan.json").status_code == 422
    refused = upload(planned, b"PK\x03\x04", "Banan.docx")
    assert refused.status_code == 415 and "planeringsfil" in refused.json()["detail"]
    broken = upload(planned, b"%PDF-1.7", "Banan.pdf")
    assert broken.status_code == 422 and "PDF:en gick inte att läsa" in broken.json()["detail"]
    assert upload(planned, b"", "plan.json").status_code == 422
    missing = planned.post(f"{API}/meets/nowhere/sources", params={"name": "a.json"}, content=b"{}")
    assert missing.status_code == 404


def test_planners_current_file_gives_the_same_draft(planned: TestClient, tmp_path: Path) -> None:
    """Planner 1.8–1.10 save the plan in an envelope with schema version 7. Värnamo, opened and
    saved by Planner 1.10.0's own model code, gives the same draft as the old file."""
    (tmp_path / "ny").mkdir()
    hub = new_hub(tmp_path / "ny")
    assert hub.post("/api/hub/setup", json={"name": "Hubben", "pin": PIN}).status_code == 201
    created = hub.post(
        API + "/meets",
        json={"name": "Värnamo Moduldagar", "first_date": "2026-10-30", "last_date": "2026-11-01"},
    )
    assert created.status_code == 201, created.text
    current = (FIXTURE / "planner" / "varnamo-1.10.0.json.gz").read_bytes()
    response = upload(hub, current, "Värnamo Moduldagar.json.gz")
    assert response.status_code == 201, response.text
    source = response.json()["source"]["id"]
    assert (
        hub.post(
            f"{API}/meets/{MEET}/sources/{source}/apply", json=response.json()["review"]
        ).status_code
        == 200
    )
    old, new = (
        planning.Draft.model_validate(client.get(f"{API}/meets/{MEET}").json())
        for client in (planned, hub)
    )
    assert new.package == old.package and new.questions == old.questions == []
    assert new.report is not None and old.report is not None
    assert (new.report.trains, new.report.calls, new.report.duties) == (228, 1366, 141)
    assert "schemaversion 7" in " ".join(new.report.notes)
    newer = json.loads(gzip.decompress(current))
    newer["schemaVersion"] = 8
    refused = upload(hub, json.dumps(newer).encode(), "Nyare.json")
    assert refused.status_code == 422 and "nyare version" in refused.json()["detail"]


PROVBANA = "planners-provbana"
#: The people's fields in Planner's plan: participants, vehicle contributions and owners.
PERSON_FIELDS = frozenset(
    {"participants", "participantid", "vehiclecontributions", "contributors", "dccaddress", "owner"}
)


def generated(path: tuple[str, ...], value: str) -> bool:
    """1101, the fixture's DCC address, can occur in the hub's hashes or microseconds."""
    if path in {("run_key",), ("switch_revision",)}:
        return re.fullmatch(r"[a-f0-9]{64}", value) is not None
    if path in {("run_started",), ("sources", "[]", "added")} and "T" in value:
        try:
            return datetime.fromisoformat(value).tzinfo is not None
        except ValueError:
            return False
    return False


def words(value: Any, path: tuple[str, ...] = ()) -> Iterator[str]:
    """Every key and each value that could have come from the file or the planner."""
    if isinstance(value, dict):
        for key, item in value.items():
            yield str(key)
            yield from words(item, (*path, key))
    elif isinstance(value, list):
        for item in value:
            yield from words(item, (*path, "[]"))
    elif value is not None and not generated(path, str(value)):
        yield str(value)


def without_people(value: Any) -> bool:
    """Neither a person's field nor anything the invented plan says about its people."""
    found = list(words(value))
    keys = {word.casefold() for word in found}
    return not keys & PERSON_FIELDS and not [w for w in PEOPLE if any(w in x for x in found)]


def test_the_people_check_only_recognises_the_hubs_own_generated_values() -> None:
    marker = "a" * 60 + "1101"
    instant = "2026-12-15T16:30:18.110125Z"
    assert without_people(
        {
            "run_key": marker,
            "switch_revision": marker,
            "run_started": instant,
            "sources": [{"added": instant}],
        }
    )
    leaked: dict[str, Any]
    for leaked in (
        {"owner": marker},
        {"dccAddress": 1101},
        {"run_key": "DCC 1101"},
        {"switch_revision": "1101"},
        {"run_started": "Provägare"},
        {"sources": [{"added": "1101"}]},
        {"label": "Motorvagn 1101"},
        {"label": marker},
        {"tracks": [{"added": instant}]},
        {"contributors": []},
    ):
        assert not without_people(leaked)


@dataclass
class Published:
    """What one hub made of one of Planner's files: the draft, the check, version 1 and Drift."""

    preview: planning.ImportPreview
    draft: planning.Draft
    check: planning.Check
    version: planning.Version
    package: MeetPackage
    now: drift.Now
    drift: MeetPackage


def publish_planner_file(tmp_path: Path, name: str) -> Published:
    """The invented plan (integrationer/tests/fixtures/planner) in a hub of its own, as the
    planner does it: Ny träff, Lägg till underlag, Lägg in, the check, Publicera, and Drift."""
    tmp_path.mkdir()
    hub = new_hub(tmp_path)
    anonymous = TestClient(hub.app)
    assert hub.post("/api/hub/setup", json={"name": "Hubben", "pin": PIN}).status_code == 201
    created = hub.post(
        API + "/meets",
        json={"name": "Planners provbana", "first_date": "2027-03-12", "last_date": "2027-03-14"},
    )
    assert created.status_code == 201, created.text
    assert created.json()["meet"]["id"] == PROVBANA
    data = (FIXTURE / "planner" / name).read_bytes()
    assert not without_people(json.loads(data)), "the file has the people the import leaves out"
    uploaded = upload(hub, data, "Provbanan.json", meet=PROVBANA)
    assert uploaded.status_code == 201, uploaded.text
    preview = planning.ImportPreview.model_validate(uploaded.json())
    assert preview.first and preview.report.level == 4
    added = (preview.trains, preview.places, preview.sections, preview.lines)
    assert [kind.added for kind in added] == [6, 6, 3, 1]
    meet = f"{API}/meets/{PROVBANA}"
    assert planning.Draft.model_validate(hub.get(meet).json()).package is None
    assert (
        hub.post(
            f"{meet}/sources/{preview.source.id}/apply", json=preview.review.model_dump()
        ).status_code
        == 200
    )
    draft = planning.Draft.model_validate(hub.get(meet).json())
    assert draft.package is not None and draft.questions == []
    # Kontrollen: only that the factory is used by no section and no train (it is shunted to).
    check = planning.Check.model_validate(hub.get(f"{meet}/check").json())
    assert [(f.code, f.message) for f in check.findings] == [
        ("unused_places", "1 driftplats används varken av en sträcka eller av något tåg: Fabriken.")
    ]
    assert (check.blocking, check.double_track, check.deviations) == ([], [], [])
    published = publish_draft(hub, meet)
    assert published.status_code == 201, published.text
    version = planning.Version.model_validate(published.json())
    assert (version.number, version.conflicts, version.observations) == (1, 0, 1)
    again = publish_draft(hub, meet)
    assert again.status_code == 409 and "samma som version 1" in again.json()["detail"]
    assert [v["number"] for v in anonymous.get(f"{meet}/versions").json()] == [1]
    # Version 1 read back, as Drift runs it, and as anyone may export it.
    read_back = anonymous.get(f"{meet}/versions/1").json()
    package = MeetPackage.model_validate(read_back)
    assert checksum(read_back) == version.checksum, "the package as published, whole"
    assert package.meet.id == PROVBANA and len(package.findings) == 1
    kinds = ("trains", "places", "sections", "duties", "turns", "shunting")
    counts = {kind: len(getattr(package, kind)) for kind in kinds}
    assert counts == {
        "trains": 6,
        "places": 6,
        "sections": 3,
        "duties": 3,
        "turns": 2,
        "shunting": 3,
    }
    assert anonymous.get(f"{meet}/versions/2").status_code == 404
    exported = anonymous.get(f"{meet}/export/paket", params={"version": 1})
    assert MeetPackage.model_validate_json(exported.content) == package
    # The file itself stays the administrator's underlag; only the package goes on.
    assert anonymous.get(f"{meet}/export/underlag").status_code == 401
    started = hub.post(DRIFT + "/start", json={"meet": PROVBANA, "version": 1})
    assert started.status_code == 201, started.text
    now = drift.Now.model_validate(anonymous.get(DRIFT + "/now").json())
    assert (now.meet_id, now.name, now.version) == (PROVBANA, "Planners provbana", 1)
    assert (now.clock.time, now.traffic_day, len(now.places)) == ("05:00", "mon", 4)
    # The package Drift goes by once it runs: version 1, with no driftändringar on top yet.
    running = MeetPackage.model_validate(anonymous.get(DRIFT + "/package").json())
    assert running == package
    for seen in (
        hub.get(meet).json(),
        read_back,
        json.loads(exported.content),
        anonymous.get(DRIFT + "/now").json(),
        anonymous.get(DRIFT + "/package").json(),
    ):
        assert without_people(seen)
    return Published(preview, draft, check, version, package, now, running)


def test_planners_old_and_current_file_publish_the_same_version(tmp_path: Path) -> None:
    """Acceptance on the invented plan, saved by Planner 1.4.7 and by 1.10.0 (schema 7) and
    each published from a hub of its own: the same version, byte for byte, the same check, the
    same Drift, and no person in any of it."""
    old = publish_planner_file(tmp_path / "1.4.7", "planner-1.4.7.json")
    new = publish_planner_file(tmp_path / "1.10.0", "planner-1.10.0.json")
    for published in (old, new):
        assert published.draft.package is not None
        for plan in (published.draft.package, published.package, published.drift):
            assert plan.clock.stop_reasons == ["Trafikstopp", "Rast", "Tekniskt stopp"]
    assert new.version.checksum == old.version.checksum
    assert new.version.model_dump(exclude={"published"}) == old.version.model_dump(
        exclude={"published"}
    )
    assert new.package == old.package and new.check == old.check
    assert new.draft.package == old.draft.package
    # Every fact the same, pointing at the same place in its own file (each file is a source).
    assert [s.id for s in new.draft.sources] == [new.preview.source.id]
    assert new.preview.source.id != old.preview.source.id
    assert [(f.ref, f.certainty, [o.at for o in f.origins]) for f in new.draft.facts] == [
        (f.ref, f.certainty, [o.at for o in f.origins]) for f in old.draft.facts
    ]
    assert [(r.code, r.names, r.content, r.certainty) for r in new.draft.rulebook.train_types] == [
        (r.code, r.names, r.content, r.certainty) for r in old.draft.rulebook.train_types
    ]
    for kind in ("trains", "places", "sections", "lines"):
        assert getattr(new.preview, kind) == getattr(old.preview, kind), kind
    assert new.draft.report is not None and old.draft.report is not None
    only_new = [n for n in new.draft.report.notes if n not in old.draft.report.notes]
    assert only_new == [
        "Planen har planeringsprogrammets format med schemaversion 7, som Planner 1.8–1.10 sparar."
    ]
    for field in ("clock", "places", "legs", "traffic_day", "game_day"):
        assert getattr(new.now, field) == getattr(old.now, field), field


@pytest.mark.parametrize("change", ["samma", "saknas", "lista"])
def test_a_plan_with_unclear_stations_leaves_the_draft_as_it_was(
    hub: TestClient, change: str
) -> None:
    """#358: a Planner file whose stations cannot be told apart (two with the same id, one
    without, one with a list for id) is refused in Lägg till underlag with the station's row and
    nothing from the file, and the draft already applied stands as it was, with its sources."""
    created = hub.post(
        API + "/meets",
        json={"name": "Planners provbana", "first_date": "2027-03-12", "last_date": "2027-03-14"},
    )
    assert created.status_code == 201, created.text
    good = (FIXTURE / "planner" / "planner-1.10.0.json").read_bytes()
    first = planning.ImportPreview.model_validate(
        upload(hub, good, "Provbanan.json", meet=PROVBANA).json()
    )
    meet = f"{API}/meets/{PROVBANA}"
    assert (
        hub.post(
            f"{meet}/sources/{first.source.id}/apply", json=first.review.model_dump()
        ).status_code
        == 200
    )
    before = hub.get(meet).json()
    plan = json.loads(good)
    stations = plan["plan"]["timetable"]["layout"]["operationLocations"]
    if change == "samma":
        stations[1]["id"] = stations[0]["id"]
    elif change == "saknas":
        del stations[1]["id"]
    else:
        stations[1]["id"] = []
    refused = upload(hub, json.dumps(plan).encode(), "Rättad.json", meet=PROVBANA)
    assert refused.status_code == 422, refused.text
    detail = refused.json()["detail"]
    assert detail.startswith("Driftplats 2 ")
    assert stations[1]["name"] not in detail and stations[0]["name"] not in detail
    assert hub.get(meet).json() == before
    assert [s.id for s in planning.Draft.model_validate(before).sources] == [first.source.id]


def test_a_parking_track_from_planner_keeps_its_trains_in_drift(tmp_path: Path) -> None:
    """Planner 1.10.0 marks Sörvik's track 3, where trains already stop, as a parking track
    (Uppställningsspår?, parkering-1.10.0.json). In the version Drift runs the track keeps its
    name, place and order, and every train and shunting move on it keeps the track. The mark is
    the planner's and is not read: Drift has no rule of its own for a parking track, so the
    version is the one without the mark, byte for byte."""
    plan = json.loads((FIXTURE / "planner" / "parkering-1.10.0.json").read_bytes())
    timetable = plan["plan"]["timetable"]
    [mark] = timetable["stationTrackPlanning"]
    assert mark["isParking"] is True
    location = next(
        place
        for place in timetable["layout"]["operationLocations"]
        if place["id"] == mark["locationId"]
    )
    track = next(t for t in location["tracks"] if t["id"] == mark["trackId"])
    assert (location["signature"], track["designation"], track["isScheduled"]) == ("Svk", "3", True)
    scheduled = sorted(
        (t for t in location["tracks"] if t["isScheduled"]), key=lambda t: t["displayOrder"]
    )
    # What the file itself has on the track: every call, by train number.
    in_file = sorted(
        train["number"]
        for train in timetable["trains"]
        for call in train["calls"]
        if call["trackId"] == track["id"]
    )
    assert in_file == [201, 202, 301, 901, 901]

    plain = publish_planner_file(tmp_path / "utan", "planner-1.10.0.json")
    parked = publish_planner_file(tmp_path / "parkering", "parkering-1.10.0.json")
    assert parked.version.checksum == plain.version.checksum
    assert parked.package == plain.package and parked.drift == plain.drift
    assert parked.check == plain.check
    for field in ("clock", "places", "legs", "traffic_day", "game_day"):
        assert getattr(parked.now, field) == getattr(plain.now, field), field

    running = parked.drift
    [sorvik] = [place for place in running.places if place.code == location["signature"]]
    assert [(t.name, t.sort_order) for t in sorvik.tracks] == [
        (t["designation"], order) for order, t in enumerate(scheduled)
    ]
    trains_on_it = [
        train.number
        for train in running.trains
        for call in train.calls
        if call.place == sorvik.id and call.track == track["designation"]
    ]
    shunting_on_it = [
        move.name
        for move in running.shunting
        if move.place == sorvik.id and f"spår {track['designation']}," in (move.description or "")
    ]
    assert sorted(trains_on_it) == ["201", "202", "301"]
    assert shunting_on_it == ["GB 901", "GB 901"]
    assert len(trains_on_it) + len(shunting_on_it) == len(in_file)
    # Nothing anywhere says parking: the mark is not support for parking or shunting rules.
    for seen in (parked.draft, parked.check, parked.package, parked.drift, parked.now):
        words = seen.model_dump_json().casefold()
        assert "park" not in words and "uppställ" not in words


def test_yard_destinations_reach_the_running_version_without_tkl(hub: TestClient) -> None:
    """PLAN-41, LOK-28. Two versions of the same imported fictional plan."""
    created = hub.post(
        API + "/meets",
        json={"name": "Planners provbana", "first_date": "2027-03-12", "last_date": "2027-03-14"},
    )
    assert created.status_code == 201
    data = (FIXTURE / "planner" / "planner-1.10.0.json").read_bytes()
    preview = upload(hub, data, "Provbanan.json", meet=PROVBANA).json()
    meet = f"{API}/meets/{PROVBANA}"
    draft = hub.post(
        f"{meet}/sources/{preview['source']['id']}/apply", json=preview["review"]
    ).json()
    track = {"place": "p1", "track": "11"}
    anonymous = TestClient(hub.app)
    for version, goals in enumerate([["p2", "p5"], ["p5"]], 1):
        body = {"revision": draft["revision"], "changes": [{**track, "destinations": goals}]}
        assert anonymous.post(f"{meet}/changes", json=body).status_code == 401
        saved = hub.post(f"{meet}/changes", json=body)
        assert saved.status_code == 200
        draft = saved.json()
        assert hub.post(f"{meet}/changes", json=body).status_code == 412
        published = publish_draft(hub, meet)
        assert published.status_code == 201, published.text
        stored = anonymous.get(f"{meet}/versions/{version}").json()
        assert checksum(stored) == published.json()["checksum"]
        place = next(p for p in stored["places"] if p["id"] == "p1")
        assert place["station"] is None
        assert place["tracks"][0]["destinations"] == goals
        assert "destinations" not in place["tracks"][1]
    started = hub.post(DRIFT + "/start", json={"meet": PROVBANA, "version": 2})
    assert started.status_code == 201
    running = MeetPackage.model_validate(anonymous.get(DRIFT + "/package").json())
    earlier = MeetPackage.model_validate(anonymous.get(f"{meet}/versions/1").json())
    assert next(p for p in running.places if p.id == "p1").tracks[0].destinations == ["p5"]
    assert next(p for p in earlier.places if p.id == "p1").tracks[0].destinations == ["p2", "p5"]


def test_duty_vehicles_are_public_only_on_the_chosen_legs_and_version(planned: TestClient) -> None:
    """LOK-26, LF25. Only data entered by the planner, no link to the vehicle owner's data."""
    meet = f"{API}/meets/{MEET}"
    public = TestClient(planned.app)
    original = public.get(meet).json()["package"]
    duty = next(d for d in original["duties"] if len(d["legs"]) == 2)
    out, back = duty["legs"]
    assert set(out) == {"train", "from_call", "to_call"}
    first = {"duty": duty["id"], **out, "vehicle_field": "locomotive", "value": "Rc 1"}
    address = {**first, "vehicle_field": "dcc_address", "value": "0031"}
    cars = {**first, "vehicle_field": "consist", "value": "Två B7"}
    second = {**first, **back, "value": "Du 2"}
    assert save(public, first).status_code == 401
    before = revision(planned)
    assert save(planned, first, {**second, "to_call": "missing"}).status_code == 409
    assert revision(planned) == before
    saved = save(planned, first, address, cars, second)
    assert saved.status_code == 200, saved.text
    assert save(planned, {**address, "value": "31a"}).status_code == 422
    assert save(planned, {**cars, "value": " "}).status_code == 422
    assert save(planned, {**address, "value": "32"}, at=before).status_code == 412
    for version in [1, 2]:
        if version == 2:
            assert save(planned, {**address, "value": None}).status_code == 200
        published = publish_draft(planned, meet)
        assert published.status_code == 201
        data = public.get(f"{meet}/versions/{version}").json()
        assert checksum(data) == published.json()["checksum"]
        legs = next(d for d in data["duties"] if d["id"] == duty["id"])["legs"]
        assert legs[1] == {**back, "locomotive": "Du 2"}
        expected = {**out, "locomotive": "Rc 1", "consist": "Två B7"}
        assert legs[0] == ({**expected, "dcc_address": "0031"} if version == 1 else expected)
    first_version = public.get(f"{meet}/versions/1").json()
    assert sum("dcc_address" in leg for d in first_version["duties"] for leg in d["legs"]) == 1


def test_add_sections_is_one_reviewed_planner_decision(planned: TestClient) -> None:
    """H84: Värnamo. The second leg already exists from Lekby to Gårdsjö."""
    url = f"{API}/meets/{MEET}"
    endpoint = f"{url}/sections"
    before = planned.get(url).json()
    seen = before["revision"]
    given: dict[str, Any] = {"places": ["p1", "p5", "p4"], "tracks": ["double", "single"]}
    assert planned.post(endpoint, json=given).status_code == 422
    given["revision"] = seen
    denied = TestClient(planned.app).post(endpoint, json=given)
    assert denied.status_code == 401
    conflict = planned.post(endpoint, json=given)
    assert conflict.status_code == 409
    assert "Gårdsjö" in conflict.json()["detail"] and "Lekby" in conflict.json()["detail"]
    assert planned.get(url).json() == before
    given["places"] = ["p1", "p5", "p8"]
    assert save(planned, {"place": "p2", "phone": "331"}).status_code == 200
    late = planned.post(endpoint, json=given)
    assert late.status_code == 412 and revision(planned) == seen + 1
    given["revision"] = revision(planned)
    answer = planned.post(endpoint, json=given)
    assert answer.status_code == 200, answer.text[:200]
    assert answer.headers["cache-control"] == "no-store"
    draft = planning.Draft.model_validate(answer.json())
    assert draft.package and draft.revision == seen + 2
    assert len(draft.package.sections) == len(before["package"]["sections"]) + 2
    assert [(s.place_a, s.place_b, s.tracks) for s in draft.added_sections] == [
        ("p1", "p5", "double"),
        ("p5", "p8", "single"),
    ]
    assert next(p.phone for p in draft.package.places if p.id == "p2") == "331"
    assert planned.post(endpoint, json=given).status_code == 412
    assert planned.get(url).json() == answer.json()


def test_the_planner_saves_several_changes_at_once(planned: TestClient) -> None:
    saved = save(
        planned,
        {"place": "p2", "phone": "241"},
        {"section": "d2", "clearance_mode": "direct"},
        {"section": "d2", "tracks": "double"},
        {"place": "p2", "phone": "242"},
    )
    assert saved.status_code == 200, saved.text
    draft = planning.Draft.model_validate(saved.json())
    assert draft.package is not None
    assert next(p.phone for p in draft.package.places if p.id == "p2") == "242"
    section = next(s for s in draft.package.sections if s.id == "d2")
    assert (section.clearance_mode, section.tracks) == ("direct", "double")
    assert len(draft.changes) == 3, "the last change per field counts"
    unknown = save(planned, {"place": "p999", "phone": "1"})
    assert unknown.status_code == 409


def test_two_who_save_the_same_draft_do_not_write_over_each_other(planned: TestClient) -> None:
    """PLAN-38 and the grid (PLAN-01) through the hub: the second Spara made against the same
    revision is refused with 412, and the first one stands."""
    seen = revision(planned)
    draft = planning.Draft.model_validate(planned.get(f"{API}/meets/{MEET}").json())
    assert draft.package is not None
    train = draft.package.trains[0]
    call = train.calls[0]
    first = save(
        planned,
        {"call": call.id, "field": "track", "value": None},
        {"train": train.id, "field": "note", "value": "Ånglok"},
        at=seen,
    )
    assert first.status_code == 200, first.text
    assert planning.Draft.model_validate(first.json()).revision == seen + 1
    second = save(planned, {"train": train.id, "field": "number", "value": "9"}, at=seen)
    assert second.status_code == 412
    assert "Någon annan har sparat utkastet" in second.json()["detail"]
    now = planning.Draft.model_validate(planned.get(f"{API}/meets/{MEET}").json())
    assert now.package is not None
    after = next(t for t in now.package.trains if t.id == train.id)
    assert (after.number, after.note, after.calls[0].track) == (train.number, "Ånglok", None)


def test_a_source_waits_until_it_is_laid_in(hub: TestClient) -> None:
    hub.post(API + "/meets", json={"name": "Värnamo Moduldagar"})
    preview = planning.ImportPreview.model_validate(upload(hub).json())
    assert preview.first and preview.report.level == 4
    assert (preview.trains.added, preview.places.added, preview.sections.added) == (228, 31, 17)
    assert preview.lines.added == 9, "the graph's lines from the plan"
    draft = planning.Draft.model_validate(hub.get(f"{API}/meets/{MEET}").json())
    assert draft.package is None, "nothing changes before Lägg in i utkastet"
    wrong = hub.post(f"{API}/meets/{MEET}/sources/u-other/apply", json=preview.review.model_dump())
    assert wrong.status_code == 409
    hub.post(
        f"{API}/meets/{MEET}/sources/{preview.source.id}/apply", json=preview.review.model_dump()
    )
    assert save(hub, {"place": "p2", "phone": "241"}).status_code == 200
    # The same file again changes nothing, and the planner's change stays.
    again = planning.ImportPreview.model_validate(upload(hub).json())
    assert not again.first and again.kept == 1
    assert (again.trains, again.places, again.times, again.tracks) == (
        planning.Difference(),
        planning.Difference(),
        0,
        0,
    )
    path = f"{API}/meets/{MEET}/sources/{preview.source.id}/apply"
    assert hub.post(path, json=preview.review.model_dump()).status_code == 412
    gone = hub.post(path, json=again.review.model_dump())
    assert gone.status_code == 200
    assert hub.post(path, json=again.review.model_dump()).status_code == 412
    assert hub.get(f"{API}/meets/{MEET}").json() == gone.json()


def test_only_the_draft_and_file_in_the_preview_can_be_applied(
    planned: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path = f"{API}/meets/{MEET}"
    newer = gzip.decompress(VARNAMO) + b"\n"
    old = upload(planned, newer, "Ny.json").raise_for_status().json()
    apply = path + "/sources/" + old["source"]["id"] + "/apply"
    assert old["review"]["revision"] == 1
    assert planned.post(apply).status_code == 422
    assert planned.post(apply, json={"revision": 1}).status_code == 422
    assert planned.post(apply, json={**old["review"], "revision": True}).status_code == 422
    updated = save(planned, {"place": "p2", "phone": "317"}).raise_for_status().json()
    assert planned.post(apply, json=old["review"]).status_code == 412
    assert planned.get(path).json() == updated
    fresh = upload(planned, newer, "Nytt namn.json").raise_for_status().json()
    assert fresh["review"]["revision"] == updated["revision"]
    assert fresh["source"]["id"] == old["source"]["id"]
    assert planned.post(apply, json=old["review"]).status_code == 412
    assert planned.post(apply, json={**fresh["review"], "fingerprint": "0" * 64}).status_code == 409
    assert planned.get(path).json() == updated

    # A slow import using the old questions must not replace the new comparison.
    read = planning_json.read

    def delayed(*args: Any, **kwargs: Any) -> Any:
        found = read(*args, **kwargs)
        assert save(planned, {"place": "p2", "phone": "318"}).is_success
        return found

    with monkeypatch.context() as change:
        change.setattr(planning_json, "read", delayed)
        assert upload(planned).status_code == 412
    assert planned.post(apply, json=fresh["review"]).status_code == 412
    checked = upload(planned, newer, "Granskad.json").raise_for_status().json()
    applied = planned.post(apply, json=checked["review"]).raise_for_status().json()
    assert applied["revision"] == checked["review"]["revision"] + 1
    assert next(p["phone"] for p in applied["package"]["places"] if p["id"] == "p2") == "318"
    assert any(s["filename"] == "Granskad.json" for s in applied["sources"])
    # Another planner has just applied the same review (or a reply got lost).
    # No preview remains, but the caller must still see the new draft.
    assert planned.post(apply, json=checked["review"]).status_code == 412
    assert planned.get(path).json() == applied


def test_a_version_note_is_for_this_planner_and_the_running_meets_dispatchers(
    planned: TestClient,
) -> None:
    """#441. Neither a participant nor an old session gets the message for traffic control."""
    from hub.tests.test_engangskod import give, let_in

    path = f"{API}/meets/{MEET}/versions"
    old = revision(planned)
    message = "Möt tåg 41 i Västby. <b>Flytta mötet</b>"
    assert planned.post(path, json={"revision": old, "change_note": "a" * 501}).status_code == 422
    assert save(planned, {"place": "p2", "phone": "241"}).status_code == 200
    assert planned.post(path, json={"revision": old, "change_note": message}).status_code == 412
    assert planned.get(path).json() == []
    result = planned.post(path, json={"revision": revision(planned), "change_note": f" {message} "})
    receipt = {"author": "Administratör", "hub_name": "Hubben", "change_note": message}
    assert result.status_code == 201 and result.json()["publication"] == receipt
    # Changing the message alone cannot make or amend a version.
    assert (
        planned.post(path, json={"revision": revision(planned), "change_note": "ny"}).status_code
        == 409
    )
    assert planned.get(path).json()[0]["publication"] == receipt
    guest = TestClient(planned.app)
    for url in (API + "/meets", path, path + "/1", path + "/1/comparison"):
        answer = guest.get(url)
        assert answer.status_code == 200 and "change_note" not in answer.text
        assert message not in answer.text and "Administratör" not in answer.text
    assert guest.get(path + "/2/comparison").status_code == 404
    assert start_meet(planned, meet=MEET).status_code == 201
    assert message not in guest.get(DRIFT + "/now").text
    assert message not in guest.get(DRIFT + "/package").text
    dispatcher = let_in(planned.app, give(planned).code)
    assert dispatcher.get(path).json()[0]["publication"] == receipt
    assert dispatcher.get(path).headers["cache-control"] == "no-store"
    person = planned.get(DRIFT + "/let-in").json()[0]["person"]
    assert planned.post(DRIFT + f"/let-in/{person}/remove").status_code == 204
    assert "publication" not in dispatcher.get(path).text
    assert save(planned, {"place": "p2", "phone": "242"}).status_code == 200
    assert (
        planned.post(path, json={"revision": revision(planned), "change_note": "  "}).status_code
        == 201
    )
    assert planned.post(path + "/1/withdraw").status_code == 200
    first, second = planned.get(path).json()
    assert first["publication"] == receipt
    assert second["publication"] == {"author": "Administratör", "hub_name": "Hubben"}


def test_comparing_with_the_running_version_after_a_new_publication(planned: TestClient) -> None:
    take_time_correction(planned)
    path = f"{API}/meets/{MEET}/versions"
    first = planned.get(path).json()[0]
    assert publish_draft(planned).status_code == 201
    assert save(planned, {"place": "p2", "phone": "241"}).status_code == 200
    result = planned.get(path + "/1/comparison")
    assert result.headers["cache-control"] == "no-store"
    changes = planning.VersionComparison.model_validate(result.json())
    assert changes.number == 1 and changes.checksum == first["checksum"]
    assert changes.meet == MEET and changes.revision == revision(planned)
    assert changes.times > 0 and changes.tracks == 0
    assert not (changes.added_trains or changes.removed_trains or changes.other_trains)
    assert len(changes.phones) == 1 and changes.places.changed == 0
    assert changes.other == []
    assert planned.get(path + "/2/comparison").json()["times"] == 0
    assert planned.post(path + "/1/withdraw").status_code == 200
    assert planned.get(path + "/1/comparison").json() == result.json()


def test_the_check_and_publishing(planned: TestClient) -> None:
    check = planning.Check.model_validate(planned.get(f"{API}/meets/{MEET}/check").json())
    codes = {f.code for f in check.findings}
    assert codes == {"no_section", "track_conflict", "close_following", "unused_places"}
    assert (check.blocking, check.double_track) == ([], []), "Värnamo meets cleanly on the line"
    published = publish_draft(planned)
    assert published.status_code == 201, published.text
    version = planning.Version.model_validate(published.json())
    assert (version.number, version.conflicts, version.observations) == (1, 3, 7)
    again = publish_draft(planned)
    assert again.status_code == 409 and "samma som version 1" in again.json()["detail"]
    package = MeetPackage.model_validate(planned.get(f"{API}/meets/{MEET}/versions/1").json())
    assert package.meet.id == MEET and len(package.findings) == 10
    assert planned.get(f"{API}/meets/{MEET}/versions/2").status_code == 404


def test_the_reasonableness_check_with_låt_stå_and_ta_tillbaka(planned: TestClient) -> None:
    """PLAN-36 through the hub: Värnamo's long stops, one let stand and taken back."""
    check = planning.Check.model_validate(planned.get(f"{API}/meets/{MEET}/check").json())
    assert {d.kind for d in check.deviations} == {"long_dwell"} and len(check.deviations) == 9
    first = check.deviations[0]
    assert first.message.startswith("Tåg 5661 står 1 h i Steinsnes")
    path = f"{API}/meets/{MEET}/deviations/{first.id}"
    body = {"revision": check.revision, "fingerprint": first.fingerprint}
    assert TestClient(planned.app).post(path + "/let-stand", json=body).status_code == 401
    assert planned.post(path + "/let-stand", json=body).status_code == 200
    after = planning.Check.model_validate(planned.get(f"{API}/meets/{MEET}/check").json())
    assert [d.let_stand for d in after.deviations].count(True) == 1
    take = {**body, "revision": after.revision}
    assert planned.post(path + "/take-back", json=take).status_code == 200
    assert planned.post(path + "/take-back", json=take).status_code == 412
    assert (
        planned.post(path + "/take-back", json={**take, "revision": revision(planned)}).status_code
        == 409
    )
    published = planning.Version.model_validate(publish_draft(planned).json())
    assert published.observations == 7, "advice, not in the version"


def test_the_exports_of_the_draft_and_of_a_version(planned: TestClient) -> None:
    """Exportera (PLAN-07): anyone who may look gets the timetable; the sources need the
    administrator."""
    anonymous = TestClient(planned.app)
    path = f"{API}/meets/{MEET}/export"
    pages = anonymous.get(path + "/stationstidtabeller")
    assert pages.status_code == 200
    assert pages.headers["content-type"] == "text/html; charset=utf-8"
    assert pages.headers["content-disposition"] == (
        'attachment; filename="varnamo-moduldagar-utkast-stationstidtabeller.html"'
    )
    assert "<title>Värnamo Moduldagar · Stationstidtabeller</title>" in pages.text
    assert "<h2>Steinsnes</h2>" in pages.text
    timetable = anonymous.get(path + "/tidtabell")
    assert timetable.content.decode("utf-8-sig").startswith("Tåg;Tågslag;Bolag;Dagar")
    assert timetable.content.count(b"\r\n") == 1 + 1366
    duties = anonymous.get(path + "/koruppdrag")
    assert duties.content.decode("utf-8-sig").startswith("Köruppdrag;Del;Tåg")
    papers = anonymous.get(path + "/koruppdrag-pdf")
    assert papers.status_code == 200
    assert papers.headers["content-type"] == "application/zip"
    assert "utkast-koruppdrag.zip" in papers.headers["content-disposition"]
    assert papers.headers["cache-control"] == "no-store"
    with zipfile.ZipFile(io.BytesIO(papers.content)) as archive:
        assert len(set(archive.namelist())) == 141
        assert all(name.endswith(".pdf") for name in archive.namelist())
        assert all(archive.read(name).startswith(b"%PDF-") for name in archive.namelist())
    assert publish_draft(planned).status_code == 201
    version = anonymous.get(path + "/paket", params={"version": 1})
    assert "v1-paket.json" in version.headers["content-disposition"]
    assert MeetPackage.model_validate_json(version.content).meet.id == MEET
    assert anonymous.get(path + "/paket", params={"version": 9}).status_code == 404
    assert anonymous.get(path + "/koruppdrag-pdf", params={"version": 9}).status_code == 404
    published = anonymous.get(path + "/koruppdrag-pdf", params={"version": 1})
    assert published.status_code == 200
    assert "v1-koruppdrag.zip" in published.headers["content-disposition"]
    with zipfile.ZipFile(io.BytesIO(published.content)) as archive:
        assert len(set(archive.namelist())) == 141
        assert b"Version 1" in archive.read(archive.namelist()[0])
    assert anonymous.get(path + "/underlag").status_code == 401
    sources = planned.get(path + "/underlag")
    assert sources.headers["content-type"] == "application/zip"
    with zipfile.ZipFile(io.BytesIO(sources.content)) as archive:
        assert archive.namelist() == ["Värnamo.json.gz"]
        assert archive.read("Värnamo.json.gz") == VARNAMO
    assert anonymous.get(path + "/allt").status_code == 422


def test_station_lists_alone_build_the_draft(hub: TestClient) -> None:
    """4c1 (IMPORT-17, IMPORT-33): without the planning file the lists build the draft, with
    places, kinds and sections derived and marked osäkra. The planning file added afterwards
    takes over the draft, and the lists become its check, a verdict each."""
    hub.post(API + "/meets", json={"name": "Värnamo Moduldagar"})
    lists = station_lists_zip("Mkd", "Lek", "Gdö")
    early = upload(hub, data=lists, name="Station dispatch lists.zip")
    assert early.status_code == 201, early.text
    seen = planning.ImportPreview.model_validate(early.json())
    assert seen.first and seen.report.level == 1 and not seen.report.verdicts
    applied = hub.post(
        f"{API}/meets/{MEET}/sources/{seen.source.id}/apply", json=seen.review.model_dump()
    )
    draft = planning.Draft.model_validate(applied.json())
    assert draft.package is not None and len(draft.package.trains) > 50
    no_duties = hub.get(f"{API}/meets/{MEET}/export/koruppdrag-pdf")
    assert no_duties.status_code == 409 and "inga köruppdrag" in no_duties.json()["detail"]
    assert {p.code for p in draft.package.places} >= {"Mkd", "Lek", "Gdö"}
    facts = {f.ref: f for f in draft.facts}
    section = draft.package.sections[0]
    assert facts[f"section:{section.id}"].certainty == planning.Certainty.UNSURE
    assert facts["place:l-lek.kind"].certainty == planning.Certainty.UNSURE
    plan = planning.ImportPreview.model_validate(upload(hub).json())
    assert [v.document for v in plan.report.verdicts] == [
        "Gdö Gårdsjö.odt",
        "Lek Lekby.odt",
        "Mkd Munkerød.odt",
    ], "the lists already added are judged against the planning file"
    assert all(not v.differences for v in plan.report.verdicts)
    after = planning.Draft.model_validate(
        hub.post(
            f"{API}/meets/{MEET}/sources/{plan.source.id}/apply", json=plan.review.model_dump()
        ).json()
    )
    assert after.package is not None and len(after.package.trains) == 228
    assert {s.kind for s in after.sources} == {
        planning.SourceKind.PLANNING_JSON,
        planning.SourceKind.STATION_LISTS,
    }
    assert after.report is not None and after.report.level == 4 and after.report.verdicts


def test_station_lists_are_judged_against_the_plan(hub: TestClient) -> None:
    """4c1 (IMPORT-27, IMPORT-33): with the planning file in the draft, the station lists get a
    verdict each; the draft does not change."""
    hub.post(API + "/meets", json={"name": "Värnamo Moduldagar"})
    preview = planning.ImportPreview.model_validate(upload(hub).json())
    hub.post(
        f"{API}/meets/{MEET}/sources/{preview.source.id}/apply", json=preview.review.model_dump()
    )
    before = planning.Draft.model_validate(hub.get(f"{API}/meets/{MEET}").json())
    checked = upload(hub, data=station_lists_zip(), name="Station dispatch lists.zip")
    assert checked.status_code == 201, checked.text
    seen = planning.ImportPreview.model_validate(checked.json())
    assert seen.source.kind == planning.SourceKind.STATION_LISTS
    assert (seen.trains.added, seen.trains.removed, seen.times, seen.tracks) == (0, 0, 0, 0)
    assert [(v.document, v.differences) for v in seen.report.verdicts] == [("Lek Lekby.odt", [])]
    applied = hub.post(
        f"{API}/meets/{MEET}/sources/{seen.source.id}/apply", json=seen.review.model_dump()
    )
    assert applied.status_code == 200, applied.text
    after = planning.Draft.model_validate(applied.json())
    assert after.package == before.package, "the plan stays as it was"
    assert {s.kind for s in after.sources} == {
        planning.SourceKind.PLANNING_JSON,
        planning.SourceKind.STATION_LISTS,
    }
    assert after.report is not None and after.report.verdicts[0].agreeing > 20


def test_the_track_picture_builds_on_the_lists(hub: TestClient) -> None:
    """4c1, level 2 (I4): the picture after the lists derives the draft again, with the places
    in between, the sections it shows and double track, and the map in Bana. Before the lists
    it waits for them; beside the planning file it is kept as a source."""
    hub.post(API + "/meets", json={"name": "Värnamo Moduldagar"})
    picture = picture_pdf(varnamo_plan())
    early = upload(hub, data=picture, name="Banan.pdf")
    assert early.status_code == 422 and "stationslistorna först" in early.json()["detail"]
    lists = planning.ImportPreview.model_validate(
        upload(hub, data=station_lists_zip("Mkd", "Lek", "Gdö", "R"), name="lists.zip").json()
    )
    hub.post(f"{API}/meets/{MEET}/sources/{lists.source.id}/apply", json=lists.review.model_dump())
    seen = planning.ImportPreview.model_validate(upload(hub, data=picture, name="Banan.pdf").json())
    assert seen.source.pages_read == 2
    assert seen.source.kind == planning.SourceKind.TRACK_PICTURE and seen.report.level == 2
    assert seen.report.source == seen.source.id and not seen.first
    draft = planning.Draft.model_validate(
        hub.post(
            f"{API}/meets/{MEET}/sources/{seen.source.id}/apply", json=seen.review.model_dump()
        ).json()
    )
    assert draft.package is not None
    codes = {p.id: p.code for p in draft.package.places}
    gdo_r = next(
        s for s in draft.package.sections if {codes[s.place_a], codes[s.place_b]} == {"Gdö", "R"}
    )
    way = [codes[gdo_r.place_a], *(codes[p.to_place] for p in gdo_r.parts)]
    assert way in (["Gdö", "Tby", "R"], ["R", "Tby", "Gdö"])
    assert gdo_r.tracks == "double"
    facts = {f.ref: f for f in draft.facts}
    assert facts[f"section:{gdo_r.id}"].certainty == planning.Certainty.SURE
    assert {s.kind for s in draft.sources} == {
        planning.SourceKind.STATION_LISTS,
        planning.SourceKind.TRACK_PICTURE,
    }
    drawn = {codes[p] for p in draft.package.display.reference_layout}
    assert drawn >= {"Mkd", "Lek", "Gdö", "R", "Tby", "Sbg", "Nlu"}
    assert "Spiten" not in drawn, "Spn or Ste: no guess"
    assert any(
        "flera signaturer som kan vara Spiten (Spn eller Ste)" in n for n in seen.report.notes
    )
    again = planning.ImportPreview.model_validate(
        upload(hub, data=station_lists_zip("Mkd", "Lek", "Gdö", "R", "Nlu"), name="l2.zip").json()
    )
    assert again.report.level == 2, "new lists are read with the picture already added"
    plan = planning.ImportPreview.model_validate(upload(hub).json())
    hub.post(f"{API}/meets/{MEET}/sources/{plan.source.id}/apply", json=plan.review.model_dump())
    kept = planning.ImportPreview.model_validate(upload(hub, data=picture, name="B2.pdf").json())
    assert kept.report.notes == ["Planeringsfilen har redan banan; banbilden sparas som underlag."]
    after = planning.Draft.model_validate(
        hub.post(
            f"{API}/meets/{MEET}/sources/{kept.source.id}/apply", json=kept.review.model_dump()
        ).json()
    )
    assert after.package is not None and len(after.package.trains) == 228
    assert after.report is not None and after.report.verdicts, "the lists' verdicts stay"


def test_the_derived_is_confirmed_in_bana(hub: TestClient) -> None:
    """IMPORT-04, PLAN-02: the planner confirms a derived section or place type, or all at
    once; a confirmed fact stays confirmed when the lists are read again. Bana gets the track
    picture to draw under the map."""
    hub.post(API + "/meets", json={"name": "Värnamo Moduldagar"})
    assert hub.get(f"{API}/meets/{MEET}/picture").status_code == 404
    lists = station_lists_zip("Mkd", "Lek", "Gdö", "R")
    for data, name in ((lists, "lists.zip"), (picture_pdf(varnamo_plan()), "Banan.pdf")):
        seen = planning.ImportPreview.model_validate(upload(hub, data=data, name=name).json())
        hub.post(
            f"{API}/meets/{MEET}/sources/{seen.source.id}/apply", json=seen.review.model_dump()
        )
    picture = planning.TrackPicture.model_validate(hub.get(f"{API}/meets/{MEET}/picture").json())
    assert len(picture.points) == 31 and len(picture.links) == 30
    assert planning.PictureLink(a="Gdö", b="Tby", double=True) in picture.links
    draft = planning.Draft.model_validate(hub.get(f"{API}/meets/{MEET}").json())
    assert draft.package is not None
    assert draft.package.display.reference_layout["l-gdo"] == picture.points["Gdö"]
    unsure = [f.ref for f in draft.facts if f.certainty == planning.Certainty.UNSURE]
    kind = "place:l-lek.kind"
    assert kind in unsure
    one = save(hub, {"confirm": kind})
    assert one.status_code == 200, one.text
    facts = {f.ref: f for f in planning.Draft.model_validate(one.json()).facts}
    assert facts[kind].certainty == planning.Certainty.CONFIRMED
    assert [o.source for o in facts[kind].origins][-1] == planning.PLANNER
    assert len(facts[kind].origins) >= 2, "where it came from is kept"
    assert save(hub, {"confirm": "place:nowhere"}).status_code == 409
    every = save(hub, *({"confirm": ref} for ref in unsure if ref != kind))
    assert every.status_code == 200, every.text
    after = planning.Draft.model_validate(every.json())
    assert not [f for f in after.facts if f.certainty == planning.Certainty.UNSURE]
    again = planning.ImportPreview.model_validate(upload(hub, data=lists, name="l.zip").json())
    read = planning.Draft.model_validate(
        hub.post(
            f"{API}/meets/{MEET}/sources/{again.source.id}/apply", json=again.review.model_dump()
        ).json()
    )
    facts = {f.ref: f for f in read.facts}
    assert facts[kind].certainty == planning.Certainty.CONFIRMED, "kept over a new import"


def transcription_headers(
    hub: TestClient, name: str, data: bytes, kind: str | None
) -> dict[str, str]:
    headers = {"Content-Type": "application/octet-stream"}
    if kind:
        offer = hub.post(
            f"{API}/meets/{MEET}/sources",
            params={"name": name, "quote_for": kind},
            headers=headers,
            content=data,
        )
        assert offer.status_code == 202
        headers["X-TrainMeet-Quote"] = offer.headers["X-TrainMeet-Quote"]
    return headers


def test_a_scanned_list_is_written_down_by_the_hubs_own_ai(hub: TestClient) -> None:
    """4c2 (IMPORT-05, IMPORT-15): a photo of a list first says how many pages it has to write
    down; nothing goes to the AI before Skriv av. Without own AI the hub says where to connect
    it. Written down once, the same page is never sent again."""
    import hashlib

    from integrationer.ai import drawn
    from integrationer.tests.fake_ai import KEY, FakeAi, serving
    from integrationer.tests.test_scanned import transcript

    hub.post(API + "/meets", json={"name": "Värnamo Moduldagar"})
    photo = drawn("1234")  # four digits: never the hub's own probe, which draws three

    def send(transcribe: bool) -> Any:
        return hub.post(
            f"{API}/meets/{MEET}/sources",
            params={"name": "Lekby.png", **({"transcribe": "lists"} if transcribe else {})},
            content=photo,
            headers=transcription_headers(hub, "Lekby.png", photo, "lists" if transcribe else None),
        )

    asked = send(False)
    assert asked.status_code == 202, asked.text
    priced = planning.AiPages.model_validate(asked.json())
    assert priced.model_copy(update={"tokens": 0}) == planning.AiPages(
        filename="Lekby.png", pages=1, saved=0, model=None
    )
    assert priced.tokens > 0, "the price before the AI starts (IMPORT-05)"
    refused = send(True)
    assert refused.status_code == 422 and "Den här hubben → AI" in refused.json()["detail"]
    said = transcript(varnamo_plan(), "Lek", "Lek Lekby")
    fake = FakeAi(answers={hashlib.sha256(photo).hexdigest(): said})
    with serving(fake):
        given = {"format": "chat", "address": fake.address, "model": "en-modell", "key": KEY}
        assert hub.post("/api/hub/ai", json=given).status_code == 200
        previous = transcription_headers(hub, "Lekby.png", photo, "lists")
        assert hub.post("/api/hub/ai", json=given).status_code == 200
        before = len(fake.asked)
        for headers in (previous, {"Content-Type": "application/octet-stream"}):
            stale = hub.post(
                f"{API}/meets/{MEET}/sources",
                params={"name": "Lekby.png", "transcribe": "lists"},
                headers=headers,
                content=photo,
            )
            assert stale.status_code == 202 and len(fake.asked) == before
        written = send(True)
        assert written.status_code == 201, written.text
        seen = planning.ImportPreview.model_validate(written.json())
        assert seen.source.pages_read == 1
        assert seen.source.kind == planning.SourceKind.STATION_LISTS
        assert seen.report.trains > 20 and "som AI har skrivit av" in seen.report.notes[0]
        assert len(fake.asked) == before + 1
        assert planning.AiPages.model_validate(send(False).json()).saved == 1
        again = send(True)
        assert again.status_code == 201 and len(fake.asked) == before + 1, "kept, not asked again"
        assert again.json()["report"] == written.json()["report"], "the same page, the same result"
        assert (
            hub.post(
                f"{API}/meets/{MEET}/sources/{seen.source.id}/apply", json=seen.review.model_dump()
            ).status_code
            == 409
        )
        seen = planning.ImportPreview.model_validate(again.json())
    applied = hub.post(
        f"{API}/meets/{MEET}/sources/{seen.source.id}/apply", json=seen.review.model_dump()
    )
    draft = planning.Draft.model_validate(applied.json())
    assert draft.package is not None
    facts = {f.ref: f for f in draft.facts}
    assert facts[f"train:{draft.package.trains[0].id}"].certainty == planning.Certainty.UNSURE
    picture = upload(hub, data=picture_pdf(varnamo_plan()), name="Banan.pdf")
    assert picture.status_code == 201, "the saved transcription is read again, without AI"


def test_a_photo_of_the_track_is_written_down_as_the_picture(hub: TestClient) -> None:
    """4c2 (IMPORT-17): a photo of the track, written down by the hub's own AI as the track
    picture, builds on the lists as Tellurian's PDF does, and is the background in Bana."""
    import hashlib

    from integrationer.ai import drawn
    from integrationer.tests.fake_ai import KEY, FakeAi, serving
    from integrationer.tests.test_track_picture import photo_transcript

    hub.post(API + "/meets", json={"name": "Värnamo Moduldagar"})
    lists = planning.ImportPreview.model_validate(
        upload(hub, data=station_lists_zip("Mkd", "Lek", "Gdö", "R"), name="lists.zip").json()
    )
    hub.post(f"{API}/meets/{MEET}/sources/{lists.source.id}/apply", json=lists.review.model_dump())
    photo = drawn("777", 20)

    def send(kind: str | None) -> Any:
        return hub.post(
            f"{API}/meets/{MEET}/sources",
            params={"name": "Banan.png", **({"transcribe": kind} if kind else {})},
            content=photo,
            headers=transcription_headers(hub, "Banan.png", photo, kind),
        )

    assert send(None).status_code == 202
    fake = FakeAi(answers={hashlib.sha256(photo).hexdigest(): photo_transcript(varnamo_plan())})
    with serving(fake):
        given = {"format": "claude", "address": fake.address, "model": "m", "key": KEY}
        assert hub.post("/api/hub/ai", json=given).status_code == 200
        written = send("picture")
        assert written.status_code == 201, written.text
    seen = planning.ImportPreview.model_validate(written.json())
    assert seen.source.pages_read == 1
    assert seen.source.kind == planning.SourceKind.TRACK_PICTURE and seen.report.level == 2
    draft = planning.Draft.model_validate(
        hub.post(
            f"{API}/meets/{MEET}/sources/{seen.source.id}/apply", json=seen.review.model_dump()
        ).json()
    )
    assert draft.package is not None
    codes = {p.id: p.code for p in draft.package.places}
    gdo_r = next(
        s for s in draft.package.sections if {codes[s.place_a], codes[s.place_b]} == {"Gdö", "R"}
    )
    assert gdo_r.tracks == "double" and len(gdo_r.parts) == 2, "Tjärby from the photo"
    picture = planning.TrackPicture.model_validate(hub.get(f"{API}/meets/{MEET}/picture").json())
    assert picture.photo == MapPoint(x=800.0, y=430.8), "260 × 140 pixels, 800 units wide"
    assert len(picture.points) == 31
    url = f"{API}/meets/{MEET}/picture/photo"
    assert hub.get(url, params={"source": "another"}).status_code == 412
    assert hub.get(url, params={"source": picture.source}).content == photo
    shown = hub.get(url)
    assert shown.status_code == 200 and shown.content == photo
    assert shown.headers["content-type"] == "image/png"


def test_the_graph_as_a_picture_gives_the_lines(hub: TestClient) -> None:
    """4c2, level 3: the graph written down by the hub's own AI gives the lines in Graf and
    confirms the sections; it waits for the lists, and is read again without AI."""
    import hashlib

    from integrationer.ai import drawn
    from integrationer.tests.fake_ai import KEY, FakeAi, serving
    from integrationer.tests.test_graph_picture import graph_transcript

    hub.post(API + "/meets", json={"name": "Värnamo Moduldagar"})
    graph = drawn("333", 16)

    def send(name: str = "Grafen.png") -> Any:
        return hub.post(
            f"{API}/meets/{MEET}/sources",
            params={"name": name, "transcribe": "graph"},
            content=graph,
            headers=transcription_headers(hub, name, graph, "graph"),
        )

    fake = FakeAi(answers={hashlib.sha256(graph).hexdigest(): graph_transcript(varnamo_plan())})
    with serving(fake):
        given = {"format": "chat", "address": fake.address, "model": "m", "key": KEY}
        assert hub.post("/api/hub/ai", json=given).status_code == 200
        early = send()
        assert early.status_code == 422 and "stationslistorna först" in early.json()["detail"]
        lists = planning.ImportPreview.model_validate(
            upload(hub, data=station_lists_zip("Mkd", "Lek", "Gdö", "R"), name="l.zip").json()
        )
        hub.post(
            f"{API}/meets/{MEET}/sources/{lists.source.id}/apply", json=lists.review.model_dump()
        )
        asked = len(fake.asked)
        seen = planning.ImportPreview.model_validate(send().json())
        assert len(fake.asked) == asked, "the graph's page was written down already"
    assert seen.source.pages_read == 1
    assert seen.source.kind == planning.SourceKind.GRAPH_PICTURE and seen.report.level == 3
    draft = planning.Draft.model_validate(
        hub.post(
            f"{API}/meets/{MEET}/sources/{seen.source.id}/apply", json=seen.review.model_dump()
        ).json()
    )
    assert draft.package is not None and draft.package.display.graph_pages
    again = planning.ImportPreview.model_validate(
        upload(hub, data=station_lists_zip("Mkd", "Lek", "Gdö", "R", "Nlu"), name="l2.zip").json()
    )
    assert again.report.level == 3, "new lists are read with the saved graph"


def test_station_lists_as_pdf(hub: TestClient) -> None:
    """The planning program's lists as PDF: read from the text layer, and the draft built from
    them as from ODT. A PDF that is neither lists nor a track picture is refused."""
    hub.post(API + "/meets", json={"name": "Värnamo Moduldagar"})
    data = lists_pdf(varnamo_plan(), {"Mkd": "Mkd Munkerød", "Lek": "Lek Lekby"})
    seen = upload(hub, data=data, name="Stationslistor.pdf")
    assert seen.status_code == 201, seen.text
    preview = planning.ImportPreview.model_validate(seen.json())
    assert preview.source.kind == planning.SourceKind.STATION_LISTS and preview.report.trains > 30
    # Four pages for Munkerød and two for Lekby, including the continuation sheets.
    assert preview.source.pages_read == 6
    response = hub.post(
        f"{API}/meets/{MEET}/sources/{preview.source.id}/apply", json=preview.review.model_dump()
    )
    draft = planning.Draft.model_validate(response.json())
    assert [file.pages_read for file in draft.sources] == [6]
    assert hub.get(f"{API}/meets/{MEET}").json()["sources"][0]["pages_read"] == 6
    other = upload(hub, data=b"%PDF-1.4\n", name="x.pdf")
    assert other.status_code == 422 and "PDF:en gick inte att läsa" in other.json()["detail"]


def varnamo_plan() -> MeetPackage:
    meet = Meet(id=MEET, name="Värnamo", country="se", timezone="Europe/Stockholm")
    given = planning.Source(
        id="u-x", kind=planning.SourceKind.PLANNING_JSON, filename="v", size=1,
        sha256="a" * 64, level=4, added=datetime(2026, 11, 16, tzinfo=UTC),
    )  # fmt: skip
    return planning_json.read(VARNAMO, meet=meet, source=given).package


def station_lists_zip(*codes: str) -> bytes:
    """Lists made from the planning file, in the planning program's format: Lekby's alone, or
    the places with the given signatures."""
    meet = Meet(id=MEET, name="Värnamo", country="se", timezone="Europe/Stockholm")
    kind = planning.SourceKind.PLANNING_JSON
    given = planning.Source(
        id="u-x", kind=kind, filename="v", size=1, sha256="a" * 64, level=4,
        added=datetime(2026, 11, 16, tzinfo=UTC),
    )  # fmt: skip
    plan = planning_json.read(VARNAMO, meet=meet, source=given).package
    names = {p.code: p.name for p in plan.places}
    return lists_zip(
        {f"{code} {names[code]}.odt": odt(rows_for(plan, code)) for code in codes or ("Lek",)}
    )


def later_by(clock: str, minutes: int) -> str:
    total = int(clock[:2]) * 60 + int(clock[3:]) + minutes
    return f"{total // 60 % 24:02d}:{total % 60:02d}"


def test_a_meeting_on_single_track_and_the_double_track_question(planned: TestClient) -> None:
    """PLAN-35 through the hub: train 538 two minutes later in the grid meets two trains on the
    single track Nättelund–Mohult. Värnamo asks if it is double track; Nej keeps the question
    away, and a Struktur error stops publishing."""
    draft = planning.Draft.model_validate(planned.get(f"{API}/meets/{MEET}").json())
    assert draft.package is not None
    train = next(t for t in draft.package.trains if t.id == "t185")
    later = [
        {
            "call": call.id,
            "field": field,
            "value": later_by(t, 2),
        }
        for call in train.calls
        for field, t in (("arrival", call.arrival), ("departure", call.departure))
        if t is not None
    ]
    assert save(planned, *later).status_code == 200
    check = planning.Check.model_validate(planned.get(f"{API}/meets/{MEET}/check").json())
    conflicts = [f for f in check.findings if f.code == "single_track_conflict"]
    assert len(conflicts) == 2 and all(
        "Nättelund–Mohult (enkelspår)" in f.message for f in conflicts
    )
    [question] = check.double_track
    assert question.message.startswith("Är det dubbelspår på Nättelund–Mohult?")
    path = f"{API}/meets/{MEET}/double-track/{question.section}"
    answer = {"revision": check.revision, "double": False, "fingerprint": question.fingerprint}
    assert TestClient(planned.app).post(path, json=answer).status_code == 401
    assert planned.post(path, json=answer).status_code == 200
    after = planning.Check.model_validate(planned.get(f"{API}/meets/{MEET}/check").json())
    assert after.double_track == [] and len(after.findings) == len(check.findings)
    assert planned.post(path, json=answer).status_code == 412
    assert planned.post(path, json={**answer, "revision": after.revision}).status_code == 409, (
        "no longer asked"
    )


def run_varnamo(hub: TestClient) -> drift.Now:
    assert publish_draft(hub).status_code == 201
    started = start_meet(hub, meet=MEET)
    assert started.status_code == 201, started.text
    response = hub.get(DRIFT + "/now")
    return drift.Now.model_validate(response.json())


@pytest.mark.parametrize(
    ("number", "departure", "origin", "destination"),
    [("3134", "07:05", "p5", "p12"), ("3133", "06:09", "p12", "p5")],
)
def test_a_passing_train_needs_a_second_clearance_at_tjarby(
    hub: TestClient, number: str, departure: str, origin: str, destination: str
) -> None:
    """H84 and F1. Neither train stops at Tjärby, but both must clear there."""
    plan = json.loads(gzip.decompress(VARNAMO))
    sections = plan["Timetable"]["Layout"]["DispatchStretches"]
    sections["$values"] = [s for s in sections["$values"] if s["Id"] not in (5, 9)]
    plan_varnamo(hub, gzip.compress(json.dumps(plan).encode()))
    response = hub.post(
        f"{API}/meets/{MEET}/sections",
        json={
            "revision": revision(hub),
            # Gårdsjö, Tjärby (remote), Hammarlind, Ryr timmer, Elisabeth.
            "places": ["p5", "p6", "p10", "p11", "p12"],
            "tracks": ["double", "single"],
        },
    )
    assert response.status_code == 200, response.text[:200]
    draft = planning.Draft.model_validate(response.json())
    assert draft.package
    train = next(t for t in draft.package.trains if t.number == number)
    assert not next(c for c in train.calls if c.place == "p6").stops
    first, second = draft.added_sections
    assert [part.to_place for part in second.parts] == ["p10", "p11", "p12"]
    if origin == "p12":
        first, second = second, first
    run_varnamo(hub)
    clock = hub.post(DRIFT + "/clock", json={"action": "jump", "time": departure})
    assert clock.status_code == 200, clock.text[:150]

    def journey() -> list[drift.LegNow]:
        legs = drift.Now.model_validate(hub.get(DRIFT + "/now").json()).legs
        return [
            leg for leg in legs if leg.train == train.id and leg.section in (first.id, second.id)
        ]

    assert [(leg.section, leg.from_place, leg.to_place) for leg in journey()] == [
        (first.id, origin, "p6"),
        (second.id, "p6", destination),
    ]
    code = drift.Joining.model_validate(hub.get(DRIFT + "/connect").json()).code
    boxes = []
    for place in (origin, "p6", destination):
        box = Tab(hub, "Box " + place, code)
        reply = hub.post(
            DRIFT + "/clients/assign", json={"client_id": box.client_id, "places": [place]}
        )
        assert reply.status_code == 200, reply.text
        boxes.append(box)
    for index, (sender, receiver) in enumerate(pairwise(boxes)):
        sender.number(number)
        assert number in receiver.frame()["lines"][0]
        case = journey()
        assert case[index].state == "requested"
        assert case[1 - index].state == ("planned" if index == 0 else "arrived")
        receiver.press("#")
        sender.press("#")
        assert journey()[index].state == "on_the_way"
        receiver.press("#")
        assert journey()[index].state == "arrived"
    events = [e for e in hub.get(DRIFT + "/log").json() if e["train"] == train.id]
    assert [(e["kind"], e["place"]) for e in reversed(events)] == [
        ("clearance.requested", origin),
        ("clearance.answered", "p6"),
        ("train.departed", origin),
        ("train.arrived", "p6"),
        ("clearance.requested", "p6"),
        ("clearance.answered", destination),
        ("train.departed", "p6"),
        ("train.arrived", destination),
    ]


def test_drift_runs_the_published_version(planned: TestClient) -> None:
    provbanan = planned.post(DRIFT + "/start", json={"version": 1})
    assert provbanan.status_code == 201
    code = drift.Joining.model_validate(planned.get(DRIFT + "/connect").json()).code
    old_box = Tab(planned, "Box Norrby", code)
    assert start_meet(planned, meet=MEET, version=2).status_code == 409
    seen = run_varnamo(planned)
    assert (seen.meet_id, seen.name, seen.version) == (MEET, "Värnamo Moduldagar", 1)
    assert (seen.clock.time, seen.traffic_day) == ("05:00", "mon")
    assert len(seen.places) == 20, "every place that is not a halt"
    # Byt träff lets the boxes of the meet before go: they join the new one with its code.
    assert planned.get("/api/terminal/frame", headers=old_box.headers).status_code == 401


def test_a_version_for_a_newer_hub_is_not_run(planned: TestClient, tmp_path: Path) -> None:
    """GRUND-18: a package can need a newer hub. This one says so and keeps running the version
    it has; the automation's small corrections pass it by."""
    run_varnamo(planned)
    versions = Versions(tmp_path / "planering.sqlite3")
    package = versions.package(MEET, 1).model_copy(update={"requires_hub": "9.0.0"})
    later = versions.publish(MEET, package.model_dump_json().encode())
    refused = start_meet(planned, meet=MEET, version=later.number)
    assert refused.status_code == 409
    assert refused.json()["detail"] == (
        "Versionen kräver Hubben 9.0.0 eller nyare. Den här hubben är 0.1.0."
    )
    running = planned.app.state.running  # type: ignore[attr-defined]
    assert not running.take_small_corrections()
    assert drift.Now.model_validate(planned.get(DRIFT + "/now").json()).version == 1


def test_two_boxes_run_a_varnamo_train(
    planned: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen = run_varnamo(planned)
    # The meet starts at 05:00: the night's trains stand where the timetable has them, counted
    # as arrived (DRIFT-43), and the first train still to run is taken.
    assert next(item for item in seen.legs if item.train_number == "537").state == "arrived"
    leg = next(item for item in seen.legs if item.state == "planned")
    code = drift.Joining.model_validate(planned.get(DRIFT + "/connect").json()).code
    sender, receiver = Tab(planned, "Box 1", code), Tab(planned, "Box 2", code)
    for box, place in ((sender, leg.from_place), (receiver, leg.to_place)):
        assigned = planned.post(
            DRIFT + "/clients/assign", json={"client_id": box.client_id, "places": [place]}
        )
        assert assigned.status_code == 200, assigned.text
    sender.number(leg.train_number)
    request = receiver.frame()["lines"][0]
    assert f"{leg.train_number}?" in request or f"?{leg.train_number}" in request
    receiver.press("#")  # Klart.
    sender.press("#")  # Avgång.
    # ANK lasts three real seconds, even with a fast model clock. A busy test
    # runner can take longer than that between the key and the next frame.
    arrival = datetime.now(UTC)
    monkeypatch.setattr("drift.store.now_utc", lambda: arrival)
    receiver.press("#")  # Ankomst.
    notice = f"{leg.train_number} ANK"
    assert receiver.frame()["lines"][0].startswith(notice)
    arrival += timedelta(milliseconds=2999)
    assert receiver.frame()["lines"][0].startswith(notice)
    arrival += timedelta(milliseconds=1)
    assert not receiver.frame()["lines"][0].startswith(notice)
    after = drift.Now.model_validate(planned.get(DRIFT + "/now").json())
    done = next(item for item in after.legs if item.leg == leg.leg)
    assert done.state == "arrived"


def test_the_running_meet_survives_a_restart(planned: TestClient, tmp_path: Path) -> None:
    run_varnamo(planned)
    again = new_hub(tmp_path)
    seen = drift.Now.model_validate(again.get(DRIFT + "/now").json())
    assert (seen.meet_id, seen.version) == (MEET, 1)


def test_the_pages_follow_s6_and_the_buttons_need_the_administrator(planned: TestClient) -> None:
    """Planering is Data · Bana · Graf · Versioner (S6), all in apps/planering; what the pages
    show is tested there. The hub gives every address under /planering the app."""
    anonymous = TestClient(planned.app)
    pages = ("/planering", f"/planering/{MEET}", f"/planering/{MEET}/data")
    for path in (
        *pages,
        f"/planering/{MEET}/bana",
        f"/planering/{MEET}/graf",
        f"/planering/{MEET}/versioner",
    ):
        page = anonymous.get(path)
        assert page.status_code == 200 and "Planering" in page.text, path
        assert "script-src 'self'" in page.headers["content-security-policy"], path
    for old in ("/static/planering.js", "/static/bana.js", "/static/graf.js"):
        assert anonymous.get(old).status_code == 404, old  # the old pages are gone
    # A path out of the folder never gives a file: at most the app's own page.
    outside = planned.get("/planering/..%2Fx")
    assert outside.status_code in {200, 404, 422}
    assert outside.status_code != 200 or "Planering" in outside.text


def test_a_run_keeps_its_package_when_the_contracts_gain_a_field(
    planned: TestClient, tmp_path: Path
) -> None:
    """A run belongs to the version as published, so a new contract field with a default (as
    call.exchange in 4a) does not end the meet that runs."""
    run_varnamo(planned)
    plans = Planning(tmp_path / "planering.sqlite3")
    versions = Versions(tmp_path / "planering.sqlite3")
    [version] = versions.versions(MEET)
    running = Running(tmp_path, provbanan.package(), provbanan.package_key(), plans, versions)
    store = running.store
    assert store.package_key == version.checksum
    run_id = store.current()
    widened = MeetPackage.model_validate({**store.package.model_dump(mode="json"), "later": 1})
    assert checksum(widened.model_dump(mode="json")) != version.checksum
    later = PreviewStore(store.path, widened, version=1, package_key=version.checksum, max_runs=64)
    assert later.current() == run_id
    assert provbanan.package_key() == checksum(
        json.loads(
            (Path(__file__).parents[2] / "contracts/examples/provbanan.meet.json").read_text()
        )
    )


def test_a_driftändring_becomes_a_proposal_and_drift_sees_the_answer(planned: TestClient) -> None:
    """Förslag från Drift (4.4, PLAN-03, TRAFIK-16) through the hub: made in Nu, answered in
    Versioner, seen again in Nu. Släppt before an answer, it is withdrawn."""
    seen = run_varnamo(planned)
    first, second, third = [leg.train for leg in seen.legs if leg.state == "planned"][:3]
    for train in (first, second, third):
        made = planned.post(
            DRIFT + "/changes", json={"change": {"kind": "note", "train": train, "text": "Ånglok"}}
        )
        assert made.status_code == 200, made.text
    proposals = planned.get(f"{API}/meets/{MEET}/proposals").json()
    assert [p["status"] for p in proposals] == ["waiting"] * 3
    comparison = f"{API}/meets/{MEET}/versions/1/comparison"
    assert planned.get(comparison).json()["other_trains"] == []
    by_train = {p["change"]["train"]: p["id"] for p in proposals}
    assert (
        TestClient(planned.app)
        .post(
            f"{API}/meets/{MEET}/proposals/{by_train[first]}/take",
            json={"revision": revision(planned)},
        )
        .status_code
        == 401
    )
    taken = planned.post(
        f"{API}/meets/{MEET}/proposals/{by_train[first]}/take", json={"revision": revision(planned)}
    )
    assert taken.status_code == 200, taken.text
    draft = planning.Draft.model_validate(taken.json())
    assert draft.package is not None
    assert next(t.note for t in draft.package.trains if t.id == first) == "Ånglok"
    assert (
        planned.post(
            f"{API}/meets/{MEET}/proposals/{by_train[second]}/reject",
            json={"revision": revision(planned)},
        ).status_code
        == 200
    )
    assert planned.post(DRIFT + f"/changes/{by_train[third]}/drop").status_code == 200
    assert planned.get(comparison).json()["other_trains"] == [
        next(t.number for t in draft.package.trains if t.id == first)
    ]
    answers = {
        c.change_id: c.proposal
        for c in drift.Now.model_validate(planned.get(DRIFT + "/now").json()).changes
    }
    assert answers == {
        by_train[first]: "taken",
        by_train[second]: "rejected",
        by_train[third]: "withdrawn",
    }


def test_the_dispatcher_switches_to_a_new_version_during_the_meet(planned: TestClient) -> None:
    """Versionsbyte (TRAFIK-03, DRIFT-29, H4, H66) through the hub: the change the planner took
    into version 2 falls away at the switch, the one kept stays on top of version 2."""
    seen = run_varnamo(planned)
    noted, cancelled = [leg.train for leg in seen.legs if leg.state == "planned"][:2]
    note = {"change": {"kind": "note", "train": noted, "text": "Ånglok"}}
    note_id = drift.ChangeMade.model_validate(
        planned.post(DRIFT + "/changes", json=note).json()["data"]
    ).change_id
    cancel = {"change": {"kind": "cancel", "train": cancelled}}
    cancel_id = drift.ChangeMade.model_validate(
        planned.post(DRIFT + "/changes", json=cancel).json()["data"]
    ).change_id
    assert (
        planned.post(
            f"{API}/meets/{MEET}/proposals/{note_id}/take", json={"revision": revision(planned)}
        ).status_code
        == 200
    )
    assert publish_draft(planned).status_code == 201
    anonymous = TestClient(planned.app)
    assert anonymous.get(DRIFT + "/switch/2").status_code == 401
    preview = drift.SwitchPreview.model_validate(planned.get(DRIFT + "/switch/2").json())
    assert {c.change_id: c.included for c in preview.changes} == {note_id: True, cancel_id: False}
    assert preview.waits_for == []
    decision = {"version": 2, "revision": preview.revision, "waits_for": preview.waits_for}
    assert anonymous.post(DRIFT + "/switch", json=decision).status_code == 401
    switched = planned.post(DRIFT + "/switch", json=decision)
    assert switched.status_code == 200, switched.text
    assert drift.DriftEvent.model_validate(switched.json()).kind == drift.EventKind.VERSION_SWITCHED
    after = drift.Now.model_validate(planned.get(DRIFT + "/now").json())
    assert after.version == 2
    assert {c.change_id: c.status for c in after.changes} == {
        note_id: "dropped",
        cancel_id: "applied",
    }
    package = planned.get(DRIFT + "/package").json()
    trains = {t["id"]: t for t in package["trains"]}
    assert trains[noted]["note"] == "Ånglok", "from version 2 itself"
    assert cancelled not in trains, "kept on top of version 2"
    assert planned.post(DRIFT + "/switch", json=decision).status_code == 409


def take_time_correction(planned: TestClient) -> None:
    """Start version 1 and take a five-minute change for a train that has not run."""
    seen = run_varnamo(planned)
    started = {leg.train for leg in seen.legs if leg.state != "planned"}
    train = next(leg.train for leg in seen.legs if leg.train not in started)
    later = {"change": {"kind": "times", "train": train, "minutes": 5}}
    made = planned.post(DRIFT + "/changes", json=later)
    change_id = drift.ChangeMade.model_validate(made.json()["data"]).change_id
    assert (
        planned.post(
            f"{API}/meets/{MEET}/proposals/{change_id}/take", json={"revision": revision(planned)}
        ).status_code
        == 200
    )


def test_a_time_correction_with_new_instructions_waits_for_the_dispatcher(
    planned: TestClient, tmp_path: Path
) -> None:
    take_time_correction(planned)
    text = "Läs stationsbladet före avgång."
    assert (
        save(planned, {"instructions": "text", "language": "sv", "text": text}).status_code == 200
    )
    assert publish_draft(planned).status_code == 201
    running: Running = planned.app.state.running  # type: ignore[attr-defined]
    tick_once(running)
    assert planned.get(DRIFT + "/now").json()["version"] == 1
    assert planned.get(DRIFT + "/package").json()["about"]["sv"]["instructions"] != text
    assert all(
        e["kind"] != drift.EventKind.VERSION_SWITCHED for e in planned.get(DRIFT + "/log").json()
    )

    preview = drift.SwitchPreview.model_validate(planned.get(DRIFT + "/switch/2").json())
    decision = {"version": 2, "revision": preview.revision, "waits_for": preview.waits_for}
    switched = planned.post(DRIFT + "/switch", json=decision)
    assert switched.status_code == 200, switched.text
    assert not drift.VersionSwitch.model_validate(switched.json()["data"]).small
    reopened = new_hub(tmp_path)
    assert reopened.get(DRIFT + "/now").json()["version"] == 2
    assert reopened.get(DRIFT + "/package").json()["about"]["sv"]["instructions"] == text


def test_små_rättelser_are_taken_at_once_and_a_withdrawn_version_is_not(
    planned: TestClient,
) -> None:
    """Små rättelser (F5, DRIFT-31) and Dra tillbaka (PLAN-18, H68) through the hub: a version
    that only moves times of a train that has not run is taken by the automation's next step;
    a withdrawn version can no longer be started or switched to, and Nu warns of one that
    runs."""
    take_time_correction(planned)
    assert publish_draft(planned).status_code == 201
    running: Running = planned.app.state.running  # type: ignore[attr-defined]
    tick_once(running)
    after = drift.Now.model_validate(planned.get(DRIFT + "/now").json())
    assert after.version == 2, "taken at once"
    assert [c.status for c in after.changes] == ["dropped"], "it is in version 2 now"
    log = planned.get(DRIFT + "/log").json()
    switched = next(e for e in reversed(log) if e["kind"] == drift.EventKind.VERSION_SWITCHED)
    assert drift.VersionSwitch.model_validate(switched["data"]).small
    tick_once(running)
    assert len(planned.get(DRIFT + "/log").json()) == len(log), "looked at once"

    anonymous = TestClient(planned.app)
    assert anonymous.post(f"{API}/meets/{MEET}/versions/2/withdraw").status_code == 401
    withdrawn = planned.post(f"{API}/meets/{MEET}/versions/2/withdraw")
    assert withdrawn.status_code == 200, withdrawn.text
    assert planning.Version.model_validate(withdrawn.json()).withdrawn is not None
    assert planned.post(f"{API}/meets/{MEET}/versions/2/withdraw").status_code == 409
    assert drift.Now.model_validate(planned.get(DRIFT + "/now").json()).withdrawn, "H68"
    again = start_meet(planned, meet=MEET, version=2)
    assert again.status_code == 409 and "tillbakadragen" in again.json()["detail"]
    assert planned.post(f"{API}/meets/{MEET}/versions/1/withdraw").status_code == 200
    assert planned.get(DRIFT + "/switch/1").status_code == 409
    back = planned.post(
        DRIFT + "/switch",
        json={"version": 1, "revision": after.switch_revision, "waits_for": []},
    )
    assert back.status_code == 409 and "tillbakadragen" in back.json()["detail"]


def test_checking_for_scanned_pages_leaves_drift_free(
    hub: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """DRIFT-20: even asking whether to transcribe waits for the PDF reader."""
    import asyncio

    from integrationer import scanned

    response = hub.post(f"{API}/meets", json={"name": "Importprov"})
    meet = response.json()["meet"]["id"]
    checked = []
    check = scanned.needs_ai

    def checking(data: bytes, name: str) -> bool:
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            checked.append("worker")
        else:
            checked.append("event loop")
        return check(data, name)

    monkeypatch.setattr(scanned, "needs_ai", checking)
    data = lists_pdf(varnamo_plan(), {"Mkd": "Mkd Munkerød", "Lek": "Lek Lekby"})
    assert upload(hub, data, "stationer.pdf", meet).is_success
    assert checked == ["worker"]

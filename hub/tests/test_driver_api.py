"""Förarnas API over HTTP (trainmeet.driver/1): Lokföraren on the phone and Förare in Drift.

Ported from the old Server's test_lokforaren.py where the behaviour stays: the driver API needs
the driver's key, a POST from another site is refused, a driver chooses and checks in, the others
see it, what moves a driver is announced, and the photo icon is a small PNG, JPEG or WebP. New:
the QR code instead of an account (LOK-16), the names only on the meet's network or logged in
(LOK-37), the first claim wins (LOK-40), the alarm (LOK-35), and Trafikledningen's and the
lokledare's side (TRAFIK-33, LOK-30).
"""

from __future__ import annotations

import hashlib
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from typing import Any

import pytest
from fastapi.testclient import TestClient

from contracts import driver as contract
from contracts.drift import Now
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.driver_api import COOKIE

PIN = "482915"
API = "/api/drift/1/drivers"
ON_THE_MEET = ("192.168.4.20", 50000)
CLOUD = ("203.0.113.7", 50000)
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 64
D1 = {"kind": "duty", "id": "d1"}


@pytest.fixture
def made(tmp_path: Path) -> Any:
    return create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "p.db")


@pytest.fixture
def admin(made: Any) -> TestClient:
    """Trafikledningen with the hub's PIN, with Provbanan started as the hub's meet."""
    client = TestClient(made, client=ON_THE_MEET)
    assert client.post("/api/hub/setup", json={"name": "Pi:n", "pin": PIN}).status_code == 201
    assert client.post("/api/drift/1/start", json={"version": 1}).status_code == 201
    return client


def code_of(admin: TestClient) -> str:
    joining = admin.get(API + "/connect")
    assert joining.status_code == 200, joining.text
    found = joining.json()
    assert found["url"].endswith("/lokforaren/#kod=" + found["code"])
    return str(found["code"])


def phone(
    made: Any, admin: TestClient, name: str, level: str = "easy", where: tuple[str, int] = CLOUD
) -> TestClient:
    """A driver's phone that came in with the QR code: the key is in its cookie."""
    client = TestClient(made, client=where)
    joined = client.post(API + "/join", json={"code": code_of(admin), "name": name, "level": level})
    assert joined.status_code == 201, joined.text
    session = contract.DriverSession.model_validate(joined.json())
    assert session.driver.name == name and session.key
    return client


def test_a_driver_comes_in_with_the_qr_code_and_no_account(made: Any, admin: TestClient) -> None:
    """LOK-01, LOK-16: the QR code, a name and a level. On the meet's network the code may be
    left out; over the internet it may not, and a wrong code is no meet."""
    outside = TestClient(made, client=CLOUD)
    assert outside.post(API + "/join", json={"name": "Anna"}).status_code == 422
    assert outside.post(API + "/join", json={"code": "000000", "name": "Anna"}).status_code in {
        404,
        422,
    }
    joined = outside.post(API + "/join", json={"code": code_of(admin), "name": " Anna  Ek "})
    assert joined.status_code == 201
    cookie = joined.headers["set-cookie"]
    assert COOKIE in cookie and "HttpOnly" in cookie and "Path=/api/drift/1/drivers" in cookie
    me = contract.DriverMe.model_validate(outside.get(API + "/me").json())
    assert (me.driver.name, me.driver.initials, me.driver.level, me.service) == (
        "Anna Ek",
        "AE",
        "easy",
        None,
    )
    on_site = TestClient(made, client=ON_THE_MEET)
    assert on_site.post(API + "/join", json={"name": "Bo", "level": "medium"}).status_code == 201
    # A client without cookies sends the key in its header.
    key = joined.json()["key"]
    bare = TestClient(made, client=CLOUD)
    assert bare.get(API + "/me", headers={contract.KEY_HEADER: key}).status_code == 200


def test_the_driver_api_needs_the_key(made: Any, admin: TestClient) -> None:
    nobody = TestClient(made, client=CLOUD)
    for path in ("/me", "/services", "/korplan"):
        assert nobody.get(API + path).status_code == 401, path
    for path, body in (("/claim", D1), ("/checkin", {"place": "nby"}), ("/release", {})):
        assert nobody.post(API + path, json=body).status_code == 401, path
    wrong = {contract.KEY_HEADER: "inte-en-nyckel"}
    assert nobody.get(API + "/me", headers=wrong).status_code == 401


def test_a_driver_post_from_another_site_is_refused(made: Any, admin: TestClient) -> None:
    anna = phone(made, admin, "Anna")
    evil = {"Origin": "https://evil.example"}
    assert anna.post(API + "/claim", json=D1, headers=evil).status_code == 403
    assert anna.post(API + "/checkin", json={"place": "nby"}, headers=evil).status_code == 403


def test_choose_check_in_say_framme_and_tell_trafikledningen(made: Any, admin: TestClient) -> None:
    """The old test choose_activate_and_check_in, with the first claim winning (LOK-40), the
    messages (LOK-23) and Framme (LOK-39)."""
    anna, bo = phone(made, admin, "Anna", "medium"), phone(made, admin, "Bo")
    listed = contract.ServiceList.model_validate(anna.get(API + "/services").json())
    assert [s.number for s in listed.services] == ["1", "5", "2", "3", "4"], "Medel first"
    assert [s["number"] for s in anna.get(API + "/services?q=5").json()["services"]] == ["5"]
    mine = anna.post(API + "/claim", json=D1)
    assert mine.status_code == 200, mine.text
    revision = anna.get("/api/drift/1/package").headers["X-TrainMeet-Revision"]
    assert mine.headers["X-TrainMeet-Revision"] == revision
    me = contract.DriverMe.model_validate(mine.json())
    assert me.service is not None and me.service.number == "1"
    assert me.start is not None and me.start.time == "06:00"
    taken = bo.post(API + "/claim", json=D1)
    assert (taken.status_code, taken.json()["detail"], taken.headers["X-Reason"]) == (
        409,
        "Tjänsten är tagen.",
        "service_taken",
    )
    response = anna.get(API + "/korplan")
    assert (
        response.headers["X-TrainMeet-Revision"]
        == anna.get(API + "/me").headers["X-TrainMeet-Revision"]
    )
    plan = contract.Korplan.model_validate(response.json())
    assert (plan.number, len(plan.rows), plan.rows[0].place_name) == ("1", 10, "Norrby")
    checked = anna.post(API + "/checkin", json={"place": "asn", "track": "1"})
    me = contract.DriverMe.model_validate(checked.json())
    assert me.checkin is not None and (me.checkin.place_name, me.checkin.train_number) == (
        "Åsen",
        "101",
    )
    sent = anna.post(API + "/messages", json={"kind": "needs_help"})
    assert sent.status_code == 201
    message = contract.DriverMessage.model_validate(sent.json())
    assert (message.driver_name, message.train_number, message.service_number) == (
        "Anna",
        "101",
        "1",
    )
    seen = Now.model_validate(TestClient(made, client=CLOUD).get("/api/drift/1/now").json())
    assert [(m.kind, m.train_number) for m in seen.driver_messages] == [("needs_help", "101")]
    assert "Anna" not in str(seen.model_dump()), "Nu is open: no names (B13)"
    framme = anna.post(API + "/framme", json={"call": "t101-asn"})
    assert framme.status_code == 200
    log = admin.get("/api/drift/1/log").json()
    assert {"driver.arrived", "driver.message", "driver.checked_in", "service.claimed"} <= {
        e["kind"] for e in log
    }
    assert all(e["kind"] != "train.arrived" for e in log), "Framme is off by default"
    released = contract.DriverMe.model_validate(anna.post(API + "/release", json={}).json())
    assert released.service is None
    assert bo.post(API + "/claim", json=D1).status_code == 200


def test_a_finished_duty_cannot_be_taken_by_number_or_from_an_old_list(
    made: Any, admin: TestClient
) -> None:
    anna, bo = phone(made, admin, "Anna"), phone(made, admin, "Bo")
    driver = bo.get(API + "/me").json()["driver"]["id"]
    before = bo.get(API + "/services?q=1").json()["services"][0]
    assert before["exact"] and not before["done"]
    assert anna.post(API + "/claim", json=D1).is_success
    assert anna.post(API + "/framme", json={"call": "t104-nby"}).is_success
    assert bo.get(API + "/services?q=1").json()["services"][0]["done"]
    retry = bo.post(API + "/claim", json=before["service"])
    assert retry.status_code == 409
    assert retry.headers["X-Reason"] == "service_done"
    assert bo.get(API + "/me").json()["service"] is None
    assert bo.get(API + "/services?q=1").json()["services"][0]["done"]
    # A dispatcher can still give the duty to a driver explicitly.
    assert admin.post(API + "/hand-out", json={"driver": driver, "service": D1}).is_success
    current = bo.get(API + "/me").json()["service"]
    assert current["number"] == "1" and not current["done"]


def test_framme_belongs_to_the_current_run_and_assignment(made: Any, admin: TestClient) -> None:
    anna = phone(made, admin, "Anna")
    assert anna.post(API + "/claim", json=D1).is_success
    assert admin.post(API + "/settings", json={"arrival": True}).is_success
    clock = "/api/drift/1/clock"

    def current() -> dict[str, Any]:
        plan = anna.get(API + "/korplan")
        assert plan.is_success
        return dict(plan.json()["arrivals"])

    visit = "t101-asn"
    first = current()
    assert first["counted"] == []
    answer = {"call": visit, "context": first["context"]}
    assert anna.post(API + "/framme", json=answer).is_success
    assert current()["counted"] == [visit]
    assert admin.post(clock, json={"action": "jump", "time": "06:02"}).is_success
    jumped = current()
    assert jumped["counted"] == [] and jumped["context"] != first["context"]
    stale = anna.post(API + "/framme", json=answer)
    assert stale.status_code == 409 and stale.headers["X-Reason"] == "stale_meet_context"
    assert current()["counted"] == []
    assert admin.post(clock, json={"action": "undo_jump"}).is_success
    assert current()["counted"] == [visit]
    # Provbanan runs on Mondays. The same calls come back seven game days later.
    for _ in range(7):
        assert admin.post("/api/drift/1/day", json={"time": "06:02"}).is_success
    today = current()
    assert today["counted"] == [] and today["context"] != first["context"]
    assert anna.post(API + "/framme", json=answer).status_code == 409
    assert anna.post(API + "/release", json={}).is_success
    assert anna.post(API + "/claim", json=D1).is_success
    late = {"call": visit, "context": today["context"]}
    assert anna.post(API + "/framme", json=late).status_code == 409
    assert anna.post(API + "/framme", json={"call": visit}).is_success
    assert current()["counted"] == [visit]


def test_concurrent_framme_only_counts_once(made: Any, admin: TestClient) -> None:
    """Two taps, one driver. Both messages reach Logg but the train moves only once."""
    anna = phone(made, admin, "Anna")
    assert anna.post(API + "/claim", json=D1).is_success
    assert admin.post(API + "/settings", json={"arrival": True}).is_success
    key = anna.cookies[COOKIE]
    ready = Barrier(2, timeout=10)

    def report() -> None:
        client = TestClient(made, client=CLOUD)
        client.cookies.set(COOKIE, key)
        ready.wait()
        assert client.post(API + "/framme", json={"call": "t101-asn"}).status_code == 200

    with ThreadPoolExecutor(max_workers=2) as pool:
        reports = [pool.submit(report) for _ in range(2)]
        for result in reports:
            result.result(timeout=15)
    log = admin.get("/api/drift/1/log").json()
    assert sorted(e["data"]["counted"] for e in log if e["kind"] == "driver.arrived") == [
        False,
        True,
    ]
    assert sum(e["kind"] in {"train.arrived", "train.moved_here"} for e in log) == 1


def test_names_and_photos_only_on_the_meets_network_or_logged_in(
    made: Any, admin: TestClient
) -> None:
    """LOK-37, S8: over the internet without logging in, a driver is no name and no photo; on
    the meet's network, or logged in, the name and the photo. One's own always."""
    anna = phone(made, admin, "Anna Ek")
    assert anna.post(API + "/me/photo", content=PNG).status_code == 200
    listed = anna.get(API + "/list")
    offered = anna.get(API + "/services")
    assert listed.headers["X-TrainMeet-Revision"] == offered.headers["X-TrainMeet-Revision"]
    assert int(listed.headers["X-TrainMeet-Driver-Revision"]) == offered.json()["revision"]
    assert listed.headers["Cache-Control"] == "no-store"
    me = contract.DriverMe.model_validate(anna.get(API + "/me").json())
    assert me.driver.photo is not None
    photo = me.driver.photo

    def names(client: TestClient) -> list[str | None]:
        return [row["driver"]["name"] for row in client.get(API + "/list").json()]

    looker = TestClient(made, client=CLOUD)
    assert names(looker) == [None]
    assert looker.get(photo).status_code == 404
    assert looker.get(API + "/list").json()[0]["driver"]["photo"] is None
    assert names(TestClient(made, client=ON_THE_MEET)) == ["Anna Ek"]
    shown = TestClient(made, client=ON_THE_MEET).get(photo)
    assert (shown.status_code, shown.content, shown.headers["cache-control"]) == (
        200,
        PNG,
        "no-store",
    )
    assert looker.post("/api/hub/login", json={"pin": PIN}).status_code == 200
    assert names(looker) == ["Anna Ek"]
    # Her own phone over the internet: her own name and photo, and no one else's.
    bo = phone(made, admin, "Bo")
    assert [(r["driver"]["name"], r["me"]) for r in anna.get(API + "/list").json()] == [
        ("Anna Ek", True),
        (None, False),
    ]
    assert anna.get(photo).status_code == 200
    assert bo.get(photo).status_code == 404


def test_the_photo_is_a_small_png_jpeg_or_webp_and_nothing_else(
    made: Any, admin: TestClient
) -> None:
    anna = phone(made, admin, "Anna")
    assert anna.post(API + "/me/photo", content=JPEG).status_code == 200
    webp = b"RIFF\x00\x00\x00\x00WEBPVP8 " + b"\x00" * 16
    assert anna.post(API + "/me/photo", content=webp).status_code == 200
    for bad in (b"<svg onload=alert(1)>", b"<html>", b""):
        assert anna.post(API + "/me/photo", content=bad).status_code == 415
    assert anna.post(API + "/me/photo", content=PNG + b"\x00" * 200_000).status_code == 413
    removed = contract.DriverMe.model_validate(anna.post(API + "/me/photo/remove").json())
    assert removed.driver.photo is None


def test_the_map_is_opt_in_for_each_driver_and_meet(made: Any, admin: TestClient) -> None:
    anna, bo = phone(made, admin, "Anna Ek"), phone(made, admin, "Bo Lok")
    local = TestClient(made, client=ON_THE_MEET)
    url = API + "/map"
    for who in (anna, bo):
        assert who.get(API + "/me").json()["show_on_map"] is False
        assert who.post(API + "/checkin", json={"place": "nby"}).is_success
    assert local.get(url).json()["icons"] == []
    original = admin.get("/api/drift/1/now").json()
    chosen = anna.post(API + "/me", json={"show_on_map": True})
    assert chosen.json()["show_on_map"] is True
    shown = local.get(url)
    assert "no-store" in shown.headers["cache-control"]
    assert shown.json()["revision"] == original["switch_revision"]
    (icon,) = shown.json()["icons"]
    assert icon == {"place": "nby", "initials": "AE", "photo": None, "fading": False}
    # A station report alone places a train. No names or check-in icons in public traffic.
    updated = admin.get("/api/drift/1/now").json()
    assert updated["places"] == original["places"] and updated["legs"] == original["legs"]
    assert "Anna Ek" not in str(updated) and "show_on_map" not in str(updated)
    assert bo.post(API + "/me", json={"show_on_map": True}).is_success
    assert len(local.get(url).json()["icons"]) == 2
    assert anna.post(API + "/me", json={"show_on_map": False}).is_success
    assert [i["initials"] for i in local.get(url).json()["icons"]] == ["BL"]
    # The other drivers and the dispatcher still have their ordinary driver list.
    assert len(local.get(API + "/list").json()) == 2
    assert bo.post(API + "/leave").is_success
    assert local.get(url).json()["icons"] == []
    back = phone(made, admin, "Bo Lok")
    assert back.get(API + "/me").json()["show_on_map"] is False


def test_the_map_never_discloses_even_ones_own_icon_on_the_public_link(
    made: Any,
    admin: TestClient,
) -> None:
    anna = phone(made, admin, "Anna Ek")
    assert anna.post(API + "/me/photo", content=PNG).is_success
    assert anna.post(API + "/me", json={"show_on_map": True}).is_success
    assert anna.post(API + "/checkin", json={"place": "asn"}).is_success
    outside = TestClient(made, client=CLOUD)
    url = API + "/map"
    for who in (anna, outside):
        assert who.get(url).json()["icons"] == []
    near = TestClient(made, client=ON_THE_MEET)
    assert near.get(url, headers={"X-Forwarded-For": "203.0.113.1"}).json()["icons"] == []
    assert outside.post("/api/hub/login", json={"pin": PIN}).is_success
    response = outside.get(url)
    assert response.json() == near.get(url).json()
    assert "Anna Ek" not in response.text
    (icon,) = response.json()["icons"]
    assert icon["place"] == "asn" and icon["initials"] == "AE"
    assert outside.get(icon["photo"]).content == PNG
    outside.cookies.clear()
    assert outside.get(url).json()["icons"] == []
    assert outside.get(icon["photo"]).status_code == 404


def test_a_revoked_role_loses_the_map_and_photo(made: Any, admin: TestClient) -> None:
    driver = phone(made, admin, "Kim Ek")
    assert driver.post(API + "/me/photo", content=PNG).is_success
    assert driver.post(API + "/me", json={"show_on_map": True}).is_success
    assert driver.post(API + "/checkin", json={"place": "asn"}).is_success
    code = admin.post("/api/drift/1/codes", json={}).json()["code"]
    other = TestClient(made, client=CLOUD)
    assert other.post("/api/hub/login/code", json={"code": code}).is_success
    icon = other.get(API + "/map").json()["icons"][0]
    assert other.get(icon["photo"]).content == PNG
    person = admin.get("/api/drift/1/let-in").json()[0]["person"]
    assert admin.post(f"/api/drift/1/let-in/{person}/remove").is_success
    assert other.get(API + "/map").json()["icons"] == []
    assert other.get(icon["photo"]).status_code == 404
    assert admin.get(API + "/map").json()["icons"] == [icon]


def test_a_paused_or_expired_checkin_is_not_on_the_map(made: Any, admin: TestClient) -> None:
    driver = phone(made, admin, "Bo")
    profile = API + "/me"
    assert driver.post(profile, json={"show_on_map": True}).is_success
    assert driver.post(API + "/checkin", json={"place": "nby"}).is_success
    url = API + "/map"
    for state in ("pause", "waiting_start"):
        assert driver.post(profile, json={"state": state}).json()["show_on_map"] is True
        assert admin.get(url).json()["icons"] == []
    assert driver.post(profile, json={"clear_state": True}).is_success
    assert admin.get(url).json()["icons"][0]["fading"] is False
    clock = "/api/drift/1/clock"
    shown = admin.get("/api/drift/1/now").json()["clock"]["time"]
    h, m = (int(n) for n in shown.split(":"))
    for minutes in (11, 16):
        hour, minute = divmod(h * 60 + m + minutes, 60)
        assert admin.post(
            clock, json={"action": "jump", "time": f"{hour:02}:{minute:02}"}
        ).is_success
        icons = admin.get(url).json()["icons"]
        if minutes == 11:
            assert icons[0]["fading"] is True
        else:
            assert icons == []


def test_a_map_choice_cannot_move_to_another_phone(made: Any, admin: TestClient) -> None:
    anna, bo = phone(made, admin, "Anna"), phone(made, admin, "Bo")
    path = API + "/me"
    marker = "X-TrainMeet-Assignment"
    old = anna.get(path).headers[marker]
    choice = {"show_on_map": True}
    assert not bo.post(path, json=choice, headers={marker: old}).is_success
    assert not bo.post(path, json=choice, headers={"Origin": "https://example.org"}).is_success
    assert not bo.post(path, json={"show_on_map": "yes"}).is_success
    assert bo.get(path).json()["show_on_map"] is False


def test_paus_and_invantar_start_and_the_level(made: Any, admin: TestClient) -> None:
    """LOK-27, LOK-32: the others see Paus or Inväntar start; the level orders the list."""
    anna = phone(made, admin, "Anna")
    changed = anna.post(API + "/me", json={"state": "pause", "level": "experienced"})
    me = contract.DriverMe.model_validate(changed.json())
    assert (me.driver.state, me.driver.level) == ("pause", "experienced")
    assert anna.get(API + "/services").json()["services"][0]["number"] == "3"
    cleared = contract.DriverMe.model_validate(
        anna.post(API + "/me", json={"clear_state": True}).json()
    )
    assert cleared.driver.state is None


def test_what_moves_a_driver_is_announced(made: Any, admin: TestClient) -> None:
    """The phone waits for Drift's next event and reads again (the old /v1/events "drivers")."""
    anna = phone(made, admin, "Anna")
    revision = contract.DriverMe.model_validate(anna.get(API + "/me").json()).revision
    quiet = anna.get(API + "/wait", params={"after": revision, "seconds": 0}).json()
    assert quiet == {"revision": revision, "changed": False}
    for path, body in (("/claim", D1), ("/checkin", {"place": "nby"}), ("/release", {})):
        assert anna.post(API + path, json=body).status_code == 200, path
        woke = contract.DriverWait.model_validate(
            anna.get(API + "/wait", params={"after": revision, "seconds": 0}).json()
        )
        assert woke.changed and woke.revision > revision, path
        revision = woke.revision


def test_the_clock_and_the_trains_come_from_drift(made: Any, admin: TestClient) -> None:
    """LOK-12: the clock is Drift's: the same as Nu, whatever the phone says the time is."""
    looker = TestClient(made, client=CLOUD)
    assert admin.post("/api/drift/1/clock", json={"action": "start"}).status_code == 200
    seen = contract.DriverClock.model_validate(
        looker.get(API + "/clock", headers={"Date": "Mon, 01 Jan 2001 00:00:00 GMT"}).json()
    )
    now = Now.model_validate(looker.get("/api/drift/1/now").json())
    assert (seen.clock.running, seen.clock.speed, seen.traffic_day) == (True, 4.0, now.traffic_day)
    assert abs(seen.clock.seconds - now.clock.seconds) <= 8
    trains = [contract.TrainPosition.model_validate(p) for p in looker.get(API + "/trains").json()]
    assert {(t.train_number, t.state) for t in trains} >= {("101", "planned")}


def test_trafikledningen_sees_hands_out_and_chooses_what_the_drivers_see(
    made: Any, admin: TestClient
) -> None:
    """TRAFIK-33: the drivers, their services and messages; hand out and take back; the game's
    two settings and Framme, off by default."""
    anna, bo = phone(made, admin, "Anna"), phone(made, admin, "Bo")
    assert TestClient(made, client=CLOUD).get(API + "/overview").status_code == 401
    seen = contract.DriverOverview.model_validate(admin.get(API + "/overview").json())
    assert [row.driver.name for row in seen.drivers] == ["Anna", "Bo"]
    assert seen.settings == contract.DriverSettings()
    assert (seen.may_hand_out, seen.may_set) == (True, True)
    anna_id, bo_id = (row.driver.id for row in seen.drivers)
    anna.post(API + "/claim", json=D1)
    # The dispatcher last saw two free drivers and two free duties. The first
    # driver's claim must survive clicks from that stale list in either direction.
    d2 = {"kind": "duty", "id": "d2"}
    for driver, target in ((bo_id, D1), (anna_id, d2)):
        stale = {"driver": driver, "service": target, "expected_service": None}
        assert admin.post(API + "/hand-out", json=stale).status_code == 409
    recall = {"driver": anna_id, "expected_service": d2}
    assert admin.post(API + "/take-back", json=recall).status_code == 409
    assert anna.get(API + "/me").json()["service"]["service"] == D1
    vacant = {"driver": bo_id, "service": d2, "expected_service": None}
    assert admin.post(API + "/hand-out", json=vacant).status_code == 200
    assert admin.post(API + "/take-back", json={**recall, "driver": bo_id}).status_code == 200
    handed = admin.post(API + "/hand-out", json={"driver": bo_id, "service": D1})
    assert handed.status_code == 200, handed.text
    rows = {r.driver.name: r for r in contract.DriverOverview.model_validate(handed.json()).drivers}
    assert rows["Anna"].service is None
    service = rows["Bo"].service
    assert service is not None and (service.number, service.driver_name) == ("1", "Bo")
    assert contract.DriverMe.model_validate(bo.get(API + "/me").json()).service is not None
    back = admin.post(API + "/take-back", json={"driver": bo_id})
    assert all(
        r.service is None for r in contract.DriverOverview.model_validate(back.json()).drivers
    )
    assert admin.post(API + "/take-back", json={"driver": anna_id}).status_code == 409
    settings = {"reality": True, "clearances": True, "arrival": True}
    chosen = admin.post(API + "/settings", json=settings)
    assert contract.DriverOverview.model_validate(chosen.json()).settings.model_dump() == settings
    qr = admin.get(API + "/connect.svg")
    assert qr.status_code == 200 and qr.headers["content-type"].startswith("image/svg+xml")


def test_old_driver_commands_cannot_touch_a_new_assignment(made: Any, admin: TestClient) -> None:
    """LOK-23, LOK-25, LOK-40. Same phone, even the same service number again."""
    anna = phone(made, admin, "Anna")
    mark = "X-TrainMeet-Assignment"
    first = anna.post(API + "/claim", json=D1)
    driver = first.json()["driver"]["id"]
    stale = {mark: first.headers[mark]}
    assert anna.get(API + "/me").headers[mark] == stale[mark]
    request = {"driver": driver, "service": {"kind": "duty", "id": "d2"}}
    for service in (request["service"], D1):
        assert admin.post(API + "/hand-out", json={**request, "service": service}).is_success
        before = anna.get(API + "/me")
        for path, data in (
            ("messages", {"kind": "needs_help"}),
            ("checkin", {"place": "asn"}),
            ("me", {"state": "pause"}),
            ("release", {}),
            ("leave", {}),
        ):
            refused = anna.post(API + "/" + path, json=data, headers=stale)
            assert refused.status_code == 409, (path, refused.text)
            assert refused.headers["X-Reason"] == "stale_revision"
        after = anna.get(API + "/me")
        assert after.json()["service"]["service"] == service
        assert after.json()["revision"] == before.json()["revision"]
        assert after.json()["checkin"] is None
        assert after.json()["driver"]["state"] is None
    valid = {mark: after.headers[mark]}
    assert valid != stale
    sent = anna.post(API + "/messages", json={"kind": "needs_help"}, headers=valid)
    assert sent.status_code == 201 and sent.json()["train_number"] == "101"
    assert anna.post(API + "/checkin", json={"place": "nby"}, headers=valid).is_success
    # Unrelated events do not invalidate the driver's own choice.
    released = anna.post(API + "/release", json={}, headers=valid)
    assert released.is_success and released.json()["service"] is None
    assert anna.post(API + "/claim", json=D1, headers=valid).status_code == 409
    claimed = anna.post(API + "/claim", json=D1, headers={mark: released.headers[mark]})
    assert claimed.is_success
    assert (
        anna.post(API + "/leave", json={}, headers={mark: claimed.headers[mark]}).status_code == 204
    )
    assert anna.get(API + "/me").status_code == 401
    assert phone(made, admin, "Bo").post(API + "/claim", json=D1).is_success


def test_released_on_the_line_dispatch_gets_the_alarm(made: Any, admin: TestClient) -> None:
    """LOK-35: the train stands without a driver; Nu shows it, and Förare can clear it."""
    from contracts import station
    from hub.tests.test_station_api import Client  # A TKL at Norrby and one at Åsen.

    anna = phone(made, admin, "Anna")
    anna.post(API + "/claim", json=D1)
    join = admin.get("/api/drift/1/connect").json()["code"]
    norrby, asen = Client(admin, join, ["nby"]), Client(admin, join, ["asn"])
    for tkl, place in ((norrby, "nby"), (asen, "asn")):
        approved = admin.post(
            "/api/drift/1/clients/approve", json={"client_id": tkl.client_id, "places": [place]}
        )
        assert approved.status_code == 200, approved.text
        tkl.poll()
    norrby.command(
        station.Action.CLEARANCE_REQUEST,
        "nby",
        call="t101-nby",
        section="s-nby-asn",
        clearance_id="clr-forare-1",
    )
    asen.command(
        station.Action.CLEARANCE_RESPONSE, "asn", clearance_id="clr-forare-1", approved=True
    )
    norrby.command(station.Action.TRAIN_DEPARTED, "nby", call="t101-nby")
    assert anna.post(API + "/release", json={}).status_code == 200
    (alarm,) = Now.model_validate(admin.get("/api/drift/1/now").json()).driver_alarms
    assert (alarm.number, alarm.train_number, alarm.from_place, alarm.to_place) == (
        "1",
        "101",
        "nby",
        "asn",
    )
    cleared = admin.post(API + "/alarms/clear", json=D1)
    assert contract.DriverOverview.model_validate(cleared.json()).alarms == []
    # The messages reach the TKL at Åsen, the station concerned (DRIFT-38).
    anna.post(API + "/claim", json=D1)
    anna.post(API + "/messages", json={"kind": "engine_trouble"})
    assert [m.kind for m in asen.snapshot("asn").driver_messages] == ["engine_trouble"]


def test_the_lokledare_hands_out_but_does_not_choose_for_the_game(
    made: Any, admin: TestClient
) -> None:
    """LOK-30: a role per meet, from ID or let in with a one-time code from Förare. The lokledare
    sees the drivers and hands out services, and runs no traffic."""
    phone(made, admin, "Anna")
    given = admin.post("/api/drift/1/codes", json={"name": "Lokledaren", "role": "loco_lead"})
    assert given.status_code == 201 and given.json()["role"] == "loco_lead"
    lead = TestClient(made, client=CLOUD)
    assert lead.post("/api/hub/login/code", json={"code": given.json()["code"]}).status_code == 200
    assert lead.get("/api/hub").json()["meet_role"] == "loco_lead"
    seen = contract.DriverOverview.model_validate(lead.get(API + "/overview").json())
    assert (seen.may_hand_out, seen.may_set, seen.drivers[0].driver.name) == (True, False, "Anna")
    anna_id = seen.drivers[0].driver.id
    handed = lead.post(API + "/hand-out", json={"driver": anna_id, "service": D1})
    assert handed.status_code == 200
    claimed = [e for e in admin.get("/api/drift/1/log").json() if e["kind"] == "service.claimed"]
    assert claimed[0]["actor"]["kind"] == "loco_lead"
    assert lead.post(API + "/settings", json={"reality": True}).status_code == 403
    assert lead.post("/api/drift/1/clock", json={"action": "start"}).status_code in {401, 403}
    assert lead.get("/api/drift/1/clients").status_code in {401, 403}


def test_the_key_is_never_written_out(made: Any, admin: TestClient, tmp_path: Path) -> None:
    """LOK-16: only the hash of the key is in the hub's files."""
    joined = TestClient(made, client=CLOUD).post(
        API + "/join", json={"code": code_of(admin), "name": "Anna"}
    )
    key = joined.json()["key"]
    found = b"".join(path.read_bytes() for path in tmp_path.rglob("*") if path.is_file())
    assert key.encode() not in found
    assert hashlib.sha256(key.encode()).hexdigest().encode() in found


def test_the_phone_is_told_who_gave_the_service_and_where_nobody_works(
    made: Any, admin: TestClient
) -> None:
    """For Lokföraren (#81 del b): a service handed out shows as given by Trafikledningen
    (LOK-30), and the körplan says which places nobody works, where Framme can count (LOK-39)."""
    anna, bo = phone(made, admin, "Anna"), phone(made, admin, "Bo")
    mine = contract.DriverMe.model_validate(anna.post(API + "/claim", json=D1).json())
    assert mine.claimed_by == "driver"
    bo_id = contract.DriverMe.model_validate(bo.get(API + "/me").json()).driver.id
    admin.post(API + "/hand-out", json={"driver": bo_id, "service": D1})
    given = contract.DriverMe.model_validate(bo.get(API + "/me").json())
    assert given.claimed_by == "dispatcher"
    taken = contract.DriverMe.model_validate(anna.get(API + "/me").json())
    assert (taken.service, taken.claimed_by) == (None, None)
    plan = contract.Korplan.model_validate(bo.get(API + "/korplan").json())
    # No box or TKL works a station yet. Lövhult is a halt, not an arrival in Drift.
    assert all(row.unmanned == (row.place != "lvh") for row in plan.rows)
    assert {row.place for row in plan.rows if row.unmanned} == {"nby", "asn", "mla", "sjv"}


def test_a_driver_leaves_the_meet(made: Any, admin: TestClient) -> None:
    """Jag → Lämna träffen: the service is released, the driver is gone from the list, and the
    phone's key no longer works. Only the hub can take the HttpOnly cookie away."""
    anna, bo = phone(made, admin, "Anna"), phone(made, admin, "Bo", where=ON_THE_MEET)
    anna.post(API + "/claim", json=D1)
    assert anna.post(API + "/leave", headers={"Origin": "https://evil.example"}).status_code == 403
    left = anna.post(API + "/leave")
    assert left.status_code == 204, left.text
    assert COOKIE in left.headers["set-cookie"] and "Max-Age=0" in left.headers["set-cookie"]
    assert anna.get(API + "/me").status_code == 401
    assert [row["driver"]["name"] for row in bo.get(API + "/list").json()] == ["Bo"]
    assert bo.post(API + "/claim", json=D1).status_code == 200, "the service was released"
    assert TestClient(made, client=CLOUD).post(API + "/leave").status_code == 401


def test_the_hub_delivers_lokforaren_where_the_qr_code_leads(tmp_path: Path) -> None:
    """LOK-36: Lokföraren is an app of its own that the hub serves at /lokforaren, with its pages
    and its files. The QR address /lokforaren/#kod=… gets the app's page; the code after # never
    leaves the phone."""
    built = tmp_path / "web" / "lokforaren"
    built.mkdir(parents=True)
    (built / "index.html").write_text("<!doctype html><title>Lokföraren · TrainMeet</title>")
    (built / "sw.js").write_text("// the app's shell, never the API")
    hub = TestClient(
        create_app(
            BuildInfo(version="0.1.0"), preview_db=tmp_path / "p.db", web_root=tmp_path / "web"
        )
    )
    for address in (
        "/lokforaren",
        "/lokforaren/",
        "/lokforaren/korplan",
        "/lokforaren/jag",
        "/lokforaren/banan",
    ):
        page = hub.get(address)
        assert page.status_code == 200 and "Lokföraren" in page.text, address
        assert "connect-src 'self'" in page.headers["content-security-policy"]
    assert hub.get("/lokforaren/sw.js").text == "// the app's shell, never the API"
    assert hub.get("/lokforaren/saknas.js").status_code == 404

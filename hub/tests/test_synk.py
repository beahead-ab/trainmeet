"""Synk, steg 5 del 2 (SYNK-02, SYNK-10, SYNK-13): a Pi is linked to a meet in the cloud with a
six-digit code and follows its versions. Two hubs run here in one process: the Pi's calls go
to the cloud's app, as they would over the internet."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable, Mapping
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from threading import Barrier, Event, Thread
from typing import Any

import pytest
from fastapi.testclient import TestClient

from contracts import drift, planning, sync
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.tests.start import start_meet
from hub.tests.test_deltagare import CLOUD, ON_THE_MEET, PROXIED
from hub.tests.test_driver_api import API as DRIVERS
from hub.tests.test_driver_api import PNG, phone
from hub.tests.test_forarna import OTHER_PDF, PDF
from hub.tests.test_planering import API, DRIFT, MEET, PIN, publish_draft, revision, upload
from hub.tests.test_screens import join
from hub.tests.test_screens import picture as on_screen
from planering.store import Planning
from synk.follower import Call, Follower, check_address
from synk.link import LinkError

SYNC = "/api/sync/1"


def wire(cloud: TestClient, spoil: bool = False) -> Call:
    """The internet between the Pi and the cloud: the cloud's own app, without its login."""
    other = TestClient(cloud.app)

    def call(
        method: str, url: str, headers: Mapping[str, str], body: bytes | None, timeout: float
    ) -> tuple[int, bytes]:
        path = url.split("://", 1)[1]
        response = other.request(
            method, path[path.index("/") :], headers=dict(headers), content=body
        )
        data = response.content
        if spoil and "/versions/" in path:
            data = data.replace(b'"101"', b'"102"', 1)
        return response.status_code, data

    return call


def set_up(client: TestClient, name: str) -> TestClient:
    assert client.post("/api/hub/setup", json={"name": name, "pin": PIN}).status_code == 201
    return client


@pytest.fixture
def cloud(tmp_path: Path) -> TestClient:
    client = set_up(
        TestClient(create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "moln" / "p.db")),
        "Molnet",
    )
    created = client.post(
        API + "/meets",
        json={"name": "Värnamo Moduldagar", "first_date": "2026-10-30", "last_date": "2026-11-01"},
    )
    assert created.status_code == 201
    preview = upload(client).json()
    source = preview["source"]["id"]
    assert (
        client.post(
            f"{API}/meets/{MEET}/sources/{source}/apply", json=preview["review"]
        ).status_code
        == 200
    )
    assert publish_draft(client).status_code == 201
    return client


def pi_for(
    cloud: TestClient, tmp_path: Path, spoil: bool = False, commit: str | None = None
) -> TestClient:
    app = create_app(
        BuildInfo(version="0.1.0", commit=commit),
        preview_db=tmp_path / "pi" / "p.db",
        sync_call=wire(cloud, spoil),
    )
    return set_up(TestClient(app), "Pi:n hemma")


def code(cloud: TestClient) -> str:
    given = cloud.post(f"{SYNC}/meets/{MEET}/code")
    assert given.status_code == 201, given.text
    return sync.LinkCode.model_validate(given.json()).code


def link(pi: TestClient, cloud: TestClient) -> Any:
    return pi.post("/api/hub/cloud", json={"address": "http://moln", "code": code(cloud)})


def follower(pi: TestClient) -> Follower:
    found: Follower = pi.app.state.follower  # type: ignore[attr-defined]
    return found


def follow(pi: TestClient) -> bool:
    [reach] = follower(pi).links.reaches()
    return follower(pi).follow(reach, wait=0)


def test_a_pi_linked_with_a_code_follows_the_meets_versions(
    cloud: TestClient, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    pi = pi_for(cloud, tmp_path)
    linked = link(pi, cloud)
    assert linked.status_code == 200, linked.text
    [seen] = [sync.CloudLink.model_validate(c) for c in linked.json()]
    assert (seen.meet, seen.meet_name, seen.cloud_name, seen.versions) == (
        MEET,
        "Värnamo Moduldagar",
        "Molnet",
        1,
    )
    assert seen.problem is None and seen.heard is not None
    # The version is the same, byte for byte: the checksum says so (SYNK-10).
    up = planning.Version.model_validate(cloud.get(f"{API}/meets/{MEET}/versions").json()[0])
    down = planning.Version.model_validate(pi.get(f"{API}/meets/{MEET}/versions").json()[0])
    assert down.checksum == up.checksum and down.number == 1
    # The meet is in the Pi's list, planned in the cloud, and the Pi runs it.
    [summary] = [planning.MeetSummary.model_validate(m) for m in pi.get(API + "/meets").json()]
    assert (summary.meet.id, summary.home, [v.number for v in summary.versions]) == (
        MEET,
        "Molnet",
        [1],
    )
    started = pi.post(DRIFT + "/start", json={"meet": MEET, "version": 1})
    assert started.status_code == 201, started.text
    now = drift.Now.model_validate(pi.get(DRIFT + "/now").json())
    assert (now.meet_id, now.name, now.version) == (MEET, "Värnamo Moduldagar", 1)
    # The key never shows: not in the Pi's answer, not in a log.
    [reach] = follower(pi).links.reaches()
    assert reach.key not in linked.text and reach.key not in caplog.text
    assert reach.key not in pi.get("/api/hub/cloud").text


@pytest.mark.parametrize("take_home", [False, True])
def test_the_pis_first_follow_after_upgrade_recovers_the_publishers_message(
    cloud: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, take_home: bool
) -> None:
    pi = pi_for(cloud, tmp_path)
    store = follower(pi).versions
    receive = store.receive
    # The earlier Pi kept the version and the package, not the new private fields.
    with monkeypatch.context() as legacy:
        legacy.setattr(store, "receive", lambda v, data, **kw: receive(v, data))
        assert link(pi, cloud).status_code == 200
        if take_home:
            assert pi.post(f"/api/hub/cloud/{MEET}/take").is_success
    before = store.stored(MEET, 1)
    assert store.publications(MEET) == {}
    assert follow(pi)
    assert not follow(pi)
    assert store.stored(MEET, 1) == before
    path = f"{API}/meets/{MEET}/versions"
    assert pi.get(path).json()[0]["publication"] == {
        "author": "Administratör",
        "hub_name": "Molnet",
    }
    assert "publication" not in TestClient(pi.app).get(path).text


def test_an_upgraded_cloud_recovers_the_message_once_when_the_pi_is_home(
    cloud: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    pi = pi_for(cloud, tmp_path)
    assert link(pi, cloud).is_success
    assert pi.post(f"/api/hub/cloud/{MEET}/take").is_success
    # Publish a different package at home. No background publication thread in this test.
    store = follower(pi).versions
    package = store.package(MEET, 1)
    another = package.model_copy(
        update={"meet": package.meet.model_copy(update={"name": "Värnamo i morgon"})}
    )
    receipt = planning.PublicationDetails(
        author="Administratör", hub_name="Pi:n hemma", change_note="Telefon 555"
    )
    store.publish(MEET, another.model_dump_json().encode(), publication=receipt)
    mirror = follower(cloud).versions
    receive = mirror.receive
    with monkeypatch.context() as legacy:
        legacy.setattr(mirror, "receive", lambda v, data, **kw: receive(v, data))
        assert follow(pi)
    before = mirror.stored(MEET, 2)
    assert "2" not in mirror.publications(MEET)
    # A cloud that does not know this field must not receive the whole package
    # again on every round. An unchanged list uses the mark for the next long-poll.
    read = follower(pi).call
    checks: list[str] = []

    def old_cloud(
        method: str, url: str, headers: Mapping[str, str], body: bytes | None, timeout: float
    ) -> tuple[int, bytes]:
        assert method == "GET" and "/versions?" in url
        status, data = read(method, url, headers, body, timeout)
        checks.append(url)
        listed = sync.VersionList.model_validate_json(data)
        return status, listed.model_dump_json(exclude={"publications"}).encode()

    with monkeypatch.context() as legacy:
        legacy.setattr(follower(pi), "call", old_cloud)
        assert not follow(pi)
        assert not follow(pi)
    assert len(checks) == 2 and "known=&" not in checks[-1]

    def current_mark() -> str:
        [reach] = follower(pi).links.reaches()
        answer = cloud.get(
            f"{SYNC}/meets/{MEET}/versions", headers={"Authorization": f"Bearer {reach.key}"}
        )
        return sync.VersionList.model_validate(answer.json()).mark

    old = current_mark()
    assert follow(pi)
    updated = current_mark()
    assert old != updated, "another linked Pi must hear about the recovered message"
    assert not follow(pi)
    assert updated == current_mark()
    assert mirror.stored(MEET, 2) == before
    assert mirror.publications(MEET)["2"] == receipt
    assert "Telefon 555" not in TestClient(cloud.app).get(f"{API}/meets/{MEET}/versions").text


def test_a_new_version_and_a_withdrawal_follow(cloud: TestClient, tmp_path: Path) -> None:
    pi = pi_for(cloud, tmp_path)
    assert link(pi, cloud).status_code == 200
    assert not follow(pi), "nothing new"
    draft = planning.Draft.model_validate(cloud.get(f"{API}/meets/{MEET}").json())
    assert draft.package is not None
    place = draft.package.places[0].id
    changed = cloud.post(
        f"{API}/meets/{MEET}/changes",
        json={
            "revision": draft.revision,
            "changes": [{"kind": "place", "place": place, "phone": "777"}],
        },
    )
    assert changed.status_code == 200, changed.text
    path = f"{API}/meets/{MEET}/versions"
    publication = {"revision": changed.json()["revision"], "change_note": "Nytt nummer till Åsen"}
    assert cloud.post(path, json=publication).status_code == 201
    assert follow(pi)
    assert [v["number"] for v in pi.get(path).json()] == [1, 2]
    assert pi.get(path).json()[-1]["publication"] == {
        "author": "Administratör",
        "hub_name": "Molnet",
        "change_note": publication["change_note"],
    }
    assert "change_note" not in TestClient(pi.app).get(path).text
    assert cloud.post(f"{API}/meets/{MEET}/versions/1/withdraw").status_code == 200
    assert follow(pi)
    [first, _] = pi.get(f"{API}/meets/{MEET}/versions").json()
    assert first["withdrawn"] is not None
    assert pi.post(DRIFT + "/start", json={"meet": MEET, "version": 1}).status_code == 409


def test_a_code_works_once_and_wrong_codes_make_the_cloud_wait(
    cloud: TestClient, tmp_path: Path
) -> None:
    pi = pi_for(cloud, tmp_path)
    given = code(cloud)
    assert (
        pi.post("/api/hub/cloud", json={"address": "http://moln", "code": given}).status_code == 200
    )
    again = pi.post("/api/hub/cloud", json={"address": "http://moln", "code": given})
    assert again.status_code == 403 and "gäller inte" in again.json()["detail"]
    hello = {"hub_id": "hub-annan", "hub_name": "En annan", "software": "0.1.0"}
    for _ in range(9):
        wrong = cloud.post(f"{SYNC}/link", json={"code": "000000", "hello": hello})
        assert wrong.status_code == 403
    assert cloud.post(f"{SYNC}/link", json={"code": "000000", "hello": hello}).status_code == 429
    # Codes can only be given by the administrator.
    assert TestClient(cloud.app).post(f"{SYNC}/meets/{MEET}/code").status_code == 401


def test_a_revoked_pi_is_told_to_link_again(cloud: TestClient, tmp_path: Path) -> None:
    pi = pi_for(cloud, tmp_path)
    assert link(pi, cloud).status_code == 200
    [shown] = [
        sync.Follower.model_validate(f) for f in cloud.get(f"{SYNC}/meets/{MEET}/followers").json()
    ]
    assert shown.hub_name == "Pi:n hemma"
    assert cloud.post(f"{SYNC}/meets/{MEET}/followers/{shown.hub_id}/revoke").status_code == 204
    assert not follow(pi)
    [seen] = pi.get("/api/hub/cloud").json()
    assert "Koppla om" in seen["problem"]
    # The Pi lets go of the meet; the versions it has stay, frozen.
    assert pi.post(f"/api/hub/cloud/{MEET}/disconnect").json() == []
    assert [v["number"] for v in pi.get(f"{API}/meets/{MEET}/versions").json()] == [1]


def test_a_clock_pack_follows_the_version_to_the_pi(cloud: TestClient, tmp_path: Path) -> None:
    """F13, SKARM-11: a screen can use the Pi's copy even after losing the cloud."""
    from unittest.mock import patch

    from contracts.screen import ClockFaceShow
    from core.clock_pack import read_pack
    from core.tests.test_clock_pack import pack
    from hub.tests.test_clock_faces import send
    from hub.tests.test_screens import join
    from synk.follower import Unreachable

    data = pack()
    assert send(cloud, data).status_code == 200
    assert (
        cloud.post(
            f"{API}/meets/{MEET}/clock-style",
            json={"revision": revision(cloud), "style": "custom:mitt-ur"},
        ).status_code
        == 200
    )
    assert publish_draft(cloud).status_code == 201
    pi = pi_for(cloud, tmp_path)
    assert link(pi, cloud).status_code == 200
    version = pi.get(f"{API}/meets/{MEET}/versions/2").json()
    [face] = [a for a in version["attachments"] if a["kind"] == "clock_face"]
    kept = pi.get(f"{API}/meets/{MEET}/versions/2/attachments/{face['id']}")
    assert kept.status_code == 200
    assert kept.content == data
    assert read_pack(kept.content).id == "mitt-ur"

    with patch.object(follower(pi), "call", side_effect=Unreachable):
        with pytest.raises(Unreachable):
            follow(pi)
        assert pi.post(DRIFT + "/start", json={"meet": MEET, "version": 2}).status_code == 201
        client, headers = join(pi)
        view = pi.post(DRIFT + "/clients/view", json={"client_id": client, "view": "clock"})
        assert view.status_code == 200
        tv = TestClient(pi.app, base_url="http://127.0.0.1", client=("127.0.0.1", 9))
        share = tv.get("/api/screen/picture", headers=headers).json()["share"]
        assert share["link"] == "http://moln", "the meet's configured link still takes precedence"
        shown = ClockFaceShow.model_validate(tv.get("/api/screen/clock", headers=headers).json())
        assert shown.style == "custom:mitt-ur"
        assert shown.motion is not None and shown.motion.minute_bounce
        assert shown.motion.second == "sweep" and shown.motion.sweep_seconds == 58.5
        assert shown.layers == ["dial", "hour", "minute", "second"]
        for name in shown.layers:
            layer = tv.get(f"/api/screen/clock/mitt-ur/{name}", headers=headers)
            assert layer.status_code == 200
            assert layer.headers["X-TrainMeet-Clock"] == shown.sha256


def test_a_version_that_does_not_come_whole_is_not_kept(cloud: TestClient, tmp_path: Path) -> None:
    pi = pi_for(cloud, tmp_path, spoil=True)
    assert link(pi, cloud).status_code == 200
    [seen] = pi.get("/api/hub/cloud").json()
    assert "kom inte hel" in seen["problem"] and seen["versions"] == 0


def _in_use(read: Callable[[], object], stop: Event) -> None:
    """A thread that uses Planering's file while the hub runs, as Synk's do: the push loop asks
    for the links every second (Follower.push and pull), and the versions are read. Here without
    a pause, so that the file is nearly always in use."""
    while not stop.is_set():
        read()


def test_the_pi_links_while_synk_uses_the_shared_file(cloud: TestClient, tmp_path: Path) -> None:
    """Planering's file is shared with Synk's stores (SYNK-20), and Synk's threads use it while the
    Pi links. The link once answered 500 now and then ("database is locked"): Planering was first
    used in it, for the version's attachment, and only then turned the file to write-ahead
    logging, which SQLite refuses at once while another connection writes. Now every store's
    file is ready before any thread runs. Three Pis link, each while its file is in use."""
    sent = cloud.post(
        f"{API}/meets/{MEET}/instructions.pdf",
        params={"revision": revision(cloud), "name": "Allmänt.pdf"},
        content=PDF,
    )
    assert sent.status_code == 200, sent.text
    assert publish_draft(cloud).status_code == 201
    for n in range(3):
        app = create_app(
            BuildInfo(version="0.1.0"),
            preview_db=tmp_path / f"pi-{n}" / "p.db",
            sync_call=wire(cloud),
        )
        pi = set_up(TestClient(app), f"Pi:n {n}")
        stop = Event()
        users = [
            Thread(target=_in_use, args=(read, stop))
            for read in (follower(pi).links.reaches, follower(pi).versions.meets)
        ]
        for user in users:
            user.start()
        try:
            linked = link(pi, cloud)
        finally:
            stop.set()
            for user in users:
                user.join()
        assert linked.status_code == 200, linked.text
        [seen] = [sync.CloudLink.model_validate(c) for c in linked.json()]
        assert (seen.versions, seen.problem) == (2, None)
        [pdf] = pi.get(f"{API}/meets/{MEET}/versions/2").json()["attachments"]
        kept = pi.get(f"{API}/meets/{MEET}/versions/2/attachments/{pdf['id']}")
        assert (kept.status_code, kept.content) == (200, PDF)


def test_the_protocol_is_said_and_a_newer_one_refused(cloud: TestClient) -> None:
    hello = {
        "hub_id": "hub-ny",
        "hub_name": "Ny",
        "software": "9.0.0",
        "protocols": ["trainmeet.sync/2"],
    }
    refused = cloud.post(f"{SYNC}/link", json={"code": code(cloud), "hello": hello})
    assert refused.status_code == 426 and "trainmeet.sync/1" in refused.json()["detail"]
    other = cloud.get(
        f"{SYNC}/meets/{MEET}/versions",
        headers={"Authorization": "Bearer " + "x" * 40, sync.HEADER: "trainmeet.sync/2"},
    )
    assert other.status_code == 426
    assert cloud.get(f"{SYNC}/meets/{MEET}/versions").status_code == 401


NEW = "b" * 40


def test_the_pi_and_the_cloud_say_when_they_run_different_versions(
    cloud: TestClient, tmp_path: Path
) -> None:
    """#348: the same version on the Pi and in the cloud during a meet. Each says its own in
    every round, so an update on either side shows on both, and neither stops following."""
    pi = pi_for(cloud, tmp_path, commit=NEW)
    assert link(pi, cloud).status_code == 200

    def seen() -> tuple[bool | None, bool | None]:
        [there] = [sync.CloudLink.model_validate(c) for c in pi.get("/api/hub/cloud").json()]
        [here] = [
            sync.Follower.model_validate(f)
            for f in cloud.get(f"{SYNC}/meets/{MEET}/followers").json()
        ]
        assert there.problem is None
        return there.same_build, here.same_build

    # The cloud does not say what it was built from: no one can tell.
    assert seen() == (None, None)
    # The cloud is updated, first to something else and then to the same.
    for commit, same in (("a" * 40, False), (NEW, True), (NEW[:12], True)):
        updated = TestClient(
            create_app(
                BuildInfo(version="0.1.0", commit=commit), preview_db=tmp_path / "moln" / "p.db"
            )
        )
        follower(pi).call = wire(updated)
        follow(pi)
        cloud = updated
        assert seen() == (same, same)
    # The Pi is updated, or goes back to the one before: the cloud hears it in the next round.
    again = TestClient(
        create_app(
            BuildInfo(version="0.1.0", commit="c" * 40),
            preview_db=tmp_path / "pi" / "p.db",
            sync_call=wire(cloud),
        )
    )
    follow(again)
    pi = again
    assert again.post("/api/hub/login", json={"pin": PIN}).is_success
    assert seen() == (False, False)


def test_the_cloud_holds_the_question_until_something_changes(
    cloud: TestClient, tmp_path: Path
) -> None:
    """Long-poll: with the mark it has, the Pi waits; a version published answers at once."""
    pi = pi_for(cloud, tmp_path)
    assert link(pi, cloud).status_code == 200
    [reach] = follower(pi).links.reaches()
    headers = {"Authorization": f"Bearer {reach.key}", sync.HEADER: sync.PROTOCOL}
    first = sync.VersionList.model_validate(
        cloud.get(f"{SYNC}/meets/{MEET}/versions", headers=headers).json()
    )
    began = time.monotonic()
    same = cloud.get(
        f"{SYNC}/meets/{MEET}/versions", params={"known": first.mark, "wait": 1}, headers=headers
    )
    assert time.monotonic() - began >= 0.9 and same.json()["mark"] == first.mark


def test_the_address_is_https_except_nearby() -> None:
    assert check_address("https://hub.trainmeet.se/") == "https://hub.trainmeet.se"
    assert check_address("https://test.hub.trainmeet.app/") == "https://test.hub.trainmeet.app"
    assert check_address("http://hub:8080") == "http://hub:8080"
    assert check_address("http://192.168.1.20") == "http://192.168.1.20"
    with pytest.raises(LinkError, match="https"):
        check_address("http://test.hub.trainmeet.app")
    with pytest.raises(LinkError, match="adress"):
        check_address("ftp://moln")


def started(pi: TestClient, cloud: TestClient) -> TestClient:
    """The Pi linked, running the meet: it leads (SYNK-14)."""
    assert link(pi, cloud).status_code == 200
    assert pi.post(DRIFT + "/start", json={"meet": MEET, "version": 1}).status_code == 201
    return pi


def count(client: TestClient) -> int:
    running = client.app.state.running  # type: ignore[attr-defined]
    store = running.mirror(MEET, 1)
    return len(store.events_after(store.current(), 0))


def test_versions_follow_the_confirmed_meet_without_switching_cloud_drift(
    cloud: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """H83. A planner follows the Pi even while another meet is open in the cloud."""
    from datetime import UTC, datetime, timedelta

    from hub.tests.test_home_move import publish
    from hub.tests.test_version_switch import decision

    versions = f"{API}/meets/{MEET}/versions"
    report = versions + "?report=true"
    visitor = TestClient(cloud.app, client=("192.0.2.1", 1024))
    assert start_meet(cloud).status_code == 201
    original = cloud.get(DRIFT + "/now").json()
    assert original["meet_id"] != MEET
    assert publish(cloud, "212") == 2
    assert publish(cloud, "313") == 3
    pi = started(pi_for(cloud, tmp_path), cloud)
    instant = datetime.now(UTC)
    monkeypatch.setattr("drift.store.now_utc", lambda: instant)
    assert "reported_by" not in cloud.get(report).text
    assert follower(pi).push() == 1
    assert "reported_by" not in visitor.get(report).text
    assert "reported_by" not in cloud.get(versions).text
    response = cloud.get(report)
    assert response.headers["cache-control"] == "no-store"
    first, second, last = response.json()
    assert first["reported_by"]["hub_name"] == "Pi:n hemma"
    assert first["reported_by"]["silent"] == 0
    assert "reported_by" not in second and "reported_by" not in last

    # Version 2 runs in the file that began with v1. The latest publication is v3.
    assert pi.post(DRIFT + "/switch", json=decision(pi)).is_success
    assert pi.get(DRIFT + "/now").json()["version"] == 2
    ack = follower(pi).push()
    assert ack is not None and ack > 1
    instant += timedelta(seconds=48)
    first, second, last = cloud.get(report).json()
    assert "reported_by" not in first and "reported_by" not in last
    assert second["reported_by"]["silent"] == 48
    assert second["reported_by"]["heard"] == response.json()[0]["reported_by"]["heard"]
    assert last["number"] == 3
    ack = follower(pi).push()
    assert ack is not None and ack > 1
    assert cloud.get(report).json()[1]["reported_by"]["silent"] == 0
    now = cloud.get(DRIFT + "/now").json()
    assert (now["meet_id"], now["run_key"]) == (original["meet_id"], original["run_key"])
    # The next run can start in a different file. Follow its first confirmed event.
    instant += timedelta(seconds=1)
    assert start_meet(pi, meet=MEET, version=3).status_code == 201
    assert follower(pi).push() == 1
    assert [v["number"] for v in cloud.get(report).json() if "reported_by" in v] == [3]
    assert start_meet(cloud, meet=MEET, version=3).status_code == 201
    assert "reported_by" not in cloud.get(report).text
    assert cloud.get(DRIFT + "/now").json()["version"] == 3


def test_a_first_ack_alone_cannot_confirm_a_running_version(cloud: TestClient) -> None:
    running = cloud.app.state.running  # type: ignore[attr-defined]
    assert running.mirror(MEET, 1).receive("first", "Pi", []) == (0, [])
    response = cloud.get(f"{API}/meets/{MEET}/versions?report=true")
    assert response.status_code == 200 and "reported_by" not in response.text


def test_the_cloud_follows_the_pis_run_live(
    cloud: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Under träffen (SYNK-04, SYNK-14, DRIFT-12): the Pi leads and sends its drift events; the
    cloud keeps them as they came, shows the same Nu, decides nothing and never ticks."""
    from datetime import UTC, datetime, timedelta

    pi = started(pi_for(cloud, tmp_path), cloud)
    assert pi.post(DRIFT + "/clock", json={"action": "jump", "time": "08:00"}).status_code == 200
    instant = datetime.now(UTC)
    monkeypatch.setattr("drift.store.now_utc", lambda: instant)
    assert pi.post(DRIFT + "/clock", json={"action": "speed", "speed": 4}).is_success
    assert pi.post(DRIFT + "/clock", json={"action": "start"}).is_success
    instant += timedelta(seconds=1)
    assert pi.post(DRIFT + "/clock", json={"action": "stop"}).is_success
    ack = follower(pi).push()
    assert ack == count(pi) > 1
    # Byt träff in the cloud follows the run the Pi leads; it starts no run of its own.
    assert start_meet(cloud, meet=MEET).status_code == 201
    up = drift.Now.model_validate(cloud.get(DRIFT + "/now").json())
    down = drift.Now.model_validate(pi.get(DRIFT + "/now").json())
    assert (up.clock.time, up.legs, up.version) == (down.clock.time, down.legs, down.version)
    assert up.leader is not None and up.leader.hub_name == "Pi:n hemma" and down.leader is None
    original = pi.get(DRIFT + "/log").json()
    assert [row["model_second"] for row in original[:2]] == [4, 0]
    assert cloud.get(DRIFT + "/log").json() == original
    refused = cloud.post(DRIFT + "/clock", json={"action": "start"})
    assert refused.status_code == 409 and "leder träffen" in refused.json()["detail"]
    from hub.app import tick_once

    tick_once(cloud.app.state.running)  # type: ignore[attr-defined]
    assert count(cloud) == ack, "the cloud's automation writes nothing into the Pi's run"


def test_participants_follow_the_pis_traffic_without_sharing_its_wifi(
    cloud: TestClient, tmp_path: Path
) -> None:
    """DELT-08, DELT-18, DELT-20. Same time and line over the internet, a separate access
    decision on each hub and on every read, including after logging out on the same phone."""
    pi = started(pi_for(cloud, tmp_path), cloud)
    networks = ("Provträffens nät", "Ett annat nät")
    for hub, name in zip((pi, cloud), networks, strict=True):
        assert hub.post(
            "/api/hub/meet-wifi", json={"name": name, "password": "test-wifi"}
        ).is_success
    driver = phone(pi.app, pi, "Provförare")
    assert driver.post(DRIVERS + "/me/photo", content=PNG).is_success
    photo = driver.get(DRIVERS + "/me").json()["driver"]["photo"]
    assert pi.post(DRIFT + "/clock", json={"action": "jump", "time": "08:03"}).is_success
    assert follower(pi).push() == count(pi) > 0
    assert start_meet(cloud, meet=MEET).status_code == 201
    local = TestClient(pi.app, client=ON_THE_MEET)
    here = local.get("/api/deltagare").json()
    assert here["full"] and not here["logged_in"] and here["wifi"]["name"] == networks[0]
    assert local.get("/api/deltagare/wifi.svg").is_success
    assert local.get(DRIVERS + "/list").json()[0]["driver"]["name"] == "Provförare"
    assert local.get(photo).content == PNG
    down = drift.Now.model_validate(local.get(DRIFT + "/now").json())
    places = local.get(DRIFT + "/package").json()["places"]
    assert places

    def traffic_only(visitor: TestClient) -> None:
        participant = visitor.get("/api/deltagare")
        assert participant.headers["cache-control"] == "no-store"
        shown = participant.json()
        assert (shown["full"], shown["logged_in"], shown["wifi"]) == (False, False, None)
        assert visitor.get("/api/deltagare/wifi.svg").status_code == 403
        assert visitor.get(photo).status_code == 404
        people = visitor.get(DRIVERS + "/list")
        assert people.is_success
        for row in people.json():
            assert row["driver"]["name"] is None and row["driver"]["photo"] is None
        now = drift.Now.model_validate(visitor.get(DRIFT + "/now").json())
        assert (now.meet_id, now.clock.time, now.legs) == (MEET, "08:03", down.legs)
        assert visitor.get(DRIFT + "/package").json()["places"] == places

    for hub, name in zip((pi, cloud), networks, strict=True):
        traffic_only(TestClient(hub.app, client=ON_THE_MEET, headers=PROXIED))
        outside = TestClient(hub.app, client=CLOUD)
        traffic_only(outside)
        assert outside.post("/api/hub/login", json={"pin": PIN}).is_success
        inside = outside.get("/api/deltagare").json()
        assert inside["logged_in"] and inside["full"] and inside["wifi"]["name"] == name
        assert outside.get("/api/deltagare/wifi.svg").is_success
        if hub is pi:
            assert outside.get(photo).content == PNG
        assert outside.post("/api/hub/logout").is_success
        traffic_only(outside)


def test_a_driftandring_on_the_pi_is_a_proposal_in_the_cloud(
    cloud: TestClient, tmp_path: Path
) -> None:
    """4.4 over Synk: the change goes up as a proposal, and Ta med comes back down."""
    pi = started(pi_for(cloud, tmp_path), cloud)
    package = pi.get(DRIFT + "/package").json()
    train = package["trains"][0]["id"]
    made = pi.post(DRIFT + "/changes", json={"change": {"kind": "cancel", "train": train}})
    assert made.status_code == 200, made.text
    follower(pi).push()
    [proposal] = cloud.get(f"{API}/meets/{MEET}/proposals").json()
    assert proposal["status"] == "waiting"
    assert (
        cloud.post(
            f"{API}/meets/{MEET}/proposals/{proposal['id']}/take",
            json={"revision": revision(cloud)},
        ).status_code
        == 200
    )
    follower(pi).push()
    [change] = drift.Now.model_validate(pi.get(DRIFT + "/now").json()).changes
    assert change.proposal == drift.ProposalStatus.TAKEN


def test_after_a_break_the_pi_goes_on_from_the_clouds_acknowledgement(
    cloud: TestClient, tmp_path: Path
) -> None:
    """A Pi that starts again knows nothing of what the cloud has: it asks, and sends the rest,
    with no gap and nothing twice."""
    pi = started(pi_for(cloud, tmp_path), cloud)
    follower(pi).push()
    for time_of_day in ("07:00", "08:00", "09:00"):
        assert (
            pi.post(DRIFT + "/clock", json={"action": "jump", "time": time_of_day}).status_code
            == 200
        )
    again = Follower(
        follower(pi).links,
        follower(pi).versions,
        follower(pi).hello,
        follower(pi).call,
        runs=follower(pi).runs,
    )
    assert again.push() == count(pi) == count(cloud)
    mirror = cloud.app.state.running.mirror(MEET, 1)  # type: ignore[attr-defined]
    up = [e.seq for e in mirror.events_after(mirror.current(), 0)]
    assert up == list(range(1, len(up) + 1))


def test_original_follows_the_published_duty_and_the_home(
    cloud: TestClient, tmp_path: Path
) -> None:
    meet = f"{API}/meets/{MEET}"
    draft = cloud.get(meet).json()
    duty = draft["package"]["duties"][0]["id"]
    path = f"{meet}/duties/{duty}/original.pdf"
    assert cloud.post(path, params={"revision": draft["revision"]}, content=PDF).status_code == 200
    assert publish_draft(cloud, meet).status_code == 201
    pi = pi_for(cloud, tmp_path)
    assert link(pi, cloud).status_code == 200
    private = f"{SYNC}/meets/{MEET}/versions/2/originals/{duty}"
    assert TestClient(cloud.app).get(private).status_code in (401, 426)

    def drive(hub: TestClient, version: int, expected: bytes) -> None:
        assert start_meet(hub, meet=MEET, version=version).status_code == 201
        driver = phone(hub.app, hub, "Anna")
        route = DRIFT + "/drivers"
        marker = driver.post(route + "/claim", json={"kind": "duty", "id": duty}).headers[
            "X-TrainMeet-Assignment"
        ]
        pdf = driver.get(f"{route}/original.pdf?assignment={marker}")
        assert pdf.status_code == 200 and pdf.content == expected

    # The Pi has its own copy of the original for the driver's published duty.
    drive(pi, 2, PDF)
    other = pi_for(cloud, tmp_path / "other")
    assert link(other, cloud).status_code == 200
    assert other.post(f"/api/hub/cloud/{MEET}/take").status_code == 200
    assert other.get(path).content == PDF
    revision = other.get(meet).json()["revision"]
    assert other.post(path, params={"revision": revision}, content=OTHER_PDF).status_code == 200
    assert publish_draft(other, meet).status_code == 201
    follow(other)
    # The published file must have travelled up before the draft is returned.
    drive(cloud, 3, OTHER_PDF)
    assert other.post(f"/api/hub/cloud/{MEET}/back").status_code == 200
    assert cloud.get(path).content == OTHER_PDF


def test_the_meets_home_moves_to_the_pi_and_back(cloud: TestClient, tmp_path: Path) -> None:
    """Träffens hem (H35, SYNK-03, SYNK-16): the Pi takes the home with one button and the
    cloud only looks; the Pi publishes and the cloud follows; after the meet the home goes back
    with what was changed, and the Pi follows again. Never two version 2."""
    pi = pi_for(cloud, tmp_path)
    assert link(pi, cloud).status_code == 200
    taken = pi.post(f"/api/hub/cloud/{MEET}/take")
    assert taken.status_code == 200, taken.text
    [seen] = taken.json()
    assert seen["home_here"] is True
    # The draft came along, and the cloud only looks now.
    down = planning.Draft.model_validate(pi.get(f"{API}/meets/{MEET}").json())
    up = planning.Draft.model_validate(cloud.get(f"{API}/meets/{MEET}").json())
    assert down.package == up.package and down.sources == up.sources
    refused = publish_draft(cloud)
    assert refused.status_code == 409 and "Träffens hem är Pi:n hemma" in refused.json()["detail"]
    home = sync.Home.model_validate(cloud.get(f"{SYNC}/meets/{MEET}/home").json())
    assert (home.hub_name, home.here, home.generation) == ("Pi:n hemma", False, 1)
    assert cloud.post(f"{SYNC}/meets/{MEET}/code").status_code == 409, "codes only at the home"
    # The Pi changes and publishes version 2; the cloud follows it, byte for byte.
    place = down.package.places[0].id if down.package else ""
    changed = pi.post(
        f"{API}/meets/{MEET}/changes",
        json={
            "revision": down.revision,
            "changes": [{"kind": "place", "place": place, "phone": "555"}],
        },
    )
    assert changed.status_code == 200, changed.text
    publication = {"revision": changed.json()["revision"], "change_note": "Telefon 555"}
    assert pi.post(f"{API}/meets/{MEET}/versions", json=publication).status_code == 201
    follow(pi)
    up_versions = cloud.get(f"{API}/meets/{MEET}/versions").json()
    down_versions = pi.get(f"{API}/meets/{MEET}/versions").json()
    assert [v["checksum"] for v in up_versions] == [v["checksum"] for v in down_versions]
    assert len(up_versions) == 2
    assert up_versions[-1]["publication"] == {
        "author": "Administratör",
        "hub_name": "Pi:n hemma",
        "change_note": publication["change_note"],
    }
    assert "change_note" not in TestClient(cloud.app).get(f"{API}/meets/{MEET}/versions").text
    # Lämna tillbaka: the cloud has what the Pi changed, and is the home again.
    back = pi.post(f"/api/hub/cloud/{MEET}/back")
    assert back.status_code == 200, back.text
    assert back.json()[0]["home_here"] is False
    after = planning.Draft.model_validate(cloud.get(f"{API}/meets/{MEET}").json())
    assert after.package is not None
    assert next(p.phone for p in after.package.places if p.id == place) == "555"
    assert pi.post(f"{API}/meets/{MEET}/versions", json={"revision": 0}).status_code == 409, (
        "the Pi only looks now"
    )
    [summary] = [s for s in pi.get(API + "/meets").json() if s["meet"]["id"] == MEET]
    assert summary["home"] == "Molnet"
    changed = cloud.post(
        f"{API}/meets/{MEET}/changes",
        json={
            "revision": after.revision,
            "changes": [{"kind": "place", "place": place, "phone": "556"}],
        },
    )
    assert changed.status_code == 200
    assert publish_draft(cloud).status_code == 201
    follow(pi)
    assert [v["number"] for v in pi.get(f"{API}/meets/{MEET}/versions").json()] == [1, 2, 3]


def test_two_pis_cannot_take_the_same_home_generation(
    cloud: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """SYNK-03 and SYNK-16: the owner and generation change in one transaction. Two Pis may
    export the same draft concurrently, but only one different hub gets the home bundle."""
    pis = [pi_for(cloud, tmp_path / name) for name in ("a", "b")]
    for pi_client in pis:
        assert link(pi_client, cloud).status_code == 200
    keys = [follower(pi_client).links.reaches()[0].key for pi_client in pis]

    original_export = Planning.export
    exported = Barrier(2)

    def export_together(self: Planning, meet: str) -> Any:
        result = original_export(self, meet)
        exported.wait(timeout=5)
        return result

    monkeypatch.setattr(Planning, "export", export_together)

    def take(key: str) -> Any:
        direct = TestClient(cloud.app)
        return direct.post(
            f"{SYNC}/meets/{MEET}/home/take",
            headers={"Authorization": f"Bearer {key}", sync.HEADER: sync.PROTOCOL},
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        answers = list(pool.map(take, keys))
    monkeypatch.setattr(Planning, "export", original_export)

    assert sorted(answer.status_code for answer in answers) == [200, 409]
    winner = next(index for index, answer in enumerate(answers) if answer.status_code == 200)
    loser = 1 - winner
    assert sync.HomeBundle.model_validate(answers[winner].json()).generation == 1
    assert "Träffens hem är" in answers[loser].json()["detail"]

    at_cloud = sync.Home.model_validate(cloud.get(f"{SYNC}/meets/{MEET}/home").json())
    assert (at_cloud.generation, at_cloud.hub_id) == (
        1,
        follower(pis[winner]).hello().hub_id,
    )
    again = take(keys[winner])
    assert again.status_code == 200
    assert sync.HomeBundle.model_validate(again.json()).generation == 1
    assert take(keys[loser]).status_code == 409


def test_equal_generation_with_another_owner_makes_the_pi_follow(
    cloud: TestClient, tmp_path: Path
) -> None:
    """An upgraded Pi can already have the split ownership that the atomic move prevents. The
    connected cloud is authoritative, also when the generation number is equal."""
    pi_client = pi_for(cloud, tmp_path)
    assert link(pi_client, cloud).status_code == 200
    following = follower(pi_client)
    [reach] = following.links.reaches()
    me = following.hello()
    assert following.homes is not None
    following.homes.move(MEET, me.hub_id, me.hub_name, 1)
    told = sync.Home(
        meet=MEET,
        hub_id="hub-annan",
        hub_name="Den vinnande Pi:n",
        here=False,
        generation=1,
    )
    listed = sync.VersionList(
        meet=MEET,
        meet_name="Värnamo Moduldagar",
        versions=[],
        mark="lika-generation",
        home=told,
    )

    assert following._home_here(reach, listed) is False
    kept = following.homes.home(MEET, me.hub_id, me.hub_name)
    assert (kept.here, kept.hub_id, kept.generation) == (False, told.hub_id, 1)


def test_the_cloud_takes_the_home_back_from_a_silent_pi(cloud: TestClient, tmp_path: Path) -> None:
    """Ta tillbaka hem hit: when the Pi with the home is gone, the cloud takes it back with a
    new generation; what the Pi sends from the old one is refused, and it learns the new home."""
    pi = pi_for(cloud, tmp_path)
    assert link(pi, cloud).status_code == 200
    assert pi.post(f"/api/hub/cloud/{MEET}/take").status_code == 200
    taken = cloud.post(f"{SYNC}/meets/{MEET}/home/reclaim")
    assert taken.status_code == 200 and taken.json()["here"] is True
    assert taken.json()["generation"] == 2
    assert pi.post(f"/api/hub/cloud/{MEET}/back").status_code == 409
    follow(pi)
    [seen] = pi.get("/api/hub/cloud").json()
    assert seen["home_here"] is False
    assert pi.post(f"{API}/meets/{MEET}/versions", json={"revision": 0}).status_code == 409
    assert publish_draft(cloud).status_code in (201, 409)


def test_while_the_pi_is_home_its_driftandringar_are_proposals_there(
    cloud: TestClient, tmp_path: Path
) -> None:
    """4.4 at the meet's home: the Pi's own Planering gets the proposal, the cloud's does not."""
    pi = pi_for(cloud, tmp_path)
    assert link(pi, cloud).status_code == 200
    assert pi.post(f"/api/hub/cloud/{MEET}/take").status_code == 200
    assert pi.post(DRIFT + "/start", json={"meet": MEET, "version": 1}).status_code == 201
    train = pi.get(DRIFT + "/package").json()["trains"][0]["id"]
    assert (
        pi.post(DRIFT + "/changes", json={"change": {"kind": "cancel", "train": train}}).status_code
        == 200
    )
    follower(pi).push()
    assert [p["status"] for p in pi.get(f"{API}/meets/{MEET}/proposals").json()] == ["waiting"]
    assert cloud.get(f"{API}/meets/{MEET}/proposals").json() == []


def test_a_silent_follower_shows_the_clock_at_the_last_contact(
    cloud: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Visitors may arrive long after the connection was lost (#900, H8, H72)."""
    pi = started(pi_for(cloud, tmp_path), cloud)
    assert pi.post(DRIFT + "/clock", json={"action": "jump", "time": "08:00"}).is_success
    assert pi.post(DRIFT + "/clock", json={"action": "start"}).is_success
    follower(pi).push()
    assert start_meet(cloud, meet=MEET).is_success

    def picture() -> drift.Now:
        return drift.Now.model_validate(cloud.get(DRIFT + "/now").json())

    first = picture()
    assert first.leader and first.clock.running
    client, headers = join(cloud)
    assign = DRIFT + "/clients/view"
    assert cloud.post(assign, json={"client_id": client, "view": "clock_digital"}).is_success
    current = first.leader.heard + timedelta(seconds=20)
    monkeypatch.setattr("drift.store.now_utc", lambda: current)
    # A heartbeat without events confirms a later time than the clock start.
    length = count(cloud)
    assert follower(pi).push() == length
    recent = picture()
    assert recent.leader and recent.leader.silent == 0
    assert recent.clock.seconds > first.clock.seconds
    current += timedelta(seconds=44, microseconds=999999)
    assert picture().clock.seconds > recent.clock.seconds
    fresh = on_screen(cloud, headers)
    assert fresh.clock == picture().clock and not fresh.leader_silent
    assert "leader_silent" not in fresh.model_fields_set
    current += timedelta(microseconds=1)
    at_limit = picture()
    assert at_limit.leader and at_limit.leader.silent == 45
    assert at_limit.clock == recent.clock
    clock = on_screen(cloud, headers)
    assert clock.leader_silent and clock.clock == recent.clock and clock.clock.running
    assert clock.now is None and clock.stop_reason is None
    current += timedelta(hours=1)
    assert picture().clock == recent.clock and count(cloud) == length
    assert cloud.post(assign, json={"client_id": client, "view": "tracks"}).is_success
    tracks = on_screen(cloud, headers)
    assert tracks.leader_silent and tracks.clock == recent.clock
    assert tracks.now and tracks.now.leader is None and tracks.now.clock == tracks.clock

    # The Pi stayed in charge. Its stop, never seen by the cloud, comes through now.
    assert pi.post(DRIFT + "/clock", json={"action": "stop"}).is_success
    follower(pi).push()
    again = picture()
    assert again.leader and again.leader.silent == 0
    assert not again.clock.running
    assert again.clock.time == pi.get(DRIFT + "/now").json()["clock"]["time"]
    resumed = on_screen(cloud, headers)
    assert not resumed.leader_silent and resumed.clock == again.clock
    assert resumed.now and resumed.now.clock == again.clock


def test_takeover_requires_the_same_silence_even_if_the_pi_goes_quiet_twice(
    cloud: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An answer on its way from Nu must not overrule a Pi that has made contact (#898)."""
    pi = started(pi_for(cloud, tmp_path), cloud)
    assert pi.post(DRIFT + "/clock", json={"action": "jump", "time": "08:00"}).is_success
    follower(pi).push()
    assert start_meet(cloud, meet=MEET).is_success
    first = drift.Now.model_validate(cloud.get(DRIFT + "/now").json())
    assert first.leader and first.leader.silent < 45
    current = first.leader.heard + timedelta(seconds=44, microseconds=999999)
    monkeypatch.setattr("drift.store.now_utc", lambda: current)
    take = DRIFT + "/takeover"
    name = {"confirm": first.name}
    assert cloud.post(take, json=name).status_code == 409
    old = {**name, "heard": first.leader.heard.isoformat()}
    assert cloud.post(take, json=old).status_code == 409

    # The form first appeared, but the Pi got through before the dispatcher did.
    current += timedelta(seconds=1)
    assert cloud.get(DRIFT + "/now").json()["leader"]["silent"] == 45
    # Even an empty push is contact. The Pi can be running a quiet meet.
    history = count(cloud)
    assert follower(pi).push() == history
    assert count(cloud) == history
    assert cloud.post(take, json=old).status_code == 409
    current += timedelta(seconds=45)
    assert pi.post(DRIFT + "/clock", json={"action": "jump", "time": "08:03"}).is_success
    follower(pi).push()
    before = count(cloud)
    assert cloud.post(take, json=old).status_code == 409
    assert cloud.post(take, json=name).status_code == 409
    current += timedelta(seconds=45)
    stale = cloud.post(take, json=old)
    assert stale.status_code == 409 and "kontakt" in stale.json()["detail"]
    assert count(cloud) == before
    again = drift.Now.model_validate(cloud.get(DRIFT + "/now").json())
    assert again.leader and again.leader.silent == 45
    assert again.clock.time == "08:03" and again.run_key == first.run_key
    assert again.leader.heard != first.leader.heard
    fresh = {**name, "heard": again.leader.heard.isoformat()}
    assert cloud.post(take, json=fresh).status_code == 200
    assert cloud.post(take, json=fresh).status_code == 409
    assert count(cloud) == before + 1


def test_ta_over_i_molnet_and_the_pi_follows_when_it_comes_back(
    cloud: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Ta över i molnet (TRAFIK-08, H8, H9, SYNK-14): only by hand, with the meet's name; the
    cloud leads with a higher epoch and the clock stopped. The Pi that comes back follows, and
    what it did meanwhile is set aside, never applied."""
    pi = started(pi_for(cloud, tmp_path), cloud)
    assert pi.post(DRIFT + "/clock", json={"action": "jump", "time": "08:00"}).status_code == 200
    follower(pi).push()
    assert start_meet(cloud, meet=MEET).status_code == 201
    leader = drift.Now.model_validate(cloud.get(DRIFT + "/now").json()).leader
    assert leader
    silent = leader.heard + timedelta(seconds=45)
    monkeypatch.setattr("drift.store.now_utc", lambda: silent)
    wrong = cloud.post(DRIFT + "/takeover", json={"confirm": "Fel träff"})
    assert wrong.status_code == 422 and "Värnamo Moduldagar" in wrong.json()["detail"]
    taken = drift.DriftEvent.model_validate(
        cloud.post(DRIFT + "/takeover", json={"confirm": "värnamo moduldagar"}).json()
    )
    assert (taken.kind, taken.epoch, taken.data["hub_name"]) == ("leader.taken", 1, "Molnet")
    led = drift.Now.model_validate(cloud.get(DRIFT + "/now").json())
    assert led.leader is None and not led.clock.running and led.clock.time == "08:00"
    assert (
        cloud.post(DRIFT + "/takeover", json={"confirm": "Värnamo Moduldagar"}).status_code == 409
    )
    # The Pi was cut off and went on deciding; when it calls again, the cloud has taken over.
    assert pi.post(DRIFT + "/clock", json={"action": "jump", "time": "09:00"}).status_code == 200
    follower(pi).push()
    after = drift.Now.model_validate(pi.get(DRIFT + "/now").json())
    assert after.leader is not None and after.leader.hub_name == "Molnet"
    assert after.clock.time == "08:00", "the cloud's word, not the Pi's own"
    refused = pi.post(DRIFT + "/clock", json={"action": "start"})
    assert refused.status_code == 409 and "leder träffen" in refused.json()["detail"]
    store = pi.app.state.running.store  # type: ignore[attr-defined]
    assert store.set_aside(store.current()) >= 1
    [seen] = pi.get("/api/hub/cloud").json()
    assert "Molnet tog över träffen." in seen["problem"]
    # From here the Pi follows the cloud.
    assert cloud.post(DRIFT + "/clock", json={"action": "jump", "time": "10:00"}).status_code == 200
    follower(pi).pull()
    up = drift.Now.model_validate(cloud.get(DRIFT + "/now").json())
    down = drift.Now.model_validate(pi.get(DRIFT + "/now").json())
    assert (down.clock.time, down.legs) == (up.clock.time, up.legs) and up.clock.time == "10:00"
    last = cloud.app.state.running.store  # type: ignore[attr-defined]
    assert last.events_after(last.current(), 0)[-1].epoch == 1

"""H35, SYNK-03 and SYNK-16. A move cannot leave two different version numbers alike."""

from __future__ import annotations

import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from hub.tests.test_outside_proposals import admit, join, offers
from hub.tests.test_planering import API, DRIFT, MEET
from hub.tests.test_proposal_recovery import add, running
from hub.tests.test_synk import SYNC, cloud, follow, follower, link, pi_for  # noqa: F401
from planering.store import Planning
from synk.follower import Unreachable
from synk.store import Versions

PLAN = f"{API}/meets/{MEET}"
COPIES = PLAN + "/versions"
CLOUD = "/api/hub/cloud"
TAKE = f"{CLOUD}/{MEET}/take"
BACK = f"{CLOUD}/{MEET}/back"
FORGET = f"{CLOUD}/{MEET}/disconnect"
HOME = f"{SYNC}/meets/{MEET}/home"


def edit(who: TestClient, phone: str) -> int:
    draft = who.get(PLAN).json()
    place = draft["package"]["places"][0]["id"]
    changed = who.post(
        PLAN + "/changes",
        json={"revision": draft["revision"], "changes": [{"place": place, "phone": phone}]},
    )
    assert changed.is_success, changed.text
    return int(changed.json()["revision"])


def publish(who: TestClient, phone: str) -> int:
    response = who.post(
        COPIES, json={"revision": edit(who, phone), "change_note": "Telefon " + phone}
    )
    assert response.status_code == 201, response.text
    return int(response.json()["number"])


@pytest.fixture
def pi(cloud: TestClient, tmp_path: Path) -> TestClient:  # noqa: F811
    here = pi_for(cloud, tmp_path)
    assert link(here, cloud).is_success
    return here


def test_take_fetches_a_version_published_since_the_last_poll(
    cloud: TestClient,  # noqa: F811
    pi: TestClient,
) -> None:
    assert publish(cloud, "411") == 2
    assert len(pi.get(COPIES).json()) == 1
    assert pi.post(TAKE).is_success
    assert pi.get(COPIES).json() == cloud.get(COPIES).json()
    assert publish(pi, "412") == 3
    follow(pi)
    assert [v["number"] for v in cloud.get(COPIES).json()] == [1, 2, 3]


def test_retry_does_not_replace_the_new_draft_on_the_pi(
    pi: TestClient,
) -> None:
    assert pi.post(TAKE).is_success
    edit(pi, "418")
    before = pi.get(PLAN).json()
    assert pi.post(TAKE).is_success
    assert pi.get(PLAN).json() == before


def test_lost_bundle_does_not_allow_planning_before_it_arrives(
    cloud: TestClient,  # noqa: F811
    pi: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    real = follower(pi).call

    def drop(
        method: str, url: str, headers: Mapping[str, str], body: bytes | None, timeout: float
    ) -> tuple[int, bytes]:
        status, data = real(method, url, headers, body, timeout)
        if "/home/take" in url:
            assert status == 200
            raise Unreachable()
        return status, data

    with monkeypatch.context() as broken:
        broken.setattr(follower(pi), "call", drop)
        assert not pi.post(TAKE).is_success
    assert not cloud.get(HOME).json()["here"]
    follow(pi)
    [waiting] = pi.get(CLOUD).json()
    assert not waiting["home_here"]
    assert waiting["home_pending"]
    assert pi.post(FORGET).status_code == 409
    assert pi.post(TAKE).is_success
    assert pi.get(PLAN).json()["package"] == cloud.get(PLAN).json()["package"]
    [moved] = pi.get(CLOUD).json()
    assert moved["home_here"]
    assert not moved["home_pending"]
    # A tab opened before the move may still offer Koppla bort.
    assert pi.post(FORGET).status_code == 409
    assert pi.post(BACK).is_success
    assert pi.post(FORGET).json() == []


@pytest.mark.parametrize("publication", [False, True])
def test_changes_during_export_stop_the_move(
    cloud: TestClient,  # noqa: F811
    pi: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    publication: bool,
) -> None:
    # A publication does not change the draft revision.
    edited = edit(cloud, "421")
    export = Planning.export

    def during(self: Planning, meet: str) -> Any:
        copied = export(self, meet)
        if publication:
            assert cloud.post(COPIES, json={"revision": edited}).is_success
        else:
            edit(cloud, "422")
        return copied

    with monkeypatch.context() as changing:
        changing.setattr(Planning, "export", during)
        assert pi.post(TAKE).status_code == 409
    assert cloud.get(HOME).json()["here"]
    [refused] = pi.get(CLOUD).json()
    assert not refused["home_here"] and not refused["home_pending"]
    assert pi.post(TAKE).is_success
    assert pi.get(COPIES).json() == cloud.get(COPIES).json()
    assert pi.get(PLAN).json()["package"] == cloud.get(PLAN).json()["package"]


def test_a_failed_package_download_does_not_move_the_home(
    cloud: TestClient,  # noqa: F811
    pi: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert publish(cloud, "411") == 2
    real = follower(pi).call

    def missing(
        method: str, url: str, headers: Mapping[str, str], body: bytes | None, timeout: float
    ) -> tuple[int, bytes]:
        if method == "GET" and url.endswith("/versions/2"):
            return 503, b""
        return real(method, url, headers, body, timeout)

    with monkeypatch.context() as broken:
        broken.setattr(follower(pi), "call", missing)
        assert pi.post(TAKE).status_code == 409
    assert cloud.get(HOME).json()["here"]
    assert pi.post(TAKE).is_success
    assert pi.get(COPIES).json() == cloud.get(COPIES).json()


def test_a_reclaim_just_before_adoption_keeps_the_newer_owner_and_the_local_copy(
    cloud: TestClient,  # noqa: F811
    pi: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert pi.post(TAKE).is_success
    edit(pi, "411")
    assert pi.post(BACK).is_success
    before = pi.get(PLAN).json()
    edit(cloud, "412")
    adopt = Planning.adopt

    def delayed(self: Planning, *args: Any, **kwargs: Any) -> Any:
        # The transfer reply was correct when checked. A newer move reached the
        # Pi between the last check and acquiring the local SQLite writer.
        assert cloud.post(HOME + "/reclaim").is_success
        follow(pi)
        return adopt(self, *args, **kwargs)

    monkeypatch.setattr(Planning, "adopt", delayed)
    assert pi.post(TAKE).status_code == 409
    assert not pi.get(CLOUD).json()[0]["home_here"]
    assert pi.get(PLAN).json() == before
    assert cloud.get(HOME).json()["here"]


def test_a_late_poll_cannot_reverse_a_newer_home_move(pi: TestClient) -> None:
    homes = follower(pi).homes
    assert homes is not None
    homes.move(MEET, "new", "Nya hemmet", 4)
    homes.move(MEET, "old", "Äldre svar", 2)
    assert homes.home(MEET, "new", "Nya hemmet").generation == 4


@pytest.mark.parametrize("failure", ["stop", "false_ok", "withdraw", "receipt"])
def test_hand_back_needs_the_actual_version_with_its_receipt(
    cloud: TestClient,  # noqa: F811
    pi: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    failure: str,
) -> None:
    assert pi.post(TAKE).is_success
    real = follower(pi).call

    def missing(
        method: str, url: str, headers: Mapping[str, str], body: bytes | None, timeout: float
    ) -> tuple[int, bytes]:
        if method == "POST" and url.endswith("/versions"):
            if failure == "receipt":
                assert body
                sent = json.loads(body)
                sent.pop("publication")
                return real(method, url, headers, json.dumps(sent).encode(), timeout)
            return (200 if failure == "false_ok" else 503), b""
        return real(method, url, headers, body, timeout)

    with monkeypatch.context() as broken:
        broken.setattr(follower(pi), "call", missing)
        if failure == "withdraw":
            assert pi.post(COPIES + "/1/withdraw").is_success
        else:
            assert publish(pi, "411") == 2
        response = pi.post(BACK)
        assert response.status_code == 409, response.text
        assert not cloud.get(HOME).json()["here"]
        [blocked] = pi.get(CLOUD).json()
        assert blocked["home_here"] and not blocked["home_pending"]
        edit(pi, "412")  # not yet offered to the cloud, so planning can continue
    assert pi.post(BACK).is_success
    assert cloud.get(COPIES).json() == pi.get(COPIES).json()
    assert cloud.get(PLAN).json()["revision"] == pi.get(PLAN).json()["revision"]


@pytest.mark.parametrize("what", ["draft", "version", "withdraw"])
def test_edit_before_sending_back_stops_the_move(
    cloud: TestClient,  # noqa: F811
    pi: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    what: str,
) -> None:
    assert pi.post(TAKE).is_success
    revision = edit(pi, "411")
    export = Planning.export

    def during(self: Planning, meet: str) -> Any:
        copied = export(self, meet)
        if what == "draft":
            edit(pi, "412")
        elif what == "withdraw":
            assert pi.post(COPIES + "/1/withdraw").is_success
        else:
            assert pi.post(COPIES, json={"revision": revision}).is_success
        return copied

    with monkeypatch.context() as changing:
        changing.setattr(Planning, "export", during)
        assert pi.post(BACK).status_code == 409
    assert not cloud.get(HOME).json()["here"]
    assert pi.post(BACK).is_success
    assert cloud.get(COPIES).json() == pi.get(COPIES).json()
    assert cloud.get(PLAN).json()["revision"] == pi.get(PLAN).json()["revision"]


@pytest.mark.parametrize("delivered", [False, True])
def test_no_local_publication_while_the_return_is_unconfirmed(
    cloud: TestClient,  # noqa: F811
    pi: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    delivered: bool,
) -> None:
    assert pi.post(TAKE).is_success
    revision = edit(pi, "419")
    real = follower(pi).call

    def cannot_write() -> None:
        assert pi.post(COPIES, json={"revision": revision}).status_code == 409
        assert pi.post(COPIES + "/1/withdraw").status_code == 409

    def drop(
        method: str, url: str, headers: Mapping[str, str], body: bytes | None, timeout: float
    ) -> tuple[int, bytes]:
        if "/home/back" in url:
            cannot_write()
            if delivered:
                assert real(method, url, headers, body, timeout)[0] == 200
            raise Unreachable()
        return real(method, url, headers, body, timeout)

    with monkeypatch.context() as broken:
        broken.setattr(follower(pi), "call", drop)
        assert pi.post(BACK).status_code == 409
    cannot_write()
    [waiting] = pi.get(CLOUD).json()
    assert waiting["home_here"] and waiting["home_pending"]
    assert pi.post(FORGET).status_code == 409
    assert cloud.get(HOME).json()["here"] == delivered
    if delivered:
        follow(pi)
    else:
        assert pi.post(BACK).is_success
    [returned] = pi.get(CLOUD).json()
    assert not returned["home_here"] and not returned["home_pending"]
    assert cloud.get(PLAN).json()["revision"] == revision
    assert pi.post(TAKE).is_success
    assert publish(pi, "420") == 2


def test_a_late_version_cannot_reach_the_cloud_after_a_reclaim(
    cloud: TestClient,  # noqa: F811
    pi: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert pi.post(TAKE).is_success
    sending = follower(pi)
    monkeypatch.setattr(sending, "_quietly", lambda reach: None)
    assert publish(pi, "417") == 2

    receive = Versions.receive

    def delayed(self: Versions, *args: Any, **kwargs: Any) -> bool:
        assert cloud.post(HOME + "/reclaim").is_success
        return receive(self, *args, **kwargs)

    monkeypatch.setattr(Versions, "receive", delayed)
    assert pi.post(BACK).status_code == 409
    assert cloud.get(HOME).json()["here"]
    assert len(cloud.get(COPIES).json()) == 1
    assert publish(cloud, "418") == 2


@pytest.mark.parametrize("move", [TAKE, BACK])
@pytest.mark.parametrize("event", ["extra", "station", "drop"])
def test_a_proposal_while_the_home_is_being_packed_stops_the_move(
    pi: TestClient,
    cloud: TestClient,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
    move: str,
    event: str,
) -> None:
    if move == BACK:
        assert pi.post(TAKE).is_success
    assert pi.post(DRIFT + "/start", json={"meet": MEET, "version": 1}).is_success
    change = add(pi) if event == "drop" else ""
    assert follower(pi).push()
    export = Planning.export

    def during(self: Planning, meet: str) -> Any:
        copied = export(self, meet)
        if event == "drop":
            assert pi.post(f"{DRIFT}/changes/{change}/drop").is_success
        elif event == "station":
            admit(pi, join(pi))
        else:
            add(pi)
        assert follower(pi).push()
        return copied

    with monkeypatch.context() as changing:
        changing.setattr(Planning, "export", during)
        refused = pi.post(move)
        assert refused.status_code == 409, refused.text
        assert "förslag" in refused.json()["detail"].lower()
    assert cloud.get(HOME).json()["here"] == (move == TAKE)
    assert pi.post(move).is_success
    target = pi if move == TAKE else cloud
    if event == "station":
        [station] = offers(target)
        assert station["status"] == "waiting"
    else:
        [proposal] = target.get(PLAN + "/proposals").json()
        assert proposal["status"] == ("withdrawn" if event == "drop" else "waiting")


@pytest.mark.parametrize("move", [TAKE, BACK])
def test_keep_a_change_made_between_homes_even_if_the_cloud_has_acked_it(
    pi: TestClient,
    cloud: TestClient,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
    move: str,
) -> None:
    if move == BACK:
        assert pi.post(TAKE).is_success
    assert pi.post(DRIFT + "/start", json={"meet": MEET, "version": 1}).is_success
    assert follower(pi).push()
    real = follower(pi).call
    sent = []

    def transit(
        method: str, url: str, headers: Mapping[str, str], body: bytes | None, timeout: float
    ) -> tuple[int, bytes]:
        crossing = "/home/take" in url or "/home/back" in url
        result = real(method, url, headers, body, timeout) if not crossing or move == TAKE else None
        if crossing:
            # At this point the old draft is frozen and the new home hasn't adopted it.
            sent.append(add(pi))
            admit(pi, join(pi))
            assert follower(pi).push()
        return result if result is not None else real(method, url, headers, body, timeout)

    with monkeypatch.context() as changing:
        changing.setattr(follower(pi), "call", transit)
        assert pi.post(move).is_success
    assert len(sent) == 1
    target = pi if move == TAKE else cloud
    [proposal] = target.get(PLAN + "/proposals").json()
    assert proposal["id"] == sent[0] and proposal["status"] == "waiting"
    assert len(offers(target)) == 1
    assert follower(pi).push()
    assert len(target.get(PLAN + "/proposals").json()) == len(offers(target)) == 1


def test_a_write_started_at_the_former_home_waits_for_the_next_handover(
    pi: TestClient,
    cloud: TestClient,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert pi.post(DRIFT + "/start", json={"meet": MEET, "version": 1}).is_success
    assert follower(pi).push()
    change = add(pi)
    old = running(cloud).planning
    save = old.propose

    def after_move(*args: Any, **kwargs: Any) -> None:
        # The delivery's first ownership check already passed.
        assert pi.post(TAKE).is_success
        save(*args, **kwargs)

    with monkeypatch.context() as moving:
        moving.setattr(old, "propose", after_move)
        assert follower(pi).push()
    assert not cloud.get(HOME).json()["here"]
    assert old.proposals(MEET) == []
    store = running(pi).planning
    store.reject(MEET, change, store.draft(MEET).revision)
    assert pi.post(BACK).is_success
    [seen] = old.proposals(MEET)
    assert (seen.id, seen.status) == (change, "rejected")
    assert pi.post(TAKE).is_success
    assert store.proposals(MEET) == [seen]


def test_reclaim_collects_only_proposals_the_cloud_actually_received(
    pi: TestClient,
    cloud: TestClient,  # noqa: F811
) -> None:
    assert pi.post(TAKE).is_success
    assert pi.post(DRIFT + "/start", json={"meet": MEET, "version": 1}).is_success
    change = add(pi)
    assert follower(pi).push()
    admit(pi, join(pi))  # Not sent up before the Pi disappears.
    assert cloud.get(PLAN + "/proposals").json() == []
    assert cloud.post(HOME + "/reclaim").is_success
    [proposal] = cloud.get(PLAN + "/proposals").json()
    assert (proposal["id"], proposal["status"]) == (change, "waiting")
    assert offers(cloud) == []

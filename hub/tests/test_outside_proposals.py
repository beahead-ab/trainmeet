"""H28 and PLAN-16. Planering must see the outside the dispatcher actually admitted."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from contracts import planning
from contracts.meet import MeetPackage
from contracts.sync import HomeBundle
from drift.store import pending_proposals
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.tests import test_planering, test_synk
from hub.tests.test_planering import API, DRIFT, MEET, publish_draft, run_varnamo
from hub.tests.test_proposal_recovery import interrupted, running
from hub.tests.test_station_exits import ON_THE_MEET, connect
from hub.tests.test_stations import LEKBY, added, couple, outside

hub = test_planering.hub
planned = test_planering.planned
cloud = test_synk.cloud
PLAN = f"{API}/meets/{MEET}"
OFFERS = PLAN + "/station-proposals"


def join(admin: TestClient, given: dict[str, Any] | None = None) -> str:
    station = TestClient(admin.app, client=ON_THE_MEET)
    response = connect(station, name="TKL Lekby", wants=[LEKBY], outside=given or outside())
    assert response.status_code == 201, response.text
    return str(response.json()["client_id"])


def admit(admin: TestClient, client: str) -> None:
    response = admin.post(DRIFT + "/clients/approve", json={"client_id": client, "places": [LEKBY]})
    assert response.status_code == 200 and response.json()["status"] == "approved"


def offers(admin: TestClient) -> list[dict[str, Any]]:
    response = admin.get(OFFERS)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    rows: list[dict[str, Any]] = response.json()
    return rows


def test_only_the_approved_outside_then_a_choice_in_the_next_draft(planned: TestClient) -> None:
    run_varnamo(planned)
    draft = planned.get(PLAN).json()
    first = planned.get(PLAN + "/versions/1").json()
    given = outside()
    given["inside"] = {"private": "utelämnas"}
    given["tracks"][0]["private"] = "utelämnas"
    client = join(planned, given)
    assert offers(planned) == []
    admit(planned, client)
    [offer] = offers(planned)
    assert offer["place"] == LEKBY and offer["place_name"] == "Lekby"
    assert offer["version"] == 1 and offer["status"] == "waiting"
    assert offer["outside"]["station_id"] == "lekby-tkl"
    assert "utelämnas" not in str(offer) and client not in str(offer)
    assert planned.get(PLAN + "/proposals").json() == []
    assert planned.get(PLAN).json() == draft
    # The same client or a second window must not generate two questions.
    admit(planned, client)
    admit(planned, join(planned))
    assert offers(planned) == [offer]
    events = [e for e in planned.get(DRIFT + "/log").json() if e["kind"] == "station.proposed"]
    assert len(events) == 1 and "utelämnas" not in str(events)
    assert events[0]["place"] == LEKBY and events[0]["data"]["outside"] == offer["outside"]
    path = OFFERS + "/" + offer["id"]
    seen = {"revision": draft["revision"]}
    assert TestClient(planned.app).post(path + "/take", json=seen).status_code in (401, 403)
    assert planned.post(path + "/take", json={}).status_code == 422
    taken = planned.post(path + "/take", json=seen)
    assert taken.status_code == 200, taken.text
    new = planning.Draft.model_validate(taken.json())
    assert new.revision == draft["revision"] + 1 and new.package is not None
    [kept] = new.stations
    assert kept.outside.station_id == "lekby-tkl"
    pinned = next(p.station for p in new.package.places if p.id == LEKBY)
    assert pinned is not None and pinned.outside == kept.outside and pinned.version == 1
    [asked] = [q for q in new.questions if q.cause == "station_track"]
    assert "planens spår L" in asked.message
    [answer] = offers(planned)
    assert answer["status"] == "taken" and answer["answered"]
    assert planned.post(path + "/reject", json={"revision": new.revision}).status_code == 409
    solved = planned.post(
        PLAN + "/answers", json={"revision": new.revision, "question": asked.id, "value": "lok"}
    )
    assert solved.status_code == 200
    assert publish_draft(planned).status_code == 201
    second = MeetPackage.model_validate(planned.get(PLAN + "/versions/2").json())
    coupled = next(p.station for p in second.places if p.id == LEKBY)
    assert coupled and coupled.track_map["L"] == "lok" and coupled.outside == kept.outside
    assert planned.get(PLAN + "/versions/1").json() == first
    assert planned.get(DRIFT + "/now").json()["version"] == 1


def test_no_station_proposal_for_a_refused_or_already_pinned_place(planned: TestClient) -> None:
    added(planned, outside())
    assert couple(planned, "lekby-tkl").is_success
    run_varnamo(planned)
    client = join(planned)
    refused = planned.post(DRIFT + "/clients/refuse", json={"client_id": client, "places": [LEKBY]})
    assert refused.is_success, refused.text
    admit(planned, join(planned, outside(3)))
    assert not offers(planned)


def test_late_answer_stops_before_changing_a_source_or_a_coupling(planned: TestClient) -> None:
    run_varnamo(planned)
    seen = {"revision": planned.get(PLAN).json()["revision"]}
    admit(planned, join(planned))
    [offer] = offers(planned)
    path = OFFERS + "/" + offer["id"]
    other = added(planned, outside(3))
    assert other.revision > seen["revision"]
    for action in ("/take", "/reject"):
        conflict = planned.post(path + action, json=seen)
        assert conflict.status_code == 412 and "Granska" in conflict.json()["detail"]
        assert offers(planned) == [offer]
    fresh = {"revision": other.revision}
    # A different version of the same station was uploaded independently.
    assert planned.post(path + "/take", json=fresh).status_code == 409
    assert planned.get(PLAN).json() == other.model_dump(mode="json")
    assert planned.post(path + "/reject", json=fresh).is_success
    admit(planned, join(planned))
    [answer] = offers(planned)
    assert answer["status"] == "rejected" and answer["answered"]
    assert planned.get(PLAN).json() == other.model_dump(mode="json")


def test_recover_the_proposal_at_home_even_after_an_interrupted_sync(
    cloud: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    pi = test_synk.started(test_synk.pi_for(cloud, tmp_path), cloud)
    target = running(cloud)
    monkeypatch.setattr(target.planning, "propose_station", interrupted)
    admit(pi, join(pi))
    assert test_synk.follower(pi).push()
    assert not offers(cloud)
    path = target.mirror(MEET, 1).path
    assert len(pending_proposals(path)) == 1
    with TestClient(
        create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "moln" / "p.db")
    ) as again:
        test_synk.follower(pi).call = test_synk.wire(again)
        assert test_synk.follower(pi).push()
        [restored] = offers(again)
        assert restored["place"] == LEKBY
        assert restored["outside"]["station_id"] == "lekby-tkl"
        assert not pending_proposals(path)


def test_only_unique_station_proposals_from_the_same_meet_can_move(planned: TestClient) -> None:
    run_varnamo(planned)
    admit(planned, join(planned))
    [item] = offers(planned)
    old = {
        "meet": MEET,
        "created": item["made"],
        "generation": 1,
        "draft": planned.get(PLAN).json(),
    }
    assert "station_proposals" not in HomeBundle.model_validate(old).model_dump(mode="json")
    with pytest.raises(ValidationError, match="annan träff"):
        HomeBundle.model_validate({**old, "station_proposals": [{**item, "meet": "other"}]})
    with pytest.raises(ValidationError, match="mer än en gång"):
        HomeBundle.model_validate({**old, "station_proposals": [item, item]})


def test_a_station_proposal_and_its_answer_move_with_the_home(
    cloud: TestClient, tmp_path: Path
) -> None:
    pi = test_synk.started(test_synk.pi_for(cloud, tmp_path), cloud)
    admit(pi, join(pi))
    assert test_synk.follower(pi).push()
    [item] = offers(cloud)
    assert item["status"] == "waiting"
    seen = {"revision": cloud.get(PLAN).json()["revision"]}
    path = OFFERS + "/" + item["id"] + "/take"
    # The proposal moves down before its answer. The old home can only read.
    move = pi.post(f"/api/hub/cloud/{MEET}/take")
    assert move.is_success, move.text
    assert offers(pi) == [item]
    assert cloud.post(path, json=seen).status_code == 409
    taken = pi.post(path, json=seen)
    assert taken.is_success, taken.text
    [answer] = offers(pi)
    assert answer["status"] == "taken"
    # On return the old waiting question must not reappear.
    back = pi.post(f"/api/hub/cloud/{MEET}/back")
    assert back.is_success, back.text
    assert offers(cloud) == [answer]
    assert cloud.get(PLAN).json() == taken.json()
    assert pi.post(path, json=seen).status_code == 409
    assert test_synk.follower(pi).push()
    assert offers(cloud) == [answer]


def test_another_client_or_a_part_cannot_offer_the_station_alone(planned: TestClient) -> None:
    run_varnamo(planned)
    tkl = TestClient(planned.app, client=ON_THE_MEET)
    phone = connect(tkl, kind="tmbox_app", name="Telefonen", wants=[LEKBY], outside=outside())
    admit(planned, phone.raise_for_status().json()["client_id"])
    linked = {**outside(), "parts": [{"id": "p7", "name": "Rotebro"}]}
    client = join(planned, linked)
    assert planned.post(
        DRIFT + "/clients/approve", json={"client_id": client, "places": ["p7"]}
    ).is_success
    assert not offers(planned)
    admit(planned, client)
    [proposal] = offers(planned)
    assert proposal["place"] == LEKBY
    assert proposal["outside"]["parts"][0]["id"] == "p7"

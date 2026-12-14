"""Standardspår per tågslag och färdriktning från Data till Drift (PLAN-26, H69)."""

from datetime import UTC, datetime

from fastapi.testclient import TestClient

from contracts import planning
from contracts.meet import MeetPackage
from drift.engine import Drift
from hub.tests.test_planering import API, MEET, hub, planned, publish_draft, revision, save

__all__ = ["hub", "planned"]

LEK = "p4"
RULES = [
    {"track": "L", "train_type": "G", "towards": "right"},
    {"track": "2", "train_type": "X", "towards": "right"},
    {"track": "L", "train_type": "X", "towards": "left"},
    {"track": "1"},
]


def test_planner_orders_tracks_without_overwriting_the_timetable(planned: TestClient) -> None:
    path = f"{API}/meets/{MEET}/versions"
    save(planned, {"place": LEK, "phone": "317"}).raise_for_status()
    response = save(planned, {"defaults_at": LEK, "default_tracks": RULES})
    assert response.status_code == 200, response.text
    draft = planning.Draft.model_validate(response.json())
    assert draft.package is not None
    station = next(p for p in draft.package.places if p.id == LEK)
    assert station.phone == "317"
    assert [d.model_dump(mode="json", exclude_none=True) for d in station.default_tracks] == RULES
    assert any(
        f.ref == "place:p4.default_tracks" and f.origins[0].source == planning.PLANNER
        for f in draft.facts
    )
    assert publish_draft(planned).status_code == 201
    one = MeetPackage.model_validate(planned.get(path + "/1").json())
    now = datetime(2026, 10, 30, 8, tzinfo=UTC)
    running = Drift(one, [], now=now)
    running.start(now)
    assert running.default_tracks(running.legs["c1"]) == ["2", "1"]
    assert running.default_tracks(running.legs["c10"]) == ["L", "1"]
    assert running.planned_track(running.legs["c1"]) == "1"
    # Remove only the timetable tracks for X 102 and 101 in a second version.
    save(
        planned, *({"call": call, "field": "track", "value": None} for call in ("c2", "c11"))
    ).raise_for_status()
    assert publish_draft(planned).status_code == 201
    two = MeetPackage.model_validate(planned.get(path + "/2").json())
    run = Drift(two, [], now=now)
    run.start(now)
    assert run.planned_track(run.legs["c1"]) == "2"
    assert run.planned_track(run.legs["c10"]) == "L"
    assert run.legs["c1"].arrival.track is None
    run.assigned["c2"] = "1"
    assert run.planned_track(run.legs["c1"]) == "1"
    assert MeetPackage.model_validate(planned.get(path + "/1").json()) == one


def test_only_the_current_plan_can_save_valid_rules(planned: TestClient) -> None:
    change = {"defaults_at": LEK, "default_tracks": RULES}
    first = revision(planned)
    assert save(TestClient(planned.app), change).status_code == 401
    # An ambiguous payload must never be processed as a phone change.
    assert save(planned, {"place": LEK, "default_tracks": RULES}).status_code == 422
    for rules in [[{"track": "3"}], [{"track": "L", "train_type": "unknown"}], [*RULES, RULES[0]]]:
        result = save(
            planned, {"place": LEK, "phone": "321"}, {"defaults_at": LEK, "default_tracks": rules}
        )
        assert result.status_code == 409, result.text
        assert revision(planned) == first
    assert save(planned, change, at=first).status_code == 200
    assert save(planned, {"defaults_at": LEK, "default_tracks": []}, at=first).status_code == 412
    result = save(planned, {"defaults_at": LEK, "default_tracks": []})
    assert result.status_code == 200
    assert (
        next(p for p in result.json()["package"]["places"] if p["id"] == LEK).get(
            "default_tracks", []
        )
        == []
    )

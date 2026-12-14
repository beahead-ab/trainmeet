"""F8, PLAN-22. Planering owns the default, the dispatcher chooses a day for one run."""

from fastapi.testclient import TestClient

from hub.tests.start import start_meet
from hub.tests.test_planering import (
    API,
    DRIFT,
    MEET,
    hub,
    planned,
    publish_draft,
    revision,
    save,
    upload,
)

__all__ = ["hub", "planned"]

PLAN = f"{API}/meets/{MEET}"
READ = {"start_weekday": "mon", "days": 6, "runs_over_midnight": True}
FRIDAY = {"start_weekday": "fri", "days": 3, "runs_over_midnight": True}


def test_start_days_follow_the_published_version_and_the_dispatcher(planned: TestClient) -> None:
    reader = TestClient(planned.app)
    assert publish_draft(planned).status_code == 201
    assert start_meet(planned, meet=MEET).status_code == 201
    first = reader.get(PLAN + "/versions/1").content
    now = planned.get(DRIFT + "/now").json()
    assert now["traffic_day"] == "mon" and now["game_day"] == 1
    saved = save(planned, {"traffic_week": FRIDAY}, {"place": "p4", "phone": "317"})
    assert saved.status_code == 200, saved.text[:250]
    review = reader.get(PLAN).json()
    assert review["imported_week"] == READ
    assert review["meet"]["traffic_week"] == FRIDAY == review["package"]["meet"]["traffic_week"]
    assert review["meet"]["first_date"] == "2026-10-30"
    assert (
        next(f for f in review["facts"] if f["ref"] == "meet.traffic_week")["origins"][0]["source"]
        == "planner"
    )
    assert publish_draft(planned).status_code == 201
    assert save(planned, {"traffic_week": dict(FRIDAY, start_weekday="tue")}).status_code == 200
    listing = reader.get(API + "/meets").json()[0]
    assert listing["meet"]["traffic_week"]["start_weekday"] == "tue"
    assert listing["start_days"] == {"1": "mon", "2": "fri"}
    assert reader.get(PLAN + "/versions/1").content == first
    assert reader.get(PLAN + "/versions/2").json()["meet"]["traffic_week"] == FRIDAY
    assert planned.get(DRIFT + "/now").json()["run_key"] == now["run_key"]
    for choice, expected in (({}, "fri"), ({"traffic_day": "sun"}, "sun"), ({}, "fri")):
        assert start_meet(planned, meet=MEET, version=2, **choice).status_code == 201
        current = reader.get(DRIFT + "/now").json()
        assert (current["traffic_day"], current["game_day"]) == (expected, 1)


def test_a_new_file_keeps_the_planners_choice_and_shows_what_the_file_said(
    planned: TestClient,
) -> None:
    assert save(planned, {"traffic_week": FRIDAY}).status_code == 200
    source = upload(planned, name="Ny fil.json.gz").json()
    applied = planned.post(
        PLAN + "/sources/" + source["source"]["id"] + "/apply", json=source["review"]
    )
    assert applied.status_code == 200, applied.text[:250]
    fresh = planned.get(PLAN).json()
    assert fresh["imported_week"] == READ
    assert fresh["meet"]["traffic_week"] == FRIDAY == fresh["package"]["meet"]["traffic_week"]
    assert (
        save(planned, {"traffic_week": dict(FRIDAY, days=31, runs_over_midnight=False)}).status_code
        == 200
    )
    corrected = planned.get(PLAN).json()
    assert len([c for c in corrected["changes"] if "traffic_week" in c]) == 1
    assert corrected["imported_week"] == READ
    assert corrected["meet"]["traffic_week"] == dict(FRIDAY, days=31, runs_over_midnight=False)


def test_only_a_planner_can_set_a_complete_week_on_the_reviewed_draft(planned: TestClient) -> None:
    original = revision(planned)
    assert save(TestClient(planned.app), {"traffic_week": FRIDAY}, at=original).status_code == 401
    for invalid in (
        {},
        None,
        dict(FRIDAY, start_weekday="fre"),
        dict(FRIDAY, days=0),
        dict(FRIDAY, days=32),
        dict(FRIDAY, days=True),
        dict(FRIDAY, days=1.2),
        dict(FRIDAY, runs_over_midnight=1),
    ):
        assert save(planned, {"traffic_week": invalid}, at=original).status_code == 422
    assert revision(planned) == original
    assert save(planned, {"traffic_week": FRIDAY}, at=original).status_code == 200
    assert save(planned, {"traffic_week": READ}, at=original).status_code == 412
    assert planned.get(PLAN).json()["meet"]["traffic_week"] == FRIDAY

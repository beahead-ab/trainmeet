"""Only changes in the chosen version fall away, including on a follower (H4, H66, F5)."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from contracts import drift
from contracts.meet import MeetPackage, Train
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.running import Running
from hub.tests.test_planering import API, DRIFT, MEET, PIN, publish_draft, revision
from hub.tests.test_synk import cloud, follow, follower, link, pi_for, started, wire

__all__ = ["cloud"]

PLAN = f"{API}/meets/{MEET}"


def train_101(pi: TestClient) -> Train:
    package = MeetPackage.model_validate(pi.get(DRIFT + "/package").json())
    return next(train for train in package.trains if train.number == "101")


def later(pi: TestClient, minutes: int) -> str:
    change = drift.ChangeTimes(train=train_101(pi).id, minutes=minutes)
    made = pi.post(DRIFT + "/changes", json={"change": change.model_dump(mode="json")})
    assert made.status_code == 200, made.text
    return drift.ChangeMade.model_validate(made.json()["data"]).change_id


def restart(pi_dir: Path, cloud: TestClient) -> TestClient:
    app = create_app(BuildInfo(version="0.1.0"), preview_db=pi_dir / "p.db", sync_call=wire(cloud))
    pi = TestClient(app)
    assert pi.post("/api/hub/login", json={"pin": PIN}).is_success
    return pi


@pytest.mark.parametrize("automatic", [False, True])
def test_five_minutes_only_once_on_the_pi(
    cloud: TestClient, tmp_path: Path, automatic: bool
) -> None:
    pi = started(pi_for(cloud, tmp_path), cloud)
    assert train_101(pi).calls[0].departure == "05:10"
    first = later(pi, 5)
    follower(pi).push()
    assert cloud.post(
        f"{PLAN}/proposals/{first}/take", json={"revision": revision(cloud)}
    ).is_success
    # Exercise both arrival orders: the answer first, or the version first.
    if not automatic:
        follower(pi).push()
    assert publish_draft(cloud).status_code == 201
    follow(pi)
    pi = restart(tmp_path / "pi", cloud)
    preview = drift.SwitchPreview.model_validate(pi.get(DRIFT + "/switch/2").json())
    assert preview.changes == [drift.SwitchChange(change_id=first, included=True)]
    running: Running = pi.app.state.running  # type: ignore[attr-defined]
    if automatic:
        assert running.take_small_corrections()
    else:
        request = preview.model_dump(exclude={"changes"})
        assert pi.post(DRIFT + "/switch", json=request).is_success
    now = drift.Now.model_validate(pi.get(DRIFT + "/now").json())
    assert now.version == 2 and now.changes[0].status == drift.ChangeStatus.DROPPED
    assert train_101(pi).calls[0].departure == "05:15"
    assert train_101(restart(tmp_path / "pi", cloud)).calls[0].departure == "05:15"


def test_changes_go_back_with_the_version_when_the_pi_publishes(
    cloud: TestClient, tmp_path: Path
) -> None:
    pi = pi_for(cloud, tmp_path)
    assert link(pi, cloud).is_success
    assert pi.post(f"/api/hub/cloud/{MEET}/take").is_success
    assert pi.post(DRIFT + "/start", json={"meet": MEET, "version": 1}).is_success
    change = later(pi, 5)
    assert pi.post(f"{PLAN}/proposals/{change}/take", json={"revision": revision(pi)}).is_success
    assert publish_draft(pi).status_code == 201
    follow(pi)
    versions = cloud.get(PLAN + "/versions").json()
    assert [v["included_changes"] for v in versions] == [[], [change]]
    assert versions == pi.get(PLAN + "/versions").json()
    assert pi.post(f"/api/hub/cloud/{MEET}/back").is_success
    assert cloud.get(PLAN + "/versions").json() == versions


def test_a_later_answer_is_not_part_of_an_earlier_version(
    cloud: TestClient, tmp_path: Path
) -> None:
    pi = started(pi_for(cloud, tmp_path), cloud)
    first, second, third = later(pi, 5), later(pi, 2), later(pi, 3)
    follower(pi).push()
    assert cloud.post(
        f"{PLAN}/proposals/{first}/take", json={"revision": revision(cloud)}
    ).is_success
    assert publish_draft(cloud).status_code == 201
    assert cloud.post(
        f"{PLAN}/proposals/{second}/take", json={"revision": revision(cloud)}
    ).is_success
    assert publish_draft(cloud).status_code == 201
    follower(pi).push()
    follow(pi)
    for version, included in [(2, {first}), (3, {first, second})]:
        seen = drift.SwitchPreview.model_validate(pi.get(f"{DRIFT}/switch/{version}").json())
        assert {c.change_id for c in seen.changes if c.included} == included
    older = drift.SwitchPreview.model_validate(pi.get(DRIFT + "/switch/2").json())
    request = older.model_dump(include={"revision", "version", "waits_for"})
    assert pi.post(DRIFT + "/switch", json={**request, "drop": [third]}).is_success
    assert train_101(pi).calls[0].departure == "05:17"
    running: Running = pi.app.state.running  # type: ignore[attr-defined]
    assert running.take_small_corrections()
    assert train_101(pi).calls[0].departure == "05:17"
    assert all(
        c.status == drift.ChangeStatus.DROPPED
        for c in drift.Now.model_validate(pi.get(DRIFT + "/now").json()).changes
    )

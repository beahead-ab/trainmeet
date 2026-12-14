"""H82: a deliberate start replaces only the run the dispatcher was looking at."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from typing import Any

import pytest
from fastapi.testclient import TestClient

from hub.tests.test_archives import publish
from hub.tests.test_drift_api import API, PIN, code_of, hub, running
from hub.tests.test_id_login import PUBLIC, back, to_id
from hub.tests.test_id_roles import AUTUMN, PretendIdApi, made, owner, pretend
from hub.tests.test_planering import new_hub
from hub.tests.test_skarmar import on_the_pi
from hub.tests.test_tmbox_web import Tab

__all__ = ["hub", "made", "owner", "pretend", "running"]

START = API + "/start"
NOW = API + "/now"
ARCHIVES = API + "/archives"
PROV = {"version": 1, "traffic_day": "mon", "game_day": 1}


def signed_in(hub: TestClient) -> TestClient:
    assert hub.post("/api/hub/login", json={"pin": PIN}).is_success
    return hub


def current(hub: TestClient) -> str:
    return str(hub.get(API + "/connect").headers["X-TrainMeet-Run"])


def test_lost_first_reply_never_restarts_the_same_meet(hub: TestClient) -> None:
    assert hub.post(START, json=PROV).status_code == 201
    first = current(hub)
    for extra in ({}, {"expected_run": None}, {"expected_run": "a" * 64}):
        stale = hub.post(START, json={**PROV, **extra})
        assert stale.status_code == 412 and "pågående" in stale.json()["detail"]
    assert current(hub) == first
    assert hub.get(ARCHIVES).json() == []


@pytest.mark.parametrize("already", [False, True])
@pytest.mark.parametrize("separate", [False, True])
def test_one_winner_even_for_two_hubs_sharing_files(
    hub: TestClient, tmp_path: Path, already: bool, separate: bool
) -> None:
    if already:
        assert hub.post(START, json=PROV).is_success
    other = signed_in(new_hub(tmp_path) if separate else TestClient(hub.app))
    # Let FastAPI finish constructing both routes before exercising the shared files.
    for client in (hub, other):
        assert client.post(START, json={"version": 1, "expected_run": "?"}).status_code == 422
    choice = {**PROV, "expected_run": current(hub) if already else None}
    ready = Barrier(2, timeout=15)

    def send(client: TestClient) -> int:
        ready.wait()
        return int(client.post(START, json=choice).status_code)

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(send, [hub, other])) == [201, 412]
    assert current(hub) == current(other) != choice["expected_run"]
    assert len(other.get(ARCHIVES).json()) == int(already)


def test_a_late_choice_leaves_new_boxes_and_history_alone_after_reboot(
    running: TestClient, tmp_path: Path
) -> None:
    a = current(running)
    old = {**PROV, "expected_run": a}
    before = running.get(NOW).json()
    assert before["run_key"] == a
    assert running.post(API + "/clock", json={"action": "start"}).is_success
    # Ordinary events don't invalidate a conscious choice to start over.
    assert running.get(NOW).json()["run_key"] == a
    assert running.post(START, json=old).status_code == 201
    b = current(running)
    after = running.get(NOW).json()
    assert b != a and after["run_key"] == b and after["run_started"] != before["run_started"]
    assert all(before[k] == after[k] for k in ("meet_id", "version", "game_day", "traffic_day"))
    code = code_of(running)
    box = Tab(running, "Box Norrby", code)
    assert running.post(
        API + "/clients/assign", json={"client_id": box.client_id, "places": ["nby"]}
    ).is_success
    restarted = signed_in(new_hub(tmp_path))
    assert restarted.post(START, json=old).status_code == 412
    assert current(restarted) == b and code_of(restarted) == code
    (client,) = restarted.get(API + "/clients").json()
    assert client["client_id"] == box.client_id and client["places"] == ["nby"]
    assert len(restarted.get(ARCHIVES).json()) == 1
    assert restarted.post(START, json={**PROV, "expected_run": b}).status_code == 201
    assert current(restarted) not in {a, b}
    assert len(restarted.get(ARCHIVES).json()) == 2
    assert restarted.get(API + "/clients").json() == []


def test_a_late_start_for_another_plan_uses_the_selected_run(
    made: Any, owner: TestClient, tmp_path: Path
) -> None:
    publish(made.state.running, "a", "Äppelby", "41")
    publish(made.state.running, "b", "Björkås", "116")
    assert owner.post(START, json=PROV).is_success
    other = signed_in(new_hub(tmp_path))
    old = {**PROV, "expected_run": current(other)}
    assert owner.post(START, json={**old, "meet": "a"}).status_code == 201
    assert other.post(START, json={**old, "meet": "b"}).status_code == 412
    assert other.get(NOW).json()["meet_id"] == "a"
    assert current(other) == current(owner)
    assert len(owner.get(ARCHIVES).json()) == 1
    assert other.post(START, json={**PROV, "expected_run": current(other)}).status_code == 201
    assert owner.get(NOW).json()["meet_id"] == "provbanan"
    assert len(owner.get(ARCHIVES).json()) == 2


def test_the_public_run_marker_gives_no_rights(
    made: Any, owner: TestClient, pretend: PretendIdApi
) -> None:
    publish(made.state.running, "a", "Äppelby", "41")
    person = TestClient(made, base_url=PUBLIC, follow_redirects=False)
    assert back(person, to_id(person, pretend)).status_code == 303
    pretend.roles = {str(AUTUMN): ["dispatcher"]}
    assert person.post(START, json={**PROV, "meet": "a"}).status_code == 201
    public = TestClient(made).get(NOW)
    assert made.state.running.store.current() not in public.text
    choice = {**PROV, "meet": "a", "expected_run": public.json()["run_key"]}
    pretend.roles = {}
    assert person.post(START, json=choice).status_code == 403
    assert TestClient(made).post(START, json=choice).status_code == 401
    assert current(owner) == choice["expected_run"]
    assert owner.get(ARCHIVES).json() == []


@pytest.mark.parametrize("adjust", [0, -180])
def test_a_stationary_or_adjusted_system_clock_cannot_revive_run_a(
    hub: TestClient, monkeypatch: pytest.MonkeyPatch, adjust: int
) -> None:
    from datetime import UTC, datetime, timedelta

    instant = datetime.now(UTC)
    monkeypatch.setattr("drift.store.now_utc", lambda: instant)
    assert hub.post(START, json=PROV).status_code == 201
    a = current(hub)
    choice = {**PROV, "expected_run": a}
    assert hub.post(API + "/clock", json={"action": "speed", "speed": 6}).is_success
    instant += timedelta(seconds=adjust)
    assert hub.post(START, json=choice).status_code == 201
    b = current(hub)
    assert b != a
    assert hub.post(START, json=choice).status_code == 412
    assert current(hub) == b
    (saved,) = hub.get(ARCHIVES).json()
    assert hub.get(ARCHIVES + "/" + saved["key"]).json()["context"]["clock"]["speed"] == 6
    assert on_the_pi(hub).post("/api/screen/output", json={"output": 1}).is_success
    assert [row["client_id"] for row in hub.get(API + "/clients").json()] == ["screen-utgang-1"]

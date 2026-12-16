"""Small corrections (F5) belong to the run that was selected before the lookup."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from threading import Event

import pytest
from fastapi.testclient import TestClient

from contracts.drift import ChangeTimes
from contracts.planning import NewMeet, Proposal
from core.changes import apply
from drift.tests.test_version import VERSIONS
from hub.running import Running
from hub.tests.start import start_meet
from hub.tests.test_planering import DRIFT, PIN, hub, new_hub

__all__ = ["hub"]


def publish(running: Running, meet: str, *packages: int) -> None:
    assert running.planning.create(NewMeet(name=meet)).meet.id == meet
    for number in packages:
        plan = VERSIONS[number]
        item = plan.meet.model_copy(update={"id": meet})
        version = plan.model_copy(update={"meet": item})
        running.versions.publish(meet, version.model_dump_json().encode())


@pytest.mark.parametrize("lookup", ["versions", "proposals"])
@pytest.mark.parametrize("destination", ["a", "b"])
def test_a_late_result_cannot_change_the_archive_or_the_new_run(
    hub: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, lookup: str, destination: str
) -> None:
    running: Running = hub.app.state.running  # type: ignore[attr-defined]
    # The latest plan of A is a small correction (v2). In B, v2 has been superseded
    # by a change that needs a decision, so neither v2 nor v3 may be taken there.
    publish(running, "a", 1, 3)
    publish(running, "b", 1, 3, 2)
    assert start_meet(hub, meet="a").is_success
    other = new_hub(tmp_path)
    assert other.post("/api/hub/login", json={"pin": PIN}).is_success
    started, resume = Event(), Event()
    latest, proposals = running.latest, running.planning.proposals

    def wait() -> None:
        started.set()
        assert resume.wait(10)

    def pause_latest(meet: str) -> int | None:
        result = latest(meet)
        wait()
        return result

    def pause_proposals(meet: str) -> list[Proposal]:
        result = proposals(meet)
        wait()
        return result

    if lookup == "versions":
        monkeypatch.setattr(running, "latest", pause_latest)
    else:
        monkeypatch.setattr(running.planning, "proposals", pause_proposals)
    with ThreadPoolExecutor(max_workers=1) as pool:
        result = pool.submit(running.take_small_corrections)
        try:
            assert started.wait(10)
            assert start_meet(other, meet=destination).is_success
        finally:
            resume.set()
        taken = result.result(timeout=10)
    (previous,) = other.get(DRIFT + "/archives").json()
    assert previous["version"] == 1
    assert other.get(DRIFT + "/now").json()["version"] == 1
    assert not taken
    assert running.take_small_corrections() is (destination == "a")
    assert other.get(DRIFT + "/now").json()["version"] == (2 if destination == "a" else 1)


def test_small_correction_defers_to_the_dispatcher_instead_of_losing_a_change(
    hub: TestClient,
) -> None:
    running: Running = hub.app.state.running  # type: ignore[attr-defined]
    publish(running, "a", 1)
    assert start_meet(hub, meet="a").is_success
    change = ChangeTimes(train="t105", minutes=-480)
    result = hub.post(DRIFT + "/changes", json={"change": change.model_dump()})
    assert result.is_success
    key = result.json()["data"]["change_id"]
    # 08.00 on the first day becomes midnight in Drift. The five-minute correction
    # alone is small, but the two together would leave the first day.
    first = running.versions.package("a", 1)
    second = apply(first, ChangeTimes(train="t105", minutes=-5), "p1")
    running.versions.publish("a", second.model_dump_json().encode())
    assert not running.take_small_corrections()
    now = hub.get(DRIFT + "/now").json()
    assert now["version"] == 1 and now["changes"][0]["status"] == "applied"
    preview = hub.get(DRIFT + "/switch/2").json()
    assert "Tiderna" in preview["cannot_keep"][key]
    request = {k: preview[k] for k in ("revision", "version", "waits_for")}
    assert hub.post(DRIFT + "/switch", json={**request, "drop": [key]}).is_success
    assert hub.get(DRIFT + "/now").json()["version"] == 2


def test_one_fresh_decision_after_takeover(
    hub: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    running: Running = hub.app.state.running  # type: ignore[attr-defined]
    publish(running, "a", 1, 3)
    assert start_meet(hub, meet="a").is_success
    store = running.store
    run = store.current()
    store.give_way(run, "Pi", store.events_after(run, 0))
    assert not running.take_small_corrections()
    assert store.state(run).version == 1
    leader = store.leader(run)
    assert leader
    monkeypatch.setattr("drift.store.now_utc", lambda: leader[1] + timedelta(seconds=45))
    store.take_over(run, "Molnet")
    assert running.take_small_corrections()
    assert not running.take_small_corrections()
    assert store.state(run).version == 2


def test_mirrored_run_arriving_just_before_the_write(
    hub: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    running: Running = hub.app.state.running  # type: ignore[attr-defined]
    publish(running, "a", 1, 3)
    assert start_meet(hub, meet="a").is_success
    store = running.store
    previous = store.current()
    original = store.take_small_correction

    def when_writing(run_id: str, version: int, included: list[str]) -> bool:
        # Synk can receive a new run for the very same file before calling follow().
        store.receive("next", "Pi", store.events_after(previous, 0))
        return original(run_id, version, included)

    monkeypatch.setattr(store, "take_small_correction", when_writing)
    assert not running.take_small_corrections()
    assert store.current() == "next"
    assert store.state(previous).version == store.state("next").version == 1

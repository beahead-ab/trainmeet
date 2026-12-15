"""Versionsbyte through the Hub with real, isolated Synk and Drift stores (#472)."""

from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from contracts import station
from drift.store import PreviewStore
from drift.tests.test_version import VERSIONS, Action
from hub.running import Running
from hub.tests.start import start_meet
from hub.tests.test_driver_api import phone
from hub.tests.test_planering import DRIFT, MEET, PIN, new_hub


@pytest.fixture
def hub(tmp_path: Path) -> TestClient:
    client = new_hub(tmp_path)
    assert client.post("/api/hub/setup", json={"name": "Hubben", "pin": PIN}).status_code == 201
    running: Running = client.app.state.running  # type: ignore[attr-defined]
    for number in (1, 2):
        original = VERSIONS[number]
        meet = original.meet.model_copy(update={"id": MEET})
        package = original.model_copy(update={"meet": meet})
        running.versions.publish(MEET, package.model_dump_json().encode())
    assert client.post(DRIFT + "/start", json={"meet": MEET, "version": 1}).status_code == 201
    return client


def decision(hub: TestClient) -> dict[str, Any]:
    preview = hub.get(DRIFT + "/switch/2").json()
    assert preview["revision"] == hub.get(DRIFT + "/now").json()["switch_revision"]
    return {key: preview[key] for key in ("revision", "version", "waits_for")}


def test_public_package_belongs_to_the_same_revision_as_now(hub: TestClient) -> None:
    visitor = TestClient(hub.app, client=("192.0.2.1", 1024))
    driver = phone(hub.app, hub, "Bo")

    def read() -> str:
        current = visitor.get(DRIFT + "/now").json()
        package = visitor.get(DRIFT + "/package")
        assert package.headers["cache-control"] == "no-store"
        assert package.headers["X-TrainMeet-Traffic-Day"] == current["traffic_day"]
        assert package.json()["meet"]["id"] == current["meet_id"] == MEET
        assert package.headers.get("X-TrainMeet-Revision") == current["switch_revision"]
        for path in ("/drivers/me", "/drivers/services", "/drivers/instructions"):
            result = driver.get(DRIFT + path)
            assert result.status_code == 200
            assert result.headers.get("X-TrainMeet-Revision") == current["switch_revision"]
        return str(current["switch_revision"])

    first = read()
    assert read() == first
    assert hub.post(DRIFT + "/switch", json=decision(hub)).status_code == 200
    second = read()
    assert first != second
    assert start_meet(hub, meet=MEET).status_code == 201
    driver = phone(hub.app, hub, "Kim")
    assert read() not in {first, second}


@pytest.mark.parametrize("kept", [1, 2])
def test_review_interrupted_switch_before_changing_drift(
    tmp_path: Path, hub: TestClient, kept: int
) -> None:
    switch = hub.post(DRIFT + "/switch", json=decision(hub)).json()
    assert switch["kind"] == "version.switched"
    # Two incomplete histories: only the start marker, or the switch too.
    running: Running = hub.app.state.running  # type: ignore[attr-defined]
    store = running.store
    run = store.current()
    with store._transaction() as db:
        cutoff = switch["seq"] if kept == 2 else switch["seq"] - 1
        db.execute("DELETE FROM preview_event WHERE run_id=? AND seq>?", (run, cutoff))
    restarted = new_hub(tmp_path)
    restarted.post("/api/hub/login", json={"pin": PIN}).raise_for_status()
    saved = restarted.get(DRIFT + "/now").json()
    assert saved["locked"] == "version" and saved["version"] == kept
    history = restarted.get(DRIFT + "/log").json()
    assert history[0]["seq"] == cutoff
    assert restarted.post(DRIFT + "/automation", json={"answer_seconds": 0}).status_code == 409
    assert restarted.get(DRIFT + "/log").json() == history
    restarted.post(DRIFT + "/unlock").raise_for_status()
    now = restarted.get(DRIFT + "/now").json()
    assert now.get("locked") is None and now["version"] == kept
    restarted.post(DRIFT + "/automation", json={"answer_seconds": 0}).raise_for_status()


@pytest.mark.parametrize("partial", [False, True])
def test_log_archived_immediately_after_version_change(hub: TestClient, partial: bool) -> None:
    switch = hub.post(DRIFT + "/switch", json=decision(hub)).json()
    assert switch["kind"] == "version.switched"
    if partial:
        # A follower has received the version change but not transition.done yet.
        running: Running = hub.app.state.running  # type: ignore[attr-defined]
        store = running.store
        run = store.current()
        with store._transaction() as db:
            db.execute("DELETE FROM preview_event WHERE run_id=? AND seq>?", (run, switch["seq"]))
    assert start_meet(hub).status_code == 201
    (item,) = hub.get(DRIFT + "/archives").json()
    log = hub.get(DRIFT + "/archives/" + item["key"]).json()
    assert switch in log["events"]
    assert item["version"] == log["context"]["version"] == 2


def pending(hub: TestClient) -> dict[str, Any]:
    now = hub.get(DRIFT + "/now").json()
    return {"revision": now["switch_revision"], **now["switch"]}


def move(store: PreviewStore, run: str, place: str, action: station.Action, **payload: Any) -> None:
    store.command(
        run,
        station.Command(
            message_id=uuid4().hex,
            client_id=f"tkl-{place}",
            place=place,
            context=store.state(run).context,
            action=action,
            payload=payload,
        ),
    )


def depart(store: PreviewStore, run: str) -> None:
    move(
        store,
        run,
        "nby",
        Action.CLEARANCE_REQUEST,
        call="t103-nby",
        section="s-nby-asn",
        clearance_id="c",
    )
    move(store, run, "asn", Action.CLEARANCE_RESPONSE, clearance_id="c", approved=True)
    move(store, run, "nby", Action.TRAIN_DEPARTED, call="t103-nby")


def make_change(hub: TestClient, **change: str) -> str:
    response = hub.post(DRIFT + "/changes", json={"change": change})
    assert response.status_code == 200, response.text
    return str(response.json()["data"]["change_id"])


@pytest.mark.parametrize("force", [False, True])
def test_behall_never_silently_drops_an_incompatible_change(hub: TestClient, force: bool) -> None:
    # 9101 appears in version 2. In the running plan that number is still free.
    change = make_change(hub, kind="number", train="t105", number="9101")
    seen = hub.get(DRIFT + "/switch/2").json()
    before = hub.get(DRIFT + "/log").json()
    refused = hub.post(DRIFT + "/switch", json={**decision(hub), "force": force})
    assert refused.status_code == 409 and "behålla" in refused.json()["detail"]
    assert hub.get(DRIFT + "/log").json() == before
    assert hub.get(DRIFT + "/now").json()["version"] == 1
    assert seen["cannot_keep"] == {change: "Tågnumret finns redan samma dag."}
    fixed = hub.get(DRIFT + "/switch/2", params={"drop": change}).json()
    assert fixed["cannot_keep"] == {} and fixed["drop"] == [change]
    assert hub.post(DRIFT + "/switch", json={**decision(hub), "drop": [change]}).is_success
    assert hub.get(DRIFT + "/now").json()["version"] == 2


def test_preview_rechecks_a_change_that_relies_on_the_train_being_kept(hub: TestClient) -> None:
    extra = make_change(hub, kind="extra", copy_of="t105", number="9931", departure="11:00")
    note = make_change(hub, kind="note", train=f"x-{extra}", text="Ånglok")
    assert hub.get(DRIFT + "/switch/2").json()["cannot_keep"] == {}
    seen = hub.get(DRIFT + "/switch/2", params={"drop": extra}).json()
    assert seen["cannot_keep"] == {note: "Tåget finns inte i träffen."}
    failed = hub.post(DRIFT + "/switch", json={**decision(hub), "drop": [extra]})
    assert failed.status_code == 409
    accepted = {**decision(hub), "drop": [extra, note]}
    assert hub.post(DRIFT + "/switch", json=accepted).is_success
    assert hub.get(DRIFT + "/now").json()["version"] == 2


@pytest.mark.parametrize("force", [False, True])
def test_a_late_conflict_preserves_the_arrival_and_the_kept_change(
    hub: TestClient, force: bool
) -> None:
    running: Running = hub.app.state.running  # type: ignore[attr-defined]
    store = running.store
    run = store.current()

    depart(store, run)
    assert hub.post(DRIFT + "/switch", json=decision(hub)).json()["kind"] == "version.waiting"
    change = make_change(hub, kind="number", train="t105", number="9101")
    if force:
        assert hub.post(DRIFT + "/switch/force", json=pending(hub)).status_code == 409
    else:
        move(store, run, "asn", Action.TRAIN_ARRIVED, call="t103-asn")
        assert "t103-nby" in store.state(run).arrived
    now = hub.get(DRIFT + "/now").json()
    assert now["version"] == 1 and now["switch"] is None
    assert now["incompatible_switch"] == 2 and now["withdrawn_switch"] is None
    assert now["changes"][0]["status"] == "applied"
    log = hub.get(DRIFT + "/log").json()
    assert [row["data"] for row in log if row["kind"] == "version.called_off"] == [
        {"incompatible_version": 2}
    ]
    assert not any(row["kind"] == "version.switched" for row in log)
    retry = {**decision(hub), "drop": [change], "force": force}
    assert hub.post(DRIFT + "/switch", json=retry).is_success
    after = hub.get(DRIFT + "/now").json()
    assert after["version"] == 2 and after["incompatible_switch"] is None


@pytest.mark.parametrize("force", [False, True])
@pytest.mark.parametrize("replicated", [False, True])
def test_withdrawal_while_waiting(hub: TestClient, force: bool, replicated: bool) -> None:
    running: Running = hub.app.state.running  # type: ignore[attr-defined]
    store = running.store
    run = store.current()

    depart(store, run)
    assert hub.get(DRIFT + "/switch/2").json()["waits_for"] == ["103"]
    assert hub.post(DRIFT + "/switch", json=decision(hub)).json()["kind"] == "version.waiting"
    if replicated:
        target, data = running.versions.stored(MEET, 2)
        assert running.versions.receive(
            target.model_copy(update={"withdrawn": datetime.now(UTC)}), data
        )
    else:
        running.versions.withdraw(MEET, 2)
    if force:
        refused = hub.post(DRIFT + "/switch/force", json=pending(hub))
        assert refused.status_code == 409 and "tillbakadragen" in refused.json()["detail"]
    else:
        move(store, run, "asn", Action.TRAIN_ARRIVED, call="t103-asn")
        assert "t103-nby" in store.state(run).arrived
    now = hub.get(DRIFT + "/now").json()
    assert now["version"] == 1 and now["switch"] is None
    assert now["withdrawn_switch"] == 2 and not now["withdrawn"]
    log = hub.get(DRIFT + "/log").json()
    assert not any(e["kind"] == "version.switched" for e in log)
    assert [e["data"] for e in log if e["kind"] == "version.called_off"] == [
        {"withdrawn_version": 2}
    ]


def test_withdrawal_after_switch_keeps_replay_and_log(hub: TestClient) -> None:
    running: Running = hub.app.state.running  # type: ignore[attr-defined]
    assert hub.post(DRIFT + "/switch", json=decision(hub)).json()["kind"] == "version.switched"
    running.versions.withdraw(MEET, 2)
    now = hub.get(DRIFT + "/now").json()
    assert now["version"] == 2 and now["withdrawn"]
    assert any(e["kind"] == "version.switched" for e in hub.get(DRIFT + "/log").json())
    assert running.versions.package(MEET, 2).meet.id == MEET


@pytest.mark.parametrize("same_meet", [True, False])
def test_new_run_refuses_old_decision(hub: TestClient, same_meet: bool) -> None:
    old = decision(hub)
    meet = MEET if same_meet else "annan"
    if not same_meet:
        running: Running = hub.app.state.running  # type: ignore[attr-defined]
        for number in (1, 2):
            package = VERSIONS[number]
            changed = package.meet.model_copy(update={"id": meet})
            data = package.model_copy(update={"meet": changed}).model_dump_json().encode()
            running.versions.publish(meet, data)
    assert start_meet(hub, meet=meet).status_code == 201
    fresh = decision(hub)
    assert old["revision"] != fresh["revision"]
    assert hub.post(DRIFT + "/switch", json={"version": 2}).status_code == 422
    reply = hub.post(DRIFT + "/switch", json=old)
    assert reply.status_code == 409 and "Granska versionsbytet" in reply.json()["detail"]
    assert hub.get(DRIFT + "/now").json()["version"] == 1
    assert hub.post(DRIFT + "/switch", json=fresh).status_code == 200


def test_new_waits_and_requeued_target_need_new_decisions(hub: TestClient) -> None:
    old = decision(hub)
    running: Running = hub.app.state.running  # type: ignore[attr-defined]
    store = running.store
    run = store.current()
    store.command(
        run,
        station.Command(
            message_id=uuid4().hex,
            client_id="tkl-nby",
            place="nby",
            context=store.state(run).context,
            action=Action.CLEARANCE_REQUEST,
            payload={"call": "t103-nby", "section": "s-nby-asn", "clearance_id": "c"},
        ),
    )
    assert hub.post(DRIFT + "/switch", json={**old, "force": True}).status_code == 409
    assert hub.post(DRIFT + "/switch", json=decision(hub)).status_code == 200
    first = pending(hub)
    assert first["waits_for"] == ["103"]
    assert hub.post(DRIFT + "/switch/call-off", json=first).status_code == 200
    assert hub.post(DRIFT + "/switch", json=decision(hub)).status_code == 200
    for action in ("/force", "/call-off"):
        assert hub.post(DRIFT + "/switch" + action, json=first).status_code == 409
    assert hub.post(DRIFT + "/switch/force", json=pending(hub)).status_code == 200
    assert hub.get(DRIFT + "/now").json()["version"] == 2


def test_small_correction_in_now_log_and_archive(hub: TestClient) -> None:
    """The same number and place must belong to the same visit in a version event."""
    from contracts import drift
    from core.changes import apply

    running: Running = hub.app.state.running  # type: ignore[attr-defined]
    original = VERSIONS[1]
    meet = original.meet.model_copy(update={"id": MEET})
    first = original.model_copy(update={"meet": meet})
    second = apply(first, drift.ChangeTrack(call="t105-nby", track="2"), "p1")
    third = apply(second, drift.ChangeTrack(call="t101-asn", track="2"), "p2")
    running.versions.publish(MEET, third.model_dump_json().encode())
    assert running.take_small_corrections()
    seen = hub.get(DRIFT + "/now").json()
    assert seen["version"] == 3
    assert {row["call"] for row in seen["corrections"]} == {"t101-asn", "t105-nby"}

    def changes(url: str, place: str, number: str) -> list[dict[str, Any]]:
        reply = hub.get(url, params={"place": place, "number": number})
        assert reply.status_code == 200
        data = reply.json()
        events = data["events"] if isinstance(data, dict) else data
        return [event for event in events if event["kind"] == "version.switched"]

    log = DRIFT + "/log"
    (event,) = changes(log, "nby", "105")
    assert event["data"]["corrections"] == seen["corrections"]
    assert changes(log, "asn", "101") == [event]
    assert not changes(log, "asn", "105")
    assert not changes(log, "nby", "101")
    assert start_meet(hub, meet=MEET).status_code == 201
    (item,) = hub.get(DRIFT + "/archives").json()
    archive = DRIFT + "/archives/" + item["key"]
    assert changes(archive, "nby", "105") == [event]
    assert not changes(archive, "asn", "105")

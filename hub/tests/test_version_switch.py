"""Versionsbyte through the Hub with real, isolated Synk and Drift stores (#472)."""

from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from contracts import station
from drift.tests.test_version import VERSIONS, Action
from hub.running import Running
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


@pytest.mark.parametrize("force", [False, True])
@pytest.mark.parametrize("replicated", [False, True])
def test_withdrawal_while_waiting(hub: TestClient, force: bool, replicated: bool) -> None:
    running: Running = hub.app.state.running  # type: ignore[attr-defined]
    store = running.store
    run = store.current()

    def send(place: str, action: station.Action, **payload: Any) -> None:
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

    send("nby", Action.CLEARANCE_REQUEST, call="t103-nby", section="s-nby-asn", clearance_id="c")
    send("asn", Action.CLEARANCE_RESPONSE, clearance_id="c", approved=True)
    send("nby", Action.TRAIN_DEPARTED, call="t103-nby")
    assert hub.get(DRIFT + "/switch/2").json()["waits_for"] == ["103"]
    assert hub.post(DRIFT + "/switch", json={"version": 2}).json()["kind"] == "version.waiting"
    if replicated:
        target, data = running.versions.stored(MEET, 2)
        assert running.versions.receive(
            target.model_copy(update={"withdrawn": datetime.now(UTC)}), data
        )
    else:
        running.versions.withdraw(MEET, 2)
    if force:
        refused = hub.post(DRIFT + "/switch/force")
        assert refused.status_code == 409 and "tillbakadragen" in refused.json()["detail"]
    else:
        send("asn", Action.TRAIN_ARRIVED, call="t103-asn")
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
    assert hub.post(DRIFT + "/switch", json={"version": 2}).json()["kind"] == "version.switched"
    running.versions.withdraw(MEET, 2)
    now = hub.get(DRIFT + "/now").json()
    assert now["version"] == 2 and now["withdrawn"]
    assert any(e["kind"] == "version.switched" for e in hub.get(DRIFT + "/log").json())
    assert running.versions.package(MEET, 2).meet.id == MEET

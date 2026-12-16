"""Inställningar belong to one run, also when the same version starts again (#688)."""

from uuid import UUID

import pytest
from fastapi.testclient import TestClient

from hub.rights import Rights
from hub.running import PROVBANAN, Running
from hub.tests.start import start_meet
from hub.tests.test_drift_api import API, hub, nu, running

__all__ = ["hub", "running"]


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("/phones", None),
        ("/phones", {"place": "asn", "phone": "306"}),
        ("/automation", None),
        ("/automation", {"answer_seconds": 9}),
        ("/automation/place", {"place": "asn", "action": "leave"}),
        ("/day/settings", {"mode": "automatic", "time": "04:15"}),
    ],
)
def test_settings_are_bound_to_the_run_the_dispatcher_saw(
    running: TestClient, path: str, body: dict[str, object] | None
) -> None:
    old = nu(running).run_key
    assert old
    assert start_meet(running).status_code == 201
    current = nu(running).run_key
    assert current and current != old
    method = "GET" if body is None else "POST"

    def status(client: TestClient, key: str) -> int:
        response = client.request(method, API + path, headers={"X-TrainMeet-Run": key}, json=body)
        return int(response.status_code)

    anonymous = TestClient(running.app)
    assert status(anonymous, old) == 401
    assert status(anonymous, current) == 401
    assert status(running, old) == 412
    assert status(running, "") == 412
    assert status(running, current) == 200


@pytest.mark.parametrize("path", ["/codes", "/let-in", "/let-in/example/remove"])
def test_restart_while_checking_the_issuer_cancels_the_old_action(
    running: TestClient, monkeypatch: pytest.MonkeyPatch, path: str
) -> None:
    selection: Running = running.app.state.running  # type: ignore[attr-defined]
    old = nu(running).run_key
    assert old
    check = Rights.require_runner

    def restart(rights: Rights, token: str | None, run: str | None, id_meet: UUID | None) -> None:
        check(rights, token, run, id_meet)
        selection.start(PROVBANAN, 1, None, 1, expected_run=old)

    monkeypatch.setattr(Rights, "require_runner", restart)
    headers = {"X-TrainMeet-Run": old}
    if path == "/let-in":
        answer = running.get(API + path, headers=headers)
    else:
        answer = running.post(API + path, headers=headers, json={})
    assert answer.status_code == 412


def test_a_restart_during_authorisation_cannot_change_even_the_archive(
    running: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    selection: Running = running.app.state.running  # type: ignore[attr-defined]
    store = selection.store
    first = store.current()
    original = store.phones(first)
    old = nu(running).run_key
    assert old
    check = Rights.require_runner

    def restart(rights: Rights, token: str | None, run: str | None, id_meet: UUID | None) -> None:
        check(rights, token, run, id_meet)
        selection.start(PROVBANAN, 1, None, 1, expected_run=old)

    monkeypatch.setattr(Rights, "require_runner", restart)
    answer = running.post(
        API + "/phones", headers={"X-TrainMeet-Run": old}, json={"place": "asn", "phone": "306"}
    )
    assert first != store.current()
    assert store.phones(first) == store.phones(store.current()) == original
    assert answer.status_code == 412


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("/clock", {"action": "start"}),
        ("/clock", {"action": "jump", "time": "16:54", "game_day": 1}),
        ("/day", {"time": "07:50"}),
        ("/changes", {"change": {"kind": "cancel", "train": "t102"}}),
        ("/changes/change-1/force", {}),
        ("/changes/change-1/drop", {}),
        ("/unlock", {}),
        ("/takeover", {"confirm": "Provbanan"}),
    ],
)
def test_a_late_action_in_nu_never_affects_the_next_run(
    running: TestClient, path: str, body: dict[str, object]
) -> None:
    old = nu(running).run_key
    assert old
    assert start_meet(running).status_code == 201
    current = nu(running)
    assert current.run_key and current.run_key != old
    headers = {"X-TrainMeet-Run": old}
    anonymous = TestClient(running.app)
    assert anonymous.post(API + path, json=body, headers=headers).status_code == 401
    assert running.post(API + path, json=body, headers=headers).status_code == 412
    after = nu(running)
    assert (after.clock, after.game_day, after.changes) == (
        current.clock,
        current.game_day,
        current.changes,
    )
    # The marker is not a one-shot token. A fresh deliberate choice is allowed.
    if path in ("/clock", "/day", "/changes"):
        headers = {"X-TrainMeet-Run": current.run_key}
        assert running.post(API + path, json=body, headers=headers).status_code == 200


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("/clock-source", None),
        ("/clock-source", {"source": "drift"}),
        ("/tellurian", None),
        ("/tellurian", {"mode": "off"}),
        ("/tellurian/log", None),
    ],
)
def test_connections_are_edited_only_from_the_chosen_run(
    running: TestClient, path: str, body: dict[str, object] | None
) -> None:
    old = nu(running).run_key
    assert old
    assert start_meet(running).status_code == 201
    current = nu(running).run_key
    assert current and current != old
    method = "GET" if body is None else "POST"

    def status(client: TestClient, key: str) -> int:
        response = client.request(
            method, "/api/hub" + path, headers={"X-TrainMeet-Run": key}, json=body
        )
        return int(response.status_code)

    assert status(TestClient(running.app), old) == 401
    assert status(running, old) == 412
    assert status(running, current) == 200

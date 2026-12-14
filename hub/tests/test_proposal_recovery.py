"""DRIFT-04, PLAN-03 (#382). Interrupt the handover after the Drift commit, not the command."""

from __future__ import annotations

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from contracts import drift
from drift import paper
from drift.store import pending_proposals
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.running import Running
from hub.tests import test_planering, test_synk
from hub.tests.start import start_meet
from hub.tests.test_planering import DRIFT, MEET, new_hub, publish_draft, run_varnamo

hub = test_planering.hub
planned = test_planering.planned
cloud = test_synk.cloud


def running(client: TestClient) -> Running:
    result: Running = client.app.state.running  # type: ignore[attr-defined]
    return result


def interrupted(*args: object, **kwargs: object) -> None:
    raise sqlite3.OperationalError("Planering är tillfälligt upptagen")


def add(client: TestClient, from_paper: bool = False) -> str:
    store = running(client).store
    run = store.current()
    if from_paper:
        reading = drift.PaperReading(
            number="24",
            train_number="9841",
            rows=[
                drift.PaperRow(place_name="Munkerød", departure="06:50"),
                drift.PaperRow(place_name="Lekby", departure="07:02"),
                drift.PaperRow(place_name="Gårdsjö", arrival="07:10"),
            ],
        )
        store.drive(
            run,
            lambda d, now: paper.create(
                d,
                "driver1",
                "paper1",
                reading,
                pages=1,
                paid_by=drift.PaperPayer.HUB,
                cost=0,
                now=now,
            ),
        )
        response = client.post(DRIFT + "/drivers/paper/paper1/approve", json={})
    else:
        copy = store.package.trains[0].id
        response = client.post(
            DRIFT + "/changes",
            json={
                "change": {
                    "kind": "extra",
                    "copy_of": copy,
                    "number": "9841",
                    "departure": "06:50",
                }
            },
        )
    assert response.status_code == 200, response.text
    state = store.state(run)
    [change] = [e for e in state.history if e.kind == drift.EventKind.CHANGE_MADE]
    return drift.ChangeMade.model_validate(change.data).change_id


@pytest.mark.parametrize("from_paper", [False, True])
def test_restart_after_selecting_another_meet(
    planned: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, from_paper: bool
) -> None:
    run_varnamo(planned)
    original = running(planned)
    store = original.store
    run = store.current()
    monkeypatch.setattr(original.planning, "propose", interrupted)
    change = add(planned, from_paper)
    assert original.planning.proposals(MEET) == []
    assert start_meet(planned).status_code == 201
    with new_hub(tmp_path) as restarted:
        current = running(restarted)
        assert current.meet == "provbanan"
        [proposal] = current.planning.proposals(MEET)
        assert (proposal.meet, proposal.version, proposal.id) == (MEET, 1, change)
        assert isinstance(proposal.change, drift.ExtraTrain)
        assert proposal.change.paper == ("paper1" if from_paper else None)
        if from_paper:
            assert proposal.names is not None
            assert (proposal.names.origin, proposal.names.destination) == ("Munkerød", "Gårdsjö")
        else:
            assert proposal.copied_number == store.package.trains[0].number
        assert current.planning.answers("provbanan") == {}
        old = current.mirror(MEET, 1).state(run)
        assert [t.id for t in old.package.trains if t.number == "9841"] == [f"x-{change}"]


def test_two_deliveries_do_not_reopen_an_answer(
    planned: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    from threading import Barrier

    run_varnamo(planned)
    current = running(planned)
    path = current.store.path
    original = current.planning.propose

    def before_ack(*args: Any, **kwargs: Any) -> None:
        original(*args, **kwargs)
        interrupted()

    monkeypatch.setattr(current.planning, "propose", before_ack)
    change = add(planned)
    current.planning.reject(MEET, change, current.planning.draft(MEET).revision)
    together = Barrier(2, timeout=5)

    def both(*args: Any, **kwargs: Any) -> None:
        together.wait()
        original(*args, **kwargs)

    monkeypatch.setattr(current.planning, "propose", both)
    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = [pool.submit(current.proposals.deliver, MEET, path) for _ in range(2)]
        for future in futures:
            future.result(timeout=10)
    assert not together.broken
    assert pending_proposals(path) == []
    assert current.planning.answers(MEET) == {change: drift.ProposalStatus.REJECTED}
    assert [t.number for t in current.store.state(current.store.current()).package.trains].count(
        "9841"
    ) == 1


def test_drop_waits_for_the_failed_delivery(
    planned: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    run_varnamo(planned)
    current = running(planned)
    with monkeypatch.context() as offline:
        offline.setattr(current.planning, "propose", interrupted)
        change = add(planned)
        assert planned.post(f"{DRIFT}/changes/{change}/drop").status_code == 200
        assert current.planning.answers(MEET) == {}
        assert len(pending_proposals(current.store.path)) == 2
    current.proposals.recover(current.store.path.parent)
    assert current.planning.answers(MEET) == {change: drift.ProposalStatus.WITHDRAWN}
    assert pending_proposals(current.store.path) == []


def test_sync_receipt_survives_before_propose(
    cloud: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    pi = test_synk.started(test_synk.pi_for(cloud, tmp_path), cloud)
    target = running(cloud)
    monkeypatch.setattr(target.planning, "propose", interrupted)
    change = add(pi)
    assert test_synk.follower(pi).push()
    assert target.planning.proposals(MEET) == []
    assert running(pi).planning.answers(MEET) == {}
    path = target.mirror(MEET, 1).path
    assert len(pending_proposals(path)) == 1
    # The Pi has an acknowledgement. It will not resend this change after the cloud restarts.
    with TestClient(
        create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "moln" / "p.db")
    ) as restarted:
        test_synk.follower(pi).call = test_synk.wire(restarted)
        assert test_synk.follower(pi).push()
        [p] = running(restarted).planning.proposals(MEET)
        assert (p.meet, p.version, p.id) == (MEET, 1, change)
        assert pending_proposals(path) == []
        assert running(pi).planning.answers(MEET) == {}


def test_provbanan_never_queues_a_proposal(hub: TestClient) -> None:
    assert hub.post(DRIFT + "/start", json={"version": 1}).status_code == 201
    add(hub)
    assert pending_proposals(running(hub).store.path) == []
    assert running(hub).planning.answers("provbanan") == {}


def test_retry_keeps_the_version_after_a_live_switch(
    planned: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    run_varnamo(planned)
    current = running(planned)
    place = current.store.package.places[0].id
    assert test_planering.save(planned, {"place": place, "phone": "240"}).status_code == 200
    assert publish_draft(planned).status_code == 201
    preview = planned.get(DRIFT + "/switch/2").json()
    decision = {"version": 2, "revision": preview["revision"], "waits_for": preview["waits_for"]}
    assert planned.post(DRIFT + "/switch", json=decision).status_code == 200
    assert current.store.version == 1  # still the original run's file
    with monkeypatch.context() as offline:
        offline.setattr(current.planning, "propose", interrupted)
        change = add(planned)
    assert len(pending_proposals(current.store.path)) == 1
    current.proposals.retry_pending()
    [restored] = current.planning.proposals(MEET)
    assert (restored.version, restored.id) == (2, change)
    assert not pending_proposals(current.store.path)

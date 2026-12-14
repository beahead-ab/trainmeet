"""H81, PLAN-38: two planners with the same draft. The later one has to look again.

The hub and the other planner use separate sessions. Where a request is still in flight
the test writes through a second hub process's stores on the same files.
"""

from __future__ import annotations

import hashlib
import sqlite3
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from threading import Barrier

import pytest
from fastapi.testclient import TestClient

from contracts.meet import MeetPackage
from hub.tests.test_forarna import OTHER_PDF, PDF
from hub.tests.test_planering import (
    API,
    DRIFT,
    MEET,
    PIN,
    hub,
    new_hub,
    planned,
    revision,
    run_varnamo,
    save,
    upload,
)
from hub.tests.test_station_parts import HAVN, SKUGGEVIK, skuggevik
from hub.tests.test_stations import added
from planering.store import Planning
from synk.home import Homes

__all__ = ["hub", "planned"]

PLAN = f"{API}/meets/{MEET}"
FILE = PLAN + "/instructions.pdf"
VERSIONS = PLAN + "/versions"


def signed_in(path: Path) -> TestClient:
    second = new_hub(path)
    assert second.post("/api/hub/login", json={"pin": PIN}).status_code == 200
    return second


def test_a_late_import_answer_does_not_change_the_rulebook(
    planned: TestClient, tmp_path: Path
) -> None:
    added(planned, skuggevik({"id": "havn", "name": "Skuggvik havn"}))
    assert save(planned, {"place": SKUGGEVIK, "station": "skuggevik-tkl"}).status_code == 200
    other = signed_in(tmp_path)
    draft = other.get(PLAN).json()
    question = next(q["id"] for q in draft["questions"] if q["cause"] == "station_part")
    answer = {"revision": draft["revision"], "question": question, "value": "new"}
    saved = planned.post(PLAN + "/answers", json=answer)
    assert saved.status_code == 200, saved.text
    for value in (HAVN, "new"):
        stale = other.post(PLAN + "/answers", json={**answer, "value": value})
        assert stale.status_code == 412
        assert other.get(PLAN).json() == saved.json()
    # With a fresh view a deliberate correction is still possible.
    newer = {**answer, "revision": saved.json()["revision"], "value": HAVN}
    corrected = other.post(PLAN + "/answers", json=newer)
    assert corrected.status_code == 200
    assert signed_in(tmp_path).post(PLAN + "/answers", json=answer).status_code == 412
    # Even though the id and available alternatives still match, a new source is a new review.
    updated = skuggevik({"id": "havn", "name": "Skuggvik havn"})
    updated["tracks"][0]["label"] = "Spår ett"
    added(planned, updated)
    before = planned.get(PLAN).json()
    assert before["revision"] > corrected.json()["revision"]
    assert any(q["id"] == question for q in before["questions"])
    obsolete = {**answer, "revision": corrected.json()["revision"]}
    assert other.post(PLAN + "/answers", json=obsolete).status_code == 412
    assert planned.get(PLAN).json() == before


@pytest.mark.parametrize("remove", [False, True])
def test_an_upload_that_finishes_last_does_not_replace_the_winner(
    planned: TestClient, tmp_path: Path, remove: bool
) -> None:
    other = signed_in(tmp_path)
    sent = planned.post(FILE, params={"revision": revision(planned)}, content=PDF)
    assert sent.status_code == 200
    reviewed = {"revision": sent.json()["revision"]}
    assert planned.post(VERSIONS, json=reviewed).status_code == 201
    delayed = PDF.replace(b"0", b"2")

    def chunks() -> Iterator[bytes]:
        yield delayed[:128]
        if remove:
            assert save(other, {"instructions": "pdf", "pdf": None}).status_code == 200
        else:
            assert other.post(FILE, params=reviewed, content=OTHER_PDF).status_code == 200
        yield delayed[128:]

    assert planned.post(FILE, params=reviewed, content=chunks()).status_code == 412
    restarted = signed_in(tmp_path)
    assert revision(restarted) == reviewed["revision"] + 1
    current = restarted.get(PLAN + "/attachments/instruktioner")
    if remove:
        assert current.status_code == 404
    else:
        assert current.content == OTHER_PDF
    assert restarted.get(VERSIONS + "/1/attachments/instruktioner").content == PDF
    assert (
        Planning(tmp_path / "planering.sqlite3").file(hashlib.sha256(delayed).hexdigest()) is None
    )


def test_publication_requires_the_reviewed_draft_even_if_another_field_changed(
    planned: TestClient, tmp_path: Path
) -> None:
    other = signed_in(tmp_path)
    before = revision(planned)
    change = {"instructions": "text", "language": "sv", "text": "Granska ändringen."}
    assert save(other, change).status_code == 200
    stale = planned.post(VERSIONS, json={"revision": before})
    assert stale.status_code == 412
    assert other.get(VERSIONS).json() == []
    reviewed = {"revision": revision(planned)}
    assert planned.post(VERSIONS, json=reviewed).status_code == 201
    # A missing response, then a retry after restart: there is still just version 1.
    assert signed_in(tmp_path).post(VERSIONS, json=reviewed).status_code == 409
    assert [v["number"] for v in other.get(VERSIONS).json()] == [1]
    assert other.get(VERSIONS + "/1").json()["about"]["sv"]["instructions"] == change["text"]


@pytest.mark.parametrize("move", [False, True])
def test_publication_checks_again_after_freezing_before_allocating_a_number(
    planned: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, move: bool
) -> None:
    other = signed_in(tmp_path)
    freeze = Planning.freeze

    def during(self: Planning, meet: str, *, revision: int | None = None) -> MeetPackage:
        package = freeze(self, meet, revision=revision)
        if move:
            Homes(tmp_path / "planering.sqlite3").move(meet, "pi", "Pi", 1)
        else:
            assert save(other, {"instructions": "text", "text": "Ny text."}).status_code == 200
        return package

    monkeypatch.setattr(Planning, "freeze", during)
    response = planned.post(VERSIONS, json={"revision": revision(planned)})
    assert response.status_code == (409 if move else 412), response.text
    assert other.get(VERSIONS).json() == []


def test_two_publishers_get_only_one_version(planned: TestClient, tmp_path: Path) -> None:
    other = signed_in(tmp_path)
    ready = Barrier(2, timeout=15)

    def publish(client: TestClient) -> int:
        check = client.get(PLAN + "/check").json()
        assert check["revision"] == revision(client)
        ready.wait()
        result = client.post(VERSIONS, json={"revision": check["revision"]})
        return int(result.status_code)

    with ThreadPoolExecutor(max_workers=2) as workers:
        assert sorted(workers.map(publish, [planned, other])) == [201, 409]
    assert [v["number"] for v in other.get(VERSIONS).json()] == [1]


@pytest.mark.parametrize("answer", ["take", "reject"])
def test_a_proposal_requires_the_draft_the_planner_saw(
    planned: TestClient, tmp_path: Path, answer: str
) -> None:
    running = run_varnamo(planned)
    train = next(leg.train for leg in running.legs if leg.state == "planned")
    planned.post(
        DRIFT + "/changes", json={"change": {"kind": "note", "train": train, "text": "Ånglok"}}
    ).raise_for_status()
    other = signed_in(tmp_path)
    [proposal] = other.get(PLAN + "/proposals").json()
    path = PLAN + "/proposals/" + proposal["id"] + "/" + answer
    current = revision(other)
    saved = save(planned, {"place": "p4", "phone": "317"}, at=current).raise_for_status().json()
    assert other.post(path, json={"revision": current}).status_code == 412
    for legacy in [{}, {"revision": True}, {"revision": str(saved["revision"])}]:
        assert other.post(path, json=legacy).status_code == 422
    assert other.get(PLAN).json() == saved
    assert other.get(PLAN + "/proposals").json() == [proposal]
    assert planned.get(DRIFT + "/now").json()["changes"][0]["proposal"] == "waiting"
    assert TestClient(planned.app).post(path, json={"revision": current}).status_code == 401
    result = other.post(path, json={"revision": saved["revision"]})
    assert result.status_code == 200
    after = planned.get(PLAN).json()
    assert after["revision"] == saved["revision"] + (answer == "take")
    assert next(p["phone"] for p in after["package"]["places"] if p["id"] == "p4") == "317"
    assert planned.get(DRIFT + "/now").json()["changes"][0]["proposal"] == (
        "taken" if answer == "take" else "rejected"
    )
    assert other.post(path, json={"revision": after["revision"]}).status_code == 409
    assert planned.get(PLAN).json() == after


def test_a_late_answer_to_a_deviation_cannot_undo_a_later_choice(
    planned: TestClient, tmp_path: Path
) -> None:
    second = signed_in(tmp_path)
    deviation = second.get(PLAN + "/check").json()["deviations"][0]
    link = PLAN + "/deviations/" + deviation["id"]
    shown = {"revision": revision(second), "fingerprint": deviation["fingerprint"]}
    saved = save(planned, {"place": "p4", "phone": "317"}).raise_for_status().json()
    assert second.post(link + "/let-stand", json=shown).status_code == 412
    assert second.get(PLAN).json() == saved
    left = {**shown, "revision": saved["revision"]}
    kept = planned.post(link + "/let-stand", json=left).raise_for_status().json()
    first = {**shown, "revision": kept["revision"]}
    planned.post(link + "/take-back", json=first).raise_for_status()
    again = {**shown, "revision": revision(planned)}
    repeated = planned.post(link + "/let-stand", json=again).raise_for_status().json()
    assert second.post(link + "/take-back", json=first).status_code == 412
    fresh = {**shown, "revision": repeated["revision"]}
    assert second.post(link + "/take-back", json={}).status_code == 422
    assert (
        second.post(link + "/take-back", json={**fresh, "fingerprint": "0" * 64}).status_code == 409
    )
    assert planned.get(PLAN).json() == repeated
    assert second.post(link + "/take-back", json=fresh).is_success


@pytest.mark.parametrize("answer", ["apply", "take", "reject", "let-stand", "take-back"])
def test_home_moves_after_authorization_before_saving_a_decision(
    planned: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, answer: str
) -> None:
    if answer == "apply":
        seen = upload(planned).raise_for_status().json()
        path = PLAN + "/sources/" + seen["source"]["id"] + "/apply"
        review = seen["review"]
    elif answer in {"take", "reject"}:
        running = run_varnamo(planned)
        train = next(leg.train for leg in running.legs if leg.state == "planned")
        planned.post(
            DRIFT + "/changes", json={"change": {"kind": "note", "train": train, "text": "Test"}}
        ).raise_for_status()
        [proposal] = planned.get(PLAN + "/proposals").json()
        path = PLAN + "/proposals/" + proposal["id"] + "/" + answer
        review = {"revision": revision(planned)}
    else:
        deviation = planned.get(PLAN + "/check").json()["deviations"][0]
        link = PLAN + "/deviations/" + deviation["id"]
        review = {"revision": revision(planned), "fingerprint": deviation["fingerprint"]}
        if answer == "take-back":
            planned.post(link + "/let-stand", json=review).raise_for_status()
            review["revision"] = revision(planned)
        path = link + "/" + answer
    before = planned.get(PLAN).json()
    waiting = planned.get(PLAN + "/proposals").json()
    transaction = Planning._transaction

    @contextmanager
    def move_first(store: Planning) -> Iterator[sqlite3.Connection]:
        Homes(tmp_path / "planering.sqlite3").move(MEET, "pi", "Pi", 1)
        with transaction(store) as db:
            yield db

    with monkeypatch.context() as patch:
        patch.setattr(Planning, "_transaction", move_first)
        result = planned.post(path, json=review)
    assert result.status_code == 409 and "hem" in result.json()["detail"]
    assert planned.get(PLAN).json() == before
    assert planned.get(PLAN + "/proposals").json() == waiting


def test_a_file_in_transit_cannot_replace_the_comparison_after_a_move(
    planned: TestClient, tmp_path: Path
) -> None:
    from hub.tests.test_planering import VARNAMO

    before = revision(planned)

    def chunks() -> Iterator[bytes]:
        yield VARNAMO[:128]
        Homes(tmp_path / "planering.sqlite3").move(MEET, "pi", "Pi", 1)
        yield VARNAMO[128:]

    result = planned.post(PLAN + "/sources", params={"name": "sen.json.gz"}, content=chunks())
    assert result.status_code == 409 and "hem" in result.json()["detail"]
    assert revision(planned) == before


def test_home_moves_during_a_pdf_upload(planned: TestClient, tmp_path: Path) -> None:
    before = revision(planned)

    def chunks() -> Iterator[bytes]:
        yield PDF[:128]
        Homes(tmp_path / "planering.sqlite3").move(MEET, "pi", "Pi", 1)
        yield PDF[128:]

    result = planned.post(FILE, params={"revision": before}, content=chunks())
    assert result.status_code == 409 and "hem" in result.json()["detail"]
    assert revision(planned) == before
    assert Planning(tmp_path / "planering.sqlite3").file(hashlib.sha256(PDF).hexdigest()) is None


@pytest.mark.parametrize("returns", [False, True])
def test_the_home_changes_during_an_original_upload(
    planned: TestClient, tmp_path: Path, returns: bool
) -> None:
    db = tmp_path / "planering.sqlite3"
    original = planned.get(PLAN).json()
    duty = original["package"]["duties"][0]["id"]
    link = PLAN + "/duties/" + duty + "/original.pdf"
    before = (
        planned.post(link, params={"revision": original["revision"]}, content=PDF)
        .raise_for_status()
        .json()
    )
    home = planned.get(f"/api/sync/1/meets/{MEET}/home").raise_for_status().json()

    def chunks() -> Iterator[bytes]:
        yield OTHER_PDF[:10]
        Homes(db).move(MEET, "pi", "Pi", home["generation"] + 1)
        if returns:
            Homes(db).move(MEET, home["hub_id"], home["hub_name"], home["generation"] + 2)
        yield OTHER_PDF[10:]

    result = planned.post(link, params={"revision": before["revision"]}, content=chunks())
    assert result.status_code == 409 and "hem" in result.json()["detail"]
    assert planned.get(PLAN).json() == before
    assert planned.get(link).content == PDF
    assert Planning(db).original(MEET, duty, hashlib.sha256(OTHER_PDF).hexdigest()) is None


def test_a_home_move_immediately_before_deleting_a_duty_original(
    planned: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    original = planned.get(PLAN).json()
    duty = original["package"]["duties"][0]["id"]
    link = PLAN + "/duties/" + duty + "/original.pdf"
    before = (
        planned.post(link, params={"revision": original["revision"]}, content=PDF)
        .raise_for_status()
        .json()
    )
    transaction = Planning._transaction

    @contextmanager
    def move_first(store: Planning) -> Iterator[sqlite3.Connection]:
        Homes(tmp_path / "planering.sqlite3").move(MEET, "pi", "Pi", 1)
        with transaction(store) as db:
            yield db

    with monkeypatch.context() as patch:
        patch.setattr(Planning, "_transaction", move_first)
        result = planned.post(link, params={"revision": before["revision"], "remove": True})
    assert result.status_code == 409 and "hem" in result.json()["detail"]
    assert planned.get(PLAN).json() == before
    assert planned.get(link).content == PDF


def test_older_clients_must_reload_before_writing(planned: TestClient) -> None:
    previous = revision(planned)
    assert planned.post(VERSIONS, json={}).status_code == 422
    assert planned.post(FILE, content=PDF).status_code == 422
    assert planned.post(PLAN + "/answers", json={"question": "q", "value": "x"}).status_code == 422
    assert revision(planned) == previous
    assert planned.get(VERSIONS).json() == []

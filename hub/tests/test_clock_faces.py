"""Egna urtavlor (F13, H75, ärende 64): a clock pack is checked, the right to use it is
logged, it is an attachment of the meet package, and the clock screen draws custom:<id>
in light and in dark. No finished face from the old code is included.
"""

from __future__ import annotations

import hashlib
import logging
import sqlite3
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from pathlib import Path
from threading import Barrier
from typing import Any

import pytest
from fastapi.testclient import TestClient

from contracts import planning, screen
from contracts.meet import AttachmentKind
from core.clock_pack import read_pack
from core.tests.test_clock_pack import SQUARE, bundle, pack
from hub.tests.test_planering import (
    API,
    DRIFT,
    MEET,
    PIN,
    new_hub,
    publish_draft,
    revision,
    save,
    upload,
)
from hub.tests.test_screens import join
from planering.store import Planning, PlanningError
from synk.home import Homes

PLAN = f"{API}/meets/{MEET}"
FACES = PLAN + "/clock-faces"


@pytest.fixture
def planned(tmp_path: Path) -> TestClient:
    hub = new_hub(tmp_path)
    assert hub.post("/api/hub/setup", json={"name": "Hubben", "pin": PIN}).status_code == 201
    assert hub.post(API + "/meets", json={"name": "Värnamo Moduldagar"}).status_code == 201
    preview = upload(hub).json()
    source = preview["source"]["id"]
    assert (
        hub.post(f"{API}/meets/{MEET}/sources/{source}/apply", json=preview["review"]).status_code
        == 200
    )
    return hub


def draft(hub: TestClient) -> planning.Draft:
    return planning.Draft.model_validate(hub.get(f"{API}/meets/{MEET}").json())


def send(
    hub: TestClient,
    data: bytes,
    *,
    rights: bool = True,
    approved: list[str] | None = None,
    name: str = "mitt-ur.tmclock",
    preview: planning.ClockCheck | None = None,
) -> Any:
    if preview is None:
        checked = hub.post(FACES + "/check", params={"name": name}, content=data)
        if not checked.is_success:
            return checked
        preview = planning.ClockCheck.model_validate(checked.json())
    if approved is None:
        approved = [p.id for p in preview.packs]
    return hub.post(
        FACES,
        params={
            "name": name,
            "rights": rights,
            "approved": approved,
            "revision": preview.revision,
            "fingerprint": preview.fingerprint,
        },
        content=data,
    )


def inspect_file(hub: TestClient, data: bytes) -> planning.ClockCheck:
    response = hub.post(FACES + "/check", params={"name": "mitt-ur.tmclock"}, content=data)
    return planning.ClockCheck.model_validate(response.raise_for_status().json())


def test_only_a_planner_can_inspect_a_saved_face_without_changing_anything(
    planned: TestClient,
) -> None:
    dark = SQUARE.format('<circle cx="100" cy="100" r="96" fill="#15181e"/>')
    first = pack({"dark.svg": dark}, id="ur-a", name="Torget", dark={"dial": "dark.svg"})
    seen = inspect_file(planned, first).packs[0]
    assert send(planned, first).is_success
    saved = draft(planned)
    url = f"{FACES}/ur-a/preview"
    params = {"revision": saved.revision}
    assert planned.get(url).status_code == 422
    result = planned.get(url, params=params)
    assert result.status_code == 200
    assert result.headers["cache-control"] == "no-store"
    face = planning.ClockPackSeen.model_validate(result.json())
    assert face.layers == seen.layers and face.dark == seen.dark and face.name == "Torget"
    assert not any(name in result.json() for name in ("by", "at", "filename"))
    assert draft(planned) == saved

    looker = TestClient(planned.app)
    assert looker.get(url, params=params).status_code == 401


def test_the_preview_never_uses_a_mismatched_file_or_a_face_without_rights(
    planned: TestClient,
    tmp_path: Path,
) -> None:
    assert send(planned, pack(id="ur-c", name="Torget")).is_success
    current = draft(planned)
    assert current.package is not None
    key = next(item.sha256 for item in current.package.attachments if item.id == "ur-c")
    url = f"{FACES}/ur-c/preview"
    params = {"revision": current.revision}
    with closing(sqlite3.connect(tmp_path / "planering.sqlite3")) as db:
        for other in (pack(id="ur-c", name="Ett annat ur"), b""):
            db.execute("UPDATE attachment_file SET body=? WHERE sha256=?", (other, key))
            db.commit()
            response = planned.get(url, params=params)
            assert response.status_code == 409 and "layers" not in response.json()
        db.execute("DELETE FROM clock_right WHERE face_id=?", ("ur-c",))
        db.commit()
        assert planned.get(url, params=params).status_code == 404


def test_a_saved_face_must_match_the_draft_and_not_just_the_file_on_disk(
    planned: TestClient,
) -> None:
    url = f"{FACES}/ur-b/preview"
    assert send(planned, pack(id="ur-b", name="Torget")).is_success
    before = revision(planned)
    assert send(planned, pack(id="ur-b", name="Perrongen", version="2")).is_success
    assert planned.get(url, params={"revision": before}).status_code == 412
    current = revision(planned)
    assert planned.get(url, params={"revision": current}).json()["name"] == "Perrongen"
    remove = planned.post(FACES + "/remove", json={"face": "ur-b", "revision": current})
    assert remove.is_success
    assert planned.get(url, params={"revision": current}).status_code == 412
    assert planned.get(url, params={"revision": revision(planned)}).status_code == 404


def test_a_pack_is_checked_before_it_is_saved(planned: TestClient) -> None:
    before = draft(planned).revision
    files = bundle(
        {"a.tmclock": pack(id="ur-a", name="Ur A"), "b.tmclock": pack(id="ur-b", name="Ur B")}
    )
    seen = planning.ClockCheck.model_validate(
        planned.post(f"{API}/meets/{MEET}/clock-faces/check", content=files).json()
    )
    assert [(item.id, item.name, item.replaces) for item in seen.packs] == [
        ("ur-a", "Ur A", False),
        ("ur-b", "Ur B", False),
    ]
    assert seen.packs[0].layers["dial"].startswith("data:image/svg+xml;base64,")
    checked = draft(planned)
    assert checked.revision == before
    assert checked.package is not None and checked.package.clock.faces == []


def test_the_right_is_required_and_logged_and_only_the_approved_faces_are_kept(
    planned: TestClient, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.INFO, logger="planering.klocka")
    files = bundle({"a.tmclock": pack(id="ur-a"), "b.tmclock": pack(id="ur-b", name="Ur B")})
    refused = send(planned, files, rights=False, approved=["ur-b"])
    assert refused.status_code == 400 and "Intyga rätten" in refused.json()["detail"]
    untouched = draft(planned).package
    assert untouched is not None and untouched.clock.faces == []
    empty = send(planned, files, approved=[])
    assert empty.status_code == 400
    missing = send(planned, files, approved=["ur-c"])
    assert missing.status_code == 400 and "ur-c" in missing.json()["detail"]
    kept = send(planned, files, approved=["ur-b"], name="klockor.zip")
    assert kept.status_code == 200, kept.text
    package = draft(planned).package
    assert package is not None
    assert [a.id for a in package.attachments if a.kind == AttachmentKind.CLOCK_FACE] == ["ur-b"]
    logged = [record for record in caplog.records if "clock_face.uploaded" in record.message]
    assert len(logged) == 1
    assert "rights_confirmed=true" in logged[0].message
    assert "ur-b" in logged[0].message
    listed = planned.get(f"{API}/meets/{MEET}/clock-faces").json()
    stamps = planning.ClockStamps.model_validate(listed)
    assert stamps.faces[0].by == "pin"
    assert stamps.faces[0].id == "ur-b" and stamps.faces[0].at
    looker = TestClient(planned.app)
    assert looker.post(f"{API}/meets/{MEET}/clock-faces", content=files).status_code == 401


def test_a_bad_pack_is_refused_and_the_same_id_replaces_it(planned: TestClient) -> None:
    broken = send(planned, pack({"hour.svg": SQUARE.format("<script/>")}))
    assert broken.status_code == 400 and "<script>" in broken.json()["detail"]
    empty = draft(planned).package
    assert empty is not None and empty.clock.faces == []
    first = send(planned, pack())
    assert first.status_code == 200, first.text
    second = send(planned, pack(version="1.1"))
    assert second.status_code == 200, second.text
    package = draft(planned).package
    assert package is not None
    faces = [a for a in package.attachments if a.kind == AttachmentKind.CLOCK_FACE]
    assert len(faces) == 1 and faces[0].id == "mitt-ur"
    body = planned.get(f"{API}/meets/{MEET}/attachments/{faces[0].id}").content
    assert read_pack(body).version == "1.1"
    warned = send(planned, pack({"dial.svg": SQUARE.format("<text>12</text>")}))
    assert warned.status_code == 200, warned.text
    listed = planning.ClockStamps.model_validate(
        planned.get(f"{API}/meets/{MEET}/clock-faces").json()
    )
    assert any("text ritas" in warning for warning in listed.faces[0].warnings)


def test_a_meet_holds_at_most_twenty_faces_and_a_zip_that_does_not_fit_saves_none(
    planned: TestClient,
) -> None:
    many = {f"ur-{number}.tmclock": pack(id=f"ur-{number}") for number in range(20)}
    assert send(planned, bundle(many), name="alla.zip").status_code == 200
    package = draft(planned).package
    assert package is not None and len(package.clock.faces) == 20
    stamps = planned.get(FACES).json()
    added = pack(id="ny-a")
    extra = send(planned, bundle({"a.tmclock": added, "b.tmclock": pack(id="ny-b")}))
    assert extra.status_code == 409 and "Ta bort några först" in extra.json()["detail"]
    assert planned.get(FACES).json() == stamps
    assert len(draft(planned).package.clock.faces) == 20  # type: ignore[union-attr]
    assert send(planned, pack(id="ur-3", version="2")).status_code == 200


def test_the_style_is_custom_and_removing_it_returns_to_analog(planned: TestClient) -> None:
    assert send(planned, pack()).status_code == 200
    unknown = planned.post(
        f"{API}/meets/{MEET}/clock-style",
        json={"revision": revision(planned), "style": "custom:finns-inte"},
    )
    assert unknown.status_code == 404
    chosen = planned.post(
        f"{API}/meets/{MEET}/clock-style",
        json={"revision": revision(planned), "style": "custom:mitt-ur"},
    )
    assert chosen.status_code == 200, chosen.text
    assert draft(planned).package.clock.styles[0] == "custom:mitt-ur"  # type: ignore[union-attr]
    removed = planned.post(
        f"{API}/meets/{MEET}/clock-faces/remove",
        json={"revision": revision(planned), "face": "mitt-ur"},
    )
    assert removed.status_code == 200, removed.text
    package = draft(planned).package
    assert package is not None
    assert package.clock.faces == [] and package.clock.styles[0] == "analog"
    assert planned.get(f"{API}/meets/{MEET}/clock-faces").json()["faces"] == []


def test_only_the_reviewed_file_can_be_approved(planned: TestClient) -> None:
    first = pack(version="1.0")
    review = inspect_file(planned, first)
    assert review.revision == revision(planned)
    assert len(review.fingerprint) == 64
    assert (
        planned.post(
            FACES, params={"approved": "mitt-ur", "rights": True}, content=first
        ).status_code
        == 422
    )
    assert send(planned, pack(version="1.1"), preview=review).status_code == 409
    assert send(planned, first, name="annan.tmclock", preview=review).status_code == 409
    assert planned.get(FACES).json() == {"faces": [], "revision": review.revision}
    assert send(planned, first, preview=review).is_success
    saved = planned.get(FACES).json()
    assert saved["revision"] == review.revision + 1
    # A lost response must not issue a second confirmation.
    assert send(planned, first, preview=review).status_code == 412
    assert planned.get(FACES).json() == saved


def test_a_clock_change_cannot_be_submitted_as_an_ordinary_row(planned: TestClient) -> None:
    before = revision(planned)
    assert save(planned, {"clock": "style", "style": "analog"}).status_code == 422
    assert save(planned, {"clock": "remove", "face": "mitt-ur"}).status_code == 422
    for invalid in [True, str(before)]:
        row = {"place": "p4", "phone": "317"}
        assert (
            planned.post(
                PLAN + "/changes", json={"revision": invalid, "changes": [row]}
            ).status_code
            == 422
        )
    assert revision(planned) == before


def test_the_face_and_confirmation_cannot_be_overwritten_from_an_older_page(
    planned: TestClient, tmp_path: Path
) -> None:
    first = pack(version="1.0")
    send(planned, first).raise_for_status()
    old = inspect_file(planned, first)
    assert old.packs[0].replaces and old.packs[0].unchanged
    other = new_hub(tmp_path)
    other.post("/api/hub/login", json={"pin": PIN}).raise_for_status()
    second = pack(version="1.1")
    send(other, second).raise_for_status()
    after = draft(other)
    stamps = other.get(FACES).json()
    assert stamps["revision"] == after.revision == old.revision + 1
    assert send(planned, first, preview=old).status_code == 412
    for url, key, value in [
        (FACES + "/remove", "face", "mitt-ur"),
        (PLAN + "/clock-style", "style", "custom:mitt-ur"),
    ]:
        for legacy in [
            {key: value},
            {"revision": True, key: value},
            {"revision": str(after.revision), key: value},
        ]:
            assert planned.post(url, json=legacy).status_code == 422
        assert planned.post(url, json={"revision": old.revision, key: value}).status_code == 412
    assert planned.get(FACES).json() == stamps
    assert draft(planned) == after
    assert planned.get(PLAN + "/attachments/mitt-ur").content == second
    checked = inspect_file(planned, first)
    assert checked.packs[0].replaces and not checked.packs[0].unchanged
    assert send(planned, first, preview=checked).is_success


def test_two_approvals_keep_one_matching_face_and_confirmation(
    planned: TestClient, tmp_path: Path
) -> None:
    other = new_hub(tmp_path)
    other.post("/api/hub/login", json={"pin": PIN}).raise_for_status()
    clients = [planned, other]
    files = [pack(id="mitt-ur", name="Morgon"), pack(id="mitt-ur", name="Kväll")]
    previews = [inspect_file(client, body) for client, body in zip(clients, files, strict=True)]
    start = Barrier(2, timeout=10)

    def approve(i: int) -> int:
        start.wait()
        return int(send(clients[i], files[i], preview=previews[i]).status_code)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(approve, (0, 1)))
    assert sorted(results) == [200, 412]
    winner = results.index(200)
    assert planned.get(PLAN + "/attachments/mitt-ur").content == files[winner]
    [stamp] = planned.get(FACES).json()["faces"]
    assert stamp["name"] == previews[winner].packs[0].name
    store = Planning(tmp_path / "planering.sqlite3")
    assert store.file(hashlib.sha256(files[1 - winner]).hexdigest()) is None


@pytest.mark.parametrize("remove", [False, True])
def test_an_interrupted_save_leaves_the_previous_face_and_confirmation(
    planned: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, remove: bool
) -> None:
    first = pack(version="1.0")
    send(planned, first).raise_for_status()
    before = draft(planned)
    stamps = planned.get(FACES).json()
    second = pack(version="1.1")
    review = inspect_file(planned, second)
    store = Planning(tmp_path / "planering.sqlite3")
    original = Planning._save

    def interrupt(db: sqlite3.Connection, newer: planning.Draft) -> planning.Draft:
        original(db, newer)
        raise PlanningError("Avbrutet prov.")

    with monkeypatch.context() as patch:
        patch.setattr(Planning, "_save", staticmethod(interrupt))
        if remove:
            result = planned.post(
                FACES + "/remove", json={"revision": before.revision, "face": "mitt-ur"}
            )
        else:
            result = send(planned, second, preview=review)
    assert result.status_code == 409 and result.json()["detail"] == "Avbrutet prov."
    assert draft(planned) == before
    assert planned.get(FACES).json() == stamps
    assert planned.get(PLAN + "/attachments/mitt-ur").content == first
    assert store.file(hashlib.sha256(second).hexdigest()) is None


def test_a_home_move_during_the_upload_leaves_no_clock_or_confirmation(
    planned: TestClient, tmp_path: Path
) -> None:
    body = pack()
    review = inspect_file(planned, body)

    def chunks() -> Iterator[bytes]:
        yield body[:100]
        Homes(tmp_path / "planering.sqlite3").move(MEET, "pi", "Pi", 1)
        yield body[100:]

    result = planned.post(
        FACES,
        params={
            "revision": review.revision,
            "fingerprint": review.fingerprint,
            "rights": True,
            "approved": "mitt-ur",
            "name": "mitt-ur.tmclock",
        },
        content=chunks(),
    )
    assert result.status_code == 409 and "hem" in result.json()["detail"]
    assert planned.get(FACES).json() == {"faces": [], "revision": review.revision}


@pytest.mark.parametrize("item", ["data", "style", "remove"])
def test_a_move_just_before_the_write_keeps_the_face_and_data(
    planned: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, item: str
) -> None:
    send(planned, pack()).raise_for_status()
    before = draft(planned)
    stamps = planned.get(FACES).json()
    transaction = Planning._transaction

    @contextmanager
    def move_first(store: Planning) -> Iterator[sqlite3.Connection]:
        Homes(tmp_path / "planering.sqlite3").move(MEET, "pi", "Pi", 1)
        with transaction(store) as db:
            yield db

    with monkeypatch.context() as patch:
        patch.setattr(Planning, "_transaction", move_first)
        if item == "data":
            result = save(planned, {"place": "p4", "phone": "317"}, at=before.revision)
        elif item == "style":
            result = planned.post(
                PLAN + "/clock-style", json={"revision": before.revision, "style": "custom:mitt-ur"}
            )
        else:
            result = planned.post(
                FACES + "/remove", json={"revision": before.revision, "face": "mitt-ur"}
            )
    assert result.status_code == 409 and "hem" in result.json()["detail"]
    assert draft(planned) == before
    assert planned.get(FACES).json() == stamps


def test_the_clock_screen_draws_the_face_in_light_and_in_dark(planned: TestClient) -> None:
    dark = SQUARE.format('<circle cx="100" cy="100" r="96" fill="#15181e"/>')
    data = pack({"dial-dark.svg": dark}, dark={"dial": "dial-dark.svg"})
    assert send(planned, data).status_code == 200
    chosen = planned.post(
        f"{API}/meets/{MEET}/clock-style",
        json={"revision": revision(planned), "style": "custom:mitt-ur"},
    )
    assert chosen.status_code == 200
    assert publish_draft(planned).status_code == 201
    assert planned.post(DRIFT + "/start", json={"meet": MEET, "version": 1}).status_code == 201
    _client, headers = join(planned)
    planned.post(DRIFT + "/clients/view", json={"client_id": _client, "view": "clock"})
    shown = screen.ClockFaceShow.model_validate(
        TestClient(planned.app).get("/api/screen/clock", headers=headers).json()
    )
    assert shown.style == "custom:mitt-ur"
    assert shown.layers == ["dial", "hour", "minute", "second"]
    assert shown.dark == ["dial"]
    assert shown.motion is not None and shown.motion.second == "sweep"
    layer = TestClient(planned.app).get("/api/screen/clock/mitt-ur/hour", headers=headers)
    assert layer.status_code == 200
    assert layer.headers["content-type"].startswith("image/svg+xml")
    assert layer.headers["X-TrainMeet-Clock"] == shown.sha256
    assert "sandbox" in layer.headers["content-security-policy"]
    assert "default-src 'none'" in layer.headers["content-security-policy"]
    assert layer.content.startswith(b"<svg")
    dark_layer = TestClient(planned.app).get("/api/screen/clock/mitt-ur/dark-dial", headers=headers)
    assert dark_layer.content == dark.encode()
    assert dark_layer.headers["X-TrainMeet-Clock"] == shown.sha256
    missing = TestClient(planned.app).get("/api/screen/clock/mitt-ur/dark-hour", headers=headers)
    assert missing.status_code == 404
    assert TestClient(planned.app).get("/api/screen/clock/mitt-ur/hour").status_code == 401

"""Foto och kontroll's service (#89 del c1): the upload and the intake, the job and its key,
the price through ID's meter (reserve, draw, give back, own AI), the transcripts, the questions
without AI, the storage and its 100 MB, the original's 30 days, the training opt-in, and the
rights. The chain runs on a synthetic photo (cad/bildkedjan/syntetisk.py)."""

from __future__ import annotations

import json
import re
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from functools import cache
from typing import Any
from uuid import UUID

import httpx
import numpy as np
import pytest

from cad.bildkedjan import corners as corners_
from cad.bildkedjan import intake, syntetisk
from cad.bildkedjan.corners import clockwise
from cad.photo_terms import closeup_quote, read_quote
from cad.tests.conftest import API, CLUB, A, B, World
from contracts.cad import PhotoRead

PHOTOS = f"{API}/photos"


@cache
def station() -> syntetisk.Photo:
    return syntetisk.take(syntetisk.station_scene(), syntetisk.Shot(size=(3200, 2400), fill=0.8))


@cache
def straight() -> syntetisk.Photo:
    return syntetisk.take(syntetisk.straight_scene(), syntetisk.Shot(size=(3000, 2250)))


def _form(data: dict[str, Any], *photos: bytes) -> tuple[dict[str, Any], list[tuple[str, Any]]]:
    files: list[tuple[str, Any]] = [("data", (None, json.dumps(data), "application/json"))]
    files += [("images", (f"foto-{i}.jpg", photo, "image/jpeg")) for i, photo in enumerate(photos)]
    return {}, files


def upload(world: World, person: UUID, photo: bytes, **data: Any) -> dict[str, Any]:
    start = {"name": "Fotomodul", "scale": "H0", "kind": "straight", "width": 600, **data}
    _, files = _form(start, photo)
    answer = world.as_(person).post(PHOTOS, files=files)
    assert answer.status_code == 201, answer.text
    found: dict[str, Any] = answer.json()
    return found


def on_preview(job: dict[str, Any], photo: syntetisk.Photo) -> float:
    """The corners come in the preview's pixels."""
    return float(job["preview"]["width"]) / float(photo.pixels.shape[1])


def kant1_of(job: dict[str, Any], photo: syntetisk.Photo) -> tuple[list[list[float]], int]:
    """The corners as found, and the side from A at Kant 1 to B at Kant 1, as the truth has it."""
    corners = np.array(job["corners"]["corners"], np.float64)
    ordered = clockwise(corners)
    truth = np.array(photo.corners[0]) * on_preview(job, photo)
    first = int(np.argmin(np.linalg.norm(ordered - truth, axis=1)))
    return ordered.tolist(), first


def offered(world: World, person: UUID, job: dict[str, Any]) -> str:
    client = world.as_(person)
    return str(client.get(f"{PHOTOS}/consent", params={"module": job["module"]}).json()["version"])


def quote_for(world: World, person: UUID, job: dict[str, Any], body: dict[str, Any]) -> str:
    return read_quote(offered(world, person, job), UUID(job["id"]), PhotoRead.model_validate(body))


def read(
    world: World, person: UUID, job: dict[str, Any], photo: syntetisk.Photo, **ask: Any
) -> dict[str, Any]:
    corners, kant1 = kant1_of(job, photo)
    body = {"corners": corners, "kant1": kant1, "ai": False, "consent": False, **ask}
    if body["ai"]:
        body["quote"] = quote_for(world, person, job, body)
    answer = world.as_(person).post(f"{PHOTOS}/{job['id']}/read", json=body)
    assert answer.status_code == 200, answer.text
    world.app.state.photos.work()
    done = world.as_(person).get(f"{PHOTOS}/{answer.json()['id']}")
    assert done.status_code == 200
    found: dict[str, Any] = done.json()
    return found


def truth_answer(scene: syntetisk.Scene, pairs: set[tuple[str, str]]) -> Any:
    def answer(prompt: str) -> str:
        return json.dumps(
            {"forbindelser": sorted([list(p) for p in pairs]), "noder": {}, "osakert": ""}
        )

    del scene
    return answer


def test_the_upload_takes_out_the_metadata_and_finds_the_corners(world: World) -> None:
    photo = straight()
    assert "GPS" in intake.has_metadata(photo.jpeg)
    job = upload(world, A.id, photo.jpeg, width=480)
    assert job["state"] == "corners"
    assert job["corners"]["found"]
    found = np.array(job["corners"]["corners"], np.float64) / on_preview(job, photo)
    truth = clockwise(np.array(photo.corners))
    assert np.abs(found - truth).max() < 4  # the lens is taken out when it is read
    stored = world.as_(A.id).get(job["photos"][0]["url"])
    assert stored.status_code == 200
    assert intake.has_metadata(stored.content) == []
    module = world.as_(A.id).get(f"{API}/modules/{job['module']}").json()
    assert module["name"] == "Fotomodul"
    assert module["shape"]["width"] == 480


def test_a_photo_that_does_not_fit_the_measures_is_a_question_not_an_error(
    world: World,
) -> None:
    """Part c5 (#90): a 1200 × 480 module photographed, sent as 1500 × 500. No edge lies where
    the measures put the module's side, so its corners are where the photo shows them, and the
    owner is told that the measures and the photo do not agree, never a server error."""
    photo = syntetisk.take(syntetisk.straight_scene(), syntetisk.Shot(size=(1600, 1200)))
    job = upload(world, A.id, photo.jpeg, width=500, length=1500)
    assert job["state"] == "corners"
    corners = job["corners"]
    assert corners["found"] and not corners["certain"]
    assert "måtten säger 3,0" in corners["why"], corners["why"]
    found = np.array(corners["corners"], np.float64) / on_preview(job, photo)
    assert np.abs(found - clockwise(np.array(photo.corners))).max() < 8


@pytest.mark.parametrize("changed", [False, True])
def test_corners_code_is_not_sure_of_are_a_hard_question_inside_the_price(
    world: World, monkeypatch: pytest.MonkeyPatch, changed: bool
) -> None:
    """Part c5: when code finds two outlines that differ by more than 1 % of the module's
    width, the owner sees both in their colours (Vilken kontur följer modulens kant?). Read
    with AI and the corners left as code put them, the AI is asked first, as a hard question
    (CAD18) on the corners enlarged, inside the image's 12 tokens with the connections; code
    refines the outline it chose and reads the photo with it."""
    real = corners_.find

    def unsure(*args: Any, **kwargs: Any) -> corners_.Found | None:
        found = real(*args, **kwargs)
        assert found is not None
        other = clockwise(found.corners).copy()
        other[[2, 3], 1] += 30.0
        return replace(found, outlines=[clockwise(found.corners), other])

    monkeypatch.setattr(corners_, "find", unsure)
    photo = straight()
    connections = truth_answer(syntetisk.straight_scene(), {("A1", "B1"), ("A2", "B2")})

    def ai(prompt: str) -> str:
        if "Vilken kontur följer modulens kant?" in prompt:
            if changed:
                world.id.revision = "ny-anslutning"
            return json.dumps({"svar": "bla", "osakert": ""})
        return str(connections(prompt))

    world.id.answer = ai
    job = upload(world, A.id, photo.jpeg, width=480, length=1200)
    corners = job["corners"]
    assert [o["id"] for o in corners["outlines"]] == ["rod", "bla"]
    assert not corners["certain"] and "Vilken kontur" in corners["why"]
    start = world.id.balance
    done = read(world, A.id, job, photo, ai=True, consent=True)
    if changed:
        assert done["state"] == "failed" and world.id.hard == [True]
        assert world.id.balance == start - 12
        # The approved first question was paid for. Continue with new terms,
        # without charging for the included follow-up.
        done = read(world, A.id, done, photo, ai=True, consent=True)
    assert done["state"] == "done", done["message"]
    assert done["cost"] == 12 and world.id.balance == start - 12
    assert world.id.hard == [True, False]
    assert done["corners"]["chosen"] == "bla"
    blue = np.array(corners["outlines"][1]["corners"], np.float64)
    used = clockwise(np.array(done["corners"]["corners"], np.float64))
    assert float(np.abs(used - clockwise(blue)).max()) <= 4.0


def test_a_photo_read_without_ai_gives_a_track_plan_with_questions(world: World) -> None:
    photo = straight()
    job = upload(world, A.id, photo.jpeg, width=480, length=1200)
    done = read(world, A.id, job, photo)
    assert done["state"] == "done", done["message"]
    assert done["cost"] == 0
    assert done["price"]["why"] == "no_ai"
    keys = [q["key"] for q in done["questions"]]
    assert "forbindelser" in keys
    module = world.as_(A.id).get(f"{API}/modules/{job['module']}").json()
    assert module["version"] == 2
    assert module["drawing"]["source"] == "photo"
    assert module["photographed"]
    pieces = module["graph"]["pieces"]
    assert len(pieces) == 2
    assert all(
        p["origin"]["source"] == "photo" and p["origin"]["certainty"] != "confirmed" for p in pieces
    )
    open_ = [c for c in module["checks"] if not c["answer"]]
    assert any(c["kind"] == "question" for c in open_)
    assert module["photo"]["measure_url"]
    # The answer makes a new version; the question is gone from Att kolla.
    answered = world.as_(A.id).post(
        f"{PHOTOS}/{job['id']}/answers", json={"answers": [{"key": "forbindelser", "answer": "ja"}]}
    )
    assert answered.status_code == 200, answered.text
    module = world.as_(A.id).get(f"{API}/modules/{job['module']}").json()
    assert module["version"] == 3
    assert not [c for c in module["checks"] if c["kind"] == "question" and not c["answer"]]
    # The ids are kept from the version before (CAD-20).
    before = world.as_(A.id).get(f"{API}/modules/{job['module']}/versions/2").json()
    assert {p["id"] for p in before["graph"]["pieces"]} == {
        p["id"] for p in module["graph"]["pieces"]
    }


def test_the_gauge_asks_when_the_width_is_wrong(world: World) -> None:
    """A width that does not fit the gauge is a question, with decimal commas and full stops."""
    photo = straight()
    done = read(world, A.id, upload(world, A.id, photo.jpeg, width=450, length=1125), photo)
    asked = [q["text"] for q in done["questions"] if q["key"].startswith("skala:")]
    assert len(asked) == 1
    assert re.fullmatch(
        r"Spårvidden blir 1\d,\d\d mm med bredden 450 mm, inte 16,5\. Är modulen \d+ mm bred\?",
        asked[0],
    )


def test_ai_through_the_meter_costs_12_once_and_the_same_job_is_free(world: World) -> None:
    photo = straight()
    world.id.answer = truth_answer(syntetisk.straight_scene(), {("A1", "B1"), ("A2", "B2")})
    job = upload(world, A.id, photo.jpeg, width=480, length=1200)
    refused = world.as_(A.id).post(
        f"{PHOTOS}/{job['id']}/read",
        json={"corners": job["corners"]["corners"], "kant1": 0, "ai": True},
    )
    assert refused.status_code == 422
    assert refused.json()["code"] == "consent_required"
    consent = world.as_(A.id).get(f"{PHOTOS}/consent", params={"module": job["module"]}).json()
    assert consent["available"] and consent["price"] == 12
    assert "Claude" in consent["sent_to"]
    start = world.id.balance
    done = read(world, A.id, job, photo, ai=True, consent=True)
    assert done["state"] == "done", done["message"]
    assert done["cost"] == 12
    assert world.id.balance == start - 12
    assert world.id.reads == 1
    assert not [q for q in done["questions"] if q["topology"]]
    assert any(f["key"] == "forbindelser" and f["certainty"] == "certain" for f in done["facts"])
    # The same photo, input and versions: the stored job, no new reading and nothing drawn.
    again = upload(world, A.id, photo.jpeg, module=job["module"])
    same = read(world, A.id, again, photo, ai=True)
    assert same["id"] == done["id"]
    assert world.id.reads == 1
    assert world.id.balance == start - 12


def test_two_photos_of_a_long_module_are_one_measuring_image_at_12_tokens(world: World) -> None:
    """CAD-29: a long module in two photos is one measuring image, so the first reading costs
    12 tokens once, and a follow-up question is included."""
    scene = syntetisk.long_scene()
    tex = syntetisk.texture(scene)
    shots = [
        replace(
            syntetisk.Shot(centre=(0.32, 0.5), fill=1.45, turn=4, tilt=8, tilt_toward=10, seed=21),
            distortion=0.0,
        ),
        replace(
            syntetisk.Shot(centre=(0.68, 0.5), fill=1.45, turn=6, tilt=9, tilt_toward=200, seed=22),
            distortion=0.0,
        ),
    ]
    photos = [syntetisk.take(scene, shot, tex) for shot in shots]
    world.id.answer = truth_answer(scene, {("A1", "B1"), ("A2", "B2")})
    start_form = {
        "name": "Lång modul",
        "scale": "H0",
        "kind": "straight",
        "width": 500,
        "length": 2400,
    }
    _, files = _form(start_form, photos[0].jpeg, photos[1].jpeg)
    answer = world.as_(A.id).post(PHOTOS, files=files)
    assert answer.status_code == 201, answer.text
    job = answer.json()
    assert len(job["photos"]) == 2
    start = world.id.balance
    done = read(world, A.id, job, photos[0], ai=True, consent=True)
    assert done["state"] == "done", done["message"]
    assert done["cost"] == 12
    assert world.id.balance == start - 12
    assert world.id.reads == 1
    open_ = [q for q in done["questions"] if not q.get("answer")]
    if open_:
        answered = world.as_(A.id).post(
            f"{PHOTOS}/{job['id']}/answers",
            json={"answers": [{"key": open_[0]["key"], "answer": open_[0]["choices"][0]["id"]}]},
        )
        assert answered.status_code == 200, answered.text
        assert answered.json()["cost"] == 12
    assert world.id.balance == start - 12
    assert world.id.reads == 1


def test_an_unreadable_answer_gives_everything_back_and_the_owner_is_asked(world: World) -> None:
    photo = straight()
    world.id.answer = lambda prompt: "Jag tror att alla spår hänger ihop."
    job = upload(world, A.id, photo.jpeg, width=480, length=1200)
    start = world.id.balance
    done = read(world, A.id, job, photo, ai=True, consent=True)
    assert done["state"] == "done"
    assert done["cost"] == 0
    assert world.id.balance == start
    assert "AI:n kunde inte läsa fotot" in (done["message"] or "")
    assert any(q["key"] == "forbindelser" for q in done["questions"])


def test_own_ai_costs_nothing(world: World) -> None:
    photo = straight()
    world.id.own_ai = "egen-modell"
    world.id.answer = truth_answer(syntetisk.straight_scene(), {("A1", "B1"), ("A2", "B2")})
    job = upload(world, A.id, photo.jpeg, width=480, length=1200)
    consent = world.as_(A.id).get(f"{PHOTOS}/consent", params={"module": job["module"]}).json()
    assert consent["price"] == 0 and "egen AI" in consent["sent_to"]
    start = world.id.balance
    done = read(world, A.id, job, photo, ai=True, consent=True)
    assert done["cost"] == 0
    assert world.id.balance == start


def test_no_tokens_reads_without_ai(world: World) -> None:
    photo = straight()
    world.id.balance = 5
    job = upload(world, A.id, photo.jpeg, width=480, length=1200)
    done = read(world, A.id, job, photo, ai=True, consent=True)
    assert done["state"] == "done"
    assert "Saldot räcker inte" in (done["message"] or "")
    assert world.id.balance == 5


def test_rights_only_the_owner_reads_and_others_see_nothing(world: World) -> None:
    photo = straight()
    job = upload(world, A.id, photo.jpeg, width=480, length=1200)
    assert world.as_(B.id).get(f"{PHOTOS}/{job['id']}").status_code == 404
    corners, kant1 = kant1_of(job, photo)
    refused = world.as_(B.id).post(
        f"{PHOTOS}/{job['id']}/read", json={"corners": corners, "kant1": kant1, "ai": False}
    )
    assert refused.status_code == 404
    # A module someone sees but may not change: no upload.
    world.as_(A.id).put(f"{API}/modules/{job['module']}/visibility", json={"visibility": "all"})
    _, files = _form({"module": job["module"]}, photo.jpeg)
    assert world.as_(B.id).post(PHOTOS, files=files).status_code == 403
    assert world.as_(B.id).get(f"{PHOTOS}/{job['id']}").status_code == 200


def test_a_club_editor_reads_without_ai_only(world: World) -> None:
    world.id.join(A.id, CLUB, "Provklubben", "admin")
    world.id.join(B.id, CLUB, "Provklubben", "member")
    photo = straight()
    job = upload(world, A.id, photo.jpeg, width=480, length=1200, owner=str(CLUB))
    world.id.module_roles[(B.id, job["module"])] = ["editor"]
    corners, kant1 = kant1_of(job, photo)
    refused = world.as_(B.id).post(
        f"{PHOTOS}/{job['id']}/read",
        json={"corners": corners, "kant1": kant1, "ai": True, "consent": True},
    )
    assert refused.status_code == 403


def test_the_storage_counts_measuring_images_and_kept_originals(world: World) -> None:
    photo = straight()
    job = upload(world, A.id, photo.jpeg, width=480, length=1200)
    before = world.as_(A.id).get(f"{API}/storage").json()
    assert before["used"] == 0
    assert before["waiting"] > 0
    assert before["limit"] == 100 * 1024 * 1024
    read(world, A.id, job, photo)
    after = world.as_(A.id).get(f"{API}/storage").json()
    assert after["used"] > 0
    kept = world.as_(A.id).put(f"{API}/modules/{job['module']}/photo", json={"keep_original": True})
    assert kept.status_code == 200
    assert kept.json()["keep_original"]
    assert world.as_(A.id).get(f"{API}/storage").json()["used"] > after["used"]


def test_the_storage_is_full_at_100_mb(world: World, monkeypatch: pytest.MonkeyPatch) -> None:
    from cad import photos

    monkeypatch.setattr(photos, "STORAGE_LIMIT", 1000)
    photo = straight()
    job = upload(world, A.id, photo.jpeg, width=480, length=1200)
    done = read(world, A.id, job, photo)
    assert done["state"] == "failed"
    assert "Lagringen för modulfoton är full: 0 MB. Det behövs 0," in done["message"]
    assert done["message"].endswith("Ta bort en modul eller sluta spara original.")


def test_the_original_goes_at_approval_or_after_30_days(world: World) -> None:
    photo = straight()
    job = upload(world, A.id, photo.jpeg, width=480, length=1200)
    done = read(world, A.id, job, photo)
    module = world.as_(A.id).get(f"{API}/modules/{job['module']}").json()
    until = datetime.fromisoformat(module["photo"]["original_until"])
    assert timedelta(days=29) < until - datetime.now(UTC) <= timedelta(days=30)
    world.as_(A.id).post(
        f"{PHOTOS}/{job['id']}/answers", json={"answers": [{"key": "forbindelser", "answer": "ja"}]}
    )
    module = world.as_(A.id).get(f"{API}/modules/{job['module']}").json()
    for check in module["checks"]:
        if not check["answer"]:
            choice = next(c for c in check["choices"] if c.get("closes", True))
            world.as_(A.id).post(
                f"{API}/modules/{job['module']}/drawing/save",
                json={
                    "base": module["version"],
                    "operations": [{"op": "answer", "key": check["key"], "answer": choice["id"]}],
                },
            )
            module = world.as_(A.id).get(f"{API}/modules/{job['module']}").json()
    approved = world.as_(A.id).post(
        f"{API}/modules/{job['module']}/drawing/approve",
        json={"base": module["version"], "operations": []},
    )
    assert approved.status_code == 200, approved.text
    assert world.app.state.photos.sweep() >= 1
    module = world.as_(A.id).get(f"{API}/modules/{job['module']}").json()
    assert module["photo"]["original_until"] is None
    assert module["photo"]["measure_url"]
    assert world.as_(A.id).get(done["photos"][0]["url"]).status_code == 404
    # Räkna om needs the original: gone now.
    again = world.as_(A.id).post(f"{PHOTOS}/{job['id']}/recompute")
    assert again.status_code in (200, 422)


def test_training_is_the_owners_yes_with_its_date(world: World) -> None:
    photo = straight()
    job = upload(world, A.id, photo.jpeg, width=480, length=1200)
    module = (
        world.as_(A.id).put(f"{API}/modules/{job['module']}/photo", json={"training": True}).json()
    )
    assert module["training_at"]
    history = world.as_(A.id).get(f"{API}/modules/{job['module']}/history").json()
    assert any("träna" in e["text"] for e in history)
    module = (
        world.as_(A.id).put(f"{API}/modules/{job['module']}/photo", json={"training": False}).json()
    )
    assert module["training_at"] is None


def test_a_bad_photo_is_refused_with_a_reason(world: World) -> None:
    _, files = _form({"width": 500}, b"ftypheic" + b"\x00" * 100)
    answer = world.as_(A.id).post(PHOTOS, files=files)
    assert answer.status_code in (415, 422)
    _, files = _form({"width": 500}, b"%PDF-1.7 ...")
    answer = world.as_(A.id).post(PHOTOS, files=files)
    assert answer.status_code == 415
    assert "PDF" in answer.json()["message"]


# --- Part c2: a curve module from its photo, and Kant 1 and gable A after reading -------------


@cache
def curve_module() -> syntetisk.Photo:
    return syntetisk.take(syntetisk.curve_module_scene(), syntetisk.CURVE_SHOT)


def test_a_curve_module_is_made_from_its_photo_with_the_chord_and_sagitta(world: World) -> None:
    """Ny modul ur ett foto, Kurvmodul: the owner gives the chord and sagitta measured on track
    1 and track 1's distance from Kant 1; the module is the curve they give (CAD16), and its
    tracks are read as arcs."""
    scene = syntetisk.curve_module_scene()
    photo = curve_module()
    chord, sagitta = syntetisk.curve_measure(scene)
    job = upload(
        world,
        A.id,
        photo.jpeg,
        kind="curve",
        width=400,
        chord=round(chord, 1),
        sagitta=round(sagitta, 2),
        track1=140,
    )
    module = world.as_(A.id).get(f"{API}/modules/{job['module']}").json()
    assert module["shape"]["kind"] == "curve"
    assert module["shape"]["measured"] == {"chord": round(chord, 1), "sagitta": round(sagitta, 2)}
    assert abs(module["shape"]["radius"] - 1860) <= 1 and abs(module["shape"]["angle"] - 20) <= 0.05
    done = read(world, A.id, job, photo)
    assert done["state"] == "done", done["message"]
    assert not [q for q in done["questions"] if q["kind"] == "curve"]
    module = world.as_(A.id).get(f"{API}/modules/{job['module']}").json()
    # The gables' tracks from the photo, to the half millimetre.
    for gable in module["gables"]:
        assert len(gable["tracks"]) == 2
        assert all(abs(at - t) <= 1.0 for at, t in zip(gable["tracks"], (140, 197), strict=True))
    radii = sorted(
        round(s["radius"])
        for p in module["graph"]["pieces"]
        for s in p["segments"]
        if s["kind"] == "arc"
    )
    assert len(radii) == 2 and abs(radii[0] - 1803) <= 25 and abs(radii[1] - 1860) <= 25


def test_mirroring_after_reading_costs_nothing_and_reads_nothing_again(world: World) -> None:
    """Another gable A after reading (part c2): the module is turned in its frame, the photo is
    not read again, no tokens are drawn and the measuring image is the same file."""
    photo = straight()
    world.id.answer = truth_answer(syntetisk.straight_scene(), {("A1", "B1"), ("A2", "B2")})
    job = upload(world, A.id, photo.jpeg, width=480, length=1200)
    done = read(world, A.id, job, photo, ai=True, consent=True)
    assert done["state"] == "done" and done["cost"] == 12
    balance, reads = world.id.balance, world.id.reads
    measure_url = done["measure"]["url"]
    kant1 = done["corners"]["kant1"]
    gable_a = done["corners"]["gable_a"]
    other = (kant1 + 1) % 4 if gable_a == (kant1 + 3) % 4 else (kant1 + 3) % 4
    turned = world.as_(A.id).post(
        f"{PHOTOS}/{job['id']}/orientation", json={"kant1": kant1, "gable_a": other}
    )
    assert turned.status_code == 200, turned.text
    found = turned.json()
    assert found["state"] == "done" and found["id"] == job["id"]
    assert found["corners"]["kant1"] == kant1 and found["corners"]["gable_a"] == other
    assert found["cost"] == 12 and world.id.balance == balance and world.id.reads == reads
    assert found["measure"]["url"] == measure_url
    module = world.as_(A.id).get(f"{API}/modules/{job['module']}").json()
    assert module["photo"]["measure_url"]
    # Gable A must be beside Kant 1.
    refused = world.as_(A.id).post(
        f"{PHOTOS}/{job['id']}/orientation", json={"kant1": kant1, "gable_a": (kant1 + 2) % 4}
    )
    assert refused.status_code == 422


def test_queued_picture_cannot_go_from_own_to_paid_ai(world: World) -> None:
    photo = straight()
    world.id.own_ai = "egen-modell"
    job = upload(world, A.id, photo.jpeg, width=480, length=1200)
    corners, kant1 = kant1_of(job, photo)
    path = f"{PHOTOS}/{job['id']}"
    client = world.as_(A.id)
    body = {"corners": corners, "kant1": kant1, "ai": True, "consent": True}
    body["quote"] = quote_for(world, A.id, job, body)
    assert client.post(f"{path}/read", json=body).status_code == 200
    world.id.own_ai = None
    world.app.state.photos.work()
    assert not world.id.reservations and not world.id.reads
    stopped = client.get(path).json()
    assert stopped["state"] == "failed"
    assert "godkänner" in stopped["message"]
    world.id.answer = truth_answer(syntetisk.straight_scene(), {("A1", "B1"), ("A2", "B2")})
    done = read(world, A.id, stopped, photo, ai=True, consent=True)
    assert done["cost"] == 12 and int(world.id.reads) == 1


@pytest.mark.parametrize("during", [False, True])
@pytest.mark.parametrize("own", [False, True])
def test_paid_to_own_or_same_model_other_provider(world: World, during: bool, own: bool) -> None:
    photo = straight()
    world.id.own_ai = "samma-modell" if own else None
    job = upload(world, A.id, photo.jpeg, width=480, length=1200)
    corners, kant1 = kant1_of(job, photo)
    path = f"{PHOTOS}/{job['id']}"
    client = world.as_(A.id)
    body = {"corners": corners, "kant1": kant1, "ai": True, "consent": True}
    body["quote"] = quote_for(world, A.id, job, body)
    if during:
        assert client.post(f"{path}/read", json=body).status_code == 200
    world.id.own_ai = "samma-modell"
    world.id.revision = "prov-2"
    if during:
        world.app.state.photos.work()
        stopped = client.get(path).json()
        assert stopped["state"] == "failed" and "godkänner" in stopped["message"]
    else:
        response = client.post(f"{path}/read", json=body)
        assert (response.status_code, response.json()["code"]) == (409, "consent_required")
    assert not world.id.reservations and not world.id.reads
    assert not client.get(f"{PHOTOS}/consent", params={"module": job["module"]}).json()["given"]


def test_photo_quote_identifies_operation_image_and_selection(world: World) -> None:
    photo = straight()
    job = upload(world, A.id, photo.jpeg, width=480, length=1200)
    corners, kant1 = kant1_of(job, photo)
    path = f"{PHOTOS}/{job['id']}"
    client = world.as_(A.id)
    ask = {"corners": corners, "kant1": kant1, "ai": True, "consent": True}
    offered_quote = quote_for(world, A.id, job, ask)
    for change in (
        {"quote": None},
        {"frame": 1},
        {"kant1": (kant1 + 1) % 4},
        {"corners": list(reversed(corners))},
    ):
        body = {**ask, "quote": offered_quote, **change}
        response = client.post(f"{path}/read", json=body)
        assert response.json()["code"] == "consent_required"
    assert not world.id.reservations and not world.id.reads
    read(world, A.id, job, photo)
    key = "forbindelser"
    offer = offered(world, A.id, job)
    quote = closeup_quote(offer, UUID(job["id"]), key, photo.jpeg)
    world.id.revision = "prov-2"
    url = f"{path}/questions/{key}/closeup"
    for old in [offered_quote, quote]:
        _, files = _form({"consent": True, "quote": old}, photo.jpeg)
        refused = client.post(url, files=files)
        assert (refused.status_code, refused.json()["code"]) == (409, "consent_required")
    assert not world.id.reads and not world.id.reservations
    fresh = closeup_quote(offered(world, A.id, job), UUID(job["id"]), key, photo.jpeg)
    _, files = _form({"consent": True, "quote": fresh}, photo.jpeg)
    world.id.answer = lambda prompt: '{"svar":"ja"}'
    answer = client.post(url, files=files)
    assert answer.status_code == 200, answer.text
    assert answer.json()["cost"] == 12
    assert int(world.id.reads) == 1


@pytest.mark.parametrize("stage", ["tokens/reservations", "meter"])
def test_changed_connection_between_cad_and_id(
    world: World, monkeypatch: pytest.MonkeyPatch, stage: str
) -> None:
    photo = straight()
    job = upload(world, A.id, photo.jpeg, width=480, length=1200)
    respond = world.id.meter_answer
    start = world.id.balance

    def change(request: httpx.Request, what: str) -> httpx.Response:
        if what == stage:
            world.id.revision = "ny-anslutning"
        return respond(request, what)

    monkeypatch.setattr(world.id, "meter_answer", change)
    stopped = read(world, A.id, job, photo, ai=True, consent=True)
    assert stopped["state"] == "failed" and "godkänner" in stopped["message"]
    assert world.id.balance == start and not world.id.reads
    assert len(world.id.reservations) == (0 if stage == "tokens/reservations" else 1)
    assert all(r["state"] == "returned" for r in world.id.reservations.values())

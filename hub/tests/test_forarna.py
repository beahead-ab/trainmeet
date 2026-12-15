"""Förarna in Planering (PLAN-40, LOK-34, LF21): the general instructions the duties refer to, as
text or as a PDF. They are kept in the meet package, the text in about and the PDF as an
attachment with its checksum beside the package, and go with the next version to Drift, where
Lokföraren shows what there is.

Värnamo's planning file brings its general instructions as text; the planner may change them.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from contracts import driver as contract
from contracts import planning
from contracts.common import Language
from contracts.meet import AttachmentKind
from hub.tests.start import start_meet
from hub.tests.test_driver_api import phone
from hub.tests.test_planering import (
    API,
    DRIFT,
    MEET,
    PIN,
    new_hub,
    publish_draft,
    save,
    upload,
)
from hub.tests.test_planering import (
    revision as draft_revision,
)

PDF = b"%PDF-1.7\n" + b"0" * 2048 + b"\n%%EOF\n"
OTHER_PDF = b"%PDF-1.7\n" + b"1" * 2048 + b"\n%%EOF\n"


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


def test_original_is_private_and_bound_to_the_actual_assignment(planned: TestClient) -> None:
    meet = f"{API}/meets/{MEET}"
    public = TestClient(planned.app)
    draft = planned.get(meet).json()
    duty = draft["package"]["duties"][0]["id"]
    path = f"{meet}/duties/{duty}/original.pdf"
    revision = draft["revision"]
    query = {"revision": revision}
    assert public.post(path, params=query, content=PDF).status_code == 401
    assert planned.post(path, params=query, content=b"not a pdf").status_code == 415
    assert planned.post(path.replace(duty, "missing"), params=query, content=PDF).status_code == 404
    saved = planned.post(path, params=query, content=PDF)
    assert saved.status_code == 200, saved.text
    assert planned.post(path, params=query, content=OTHER_PDF).status_code == 412
    data = saved.json()
    assert planned.get(path).content == PDF
    assert public.get(path).status_code == 401
    assert data["package"]["attachments"] == draft["package"]["attachments"]
    assert publish_draft(planned, meet).status_code == 201
    second = planned.post(path, params={"revision": data["revision"]}, content=OTHER_PDF)
    assert second.status_code == 200
    assert publish_draft(planned, meet).status_code == 201
    assert planned.get(path).content == OTHER_PDF
    removed = planned.post(path, params={"revision": second.json()["revision"], "remove": "true"})
    assert removed.status_code == 200
    assert "original_sha256" not in removed.json()["package"]["duties"][0]
    assert planned.get(path).status_code == 404
    assert planned.post(DRIFT + "/start", json={"meet": MEET, "version": 1}).status_code == 201
    anna = phone(planned.app, planned, "Anna")
    bo = phone(planned.app, planned, "Bo")
    api = DRIFT + "/drivers"
    claimed = anna.post(api + "/claim", json={"kind": "duty", "id": duty})
    assert claimed.status_code == 200, claimed.text
    marker = claimed.headers["X-TrainMeet-Assignment"]
    url = f"{api}/original.pdf?assignment={marker}"
    assert public.get(url).status_code == 401
    assert bo.get(url).status_code in (404, 409)
    received = anna.get(url)
    assert received.status_code == 200 and received.content == PDF
    assert received.headers["cache-control"] == "no-store"
    assert received.headers["content-type"] == "application/pdf"
    assert anna.post(api + "/release", json={}).status_code == 200
    assert anna.get(url).status_code in (404, 409)
    assert anna.post(api + "/claim", json={"kind": "duty", "id": duty}).status_code == 200
    assert anna.get(url).status_code == 409


def test_the_instructions_are_text_or_a_pdf_in_the_package(planned: TestClient) -> None:
    imported = draft(planned).package
    assert imported is not None and imported.about[Language.SV].instructions, (
        "from the planning file"
    )
    saved = save(planned, {"instructions": "text", "language": "sv", "text": "Kör lugnt."})
    assert saved.status_code == 200, saved.text
    package = draft(planned).package
    assert package is not None and package.about[Language.SV].instructions == "Kör lugnt."
    # The PDF: kept by its checksum, and in the package as an attachment.
    sent = planned.post(
        f"{API}/meets/{MEET}/instructions.pdf",
        params={"revision": draft_revision(planned), "name": "Allmänt.pdf"},
        content=PDF,
    )
    assert sent.status_code == 200, sent.text
    package = draft(planned).package
    assert package is not None
    (pdf,) = [a for a in package.attachments if a.kind == AttachmentKind.INSTRUCTIONS]
    assert (pdf.filename, pdf.size, pdf.media_type) == ("Allmänt.pdf", len(PDF), "application/pdf")
    read = TestClient(planned.app).get(f"{API}/meets/{MEET}/attachments/{pdf.id}")
    assert (read.status_code, read.content) == (200, PDF), "everyone may look at the plan"
    # A new PDF replaces the one before; the text stays.
    planned.post(
        f"{API}/meets/{MEET}/instructions.pdf",
        params={"revision": draft_revision(planned)},
        content=OTHER_PDF,
    )
    package = draft(planned).package
    assert package is not None
    assert [a.size for a in package.attachments if a.kind == AttachmentKind.INSTRUCTIONS] == [
        len(OTHER_PDF)
    ]
    assert package.about[Language.SV].instructions == "Kör lugnt."
    # Taken away, and only a PDF is a PDF.
    assert save(planned, {"instructions": "pdf", "pdf": None}).status_code == 200
    package = draft(planned).package
    assert package is not None and package.attachments == []
    assert (
        planned.post(
            f"{API}/meets/{MEET}/instructions.pdf",
            params={"revision": draft_revision(planned)},
            content=b"<html>",
        ).status_code
        == 415
    )


def test_only_the_planner_adds_them(planned: TestClient) -> None:
    looker = TestClient(planned.app)
    assert (
        looker.post(
            f"{API}/meets/{MEET}/instructions.pdf",
            params={"revision": draft_revision(looker)},
            content=PDF,
        ).status_code
        == 401
    )
    refused = looker.post(
        f"{API}/meets/{MEET}/changes",
        json={"revision": 0, "changes": [{"instructions": "text", "text": "x"}]},
    )
    assert refused.status_code == 401


def test_lokforaren_shows_what_the_version_has(planned: TestClient) -> None:
    """LOK-34: with the version, the text and the PDF reach Drift, and the drivers read them."""
    save(planned, {"instructions": "text", "language": "en", "text": "Drive gently."})
    planned.post(
        f"{API}/meets/{MEET}/instructions.pdf",
        params={"revision": draft_revision(planned)},
        content=PDF,
    )
    assert publish_draft(planned).status_code == 201
    assert planned.post(DRIFT + "/start", json={"meet": MEET, "version": 1}).status_code == 201
    looker = TestClient(planned.app)
    response = looker.get(DRIFT + "/drivers/instructions")
    revision = response.headers["X-TrainMeet-Revision"]
    shown = contract.Instructions.model_validate(response.json())
    assert shown.text["en"] == "Drive gently." and shown.text["sv"]
    assert shown.pdf == DRIFT + "/drivers/instructions.pdf"
    assert looker.get(shown.pdf, params={"revision": revision}).content == PDF
    assert looker.get(shown.pdf, params={"revision": "earlier"}).status_code == 409
    read = looker.get(DRIFT + "/drivers/instructions.pdf")
    assert (read.status_code, read.content, read.headers["content-type"]) == (
        200,
        PDF,
        "application/pdf",
    )
    # Värnamo has duties with their difficulty: the list shows them as on the papers' fronts.
    code = planned.get(DRIFT + "/drivers/connect").json()["code"]
    driver = TestClient(planned.app)
    joined = driver.post(
        DRIFT + "/drivers/join", json={"code": code, "name": "Anna", "level": "experienced"}
    )
    assert joined.status_code == 201
    listed = contract.ServiceList.model_validate(driver.get(DRIFT + "/drivers/services").json())
    assert listed.kind == "duty" and listed.services
    assert listed.services[0].level == "experienced"
    # Even restarting the same version revokes a link from the previous run.
    assert start_meet(planned, meet=MEET).status_code == 201
    assert looker.get(shown.pdf, params={"revision": revision}).status_code == 409

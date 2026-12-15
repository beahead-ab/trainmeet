"""An owner's file to a reviewed, independent station via the TKL API."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from contracts.tkl import TklDrawing, TklJmri
from tkl.store import LOCAL, TklStore
from tkl.studio import jmri, jmri_file
from tkl.tests.test_app import API, set_up, tkl
from tkl.tests.test_app_rita import R, level, neighbours, put, rita, version
from tkl.tests.test_studio_fran_cad import confirmed
from tkl.tests.test_studio_jmri import XML, archive

J = R + "/jmri"


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    made = tkl(tmp_path)
    assert set_up(made).status_code == 201
    return made


def proposal(client: TestClient, file: bytes = XML) -> str:
    panels = client.post(J, content=file)
    assert panels.status_code == 200 and panels.headers["cache-control"] == "no-store"
    found = TklJmri.model_validate(panels.json())
    return f"{J}/{found.panels[0].key}/forslag"


def test_preview_only_then_the_owners_explicit_draft_and_use(client: TestClient) -> None:
    start = rita(client.get(R))
    file = archive(XML)
    url = proposal(client, file)
    assert rita(client.get(R)) == start
    response = client.post(url, content=file, headers=version(start))
    assert response.headers["cache-control"] == "no-store"
    draft = rita(response)
    assert draft == rita(client.get(R))
    assert draft.state == "draft" and level(client) == 0
    assert (draft.model.station_id, draft.model.name) == ("exb", "Exempelby")
    assert draft.revision != start.revision
    assert "STYRNING" not in response.text and "LT2048" not in response.text
    refused = client.post(R + "/use", headers=version(draft))
    assert refused.status_code == 422 and "inte bekräftade" in refused.text
    model = confirmed(draft.drawing.model)
    saved = rita(
        client.put(
            R,
            content=draft.drawing.model_copy(update={"model": model}).model_dump_json(),
            headers=version(draft),
        )
    )
    assert level(client) == 0 and saved.revision != draft.revision
    used = rita(client.post(R + "/use", headers=version(saved)))
    assert used.state == "in_use" and level(client) == 1
    assert used.model == rita(client.get(R)).model
    assert [t.id for t in used.model.station_tracks] == ["1"]
    assert used.model.panel and not used.model.pieces[0].geometry


def test_bad_files_and_unreviewed_replacements_leave_the_draft_alone(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    start = rita(client.get(R))
    url = proposal(client)
    latest = put(client, neighbours())
    for bad in [b"oops", XML.replace(b"EC2", b"EC3"), archive(XML)]:
        assert client.post(url, content=bad, headers=version(latest)).status_code == 422
    assert client.post(url, content=XML).status_code == 412
    assert client.post(url, content=XML, headers=version(start)).status_code == 412
    assert client.post(J, content=b"<layout/>").status_code == 422
    monkeypatch.setattr(jmri_file, "LIMIT", len(XML) - 1)
    for endpoint in [J, url]:
        assert client.post(endpoint, content=XML, headers=version(latest)).status_code == 413
    assert rita(client.get(R)) == latest


def test_access_and_origin_checked_for_each_read(client: TestClient) -> None:
    url = proposal(client)
    current = version(rita(client.get(R)))
    for endpoint in [J, url]:
        headers = {**current, "Origin": "https://annan.invalid"}
        assert client.post(endpoint, content=XML, headers=headers).status_code == 403
    assert client.post(API + "/lock").status_code == 200
    for endpoint in [J, url]:
        assert client.post(endpoint, content=XML, headers=current).status_code == 401


@pytest.mark.parametrize("lock", [False, True])
def test_change_during_proposal_stops_the_write(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, lock: bool
) -> None:
    start = rita(client.get(R))
    url = proposal(client)
    read = jmri.drawing
    store: TklStore = client.app.state.store  # type: ignore[attr-defined]

    def change(file: bytes, key: str, station_id: str, name: str, *, group: bool) -> TklDrawing:
        draft = read(file, key, station_id, name, group=group)
        if lock:
            assert client.post(API + "/lock").status_code == 200
        else:
            TklStore(store.path).save_drawing(LOCAL, neighbours())
        return draft

    monkeypatch.setattr(jmri, "drawing", change)
    response = client.post(url, content=XML, headers=version(start))
    assert response.status_code == (401 if lock else 412)
    assert store.drawing(LOCAL) == (None if lock else neighbours())

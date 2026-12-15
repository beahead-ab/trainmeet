"""Studio's outside (#794): only save or version what the owner reviewed."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from contracts.tkl import TklStudio
from tkl.tests.test_app import API, set_up, tkl
from tkl.tests.test_app_manover import SETTINGS, owners, used, with_everything

LIST = API + "/studio"
VERSION = LIST + "/version"
HEADER = "X-TrainMeet-Outside"


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    made = tkl(tmp_path)
    assert set_up(made).status_code == 201
    return made


def read(client: TestClient) -> TklStudio:
    answer = client.get(LIST)
    assert answer.status_code == 200 and "no-store" in answer.headers["cache-control"]
    return TklStudio.model_validate(answer.json())


def seen(studio: TklStudio) -> dict[str, str]:
    assert studio.revision
    return {HEADER: studio.revision}


def test_only_the_list_the_owner_saw_can_be_saved_or_versioned(client: TestClient) -> None:
    first = read(client)
    draft = first.draft.model_dump(mode="json")
    draft["tracks"][0]["label"] = "Lastkajen"
    kept = client.put(LIST, json=draft, headers=seen(first))
    assert kept.status_code == 200
    latest = read(client)
    assert latest == TklStudio.model_validate(kept.json())
    assert latest.revision != first.revision

    draft["tracks"][0]["label"] = "Stationshuset"
    for denied in (
        client.put(LIST, json=draft, headers=seen(first)),
        client.post(VERSION, headers=seen(first)),
        client.post(VERSION, headers={HEADER: ""}),
    ):
        assert denied.status_code == 412 and "Granska Utsidan" in denied.text
    assert read(client) == latest
    assert latest.draft.tracks[0].label == "Lastkajen" and not latest.versions

    made = client.post(VERSION, headers=seen(latest))
    version = TklStudio.model_validate(made.json())
    assert version == read(client) and not version.changed
    assert version.revision != latest.revision
    assert [v.number for v in version.versions] == [1]
    # The answer got lost. The old view cannot make a second version or edit
    # the list under the impression that the first version never existed.
    assert client.post(VERSION, headers=seen(latest)).status_code == 412
    assert client.put(LIST, json=draft, headers=seen(latest)).status_code == 412
    assert client.post(VERSION, headers=seen(version)).status_code == 200
    assert read(client) == version

    saved = client.put(LIST, json=draft, headers=seen(version))
    assert saved.status_code == 200
    assert read(client).draft.tracks[0].label == "Stationshuset"


def test_a_new_model_or_new_panel_settings_need_review(client: TestClient) -> None:
    initial = read(client)
    station, _ = with_everything()
    model = used(client, station)
    current = read(client)
    assert current.station_model and current.revision != initial.revision
    assert client.post(VERSION, headers=seen(initial)).status_code == 412
    draft = initial.draft.model_dump(mode="json")
    assert client.put(LIST, json=draft, headers=seen(initial)).status_code == 412
    assert client.put(LIST, json=draft, headers=seen(current)).status_code == 409
    assert client.put(SETTINGS, json=owners(model)).status_code == 200
    changed = read(client)
    assert changed.draft == current.draft and changed.revision != current.revision
    assert client.post(VERSION, headers=seen(current)).status_code == 412
    assert read(client) == changed and not changed.versions
    assert client.post(VERSION, headers=seen(changed)).status_code == 200
    assert not read(client).changed


def test_a_revision_is_not_a_pin(client: TestClient) -> None:
    first = read(client)
    assert client.post(API + "/lock").json()["unlocked"] is False
    assert client.get(LIST).status_code == 401
    assert client.post(VERSION, headers=seen(first)).status_code == 401
    draft = first.draft.model_dump(mode="json")
    assert client.put(LIST, headers=seen(first), json=draft).status_code == 401

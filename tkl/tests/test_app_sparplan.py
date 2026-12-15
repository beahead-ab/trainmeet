"""Spårplan (#788): review the same station that an import or removal would replace."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response

from contracts.tkl import TklDrawing, TklStationPlan
from tkl.store import LOCAL
from tkl.tests.provstation import bangard
from tkl.tests.test_app import API, set_up, tkl
from tkl.tests.test_app_dela import D, edit
from tkl.tests.test_app_model import STATIONS, file_of
from tkl.tests.test_app_stallverk import with_model
from tkl.tests.test_studio_dela import drawn

PLAN = API + "/studio/sparplan"
MODEL = API + "/studio/model"
REFERENCE = API + f"/referens/{STATIONS[0]}/use"
RITA = API + "/studio/rita"


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    made = tkl(tmp_path)
    assert set_up(made).status_code == 201
    return made


def read(client: TestClient) -> TklStationPlan:
    answer = client.get(PLAN)
    assert answer.status_code == 200 and "no-store" in answer.headers["cache-control"]
    return TklStationPlan.model_validate(answer.json())


def replace(client: TestClient, operation: str, seen: TklStationPlan | None = None) -> Response:
    headers = {"X-TrainMeet-Station": seen.revision} if seen else {}
    if operation == "reference":
        answer = client.post(REFERENCE, headers=headers)
    elif operation == "file":
        answer = client.put(MODEL, headers=headers, content=file_of(STATIONS[-1]))
    else:
        assert operation == "remove"
        answer = client.delete(MODEL, headers=headers)
    assert isinstance(answer, Response)
    return answer


def test_the_new_view_needs_the_pin(client: TestClient) -> None:
    client.post(API + "/lock")
    assert client.get(PLAN).status_code == 401


@pytest.mark.parametrize("operation", ["reference", "file", "remove"])
def test_a_late_choice_cannot_replace_the_new_model(client: TestClient, operation: str) -> None:
    first = read(client)
    assert first.plan is None and first.blocked is None
    with_model(client)
    current = read(client)
    assert current.plan is not None
    assert current.plan.model_dump(mode="json") == client.get(MODEL).json()
    assert replace(client, operation, first).status_code == 412
    assert replace(client, "reference", current).status_code == 200
    latest = read(client)
    assert latest != current
    assert replace(client, operation, current).status_code == 412
    assert read(client) == latest
    assert replace(client, operation, latest).status_code == 200
    assert (read(client).plan is None) == (operation == "remove")


def test_a_list_needs_review_even_when_neither_window_has_a_model(client: TestClient) -> None:
    seen = read(client)
    url = API + "/studio"
    outside = client.get(url).json()["draft"]
    outside["tracks"][0]["label"] = "Nytt spår"
    assert client.put(url, json=outside).status_code == 200
    after = read(client)
    assert after.plan is None and after != seen
    assert replace(client, "reference", seen).status_code == 412
    assert client.get(url).json()["draft"] == outside


@pytest.mark.parametrize("operation", ["reference", "file", "remove"])
def test_a_change_between_check_and_write_stops_even_an_old_client(
    client: TestClient, operation: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    with_model(client)
    store = client.app.state.store  # type: ignore[attr-defined]
    name = "forget_model" if operation == "remove" else "save_model"
    write = getattr(store, name)
    save = store.save_model
    other = bangard()

    def interrupt(*args: Any, **kwargs: Any) -> Any:
        save(LOCAL, other)
        return write(*args, **kwargs)

    monkeypatch.setattr(store, name, interrupt)
    assert replace(client, operation).status_code == 412
    assert store.station_model(LOCAL).parts == other.parts


def test_a_draft_survives_even_a_change_from_the_reviewed_plan(client: TestClient) -> None:
    with_model(client, bangard().model_copy(update={"parts": []}))
    store = client.app.state.store  # type: ignore[attr-defined]
    station = store.station_model(LOCAL)
    store.save_drawing(LOCAL, TklDrawing(model=station))
    assert store.drawing(LOCAL) is not None
    drawing = read(client)
    for operation in ("reference", "file", "remove"):
        answer = replace(client, operation, drawing)
        assert answer.status_code == 409 and "Rita" in answer.json()["detail"]
        assert read(client) == drawing
    assert client.put(D, json=edit(drawn())).status_code == 200
    both = read(client)
    assert both.blocked and "Dela stationen" in both.blocked
    for operation in ("reference", "file", "remove"):
        for checked in (None, drawing, both):
            answer = replace(client, operation, checked)
            assert answer.status_code == 409 and "Dela stationen" in answer.json()["detail"]
            assert read(client) == both
    refused = client.post(RITA + "/use")
    assert refused.status_code == 409 and "Dela stationen" in refused.json()["detail"]
    assert read(client) == both
    assert store.station_model(LOCAL) == station
    assert client.post(D + "/use").status_code == 200
    assert store.drawing(LOCAL).model.parts == [drawn()]
    assert client.post(RITA + "/use").status_code == 200
    assert store.station_model(LOCAL).parts == [drawn()]


def test_level_zero_keeps_a_new_drawing_and_reports_it(client: TestClient) -> None:
    before = read(client)
    store = client.app.state.store  # type: ignore[attr-defined]
    store.save_drawing(LOCAL, TklDrawing(model=bangard()))
    with_draft = read(client)
    assert with_draft.plan is None and with_draft != before
    assert with_draft.blocked and "Rita" in with_draft.blocked
    assert replace(client, "file").status_code == 409
    assert replace(client, "remove").status_code == 409
    for seen in (before, with_draft):
        refused = replace(client, "reference", seen)
        assert refused.status_code == 409 and "Rita" in refused.json()["detail"]
        assert read(client) == with_draft


def test_even_a_reviewed_plan_waits_for_the_route(client: TestClient) -> None:
    with_model(client, bangard().model_copy(update={"parts": []}))
    seen = read(client)
    laid = client.post(API + "/stallverk/route", json={"start": "In", "end": "11"})
    assert laid.json()["accepted"], laid.text
    for operation in ("reference", "file", "remove"):
        busy = replace(client, operation, seen)
        assert busy.status_code == 409 and "Lös ut vägarna" in busy.json()["detail"]
        assert read(client) == seen

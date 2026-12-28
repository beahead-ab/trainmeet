"""Rita's API (#85 del a) under /api/tkl/1/studio/rita: a drawing is kept as a draft, problems
and all; Använd ritningen makes it the station's model only without problems and never while
the interlocking has set routes; a station's model opens as a drawing and comes back the same.
Nothing here names a station (RS13)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from contracts.station_model import Lever, NodeType, Position, to_json
from contracts.tkl import (
    TklDrawing,
    TklDrawingState,
    TklInterlocking,
    TklRita,
    TklStudio,
    TklTrackPlan,
)
from tkl.store import LOCAL, DrawingChanged, TklStore
from tkl.tests.ritning import drawing
from tkl.tests.test_app import API, set_up, tkl
from tkl.tests.test_studio_rita import STATIONS, broken_plan, reference

R = API + "/studio/rita"


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    made = tkl(tmp_path)
    assert set_up(made).status_code == 201
    return made


def rita(answer: Any) -> TklRita:
    assert answer.status_code == 200, answer.text
    return TklRita.model_validate(answer.json())


def put(client: TestClient, given: TklDrawing) -> TklRita:
    return rita(client.put(R, content=given.model_dump_json()))


def level(client: TestClient) -> int:
    return int(client.get(API + "/state").json()["station"]["level"])


def broken() -> TklDrawing:
    """The drawing with its buffer stop taken away: a track that ends in the air."""
    good = drawing()
    nodes = [
        n.model_copy(update={"type": NodeType.JOINT}) if n.type == NodeType.BUFFER_STOP else n
        for n in good.model.nodes
    ]
    return drawing(nodes=nodes)


def neighbours() -> TklDrawing:
    """The drawing with a neighbour at each exit: a change that is no problem."""
    exits = drawing().model.line_exits
    return drawing(line_exits=[e.model_copy(update={"neighbour": "Västby"}) for e in exits])


def test_a_new_station_starts_with_an_empty_grid(client: TestClient) -> None:
    shown = rita(client.get(R))
    assert shown.state == TklDrawingState.NEW
    assert shown.drawing.model.station_id == "exb" and shown.drawing.model.pieces == []
    assert shown.drawing.model.panel is not None and shown.drawing.model.panel.grid.dx == 24
    assert not shown.drawing.proposal
    assert client.post(R + "/use").status_code == 404


def version(view: TklRita) -> dict[str, str]:
    assert view.revision and len(view.revision) == 64
    return {"X-TrainMeet-Drawing": view.revision}


def test_older_screen_cannot_save_use_or_discard_a_different_draft(client: TestClient) -> None:
    start = rita(client.get(R))
    first = rita(client.put(R, content=drawing().model_dump_json(), headers=version(start)))
    newest = rita(client.put(R, content=neighbours().model_dump_json(), headers=version(first)))
    assert len({start.revision, first.revision, newest.revision}) == 3
    assert first.review is None and newest.review is None
    assert newest == rita(client.get(R))
    for late in (start, first):
        for answer in (
            client.put(R, content=broken().model_dump_json(), headers=version(late)),
            client.post(R + "/use", headers=version(late)),
            client.delete(R, headers=version(late)),
        ):
            assert answer.status_code == 412 and "ändrats" in answer.text
        assert rita(client.get(R)) == newest
        assert level(client) == 0
    used = rita(client.post(R + "/use", headers=version(newest)))
    assert used.state == "in_use" and used.revision != newest.revision
    assert used.revision == rita(client.get(R)).revision
    assert client.post(R + "/use", headers=version(newest)).status_code == 412
    assert (
        client.put(R, content=drawing().model_dump_json(), headers=version(start)).status_code
        == 412
    )
    assert level(client) != 0
    next_draft = rita(client.put(R, content=drawing().model_dump_json(), headers=version(used)))
    assert next_draft.state == "draft"
    restored = rita(client.delete(R, headers=version(next_draft)))
    assert restored.revision == used.revision


def test_new_model_beats_first_edit_even_without_a_draft(client: TestClient) -> None:
    from tkl.studio.rita import model_of

    start = rita(client.get(R))
    model = model_of(neighbours())
    assert client.put(API + "/studio/model", content=to_json(model)).status_code == 200
    actual = rita(client.get(R))
    assert actual.revision != start.revision
    assert (
        client.put(R, headers=version(start), content=drawing().model_dump_json()).status_code
        == 412
    )
    assert client.delete(R, headers=version(start)).status_code == 412
    assert rita(client.get(R)) == actual


def test_station_changed_during_the_last_write_is_checked_in_sqlite(client: TestClient) -> None:
    from tkl.studio.rita import model_of

    store: TklStore = client.app.state.store  # type: ignore[attr-defined]
    original = store.drawing_source(LOCAL)
    other = TklStore(store.path)
    other.save_model(LOCAL, model_of(neighbours()))
    with pytest.raises(DrawingChanged):
        store.save_drawing(LOCAL, drawing(), expected_revision=original.revision)
    assert store.drawing(LOCAL) is None
    stale = put(client, drawing())
    latest = put(client, broken())
    with pytest.raises(DrawingChanged):
        store.forget_drawing(LOCAL, expected_revision=stale.revision)
    with pytest.raises(DrawingChanged):
        store.save_model(LOCAL, stale.model, expected_revision=stale.revision)
    assert rita(client.get(R)) == latest


def test_lost_reply_cannot_replay_an_older_save_over_a_newer_edit(client: TestClient) -> None:
    old = version(rita(client.get(R)))
    save = dict(headers=old, content=drawing().model_dump_json())
    assert client.put(R, **save).status_code == 200
    latest = put(client, neighbours())
    assert client.put(R, **save).status_code == 412
    assert rita(client.get(R)) == latest


def test_a_draft_is_kept_with_its_problems_and_cannot_be_used(client: TestClient) -> None:
    shown = put(client, broken())
    assert shown.state == TklDrawingState.DRAFT
    assert shown.drawing.model.station_id == "exb", "the station's own id and name"
    assert shown.loose == ["Stoppbock 1"]
    assert any(f.problem and f.text.startswith("Spåret slutar") for f in shown.findings)
    # Kept on the computer: the same draft comes back.
    assert rita(client.get(R)).drawing == shown.drawing
    used = client.post(R + "/use")
    assert used.status_code == 422
    detail = used.json()["detail"]
    assert detail["message"] == "Ritningen kan inte användas än. Rätta problemen först."
    assert "Noden Stoppbock 1 ska ha två spårbitar men har 1." in detail["problems"]
    assert level(client) == 0
    assert client.get(API + "/studio/model").status_code == 404


def test_rita_counts_both_the_shared_lever_and_the_remaining_switch(client: TestClient) -> None:
    assert put(client, drawing()).lever_count == 3
    pair = Lever(
        id="1/2",
        plus={"1": Position.PLUS, "2": Position.PLUS},
        minus={"1": Position.MINUS, "2": Position.MINUS},
    )
    assert put(client, drawing(levers=[pair])).lever_count == 2


def test_undo_back_to_an_import_without_track_circuits_leaves_no_draft(client: TestClient) -> None:
    # A model imported without circuits has them calculated on first edit (STUDIO-30).
    # Undoing the last change must still return to the exact station that was opened.
    from tkl.studio.rita import model_of

    original = model_of(drawing()).model_copy(update={"panel": None, "track_circuits": []})
    assert client.put(API + "/studio/model", content=original.model_dump_json()).status_code == 200
    before = rita(client.get(R))
    assert before.drawing.proposal and before.state == TklDrawingState.IN_USE
    assert put(client, neighbours()).state == TklDrawingState.DRAFT
    assert put(client, before.drawing).state == TklDrawingState.IN_USE
    assert rita(client.get(R)) == before


def test_preview_is_the_given_drawing_and_does_not_save_or_use_it(client: TestClient) -> None:
    saved = put(client, broken())
    response = client.post(R + "/panel", content=drawing().model_dump_json())
    assert response.status_code == 200
    assert "no-store" in response.headers["cache-control"]
    plan = TklTrackPlan.model_validate(response.json())
    assert plan.panel and plan.panel.lines and len(plan.route_list) == 6
    assert not plan.checks.problems
    assert rita(client.get(R)) == saved
    assert level(client) == 0
    assert client.get(API + "/studio/model").status_code == 404


def test_preview_shows_problems_instead_of_a_stale_panel(client: TestClient) -> None:
    put(client, drawing())
    assert client.post(R + "/use").status_code == 200
    active = client.get(API + "/studio/model").json()
    answer = client.post(R + "/panel", content=broken().model_dump_json())
    assert answer.status_code == 200
    plan = TklTrackPlan.model_validate(answer.json())
    assert plan.checks.problems and not plan.panel and not plan.route_list
    assert client.get(API + "/studio/model").json() == active
    assert rita(client.get(R)).state == TklDrawingState.IN_USE


def test_preview_has_the_same_drawing_and_origin_checks_as_save(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    url = R + "/panel"
    headers = {"Content-Length": str(8 * 1024 * 1024 + 1)}
    assert client.post(url, content="{}", headers=headers).status_code == 413
    monkeypatch.setattr("tkl.app.MODEL_LIMIT", 2)
    assert client.post(url, content=iter([b"{", b"}"])).status_code == 422
    assert client.post(url, content=iter([b"{}", b" "])).status_code == 413
    refused = client.post(
        url, content=drawing().model_dump_json(), headers={"Origin": "https://other.invalid"}
    )
    assert refused.status_code == 403
    assert rita(client.get(R)).state == TklDrawingState.NEW


def test_using_the_drawing_makes_it_the_station_s_model(client: TestClient) -> None:
    shown = put(client, drawing())
    assert shown.state == TklDrawingState.DRAFT
    assert sum(shown.routes.values()) == 6
    used = rita(client.post(R + "/use"))
    assert used.state == TklDrawingState.IN_USE
    assert level(client) == 2
    assert client.get(API + "/studio/model").json()["summary"]["plan"] is True
    kept = client.app.state.store.station_model("lokal")  # type: ignore[attr-defined]
    assert kept is not None and kept.panel is not None and kept.station_id == "exb"
    assert used.model == kept
    # The outside is derived from it (TKL92), ready for a new version (STUDIO-06).
    studio = TklStudio.model_validate(client.get(API + "/studio").json())
    assert studio.station_model and studio.changed
    assert [t.id for t in studio.draft.tracks] == ["1", "2"]
    assert [e.id for e in studio.draft.exits] == ["A", "B"]
    version = TklStudio.model_validate(client.post(API + "/studio/version").json())
    assert version.versions[0].number == 1 and not version.changed
    # And Ställverket runs it.
    state = TklInterlocking.model_validate(client.get(API + "/stallverk").json())
    assert state.level == 2 and "S1v" in state.sections
    # The drawing of the model in use is no draft; saving it unchanged keeps it in use.
    again = rita(client.get(R))
    assert again.state == TklDrawingState.IN_USE
    assert put(client, again.drawing).state == TklDrawingState.IN_USE
    assert client.app.state.store.drawing("lokal") is None  # type: ignore[attr-defined]


def test_a_draft_can_be_thrown_away(client: TestClient) -> None:
    put(client, drawing())
    rita(client.post(R + "/use"))
    assert put(client, neighbours()).state == TklDrawingState.DRAFT
    back = rita(client.delete(R))
    assert back.state == TklDrawingState.IN_USE
    assert back.drawing.model.line_exits[0].neighbour is None


def test_the_drawing_is_not_used_while_the_interlocking_has_routes(client: TestClient) -> None:
    put(client, drawing())
    rita(client.post(R + "/use"))
    laid = client.post(API + "/stallverk/route", json={"start": "A1", "end": "1Ö"})
    assert laid.status_code == 200 and laid.json()["accepted"], laid.text
    assert put(client, neighbours()).state == TklDrawingState.DRAFT, "a draft is always kept"
    refused = client.post(R + "/use")
    assert refused.status_code == 409
    assert "Lös ut vägarna" in refused.json()["detail"]
    assert rita(client.get(R)).state == TklDrawingState.DRAFT, "the draft stays"
    route = client.get(API + "/stallverk").json()["routes"][0]["id"]
    assert client.post(API + "/stallverk/release", json={"route": route}).json()["accepted"]
    assert rita(client.post(R + "/use")).state == TklDrawingState.IN_USE


@pytest.mark.parametrize("station", STATIONS)
def test_a_reference_station_is_redrawn_and_comes_back_the_same(
    client: TestClient, station: str
) -> None:
    """STUDIO-30: the station's model opens in Rita; saved without a change, nothing changes."""
    assert client.post(API + f"/referens/{station}/use").status_code == 200
    store = client.app.state.store  # type: ignore[attr-defined]
    before = to_json(store.station_model("lokal"))
    opened = rita(client.get(R))
    assert opened.state == TklDrawingState.IN_USE
    assert opened.drawing.proposal == (reference(station).panel is None)
    sent = json.loads(opened.drawing.model_dump_json())
    assert rita(client.put(R, json=sent)).state == TklDrawingState.IN_USE
    assert rita(client.post(R + "/use")).state == TklDrawingState.IN_USE
    assert to_json(store.station_model("lokal")) == before


def test_a_redrawn_plan_that_breaks_the_grid_is_refused_with_the_reason(
    client: TestClient,
) -> None:
    """STD-26: the redrawn plan is kept as a draft, with the problem, and not taken into use."""
    station = next(s for s in STATIONS if reference(s).panel is not None)
    assert client.post(API + f"/referens/{station}/use").status_code == 200
    opened = rita(client.get(R))
    redrawn = opened.drawing.model_copy(update={"model": broken_plan(opened.drawing.model)})
    shown = put(client, redrawn)
    assert shown.state == TklDrawingState.DRAFT
    said = [f.text for f in shown.findings if f.problem]
    assert any(" går genom " in p or " ligger på samma ruta " in p for p in said), said
    refused = client.post(R + "/use")
    assert refused.status_code == 422
    assert refused.json()["detail"]["problems"] == said


def test_a_new_model_leaves_no_draft_behind(client: TestClient) -> None:
    put(client, broken())
    assert client.post(API + f"/referens/{STATIONS[0]}/use").status_code == 200
    assert rita(client.get(R)).state == TklDrawingState.IN_USE


def test_rita_needs_the_pin(tmp_path: Path) -> None:
    made = tkl(tmp_path)
    set_up(made)
    made.post(API + "/lock")
    assert made.get(R).status_code == 401
    assert made.put(R, content=drawing().model_dump_json()).status_code == 401
    assert made.post(R + "/panel", content=drawing().model_dump_json()).status_code == 401
    assert made.post(R + "/use").status_code == 401
    assert made.delete(R).status_code == 401


def test_a_drawing_that_is_not_one_is_refused(client: TestClient) -> None:
    answer = client.put(R, content='{"model": {"format": "något"}}')
    assert answer.status_code == 422
    assert answer.json()["detail"]["message"] == "Ritningen gick inte att läsa."

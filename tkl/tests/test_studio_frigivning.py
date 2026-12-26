"""Studio, Lokal frigivning in Dela stationen (TKL44, TKL103, STD-14, STV-51): what Studio works
out for a local release from the track plan, its checks, and how it is drafted and used with the
parts. No code here names a station (RS13): the reference station is found by its area."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from contracts.station_model import (
    PanelFunction,
    PanelFunctionType,
    Position,
    StationModel,
    StationPart,
)
from contracts.tkl import TklDela, TklDelaRefKind, TklDelaState, TklDrawing
from tkl.stallverk.plant import plant_of
from tkl.store import LOCAL
from tkl.studio import dela, frigivning
from tkl.tests.provstation import bangard, provby
from tkl.tests.test_app import API, set_up, tkl
from tkl.tests.test_app_stallverk import with_model
from tkl.tests.test_stallverk_functions import functions

PLUS, MINUS = Position.PLUS, Position.MINUS
MODELS = Path(__file__).resolve().parents[1] / "referens"
D = API + "/studio/dela"


def release(**more: object) -> PanelFunction:
    """The yard's far end as the owner releases it: both tracks past switch 4."""
    given: dict[str, object] = {
        "type": PanelFunctionType.LOCAL_RELEASE,
        "name": "Växling på bangården",
        "pieces": ["x", "p", "q", "r", "s"],
    }
    given.update(more)
    return PanelFunction.model_validate(given)


def full(**more: object) -> PanelFunction:
    return release(**{"switches": ["4"], "locked": {"3": PLUS}, "signals": ["51", "52"], **more})


def bare(**more: Any) -> StationModel:
    return bangard(**more).model_copy(update={"parts": []})


def problems(model: StationModel, *releases: PanelFunction) -> list[str]:
    found = frigivning.checks(plant_of(model), list(releases), model.parts)
    return [c.text for c in found if c.problem]


def notes(model: StationModel, *releases: PanelFunction) -> list[str]:
    found = frigivning.checks(plant_of(model), list(releases), model.parts)
    return [c.text for c in found if not c.problem]


def test_the_area_suggests_its_switches_its_protection_and_its_signals() -> None:
    """Switch 4 is all in the area, so it goes to the buttons on the modules; 3 has a leg into
    it, so it is locked the other way; the dwarf signals in the area can show shunting."""
    found = frigivning.found(plant_of(bare()), release())
    assert found.release == "Växling på bangården"
    assert found.edge == ["3"]
    assert found.switches == ["4"]
    assert found.locked == {"3": PLUS}
    assert found.signals == ["51", "52"]


def test_a_switch_that_cannot_lead_away_is_not_suggested() -> None:
    """The area is on 3's points side: both its positions lead there."""
    found = frigivning.found(plant_of(bare()), release(pieces=["v", "u"]))
    assert (found.switches, found.locked) == ([], {})


def test_the_reference_station_gets_its_owners_own_setting_as_the_suggestion() -> None:
    """TKL44's first example: the area alone gives the local switches, the protection switches
    with their positions, and the signals that the owner has in the model."""
    tried = 0
    for path in sorted(MODELS.glob("*.tkl.json")):
        model = StationModel.model_validate_json(path.read_text("utf-8"))
        for spec in frigivning.releases_of(model):
            if not spec.track_circuits:
                continue
            tried += 1
            only = spec.model_copy(update={"switches": [], "locked": {}, "signals": []})
            found = frigivning.found(plant_of(model), only)
            assert sorted(found.switches) == sorted(spec.switches)
            assert found.locked == spec.locked
            assert found.levers["111/112"] == ["111", "112"], "both switches on the lever"
            assert sorted(found.signals) == sorted(spec.signals)
            assert problems(model, spec) == []
            assert notes(model, spec) == []
    assert tried == 1


def test_the_reference_stations_can_all_be_used_as_they_are() -> None:
    for path in sorted(MODELS.glob("*.tkl.json")):
        model = StationModel.model_validate_json(path.read_text("utf-8"))
        assert problems(model, *frigivning.releases_of(model)) == []


def test_a_release_that_is_ready_has_no_remarks() -> None:
    assert problems(bare(), full()) == []
    assert notes(bare(), full()) == []


@pytest.mark.parametrize(
    ("change", "said"),
    [
        ({"pieces": [], "switches": [], "signals": [], "locked": {}}, "har inget område"),
        ({"pieces": ["x", "p", "borta"]}, "spårbiten borta finns inte"),
        ({"track_circuits": ["Borta"]}, "spårbiten Borta finns inte"),
        ({"switches": ["9"]}, "växel 9 finns inte"),
        ({"signals": ["99"]}, "signal 99 finns inte"),
        ({"locked": {"9": PLUS}}, "skyddsväxeln 9 finns inte"),
        ({"locked": {"4": PLUS}}, "växel 4 kan inte både vara lokal och låst"),
        ({"pieces": ["x", "p", "q", "a"]}, "hänger inte ihop"),
    ],
)
def test_what_stops_a_release(change: dict[str, object], said: str) -> None:
    found = problems(bare(), full(**change))
    assert len(found) == 1 and said in found[0], found


def test_two_functions_cannot_have_the_same_name() -> None:
    """The panel, the deck and the remote control find a function by its name."""
    model = bare(
        functions=[PanelFunction(type=PanelFunctionType.SIGNAL_STOP, name="Stopp", pieces=["a"])]
    )
    assert problems(model, full(), full()) == [
        "Två panelfunktioner heter Växling på bangården. Ge dem olika namn."
    ]
    assert problems(model, full(name="Stopp")) == [
        "Två panelfunktioner heter Stopp. Ge dem olika namn."
    ]


def test_switches_on_one_lever_are_local_together() -> None:
    """The button on the module lays the whole lever, so a coupled switch must be local too."""
    model = StationModel.model_validate_json(
        next(p for p in MODELS.glob("*.tkl.json") if '"111/112"' in p.read_text("utf-8")).read_text(
            "utf-8"
        )
    )
    [spec] = frigivning.releases_of(model)
    half = spec.model_copy(update={"switches": ["112"], "locked": {"131/132": PLUS}})
    assert problems(model, half) == [
        "Lokal frigivning: växel 112 läggs med samma spak som 111. "
        "Alla på spaken måste vara lokala."
    ]


def test_what_is_only_worth_knowing() -> None:
    """None of these stop Använd: the interlocking keeps the routes away all the same."""
    [open_leg] = notes(bare(), full(locked={}))
    assert "växel 3 leder in i området" in open_leg
    [outside] = notes(bare(), full(switches=["4", "1"]))
    assert "växel 1 ligger utanför området" in outside
    [signal] = notes(bare(), full(signals=["51", "52", "U1"]))
    assert "signal U1 står utanför området" in signal
    [shared] = notes(bangard(), full())
    assert "Bangården" in shared and "egen operatör" in shared
    [switches_only] = notes(bare(), full(pieces=[], locked={}))
    assert "inget område på panelen" in switches_only


def test_the_release_is_the_function_the_interlocking_runs() -> None:
    """What Studio suggests is what the interlocking locks and frees (TKL44)."""
    model = bare(functions=[full()])
    function = plant_of(model).functions["Växling på bangården"]
    assert function.switches == ("4",)
    assert function.locked_parts == {"3": PLUS}
    assert set(function.pieces) == {"x", "p", "q", "r", "s"}


def test_the_other_functions_stay_where_they_are() -> None:
    """The releases change in place among the panel's functions, and a new one comes last."""
    given = functions()
    model = provby(functions=given)
    [old] = frigivning.releases_of(model)
    changed = old.model_copy(update={"note": "Bara på förmiddagen."})
    new = old.model_copy(update={"name": "Andra"})
    names = [f.name for f in given]
    both = frigivning.with_releases(model, [changed, new])
    at = names.index(old.name)
    assert [f.name for f in both.functions] == [*names[: at + 1], "Andra", *names[at + 1 :]]
    assert both.functions[at].note == "Bara på förmiddagen."
    none = frigivning.with_releases(model, [])
    assert [f.name for f in none.functions] == [n for n in names if n != old.name]
    first = frigivning.with_releases(none, [new])
    assert first.functions[-1].name == "Andra"
    assert frigivning.with_releases(model, [old]) == model


# --- through the API ------------------------------------------------------------------------------


def edit(releases: list[PanelFunction] | None, *parts: StationPart) -> dict[str, Any]:
    body: dict[str, Any] = {"parts": [p.model_dump(mode="json") for p in parts]}
    if releases is not None:
        body["releases"] = [r.model_dump(mode="json") for r in releases]
    return body


def shown(response: Any) -> TklDela:
    assert response.status_code == 200, response.text
    return TklDela.model_validate(response.json())


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    made = tkl(tmp_path)
    assert set_up(made).status_code == 201
    with_model(made, bare())
    return made


def test_a_release_is_drafted_checked_and_used(client: TestClient) -> None:
    before = shown(client.get(D))
    assert (before.releases, before.releases_found) == ([], [])
    draft = shown(client.put(D, json=edit([release(pieces=["x", "borta"])])))
    assert draft.state == TklDelaState.DRAFT
    [check] = [c for c in draft.checks if c.problem]
    assert (check.kind, check.id) == (TklDelaRefKind.PIECE, "borta")
    assert (check.part, check.release) == (None, "Växling på bangården")
    assert client.post(D + "/use").status_code == 422

    ready = shown(client.put(D, json=edit([full()])))
    assert ready.releases_found[0].locked == {"3": PLUS}
    used = shown(client.post(D + "/use"))
    assert (used.state, used.releases) == (TklDelaState.IN_USE, [full()])
    store = client.app.state.store  # type: ignore[attr-defined]
    assert store.station_model(LOCAL).functions == [full()]
    # The interlocking runs it at once.
    on = client.post(
        API + "/stallverk/function", json={"function": "Växling på bangården", "action": "on"}
    )
    assert on.status_code == 200 and on.json()["accepted"], on.text


def test_an_older_page_that_sends_only_the_parts_keeps_the_releases(client: TestClient) -> None:
    with_model(client, bare(functions=[full()]))
    [part] = bangard().parts
    draft = shown(client.put(D, json=edit(None, part)))
    assert draft.releases == [full()]
    shown(client.post(D + "/use"))
    store = client.app.state.store  # type: ignore[attr-defined]
    model = store.station_model(LOCAL)
    assert (model.functions, [p.id for p in model.parts]) == ([full()], ["bangarden"])


def test_the_same_releases_make_no_draft_and_only_releases_go_here(client: TestClient) -> None:
    with_model(client, bare(functions=[full()]))
    assert shown(client.put(D, json=edit([full()]))).state == TklDelaState.IN_USE
    # A draft of the releases alone is a draft, and Släng utkastet takes it away.
    assert shown(client.put(D, json=edit([]))).state == TklDelaState.DRAFT
    back = shown(client.delete(D))
    assert (back.state, back.releases) == (TklDelaState.IN_USE, [full()])
    other = full().model_copy(update={"type": PanelFunctionType.SIGNAL_STOP})
    assert client.put(D, json=edit([other])).status_code == 422


def test_ritas_drawing_gets_the_releases_that_were_used(client: TestClient) -> None:
    store = client.app.state.store  # type: ignore[attr-defined]
    model = store.station_model(LOCAL)
    store.save_drawing(LOCAL, TklDrawing(model=model.model_copy(update={"level": 2})))
    shown(client.put(D, json=edit([full()])))
    shown(client.post(D + "/use"))
    assert store.drawing(LOCAL).model.functions == [full()]


def test_a_renamed_release_keeps_its_automat_in_the_remote_control(client: TestClient) -> None:
    """Fjärrstyrning finds the function by its name: the owner's new name follows along."""
    with_model(client, bare(functions=[full()]))
    remote = client.get(API + "/studio/fjarrstyrning").json()
    settings = remote["settings"]
    settings["automats"] = [
        {"code": "L7", "kind": "local_release", "function": "Växling på bangården"}
    ]
    kept = client.put(API + "/studio/fjarrstyrning", json=settings)
    assert kept.status_code == 200, kept.text
    shown(client.put(D, json=edit([full(name="Växling vid lastkajen")])))
    shown(client.post(D + "/use"))
    after = client.get(API + "/studio/fjarrstyrning").json()
    [automat] = after["settings"]["automats"]
    assert (automat["code"], automat["function"]) == ("L7", "Växling vid lastkajen")


def test_the_view_shows_both(client: TestClient) -> None:
    """One area, two uses (TKL103): the part and the release rest on the same sections."""
    [part] = bangard().parts
    view = shown(client.put(D, json=edit([full()], part)))
    assert [f.part for f in view.found] == ["bangarden"]
    assert [f.release for f in view.releases_found] == ["Växling på bangården"]
    assert set(dela.area_of(plant_of(bare()), full())) <= set(dela.area_of(plant_of(bare()), part))

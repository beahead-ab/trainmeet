"""Bana (H84, PLAN-29). A reviewed route is one decision even across station boundaries."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import pytest

from contracts.meet import ClearanceMode, Place, PlaceKind, Section, SectionPart, TrackKind
from contracts.planning import (
    PLANNER,
    AddSections,
    Draft,
    ImportResult,
    NewMeet,
    SectionChange,
    SectionTracksChange,
    Source,
)
from planering.store import Planning, PlanningError, StaleDraft
from planering.tests.test_planning import MON, SUN, result, source

PATH = ["m", "t", "o", "s"]


def plan(src: Source, *, existing: list[Section] | None = None) -> ImportResult:
    base = result(src)
    extra = [
        Place(id="m", code="My", name="Mellby", kind=PlaceKind.MANNED),
        Place(id="t", code="T", name="Torp", kind=PlaceKind.HALT),
        Place(id="o", code="Öy", name="Östby", kind=PlaceKind.UNMANNED),
        Place(id="s", code="Sh", name="Sjöhagen", kind=PlaceKind.MANNED),
        Place(id="i", code="I", name="Industrin", kind=PlaceKind.HALT),
    ]
    entry = Section(
        id="approach",
        place_a="nby",
        place_b="m",
        parts=[
            SectionPart(id="in", from_place="nby", to_place="i"),
            SectionPart(id="out", from_place="i", to_place="m"),
        ],
    )
    return base.model_copy(
        update={
            "package": base.package.model_copy(
                update={
                    "places": [*base.package.places, *extra],
                    "sections": [*base.package.sections, entry, *(existing or [])],
                }
            )
        }
    )


@pytest.fixture
def prepared(tmp_path: Path) -> tuple[Planning, Draft]:
    store = Planning(tmp_path / "planering.sqlite3")
    meet = store.create(NewMeet(name="Grimslöv", first_date=MON, last_date=SUN)).meet
    src = source()
    return store, store.add_source(meet.id, src, b"1", plan(src))


def route(draft: Draft) -> AddSections:
    return AddSections(
        revision=draft.revision, places=PATH, tracks=[TrackKind.DOUBLE, TrackKind.SINGLE]
    )


def test_station_splits_halt_stays_in_one_section(prepared: tuple[Planning, Draft]) -> None:
    store, draft = prepared
    meet = draft.meet.id
    before = store.freeze(meet)
    saved = store.add_sections(meet, route(draft))
    assert saved.revision == draft.revision + 1
    assert store.draft(meet) == saved
    first, second = saved.added_sections
    assert (first.place_a, first.place_b, first.tracks) == ("m", "o", TrackKind.DOUBLE)
    assert (second.place_a, second.place_b, second.tracks) == ("o", "s", TrackKind.SINGLE)
    assert first.clearance_mode is second.clearance_mode is None
    assert [(p.from_place, p.to_place) for p in first.parts] == [("m", "t"), ("t", "o")]
    assert [(p.from_place, p.to_place) for p in second.parts] == [("o", "s")]
    refs = {f.ref for f in saved.facts if f.origins[0].source == PLANNER}
    for item in saved.added_sections:
        assert f"section:{item.id}" in refs
        assert all(f"part:{p.id}" in refs for p in item.parts)
    version = store.freeze(meet)
    assert len(version.sections) == len(before.sections) + 2
    assert version.sections[-2].side_at_a and version.sections[-2].side_at_b
    assert [s.parts for s in version.sections[-2:]] == [first.parts, second.parts]
    with pytest.raises(StaleDraft):
        store.add_sections(meet, route(draft))
    assert store.draft(meet) == saved


@pytest.mark.parametrize(
    "path",
    [
        ["m", "t", "o", "m"],
        ["m", "o", "t", "s", "t"],
        ["m", "t"],
        ["i", "m"],
        ["i", "t"],
        ["m", "missing", "o", "s"],
        ["m", "o"],
        ["m", "o", "s", "i", "nby"],
    ],
)
def test_rejects_unknown_repeated_halt_end_or_wrong_track_count(
    prepared: tuple[Planning, Draft],
    path: list[str],
) -> None:
    store, draft = prepared
    with pytest.raises(PlanningError):
        store.add_sections(draft.meet.id, route(draft).model_copy(update={"places": path}))
    assert store.draft(draft.meet.id) == draft


def test_last_leg_is_a_duplicate_in_reverse_nothing_is_saved(
    prepared: tuple[Planning, Draft],
) -> None:
    store, draft = prepared
    meet = draft.meet.id
    single = AddSections(revision=draft.revision, places=["s", "i", "o"], tracks=[TrackKind.SINGLE])
    saved = store.add_sections(meet, single)
    with pytest.raises(PlanningError, match="finns redan"):
        store.add_sections(meet, route(saved))
    with pytest.raises(PlanningError, match="Delsträckan"):
        store.add_sections(
            meet,
            AddSections(revision=saved.revision, places=["m", "i", "s"], tracks=[TrackKind.SINGLE]),
        )
    assert store.draft(meet) == saved


def test_choices_survive_a_reread_but_never_override_an_imported_route(
    prepared: tuple[Planning, Draft],
) -> None:
    store, draft = prepared
    meet = draft.meet.id
    first, second = store.add_sections(meet, route(draft)).added_sections
    store.change(
        meet,
        SectionTracksChange(section=first.id, tracks=TrackKind.SINGLE),
        SectionChange(section=first.id, clearance_mode=ClearanceMode.DIRECT),
    )
    src = source(digest="b")
    check = store.preview(meet, src, b"2", plan(src), revision=store.draft(meet).revision)
    assert check.kept == 4 and check.sections.added == check.sections.removed == 0
    again = store.add_source(meet, src, b"2", plan(src))
    assert again.added_sections == [first, second]
    assert again.package and again.package.sections[-2].tracks == TrackKind.SINGLE
    assert again.package.sections[-2].clearance_mode == ClearanceMode.DIRECT
    assert again.package.sections[-2].parts == first.parts
    src = source(digest="c")
    # Even the ID is reused by the new source.
    imported = Section(id=first.id, place_a="o", place_b="m", tracks=TrackKind.DOUBLE)
    update = plan(src, existing=[imported])
    preview = store.preview(meet, src, b"3", update, revision=again.revision)
    assert preview.kept == 1 and any("Mellby" in text for text in preview.report.left_out)
    assert store.draft(meet) == again
    new = store.add_source(meet, src, b"3", update)
    assert new.added_sections == [second] and new.changes == []
    assert new.package and new.package.sections[-2].tracks == TrackKind.DOUBLE
    assert new.package.sections[-2].clearance_mode is None
    assert new.report and any("Mellby" in item for item in new.report.left_out)
    src = source(digest="d")
    assert store.add_source(meet, src, b"4", plan(src)).added_sections == [second]


@pytest.mark.parametrize("change", ["missing", "new_code", "station"])
def test_do_not_reuse_a_changed_intermediate_place(
    prepared: tuple[Planning, Draft],
    change: str,
) -> None:
    store, draft = prepared
    meet = draft.meet.id
    _, second = store.add_sections(meet, route(draft)).added_sections
    src = source(digest="b")
    data = plan(src)
    for i, place in enumerate(data.package.places):
        if place.id != "t":
            continue
        if change == "missing":
            data.package.places.pop(i)
        else:
            update = {"code": "Ny"} if change == "new_code" else {"kind": PlaceKind.MANNED}
            data.package.places[i] = place.model_copy(update=update)
        break
    saved = store.add_source(meet, src, b"2", data)
    assert saved.added_sections == [second]
    assert saved.report and any("saknas eller har ändrats" in s for s in saved.report.left_out)
    src = source(digest="c")
    assert store.add_source(meet, src, b"3", plan(src)).added_sections == [second]


def test_only_one_planner_can_save_the_reviewed_path(prepared: tuple[Planning, Draft]) -> None:
    store, draft = prepared
    meet = draft.meet.id
    start = Barrier(2)

    def moved() -> None:
        raise PlanningError("Träffen har flyttat.")

    with pytest.raises(PlanningError, match="flyttat"):
        store.add_sections(meet, route(draft), guard=moved)
    assert store.draft(meet) == draft

    def save() -> bool:
        start.wait(5)
        try:
            store.add_sections(meet, route(draft))
        except StaleDraft:
            return False
        return True

    with ThreadPoolExecutor(2) as pool:
        assert sorted(f.result() for f in [pool.submit(save), pool.submit(save)]) == [False, True]
    assert store.draft(meet).revision == draft.revision + 1
    assert len(store.draft(meet).added_sections) == 2

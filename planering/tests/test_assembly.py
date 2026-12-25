"""CAD:s anläggning på utkastet (CAD-11, CAD-30, K4): the assembly's places matched to the plan,
the sections' lengths through the places between, the questions where the assembly and the plan
differ, the map, and the assembly as the package's attachment for the Pi (CAD-12)."""

from __future__ import annotations

from collections.abc import Mapping
from datetime import UTC, datetime
from itertools import pairwise
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest

import planering.store
from contracts.meet import (
    Clock,
    MapPoint,
    Meet,
    MeetPackage,
    Place,
    PlaceKind,
    Section,
    SectionPart,
    TrackKind,
)
from contracts.planning import (
    Answer,
    AssemblyLayout,
    AssemblyLink,
    AssemblyPlace,
    AssemblyThrough,
    Certainty,
    ConfirmChange,
    Draft,
    Fact,
    ImportReport,
    ImportResult,
    NewMeet,
    Origin,
    SectionTracksChange,
    Source,
    SourceKind,
)
from planering import assembly
from planering.store import Planning, PlanningError, StaleDraft

CAD = "u-cad"


def plan() -> MeetPackage:
    """Aby – Bby with a halt between, Bby – Cby, and Dby that the assembly does not have."""
    meet = Meet(id="provtraffen", name="Provträffen")
    places = [
        Place(id="aby", code="Aby", name="Aby", kind=PlaceKind.MANNED),
        Place(id="hpl", code="Hpl", name="Hållplatsen", kind=PlaceKind.HALT),
        Place(id="bby", code="Bby", name="Bby", kind=PlaceKind.MANNED),
        Place(id="cby", code="Cby", name="Cby", kind=PlaceKind.MANNED),
        Place(id="dby", code="Dby", name="Dby", kind=PlaceKind.SHADOW_YARD),
    ]
    sections = [
        Section(
            id="s1",
            place_a="aby",
            place_b="bby",
            parts=[
                SectionPart(id="p1", from_place="aby", to_place="hpl"),
                SectionPart(id="p2", from_place="hpl", to_place="bby"),
            ],
        ),
        Section(
            id="s2",
            place_a="bby",
            place_b="cby",
            parts=[SectionPart(id="p3", from_place="bby", to_place="cby")],
        ),
        Section(
            id="s3",
            place_a="cby",
            place_b="dby",
            parts=[SectionPart(id="p4", from_place="cby", to_place="dby")],
        ),
    ]
    return MeetPackage(meet=meet, clock=Clock(start_time="06:00"), places=places, sections=sections)


def layout(**changed: object) -> AssemblyLayout:
    """The assembly: Aby and Bby by their stations, a siding with a switch between them that is
    the halt, Cby by its station, and Eby, which the plan does not have."""
    places = [
        AssemblyPlace(
            id="m-1", name="Aby", stations=["Aby"], station_ids=["aby"],
            modules=["M-001 Aby station"], at=MapPoint(x=1000, y=0), switches=1,
        ),
        AssemblyPlace(
            id="m-2", name="M-003 Sidospår", modules=["M-003 Sidospår"],
            at=MapPoint(x=3000, y=0), switches=1,
        ),
        AssemblyPlace(
            id="m-4", name="Bby", stations=["Bby"], station_ids=["bby"],
            modules=["M-004 Bby station"], at=MapPoint(x=5500, y=0), switches=2,
        ),
        AssemblyPlace(
            id="m-6", name="Cby", stations=["CBY"], station_ids=["cby"],
            modules=["M-006 Cby station"], at=MapPoint(x=8400, y=0), switches=1,
        ),
        AssemblyPlace(
            id="m-8", name="Eby", stations=["Eby"], station_ids=["eby"],
            modules=["M-008 Eby station"], at=MapPoint(x=8400, y=2000), switches=1,
        ),
    ]  # fmt: skip
    links = [
        AssemblyLink(id="l1", a="m-1", b="m-2", length=1500, tracks=1, modules=["M-002 Linje"]),
        AssemblyLink(id="l2", a="m-2", b="m-4", length=1000, tracks=1, modules=["M-005 Linje"]),
        AssemblyLink(id="l3", a="m-4", b="m-6", length=1200, tracks=2, modules=["M-007 Linje"]),
        AssemblyLink(id="l4", a="m-6", b="m-8", length=900, tracks=1, modules=["M-009 Linje"]),
    ]
    found = AssemblyLayout(
        source=CAD,
        assembly=UUID("00000000-0000-4000-8000-0000000000aa"),
        name="Provträffens anläggning",
        revision=3,
        scale="H0",
        ratio=87,
        places=places,
        links=links,
        through=[
            AssemblyThrough(place="m-2", a="l1", b="l2", length=600),
            AssemblyThrough(place="m-4", a="l2", b="l3", length=2000),
            AssemblyThrough(place="m-6", a="l3", b="l4", length=800),
        ],
        modules=9,
    )
    return found.model_copy(update=changed)


def cad_source(digest: str = "c") -> Source:
    return Source(
        id=f"u-cad{digest}",
        kind=SourceKind.CAD_ASSEMBLY,
        filename="Provträffens anläggning.json",
        size=10,
        sha256=digest * 64,
        level=2,
        added=datetime(2026, 11, 20, tzinfo=UTC),
    )


def json_source(digest: str = "a") -> Source:
    return Source(
        id=f"u-{digest}",
        kind=SourceKind.PLANNING_JSON,
        filename="plan.json",
        size=3,
        sha256=digest * 64,
        level=4,
        added=datetime(2026, 11, 6, tzinfo=UTC),
    )


def json_result(src: Source) -> ImportResult:
    package = plan()
    origin = [Origin(source=src.id, at="OperationLocations")]
    facts = [
        Fact(ref=f"place:{p.id}", certainty=Certainty.SURE, origins=origin) for p in package.places
    ]
    facts += [
        Fact(ref=f"section:{s.id}", certainty=Certainty.SURE, origins=origin)
        for s in package.sections
    ]
    return ImportResult(package=package, facts=facts, report=ImportReport(source=src.id, level=4))


@pytest.fixture
def planning(tmp_path: Path) -> Planning:
    return Planning(tmp_path / "planering.sqlite3")


def planned(planning: Planning) -> str:
    meet = planning.create(NewMeet(name="Provträffen")).meet.id
    src = json_source()
    planning.add_source(meet, src, b"{}", json_result(src))
    return meet


def test_the_assembly_gives_the_sections_their_lengths_through_the_places_between(
    planning: Planning,
) -> None:
    meet = planned(planning)
    src = cad_source()
    preview = planning.stage_assembly(
        meet, src, b"assembly as it came", layout(), revision=planning.draft(meet).revision
    )
    assert preview.lengths == 2 and preview.sections.changed == 0
    assert "2 sträckor får sin längd" in preview.report.notes[0]
    draft = planning.apply(meet, src.id, preview.review)
    lengths = {length.section: length for length in draft.lengths}
    # Aby – Bby: 1 500 to the siding, 600 through it, 1 000 on to Bby. Bby – Cby: 1 200.
    assert lengths["s1"].length == 3100 and lengths["s1"].links == ["l1", "l2"]
    assert lengths["s1"].prototype == pytest.approx(269.7)
    assert (lengths["s2"].length, lengths["s2"].tracks) == (1200, 2)
    assert "s3" not in lengths  # Dby is not in the assembly
    facts = {fact.ref: fact for fact in draft.facts}
    fact = facts["section:s1.length"]
    assert fact.certainty == Certainty.LIKELY and fact.origins[0].source == src.id
    assert "M-002 Linje" in fact.origins[0].at and fact.note is not None
    assert "3\N{NO-BREAK SPACE}100 mm" in fact.note and "270 m i H0" in fact.note
    assert facts["place:bby.modules"].origins[0].at.endswith("M-004 Bby station")
    # Cby by its station's signature in another case, and the halt was asked about.
    assert "place:cby.modules" in facts
    asked = {q.cause: q for q in draft.questions if q.cause in assembly.CAUSES}
    halt = next(q for q in draft.questions if q.id == "cad-plats-m-2")
    assert [a.value for a in halt.alternatives] == ["hpl", "dby", assembly.NONE]
    # Single track in the plan, double in the assembly: a question, and the plan is unchanged.
    tracks = next(q for q in draft.questions if q.id == "cad-spar-s2")
    assert tracks.cause == assembly.CAD_TRACKS and tracks.answer is None
    assert draft.package is not None
    assert {s.id: s.tracks for s in draft.package.sections}["s2"] == TrackKind.SINGLE
    # Eby lies next to Cby in the assembly, but the plan has no section there and no Eby.
    assert asked[assembly.CAD_PLACE].id in {"cad-plats-m-2", "cad-plats-m-8"}
    # The assembly goes with the package, by its checksum (CAD-12).
    [attached] = [a for a in draft.package.attachments if a.id == assembly.ATTACHMENT]
    assert attached.sha256 == src.sha256
    assert planning.file(src.sha256) == ("application/json", b"assembly as it came")


def with_shortcut() -> AssemblyLayout:
    drawing = layout()
    drawing.places[1].stations.append("Hållplatsen")
    drawing.links.append(
        AssemblyLink(id="short", a="m-1", b="m-4", length=900, tracks=2, modules=["Genväg"])
    )
    return drawing


def test_a_shorter_double_track_cannot_skip_a_matched_halt(planning: Planning) -> None:
    meet = planned(planning)
    src = cad_source()
    preview = planning.stage_assembly(
        meet, src, b"shortcut", with_shortcut(), revision=planning.draft(meet).revision
    )
    draft = planning.apply(meet, src.id, preview.review)
    length = next(item for item in draft.lengths if item.section == "s1")
    assert length.links == ["l1", "l2"]
    assert (length.length, length.tracks) == (3100, 1)
    assert not any(q.id == "cad-spar-s1" for q in draft.questions)
    other = next(q for q in draft.questions if q.id == "cad-spar-utan-stracka-aby-bby")
    assert other.cause == assembly.CAD_SECTION
    assert "direkt" in other.message


def test_a_missing_connection_at_the_halt_is_a_question_even_with_a_shortcut(
    planning: Planning,
) -> None:
    meet = planned(planning)
    src = cad_source()
    drawing = with_shortcut()
    drawing.through[:] = [t for t in drawing.through if t.place != "m-2"]
    before = planning.draft(meet)
    preview = planning.stage_assembly(meet, src, b"cut", drawing, revision=before.revision)
    draft = planning.apply(meet, src.id, preview.review)
    assert not any(item.section == "s1" for item in draft.lengths)
    assert not any(f.ref == "section:s1.length" for f in draft.facts)
    question = next(q for q in draft.questions if q.id == "cad-stracka-s1")
    assert "Hållplatsen" in question.message
    assert question.answer is None and question.refs == ["section:s1"]
    assert draft.package is not None and before.package is not None
    assert draft.package.sections == before.package.sections


@pytest.mark.parametrize("reverse", [False, True])
def test_cad_must_visit_both_intermediate_places_in_the_order_of_the_parts(reverse: bool) -> None:
    drawing = with_shortcut()
    # Aby – Hpl – Eby – Bby, 1 500 + 600 + 1 000 + 200 + 700. There is a shorter
    # way through the same two places in the wrong order.
    drawing.places[-1].stations.append("Dby")
    drawing.links.pop()  # no direct track in this case
    drawing.links[1] = drawing.links[1].model_copy(update={"b": "m-8"})
    drawing.links.extend(
        [
            AssemblyLink(id="end", a="m-8", b="m-4", length=700, tracks=1),
            AssemblyLink(id="early", a="m-1", b="m-8", length=100, tracks=1),
            AssemblyLink(id="late", a="m-2", b="m-4", length=100, tracks=1),
        ]
    )
    drawing.through.extend(
        [
            AssemblyThrough(place="m-8", a="l2", b="end", length=200),
            AssemblyThrough(place="m-8", a="early", b="l2", length=200),
            AssemblyThrough(place="m-2", a="l2", b="late", length=600),
        ]
    )
    chain = ["aby", "hpl", "dby", "bby"]
    links = ["l1", "l2", "end"]
    if reverse:
        chain.reverse()
        links.reverse()
    section = Section(
        id="via",
        place_a=chain[0],
        place_b=chain[-1],
        parts=[
            SectionPart(id=f"p{i}", from_place=a, to_place=b)
            for i, (a, b) in enumerate(pairwise(chain))
        ],
    )
    laid = assembly.lay({p.id: p for p in plan().places}, {"via": section}, drawing, {}, None)
    (length,) = laid.lengths
    assert (length.links, length.length) == (links, 4000)


def test_answers_and_confirmations_are_kept_when_the_plan_is_read_again(
    planning: Planning,
) -> None:
    meet = planned(planning)
    src = cad_source()
    preview = planning.stage_assembly(
        meet, src, b"assembly", layout(), revision=planning.draft(meet).revision
    )
    planning.apply(meet, src.id, preview.review)
    planning.answer(
        meet, Answer(revision=planning.draft(meet).revision, question="cad-plats-m-2", value="hpl")
    )
    planning.answer(
        meet, Answer(revision=planning.draft(meet).revision, question="cad-spar-s2", value="double")
    )
    draft = planning.change(meet, ConfirmChange(confirm="section:s1.length"))
    # Now the halt is the siding: Aby – Hpl and Hpl – Bby are the assembly's links.
    assert {f.ref for f in draft.facts if f.ref.endswith(".modules")} >= {"place:hpl.modules"}
    assert draft.package is not None
    assert {s.id: s.tracks for s in draft.package.sections}["s2"] == TrackKind.DOUBLE
    # A new planning file: the assembly, the answers and the confirmation stay.
    again = planning.add_source(meet, json_source("b"), b"{}", json_result(json_source("b")))
    assert again.assembly is not None and again.package is not None
    assert {s.id: s.tracks for s in again.package.sections}["s2"] == TrackKind.DOUBLE
    facts = {f.ref: f for f in again.facts}
    assert facts["section:s1.length"].certainty == Certainty.CONFIRMED
    assert {length.section: length.length for length in again.lengths} == {
        "s1": 3100,
        "s2": 1200,
    }
    # The planner's own choice counts over the answer.
    mine = planning.change(meet, SectionTracksChange(section="s2", tracks=TrackKind.SINGLE))
    assert mine.package is not None
    assert {s.id: s.tracks for s in mine.package.sections}["s2"] == TrackKind.SINGLE
    # Every place on the map is in the assembly once Dby is out: Bana stands where it has them.
    assert "dby" not in mine.package.display.reference_layout


def _confirmed_lengths(planning: Planning) -> str:
    meet = planned(planning)
    source = cad_source()
    preview = planning.stage_assembly(
        meet, source, b"first", layout(), revision=planning.draft(meet).revision
    )
    planning.apply(meet, source.id, preview.review)
    for ref in ("section:s1.length", "section:s2.length"):
        planning.change(meet, ConfirmChange(confirm=ref))
    return meet


def test_only_the_length_that_changed_needs_a_new_confirmation(planning: Planning) -> None:
    meet = _confirmed_lengths(planning)
    drawing = layout(revision=4)
    drawing.links[0] = drawing.links[0].model_copy(update={"length": 2450})
    for key, revised, mm in [("d", drawing, 4050), ("e", layout(), 3100)]:
        src = cad_source(key)
        preview = planning.stage_assembly(
            meet, src, key.encode(), revised, revision=planning.draft(meet).revision
        )
        unchanged = planning.draft(meet)
        if key == "d":
            assert [s.replace("\u00a0", " ") for s in preview.report.left_out] == [
                "Bekräftelsen av 3 100 mm för Aby – Bby utgår. "
                "Granska det nya måttet 4 050 mm i Bana."
            ]
            assert next(item.length for item in unchanged.lengths if item.section == "s1") == 3100
        else:
            assert not preview.report.left_out
        draft = planning.apply(meet, src.id, preview.review)
        with pytest.raises(StaleDraft):
            planning.change(
                meet, ConfirmChange(confirm="section:s1.length"), revision=unchanged.revision
            )
        assert draft == planning.draft(meet)
        assert next(item.length for item in draft.lengths if item.section == "s1") == mm
        facts = {f.ref: f for f in draft.facts}
        assert facts["section:s1.length"].certainty == Certainty.LIKELY
        assert facts["section:s2.length"].certainty == Certainty.CONFIRMED
        assert [c.confirm for c in draft.changes if isinstance(c, ConfirmChange)] == [
            "section:s2.length"
        ]
    again = planning.change(meet, ConfirmChange(confirm="section:s1.length"))
    assert (
        next(f for f in again.facts if f.ref == "section:s1.length").certainty
        == Certainty.CONFIRMED
    )


def test_a_removed_length_cannot_be_already_confirmed_when_the_track_returns(
    planning: Planning,
) -> None:
    meet = _confirmed_lengths(planning)
    disconnected = layout(through=[])
    for key, revised in [("d", disconnected), ("e", layout())]:
        src = cad_source(key)
        preview = planning.stage_assembly(
            meet, src, key.encode(), revised, revision=planning.draft(meet).revision
        )
        draft = planning.apply(meet, src.id, preview.review)
        facts = {f.ref: f for f in draft.facts}
        if revised is disconnected:
            assert "saknar längd" in preview.report.left_out[0]
            assert "section:s1.length" not in facts
        else:
            assert facts["section:s1.length"].certainty == Certainty.LIKELY
        assert facts["section:s2.length"].certainty == Certainty.CONFIRMED


def test_a_different_route_with_the_same_id_and_millimetres_is_not_confirmed(
    planning: Planning,
) -> None:
    meet = _confirmed_lengths(planning)
    src = json_source("b")
    result = json_result(src)
    result.package.sections[0] = Section(id="s1", place_a="aby", place_b="bby")
    draft = planning.add_source(meet, src, b"direct", result)
    assert next(item.length for item in draft.lengths if item.section == "s1") == 3100
    facts = {f.ref: f for f in draft.facts}
    assert facts["section:s1.length"].certainty == Certainty.LIKELY
    assert facts["section:s2.length"].certainty == Certainty.CONFIRMED


def test_a_new_assembly_with_the_same_links_does_not_take_over_confirmations(
    planning: Planning,
) -> None:
    meet = _confirmed_lengths(planning)
    src = cad_source("d")
    revised = layout(assembly=UUID("00000000-0000-4000-8000-0000000000bb"))
    preview = planning.stage_assembly(
        meet, src, b"other", revised, revision=planning.draft(meet).revision
    )
    assert len(preview.report.left_out) == 2
    assert all("Underlaget för längden har ändrats" in s for s in preview.report.left_out)
    draft = planning.apply(meet, src.id, preview.review)
    assert len(draft.lengths) == 2
    assert all(f.certainty == Certainty.LIKELY for f in draft.facts if f.ref.endswith(".length"))


def test_a_section_the_assembly_has_no_tracks_for_is_a_question(planning: Planning) -> None:
    meet = planned(planning)
    src = cad_source()
    cut = layout(links=[link for link in layout().links if link.id != "l3"])
    preview = planning.stage_assembly(
        meet, src, b"assembly", cut, revision=planning.draft(meet).revision
    )
    draft = planning.apply(meet, src.id, preview.review)
    question = next(q for q in draft.questions if q.id == "cad-stracka-s2")
    assert question.cause == assembly.CAD_SECTION and question.refs == ["section:s2"]
    assert [a.value for a in question.alternatives] == [assembly.PLAN]
    assert "s2" not in {length.section for length in draft.lengths}
    assert draft.package is not None and len(draft.package.sections) == 3  # the plan's stays


@pytest.mark.parametrize("cad", [False, True])
def test_a_different_result_needs_a_new_review_even_on_the_same_revision(
    planning: Planning, monkeypatch: pytest.MonkeyPatch, cad: bool
) -> None:
    meet = planned(planning)
    before = planning.draft(meet)
    sources = planning.sources(meet)
    if cad:
        src = cad_source()
        preview = planning.stage_assembly(meet, src, b"new", layout(), revision=before.revision)
    else:
        src = json_source("b")
        preview = planning.preview(
            meet, src, b"new", json_result(src), {"page": ("old", "new")}, revision=before.revision
        )
    assert preview.sections.removed == 0

    # A different Hubb release replays the planner's changes differently on the same input.
    replay = planering.store._replay

    def loses_section(draft: Draft, answers: Mapping[str, str], **options: Any) -> Draft:
        fresh = replay(draft, answers, **options)
        assert fresh.package is not None
        shorter = fresh.package.model_copy(update={"sections": fresh.package.sections[:-1]})
        return fresh.model_copy(update={"package": shorter})

    with monkeypatch.context() as patch:
        patch.setattr(planering.store, "_replay", loses_section)
        with pytest.raises(PlanningError, match="väntar inte"):
            Planning(planning.path).apply(meet, src.id, preview.review)
    assert planning.draft(meet) == before
    assert planning.sources(meet) == sources
    assert planning.chosen_transcript("old") == "old"
    saved = Planning(planning.path).apply(meet, src.id, preview.review)
    assert saved.package is not None and len(saved.package.sections) == 3
    assert saved.revision == before.revision + 1
    assert planning.chosen_transcript("old") == ("old" if cad else "new")


def test_the_same_assembly_again_changes_nothing_and_a_new_one_takes_its_place(
    planning: Planning,
) -> None:
    meet = planned(planning)
    src = cad_source()
    preview = planning.stage_assembly(
        meet, src, b"assembly", layout(), revision=planning.draft(meet).revision
    )
    first = planning.apply(meet, src.id, preview.review)
    preview = planning.stage_assembly(
        meet, src, b"assembly", layout(), revision=planning.draft(meet).revision
    )
    assert preview.lengths == 0 and "inget ändras" in preview.report.notes[-1]
    assert planning.apply(meet, src.id, preview.review).revision == first.revision
    newer = cad_source("d")
    preview = planning.stage_assembly(
        meet, newer, b"newer", layout(revision=4), revision=planning.draft(meet).revision
    )
    draft = planning.apply(meet, newer.id, preview.review)
    assert [s.id for s in draft.sources if s.kind == SourceKind.CAD_ASSEMBLY] == [newer.id]
    assert draft.assembly is not None and draft.assembly.revision == 4


def test_every_place_on_the_map_in_the_assembly_draws_bana_where_it_has_them(
    planning: Planning,
) -> None:
    meet = planned(planning)
    src = cad_source()
    preview = planning.stage_assembly(
        meet, src, b"assembly", layout(), revision=planning.draft(meet).revision
    )
    planning.apply(meet, src.id, preview.review)
    planning.answer(
        meet, Answer(revision=planning.draft(meet).revision, question="cad-plats-m-2", value="hpl")
    )
    draft = planning.answer(
        meet, Answer(revision=planning.draft(meet).revision, question="cad-plats-m-8", value="dby")
    )
    assert draft.package is not None
    points = draft.package.display.reference_layout
    assert set(points) == {"aby", "hpl", "bby", "cby", "dby"}
    assert (points["aby"].x, points["cby"].x) == (0, assembly.MAP_SIZE)  # the longer side
    assert points["bby"].x == pytest.approx(assembly.MAP_SIZE * 4500 / 7400, abs=0.01)


def test_imported_layout_is_separate_from_cad_and_follows_reimports(planning: Planning) -> None:
    meet = planning.create(NewMeet(name="Två kartor")).meet.id

    def place_plan(key: str, x: int) -> None:
        source = json_source(key)
        result = json_result(source)
        result.package.display.reference_layout["aby"] = MapPoint(x=x, y=32)
        planning.add_source(meet, source, key.encode(), result)

    place_plan("a", 54)
    src = cad_source()
    preview = planning.stage_assembly(
        meet, src, b"assembly", layout(), revision=planning.draft(meet).revision
    )
    planning.apply(meet, src.id, preview.review)
    for suffix, place in [("2", "hpl"), ("8", "dby")]:
        planning.answer(
            meet,
            Answer(
                revision=planning.draft(meet).revision,
                question=f"cad-plats-m-{suffix}",
                value=place,
            ),
        )
    for x in (54, 98):
        if x == 98:
            place_plan("b", x)
        draft = planning.draft(meet)
        assert draft.package is not None
        assert draft.package.display.reference_layout["aby"].x == 0
        assert draft.source_layout == {"aby": MapPoint(x=x, y=32)}
        assert draft.cad_places["hpl"] == "m-2"
        assert draft.cad_places["dby"] == "m-8"
        assert "source_layout" not in draft.package.model_dump()
    # An incomplete new assembly must never turn the old CAD coordinates
    # into the track picture's coordinates.
    new = cad_source("d")
    less = layout(revision=4).model_copy(update={"places": [], "links": [], "through": []})
    preview = planning.stage_assembly(
        meet, new, b"less", less, revision=planning.draft(meet).revision
    )
    last = planning.apply(meet, new.id, preview.review)
    assert last.package is not None
    assert last.package.display.reference_layout == {"aby": MapPoint(x=98, y=32)}
    assert last.source_layout is None and not last.cad_places


def test_the_assembly_needs_a_plan_first(planning: Planning) -> None:
    meet = planning.create(NewMeet(name="Tom")).meet.id
    with pytest.raises(PlanningError, match="först"):
        planning.stage_assembly(
            meet, cad_source(), b"assembly", layout(), revision=planning.draft(meet).revision
        )

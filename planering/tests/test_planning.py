"""Planering: meets, a source into the draft, the planner's changes, the check and versions.

An import comes in as a contracts.planning.ImportResult; here it is built from Provbanan's
example package, so the part is tested without Integrationer (the boundaries).
"""

from __future__ import annotations

import json
import sqlite3
import time
from contextlib import closing
from datetime import UTC, date, datetime
from pathlib import Path
from threading import Event, Thread

import pytest

from contracts.common import Weekday
from contracts.meet import ClearanceMode, DutyLeg, MeetPackage, PlaceKind
from contracts.planning import (
    Alternative,
    Answer,
    CallChange,
    Certainty,
    Draft,
    DutyVehicleChange,
    Fact,
    ImportReport,
    ImportResult,
    ListedCall,
    NewMeet,
    Origin,
    PlaceChange,
    Question,
    Rulebook,
    SectionChange,
    Source,
    SourceKind,
    TrainChange,
    TrainDaysChange,
    TrainTypeRule,
    YardChange,
)
from planering.check import check
from planering.store import (
    Planning,
    PlanningError,
    StaleDraft,
    UnknownMeet,
    slug,
)

EXAMPLE = Path(__file__).resolve().parents[2] / "contracts" / "examples" / "provbanan.meet.json"
MON, SUN = date(2026, 11, 16), date(2026, 11, 22)


def package() -> MeetPackage:
    return MeetPackage.model_validate_json(EXAMPLE.read_text(encoding="utf-8"))


def source(name: str = "plan.json", digest: str = "a") -> Source:
    return Source(
        id=f"u-{digest}",
        kind=SourceKind.PLANNING_JSON,
        filename=name,
        size=3,
        sha256=digest * 64,
        level=4,
        added=datetime(2026, 11, 6, tzinfo=UTC),
    )


def result(src: Source) -> ImportResult:
    plan = package()
    origin = [Origin(source=src.id, at="OperationLocations Id 1")]
    return ImportResult(
        package=plan,
        facts=[
            Fact(ref=f"place:{p.id}", certainty=Certainty.SURE, origins=origin) for p in plan.places
        ],
        rulebook=Rulebook(
            train_types=[
                TrainTypeRule(
                    code="Pt", content="passengers", certainty=Certainty.SURE, origins=origin
                ),
                TrainTypeRule(code="Zq", certainty=Certainty.UNSURE, origins=origin),
            ]
        ),
        questions=[
            Question(
                id="train-type-zq",
                cause="train_type",
                message="Vad kör tågslaget Zq?",
                refs=["train_type:Zq"],
                alternatives=[Alternative(value="goods", label="Gods")],
            )
        ],
        report=ImportReport(source=src.id, level=4, trains=len(plan.trains)),
    )


@pytest.fixture
def planning(tmp_path: Path) -> Planning:
    return Planning(tmp_path / "planering.sqlite3")


def test_a_new_meet_gets_an_id_from_its_name(planning: Planning) -> None:
    first = planning.create(NewMeet(name="Värnamo Moduldagar", first_date=date(2026, 10, 30)))
    again = planning.create(NewMeet(name="Värnamo moduldagar"))
    assert (first.meet.id, again.meet.id) == ("varnamo-moduldagar", "varnamo-moduldagar-2")
    assert planning.create(NewMeet(name="Provbanan")).meet.id == "provbanan-2"
    assert slug("Ørmen & Æbelø") == "ormen-aebelo"
    [_provbanan, newest, oldest] = planning.meets()
    assert (newest.meet.id, newest.level, newest.versions) == ("varnamo-moduldagar-2", None, [])
    assert oldest.meet.first_date == date(2026, 10, 30)


def test_the_last_day_cannot_come_before_the_first(planning: Planning) -> None:
    with pytest.raises(PlanningError, match="före"):
        planning.create(NewMeet(name="X", first_date=date(2026, 5, 2), last_date=date(2026, 5, 1)))


def test_a_source_becomes_the_draft_and_the_meet_keeps_its_name(planning: Planning) -> None:
    meet = planning.create(NewMeet(name="Grimslöv", country="dk")).meet
    src = source()
    draft = planning.add_source(meet.id, src, b"abc", result(src))
    assert draft.package is not None
    assert (draft.package.meet.id, draft.package.meet.name, draft.package.meet.country) == (
        meet.id,
        "Grimslöv",
        "dk",
    )
    assert len(draft.package.trains) == 10 and draft.report is not None
    assert planning.source_file(meet.id, src.id) == (src, b"abc")
    [summary] = planning.meets()
    assert (summary.level, summary.places, summary.trains, summary.questions) == (4, 5, 10, 1)


def test_a_new_planning_file_takes_the_place_of_the_old(planning: Planning) -> None:
    meet = planning.create(NewMeet(name="Grimslöv")).meet
    first, second = source(digest="a"), source("ny.json", digest="b")
    planning.add_source(meet.id, first, b"1", result(first))
    draft = planning.add_source(meet.id, second, b"2", result(second))
    assert [s.filename for s in draft.sources] == ["ny.json"]
    with pytest.raises(UnknownMeet):
        planning.source_file(meet.id, first.id)


def test_the_planners_changes_carry_their_origin_and_survive_a_new_file(planning: Planning) -> None:
    meet = planning.create(NewMeet(name="Grimslöv")).meet
    src = source()
    planning.add_source(meet.id, src, b"1", result(src))
    planning.change(meet.id, PlaceChange(place="asn", phone="211"))
    planning.change(meet.id, PlaceChange(place="asn", phone="212"))
    draft = planning.change(
        meet.id, SectionChange(section="s-asn-mla", clearance_mode=ClearanceMode.DIRECT)
    )
    assert len(draft.changes) == 2, "the last change per place counts"
    again = planning.add_source(meet.id, source(digest="b"), b"2", result(source(digest="b")))
    assert again.package is not None
    assert next(p.phone for p in again.package.places if p.id == "asn") == "212"
    section = next(s for s in again.package.sections if s.id == "s-asn-mla")
    assert section.clearance_mode == ClearanceMode.DIRECT
    fact = next(f for f in again.facts if f.ref == "place:asn.phone")
    assert (fact.certainty, fact.origins[0].source) == (Certainty.CONFIRMED, "planner")


def test_original_is_not_borrowed_by_a_new_duty_or_a_reused_number(planning: Planning) -> None:
    meet = planning.create(NewMeet(name="Körpapper", first_date=MON, last_date=SUN)).meet
    src = source()
    initial = planning.add_source(meet.id, src, b"1", result(src))
    data = b"%PDF-1.7\n%%EOF"
    saved = planning.set_original(meet.id, "d1", initial.revision, data)
    assert saved.package is not None
    digest = saved.package.duties[0].original_sha256
    assert digest and planning.original(meet.id, "d1", digest) == data
    assert planning.original(meet.id, "d2", digest) is None
    assert planning.original("other", "d1", digest) is None
    assert planning.file(digest) is None
    same = source(digest="b")
    planning.add_source(meet.id, same, b"2", result(same))
    assert planning.freeze(meet.id).duties[0].original_sha256 == digest
    next_source = source(digest="c")
    different = result(next_source)
    duty = different.package.duties[0]
    different.package.duties[0] = duty.model_copy(
        update={"legs": duty.legs[1:], "original_sha256": digest}
    )
    planning.add_source(meet.id, next_source, b"3", different)
    assert planning.freeze(meet.id).duties[0].original_sha256 is None


def test_duty_address_survives_reordering_but_not_a_reused_or_ambiguous_leg(
    planning: Planning,
) -> None:
    meet = planning.create(NewMeet(name="Lok", first_date=MON, last_date=SUN)).meet
    src = source()
    initial = planning.add_source(meet.id, src, b"1", result(src))
    assert initial.package is not None
    duty = initial.package.duties[0]
    out, back = duty.legs
    address = DutyVehicleChange(
        duty=duty.id,
        train=out.train,
        from_call=out.from_call,
        to_call=out.to_call,
        vehicle_field="dcc_address",
        value="0031",
    )
    saved = planning.change(meet.id, address)
    assert any(
        f.ref.endswith(".dcc_address") and f.origins[0].source == "planner" for f in saved.facts
    )
    assert planning.freeze(meet.id).duties[0].legs[0].dcc_address == "0031"

    def replace(digest: str, *legs: DutyLeg) -> list[DutyLeg]:
        fresh = source(digest=digest)
        imported = result(fresh)
        imported.package.duties[0] = duty.model_copy(update={"legs": list(legs)})
        draft = planning.add_source(meet.id, fresh, digest.encode(), imported)
        assert draft.package is not None
        return draft.package.duties[0].legs

    assert [leg.dcc_address for leg in replace("b", back, out)] == [None, "0031"]
    shortened = out.model_copy(update={"to_call": "t101-asn"})
    assert replace("c", shortened, back) == [shortened, back]
    assert replace("d", out, back) == [out, back]
    assert "dcc_address" not in planning.freeze(meet.id).model_dump_json()
    planning.change(meet.id, address)
    assert replace("e", out, out) == [out, out]
    with pytest.raises(PlanningError):
        planning.change(meet.id, address)


def test_yard_destinations_follow_the_track_across_publication(planning: Planning) -> None:
    meet = planning.create(NewMeet(name="Mål", first_date=MON, last_date=SUN)).meet
    src = source()
    initial = planning.add_source(meet.id, src, b"1", result(src))
    one = YardChange(place="asn", track="1", destinations=["sjv", "mla"])
    two = YardChange(place="asn", track="2", destinations=["nby"])
    other = YardChange(place="nby", track="1", destinations=["asn"])
    changed = planning.change(
        meet.id, one, two, other, PlaceChange(place="asn", phone="321"), revision=initial.revision
    )
    with pytest.raises(StaleDraft):
        planning.change(meet.id, one, revision=initial.revision)
    assert len(changed.changes) == 4
    assert any(f.ref == "place:asn.destinations" for f in changed.facts)
    published = planning.freeze(meet.id)
    by_id = {p.id: p for p in MeetPackage.model_validate_json(published.model_dump_json()).places}
    assert by_id["asn"].phone == "321"
    assert [t.destinations for t in by_id["asn"].tracks] == [["sjv", "mla"], ["nby"], []]
    assert by_id["nby"].tracks[0].destinations == ["asn"]
    new = source(digest="b")
    planning.add_source(meet.id, new, b"2", result(new))
    planning.change(meet.id, YardChange(place="asn", track="1", destinations=[]))
    now = next(p for p in planning.freeze(meet.id).places if p.id == "asn")
    assert [t.destinations for t in now.tracks] == [[], ["nby"], []]
    assert "destinations" not in now.tracks[0].model_dump(mode="json")
    assert by_id["asn"].tracks[0].destinations == ["sjv", "mla"]


def test_invalid_yard_destinations_do_not_change_the_draft(planning: Planning) -> None:
    meet = planning.create(NewMeet(name="Mål")).meet
    src = source()
    initial = planning.add_source(meet.id, src, b"1", result(src))
    for track, goals in [
        ("51", ["sjv"]),
        ("1", ["missing"]),
        ("1", ["asn"]),
        ("1", ["sjv", "sjv"]),
    ]:
        with pytest.raises(PlanningError):
            planning.change(
                meet.id,
                PlaceChange(place="asn", phone="000"),
                YardChange(place="asn", track=track, destinations=goals),
            )
        assert planning.draft(meet.id).revision == initial.revision
    for goals in [["missing"], ["asn"], ["sjv", "sjv"]]:
        data = package().model_dump(mode="json")
        place = next(p for p in data["places"] if p["id"] == "asn")
        place["tracks"][0]["destinations"] = goals
        with pytest.raises(ValueError, match="mål"):
            MeetPackage.model_validate(data)


def test_a_change_needs_a_draft_and_a_known_place(planning: Planning) -> None:
    meet = planning.create(NewMeet(name="Grimslöv")).meet
    with pytest.raises(PlanningError, match="underlag"):
        planning.change(meet.id, PlaceChange(place="asn", phone="1"))
    src = source()
    planning.add_source(meet.id, src, b"1", result(src))
    with pytest.raises(PlanningError, match="finns inte"):
        planning.change(meet.id, PlaceChange(place="nowhere", phone="1"))
    with pytest.raises(UnknownMeet):
        planning.draft("nowhere")


def test_the_planner_corrects_trains_and_calls_in_the_grid(planning: Planning) -> None:
    """Rutnätet (PLAN-01): a call's times and track, a train's number, note and days. Each is
    the planner's, confirmed, and stays when the source is read again."""
    meet = planning.create(NewMeet(name="Grimslöv")).meet
    src = source()
    planning.add_source(meet.id, src, b"1", result(src))
    planning.change(
        meet.id,
        CallChange(call="t101-asn", field="arrival", value="06:09"),
        CallChange(call="t101-asn", field="departure", value="06:11"),
        CallChange(call="t101-asn", field="track", value="2"),
        TrainChange(train="t101", field="number", value="111"),
        TrainChange(train="t101", field="note", value="Ånglok"),
        TrainDaysChange(train="t101", days=[Weekday.SAT, Weekday.SUN]),
    )
    again = planning.add_source(meet.id, source(digest="b"), b"2", result(source(digest="b")))
    assert again.package is not None
    train = next(t for t in again.package.trains if t.id == "t101")
    call = next(c for c in train.calls if c.id == "t101-asn")
    assert (call.arrival, call.departure, call.track) == ("06:09", "06:11", "2")
    assert (train.number, train.note, train.days) == ("111", "Ånglok", ["sat", "sun"])
    refs = {f.ref: f for f in again.facts}
    for ref in ("call:t101-asn.departure", "train:t101.number", "train:t101.days"):
        assert refs[ref].certainty == Certainty.CONFIRMED
    cleared = planning.change(meet.id, TrainChange(train="t101", field="note", value=None))
    assert cleared.package is not None
    assert next(t.note for t in cleared.package.trains if t.id == "t101") is None


def test_the_grid_refuses_what_does_not_fit(planning: Planning) -> None:
    meet = planning.create(NewMeet(name="Grimslöv")).meet
    src = source()
    planning.add_source(meet.id, src, b"1", result(src))
    before = planning.draft(meet.id)
    for change, says in (
        (CallChange(call="t101-asn", field="departure", value="05:00"), "inte i ordning"),
        (CallChange(call="t101-asn", field="departure", value="6:5"), "TT:MM"),
        (CallChange(call="t101-asn", field="track", value="9"), "Spåret 9 finns inte"),
        (TrainChange(train="t101", field="number", value=None), "nummer"),
        (CallChange(call="t999-asn", field="track", value="1"), "finns inte i utkastet"),
    ):
        with pytest.raises(PlanningError, match=says):
            planning.change(meet.id, change)
    assert planning.draft(meet.id) == before, "nothing saved"


def test_spara_against_an_old_revision_is_refused(planning: Planning) -> None:
    """PLAN-38: two who save the same draft do not write over each other."""
    meet = planning.create(NewMeet(name="Grimslöv")).meet
    src = source()
    planning.add_source(meet.id, src, b"1", result(src))
    seen = planning.draft(meet.id).revision
    first = planning.change(meet.id, PlaceChange(place="asn", phone="211"), revision=seen)
    assert first.revision == seen + 1 == planning.draft(meet.id).revision
    with pytest.raises(StaleDraft) as stale:
        planning.change(meet.id, PlaceChange(place="asn", phone="999"), revision=seen)
    assert stale.value.status == 412
    draft = planning.draft(meet.id)
    assert draft.package is not None
    assert next(p.phone for p in draft.package.places if p.id == "asn") == "211"


def test_an_answer_becomes_the_rule(planning: Planning) -> None:
    meet = planning.create(NewMeet(name="Grimslöv")).meet
    src = source()
    planning.add_source(meet.id, src, b"1", result(src))
    with pytest.raises(PlanningError, match="alternativen"):
        planning.answer(
            meet.id,
            Answer(
                revision=planning.draft(meet.id).revision,
                question="train-type-zq",
                value="passengers",
            ),
        )
    draft = planning.answer(
        meet.id,
        Answer(revision=planning.draft(meet.id).revision, question="train-type-zq", value="goods"),
    )
    rule = next(r for r in draft.rulebook.train_types if r.code == "Zq")
    assert (rule.content, rule.certainty, rule.origins[-1].source) == (
        "goods",
        Certainty.CONFIRMED,
        "planner",
    )
    again = planning.add_source(meet.id, source(digest="b"), b"2", result(source(digest="b")))
    assert again.questions[0].answer == "goods", "the answer stays when the file is read again"
    assert planning.meets()[0].questions == 0


def test_the_answer_between_two_lists_becomes_the_visit(planning: Planning) -> None:
    """IMPORT-16: the chosen list's times and track stand in the draft, and stay chosen when the
    file is read again. A change of the planner's own counts over the answer."""
    meet = planning.create(NewMeet(name="Grimslöv")).meet
    src = source()
    given = result(src)
    call = given.package.trains[0].calls[0]
    asked = Question(
        id=f"list-{call.id}",
        cause="list_row",
        message="Listorna för Grimslöv säger olika om tåg 1. Vilken gäller?",
        refs=[f"call:{call.id}"],
        alternatives=[
            Alternative(value="Spår 1", label="Spår 1", gives=ListedCall(track="1")),
            Alternative(
                value="Spår 2, avgång 05:58",
                label="Spår 2, avgång 05:58",
                origins=[Origin(source=src.id, at="Grimslöv.odt, rad 4")],
                gives=ListedCall(track="2", departure="05:58"),
            ),
        ],
    )
    given = given.model_copy(update={"questions": [*given.questions, asked]})
    planning.add_source(meet.id, src, b"1", given)

    def visit(draft: Draft) -> tuple[str | None, str | None]:
        assert draft.package is not None
        found = draft.package.trains[0].calls[0]
        return found.track, found.departure

    assert visit(planning.draft(meet.id)) == (call.track, call.departure)
    draft = planning.answer(
        meet.id,
        Answer(
            revision=planning.draft(meet.id).revision,
            question=asked.id,
            value="Spår 2, avgång 05:58",
        ),
    )
    assert visit(draft) == ("2", "05:58")
    fact = next(f for f in draft.facts if f.ref == f"call:{call.id}")
    assert fact.certainty == Certainty.CONFIRMED
    assert [o.source for o in fact.origins] == [src.id, "planner"]
    newer = source(digest="b")
    again = planning.add_source(
        meet.id, newer, b"2", given.model_copy(update={"report": result(newer).report})
    )
    assert visit(again) == ("2", "05:58")
    changed = planning.change(meet.id, CallChange(call=call.id, field="departure", value="06:01"))
    assert visit(changed) == ("2", "06:01")


def test_the_draft_is_frozen_for_the_next_version(planning: Planning) -> None:
    """Publicera: Planering makes the next version of the draft, checked first; Synk keeps it
    and gives it its number (SYNK-08)."""
    meet = planning.create(NewMeet(name="Grimslöv")).meet
    with pytest.raises(PlanningError, match="underlag"):
        planning.freeze(meet.id)
    src = source()
    planning.add_source(meet.id, src, b"1", result(src))
    with pytest.raises(PlanningError, match="första eller sista dag"):
        planning.freeze(meet.id)  # Struktur stops it (PLAN-35)
    meet = planning.create(NewMeet(name="Grimslöv", first_date=MON, last_date=SUN)).meet
    planning.add_source(meet.id, src, b"1", result(src))
    frozen = planning.freeze(meet.id)
    assert (frozen.meet.id, frozen.meet.name) == (meet.id, "Grimslöv")
    assert next(p.phone for p in frozen.places if p.id == "nby") == "101"
    assert [f.code for f in frozen.findings] == ["unanswered_questions"]
    planning.change(meet.id, PlaceChange(place="nby", phone="999"))
    assert next(p.phone for p in planning.freeze(meet.id).places if p.id == "nby") == "999"


def test_the_check_finds_trains_without_a_section_and_shared_tracks() -> None:
    plan = package()
    # Without the last section, every train there is noted once for the pair of places.
    without = plan.model_copy(
        update={"sections": [s for s in plan.sections if s.id != "s-mla-sjv"]}
    )
    draft = Draft(meet=plan.meet, package=without)
    [finding] = check(draft)
    assert finding.code == "no_section" and finding.severity == "observation"
    names = {p.id: p.name for p in plan.places}
    assert finding.message.startswith(f"10 tåg går {names['mla']}–{names['sjv']} utan klarering")
    # Two trains on one track at once is a conflict.
    trains = list(plan.trains)
    first = trains[0]
    twin = first.model_copy(
        update={
            "id": "t901",
            "number": "901",
            "calls": [c.model_copy(update={"id": f"901-{i}"}) for i, c in enumerate(first.calls)],
        }
    )
    clash = Draft(meet=plan.meet, package=plan.model_copy(update={"trains": [*trains, twin]}))
    conflicts = [f for f in check(clash) if f.code == "track_conflict"]
    assert conflicts and all(f.severity == "conflict" for f in conflicts)
    assert "Tåg 101 och 901 står på spår 1 i Åsen samtidigt (06:08)." in [
        f.message for f in conflicts
    ]


def test_halts_are_not_where_sections_end(tmp_path: Path) -> None:
    plan = package()
    assert {p.kind for p in plan.places} >= {PlaceKind.HALT}
    assert check(Draft(meet=plan.meet, package=plan)) == []
    assert json.loads(EXAMPLE.read_text(encoding="utf-8"))["meet"]["id"] == "provbanan"


def test_a_preview_counts_what_would_change_and_changes_nothing(planning: Planning) -> None:
    meet = planning.create(NewMeet(name="Grimslöv")).meet
    first = source(digest="a")
    planning.add_source(meet.id, first, b"1", result(first))
    planning.change(meet.id, PlaceChange(place="asn", phone="211"))
    second = source("ny.json", digest="b")
    later = result(second)
    trains = list(later.package.trains)
    moved = trains[0].calls[1].model_copy(update={"departure": "06:30", "track": "2"})
    calls = [trains[0].calls[0], moved, *trains[0].calls[2:]]
    trains[0] = trains[0].model_copy(update={"calls": calls})
    later = later.model_copy(
        update={"package": later.package.model_copy(update={"trains": trains[:-1]})}
    )
    preview = planning.preview(
        meet.id, second, b"2", later, revision=planning.draft(meet.id).revision
    )
    assert not preview.first
    assert (preview.trains.removed, preview.trains.changed, preview.times, preview.tracks) == (
        1,
        1,
        1,
        1,
    )
    assert preview.places.changed == 0, "the planner's phone stays, so the place is the same"
    assert (preview.kept, preview.questions) == (1, 1)
    assert len(planning.draft(meet.id).package.trains) == 10  # type: ignore[union-attr]
    with pytest.raises(PlanningError, match="väntar inte"):
        planning.apply(meet.id, first.id, preview.review)
    draft = planning.apply(meet.id, second.id, preview.review)
    assert draft.package is not None and len(draft.package.trains) == 9
    with pytest.raises(StaleDraft):
        planning.apply(meet.id, second.id, preview.review)


def test_only_the_preview_actually_reviewed_can_be_applied(planning: Planning) -> None:
    meet = planning.create(NewMeet(name="Grimslöv")).meet.id
    first = source()
    planning.add_source(meet, first, b"1", result(first))
    other = Planning(planning.path)
    file = source("ersättning.json", digest="b")
    at = planning.draft(meet).revision
    seen = planning.preview(meet, file, b"2", result(file), revision=at)
    assert seen.review.revision == at
    saved = other.change(meet, PlaceChange(place="asn", phone="317"), revision=at)
    with pytest.raises(StaleDraft):
        planning.apply(meet, file.id, seen.review)
    assert planning.draft(meet) == saved

    # Changing the revision on the original request is no substitute for reviewing it.
    with pytest.raises(PlanningError, match="väntar inte"):
        planning.apply(meet, file.id, seen.review.model_copy(update={"revision": saved.revision}))
    again = planning.preview(meet, file, b"2", result(file), revision=saved.revision)
    # A slow answer from the older revision must not displace a newer preview.
    with pytest.raises(StaleDraft):
        other.preview(meet, first, b"1", result(first), revision=at)
    with pytest.raises(StaleDraft):
        other.apply(meet, file.id, seen.review)
    assert other.draft(meet) == saved
    # A new read of the same bytes with a different result has the same source id.
    updated = result(file)
    changed = updated.model_copy(
        update={
            "package": updated.package.model_copy(update={"trains": updated.package.trains[:-1]})
        }
    )
    last = other.preview(meet, file, b"2", changed, revision=saved.revision)
    assert last.review.fingerprint != again.review.fingerprint
    with pytest.raises(PlanningError, match="väntar inte"):
        planning.apply(meet, file.id, again.review)
    assert planning.draft(meet) == saved
    actual = Planning(planning.path).apply(meet, file.id, last.review)
    assert actual.revision == saved.revision + 1 and actual.package is not None
    assert len(actual.package.trains) == len(changed.package.trains)
    assert next(p.phone for p in actual.package.places if p.id == "asn") == "317"
    with pytest.raises(StaleDraft):
        planning.apply(meet, file.id, last.review)


def _synk_writes(path: Path, held: Event) -> None:
    with closing(sqlite3.connect(path)) as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("INSERT INTO sync_self VALUES ('hub-1')")
        held.set()
        time.sleep(0.3)
        db.commit()


def test_planerings_file_waits_for_synks_write(tmp_path: Path) -> None:
    """Planering's file is shared with Synk's stores (SYNK-20), whose threads write to it when
    Planning is first used in a Pi's link (SYNK-10). Planning waits for the write: it used to
    turn on write-ahead logging there, at its first use, which SQLite refuses at once while
    another connection writes ("database is locked")."""
    path = tmp_path / "planering.sqlite3"
    # Synk made the file first, without write-ahead logging, as on a Pi from before.
    with closing(sqlite3.connect(path)) as db:
        db.execute("CREATE TABLE sync_self (hub_id TEXT NOT NULL)")
    planning = Planning(path)
    held = Event()
    synk = Thread(target=_synk_writes, args=(path, held))
    synk.start()
    try:
        assert held.wait(5)
        assert planning.file("0" * 64) is None
    finally:
        synk.join()
    assert planning.meets() == []

"""Trafikkontrollens regler (PLAN-35), as in the old Cloud's conflict check: A on single
track, B on a place's track with a passage a minute, C close behind, D what cannot be checked,
Struktur that stops publishing, and the double-track question.

Provbanan runs clean; each test moves its trains until they meet."""

from __future__ import annotations

from pathlib import Path

import pytest

import planering.store as storage
from contracts import drift as changes
from contracts.common import Weekday
from contracts.meet import Finding, Meet, MeetPackage, TrackKind, Train
from contracts.planning import DoubleTrackAnswer, Draft, NewMeet, PlaceChange
from core.changes import apply
from planering.check import Review, check, review
from planering.store import Planning, PlanningError, StaleDraft
from planering.tests.test_planning import MON, SUN, package, result, source


def moved(plan: MeetPackage, *shifts: tuple[str, int]) -> MeetPackage:
    for train, minutes in shifts:
        plan = apply(plan, changes.ChangeTimes(train=train, minutes=minutes), f"m-{train}")
    return plan


def draft(plan: MeetPackage, meet: Meet | None = None) -> Draft:
    """A draft of a package made by hand here: not validated, as a broken one is the point."""
    return Draft.model_construct(meet=meet or plan.meet, package=plan)


def codes(plan: MeetPackage, code: str) -> list[str]:
    return [f.message for f in check(draft(plan)) if f.code == code]


def test_provbanan_runs_clean() -> None:
    found = review(draft(package()))
    assert (found.findings, found.double_track) == ([], [])


def test_a_two_trains_meet_on_single_track_and_the_question_is_asked() -> None:
    # 101 and 103 leave Norrby as 102 and 104 run from Åsen to Norrby.
    plan = moved(package(), ("t101", 26), ("t103", 26))
    conflicts = codes(plan, "single_track_conflict")
    assert conflicts == [
        "Norrby–Åsen (enkelspår): tåg 101 (Norrby → Åsen) och tåg 102 (Åsen → Norrby) är på "
        "linjen samtidigt, 06:26–06:34 (Mån).",
        "Norrby–Åsen (enkelspår): tåg 103 (Norrby → Åsen) och tåg 104 (Åsen → Norrby) är på "
        "linjen samtidigt, 07:26–07:34 (Mån).",
    ]
    [question] = review(draft(plan)).double_track
    assert (question.section, question.conflicts) == ("s-nby-asn", 2)
    assert (
        question.message == "Är det dubbelspår på Norrby–Åsen? I så fall försvinner 2 konflikter."
    )
    one = moved(package(), ("t101", 26))
    assert review(draft(one)).double_track == [], "one conflict asks nothing"
    double = plan.model_copy(
        update={
            "sections": [
                s.model_copy(update={"tracks": TrackKind.DOUBLE}) if s.id == "s-nby-asn" else s
                for s in plan.sections
            ]
        }
    )
    assert codes(double, "single_track_conflict") == []


def test_times_are_half_open() -> None:
    # 102 is in at Norrby 06:34 as 101 leaves it at 06:34: they do not meet.
    plan = moved(package(), ("t101", 34))
    assert codes(plan, "single_track_conflict") == []


def test_c_one_train_close_behind_another() -> None:
    plan = moved(package(), ("t4501", -32))  # Norrby 06:03, three minutes after 101
    assert "Norrby–Åsen: tåg 4501 följer tåg 101 med 3 min lucka, 06:03 (Mån)." in codes(
        plan, "close_following"
    )
    line = next(
        f for f in check(draft(plan)) if f.code == "close_following" and f.refs[-1] == "s-asn-mla"
    )
    assert line.refs[:2] == ["asn", "mla"]  # Lövhult is a halt inside the section.
    assert [(p.day, p.start, p.end) for p in line.line_intervals] == [(Weekday.MON, 373, 379)]
    assert set(review(draft(plan)).line_visits[line.id]) == {
        "t101-asn",
        "t101-mla",
        "t4501-asn",
        "t4501-mla",
    }


def test_line_visits_skip_a_trains_earlier_calls_at_the_same_place() -> None:
    plan = moved(package(), ("t101", 26))
    first, second = plan.trains[:2]
    earlier = first.calls[0].model_copy(
        update={"id": "earlier", "arrival": None, "departure": "04:00"}
    )
    middle = first.calls[1].model_copy(
        update={"id": "turn", "arrival": "04:08", "departure": "04:12"}
    )
    later = first.model_copy(update={"calls": [earlier, middle, *first.calls]})
    found = review(draft(plan.model_copy(update={"trains": [later, second]})))
    [line] = [f for f in found.findings if f.code == "single_track_conflict"]
    assert sorted(found.line_visits[line.id]) == [
        "t101-asn",
        "t101-nby",
        "t102-asn",
        "t102-nby",
    ]
    assert "line_visits" not in line.model_dump(mode="json")


def test_graph_intervals_match_the_shared_days_and_keep_older_packages_intact() -> None:
    plan = moved(package(), ("t101", 26))
    a, b = plan.trains[:2]
    trains = [
        a.model_copy(update={"days": [Weekday.FRI, Weekday.SAT, Weekday.SUN]}),
        b.model_copy(update={"days": [Weekday.FRI, Weekday.SAT]}),
    ]
    found = check(draft(plan.model_copy(update={"trains": trains})))
    [line] = [f for f in found if f.code == "single_track_conflict"]
    assert [(p.day, p.start, p.end) for p in line.line_intervals] == [
        (Weekday.FRI, 386, 394),
        (Weekday.SAT, 386, 394),
    ]
    old = line.model_dump(mode="json", exclude={"line_intervals"})
    assert Finding.model_validate(old).model_dump(mode="json") == old


def test_b_a_passage_holds_its_track_a_minute() -> None:
    plan = package()
    lvh = next(p for p in plan.places if p.id == "lvh")
    lvh = lvh.model_copy(update={"tracks": [*plan.places[0].tracks[:1]]})

    def through(train: Train, at: str) -> Train:
        return train.model_copy(
            update={
                "calls": [
                    c.model_copy(
                        update={"stops": False, "track": "1", "arrival": at, "departure": at}
                    )
                    if c.place == "lvh"
                    else c
                    for c in train.calls
                ]
            }
        )

    trains = {t.id: t for t in plan.trains}
    trains["t101"] = through(trains["t101"], "06:14")
    trains["t4501"] = through(trains["t4501"], "06:14")
    plan = plan.model_copy(
        update={
            "places": [lvh if p.id == "lvh" else p for p in plan.places],
            "trains": list(trains.values()),
        }
    )
    assert "Tåg 101 och 4501 står på spår 1 i Lövhult samtidigt (06:14)." in codes(
        plan, "track_conflict"
    )


@pytest.mark.parametrize(("arrival", "offset"), [("23:58", 0), ("00:01", 1)])
def test_b_a_stay_continues_into_monday(arrival: str, offset: int) -> None:
    plan = package()
    trains = {t.id: t for t in plan.trains}

    def visit(
        train: Train, day: Weekday, at: str, until: str, shift: int = 0, stops: bool = True
    ) -> Train:
        call = next(c for c in train.calls if c.place == "lvh")
        change = {
            "track": "1",
            "arrival": at,
            "departure": until,
            "day_offset": shift,
            "stops": stops,
        }
        return train.model_copy(update={"days": [day], "calls": [call.model_copy(update=change)]})

    def conflicts(first: Train, second: Train) -> list[str]:
        return codes(plan.model_copy(update={"trains": [first, second]}), "track_conflict")

    first = visit(trains["t101"], Weekday.SUN, arrival, "00:06", offset)
    other = trains["t4501"]
    expected = ["Tåg 101 och 4501 står på spår 1 i Lövhult samtidigt (00:03)."]
    assert conflicts(first, visit(other, Weekday.MON, "00:03", "00:07")) == expected
    assert conflicts(first, visit(other, Weekday.MON, "00:03", "00:03", stops=False)) == expected
    assert conflicts(first, visit(other, Weekday.MON, "00:03", "00:03")) == []
    single = visit(other, Weekday.MON, "00:03", "00:03")
    for field in ("arrival", "departure"):
        call = single.calls[0].model_copy(update={field: None})
        assert conflicts(single.model_copy(update={"calls": [call]}), first) == []
    assert conflicts(first, visit(other, Weekday.MON, "00:06", "00:07")) == []
    assert conflicts(first, visit(other, Weekday.TUE, "00:03", "00:07")) == []


def test_the_check_follows_the_days_and_sunday_runs_into_monday() -> None:
    plan = package()
    trains = {t.id: t for t in plan.trains}

    def run(
        train: Train, days: list[Weekday], times: list[tuple[str | None, str | None, int]]
    ) -> Train:
        calls = [
            c.model_copy(update={"arrival": a, "departure": d, "day_offset": o})
            for c, (a, d, o) in zip(train.calls[:2], times, strict=True)
        ]
        return train.model_copy(update={"days": days, "calls": calls})

    trains["t101"] = run(trains["t101"], [Weekday.SUN], [(None, "23:58", 0), ("00:06", None, 1)])
    trains["t102"] = run(trains["t102"], [Weekday.MON], [(None, "00:00", 0), ("00:08", None, 0)])
    trains["t102"] = trains["t102"].model_copy(
        update={
            "calls": [
                c.model_copy(update={"place": p})
                for c, p in zip(trains["t102"].calls, ("asn", "nby"), strict=True)
            ]
        }
    )
    only = plan.model_copy(update={"trains": [trains["t101"], trains["t102"]]})
    assert codes(only, "single_track_conflict") == [
        "Norrby–Åsen (enkelspår): tåg 101 (Norrby → Åsen) och tåg 102 (Åsen → Norrby) är på "
        "linjen samtidigt, 00:00–00:06 (Mån)."
    ]
    saturday = trains["t102"].model_copy(update={"days": [Weekday.SAT]})
    apart = plan.model_copy(update={"trains": [trains["t101"], saturday]})
    assert codes(apart, "single_track_conflict") == [], "Saturday never meets Sunday night"

    before = run(trains["t102"], [Weekday.SUN], [(None, "23:59", 0), ("00:03", None, 1)])
    crossing = plan.model_copy(update={"trains": [trains["t101"], before]})
    [line] = [f for f in check(draft(crossing)) if f.code == "single_track_conflict"]
    assert [(p.day, p.start, p.end) for p in line.line_intervals] == [
        (Weekday.MON, 0, 3),
        (Weekday.SUN, 1439, 1440),
    ]


def test_d_a_call_without_time() -> None:
    plan = package()
    trains = [
        t.model_copy(
            update={
                "calls": [
                    c.model_copy(update={"arrival": None, "departure": None})
                    if c.id == "t101-lvh"
                    else c
                    for c in t.calls
                ]
            }
        )
        for t in plan.trains
    ]
    assert codes(plan.model_copy(update={"trains": trains}), "missing_time") == [
        "Tåg 101: tid saknas vid Lövhult."
    ]


def test_struktur_stops_publishing() -> None:
    plan = package()
    assert review(draft(plan)).blocking == [
        "Träffen saknar första eller sista dag. Ange dem under Träffar."
    ]
    dated = plan.meet.model_copy(update={"first_date": MON, "last_date": SUN})
    assert review(draft(plan, dated)).blocking == []
    island = plan.model_copy(
        update={
            "sections": [s for s in plan.sections if s.id != "s-asn-mla"],
            "trains": [],
        }
    )
    assert review(draft(island, dated)).blocking == [
        "Tidtabellen saknar tåg.",
        "Banan hänger inte ihop: några driftplatser nås varken via sträckorna eller av tågen "
        "från de andra.",
    ]


@pytest.fixture
def planning(tmp_path: Path) -> Planning:
    return Planning(tmp_path / "planering.sqlite3")


@pytest.mark.parametrize("double", [False, True])
def test_the_draft_changes_during_the_traffic_check(
    planning: Planning, monkeypatch: pytest.MonkeyPatch, double: bool
) -> None:
    meet = planning.create(NewMeet(name="Grimslöv", first_date=MON, last_date=SUN)).meet
    src = source()
    changed = result(src)
    plan = moved(changed.package, ("t101", 26), ("t103", 26))
    before = planning.add_source(meet.id, src, b"1", changed.model_copy(update={"package": plan}))
    [asked] = planning.check(meet.id).double_track
    answer = DoubleTrackAnswer(
        revision=before.revision, double=double, fingerprint=asked.fingerprint
    )
    other = Planning(planning.path)

    def someone_saves(seen: Draft) -> Review:
        checked = review(seen)
        other.change(meet.id, PlaceChange(place="asn", phone="317"), revision=seen.revision)
        return checked

    with monkeypatch.context() as patch:
        patch.setattr(storage, "review", someone_saves)
        with pytest.raises(StaleDraft):
            planning.double_track(meet.id, asked.section, answer)
    current = other.draft(meet.id)
    assert current.revision == before.revision + 1 and current.package
    assert next(p.phone for p in current.package.places if p.id == "asn") == "317"
    assert planning.check(meet.id).double_track == [asked]
    # The fingerprint is still valid. The revision is required independently.
    with pytest.raises(StaleDraft):
        planning.double_track(meet.id, asked.section, answer)
    fresh = answer.model_copy(update={"revision": current.revision})
    assert planning.double_track(meet.id, asked.section, fresh).revision == current.revision + 1
    assert not planning.check(meet.id).double_track


def test_ja_and_nej_to_the_double_track_question(planning: Planning) -> None:
    meet = planning.create(NewMeet(name="Grimslöv", first_date=MON, last_date=SUN)).meet
    src = source()
    meeting = result(src)
    meeting = meeting.model_copy(
        update={"package": moved(meeting.package, ("t101", 26), ("t103", 26))}
    )
    planning.add_source(meet.id, src, b"1", meeting)
    [asked] = planning.check(meet.id).double_track
    with pytest.raises(PlanningError, match="ändrats"):
        planning.double_track(
            meet.id,
            "s-nby-asn",
            DoubleTrackAnswer(
                revision=planning.draft(meet.id).revision, double=False, fingerprint="0" * 64
            ),
        )
    planning.double_track(
        meet.id,
        "s-nby-asn",
        DoubleTrackAnswer(
            revision=planning.draft(meet.id).revision, double=False, fingerprint=asked.fingerprint
        ),
    )
    check = planning.check(meet.id)
    assert check.double_track == [], "Nej is kept"
    assert all(
        len(check.line_visits[f.id]) == 4
        for f in check.findings
        if f.code == "single_track_conflict"
    )
    assert len([f for f in check.findings if f.code == "single_track_conflict"]) == 2
    again = planning.add_source(meet.id, source(digest="b"), b"2", meeting)
    assert again.double_track_declined == {"s-nby-asn": asked.fingerprint}, "kept on a new file"
    # The trains change: the question comes back.
    planning.add_source(
        meet.id,
        source(digest="c"),
        b"3",
        meeting.model_copy(update={"package": moved(meeting.package, ("t105", -2))}),
    )
    planning.add_source(
        meet.id,
        source(digest="d"),
        b"4",
        meeting.model_copy(update={"package": moved(meeting.package, ("t103", 1))}),
    )
    [back] = planning.check(meet.id).double_track
    assert back.fingerprint != asked.fingerprint
    draft = planning.double_track(
        meet.id,
        "s-nby-asn",
        DoubleTrackAnswer(
            revision=planning.draft(meet.id).revision, double=True, fingerprint=back.fingerprint
        ),
    )
    assert draft.package is not None
    section = next(s for s in draft.package.sections if s.id == "s-nby-asn")
    assert section.tracks == TrackKind.DOUBLE
    left = {f.code for f in planning.check(meet.id).findings}
    assert left == {"unanswered_questions"}, "the conflicts are gone"
    with pytest.raises(PlanningError, match="inte längre"):
        planning.double_track(
            meet.id,
            "s-nby-asn",
            DoubleTrackAnswer(
                revision=planning.draft(meet.id).revision, double=True, fingerprint=back.fingerprint
            ),
        )

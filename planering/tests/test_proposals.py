"""Förslag från Drift (4.4, PLAN-03, TRAFIK-16): every driftändring is a proposal for the next
version. The planner takes it into the draft (Ta med) or rejects it (Avslå); one taken stays
when the sources are read again, and one let go in Drift before an answer is withdrawn."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from hashlib import sha256
from pathlib import Path
from threading import Barrier

import pytest

from contracts import drift as changes
from contracts.drift import ProposalStatus
from contracts.planning import NewMeet, Version
from core import changes as driftchanges
from planering.compare import published
from planering.store import Planning, PlanningError, StaleDraft, UnknownProposal
from planering.tests.test_planning import MON, SUN, result, source


@pytest.fixture
def meet(planning: Planning) -> str:
    meet = planning.create(NewMeet(name="Grimslöv", first_date=MON, last_date=SUN)).meet
    src = source()
    planning.add_source(meet.id, src, b"1", result(src))
    return meet.id


@pytest.fixture
def planning(tmp_path: Path) -> Planning:
    return Planning(tmp_path / "planering.sqlite3")


def propose(planning: Planning, meet: str, change_id: str, change: changes.DriftChange) -> None:
    planning.propose(meet, 1, change_id, change, None)


def test_a_driftändring_waits_in_planering(planning: Planning, meet: str) -> None:
    propose(planning, meet, "c1", changes.CancelTrain(train="t101"))
    propose(planning, meet, "c1", changes.CancelTrain(train="t101"))
    (waiting,) = planning.proposals(meet)
    assert (waiting.id, waiting.version, waiting.status) == ("c1", 1, ProposalStatus.WAITING)
    assert planning.answers(meet) == {"c1": ProposalStatus.WAITING}
    planning.propose("provbanan", 1, "c2", changes.CancelTrain(train="t101"), None)
    assert planning.answers("provbanan") == {}, "Provbanan is no meet of Planering's"


def test_two_planners_take_different_proposals_from_the_same_review(
    planning: Planning, meet: str
) -> None:
    for number in ("101", "102"):
        propose(planning, meet, "c" + number, changes.CancelTrain(train="t" + number))
    old = planning.draft(meet)
    writers = [planning, Planning(planning.path)]
    together = Barrier(2, timeout=10)

    def accept(index: int) -> str:
        identifier = "c" + str(101 + index)
        together.wait()
        try:
            writers[index].take(meet, identifier, old.revision)
        except StaleDraft:
            return "waiting"
        return "taken"

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(accept, (0, 1))) == ["taken", "waiting"]
    after = planning.draft(meet)
    assert after.revision == old.revision + 1 and len(after.taken) == 1
    [waiting] = [p for p in planning.proposals(meet) if p.status == ProposalStatus.WAITING]
    with pytest.raises(StaleDraft):
        planning.reject(meet, waiting.id, old.revision)
    assert planning.answers(meet)[waiting.id] == ProposalStatus.WAITING
    newer = planning.take(meet, waiting.id, after.revision)
    assert newer.revision == old.revision + 2 and len(newer.taken) == 2


def test_ta_med_lays_it_on_the_draft_and_it_stays_when_the_source_is_read_again(
    planning: Planning, meet: str
) -> None:
    propose(planning, meet, "c1", changes.CancelTrain(train="t102"))
    extra = changes.ExtraTrain(number="9101", copy_of="t101", departure="10:00")
    propose(planning, meet, "c2", extra)
    draft = planning.take(meet, "c1", planning.draft(meet).revision)
    draft = planning.take(meet, "c2", planning.draft(meet).revision)
    assert draft.package is not None
    trains = {t.id: t.number for t in draft.package.trains}
    assert "t102" not in trains and trains["x-c2"] == "9101", "the same id as in Drift"
    again = planning.add_source(meet, source(digest="b"), b"2", result(source(digest="b")))
    assert again.package is not None
    assert {t.id for t in again.package.trains} == set(trains)
    assert [t.id for t in again.taken] == ["c1", "c2"]
    assert planning.answers(meet) == {"c1": ProposalStatus.TAKEN, "c2": ProposalStatus.TAKEN}
    package = planning.freeze(meet)
    assert "x-c2" in {t.id for t in package.trains}, "the next version has it"


def test_version_comparison_uses_only_applied_changes_after_reimport(
    planning: Planning, meet: str
) -> None:
    """#441. Same three decisions, before Ta med, after it and with different sources."""
    package = planning.freeze(meet)
    saved = package.model_dump_json().encode()
    version = Version(
        meet=meet, number=1, published=datetime.now(UTC), checksum=sha256(saved).hexdigest()
    )
    proposed: list[changes.DriftChange] = [
        changes.ExtraTrain(number="9801", copy_of="t101", departure="10:00"),
        changes.CancelTrain(train="t102"),
        changes.ChangeTimes(train="t101", minutes=5),
    ]
    for i, change in enumerate(proposed):
        propose(planning, meet, f"c{i}", change)
    waiting = published(version, package, planning.draft(meet))
    assert not waiting.added_trains and not waiting.removed_trains and waiting.times == 0
    for i in range(3):
        planning.take(meet, f"c{i}", planning.draft(meet).revision)
    taken = published(version, package, planning.draft(meet))
    assert taken.added_trains == ["9801"] and taken.removed_trains == ["102"]
    calls = next(t.calls for t in package.trains if t.id == "t101")
    assert taken.times == sum(bool(c.arrival or c.departure) for c in calls)
    assert taken.tracks == 0 and taken.other_trains == []
    station = next(p for p in package.places if p.id == calls[0].place)
    track = next(t.name for t in station.tracks if t.name != calls[0].track)
    propose(planning, meet, "track", changes.ChangeTrack(call=calls[0].id, track=track))
    taken_track = planning.take(meet, "track", taken.revision)
    tracks = published(version, package, taken_track)
    assert tracks.tracks == 1 and tracks.times == taken.times
    assert tracks.other_trains == []
    # A taken extra train can no longer be copied. It stays visible as a missing
    # decision in Versioner, but it must not be counted as a new train either.
    fresh = source(digest="b")
    imported = result(fresh)
    without = driftchanges.apply(imported.package, changes.CancelTrain(train="t101"), "gone")
    changed = planning.add_source(
        meet, fresh, b"2", imported.model_copy(update={"package": without})
    )
    assert not changed.taken[0].applied
    after = published(version, package, changed)
    assert not after.added_trains and after.times == after.tracks == 0
    assert set(after.removed_trains) == {"101", "102"}
    restored = source(digest="c")
    planning.add_source(meet, restored, b"3", result(restored))
    back = published(version, package, planning.draft(meet))
    assert back.model_copy(update={"revision": tracks.revision}) == tracks
    assert package.model_dump_json().encode() == saved


def test_only_changes_that_fit_the_current_source_are_included(
    planning: Planning, meet: str
) -> None:
    propose(planning, meet, "c1", changes.ChangeTimes(train="t101", minutes=5))
    propose(planning, meet, "c2", changes.ChangeNumber(train="t102", number="112"))
    planning.take(meet, "c1", planning.draft(meet).revision)
    before = planning.take(meet, "c2", planning.draft(meet).revision)
    assert planning.reviewed_changes(meet, before.revision) == ["c1", "c2"]

    fresh = source(digest="b")
    imported = result(fresh)
    without = driftchanges.apply(imported.package, changes.CancelTrain(train="t101"), "gone")
    after = planning.add_source(meet, fresh, b"2", imported.model_copy(update={"package": without}))
    with pytest.raises(StaleDraft):
        planning.reviewed_changes(meet, before.revision)
    assert [t.applied for t in after.taken] == [False, True]
    assert planning.reviewed_changes(meet, after.revision) == ["c2"]
    assert planning.answers(meet)["c1"] == ProposalStatus.TAKEN

    restored = source(digest="c")
    back = planning.add_source(meet, restored, b"3", result(restored))
    assert planning.reviewed_changes(meet, back.revision) == ["c1", "c2"]
    assert all(t.applied for t in back.taken)


def test_avslå_and_an_answer_is_given_once(planning: Planning, meet: str) -> None:
    propose(planning, meet, "c1", changes.ChangeNumber(train="t101", number="111"))
    rejected = planning.reject(meet, "c1", planning.draft(meet).revision)
    assert (rejected.status, rejected.answered is not None) == (ProposalStatus.REJECTED, True)
    draft = planning.draft(meet)
    assert draft.package is not None
    assert next(t.number for t in draft.package.trains if t.id == "t101") == "101"
    with pytest.raises(PlanningError):
        planning.take(meet, "c1", planning.draft(meet).revision)
    with pytest.raises(UnknownProposal):
        planning.reject(meet, "nothing", planning.draft(meet).revision)


def test_one_that_no_longer_fits_the_draft_is_not_taken(planning: Planning, meet: str) -> None:
    planning.change(meet)  # nothing
    propose(planning, meet, "c1", changes.CancelTrain(train="t101"))
    propose(planning, meet, "c2", changes.ChangeNumber(train="t101", number="111"))
    planning.take(meet, "c1", planning.draft(meet).revision)
    with pytest.raises(PlanningError) as error:
        planning.take(meet, "c2", planning.draft(meet).revision)
    assert "Tåget finns inte i träffen." in str(error.value)
    assert planning.answers(meet)["c2"] == ProposalStatus.WAITING, "it can still be rejected"


def test_let_go_in_drift_before_an_answer_it_is_withdrawn(planning: Planning, meet: str) -> None:
    propose(planning, meet, "c1", changes.CancelTrain(train="t101"))
    propose(planning, meet, "c2", changes.CancelTrain(train="t102"))
    planning.take(meet, "c2", planning.draft(meet).revision)
    planning.withdraw(meet, "c1")
    planning.withdraw(meet, "c2")
    planning.withdraw(meet, "unknown")
    assert planning.answers(meet) == {"c1": ProposalStatus.WITHDRAWN, "c2": ProposalStatus.TAKEN}

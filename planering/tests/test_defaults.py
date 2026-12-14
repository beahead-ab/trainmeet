"""The planner reviews missing standard tracks before a new plan replaces the old one."""

from contracts.common import Side
from contracts.meet import DefaultTrack, PlanTrack
from contracts.planning import DefaultTracksChange, NewMeet
from planering.store import Planning
from planering.tests.test_planning import planning, result, source

__all__ = ["planning"]


def test_the_new_plan_keeps_the_order_and_retires_missing_tracks_and_types(
    planning: Planning,
) -> None:
    meet = planning.create(NewMeet(name="Prov")).meet.id
    first = source()
    initial = result(first)
    station = next(p for p in initial.package.places if p.id == "asn")
    station.tracks.append(PlanTrack(name="4"))
    planning.add_source(meet, first, b"1", initial)
    rules = [
        DefaultTrack(track="2", towards=Side.RIGHT),
        DefaultTrack(track="1", train_type="Gt"),
        DefaultTrack(track="4"),
        DefaultTrack(track="1", train_type="Pt"),
    ]
    draft = planning.change(meet, DefaultTracksChange(defaults_at="asn", default_tracks=rules))
    second = source(digest="b")
    new = result(second)
    new.package.trains[:] = [t.model_copy(update={"train_type": "Pt"}) for t in new.package.trains]
    preview = planning.preview(meet, second, b"2", new, revision=draft.revision)
    assert [note for note in preview.report.left_out if "Standardspår" in note] == [
        "Standardspår 1 i Åsen följer inte med. Tågslaget Gt saknas.",
        "Standardspår 4 i Åsen följer inte med. Spåret saknas.",
    ]
    assert planning.draft(meet).revision == draft.revision
    applied = planning.apply(meet, second.id, preview.review)
    assert applied.report == preview.report
    assert applied.package
    expected = [rules[0], rules[3]]
    assert next(p for p in applied.package.places if p.id == "asn").default_tracks == expected
    again = source(digest="c")
    back = result(again)
    next(p for p in back.package.places if p.id == "asn").tracks.append(PlanTrack(name="4"))
    draft = planning.add_source(meet, again, b"3", back)
    assert draft.package
    assert next(p for p in draft.package.places if p.id == "asn").default_tracks == expected


def test_an_explicit_removal_stays_but_a_reused_id_does_not_restore_a_choice(
    planning: Planning,
) -> None:
    meet = planning.create(NewMeet(name="Prov")).meet.id
    first = source()
    planning.add_source(meet, first, b"1", result(first))
    planning.change(meet, DefaultTracksChange(defaults_at="nby", default_tracks=[]))
    again = source(digest="b")
    draft = planning.add_source(meet, again, b"2", result(again))
    assert draft.package
    assert not next(p for p in draft.package.places if p.id == "nby").default_tracks
    new = source(digest="c")
    changed = result(new)
    changed.package.places[:] = [
        p.model_copy(update={"code": "Ny"}) if p.id == "nby" else p for p in changed.package.places
    ]
    preview = planning.preview(meet, new, b"3", changed, revision=draft.revision)
    assert preview.kept == 0
    assert any("ny signatur" in message for message in preview.report.left_out)
    changed_draft = planning.apply(meet, new.id, preview.review)
    assert not changed_draft.changes
    assert changed_draft.package
    assert next(p for p in changed_draft.package.places if p.id == "nby").default_tracks

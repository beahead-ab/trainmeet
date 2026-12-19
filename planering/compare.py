"""Compare a source with the draft, or the draft with a published version."""

from __future__ import annotations

from collections.abc import Callable, Sequence
from typing import Any

from contracts.meet import MeetPackage, Train
from contracts.planning import (
    Difference,
    Draft,
    ImportPreview,
    ImportResult,
    Source,
    SourceReview,
    Version,
    VersionComparison,
)
from planering import assembly


def _difference[T](before: Sequence[T], after: Sequence[T], key: Callable[[T], Any]) -> Difference:
    old = {key(item): item for item in before}
    new = {key(item): item for item in after}
    return Difference(
        added=len(new.keys() - old.keys()),
        removed=len(old.keys() - new.keys()),
        changed=sum(old[k] != new[k] for k in old.keys() & new.keys()),
    )


def _visits(
    before: MeetPackage | None, after: MeetPackage, *, same_train: bool = False
) -> tuple[int, int]:
    times = tracks = 0
    if before is not None:
        calls = {
            (train.id if same_train else None, call.id): call
            for train in before.trains
            for call in train.calls
        }
        for train in after.trains:
            for call in train.calls:
                old = calls.get((train.id if same_train else None, call.id))
                if old is None:
                    continue
                times += (old.arrival, old.departure, old.day_offset) != (
                    call.arrival,
                    call.departure,
                    call.day_offset,
                )
                tracks += old.track != call.track
    return times, tracks


def _except_times_and_tracks(train: Train) -> dict[str, Any]:
    return train.model_dump(
        exclude={"calls": {"__all__": {"arrival", "departure", "day_offset", "track"}}}
    )


def published(version: Version, before: MeetPackage, draft: Draft) -> VersionComparison:
    """Only the plan, without the check's findings or Drift's live overlays (#441).
    As in freeze, the draft's meet settings replace those in the imported package.
    Match train and visit IDs, never a train number which can run more than once."""
    after = draft.package
    if after is None or not (before.meet.id == version.meet == draft.meet.id == after.meet.id):
        raise ValueError("Underlagen hör inte till samma träff.")
    old = {train.id: train for train in before.trains}
    new = {train.id: train for train in after.trains}
    # Even when a source reuses a visit id, a new train does not have an earlier time.
    times, tracks = _visits(before, after, same_train=True)
    places = {place.id: place for place in before.places}
    other = [
        label
        for label, changed in [
            ("Träff och trafikdagar", draft.meet != before.meet),
            ("Klocka", after.clock != before.clock),
            ("Bilagor", after.attachments != before.attachments),
            ("Köruppdrag", after.duties != before.duties),
            ("Omlopp", after.turns != before.turns),
            ("Växlingsuppdrag", after.shunting != before.shunting),
            ("Fjärrområden", after.remote_areas != before.remote_areas),
            ("Visning", after.display != before.display),
            ("Om träffen", after.about != before.about),
            ("Krav på Hubben", after.requires_hub != before.requires_hub),
            ("Övriga uppgifter", after.model_extra != before.model_extra),
        ]
        if changed
    ]
    return VersionComparison(
        meet=version.meet,
        revision=draft.revision,
        number=version.number,
        checksum=version.checksum,
        times=times,
        tracks=tracks,
        added_trains=[t.number for t in after.trains if t.id not in old],
        removed_trains=[t.number for t in before.trains if t.id not in new],
        other_trains=[
            t.number
            for t in after.trains
            if t.id in old
            and old[t.id] != t
            and _except_times_and_tracks(old[t.id]) != _except_times_and_tracks(t)
        ],
        places=_difference(
            [p.model_copy(update={"phone": None}) for p in before.places],
            [p.model_copy(update={"phone": None}) for p in after.places],
            lambda p: p.id,
        ),
        sections=_difference(before.sections, after.sections, lambda s: s.id),
        phones=[p.name for p in after.places if p.id in places and places[p.id].phone != p.phone],
        other=other,
    )


def preview(
    draft: Draft, fresh: Draft, source: Source, result: ImportResult, review: SourceReview
) -> ImportPreview:
    """The draft now against the draft with the source laid in (with the planner's changes)."""
    before: MeetPackage | None = draft.package
    after = fresh.package if fresh.package is not None else result.package
    times, tracks = _visits(before, after)
    report = fresh.report if fresh.report and fresh.report.source == source.id else result.report
    lost = assembly.lost_confirmations(draft, fresh)
    if lost:
        report = report.model_copy(update={"left_out": [*report.left_out, *lost]})
    return ImportPreview(
        review=review,
        source=source,
        report=report,
        first=before is None,
        places=_difference(before.places if before else [], after.places, lambda p: p.id),
        sections=_difference(before.sections if before else [], after.sections, lambda s: s.id),
        trains=_difference(before.trains if before else [], after.trains, lambda t: t.id),
        lines=_difference(
            before.display.graph_pages if before else [], after.display.graph_pages, lambda g: g.id
        ),
        times=times,
        tracks=tracks,
        questions=sum(q.answer is None for q in fresh.questions),
        kept=len(fresh.changes) + len(fresh.added_sections),
    )

"""PLAN-36, #430. Same train, different reference trains on Friday and Saturday."""

from pathlib import Path
from statistics import median

import pytest

from contracts.common import Weekday
from contracts.meet import Call, MeetPackage, Train
from contracts.planning import CallChange, LetStand, NewMeet
from planering.sanity import deviations
from planering.store import Planning, StaleDraft
from planering.tests.test_planning import MON, SUN, package, result, source

FRI, SAT, SUN_DAY = Weekday.FRI, Weekday.SAT, Weekday.SUN


def _clock(minute: int) -> str:
    return f"{minute // 60 % 24:02}:{minute % 60:02}"


def service(
    number: int,
    days: list[Weekday],
    dwell: int,
    *,
    leg: int = 8,
    start: int = 8 * 60,
) -> Train:
    def stop(place: str, arrival: int | None, departure: int | None) -> Call:
        return Call(
            id=f"c{number}-{place}",
            place=place,
            track="1",
            arrival=_clock(arrival) if arrival is not None else None,
            departure=_clock(departure) if departure is not None else None,
            day_offset=(arrival if arrival is not None else departure or 0) // 1440,
        )

    return Train(
        id=f"t{number}",
        number=str(number),
        days=days,
        calls=[
            stop("nby", None, start),
            stop("asn", start + leg, start + leg + dwell),
            stop("mla", start + leg + dwell + 8, None),
        ],
    )


def timetable(trains: list[Train]) -> MeetPackage:
    plan = package()
    return plan.model_copy(
        update={
            "trains": trains,
            "duties": [],
            "turns": [],
            "shunting": [],
            "places": [
                p.model_copy(update={"name": "Mellby"}) if p.id == "asn" else p for p in plan.places
            ],
        }
    )


def friday_saturday(*, saturday_stop: int = 62, leg: int = 8) -> MeetPackage:
    return timetable(
        [
            service(116, [FRI, SAT], 62, leg=leg),
            *(service(n, [FRI], 2, start=480 + (n - 119) * 30) for n in (120, 122, 124)),
            *(
                service(n, [SAT], saturday_stop, leg=leg, start=480 + (n - 125) * 40)
                for n in (126, 128, 130)
            ),
        ]
    )


def test_mixing_the_two_days_would_conceal_fridays_long_stop() -> None:
    (one,) = deviations(friday_saturday())
    assert (one.train_number, one.days, one.kind, one.samples, one.usual) == (
        "116",
        [FRI],
        "long_dwell",
        3,
        2,
    )
    assert "Mellby" in one.message and one.minutes == 62
    assert len(deviations(friday_saturday(leg=60))) == 2
    assert [(d.kind, d.days) for d in deviations(friday_saturday(leg=60))] == [
        ("slow_leg", [FRI]),
        ("long_dwell", [FRI]),
    ]


def test_same_comparison_is_grouped_but_different_times_are_separate_decisions() -> None:
    (both,) = deviations(friday_saturday(saturday_stop=2))
    assert both.days == [FRI, SAT] and both.samples == 3
    choices = {both.id: both.fingerprint}
    assert deviations(friday_saturday(saturday_stop=2), choices)[0].let_stand
    split = friday_saturday(saturday_stop=5)
    first, second = deviations(split, choices)
    assert first.days == [FRI] and first.usual == 2 and not first.let_stand
    assert second.days == [SAT] and second.usual == 5 and not second.let_stand
    assert first.id != second.id
    left = deviations(split, {first.id: first.fingerprint})
    assert [item.let_stand for item in left] == [True, False]


@pytest.mark.parametrize("others", [[3, 3, 9], [2, 3, 6, 7], [1, 2, 3, 5, 7, 9]])
def test_other_trains_count_once_per_day_even_after_a_return_visit(others: list[int]) -> None:
    trains = [service(116, [FRI], 120)]
    for i, minutes in enumerate(others):
        train = service(i + 200, [FRI], minutes)
        if i == 0:
            # Multiple visits from one service with the same median as in the one-visit case.
            for j in range(2):
                for call in service(i + 200, [FRI], minutes, start=600 + j * 90).calls:
                    train.calls.append(call.model_copy(update={"id": f"{call.id}-{j}"}))
        trains.append(train)
    entry = next(
        d for d in deviations(timetable(trains)) if d.train == "t116" and d.kind == "long_dwell"
    )
    assert entry.usual == int(median(others) + 0.5)
    assert entry.samples == len(others)


def test_two_short_stops_do_not_gain_a_third_train_from_another_day() -> None:
    plan = timetable(
        [
            service(116, [FRI], 62),
            service(120, [FRI], 2),
            service(122, [FRI], 2),
            service(124, [SAT], 2),
        ]
    )
    assert deviations(plan) == []
    plan.trains[0] = service(116, [FRI], 182)
    (long,) = deviations(plan)
    assert long.days == [FRI] and long.usual is None and long.samples == 2


def test_no_new_rule_for_a_two_minute_stop_among_three_minute_stops() -> None:
    assert (
        deviations(
            timetable([service(116, [FRI], 2), *(service(i, [FRI], 3) for i in (120, 122, 124))])
        )
        == []
    )


@pytest.mark.parametrize("given", [True, False])
def test_midnight_uses_day_at_arrival_including_sunday_into_monday(given: bool) -> None:
    late = service(116, [SUN_DAY], 62, start=23 * 60 + 56)
    if not given:
        late = late.model_copy(
            update={"calls": [c.model_copy(update={"day_offset": 0}) for c in late.calls]}
        )
    plan = timetable([late, *(service(n, [Weekday.MON], 2) for n in (120, 122, 124))])
    (item,) = deviations(plan)
    assert item.kind == "long_dwell" and item.days == [Weekday.MON]
    assert item.usual == 2 and item.minutes == 62 and "00:04" in item.message


def test_day_offset_counts_for_legs_even_when_the_clock_looks_the_same() -> None:
    first = service(116, [FRI], 2, leg=1448)
    plan = timetable([first, *(service(n, [FRI], 2) for n in (120, 122, 124))])
    (slow,) = deviations(plan)
    assert slow.kind == "slow_leg" and slow.days == [FRI] and slow.minutes == 1448


def test_saving_and_undoing_one_day_after_reload_and_another_planners_change(
    tmp_path: Path,
) -> None:
    file = tmp_path / "draft.sqlite3"
    store = Planning(file)
    meet = store.create(NewMeet(name="Grimslöv", first_date=MON, last_date=SUN)).meet
    src = source()
    data = result(src).model_copy(update={"package": friday_saturday(saturday_stop=5)})
    saved = store.add_source(meet.id, src, b"1", data)
    check = store.check(meet.id)
    friday, saturday = check.deviations
    assert not check.blocking and not store.freeze(meet.id).model_dump().get("deviations")
    decision = LetStand(revision=saved.revision, fingerprint=friday.fingerprint)
    after = store.let_stand(meet.id, friday.id, decision)
    other = Planning(file)
    assert [d.let_stand for d in other.check(meet.id).deviations] == [True, False]
    with pytest.raises(StaleDraft):
        other.let_stand(
            meet.id,
            saturday.id,
            LetStand(
                revision=saved.revision,
                fingerprint=saturday.fingerprint,
            ),
        )
    back = other.take_back(
        meet.id,
        friday.id,
        LetStand(
            revision=after.revision,
            fingerprint=friday.fingerprint,
        ),
    )
    assert not any(d.let_stand for d in store.check(meet.id).deviations)
    store.let_stand(
        meet.id,
        friday.id,
        LetStand(
            revision=back.revision,
            fingerprint=friday.fingerprint,
        ),
    )
    other.change(meet.id, CallChange(call="c116-asn", field="departure", value="09:11"))
    assert not any(d.let_stand for d in store.check(meet.id).deviations)

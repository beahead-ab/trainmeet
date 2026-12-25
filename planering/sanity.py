"""Rimlighetskontrollen (PLAN-36): the timetable compared with itself day by day.

The plan has no distances, speeds or shortest running times. So each train is compared with
the other trains between the same places and at the same place: if nearly all take 15 minutes
between two places and one takes two hours, it is worth a look. What is found is advice to the
planner, never an error that stops publishing, and it does not go with the version.

Ported from the old Cloud (cloud/timetable_core/sanity.py and docs/traffic-review.md there).
The planner corrects a deviation in the grid, or lets it stand; Låt stå comes back by itself
when the calls it is about change, and can be taken back.
"""

from __future__ import annotations

import hashlib
import json
from collections import defaultdict
from dataclasses import dataclass
from itertools import pairwise
from statistics import median
from typing import Final, Literal

from contracts.common import Weekday
from contracts.meet import Call, MeetPackage, Train
from contracts.planning import Deviation

#: The fewest OTHER trains between the same places, or at the same place, before anything is
#: compared. With fewer there is no usual time to deviate from.
MIN_OTHER_TRAINS: Final = 3
#: Unusually long running time: at least 2.5 times the others' median ...
SLOW_FACTOR: Final = 2.5
#: ... and at least 20 minutes more, so that 5 minutes against 2 does not count.
SLOW_MARGIN: Final = 20
#: Unusually short running time: at most a third of the median ...
FAST_DIVISOR: Final = 3
#: ... and at least 5 minutes shorter, so that 1 minute against 3 does not count.
FAST_MARGIN: Final = 5
#: Unusually long stop: at least five times the median ...
DWELL_FACTOR: Final = 5
#: ... and at least 45 minutes longer than it ...
DWELL_MARGIN: Final = 45
#: ... and never under half an hour.
DWELL_MINIMUM: Final = 30
#: Without three other trains to compare with, only stops of three hours or more are marked. A
#: train that stands that long in the middle of its way is seldom meant to.
DWELL_FALLBACK: Final = 180
#: A time that goes back more than half a day is midnight, not an error: 23:50 to 00:05 is 15
#: minutes. Less than that back is an error.
MIDNIGHT_WRAP: Final = 720

Kind = Literal["slow_leg", "fast_leg", "backwards_leg", "backwards_dwell", "long_dwell"]
TITLES: Final[dict[Kind, str]] = {
    "slow_leg": "Ovanligt lång gångtid",
    "fast_leg": "Ovanligt kort gångtid",
    "backwards_leg": "Tåget är framme innan det har gått",
    "backwards_dwell": "Avgång före ankomst",
    "long_dwell": "Ovanligt långt uppehåll",
}
DAY: Final = 1440
WEEK: Final = tuple(Weekday)


@dataclass(frozen=True)
class _Stop:
    index: int
    call: Call
    arrival: int | None
    departure: int | None

    @property
    def start(self) -> int | None:
        """Where a leg starts: the departure, or the only time the stop has."""
        return self.departure if self.departure is not None else self.arrival

    @property
    def end(self) -> int | None:
        return self.arrival if self.arrival is not None else self.departure


@dataclass(frozen=True)
class _Found:
    kind: Kind
    stops: tuple[int, ...]
    minutes: int
    usual: float | None
    samples: int


def duration(minutes: float) -> str:
    """15 min, 2 h, 2 h 5 min: without a sign, half minutes up."""
    hours, rest = divmod(_whole(abs(minutes)), 60)
    if not hours:
        return f"{rest} min"
    return f"{hours} h {rest} min" if rest else f"{hours} h"


def _whole(value: float) -> int:
    """Whole minutes, halves up: the median of 14 and 15 is 15."""
    return int(value + 0.5)


def _clock_minutes(text: str | None) -> int | None:
    return None if text is None else int(text[:2]) * 60 + int(text[3:])


def _clock(minutes: int) -> str:
    minute = minutes % 1440
    return f"{minute // 60:02d}:{minute % 60:02d}"


def _stops(train: Train) -> list[_Stop]:
    """Respect explicit day offsets. With older plans infer a midnight only
    when the clock went back more than half a day. Smaller errors stay visible."""
    result = []
    previous = None
    for i, call in enumerate(train.calls):
        at = call.day_offset * DAY
        arrival, departure = _clock_minutes(call.arrival), _clock_minutes(call.departure)
        first = arrival if arrival is not None else departure
        if first is not None:
            while previous is not None and at + first < previous - MIDNIGHT_WRAP:
                at += DAY
            if arrival is not None:
                arrival += at
            if departure is not None:
                departure += at
                if arrival is not None and departure < arrival - MIDNIGHT_WRAP:
                    departure += DAY
            previous = departure if departure is not None else arrival
        result.append(_Stop(i, call, arrival, departure))
    return result


def _day(day: Weekday, minute: int) -> Weekday:
    return WEEK[(WEEK.index(day) + minute // DAY) % len(WEEK)]


def _legs(stops: list[_Stop]) -> tuple[list[tuple[int, int]], set[int]]:
    """Legs between calls that follow each other at different places, and the calls in the
    middle of the way (neither the first nor the last with a time)."""
    legs = [
        (a.index, b.index)
        for a, b in pairwise(stops)
        if a.call.place != b.call.place and a.start is not None and b.end is not None
    ]
    timed = [s for s in stops if s.start is not None]
    return legs, {s.index for s in timed[1:-1]}


@dataclass(frozen=True)
class _Visit:
    """A running time belongs to the day of departure, a stop to the day of arrival."""

    stops: tuple[int, ...]
    key: tuple[str, ...]
    start: int
    minutes: int
    inner: bool = True


def _visits(stops: list[_Stop]) -> list[_Visit]:
    legs, inner = _legs(stops)
    out = []
    for i, j in legs:
        start, end = stops[i].start, stops[j].end
        assert start is not None and end is not None
        pair = tuple(sorted((stops[i].call.place, stops[j].call.place)))
        out.append(_Visit((i, j), pair, start, end - start))
    for stop in stops:
        if stop.arrival is None or stop.departure is None or not stop.call.stops:
            continue
        out.append(
            _Visit(
                (stop.index,),
                (stop.call.place,),
                stop.arrival,
                stop.departure - stop.arrival,
                stop.index in inner,
            )
        )
    return sorted(out, key=lambda v: (v.stops[-1], len(v.stops) == 1))


type _Key = tuple[Weekday, tuple[str, ...]]


@dataclass(frozen=True)
class _Samples:
    """One median per train, even if it stops here more than once.
    Sort once per place or pair and day, then omit the train being checked."""

    times: list[float]
    indices: dict[str, int]

    def other_trains(self, train: str) -> tuple[float | None, int]:
        skip = self.indices.get(train, len(self.times))
        n = len(self.times) - int(skip < len(self.times))
        if n < MIN_OTHER_TRAINS:
            return None, n

        def value(i: int) -> float:
            return self.times[i + 1 if i >= skip else i]

        return (value((n - 1) // 2) + value(n // 2)) / 2, n


def _samples(package: MeetPackage, paths: dict[str, list[_Visit]]) -> dict[_Key, _Samples]:
    tables: dict[_Key, dict[str, list[int]]] = defaultdict(lambda: defaultdict(list))
    for train in package.trains:
        for visit in paths[train.id]:
            if visit.minutes < 0 or not visit.inner:
                continue
            for day in set(train.days):
                tables[_day(day, visit.start), visit.key][train.id].append(visit.minutes)
    samples = {}
    for key, trains in tables.items():
        values = sorted((median(times), train) for train, times in trains.items())
        samples[key] = _Samples(
            [value for value, _ in values],
            {train: i for i, (_, train) in enumerate(values)},
        )
    return samples


def _kind(visit: _Visit, usual: float | None) -> Kind | None:
    minutes = visit.minutes
    if len(visit.stops) == 2:
        if minutes < 0:
            return "backwards_leg"
        if usual is not None:
            if minutes >= SLOW_FACTOR * usual and minutes - usual >= SLOW_MARGIN:
                return "slow_leg"
            if minutes <= usual / FAST_DIVISOR and usual - minutes >= FAST_MARGIN:
                return "fast_leg"
    elif minutes < 0:
        return "backwards_dwell"
    elif visit.inner and (
        (
            usual is not None
            and minutes >= max(DWELL_FACTOR * usual, usual + DWELL_MARGIN, DWELL_MINIMUM)
        )
        or (usual is None and minutes >= DWELL_FALLBACK)
    ):
        return "long_dwell"
    return None


def _check(
    train: Train, visits: list[_Visit], tables: dict[_Key, _Samples]
) -> dict[_Found, list[Weekday]]:
    """Show identical advice once with the exact days for that comparison."""
    groups: dict[_Found, list[Weekday]] = defaultdict(list)
    for visit in visits:
        for start in dict.fromkeys(train.days):
            day = _day(start, visit.start)
            pool = tables.get((day, visit.key))
            usual, count = pool.other_trains(train.id) if pool else (None, 0)
            kind = _kind(visit, usual)
            if kind:
                groups[_Found(kind, visit.stops, visit.minutes, usual, count)].append(day)
    return groups


def _text(train: Train, item: _Found, stops: list[_Stop], names: dict[str, str]) -> str:
    number = train.number
    others = (
        f" Andra tåg tar {duration(item.usual)} (median av {item.samples} tåg)."
        if item.usual is not None
        else ""
    )
    if len(item.stops) == 2:
        a, b = (stops[i] for i in item.stops)
        assert a.start is not None and b.end is not None
        if item.kind == "backwards_leg":
            return (
                f"Tåg {number} är framme i {names[b.call.place]} {_clock(b.end)} men lämnar "
                f"{names[a.call.place]} först {_clock(a.start)}.{others}"
            )
        return (
            f"Tåg {number} tar {duration(item.minutes)} mellan {names[a.call.place]} och "
            f"{names[b.call.place]}.{others}"
        )
    stop = stops[item.stops[0]]
    assert stop.arrival is not None and stop.departure is not None
    name = names[stop.call.place]
    if item.kind == "backwards_dwell":
        return (
            f"Tåg {number} avgår från {name} {_clock(stop.departure)}, "
            f"{duration(item.minutes)} före ankomsten {_clock(stop.arrival)}."
        )
    text = (
        f"Tåg {number} står {duration(item.minutes)} i {name} (ankomst {_clock(stop.arrival)}, "
        f"avgång {_clock(stop.departure)})."
    )
    if item.usual is not None:
        return f"{text} Andra tåg står {duration(item.usual)} (median av {item.samples} tåg)."
    return (
        f"{text} För få andra tåg stannar här för en jämförelse; uppehåll på "
        f"{duration(DWELL_FALLBACK)} eller mer markeras ändå."
    )


def fingerprint(train: Train, calls: list[Call]) -> str:
    """What the deviation is about: a decision on it holds until these change."""
    rows = [
        [train.number, sorted(train.days), c.id, c.place, c.arrival, c.departure, c.stops]
        + ([c.day_offset] if c.day_offset else [])
        for c in sorted(calls, key=lambda c: c.id)
    ]
    return hashlib.sha256(json.dumps(rows, ensure_ascii=False).encode()).hexdigest()


def _id(text: str) -> str:
    if len(text) <= 80:
        return text
    return f"{text.split(':')[0]}:{hashlib.sha256(text.encode()).hexdigest()[:24]}"


def deviations(package: MeetPackage, let_stand: dict[str, str] | None = None) -> list[Deviation]:
    """Every deviation in the draft, train by train. One the planner let stand is marked, as
    long as the calls it is about are the same."""
    let_stand = let_stand or {}
    names = {p.id: p.name for p in package.places}
    timelines = {train.id: _stops(train) for train in package.trains}
    paths = {key: _visits(stops) for key, stops in timelines.items()}
    tables = _samples(package, paths)
    out: list[Deviation] = []
    for train in package.trains:
        stops = timelines[train.id]
        seen: dict[str, int] = defaultdict(int)
        for item, days in _check(train, paths[train.id], tables).items():
            # The id says what and where, never when: a decision on it is not lost because a
            # time is corrected elsewhere in the train.
            where = ".".join(stops[i].call.place for i in item.stops)
            # Older decisions still apply to an unchanged all-days result.
            # Never transfer them to just one day of a split comparison.
            suffix = "" if set(days) == set(train.days) else ":" + "-".join(sorted(days))
            identity = _id(f"{item.kind}:{train.id}:{where}{suffix}")
            seen[identity] += 1
            if seen[identity] > 1:
                identity = _id(f"{identity}-{seen[identity]}")
            # The call where it is first, so that Visa i rutnätet lands there.
            calls = [stops[i].call for i in reversed(item.stops)]
            print_ = fingerprint(train, calls)
            out.append(
                Deviation(
                    id=identity,
                    kind=item.kind,
                    title=TITLES[item.kind],
                    message=_text(train, item, stops, names),
                    train=train.id,
                    train_number=train.number,
                    calls=[c.id for c in calls],
                    days=days,
                    minutes=item.minutes,
                    usual=None if item.usual is None else _whole(item.usual),
                    samples=item.samples,
                    fingerprint=print_,
                    let_stand=let_stand.get(identity) == print_,
                )
            )
    return out

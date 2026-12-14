"""The station protocol's snapshot: everything a client needs for one place, whole every time.

TKL, the TMBox app and the dispatcher's views draw their own screens from it. It says what each
call allows right now (`allowed_actions`), so a client never has to guess a rule (5.2). It is
worked out from Drift's state; the events only tell a client to fetch it again.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime

from contracts import station
from contracts.common import Side
from contracts.meet import Place, PlaceKind
from drift.engine import ROUTE_ANSWER_SECONDS, Case, Drift, Leg, model_time

# The routes asked for from afar that a snapshot shows besides those still open (#36).
ROUTES_SHOWN = 20


def snapshot(drift: Drift, place: str, now: datetime) -> station.Snapshot:
    """The place as Drift sees it now. Raises KeyError for a place that is not a stop."""
    places = {p.id: p for p in drift.package.places}
    here = places[place]
    if here.kind == PlaceKind.HALT:
        raise KeyError(place)
    seconds = drift.clock.at(now)
    sections = [s for s in drift.package.sections if place in {s.place_a, s.place_b}]
    neighbours = []
    for section in sections:
        other = section.place_b if section.place_a == place else section.place_a
        neighbours.append(_neighbour(drift, places[other]))
    return station.Snapshot(
        place=_neighbour(drift, here),
        context=drift.context,
        clock=station.Clock(
            time=model_time(seconds),
            seconds=int(seconds),
            running=drift.clock.running,
            speed=drift.clock.speed,
            game_day=drift.context.game_day,
        ),
        place_revision=drift.place_revision.get(place, 0),
        sections=[_section(drift, place, section.id, places) for section in sections],
        calls=_calls(drift, place),
        corrections=[
            row for row in drift.corrections if row.place == place and row.call in drift.calls
        ],
        on_the_way=[
            _on_section(drift, case, case.leg.departure.place)
            for case in _cases(drift)
            if case.departed and case.leg.arrival.place == place
        ],
        have_left=[
            _on_section(drift, case, case.leg.arrival.place)
            for case in _cases(drift)
            if case.departed and case.leg.departure.place == place
        ],
        clearances=[
            clearance_of(drift, case)
            for case in _cases(drift)
            if place in {case.leg.departure.place, case.leg.arrival.place}
        ],
        line_messages=[
            station.LineMessage(
                message_id=line.id,
                section=line.section,
                from_place=line.from_place,
                call=line.call,
                acknowledged=line.acknowledged,
            )
            for line in drift.lines.values()
            if line.to_place == place and not line.acknowledged
        ],
        neighbours=neighbours,
        all_places=[_neighbour(drift, p) for p in drift.package.places if p.kind != PlaceKind.HALT],
        automatic=drift.left_here(place),
        mode=drift.mode_of(place),
        remote=station.RemoteHere(
            routes=remote_routes(drift, place, now),
            route_state=drift.route_states.get(place),
            automats_asked=automats_asked(drift, place),
            local_requests=local_requests(drift, place),
            part_answers=part_answers(drift, place),
            ring_answers=ring_answers(drift, place),
            ready_asks=ready_asks(drift, place),
        ),
    )


def remote_routes(drift: Drift, place: str, now: datetime) -> list[station.RemoteRouteHere]:
    """The routes asked for at the place from afar, the latest first: every one still open, and
    the last few answered (#36)."""
    open_states = {
        station.RemoteRouteState.REQUESTED,
        station.RemoteRouteState.LOCKED,
        station.RemoteRouteState.CANCELLED,
    }
    asks = sorted(
        (ask for ask in drift.route_asks.values() if ask.place == place),
        key=lambda ask: ask.at,
        reverse=True,
    )
    shown = [ask for ask in asks if ask.state in open_states]
    shown += [ask for ask in asks if ask.state not in open_states][:ROUTES_SHOWN]
    routes = []
    for ask in sorted(shown, key=lambda ask: ask.at, reverse=True):
        waiting = ask.state == station.RemoteRouteState.REQUESTED
        left = ROUTE_ANSWER_SECONDS - (now - ask.at).total_seconds()
        routes.append(
            station.RemoteRouteHere(
                request_id=ask.request_id,
                route=ask.route,
                call=ask.call,
                train_number=drift.calls[ask.call][0].number
                if ask.call is not None and ask.call in drift.calls
                else None,
                state=ask.state,
                reason=ask.reason,
                message=ask.message,
                by=ask.by,
                asked_at=ask.asked_at,
                answer_in=max(0, int(left)) if waiting else None,
            )
        )
    return routes


def automats_asked(drift: Drift, place: str) -> list[station.AutomatAsked]:
    """What the controller decided for the station's automats and local areas, not yet shown in
    its route.state (#36 del b)."""
    return [
        station.AutomatAsked(code=code, on=on)
        for (at, code), on in sorted(drift.automats_asked.items())
        if at == place
    ]


def local_requests(drift: Drift, place: str) -> list[station.LocalRequestHere]:
    """The local areas the station has asked for and not been answered (#36 del b, FR20)."""
    return [
        station.LocalRequestHere(code=asked.code, all_day=asked.all_day, asked_at=asked.asked_at)
        for (at, _), asked in sorted(drift.local_requests.items())
        if at == place
    ]


def _neighbour(drift: Drift, place: Place) -> station.Neighbour:
    """A place and its number, as changed during the meet (H24, H30)."""
    return station.Neighbour(
        place=place.id, code=place.code, name=place.name, phone=drift.phone(place.id)
    )


def _cases(drift: Drift) -> list[Case]:
    return [case for case in drift.cases.values() if case.active]


def _section(
    drift: Drift, place: str, section_id: str, places: dict[str, Place]
) -> station.SectionHere:
    section = next(s for s in drift.package.sections if s.id == section_id)
    at_a = section.place_a == place
    other = section.place_b if at_a else section.place_a
    side: Side | None = section.side_at_a if at_a else section.side_at_b
    return station.SectionHere(
        section=section.id,
        other_place=other,
        other_code=places[other].code,
        tracks=section.tracks,
        clearance_mode=drift.clearance_mode(section),
        side=side,
        occupied=any(case.departed and case.leg.section.id == section.id for case in _cases(drift)),
        detected=drift.detected(section.id),
    )


def _on_section(drift: Drift, case: Case, other: str) -> station.TrainOnSection:
    leg = case.leg
    return station.TrainOnSection(
        call=leg.arrival.id,
        train_number=leg.train.number,
        train_type=leg.train.train_type,
        section=leg.section.id,
        other_place=other,
        planned_track=drift.planned_track(leg),
        departed_at=drift.departed_at.get(case.id, model_time(drift.clock.seconds)),
        paper=leg.train.id in drift.drivers.paper_trains,
    )


def clearance_of(drift: Drift, case: Case) -> station.Clearance:
    leg = case.leg
    return station.Clearance(
        clearance_id=case.id,
        call=leg.departure.id,
        train_number=leg.train.number,
        section=leg.section.id,
        from_place=leg.departure.place,
        to_place=leg.arrival.place,
        status=case.status,
        departed=case.departed,
        requested_at=drift.requested_at.get(case.id, "00:00"),
        reminders=case.reminders,
        revision=case.revision,
        paper=leg.train.id in drift.drivers.paper_trains,
    )


def _calls(drift: Drift, place: str) -> list[station.CallHere]:
    """Every call at the place on the traffic day, in timetable order. A train run after the
    paper is here only once Trafikledningen has approved it, and is marked so (LOK-13)."""
    papers = drift.drivers.paper_trains
    found = []
    for train, call in drift.calls.values():
        if call.place != place:
            continue
        arriving, leaving = drift.by_arrival.get(call.id), drift.legs.get(call.id)
        found.append(
            (
                call.day_offset,
                call.arrival or call.departure or "99:99",
                train.number,
                station.CallHere(
                    call=call.id,
                    train=train.id,
                    train_number=train.number,
                    train_type=train.train_type,
                    manual=train.manual,
                    arrival=call.arrival,
                    departure=call.departure,
                    day_offset=call.day_offset,
                    planned_track=call.track,
                    track=drift.standing_track(call.id),
                    from_place=arriving.departure.place if arriving else None,
                    to_place=leaving.arrival.place if leaving else None,
                    arrival_state=_arrival_state(drift, arriving),
                    departure_state=_departure_state(drift, leaving),
                    positioned=call.id in drift.positioned,
                    crew_ready=call.id in drift.crew_ready,
                    revision=drift.call_revision.get(call.id, 0),
                    allowed_actions=allowed_actions(drift, call.id),
                    paper=train.id in papers,
                ),
            )
        )
    return [item for *_, item in sorted(found, key=lambda entry: entry[:3])]


def _arrival_state(drift: Drift, arriving: Leg | None) -> station.ArrivalState:
    if arriving is None:
        return station.ArrivalState.NONE
    if arriving.departure.id in drift.arrived:
        return station.ArrivalState.ARRIVED
    case = drift.active_case(arriving.departure.id)
    if case is not None and case.departed:
        return station.ArrivalState.ON_THE_WAY
    return station.ArrivalState.NONE


def _departure_state(drift: Drift, leaving: Leg | None) -> station.DepartureState:
    if leaving is None:
        return station.DepartureState.PLANNED
    if drift.departed_from(leaving.departure.id):
        return station.DepartureState.DEPARTED
    case = drift.active_case(leaving.departure.id)
    if case is None:
        return station.DepartureState.PLANNED
    if case.status == station.ClearanceStatus.WAITING:
        return station.DepartureState.REQUESTED
    return station.DepartureState.CLEARED


def allowed_actions(drift: Drift, call: str) -> list[station.Action]:
    """What a client at the call's place may do with it now. Nothing once the train has
    left; the declarations still to make come first (old Server v2)."""
    action = station.Action
    arriving, leaving = drift.by_arrival.get(call), drift.legs.get(call)
    allowed: list[station.Action] = []
    if arriving is not None and arriving.departure.id in drift.set_aside:
        return allowed  # Put away: the train is out of the game here.
    if arriving is not None and arriving.departure.id not in drift.arrived:
        coming = drift.active_case(arriving.departure.id)
        if coming is not None and coming.status == station.ClearanceStatus.WAITING:
            allowed.append(action.CLEARANCE_RESPONSE)
        else:
            allowed.append(action.TRAIN_ARRIVED)  # Also a train nobody sent (2.1.0).
    if leaving is not None:
        if drift.departed_from(call):
            return allowed
        flags = [
            (call in drift.positioned, action.TRAIN_POSITION_SET),
            (call in drift.crew_ready, action.TRAIN_CREW_READY_SET),
        ]
        allowed += [flag for done, flag in sorted(flags, key=lambda item: item[0])]
        case = drift.active_case(call)
        if case is None:
            if drift.request_block(leaving) is None:
                allowed.append(action.CLEARANCE_REQUEST)
        elif case.status == station.ClearanceStatus.WAITING:
            allowed.append(action.CLEARANCE_CANCEL)
        else:
            allowed += [action.TRAIN_DEPARTED, action.CLEARANCE_CANCEL]
        allowed.append(action.LINE_AVAILABLE_PUBLISH)
    elif arriving is not None and drift.ended_here(arriving.departure.id):
        allowed.append(action.TRAIN_SET_ASIDE)
    allowed.append(action.TRAIN_TRACK_CHANGE)
    return allowed


def part_answers(
    drift: Drift, place: str, name: Callable[[str], str] | None = None
) -> list[station.PartAnswered]:
    """The controller's answers to the parts' requests at the place, not yet done by the station
    (#36 del d, FR50), in the order they were given. name: the controller's name by its client
    id, as Klienter has it."""
    named = name or (lambda client: client)
    return [
        station.PartAnswered(
            seq=answer.seq,
            part=answer.part,
            request_id=answer.request_id,
            approve=answer.approve,
            reason=answer.reason,
            by=named(answer.by) if answer.by else "fjärr",
        )
        for (at, _), answer in sorted(drift.part_answers.items())
        if at == place
    ]


def ring_answers(
    drift: Drift, place: str, name: Callable[[str], str] | None = None
) -> list[station.PartRingAnswered]:
    """The controller's answers to the parts' rings at the place, not yet done by the station
    (TKL98, #36), in the order they were given."""
    named = name or (lambda client: client)
    return [
        station.PartRingAnswered(
            seq=answer.seq, part=answer.part, by=named(answer.by) if answer.by else "fjärr"
        )
        for (at, _), answer in sorted(drift.ring_answers.items())
        if at == place
    ]


def ready_asks(
    drift: Drift, place: str, name: Callable[[str], str] | None = None
) -> list[station.ReadyAsked]:
    """The controller's changes to the list Klara att skicka at the place, not yet done by the
    station (#36 del d, FR51), in the order they were made."""
    named = name or (lambda client: client)
    return [
        station.ReadyAsked(
            seq=asked.seq,
            train_number=asked.train_number,
            to=asked.to,
            by=named(asked.by) if asked.by else "fjärr",
        )
        for (at, _), asked in sorted(drift.ready_asks.items())
        if at == place
    ]

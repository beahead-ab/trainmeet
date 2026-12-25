"""Larmknappen (SD15, SD16, TKL59, TKL76): what waits for the clearer, the oldest first.

The alarm key shows the clock at rest. Else it shows the oldest case and how many more there are:

- begär väg: a part's request, with Godkänn, Neka and Visa i panelen (TKL59). The box in
  Ställverket stands as well;
- klarering: the neighbour asks, with Klart and Nej (TKL58);
- ringer: a part rings, and a press answers it (TKL98);
- erbjuden: a station offered, with Ta emot and Avböj (FR8);
- lokalt område: asked for at a station controlled from here, with Ge and Neka (FR20);
- fel: a switch or a signal that shows something else than TKL has ordered, a set route held by
  its switch, or a model the state does not fit.

A train at the entry signal is on its own key, not here. The key never does anything by itself,
and only a ring is answered with a single press. The fjärrtågklarerare's deck has the same cases on
its clock (tkl.deck.remote), from the stations it controls.

Pure Python without I/O, using only the contracts. No code here names a station (RS13).
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import datetime
from typing import Final, Literal

from contracts import station
from contracts.tkl import ObjectKind, TklDeckFace, TklFjarr, TklInterlocking, TklPartRequestState
from tkl.deck import look

GONE: Final = "Det är redan besvarat."
"""A press on an answer to something that no longer waits."""
ANSWERED_SECONDS: Final = 10.0
"""A case answered from afar is not asked for again this long, while the station does it. When
nothing has come of it, it waits again."""
OFFER_SECONDS: Final = 60
"""An offer stands for a minute (TKL125): when it was made, from the time left."""
DAY: Final = 24 * 3600
WHAT: Final = {
    ObjectKind.SWITCH: "Växel",
    ObjectKind.SIGNAL: "Signal",
    ObjectKind.TRACK_CIRCUIT: "Spårledning",
}

Kind = Literal["clearance", "request", "ring", "offer", "local", "fault"]


@dataclass(frozen=True)
class Case:
    """Something waiting on the alarm key (SD15)."""

    kind: Kind
    top: str
    text: str
    under: str
    since: float | None = None
    """When it began, as a timestamp; None when nothing says so, and then it stands last."""
    clearance: station.Clearance | None = None
    place: str | None = None
    """The station it is at, when it is answered from afar through Hubben; None: this station."""
    part: str | None = None
    request: str | None = None
    """The part's request, or the code of the local area asked for."""
    note: str | None = None
    """Why an earlier Godkänn from afar could not be done, in the station's own words."""

    @property
    def key(self) -> tuple[str | None, ...]:
        """What makes it the same case at the next look."""
        said = self.clearance.clearance_id if self.clearance else self.request
        text = self.text if self.kind == "fault" else None
        return self.kind, self.place, self.part, said, self.note, text

    @property
    def answers(self) -> tuple[str, ...]:
        """The answers as keys of their own (SD13): the yes first, then the no."""
        match self.kind:
            case "clearance":
                return ("Klart", "Nej")
            case "request" if self.place is None:
                return ("Godkänn", "Neka", "Visa")
            case "request":
                return ("Godkänn", "Neka")
            case "offer":
                return ("Ta emot", "Avböj")
            case "local":
                return ("Ge", "Neka")
            case _:
                return ()


def _asked_at(asked: str, clock: station.Clock, now: float) -> float:
    """When a question with the game clock's time was asked, in real time: the game clock may
    run faster, and has minutes only."""
    hours, minutes = asked.split(":")
    ago = (clock.seconds - int(hours) * 3600 - int(minutes) * 60) % DAY
    return now - ago / clock.speed


def ordered(found: Iterable[Case]) -> list[Case]:
    """The oldest first; what has no time, a fault, stands last."""
    return sorted(found, key=lambda c: (c.since is None, c.since or 0.0))


def here(state: TklInterlocking, snapshot: station.Snapshot | None, moment: datetime) -> list[Case]:
    """What waits at the station itself: the neighbours' questions, the parts and the faults.
    While the station is remote-controlled its parts are answered by whoever controls it."""
    now = moment.timestamp()
    found: list[Case] = []
    if snapshot is not None:
        at = snapshot.place.place
        codes = {n.place: n.code for n in snapshot.neighbours}
        for c in snapshot.clearances:
            if c.to_place == at and c.status == station.ClearanceStatus.WAITING:
                found.append(
                    question(
                        c,
                        codes.get(c.from_place, c.from_place),
                        _asked_at(c.requested_at, snapshot.clock, now),
                    )
                )
    if state.fjarr.controller is None:
        for part in state.parts:
            if part.rings is not None:
                found.append(
                    Case(
                        kind="ring",
                        top="ringer",
                        text=part.name,
                        under="svara",
                        since=part.rings.timestamp(),
                        part=part.id,
                    )
                )
            for r in part.requests:
                if r.state == TklPartRequestState.WAITING:
                    found.append(
                        Case(
                            kind="request",
                            top="begär väg",
                            text=part.name,
                            under=r.said,
                            since=r.asked.timestamp(),
                            part=part.id,
                            request=str(r.id),
                        )
                    )
    if state.problem:
        found.append(Case(kind="fault", top="Fel", text="Ställverket", under=state.problem))
    for route in state.routes:
        if route.held:
            found.append(Case(kind="fault", top="Fel", text=route.start, under=route.held))
    for fault in state.field.faults if state.field is not None else []:
        what = f"{WHAT[fault.kind]} {fault.name}"
        said = fault.text.removeprefix(what).strip().removesuffix(".")
        found.append(Case(kind="fault", top="Fel", text=what, under=said))
    return found


def question(c: station.Clearance, code: str, since: float | None = None) -> Case:
    """A neighbour's clearance question (SD13): the line key opens the same one."""
    return Case(
        kind="clearance",
        top="klarering",
        text=code,
        under=f"frågar: {c.train_number}",
        since=since,
        clearance=c,
    )


def offers(fjarr: TklFjarr | None, moment: datetime) -> list[Case]:
    """The stations offered to this TKL (FR8), with the time each offer still stands."""
    if fjarr is None:
        return []
    names = {p.place.place: p.place.name for p in fjarr.overview.places} if fjarr.overview else {}
    now = moment.timestamp()
    return [
        Case(
            kind="offer",
            top="erbjuden",
            text=names.get(o.place, o.place),
            under=f"{o.expires_in // 60}:{o.expires_in % 60:02d} kvar",
            since=now - max(0, OFFER_SECONDS - o.expires_in),
            place=o.place,
        )
        for o in fjarr.offers
    ]


def afar(fjarr: TklFjarr | None, moment: datetime) -> list[Case]:
    """What waits at the stations controlled from here: their parts' requests and rings
    (TKL98, TKL100) and the local areas their people ask for (FR20)."""
    if fjarr is None or fjarr.overview is None:
        return []
    now = moment.timestamp()
    mine = set(fjarr.controls)
    found: list[Case] = []
    for p in fjarr.overview.places:
        if p.place.place not in mine:
            continue
        for asked in p.local_requests:
            found.append(
                Case(
                    kind="local",
                    top="lokalt område",
                    text=p.place.name,
                    under=f"begär {asked.code}",
                    since=_asked_at(asked.asked_at, fjarr.overview.clock, now),
                    place=p.place.place,
                    request=asked.code,
                )
            )
        if p.route_state is None:
            continue
        for r in p.route_state.part_requests:
            found.append(
                Case(
                    kind="request",
                    top="begär väg",
                    text=r.part_name or r.part,
                    under=r.said or r.text,
                    since=r.since.timestamp() if r.since is not None else 0.0,
                    place=p.place.place,
                    part=r.part,
                    request=r.request_id,
                    note=r.note,
                )
            )
        for ring in p.route_state.rings:
            found.append(
                Case(
                    kind="ring",
                    top="ringer",
                    text=ring.part_name or ring.part,
                    under="svara",
                    since=ring.since.timestamp() if ring.since is not None else 0.0,
                    place=p.place.place,
                    part=ring.part,
                )
            )
    return found


def reply(case: Case, index: int) -> tuple[station.Action, dict[str, object]] | None:
    """The command to Hubben for an answer from afar, by the answer's number from 0."""
    yes = index == 0
    match case.kind:
        case "offer":
            return station.Action.PLACE_OFFER_ANSWER, {"accept": yes}
        case "local":
            return station.Action.LOCAL_RELEASE_RESPONSE, {"code": case.request, "give": yes}
        case "request":
            return (
                station.Action.PART_ANSWER,
                {"part": case.part, "request_id": case.request, "approve": yes},
            )
        case "ring":
            return station.Action.PART_RING_ANSWER, {"part": case.part}
        case _:
            return None


# --- what the keys show --------------------------------------------------------------------------

COLOURS: Final[dict[str, tuple[str, str, str, str | None]]] = {
    # The ground, the text, the frame, and the ground it blinks with.
    "clearance": ("#0f1a2b", "#ffffff", look.LIGHT_BLUE, "#1e3a5f"),
    "request": ("#422006", "#fef3c7", "#fbbf24", "#78350f"),
    "ring": ("#1e1b4b", "#c7d2fe", "#818cf8", "#312e81"),
    "offer": ("#1e3a8a", "#ffffff", look.LIGHT_BLUE, "#1d4ed8"),
    "local": ("#0c4a6e", "#e0f2fe", "#38bdf8", "#075985"),
    "fault": ("#1f2937", "#ffffff", "#f3f4f6", None),
}


def _under(case: Case) -> str:
    return look.short(case.under) if case.kind == "fault" else case.under


def _cut(text: str, most: int = 24) -> str:
    return text if len(text) <= most else f"{text[: most - 1]}\N{HORIZONTAL ELLIPSIS}"


def face(found: list[Case], clock: TklDeckFace) -> TklDeckFace:
    """The alarm key (SD15): the clock at rest, else the oldest case and how many more."""
    if not found:
        return clock
    first = found[0]
    more = f" +{len(found) - 1}" if len(found) > 1 else ""
    ground, ink, frame, blink = COLOURS[first.kind]
    return TklDeckFace(
        type="alarm",
        top=first.top + more,
        text=_cut(first.text),
        under=_cut(_under(first)),
        bg=ground,
        fg=ink,
        frame=frame,
        dashed=True,
        blink=blink,
        label=f"Larm: {first.text} {first.under}",
    )


def page(case: Case, size: int, back: TklDeckFace) -> list[TklDeckFace]:
    """The case's own page: what it is, its answers as keys, and Tillbaka last."""
    faces = [look.EMPTY] * size
    ground, ink, frame, _ = COLOURS[case.kind]
    faces[0] = TklDeckFace(
        type="case",
        top=case.top,
        text=_cut(case.text),
        under=_cut(_under(case)),
        bg=ground,
        fg=ink,
        frame=frame,
        label=f"{case.top}: {case.text} {case.under}",
    )
    for i, text in enumerate(case.answers[: max(0, size - 2)]):
        faces[i + 1] = _answer_face(i, text)
    faces[size - 1] = back
    return faces


def _answer_face(index: int, text: str) -> TklDeckFace:
    if index == 0:
        return TklDeckFace(
            type="answer",
            text=text,
            bg=look.GREEN,
            fg="#ffffff",
            band=look.GREEN_BAND,
            label=text,
        )
    if index == 1:
        return TklDeckFace(type="answer", text=text, bg=look.RED, fg="#ffffff", label=text)
    return TklDeckFace(
        type="answer",
        text=text,
        under="i panelen",
        bg="#1f2328",
        fg="#ffffff",
        frame=look.LIGHT_BLUE,
        label=f"{text} i panelen",
    )

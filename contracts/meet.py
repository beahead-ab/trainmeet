"""trainmeet.meet/1: the meet package. Everything needed to run a meet, in one package.

Built on the old Server's schema 3, made plain (spec 5.1 with the decisions of 4 November):
- The package is built on places (driftplatser) from the plan. Sections, calls and the
  protocols point at the place (H29). A station from TKL is coupled to a place, either
  in advance (its outside pinned here) or when it connects at the meet (H25, H28).
- The telephone number is a field on the place: the meet's game number, not personal data (H30).
- A call keeps the plan's track name. A table per place translates it to the station's
  track id when a station is coupled (H27, TKL14).
- A part of a station that is its own driftplats (TKL101) stands as a place of its own, next to
  the station's, linked to the same station and marked with the station's place (PLAN-34).
- The plan's remote areas (fjärrområden, TKL87, PLAN-33, FR49): a name and a row of driftplatser
  that hang together along the line. A place planned as remote-controlled points at its area,
  not at another place. It is only the default; the operating form during the meet decides.
  The older remote_from, pointing at a place, still reads.
- US meets are not part of this format (F26).

Synk stores a published package as a frozen version with its checksum (common.checksum).
"""

from __future__ import annotations

import re
from datetime import date
from enum import StrEnum
from typing import Annotated, Final, Literal
from uuid import UUID

from pydantic import Field, model_validator

from contracts.common import Contract, Id, Language, Side, Text, TimeOfDay, Weekday
from contracts.station_outside import StationOutside

FORMAT: Final = "trainmeet.meet/1"
_FACE_ID: Final = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")


class ClearanceMode(StrEnum):
    """Klareringsläge. Requested: the receiving place answers. Direct: Drift answers at once
    if the section is free. The meet has one; a section may have the other (decided 1 Nov)."""

    REQUESTED = "requested"
    DIRECT = "direct"


class PlaceKind(StrEnum):
    """Platstyp (F2). Set from the plan; Drift may change manned/unmanned during the meet."""

    MANNED = "manned"  # bemannad: own box or TKL, clears trains
    REMOTE = "remote"  # fjärrstyrd: run from a remote area (remote_area), or from remote_from
    UNMANNED = "unmanned"  # obemannad: the automation runs it
    SHADOW_YARD = "shadow_yard"  # skuggbangård: trains start and end here
    HALT = "halt"  # industri/hållplats: along a section, no clearance


class TrackKind(StrEnum):
    SINGLE = "single"
    DOUBLE = "double"


class Severity(StrEnum):
    """A published package carries no structural errors: those stop publishing."""

    CONFLICT = "conflict"
    OBSERVATION = "observation"


class AttachmentKind(StrEnum):
    CLOCK_FACE = "clock_face"  # urtavla, a .tmclock clock pack (F13)
    SKETCH = "sketch"  # träffskiss
    OVERVIEW = "overview"  # banöversiktens bild
    INSTRUCTIONS = "instructions"  # de allmänna instruktionerna som PDF (LOK-34, PLAN-40)
    OTHER = "other"


class DriverLevel(StrEnum):
    """Svårigheten på köruppdragets framsida, och förarens nivå (LOK-19, LOK-32)."""

    EASY = "easy"  # Lätt
    MEDIUM = "medium"  # Medel
    EXPERIENCED = "experienced"  # Erfaren


# --- The meet ------------------------------------------------------------------------------


class TrafficWeek(Contract):
    """The planner's default game week (F8). Drift suggests it; the dispatcher may pick another."""

    start_weekday: Weekday = Weekday.MON
    days: int = Field(default=1, ge=1, le=31, description="Antal speldygn, Dag 1…N.")
    runs_over_midnight: bool = False


class Meet(Contract):
    id: Id
    name: Text
    country: Literal["se", "dk", "no", "de"] = "se"
    timezone: Text = "Europe/Stockholm"
    first_date: date | None = None
    last_date: date | None = None
    traffic_week: TrafficWeek = Field(default_factory=TrafficWeek)
    clearance_mode: ClearanceMode = ClearanceMode.REQUESTED
    id_meet: UUID | None = Field(
        default=None,
        description="Träffen i TrainMeet ID som träffen hör till (ID10, #78). Rollerna på "
        "träffen, Arrangör och Trafikledare, kommer därifrån.",
    )
    settings: dict[str, object] = Field(
        default_factory=dict,
        description="Inställningarna i paketet (en av tre högar, T3). Fylls på när de byggs.",
    )


class Clock(Contract):
    start_time: TimeOfDay = Field(description="Modelltiden när klockan startar.")
    speed: float = Field(default=1.0, gt=0, le=60, description="Modellminuter per minut.")
    styles: list[Text] = Field(
        default_factory=lambda: ["analog"],
        description="Klockans stilar: analog, digital eller custom:<urtavlans id>.",
    )
    stop_reasons: list[Text] = Field(default_factory=list, description="Stoppskälen.")
    faces: list[Id] = Field(default_factory=list, description="Urtavlorna, som bilagor (F13).")


class Attachment(Contract):
    """A file the package carries, beside the package, with its own checksum."""

    id: Id
    kind: AttachmentKind
    filename: Text
    media_type: Text
    size: int = Field(ge=0)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


# --- Places, stations and sections ----------------------------------------------------------


class PlanTrack(Contract):
    name: Text = Field(description="Spårets namn i planen, som tågbesöken använder.")
    sort_order: int = 0
    # Keep the canonical JSON and checksum of published plans without destinations.
    destinations: list[Id] = Field(
        default_factory=list,
        exclude_if=lambda value: not value,
        description="Driftplatser som rangeringsspåret betjänar enligt arrangören (LF27).",
    )


class DefaultTrack(Contract):
    """Standard track per train type and direction at a place (B4)."""

    track: Text
    train_type: Text | None = Field(default=None, description="Tomt betyder alla tågslag.")
    towards: Side | None = Field(default=None, description="Tomt betyder båda riktningarna.")


class CoupledStation(Contract):
    """A station coupled to the place in advance: its outside pinned to a version (H28)."""

    station_id: Id
    version: int = Field(ge=1, description="Versionen av stationspaketet som gäller.")
    outside: StationOutside
    track_map: dict[Text, Id] = Field(
        default_factory=dict, description="Planens spårnamn → stationens spår-id."
    )
    exit_map: dict[Id, Id] = Field(
        default_factory=dict, description="Sträckans id → stationens utfart (H26)."
    )
    part: Id | None = Field(
        default=None,
        description="Delen av stationen som driftplatsen är, med delens id i utsidan (PLAN-34). "
        "Tomt för stationens egen driftplats.",
    )


class Place(Contract):
    """Driftplats: a place from the plan. Sections, calls and protocols point here."""

    id: Id
    code: Text = Field(description="Signaturen, till exempel Nby.")
    name: Text
    kind: PlaceKind
    remote_from: Id | None = Field(
        default=None,
        description="Driftplatsen som fjärrstyr, som planen sa före fjärrområdena. Läses "
        "fortfarande; en ny plan pekar på ett fjärrområde (TKL87).",
    )
    remote_area: Id | None = Field(
        default=None,
        description="Fjärrområdet driftplatsen är tänkt att fjärrstyras från: förvalet. "
        "Driftformen under träffen avgör (FR49, PLAN-33).",
    )
    phone: Text | None = Field(default=None, description="Träffens leknummer (H30).")
    aliases: list[Text] = Field(default_factory=list)
    tracks: list[PlanTrack] = Field(default_factory=list)
    default_tracks: list[DefaultTrack] = Field(default_factory=list)
    station: CoupledStation | None = None
    part_of: Id | None = Field(
        default=None,
        description="Stationens driftplats, när platsen är en del av stationen som är egen "
        "driftplats: en del som bemannas för sig, kopplad till samma station (PLAN-34, TKL101).",
    )
    instructions: dict[Language, str] = Field(default_factory=dict)
    source_ids: dict[str, str] = Field(
        default_factory=dict, description="Planens käll-id:n, till exempel för Tellurian."
    )


class RemoteArea(Contract):
    """Fjärrområde in the plan (TKL87, PLAN-04, PLAN-33, FR49): the driftplatser planned to be
    remote-controlled together, in a row along the line that hangs together (FR2). The remote
    interlocking that runs it is approved for them in Klienter, and each station hands itself
    over during the meet; the plan only gives the default."""

    id: Id
    name: Text = Field(description="Fjärrområdets namn, till exempel Väster.")
    places: list[Id] = Field(
        min_length=1, description="Driftplatserna i ordning längs linjen, som hänger ihop."
    )


class SectionPart(Contract):
    """Delsträcka: the physical piece between two places, for map, graph and detection."""

    id: Id
    from_place: Id
    to_place: Id


class Section(Contract):
    """Sträcka: the plan's clearance section between two places that clear to each other (F1).
    A train gets clearance once for the whole section, even past halts along it."""

    id: Id
    place_a: Id
    place_b: Id
    tracks: TrackKind = TrackKind.SINGLE
    clearance_mode: ClearanceMode | None = Field(
        default=None, description="Bara om sträckan avviker från träffens grundläge."
    )
    side_at_a: Side | None = Field(default=None, description="Sidan vid place_a (F3).")
    side_at_b: Side | None = Field(default=None, description="Sidan vid place_b (F3).")
    parts: list[SectionPart] = Field(
        default_factory=list, description="Delsträckorna i ordning från place_a till place_b."
    )
    closed: bool = Field(
        default=False, description="Stängd: inga tåg klareras över sträckan (DRIFT-41)."
    )
    source_ids: dict[str, str] = Field(default_factory=dict)


# --- Trains -------------------------------------------------------------------------------------


class Call(Contract):
    """Tågbesök: what Drift keeps track of. A train number alone is never a key (A1)."""

    id: Id
    place: Id
    track: Text | None = Field(default=None, description="Planens spårnamn.")
    arrival: TimeOfDay | None = None
    departure: TimeOfDay | None = None
    day_offset: int = Field(default=0, ge=0, le=7, description="Speldygn efter tågets första.")
    stops: bool = Field(default=True, description="Falskt för ej uppehåll.")
    exchange: bool = Field(
        default=True, description="Falskt för uppehåll utan utbyte: tåget står men lastar inte."
    )
    note: Text | None = None


class Train(Contract):
    id: Id
    number: Text = Field(description="Tågnumret, för inmatning och visning.")
    service_key: Text | None = Field(
        default=None, description="Håller isär två tåg med samma nummer samma dag (F9)."
    )
    train_type: Text | None = Field(default=None, description="Tågslaget.")
    operator: Text | None = None
    days: list[Weekday] = Field(min_length=1, description="Trafikdagarna.")
    manual: bool = Field(default=False, description="Körs manuellt (F10).")
    calls: list[Call] = Field(min_length=1)
    note: Text | None = None
    source_ids: dict[str, str] = Field(default_factory=dict)


VehicleText = Annotated[Text, Field(max_length=120, pattern=r"^[^\x00-\x1f\x7f]+$")]
DccAddress = Annotated[str, Field(pattern=r"^[0-9]{1,8}$")]


class DutyLeg(Contract):
    train: Id
    from_call: Id
    to_call: Id
    # Public running information from the duty (LF25). Keep the original checksum
    # for packages without it. Leading zeros on the printed address matter.
    locomotive: VehicleText | None = Field(
        default_factory=lambda: None, exclude_if=lambda v: v is None
    )
    dcc_address: DccAddress | None = Field(
        default_factory=lambda: None, exclude_if=lambda v: v is None
    )
    consist: VehicleText | None = Field(
        default_factory=lambda: None, exclude_if=lambda v: v is None
    )


class Duty(Contract):
    """Köruppdrag. Stored from the start (F23); Lokföraren uses them from step 7. The name is
    the number on the paper's front (LOK-19)."""

    id: Id
    name: Text
    legs: list[DutyLeg] = Field(default_factory=list)
    original_sha256: str | None = Field(
        default_factory=lambda: None,
        exclude_if=lambda value: value is None,
        pattern=r"^[0-9a-f]{64}$",
        description="Förlagans kontrollsumma. Bara den egna föraren får öppna den i Drift.",
    )
    level: DriverLevel | None = Field(
        default=None, description="Svårigheten på framsidan: Lätt, Medel eller Erfaren (LOK-32)."
    )


class Turn(Contract):
    """Omlopp: the trains one set of vehicles runs, in order."""

    id: Id
    name: Text
    trains: list[Id] = Field(default_factory=list)


class Shunting(Contract):
    """Växlingsuppdrag at a place."""

    id: Id
    place: Id
    name: Text
    time: TimeOfDay | None = None
    description: str | None = None


# --- Display, about and findings -----------------------------------------------------------


class GraphPage(Contract):
    """Grafens linje: one sheet of the train graph, the places in order along it."""

    id: Id
    name: Text
    places: list[Id] = Field(min_length=2)
    number: Text | None = Field(default=None, description="Linjens nummer i planen.")
    distances: list[float] | None = Field(
        default=None,
        description="Avståndet från första platsen, en per plats och i ordning. Tomt: grafen "
        "använder den typiska gångtiden.",
    )
    color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")


class MapPoint(Contract):
    """Where the organiser's map has a place, in the map's own units (PLAN-26)."""

    x: float
    y: float


class Display(Contract):
    graph_order: list[Id] = Field(default_factory=list, description="Platserna i grafen.")
    graph_pages: list[GraphPage] = Field(default_factory=list)
    reference_layout: dict[Id, MapPoint] = Field(
        default_factory=dict,
        description=(
            "Kartans lägen: där arrangörens karta har driftplatserna (PLAN-26, H69). Styr bara "
            "ritningen av banan; en plats utan läge ritas efter sträckorna."
        ),
    )


class About(Contract):
    title: Text | None = None
    description: str | None = None
    instructions: str | None = None
    program: str | None = Field(default=None, description="Träffens program, som fasta tider.")


class LineInterval(Contract):
    """Shared occupation of a section (PLAN-35 A/C), split at midnight, in minutes."""

    day: Weekday
    start: float = Field(ge=0, lt=1440)
    end: float = Field(gt=0, le=1440)

    @model_validator(mode="after")
    def _ordered(self) -> LineInterval:
        if self.end <= self.start:
            raise ValueError("Sträckans sluttid måste ligga efter starttiden.")
        return self


class Finding(Contract):
    """From the traffic check (Planering): shown, but does not stop publishing."""

    id: Id
    severity: Severity
    code: Text
    message: Text
    refs: list[Id] = Field(default_factory=list)
    # Do not change the checksum when opening a previously published package.
    line_intervals: list[LineInterval] = Field(default_factory=list, exclude_if=lambda v: not v)


# --- The package ---------------------------------------------------------------------------


class MeetPackage(Contract):
    format: Literal["trainmeet.meet/1"] = FORMAT
    requires_hub: Text | None = Field(
        default=None,
        pattern=r"^\d+\.\d+\.\d+$",
        description="Lägsta Hubbversion som kan köra paketet (GRUND-18). Tomt: alla.",
    )
    meet: Meet
    clock: Clock
    attachments: list[Attachment] = Field(default_factory=list)
    places: list[Place] = Field(min_length=1)
    sections: list[Section] = Field(default_factory=list)
    trains: list[Train] = Field(default_factory=list)
    duties: list[Duty] = Field(default_factory=list)
    turns: list[Turn] = Field(default_factory=list)
    shunting: list[Shunting] = Field(default_factory=list)
    display: Display = Field(default_factory=Display)
    about: dict[Language, About] = Field(default_factory=dict)
    findings: list[Finding] = Field(default_factory=list)
    remote_areas: list[RemoteArea] = Field(
        default_factory=list,
        description="Fjärrområdena i planen (TKL87, PLAN-33). Tomt i en plan utan fjärrstyrning.",
    )

    @model_validator(mode="after")
    def _check(self) -> MeetPackage:
        problems = _structural_problems(self)
        if problems:
            raise ValueError(" ".join(problems))
        return self


def hangs_together(package: MeetPackage, places: list[str]) -> bool:
    """Do the places hang together along the line (FR2)? Two places are next to each other when
    a section joins them, or when one is a part of the other (PLAN-34). An empty or single row
    hangs together."""
    wanted = set(places)
    if len(wanted) <= 1:
        return True
    near: dict[str, set[str]] = {place: set() for place in wanted}
    for section in package.sections:
        if section.place_a in wanted and section.place_b in wanted:
            near[section.place_a].add(section.place_b)
            near[section.place_b].add(section.place_a)
    for place in package.places:
        if place.id in wanted and place.part_of in wanted:
            near[place.id].add(place.part_of)
            near[place.part_of].add(place.id)
    start = next(iter(wanted))
    reached, todo = {start}, [start]
    while todo:
        for other in near[todo.pop()] - reached:
            reached.add(other)
            todo.append(other)
    return reached == wanted


def _area_problems(package: MeetPackage, places: dict[str, Place]) -> list[str]:
    """The remote areas (TKL87, FR2): known stops in a row that hangs together, each in one area,
    and every place that points at an area is in it."""
    problems: list[str] = []
    seen: dict[str, str] = {}
    areas = {area.id: area for area in package.remote_areas}
    for area in package.remote_areas:
        for ref in area.places:
            found = places.get(ref)
            if found is None:
                problems.append(f"Fjärrområdet {area.id} pekar på en okänd driftplats: {ref}.")
            elif found.kind == PlaceKind.HALT:
                problems.append(f"Fjärrområdet {area.id} har en hållplats: {ref}.")
            elif ref in seen:
                problems.append(
                    f"Driftplatsen {ref} hör till två fjärrområden: {seen[ref]} och {area.id}."
                )
            else:
                seen[ref] = area.id
        if not hangs_together(package, [ref for ref in area.places if ref in places]):
            problems.append(f"Fjärrområdet {area.id} hänger inte ihop längs linjen.")
    for place in package.places:
        if place.remote_area is None:
            continue
        planned = areas.get(place.remote_area)
        if planned is None:
            problems.append(
                f"Driftplatsen {place.id} pekar på ett okänt fjärrområde: {place.remote_area}."
            )
        elif place.id not in planned.places:
            problems.append(f"Driftplatsen {place.id} står inte i fjärrområdet {planned.id}.")
    return problems


def _duplicates(ids: list[str]) -> list[str]:
    seen: set[str] = set()
    repeated: set[str] = set()
    for value in ids:
        (repeated if value in seen else seen).add(value)
    return sorted(repeated)


def _part_problems(place: Place, places: dict[str, Place]) -> list[str]:
    """A part of a station (PLAN-34): it points at the station's place, which is no part itself,
    and both are linked to the same station, as one of its parts."""
    problems: list[str] = []
    station = place.station
    if station is not None and station.part is not None:
        if station.part not in {p.id for p in station.outside.parts}:
            problems.append(f"Stationen vid {place.id} har ingen del {station.part}.")
        if place.part_of is None:
            problems.append(f"Delen {place.id} pekar inte på stationens driftplats.")
    if place.part_of is None:
        return problems
    whole = places.get(place.part_of)
    if whole is None:
        problems.append(f"Driftplatsen {place.id} pekar på en okänd driftplats: {place.part_of}.")
    elif whole.id == place.id:
        problems.append(f"Driftplatsen {place.id} kan inte vara en del av sig själv.")
    elif whole.part_of is not None:
        problems.append(f"Driftplatsen {place.id} är en del av {whole.id}, som själv är en del.")
    elif (
        station is not None
        and whole.station is not None
        and station.station_id != whole.station.station_id
    ):
        problems.append(f"Delen {place.id} och {whole.id} är kopplade till olika stationer.")
    return problems


def _structural_problems(package: MeetPackage) -> list[str]:
    """Structural errors: a package with any of these cannot be published (spec 4.1)."""
    problems: list[str] = []
    places = {p.id: p for p in package.places}
    sections = {s.id: s for s in package.sections}
    calls = {c.id: (t.id, c) for t in package.trains for c in t.calls}
    attachments = {a.id for a in package.attachments}

    for label, ids in (
        ("driftplatser", [p.id for p in package.places]),
        ("sträckor", [s.id for s in package.sections]),
        ("delsträckor", [part.id for s in package.sections for part in s.parts]),
        ("tåg", [t.id for t in package.trains]),
        ("tågbesök", [c.id for t in package.trains for c in t.calls]),
        ("köruppdrag", [d.id for d in package.duties]),
        ("omlopp", [t.id for t in package.turns]),
        ("växlingsuppdrag", [s.id for s in package.shunting]),
        ("bilagor", [a.id for a in package.attachments]),
        ("fjärrområden", [a.id for a in package.remote_areas]),
    ):
        for dup in _duplicates(ids):
            problems.append(f"Två {label} har id {dup}.")

    def place_ref(ref: str, where: str) -> None:
        if ref not in places:
            problems.append(f"{where} pekar på en okänd driftplats: {ref}.")

    for place in package.places:
        if place.kind == PlaceKind.REMOTE:
            if place.remote_from is None and place.remote_area is None:
                problems.append(
                    f"Driftplatsen {place.id} är fjärrstyrd men saknar remote_from eller "
                    "remote_area."
                )
            elif place.remote_from == place.id:
                problems.append(f"Driftplatsen {place.id} kan inte fjärrstyra sig själv.")
        if place.remote_from is not None:
            place_ref(place.remote_from, f"Driftplatsen {place.id}")
        problems += _part_problems(place, places)
        names = [t.name for t in place.tracks]
        for dup in _duplicates([n.casefold() for n in names]):
            problems.append(f"Driftplatsen {place.id} har två spår som heter {dup}.")
        known = set(names)
        for track in place.tracks:
            goals = track.destinations
            if len(set(goals)) != len(goals) or any(
                goal == place.id or goal not in places for goal in goals
            ):
                problems.append(f"Spår {track.name} på {place.id} har ogiltiga rangeringsmål.")
        for default in place.default_tracks:
            if known and default.track not in known:
                problems.append(f"Standardspåret {default.track} finns inte på {place.id}.")
        if place.station is not None:
            station_tracks = {t.id for t in place.station.outside.tracks}
            station_exits = {e.id for e in place.station.outside.exits}
            if place.station.station_id != place.station.outside.station_id:
                problems.append(f"Stationen vid {place.id} och dess utsida har olika id.")
            for plan_name, track_id in place.station.track_map.items():
                if known and plan_name not in known:
                    problems.append(f"Spårtabellen vid {place.id} har okänt planspår {plan_name}.")
                if track_id not in station_tracks:
                    problems.append(f"Spårtabellen vid {place.id} pekar på okänt spår {track_id}.")
            for section_id, exit_id in place.station.exit_map.items():
                if section_id not in sections:
                    problems.append(
                        f"Utfartstabellen vid {place.id} har okänd sträcka {section_id}."
                    )
                if exit_id not in station_exits:
                    problems.append(f"Utfartstabellen vid {place.id} har okänd utfart {exit_id}.")

    problems += _area_problems(package, places)
    for section in package.sections:
        where = f"Sträckan {section.id}"
        place_ref(section.place_a, where)
        place_ref(section.place_b, where)
        if section.place_a == section.place_b:
            problems.append(f"{where} börjar och slutar på samma driftplats.")
        if section.parts:
            chain = [section.parts[0].from_place] + [p.to_place for p in section.parts]
            linked = all(
                a.to_place == b.from_place
                for a, b in zip(section.parts, section.parts[1:], strict=False)
            )
            if not linked or chain[0] != section.place_a or chain[-1] != section.place_b:
                problems.append(f"{where}: delsträckorna går inte i följd från a till b.")
            for ref in chain:
                place_ref(ref, f"En delsträcka i {section.id}")

    for train in package.trains:
        for call in train.calls:
            where = f"Tåg {train.number} ({train.id})"
            if call.place not in places:
                place_ref(call.place, where)
                continue
            known = {t.name for t in places[call.place].tracks}
            if call.track is not None and known and call.track not in known:
                problems.append(f"{where} har spår {call.track} som inte finns på {call.place}.")

    for duty in package.duties:
        for leg in duty.legs:
            for ref in (leg.from_call, leg.to_call):
                if ref not in calls or calls[ref][0] != leg.train:
                    problems.append(f"Köruppdraget {duty.id} pekar på ett okänt tågbesök {ref}.")
    train_ids = {t.id for t in package.trains}
    for turn in package.turns:
        for ref in turn.trains:
            if ref not in train_ids:
                problems.append(f"Omloppet {turn.id} pekar på ett okänt tåg {ref}.")
    for task in package.shunting:
        place_ref(task.place, f"Växlingsuppdraget {task.id}")
    for ref in package.display.reference_layout:
        place_ref(ref, "Kartans lägen")
    for ref in package.display.graph_order:
        place_ref(ref, "Grafens ordning")
    for page in package.display.graph_pages:
        for ref in page.places:
            place_ref(ref, f"Grafsidan {page.id}")
        if page.distances is not None and len(page.distances) != len(page.places):
            problems.append(f"Grafsidan {page.id} har inte ett avstånd per plats.")
    clock_faces = {a.id for a in package.attachments if a.kind == AttachmentKind.CLOCK_FACE}
    for face in package.clock.faces:
        if face not in attachments:
            problems.append(f"Urtavlan {face} finns inte bland bilagorna.")
        elif face not in clock_faces:
            problems.append(f"Urtavlan {face} är inte ett klockpaket.")
    for style in package.clock.styles:
        if style in {"analog", "digital"}:
            continue
        face = style.removeprefix("custom:")
        if not style.startswith("custom:") or not _FACE_ID.fullmatch(face):
            problems.append(f"Klockans stil {style} är inte analog, digital eller en egen urtavla.")
        elif face not in clock_faces:
            problems.append(f"Klockans stil {style} har ingen urtavla i paketet.")
    return problems

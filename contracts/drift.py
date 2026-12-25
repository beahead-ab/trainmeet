"""trainmeet.drift/1: Drift's API, for the dispatcher (Nu, Klienter, Logg) and the screens.

First version (Claude, draft). Transport is HTTP with JSON and an event stream (SSE), behind
the dispatcher's login (a local PIN until TrainMeet ID, step 6):

    POST /api/drift/1/start              StartMeet -> DriftEvent
    POST /api/drift/1/takeover           TakeOver -> DriftEvent
    POST /api/drift/1/clock              ClockControl -> DriftEvent
    GET  /api/drift/1/clients            list[Client]         Väntar first
    POST /api/drift/1/clients/approve    Approve -> Client    TKL and the app (H31)
    POST /api/drift/1/clients/refuse     Refuse -> Client     one driftplats said no to (TRAFIK-35)
    POST /api/drift/1/clients/revoke     Revoke -> Client
    POST /api/drift/1/clients/assign     Assign -> Client     TMBoxes: place and side
    GET  /api/drift/1/automation         AutomationStatus     who works which place (F14)
    POST /api/drift/1/automation         AutomationSettings -> AutomationStatus
    POST /api/drift/1/automation/place   AutomationPlace -> AutomationStatus  leave or take back
    GET  /api/drift/1/log?place=&train=  DriftEvent list       the event log, filtered (F27)
    GET  /api/drift/1/archives           ArchivedRun list       earlier runs for organizers
    GET  /api/drift/1/archives/{key}     ArchivedLog            read only, including refusals
    GET  /api/drift/1/events             DriftEvent stream    live, for Nu and Logg
    POST /api/drift/1/day                NewDay -> DriftEvent           Starta ny dag (F7)
    POST /api/drift/1/day/settings       DaySettings -> DayStatus
    GET  /api/drift/1/phones             list[PlacePhone]               the game numbers (H30)
    POST /api/drift/1/phones             PlacePhone -> list[PlacePhone]
    POST /api/drift/1/changes            MakeChange -> DriftEvent       driftändringar (DRIFT-41)
    POST /api/drift/1/changes/{id}/force -> DriftEvent                  tvinga igenom (H38)
    POST /api/drift/1/changes/{id}/drop  -> DriftEvent                  släpp
    GET  /api/drift/1/package            MeetPackage                    the version with them on
    GET  /api/drift/1/switch/{version}   SwitchPreview                  what a switch would do
    POST /api/drift/1/switch             SwitchRequest -> DriftEvent    versionsbyte (DRIFT-29)
    POST /api/drift/1/switch/force       SwitchCheck -> DriftEvent      tvinga igenom (H38)
    POST /api/drift/1/switch/call-off    SwitchCheck -> DriftEvent      avbryt bytet
    POST /api/drift/1/unlock             -> DriftEvent                  lås upp (DRIFT-47)

The drivers' API, under /api/drift/1/drivers, is described in contracts/driver.py
(trainmeet.driver/1). What a driver does is a Drift event here: service.claimed,
service.released, driver.checked_in, driver.message, driver.arrived and the game's
driver.settings (LOK-07). A service run after the paper (efter pappret, LOK-13, LOK-29) is
paper.created when the driver's photos are read, and paper.approved or paper.rejected when
Trafikledningen has decided; approved, it is an extra train with the paper's calls.

For clock, day, day/settings, changes (including drop/force), unlock, takeover, phones and
automation (including /place), send the public run_key from Nu in X-TrainMeet-Run (H82).
A different run gives 412 after authorisation. Reread Nu and show the new run before a
fresh choice. Do not retry the old request.
Clients from before H82 may omit the header.

Fjärrstyrning (#36, TKL89): every place has an operating form (driftform, FR5), and every
handover, route asked for and answered, local area and automat is a Drift event with who did it
(FR37): place.offered, place.offer_answered, place.remote, place.taken_back (also from afar),
place.left (also when Trafikledningen takes over), route.requested, route.answered,
route.cancelled, route.released, route.state, local_release.* and automat.set.
AutomationPlace gets remote beside leave and take_back: Trafikledningen gives a station to the one
who is to remote-control it, without an offer (FR9).

Still to come, each in the step that builds it: takeover (steps 4–5), screen data for
Banöversikt and Tågdiagram.

Every drift event is kept in order with the leader's epoch. The events are what a restart
reads back and what the Pi sends to the cloud; there is no separate audit log.
"""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum
from typing import Annotated, Final, Literal

from pydantic import Field, model_validator

from contracts.common import BoxLanguage, Contract, Id, Text, TimeOfDay, Weekday
from contracts.meet import Call, ClearanceMode, TrackKind
from contracts.reasons import Reason
from contracts.station import (
    ApprovalStatus,
    CallCorrection,
    Clearance,
    ClearanceStatus,
    ClientKind,
    ClientPlace,
    Clock,
    DriverMessageKind,
    ExitQuestion,
    ExitSignalAspect,
    MeetContext,
    RouteBy,
    RouteState,
    TrackAnswer,
    TrackQuestion,
)
from contracts.station import PlaceMode as PlaceMode  # Drift's operating form, kept here (FR5)
from contracts.station_outside import StationOutside
from contracts.terminal import DisplaySize

PROTOCOL: Final = "trainmeet.drift/1"


class StartMeet(Contract):
    meet: Id = Field(
        default="provbanan", description="Träffen som körs: Provbanan eller en träff i Planering."
    )
    version: int = Field(ge=1, description="Versionen av träffpaketet som körs.")
    game_day: int = Field(default=1, ge=1, description="Speldygnet, Dag 1…N.")
    traffic_day: Weekday | None = Field(
        default=None, description="Trafikdagen; tomt betyder paketets förval (F8)."
    )
    expected_run: str | None = Field(
        default=None,
        pattern=r"^[0-9a-f]{64}$",
        description="Körningen i Nu när valet gjordes (run_key). Tomt startar bara "
        "om inget körs. Gäller Hubben, inte den egna Provbanan (H82).",
    )


class ClockAction(StrEnum):
    START = "start"
    STOP = "stop"
    SPEED = "speed"
    JUMP = "jump"  # tidshopp: closes open cases, sets trains by the timetable (H37)
    UNDO_JUMP = "undo_jump"


class ClockControl(Contract):
    action: ClockAction
    speed: float | None = Field(default=None, gt=0, le=60)
    time: TimeOfDay | None = None
    game_day: int | None = Field(default=None, ge=1)
    jump: int | None = Field(
        default=None,
        ge=1,
        description="Tidshoppet att ångra, som Nu visade det; tomt betyder det senaste.",
    )

    @model_validator(mode="after")
    def _check(self) -> ClockControl:
        if self.action == ClockAction.SPEED and self.speed is None:
            raise ValueError("Hastigheten saknas.")
        if self.action == ClockAction.JUMP and self.time is None:
            raise ValueError("Tiden att hoppa till saknas.")
        return self


class DayChangeMode(StrEnum):
    MANUAL = "manual"  # förval: Trafikledningen startar nästa dag (Starta ny dag)
    AUTOMATIC = "automatic"


class DaySettings(Contract):
    """Dygnsskiftet (F7): by hand by default, automatic as a choice. The next game day starts
    an hour before its first train, never before midnight, unless a time is set here."""

    mode: DayChangeMode = DayChangeMode.MANUAL
    time: TimeOfDay | None = Field(
        default=None,
        description="Fast tid för dygnsskiftet; tomt betyder en timme före första tåget.",
    )


class NewDay(Contract):
    """Starta ny dag: the next game day, with the clock at the time given, or else the one Nu
    suggests: where the clock is after midnight, before midnight the time of the day change."""

    time: TimeOfDay | None = None


class PlacePhone(Contract):
    """A place's telephone number during the meet (H30, TRAFIK-06): the meet's game number,
    not personal data. Empty takes it away. TKL and the app read it in their phone list."""

    place: Id
    phone: Text | None = Field(default=None, max_length=24, description="Träffens leknummer.")


# --- Driftändringar (DRIFT-41, TRAFIK-02, H3, H12, H43): ten kinds. Each applies at once, on top
# of the version that runs, and becomes a proposal for the next version (4.4). Against a train
# that is out, or has an open clearance, it waits until the train is in, unless Trafikledningen
# forces it through with a warning (H38).


class CallTime(Contract):
    call: Id
    arrival: TimeOfDay | None = None
    departure: TimeOfDay | None = None


class CancelTrain(Contract):
    """Ställ in tåg: the train does not run."""

    kind: Literal["cancel"] = "cancel"
    train: Id


class ExtraCall(Contract):
    """Ett tågbesök i ett tåg efter pappret, som det står på pappret (LOK-13). En tid som inte
    gick att läsa är tom."""

    place: Id
    arrival: TimeOfDay | None = None
    departure: TimeOfDay | None = None
    track: Text | None = None
    stops: bool = True
    note: Text | None = None


class ExtraTrain(Contract):
    """Extratåg (H12): a copy of a train with a new number and time, or from–to with a
    departure time, where Drift fills in the places between. A service run after the paper
    becomes one when Trafikledningen approves it (LOK-13): with the paper's own calls, and the
    paper it came from, which marks it Efter pappret wherever it shows."""

    kind: Literal["extra"] = "extra"
    number: Text
    departure: TimeOfDay = Field(description="Avgången från första driftplatsen.")
    copy_of: Id | None = Field(default=None, description="Tåget som kopieras.")
    from_place: Id | None = None
    to_place: Id | None = None
    days: list[Weekday] | None = Field(
        default=None, description="Trafikdagarna; tomt betyder kopians dagar, eller alla."
    )
    calls: list[ExtraCall] = Field(
        default_factory=list,
        max_length=200,
        description="Tågbesöken som de står på pappret, för ett tåg efter pappret (LOK-13). "
        "Drift fyller då inte i något; departure är den första tiden.",
    )
    paper: Id | None = Field(
        default=None,
        description="Tjänsten efter pappret som tåget kommer från: märkt Efter pappret (LOK-13).",
    )

    @model_validator(mode="after")
    def _check(self) -> ExtraTrain:
        if self.calls:
            if self.copy_of is not None or self.from_place is not None or self.to_place:
                raise ValueError("Ett tåg efter pappret har sina egna tågbesök.")
            if len(self.calls) < 2:
                raise ValueError("Ett tåg behöver minst två tågbesök.")
            return self
        if (self.copy_of is None) == (self.from_place is None or self.to_place is None):
            raise ValueError("Ange tåget att kopiera, eller från och till.")
        if self.from_place is not None and self.from_place == self.to_place:
            raise ValueError("Från och till är samma driftplats.")
        return self


class ChangeTimes(Contract):
    """Ändrade tider (tåg och möten): the whole train, or from a call on, moved some minutes;
    or new times for some calls."""

    kind: Literal["times"] = "times"
    train: Id
    minutes: int = Field(default=0, ge=-720, le=720, description="Minuter senare, eller tidigare.")
    from_call: Id | None = Field(
        default=None, description="Flytta från avgången här; tomt betyder hela tåget."
    )
    calls: list[CallTime] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def _check(self) -> ChangeTimes:
        if not self.minutes and not self.calls:
            raise ValueError("Ange minuter eller nya tider.")
        return self


class ChangePlace(Contract):
    """Ändrade driftplatser och sträckor: a section closed or opened, or its clearance mode;
    or a place unmanned, left to the automation, or manned again."""

    kind: Literal["place"] = "place"
    section: Id | None = None
    closed: bool | None = None
    clearance_mode: ClearanceMode | None = None
    place: Id | None = None
    place_kind: Literal["manned", "unmanned"] | None = None

    @model_validator(mode="after")
    def _check(self) -> ChangePlace:
        on_section = self.closed is not None or self.clearance_mode is not None
        if self.section is not None and on_section and self.place is None:
            return self
        if self.place is not None and self.place_kind is not None and self.section is None:
            return self
        raise ValueError("Ange en sträcka och vad som ändras, eller en driftplats och dess typ.")


class ChangeTrack(Contract):
    """Ändrat planerat spår: another track for a call."""

    kind: Literal["track"] = "track"
    call: Id
    track: Text


class ChangeSectionTracks(Contract):
    """Enkel eller dubbel sträcka."""

    kind: Literal["tracks"] = "tracks"
    section: Id
    tracks: TrackKind


class ChangeDays(Contract):
    """Ändrade trafikdagar för ett tåg."""

    kind: Literal["days"] = "days"
    train: Id
    days: list[Weekday] = Field(min_length=1)


class ChangeNumber(Contract):
    """Byte av tågnummer: the same train, a new number."""

    kind: Literal["number"] = "number"
    train: Id
    number: Text


class NoStop(Contract):
    """Ej uppehåll: the train passes the place without stopping (genomfart), or stops again."""

    kind: Literal["no_stop"] = "no_stop"
    call: Id
    stops: bool = False


class TrainNote(Contract):
    """Anmärkning: text that follows the train, or one of its calls. Empty takes it away."""

    kind: Literal["note"] = "note"
    train: Id
    call: Id | None = None
    text: Text | None = None


DriftChange = Annotated[
    CancelTrain
    | ExtraTrain
    | ChangeTimes
    | ChangePlace
    | ChangeTrack
    | ChangeSectionTracks
    | ChangeDays
    | ChangeNumber
    | NoStop
    | TrainNote,
    Field(discriminator="kind"),
]


class MakeChange(Contract):
    """Ny driftändring from Nu (TRAFIK-02)."""

    change: DriftChange
    force: bool = Field(
        default=False,
        description="Tvinga igenom mot ett tåg som är ute eller har öppen klarering (H38).",
    )


class ChangeStatus(StrEnum):
    APPLIED = "applied"  # gäller
    WAITING = "waiting"  # väntar tills tåget är framme (H38)
    DROPPED = "dropped"  # släppt


class ProposalStatus(StrEnum):
    """Planering's answer to a driftändring (4.4, PLAN-03)."""

    WAITING = "waiting"  # väntar i Planering
    TAKEN = "taken"  # tagen med i utkastet till nästa version
    REJECTED = "rejected"  # avslagen
    WITHDRAWN = "withdrawn"  # släppt i Drift innan Planering svarat


class ChangeNames(Contract):
    """What the places were called when the dispatcher made the change (#722).
    For display only. Commands always use the ids in DriftChange."""

    place: Text | None = Field(default_factory=lambda: None, exclude_if=lambda value: value is None)
    section: str | None = Field(
        default_factory=lambda: None,
        min_length=3,
        max_length=1001,
        exclude_if=lambda value: value is None,
        description="Signaturerna i sträckans ordning, till exempel Nby–Ån.",
    )
    origin: Text | None = Field(
        default_factory=lambda: None, exclude_if=lambda value: value is None
    )
    destination: Text | None = Field(
        default_factory=lambda: None, exclude_if=lambda value: value is None
    )


class ChangeNow(Contract):
    """A Drift change as Nu lists it, with what it waits for."""

    change_id: Id
    change: DriftChange
    status: ChangeStatus
    forced: bool = False
    train_number: Text | None = Field(default=None, description="Tågets nummer då.")
    copied_number: Text | None = Field(
        default_factory=lambda: None, exclude_if=lambda value: value is None
    )
    names: ChangeNames | None = Field(
        default_factory=lambda: None, exclude_if=lambda value: value is None
    )
    made: TimeOfDay = Field(description="Modelltiden när ändringen gjordes.")
    proposal: ProposalStatus | None = Field(
        default=None, description="Svaret från Planering; tomt för Provbanan."
    )
    waiting_for: list[Text] = Field(
        default_factory=list, description="Tågnumren som är ute och som ändringen väntar på."
    )


# --- Versionsbyte (TRAFIK-03, DRIFT-29, H2, H4, H38, H66) -------------------------------------


class SwitchVersion(Contract):
    """Byt till en ny version under träffen: the clock, where the trains stand and the open
    clearances go with it. Each driftändring is kept unless let go; one the planner took into
    the new version falls away (H4, H66)."""

    version: int = Field(ge=1)
    drop: list[Id] = Field(default_factory=list, description="Driftändringarna som släpps.")
    force: bool = Field(
        default=False,
        description="Tvinga igenom fast ett tåg som ändras är ute eller har öppen klarering (H38).",
    )


class SwitchCheck(Contract):
    """Förutsättningarna som Trafikledningen har sett före sitt beslut (H38)."""

    revision: Id
    version: int = Field(ge=1)
    waits_for: list[Text]


class SwitchRequest(SwitchVersion, SwitchCheck):
    """Byt endast från samma körning och med samma underlag som i förhandsvisningen."""


class SwitchChange(Contract):
    change_id: Id
    included: bool = Field(description="Planeraren har tagit med den i den nya versionen.")


class SwitchPreview(Contract):
    """What a switch to a version would do, before it is made."""

    revision: Id

    version: int = Field(ge=1)
    changes: list[SwitchChange] = Field(default_factory=list)
    drop: list[Id] = Field(
        default_factory=list, description="Valen Släpp som förhandsvisningen räknades med."
    )
    cannot_keep: dict[Id, Text] = Field(
        default_factory=dict,
        description="Driftändringarna som inte kan behållas med dessa val och skälet för varje.",
    )
    waits_for: list[Text] = Field(
        default_factory=list,
        description="Tåg som får ändringar i versionen och är ute eller har öppen klarering.",
    )


class Approve(Contract):
    """Trafikledningen godkänner en TKL eller appen för driftplatser (H31). Godkännandet gäller
    per driftplats (TRAFIK-35): en klient som redan är godkänd behåller sin nyckel och får
    driftplatserna till de den har. Annars ger godkännandet en ny nyckel."""

    client_id: Id
    places: list[Id] = Field(min_length=1)


class Refuse(Contract):
    """Trafikledningen nekar en klient driftplatser den vill köra, var och en för sig
    (TRAFIK-35). En nekad del stoppar inte stationen: de andra driftplatserna står kvar. En
    godkänd driftplats som nekas tas från klienten; har den inga kvar slutar nyckeln gälla."""

    client_id: Id
    places: list[Id] = Field(min_length=1)


class Revoke(Contract):
    client_id: Id


class CoupleExit(Contract):
    """Trafikledningen svarar i Klienter på Hubbens fråga om en utfart (TRAFIK-05)."""

    client_id: Id
    section: Id
    exit: Id


class CoupleTrack(Contract):
    """Trafikledningen kopplar ett spår åt en godkänd TKL i Klienter (TRAFIK-05)."""

    client_id: Id
    place: Id
    answer: TrackAnswer


class Assign(Contract):
    """A TMBox gets a place and a side, as before. One box may run several places (H44).
    The language is the box's own; left out, the box keeps the one it has."""

    client_id: Id
    places: list[Id] = Field(min_length=1)
    side: Literal["both", "left", "right"] = "both"
    language: BoxLanguage | None = None


class Client(Contract):
    client_id: Id
    name: Text
    contact_seconds: int | None = Field(
        default_factory=lambda: None,
        ge=0,
        description="Verkliga sekunder sedan kontakt. Saknas tills klienten hörts efter omstart.",
    )
    in_contact: bool | None = Field(
        default_factory=lambda: None,
        description="Kontakt inom Driftens närvarogräns. Skilt från godkännande och bemanning.",
    )
    kind: Literal["tkl", "tmbox_app", "dispatch", "remote", "tmbox_web", "tmbox", "screen"]
    status: ApprovalStatus
    places: list[Id] = Field(default_factory=list)
    side: Literal["both", "left", "right"] = "both"
    language: BoxLanguage | None = Field(default=None, description="Bara för TMBoxar.")
    display: DisplaySize | None = Field(default=None, description="Bara för TMBoxar.")
    view: Text | None = Field(default=None, description="Bara för skärmar: vyn den visar.")
    station_id: Id | None = Field(default=None, description="Bara för TKL: stationens id.")
    questions: list[ExitQuestion] = Field(
        default_factory=list, description="Hubbens frågor om stationens utfarter (H26)."
    )
    track_questions: list[TrackQuestion] = Field(
        default_factory=list, description="Spårnamn att svara på i Klienter (H27)."
    )
    wanted: list[ClientPlace] = Field(
        default_factory=list,
        description="Bara för TKL och appen: driftplatserna klienten vill köra eller är godkänd "
        "för, var och en med sitt svar (TRAFIK-35).",
    )
    controls: list[Id] = Field(
        default_factory=list,
        description="Driftplatserna klienten fjärrstyr just nu (FR4): ett fjärrställverk, eller "
        "en TKL som fjärrstyr en granne (FR3).",
    )


class EventKind(StrEnum):
    MEET_STARTED = "meet.started"
    LEADER_TAKEN = "leader.taken"
    CLOCK_STARTED = "clock.started"
    CLOCK_STOPPED = "clock.stopped"
    CLOCK_SPEED = "clock.speed"
    TIME_JUMP = "clock.jump"
    TIME_JUMP_UNDONE = "clock.jump_undone"
    DAY_CHANGED = "day.changed"
    DAY_SETTINGS = "day.settings"
    CLIENT_APPROVED = "client.approved"
    CLIENT_REVOKED = "client.revoked"
    CLIENT_ASSIGNED = "client.assigned"
    CLEARANCE_REQUESTED = "clearance.requested"
    CLEARANCE_ANSWERED = "clearance.answered"
    CLEARANCE_CANCELLED = "clearance.cancelled"
    CLEARANCE_REMINDED = "clearance.reminded"
    CLEARANCE_INVALIDATED = "clearance.invalidated"  # spårbyte på avgångsbesöket
    TRAIN_DEPARTED = "train.departed"
    TRAIN_ARRIVED = "train.arrived"
    TRAIN_MOVED_HERE = "train.moved_here"  # FLYTTA HIT: a train nobody sent
    TRAIN_TRACK_CHANGED = "train.track_changed"
    TRAIN_SET_ASIDE = "train.set_aside"  # undanställning (H41)
    TRAIN_POSITIONED = "train.positioned"  # TKL: tåget uppställt
    TRAIN_CREW_READY = "train.crew_ready"  # TKL: föraren på plats; REDO räknas fram
    LINE_AVAILABLE = "line.available"
    LINE_ACKNOWLEDGED = "line.acknowledged"
    SECTION_OCCUPANCY = "section.occupancy"
    EXIT_SIGNAL = "signal.exit"
    # Automatiken (F14): who works a place, and the dispatcher's settings for it.
    PLACE_MANNED = "place.manned"  # the first box or TKL that works the place
    PLACE_LEFT = "place.left"  # lämnad till automatiken
    PLACE_TAKEN_BACK = "place.taken_back"  # tagen tillbaka från automatiken
    AUTOMATION_SET = "automation.set"
    STATION_PROPOSED = "station.proposed"  # en godkänd utsida till Planering (H28)
    STATION_TRACK_LINKED = "station.track_linked"  # spårets id i stationen (H27)
    PLACE_PHONE = "place.phone"  # telefonnumret under träffen (H30)
    # Påbörjat och klart (DRIFT-47), and the version switch (DRIFT-29): made, or waiting for
    # the trains that are out, or called off.
    TRANSITION_BEGUN = "transition.begun"
    TRANSITION_DONE = "transition.done"
    VERSION_SWITCHED = "version.switched"
    VERSION_WAITING = "version.waiting"
    VERSION_CALLED_OFF = "version.called_off"
    # Driftändringar (DRIFT-41): made, applied when the train is in, and let go.
    CHANGE_MADE = "change.made"
    CHANGE_APPLIED = "change.applied"
    CHANGE_DROPPED = "change.dropped"
    # Lokföraren (LOK-07): which service a driver runs, the check-ins, the messages, Framme and
    # what the game lets the drivers see. The driver is an id; the name stays out of the events.
    SERVICE_CLAIMED = "service.claimed"
    SERVICE_RELEASED = "service.released"
    SERVICE_ALARM_CLEARED = "service.alarm_cleared"
    DRIVER_CHECKED_IN = "driver.checked_in"
    DRIVER_MESSAGE = "driver.message"
    DRIVER_ARRIVED = "driver.arrived"  # Framme
    DRIVER_SETTINGS = "driver.settings"
    # Efter pappret (LOK-13, LOK-29): the driver's photos read as a service missing from the
    # plan, and Trafikledningen's yes or no. Until yes, no station sees it.
    PAPER_CREATED = "paper.created"
    PAPER_APPROVED = "paper.approved"
    PAPER_REJECTED = "paper.rejected"
    # Fjärrstyrning (#36, FR37): every handover, route, local area and automat, with who did it.
    PLACE_OFFERED = "place.offered"  # stationen lämnar över
    PLACE_OFFER_ANSWERED = "place.offer_answered"  # tog emot, avböjde, gick ut eller togs tillbaka
    PLACE_REMOTE = "place.remote"  # trafikledningen gav stationen till den som ska fjärrstyra
    ROUTE_REQUESTED = "route.requested"
    ROUTE_ANSWERED = "route.answered"  # låst eller nej, också när stationen inte svarade
    ROUTE_CANCELLED = "route.cancelled"
    ROUTE_RELEASED = "route.released"
    ROUTE_STATE = "route.state"  # stationens läge i översiktsnivå, som Hubben sparar (FR15)
    LOCAL_RELEASE_REQUESTED = "local_release.requested"
    LOCAL_RELEASE_ANSWERED = "local_release.answered"
    LOCAL_RELEASE_ENDED = "local_release.ended"
    AUTOMAT_SET = "automat.set"
    # The parts when the station is remote-controlled (#36 del d, FR37, FR50, FR51): a part's
    # request forwarded by the station, the controller's answer, and the ready list changed.
    PART_REQUESTED = "part.requested"
    PART_ANSWERED = "part.answered"
    PART_RINGING = "part.ringing"  # en del ringer den som fjärrstyr (TKL98)
    PART_RING_ANSWERED = "part.ring_answered"
    READY_MOVED = "ready.moved"
    READY_SENT = "ready.sent"


class ActorKind(StrEnum):
    CLIENT = "client"
    DISPATCHER = "dispatcher"
    AUTOMATION = "automation"
    SYSTEM = "system"
    DRIVER = "driver"  # Lokföraren, with the driver's id
    LOCO_LEAD = "loco_lead"  # lokledaren, who hands out services and runs no traffic (LOK-30)


class Actor(Contract):
    kind: ActorKind
    id: Id | None = None


class MeetStarted(Contract):
    traffic_day: Weekday
    speed: float = Field(gt=0, le=60)
    game_day: int = Field(default=1, ge=1)


class ClockChanged(Contract):
    seconds: float = Field(ge=0)
    speed: float = Field(gt=0, le=60)


class LeaderTaken(Contract):
    """Ta över i molnet (H8, H9, TRAFIK-08): the hub that followed leads from here, with an epoch
    one higher. The clock stands until the dispatcher starts it."""

    hub_name: Text
    epoch: int = Field(ge=1)


class TakeOver(Contract):
    """Ta över: the dispatcher writes the meet's name, so it is never done by mistake."""

    confirm: Text = Field(max_length=200)
    heard: datetime | None = Field(
        default=None, description="Senaste kontakten enligt Nu när trafikledaren valde att ta över."
    )


class TimeJumped(Contract):
    """Tidshopp (H37, F6, DRIFT-32): the open cases are closed and every train is placed where
    the timetable has it at the new time (DRIFT-43). Nothing is deleted, so it can be undone."""

    before: float = Field(ge=0, description="Klockan före hoppet, sekunder in på speldygnet.")
    seconds: float = Field(ge=0, description="Klockan efter hoppet.")
    closed: list[Id] = Field(default_factory=list, description="Klareringarna som stängdes.")


class TimeJumpUndone(Contract):
    """Ångra (F6): everything is as it was before the jump, and the clock shows the time it
    showed then. The events in between stay in the log."""

    jump: int = Field(ge=1, description="Tidshoppets eller den nya dagens händelsenummer.")
    seconds: float = Field(ge=0, description="Klockan efter ångrandet, som före hoppet.")
    kind: Literal["time", "day"] = Field(default="time", description="Tidshopp eller ny dag.")


class DayChanged(Contract):
    """Dygnsskiftet (F7, DRIFT-45): the next game day with its traffic day. The open cases are
    closed and every train stands where the timetable has it just before the day's first
    departure (DRIFT-43). Yesterday's events stay; it can be undone as a time jump (F6)."""

    game_day: int = Field(ge=1, description="Det nya speldygnet.")
    traffic_day: Weekday = Field(description="Det nya speldygnets trafikdag.")
    before: float = Field(ge=0, description="Klockan före, sekunder in på förra speldygnet.")
    seconds: float = Field(ge=0, description="Klockan efter, sekunder in på det nya speldygnet.")
    placed: float = Field(ge=0, description="Tiden tågen ställdes efter.")
    closed: list[Id] = Field(default_factory=list, description="Klareringarna som stängdes.")
    automatic: bool = Field(default=False, description="Skiftet kom av sig själv, inte från Nu.")


class StationProposed(Contract):
    """Stationens utsida när trafikledningen godkände anslutningen (H28)."""

    place_name: Text
    place_code: Text
    outside: StationOutside


class StationTrackLinked(Contract):
    """Den koppling som gäller i träffen. Namnet i planen är oförändrat."""

    station_id: Id
    track: Text
    track_id: Id


class PhoneChanged(Contract):
    """A place's game number changed during the meet (H30); the event names the place."""

    phone: Text | None = Field(default=None, max_length=24)


class Transition(Contract):
    """Påbörjat och klart (DRIFT-47): a version switch, a time jump, Ångra and a new day are
    written between two events. Drift that starts with one begun and not done is locked and
    says so, until Trafikledningen unlocks it."""

    kind: Literal["version", "jump", "undo", "day"]
    unlocked: bool = Field(default=False, description="Klart för att trafikledningen låste upp.")


class VersionSwitch(Contract):
    """Drift goes over to another version of the meet (DRIFT-29). The driftändringar dropped
    and those the planner took into the version fall away; the rest stay on top."""

    version: int = Field(ge=1)
    drop: list[Id] = Field(default_factory=list)
    included: list[Id] = Field(default_factory=list)
    forced: bool = False
    small: bool = Field(
        default=False,
        description="Små rättelser, tagna direkt: tider och spår för tåg som inte gått (F5).",
    )
    corrections: list[CallCorrection] = Field(
        default_factory=list, description="Tågbesöken före och efter en automatisk rättelse (F5)."
    )


class ChangeMade(Contract):
    """A Drift change made from Nu (DRIFT-41). It applies at once, or waits for the trains it
    touches to be in (H38)."""

    change_id: Id
    change: DriftChange
    waiting: bool = False
    forced: bool = False
    train_number: Text | None = Field(
        default=None, description="Tågets nummer när ändringen gjordes, för Logg."
    )
    copied_number: Text | None = Field(
        default=None, description="Numret på det kopierade tåget när extratåget skapades."
    )
    names: ChangeNames | None = Field(
        default_factory=lambda: None, exclude_if=lambda value: value is None
    )


class NumberAtEvent(Contract):
    """When no leg is involved, keep the train's number before the event is applied."""

    train_number: Text | None = Field(
        default_factory=lambda: None, exclude_if=lambda value: value is None
    )


class ChangeRef(NumberAtEvent):
    """A waiting change that now applies, or a change let go."""

    change_id: Id
    forced: bool = Field(default=False, description="Tvingad igenom medan tåget var ute (H38).")


class LogLeg(Contract):
    """Names at the time of a movement. Later plan versions can reuse both IDs and numbers."""

    train_number: Text
    from_place: Id
    to_place: Id
    departure: Text
    arrival: Text
    section: Id
    label: str | None = None
    ends_here: bool


class ClearanceRef(Contract):
    clearance_id: Id
    leg_at_event: LogLeg | None = None


class ClearanceRequested(ClearanceRef):
    section: Id
    to_place: Id


class ClearanceAnswered(ClearanceRef):
    approved: bool
    forward: bool = Field(
        default=False,
        description="Flyttat fram: ett steg glömdes, och Drift gjorde det i samma händelse.",
    )


class ClearanceReminded(ClearanceRef):
    """A request still unanswered (H39): after 3 minutes and then every 3 minutes, real time."""

    count: int = Field(ge=1, description="Vilken påminnelse i ordningen, från 1.")
    interval_seconds: int | None = Field(
        default=None, ge=0, description="Hela verkliga sekunder i just detta påminnelseintervall."
    )


class TrainArrived(ClearanceRef):
    """The train is in. Without a track it came in on the planned one (old Server 4.9.0)."""

    track: Text | None = Field(default=None, description="Spåret tåget kom in på.")
    forward: bool = Field(
        default=False,
        description="Flyttat fram: ett steg glömdes, och Drift gjorde det i samma händelse.",
    )


class TrainMovedHere(Contract):
    """FLYTTA HIT: a train nobody sent is placed here, so the game goes on (issue #115)."""

    track: Text | None = None
    leg_at_event: LogLeg | None = None


class TrainSetAside(Contract):
    """Ställ undan: a train that ended here is put away, and its track is free."""

    track: Text | None = None
    leg_at_event: LogLeg | None = None


class TrackChanged(NumberAtEvent):
    """The call's track now. A train standing there moves with it."""

    track: Text
    leg_at_event: LogLeg | None = None
    # A visit without a section still has a train number and a station.
    place_name: Text | None = None


class FlagSet(Contract):
    """Uppställt or föraren på plats, set or taken back. REDO is both, never set itself."""

    value: bool
    leg_at_event: LogLeg | None = None


class LineAvailableSent(Contract):
    """Ledig linje: a message to the other end, never a request (old Server v2)."""

    message_id: Id
    section: Id
    to_place: Id


class LineAcknowledged(Contract):
    message_id: Id


class ExitSignalSet(Contract):
    """Utfartssignalens besked från TKL (signal.exit, DRIFT-10, STV-10), from a station at any
    level: the event names the place, and Drift keeps the latest per place and exit, for
    Lokföraren's körplan and the neighbour (LOK-08). Only section.occupancy waits for level 3."""

    exit: Id
    section: Id
    aspect: ExitSignalAspect
    call: Id | None = None


class SectionOccupied(Contract):
    """Beläggningen från detekteringen (section.occupancy, DRIFT-10): from a station that
    connected at level 3, about a section from its place. The event names the place; Drift keeps
    the latest per section and place, and the section is occupied while any of them says so. It
    stops direct clearance and the automation on the section, and never frees anything by itself
    (DRIFT-16)."""

    section: Id
    occupied: bool
    parts: dict[Id, bool] = Field(default_factory=dict)


# --- Lokföraren (LOK-01–LOK-41): what Drift owns of the drivers -------------------------------


class ServiceKind(StrEnum):
    DUTY = "duty"  # köruppdrag ur paketet
    TRAIN = "train"  # ett tåg, på en träff utan köruppdrag (LOK-17, LOK-31)
    PAPER = "paper"  # efter pappret: tjänsten saknas i planen (LOK-13, LOK-29)


class ServiceRef(Contract):
    """En tjänst: ett köruppdrag ur träffpaketet, eller ett tåg med körplan ur tidtabellen."""

    kind: ServiceKind
    id: Id


ClaimedBy = Literal["driver", "dispatcher", "loco_lead"]


class ServiceClaimed(NumberAtEvent):
    """En förare har tjänsten: tog den själv, eller fick den av trafikledningen eller
    lokledaren (LOK-18, LOK-30). En tjänst har en förare i taget (LOK-40)."""

    driver: Id
    service: ServiceRef
    by: ClaimedBy = "driver"


class ServiceReleased(NumberAtEvent):
    """Tjänsten är släppt och ledig för nästa (LOK-25). Släppt på linjen står tåget utan
    förare, och trafikledningen får ett larm direkt (LOK-35)."""

    driver: Id
    service: ServiceRef
    by: ClaimedBy = "driver"
    on_line: bool = Field(default=False, description="Tåget var ute på linjen.")
    section: Id | None = Field(default=None, description="Sträckan tåget var på.")
    from_place: Id | None = None
    to_place: Id | None = None
    done: bool = Field(default=False, description="Framme vid tjänstens slut.")


class AlarmCleared(NumberAtEvent):
    """Trafikledningen har tagit hand om tåget utan förare."""

    service: ServiceRef


class DriverCheckedIn(NumberAtEvent):
    """Förarens egen incheckning på en driftplats (LOK-22). Den styr ingenting; den visas bredvid
    tågets läge enligt Drift. Platsen och tåget står i händelsen."""

    driver: Id
    service: ServiceRef | None = None
    track: Text | None = None


class DriverMessageSent(NumberAtEvent):
    """Ett färdigt meddelande till trafikledningen (LOK-23, DRIFT-38). Tåget står i händelsen."""

    driver: Id
    kind: DriverMessageKind
    service: ServiceRef | None = None


class DriverArrived(NumberAtEvent):
    """Framme (LOK-11, LOK-39): föraren säger att tåget är framme vid tågbesöket i händelsen.
    Det räknas som ankomst bara när trafikspelet valt det och driftplatsen är obemannad."""

    driver: Id
    service: ServiceRef
    counted: bool = Field(default=False, description="Räknades som tågets ankomst.")


class DriverSettings(Contract):
    """Vad förarna får se och göra i trafikspelet (LOK-20, LOK-21, LOK-39). Allt är av som
    förval, och bara trafikledningen ändrar det."""

    reality: bool = Field(
        default=False,
        description="Förarna ser verkligheten: var tåget är enligt stationerna, förseningen och "
        "sena mötande tåg.",
    )
    clearances: bool = Field(
        default=False,
        description="Förarna ser tågklareringens besked: sträckan klar, spåret och att "
        "stationen väntar.",
    )
    arrival: bool = Field(
        default=False,
        description="Framme kan räknas vid obemannade driftplatser och på fjärrstyrda spår "
        "utan detektering (LOK-39, FR52).",
    )


# --- Efter pappret (LOK-13, LOK-29, LF16, LF22) ------------------------------------------------


class PaperStatus(StrEnum):
    """Var en tjänst efter pappret står."""

    WAITING = "waiting"  # väntar på trafikledningen; ingen station ser den
    APPROVED = "approved"  # godkänd: ett tåg i Drift, märkt Efter pappret
    REJECTED = "rejected"  # avslagen, med skälet till föraren
    WITHDRAWN = "withdrawn"  # släppt innan beslutet, till exempel för en tjänst i planen


class PaperPayer(StrEnum):
    """Vem som stod för AI-läsningen (LOK-33)."""

    MEET = "meet"  # träffens tokens: klubbens, annars personens som valde det i Förarna
    DRIVER = "driver"  # förarens egna, inloggad med TrainMeet ID
    HUB = "hub"  # hubbens egen AI, utan tokens


class PaperEnd(Contract):
    """Där tjänsten startar eller slutar, som det står på papprets framsida."""

    time: TimeOfDay | None = Field(default=None, description="Tom när den inte gick att läsa.")
    place: Id | None = Field(
        default=None, description="Driftplatsen i träffen; tom när namnet inte finns där."
    )
    place_name: Text | None = Field(default=None, description="Platsen som den står på pappret.")
    unreadable: bool = Field(default=False, description="Något stod där men gick inte att läsa.")


class PaperRow(Contract):
    """En rad i papprets tidtabell, som AI:n läste den. AI föreslår bara: en tid som inte gick
    att läsa är tom och raden märkt, aldrig gissad (LOK-29)."""

    place: Id | None = Field(
        default=None, description="Driftplatsen i träffen; tom när namnet inte finns där."
    )
    place_name: Text = Field(description="Platsen som den står på pappret.")
    arrival: TimeOfDay | None = None
    departure: TimeOfDay | None = None
    track: Text | None = None
    stops: bool = Field(default=True, description="Falskt när det står Ej uppehåll.")
    note: Text | None = None
    unreadable: bool = Field(
        default=False, description="En tid stod på raden men gick inte att läsa."
    )


class PaperReading(Contract):
    """Det AI:n läste på förarens foton av köruppdraget (LOK-29): numret, starten, slutet och
    bolaget som de står på framsidan, tåget och tidtabellen."""

    number: Text | None = Field(default=None, description="Tjänstens nummer på pappret.")
    train_number: Text | None = Field(default=None, description="Tågnumret på pappret.")
    operator: Text | None = None
    start: PaperEnd = Field(default_factory=PaperEnd)
    end: PaperEnd = Field(default_factory=PaperEnd)
    rows: list[PaperRow] = Field(default_factory=list, max_length=200)


class PaperCreated(Contract):
    """Föraren kör efter pappret (LOK-29): tjänsten saknas i planen, och fotona är lästa. Föraren
    har tjänsten från nu; trafikledningen får veta och godkänner eller avslår (LOK-13)."""

    paper: Id
    driver: Id
    reading: PaperReading
    pages: int = Field(ge=1, le=4, description="Sidorna föraren fotade.")
    paid_by: PaperPayer
    cost: int = Field(ge=0, description="Tokens som drogs för läsningen.")


class PaperApproved(Contract):
    """Trafikledningen har godkänt tjänsten (LOK-13): den är nu extratåget i händelsen, och
    tågklarerarna ser det, märkt Efter pappret."""

    paper: Id
    change_id: Id = Field(description="Driftändringen som satte in tåget.")
    train: Id
    train_number: Text


class PaperRejected(Contract):
    """Trafikledningen har avslagit tjänsten. Föraren får skälet."""

    paper: Id
    reason: Text = Field(max_length=200)


# --- Automatiken (F14, F15, H41, H42; gamla Servers automatic.py) ---------------------------

PRESENCE_SECONDS: Final = 45


class LeftBy(StrEnum):
    DISPATCHER = "dispatcher"  # trafikledningen
    OPERATOR = "operator"  # boxen eller TKL på platsen ("går på toaletten")
    LOST_CONTACT = "lost_contact"  # automatiken, efter vald tid utan kontakt


class Disturbance(StrEnum):
    OFF = "off"  # av
    NORMAL = "normal"  # vart fjärde tåg 1–4 min
    DISRUPTED = "disrupted"  # två av tre tåg 1–12 min


class DisturbanceWhere(StrEnum):
    BOTH = "both"
    STATION = "station"  # stationsarbete före avgången
    LINE = "line"  # längre gångtid före ankomsten


class AutomationSettings(Contract):
    """Trafikledningens val för automatiken, med gamla Servers förval (H42)."""

    enabled: bool = Field(default=True, description="Av: automatiken rör ingenting.")
    lost_contact_minutes: Literal[0, 2, 5, 10] = Field(
        default=0, description="Övertag efter Kontakt saknas; 0 är aldrig."
    )
    disturbance: Disturbance = Disturbance.OFF
    where: DisturbanceWhere = DisturbanceWhere.BOTH
    seed: str = Field(default="", max_length=40, description="Scenarionyckel.")
    stabling: bool = Field(default=True, description="Undanställning vid slutstationen.")
    stabling_minutes: int = Field(default=5, ge=1, le=60, description="Spelminuter.")
    late_stop_minutes: int = Field(
        default=2, ge=1, le=10, description="Ett försenat tåg står så här länge (spelminuter)."
    )
    answer_seconds: int = Field(
        default=3, ge=0, le=30, description="Klartecken efter så här många verkliga sekunder."
    )


class PlaceManned(Contract):
    """The first box or TKL that works a place mans it (F14)."""

    client_id: Id


class PlaceLeft(Contract):
    """Lämnad till automatiken, until someone takes it back, also over a new day. A
    remote-controlled place that Trafikledningen takes over, or whose controller is out of
    contact too long (FR30), is no longer remote-controlled; the controller is kept, so that
    Trafikledningen can give it back (FR9)."""

    by: LeftBy
    client_id: Id | None = None
    controller: Id | None = Field(
        default=None, description="Den som fjärrstyrde platsen när den lämnades."
    )


class PlaceTakenBack(Contract):
    """Tagen tillbaka: from the automation, or from afar by the station's own TKL (FR7)."""

    by: Literal["dispatcher", "operator"]
    client_id: Id
    controller: Id | None = Field(
        default=None, description="Den som fjärrstyrde platsen, när den togs tillbaka från fjärr."
    )


class AutomationPlace(Contract):
    """Trafikledningen lämnar en plats till automatiken (Ta över), ger den till en ansluten
    klient, eller ger den till den som ska fjärrstyra den utan erbjudande (FR9)."""

    place: Id
    action: Literal["leave", "take_back", "remote"]
    client_id: Id | None = Field(
        default=None,
        description="Vid take_back: klienten som tar den. Vid remote: den som ska fjärrstyra.",
    )

    @model_validator(mode="after")
    def _check(self) -> AutomationPlace:
        if self.action == "remote" and self.client_id is None:
            raise ValueError("Ange den som ska fjärrstyra.")
        return self


class AutomationPlaceStatus(Contract):
    place: Id
    name: Text
    code: Text
    mode: PlaceMode
    left_by: LeftBy | None = None
    takes_over_in: int | None = Field(
        default=None, description="Sekunder tills automatiken tar över; null är aldrig."
    )
    operator: Id | None = None
    present: list[Id] = Field(default_factory=list, description="Klienter i kontakt här.")
    controller: Id | None = Field(default=None, description="Den som fjärrstyr platsen (FR5).")
    offered_to: Id | None = Field(default=None, description="Den platsen är erbjuden (FR8).")
    back_to: Id | None = Field(
        default=None,
        description="Den som fjärrstyrde platsen när trafikledningen tog över: Lämna tillbaka "
        "ger den till honom igen (FR9).",
    )
    controllable: bool = Field(
        default=False, description="Platsen har en fjärrkatalog och kan fjärrstyras (FR16)."
    )


# --- Fjärrstyrning (#36): the events of handing over, and of the routes -----------------------


class PlaceOffered(Contract):
    """The station's own TKL offers the station (FR8): it stands for a minute (TKL125)."""

    to: Id
    kind: ClientKind = Field(description="Granne (tkl) eller fjärrställverk (remote).")


class OfferAnswered(Contract):
    """The offer is over: taken, which makes the station Fjärrstyrd, declined, run out after a
    minute, or taken back by the station."""

    to: Id
    accepted: bool = False
    expired: bool = Field(default=False, description="Ingen svarade på en minut.")
    withdrawn: bool = Field(default=False, description="Stationen tog tillbaka erbjudandet.")


class PlaceRemote(Contract):
    """Trafikledningen gives the station to the one who is to remote-control it (FR9)."""

    controller: Id
    kind: ClientKind


class RouteRequested(Contract):
    """A route asked for from afar, which Hubben has checked against who asks and the catalogue,
    never the safety (FR11, FR12). The event names the place and who asked."""

    request_id: Id
    route: Id
    call: Id | None = None


class RouteAnswered(Contract):
    """The station's interlocking locked the route or said no. With no answer in ten seconds it
    is a no (FR14), and the picture does not change."""

    request_id: Id
    locked: bool
    reason: Reason | None = None
    message: Text | None = Field(default=None, description="Ställverkets egna ord om nejet.")
    timed_out: bool = Field(default=False, description="Stationen svarade inte i tid.")


class RouteRef(Contract):
    request_id: Id


class RouteReleased(Contract):
    """A route laid from afar or by an automat is no longer locked: after the train, or after it
    was taken away. Seen in the station's route.state."""

    route: Id
    request_id: Id | None = None
    by: RouteBy


class LocalReleaseSet(Contract):
    """A local area asked for, given or refused, or ended (TKL44, TKL48). asked: the request,
    answer or end came over the protocol (#36 del b), and the station switches it when it can;
    without, it is what the station's route.state showed."""

    code: Text = Field(max_length=12)
    given: bool | None = Field(default=None, description="Vid svaret: gavs eller nekades.")
    all_day: bool | None = Field(default=None, description="Vid begäran: hela dagen.")
    asked: bool = Field(default=False, description="Över protokollet, inte ur stationens läge.")


class AutomatSet(Contract):
    """A station automat switched on or off, by someone or by itself (FR25, FR29). asked: whoever
    controls the station decided it with automat.set (#36 del b), and the station switches it;
    without, it is what the station's route.state showed."""

    code: Text = Field(max_length=12)
    on: bool
    by: RouteBy | None = Field(
        default=None, description="Vem som kopplade in den; tomt när det inte syns i läget."
    )
    asked: bool = Field(default=False, description="Med automat.set, inte ur stationens läge.")


class PartRequested(Contract):
    """A part's request the station forwarded in route.state, while it is remote-controlled
    (FR50). For Logg; the request itself is in the station's route.state."""

    part: Id
    request_id: Id
    text: Text


class PartRinging(Contract):
    """A part's ring the station forwarded in route.state, while it is remote-controlled
    (TKL98). For Logg; the ring itself is in the station's route.state."""

    part: Id
    part_name: Text | None = None


class PartRingAnswered(Contract):
    """Whoever controls the station answered a part's ring (part.ring_answer, TKL98). Kept for
    the station until its route.state shows the part is no longer ringing."""

    part: Id


class PartAnswered(Contract):
    """Whoever controls the station approved or refused a part's request (part.answer, FR50).
    Kept for the station until its route.state shows it done."""

    part: Id
    request_id: Id
    approve: bool
    reason: Text | None = None


class ReadyChanged(Contract):
    """Whoever controls the station moved a train in the list Klara att skicka, or marked it
    Skickat (ready.move, ready.sent, FR51). Kept for the station until its route.state shows it
    done."""

    train_number: Text
    to: int | None = Field(default=None, ge=0, description="Den nya platsen; inget vid Skickat.")


class AutomationTrain(Contract):
    call: Id
    train: Text
    from_place: Id
    to_place: Id
    reason: Text


class AutomationStatus(Contract):
    settings: AutomationSettings
    places: list[AutomationPlaceStatus] = Field(default_factory=list)
    halts: dict[Id, Text] = Field(
        default_factory=dict, description="Hållplatser utan egen klarering, id till namn."
    )
    trains: list[AutomationTrain] = Field(
        default_factory=list, description="Tåg som automatiken väntar med, och varför."
    )


EVENT_PAYLOADS: dict[EventKind, type[Contract]] = {
    EventKind.MEET_STARTED: MeetStarted,
    EventKind.LEADER_TAKEN: LeaderTaken,
    EventKind.CLOCK_STARTED: ClockChanged,
    EventKind.CLOCK_STOPPED: ClockChanged,
    EventKind.CLOCK_SPEED: ClockChanged,
    EventKind.TIME_JUMP: TimeJumped,
    EventKind.TIME_JUMP_UNDONE: TimeJumpUndone,
    EventKind.DAY_CHANGED: DayChanged,
    EventKind.DAY_SETTINGS: DaySettings,
    EventKind.STATION_PROPOSED: StationProposed,
    EventKind.STATION_TRACK_LINKED: StationTrackLinked,
    EventKind.PLACE_PHONE: PhoneChanged,
    EventKind.TRANSITION_BEGUN: Transition,
    EventKind.TRANSITION_DONE: Transition,
    EventKind.VERSION_SWITCHED: VersionSwitch,
    EventKind.VERSION_WAITING: VersionSwitch,
    EventKind.CHANGE_MADE: ChangeMade,
    EventKind.CHANGE_APPLIED: ChangeRef,
    EventKind.CHANGE_DROPPED: ChangeRef,
    EventKind.CLEARANCE_REQUESTED: ClearanceRequested,
    EventKind.CLEARANCE_ANSWERED: ClearanceAnswered,
    EventKind.CLEARANCE_CANCELLED: ClearanceRef,
    EventKind.CLEARANCE_REMINDED: ClearanceReminded,
    EventKind.TRAIN_DEPARTED: ClearanceRef,
    EventKind.TRAIN_ARRIVED: TrainArrived,
    EventKind.TRAIN_MOVED_HERE: TrainMovedHere,
    EventKind.TRAIN_SET_ASIDE: TrainSetAside,
    EventKind.TRAIN_TRACK_CHANGED: TrackChanged,
    EventKind.TRAIN_POSITIONED: FlagSet,
    EventKind.TRAIN_CREW_READY: FlagSet,
    EventKind.CLEARANCE_INVALIDATED: ClearanceRef,
    EventKind.LINE_AVAILABLE: LineAvailableSent,
    EventKind.LINE_ACKNOWLEDGED: LineAcknowledged,
    EventKind.EXIT_SIGNAL: ExitSignalSet,
    EventKind.SECTION_OCCUPANCY: SectionOccupied,
    EventKind.PLACE_MANNED: PlaceManned,
    EventKind.PLACE_LEFT: PlaceLeft,
    EventKind.PLACE_TAKEN_BACK: PlaceTakenBack,
    EventKind.AUTOMATION_SET: AutomationSettings,
    EventKind.SERVICE_CLAIMED: ServiceClaimed,
    EventKind.SERVICE_RELEASED: ServiceReleased,
    EventKind.SERVICE_ALARM_CLEARED: AlarmCleared,
    EventKind.DRIVER_CHECKED_IN: DriverCheckedIn,
    EventKind.DRIVER_MESSAGE: DriverMessageSent,
    EventKind.DRIVER_ARRIVED: DriverArrived,
    EventKind.DRIVER_SETTINGS: DriverSettings,
    EventKind.PAPER_CREATED: PaperCreated,
    EventKind.PAPER_APPROVED: PaperApproved,
    EventKind.PAPER_REJECTED: PaperRejected,
    EventKind.PLACE_OFFERED: PlaceOffered,
    EventKind.PLACE_OFFER_ANSWERED: OfferAnswered,
    EventKind.PLACE_REMOTE: PlaceRemote,
    EventKind.ROUTE_REQUESTED: RouteRequested,
    EventKind.ROUTE_ANSWERED: RouteAnswered,
    EventKind.ROUTE_CANCELLED: RouteRef,
    EventKind.ROUTE_RELEASED: RouteReleased,
    EventKind.ROUTE_STATE: RouteState,
    EventKind.LOCAL_RELEASE_REQUESTED: LocalReleaseSet,
    EventKind.LOCAL_RELEASE_ANSWERED: LocalReleaseSet,
    EventKind.LOCAL_RELEASE_ENDED: LocalReleaseSet,
    EventKind.AUTOMAT_SET: AutomatSet,
    EventKind.PART_REQUESTED: PartRequested,
    EventKind.PART_ANSWERED: PartAnswered,
    EventKind.PART_RINGING: PartRinging,
    EventKind.PART_RING_ANSWERED: PartRingAnswered,
    EventKind.READY_MOVED: ReadyChanged,
    EventKind.READY_SENT: ReadyChanged,
}


ON_A_CALL: Final = frozenset(
    {EventKind.TRAIN_TRACK_CHANGED, EventKind.TRAIN_POSITIONED, EventKind.TRAIN_CREW_READY}
)
_ON_A_PLACE: Final = frozenset(
    {
        EventKind.PLACE_MANNED,
        EventKind.PLACE_LEFT,
        EventKind.PLACE_TAKEN_BACK,
        EventKind.STATION_PROPOSED,
        EventKind.STATION_TRACK_LINKED,
        EventKind.PLACE_PHONE,
        EventKind.DRIVER_CHECKED_IN,
        EventKind.EXIT_SIGNAL,
        EventKind.SECTION_OCCUPANCY,
        EventKind.PLACE_OFFERED,
        EventKind.PLACE_OFFER_ANSWERED,
        EventKind.PLACE_REMOTE,
        EventKind.ROUTE_REQUESTED,
        EventKind.ROUTE_ANSWERED,
        EventKind.ROUTE_CANCELLED,
        EventKind.ROUTE_RELEASED,
        EventKind.ROUTE_STATE,
        EventKind.LOCAL_RELEASE_REQUESTED,
        EventKind.LOCAL_RELEASE_ANSWERED,
        EventKind.LOCAL_RELEASE_ENDED,
        EventKind.AUTOMAT_SET,
        EventKind.PART_REQUESTED,
        EventKind.PART_ANSWERED,
        EventKind.PART_RINGING,
        EventKind.PART_RING_ANSWERED,
        EventKind.READY_MOVED,
        EventKind.READY_SENT,
    }
)


# The minute is also used in timetables, snapshots and replay. Old log records don't
# tell us their second. Omit it on round-trip so older data retains its wire form.
LogSecond = Annotated[
    int | None,
    Field(
        ge=0,
        le=59,
        exclude_if=lambda s: s is None,
        description="Sekund i spelminuten. Saknas i äldre loggposter.",
    ),
]


class DriftEvent(Contract):
    protocol: Literal["trainmeet.drift/1"] = PROTOCOL
    seq: int = Field(ge=1, description="Händelsens nummer i den körande träffen.")
    epoch: int = Field(ge=0, description="Ledarens epok; högre epok vinner.")
    meet_id: Id
    version: int = Field(ge=1)
    game_day: int = Field(ge=1)
    model_time: TimeOfDay
    model_second: LogSecond = Field(default_factory=lambda: None)
    wall_time: datetime
    kind: EventKind
    actor: Actor
    message_id: Text | None = Field(default=None, description="Kommandots id, för spårbarhet.")
    place: Id | None = None
    train: Id | None = None
    call: Id | None = None
    data: dict[str, object] = Field(default_factory=dict)

    @model_validator(mode="after")
    def _check_data(self) -> DriftEvent:
        if self.kind == EventKind.CLEARANCE_REQUESTED and self.call is None:
            raise ValueError("Klareringsbegäran måste ange avgångens tågbesök.")
        if self.kind in (EventKind.TRAIN_MOVED_HERE, EventKind.TRAIN_SET_ASIDE) and not self.call:
            raise ValueError("Händelsen måste ange ankomstens tågbesök.")
        if (self.kind in ON_A_CALL or self.kind == EventKind.DRIVER_ARRIVED) and not self.call:
            raise ValueError("Händelsen måste ange tågbesöket.")
        if self.kind in _ON_A_PLACE and not self.place:
            raise ValueError("Händelsen måste ange driftplatsen.")
        model = EVENT_PAYLOADS.get(self.kind)
        if model is not None:
            model.model_validate(self.data)
        return self


# --- Nu: what the dispatcher and everyone else sees of the meet (S1, steg 3) -----------------

LegState = Literal["planned", "requested", "cleared", "on_the_way", "arrived"]


class NowPlace(Contract):
    place: Id
    code: Text
    name: Text
    part_of: Id | None = Field(
        default=None,
        description="Stationens driftplats, när platsen är en del av den som är egen driftplats "
        "(PLAN-34, TRAFIK-35).",
    )


class TerminusNow(Contract):
    """A train at its final stop. Only the station report releases the track (H41)."""

    arrived_at: TimeOfDay | None = Field(
        default=None,
        description="Rapporterad ankomst i speltid, saknas efter till exempel tidshopp.",
    )
    set_aside: bool = Field(description="Tåget har ställts undan och släppt spåret.")
    stabling_at: TimeOfDay | None = Field(
        default=None, description="När automatiken avser att ställa undan tåget, i speltid."
    )


class LegNow(Contract):
    """One train between two places today, and where it stands."""

    leg: Id = Field(description="Avgångens tågbesök; nyckeln för sträckan.")
    train: Id
    train_number: Text
    train_type: Text | None = None
    section: Id
    from_place: Id
    to_place: Id
    departure: TimeOfDay | None = None
    arrival: TimeOfDay | None = None
    state: LegState
    clearance_id: Id | None = None
    track: Text | None = Field(default=None, description="Ankomstspåret, planerat eller faktiskt.")
    terminus: TerminusNow | None = Field(
        default=None, description="Efter ankomst till slutstationen, även efter undanställning."
    )
    paper: bool = Field(
        default=False, description="Efter pappret: tåget finns inte i planen (LOK-13)."
    )


class DetectedSection(Contract):
    """En sträcka som är belagd enligt detekteringen från en station på nivå 3 (DRIFT-16)."""

    section: Id
    place_a: Id
    place_b: Id
    by: list[Id] = Field(default_factory=list, description="Driftplatserna som säger belagd.")


class LastJump(Contract):
    """The latest time jump or new day, while it can be undone (F6): until the next one."""

    seq: int = Field(ge=1, description="Händelsens nummer, för Ångra.")
    kind: Literal["time", "day"] = Field(default="time", description="Tidshopp eller ny dag.")
    from_time: TimeOfDay
    to_time: TimeOfDay
    game_day: int = Field(ge=1, description="Speldygnet efter.")
    traffic_day: Weekday = Field(description="Trafikdagen efter.")
    closed: int = Field(ge=0, description="Antalet klareringar som stängdes.")
    wall_time: datetime


class DayStatus(Contract):
    """Dygnsskiftet as Nu shows it (F7): when the next game day starts, and whether it is time."""

    mode: DayChangeMode
    time: TimeOfDay = Field(description="När nästa speldygn börjar, efter midnatt.")
    fixed: bool = Field(description="Tiden är satt av trafikledningen, inte räknad.")
    first: TimeOfDay | None = Field(
        default=None, description="Nästa dags första tåg; tomt om dagen saknar tåg."
    )
    next_game_day: int = Field(ge=1)
    next_traffic_day: Weekday
    suggested: TimeOfDay = Field(description="Klockan som Starta ny dag föreslår.")
    due: bool = Field(description="Manuellt: tiden har passerats, och nästa dag kan startas.")
    waiting: bool = Field(
        description="Automatiskt: tiden har passerats, men dagens tåg är ute (högst 30 min)."
    )


class SwitchWaiting(Contract):
    version: int = Field(ge=1)
    waits_for: list[Text] = Field(default_factory=list)


class ExternalClockNow(Contract):
    """FastClock som träffens klocka (F12, IMPORT-35): Drift follows it, and Nu says so. Open
    to everyone who looks, so it holds no user or password."""

    source: Literal["fastclock"] = "fastclock"
    name: Text = Field(description="Klockans namn i FastClock.")
    available: bool = Field(description="FastClock svarar, och klockan följer den.")
    can_control: bool = Field(
        description="Start och stopp i Nu går till FastClock; annars bara i FastClock."
    )
    warning: str | None = Field(
        default=None,
        description="Varför klockan står: inget svar, eller ett fel. Senaste tiden står kvar.",
    )
    reason: str | None = Field(
        default=None, description="FastClocks orsak till paus eller stopp, om den har någon."
    )
    message: str | None = Field(default=None, description="FastClocks meddelande, som det står.")
    completed: bool = Field(default=False, description="Dagens spel är slut i FastClock.")
    weekday: Weekday | None = Field(
        default=None, description="FastClocks veckodag. Den visas, men byter aldrig trafikdag."
    )
    session: int | None = Field(
        default=None,
        ge=1,
        description="FastClocks passnummer. Det visas, men byter aldrig trafikdag.",
    )


class TellurianState(StrEnum):
    """A section's state in Tellurian Dispatch, as Tellurian names it."""

    NONE = "None"
    REQUESTED = "Requested"
    ACCEPTED = "Accepted"
    REJECTED = "Rejected"
    REVOKED = "Revoked"
    DEPARTED = "Departed"
    ARRIVED = "Arrived"
    CANCELED = "Canceled"
    UNKNOWN = "Unknown"


class TellurianSection(Contract):
    """One train on one section, as Tellurian Dispatch shows it, beside what Drift says about
    the same train and section (H79, IMPORT-34). Read only: nothing is sent to Tellurian."""

    from_code: Text | None = Field(default=None, description="Tellurians signatur för från.")
    to_code: Text | None = Field(default=None, description="Tellurians signatur för till.")
    section: Id | None = Field(
        default=None, description="Drifts sträcka med samma stationspar; tomt utan en."
    )
    train: Text = Field(description="Tåget som Tellurian skriver det, till exempel SJ IC 456.")
    train_number: Text | None = Field(default=None, description="Tågnumret, om det går att läsa.")
    state: TellurianState
    drift: ClearanceStatus | None = Field(
        default=None, description="Drifts klarering för samma tåg och sträcka; tomt utan en."
    )
    differs: bool = Field(description="Tellurian och Drift säger olika.")
    note: Text | None = Field(default=None, description="Vad som skiljer, i klartext.")


class TellurianContact(StrEnum):
    WAITING = "waiting"  # inget svar än
    OK = "ok"
    LOST = "lost"  # inget svar på 15 sekunder


class TellurianLogEntry(Contract):
    """Vad Tellurian ändrade, för Logg (IMPORT-34): beside Drift's own log, never in it."""

    at: datetime
    clock: TimeOfDay | None = Field(default=None, description="Träffklockan när det lästes.")
    text: Text
    differs: bool = Field(default=False, description="Tellurian och Drift säger olika efteråt.")


class TellurianShadow(Contract):
    """Tellurian Dispatch i skugga (H79, IMPORT-34, T10): Hubben läser Tellurians klareringar
    och visar dem bredvid Drifts, med det som skiljer markerat. Drift påverkas aldrig."""

    contact: TellurianContact
    simulated: bool = Field(default=False, description="Simulatorn, inte Tellurian självt.")
    heard: datetime | None = Field(default=None, description="När Tellurian senast svarade.")
    problem: Text | None = Field(
        default=None, description="Felet i klartext, aldrig Tellurians eget svar."
    )
    sections: list[TellurianSection] = Field(default_factory=list)
    differences: int = Field(default=0, ge=0, description="Antal skillnader mot Drift.")
    unmatched: list[Text] = Field(
        default_factory=list, description="Drifts driftplatser som Tellurian inte har."
    )


class DriverAlarm(Contract):
    """Ett tåg står utan förare på linjen (LOK-35): tjänsten släpptes där och ingen har tagit
    över. Utan förarens namn (B13)."""

    service: ServiceRef
    number: Text = Field(description="Tjänstens nummer, eller tågets.")
    train: Id | None = None
    train_number: Text | None = None
    section: Id | None = None
    from_place: Id | None = None
    to_place: Id | None = None
    since: TimeOfDay = Field(description="Modelltiden när tjänsten släpptes.")
    seq: int = Field(ge=1, description="Drifthändelsen då tjänsten släpptes.")


class NowDriverMessage(Contract):
    """Ett meddelande från en förare, som Nu visar det: utan namn (B13)."""

    kind: DriverMessageKind
    train: Id | None = None
    train_number: Text | None = None
    service_number: Text | None = None
    model_time: TimeOfDay
    seq: int = Field(ge=1)


class Leader(Contract):
    """Hubben som leder träffen när den här hubben följer den (SYNK-04, SYNK-14)."""

    hub_name: Text
    heard: datetime
    silent: int = Field(ge=0, description="Sekunder sedan ledaren senast hördes av.")


class Now(Contract):
    """The meet as it runs: open to everyone, so it holds no names of people, no codes and no
    phone numbers (B13)."""

    meet_id: Id
    name: Text
    run_key: str | None = Field(
        default=None,
        pattern=r"^[0-9a-f]{64}$",
        description="Offentlig märkning av Hubbens körning, samma som X-TrainMeet-Run (H82).",
    )
    run_started: datetime | None = Field(
        default=None, description="Verklig tid då den pågående körningen startade (H82)."
    )
    version: int = Field(default=1, ge=1, description="Versionen av träffpaketet som körs.")
    traffic_day: Weekday
    game_day: int
    clock: Clock
    places: list[NowPlace]
    legs: list[LegNow]
    clearances: list[Clearance]
    jump: LastJump | None = Field(
        default=None, description="Det senaste tidshoppet eller nya dygnet, att ångra."
    )
    day: DayStatus | None = Field(default=None, description="Dygnsskiftet.")
    changes: list[ChangeNow] = Field(
        default_factory=list, description="Driftändringarna ovanpå versionen (DRIFT-41)."
    )
    switch: SwitchWaiting | None = Field(
        default=None, description="Ett versionsbyte som väntar på tåg som är ute (H38)."
    )
    corrections: list[CallCorrection] = Field(
        default_factory=list, description="Små rättelser i den version som nu körs (F5)."
    )
    locked: Literal["version", "jump", "undo", "day"] | None = Field(
        default=None,
        description="Drift startade spärrad: det som påbörjades och aldrig blev klart (DRIFT-47).",
    )
    switch_revision: Id | None = Field(
        default=None, description="Körningen och underlaget för versionsbyte i Nu."
    )
    withdrawn_switch: int | None = Field(
        default=None, ge=1, description="Väntande byte avbröts när målversionen drogs tillbaka."
    )
    incompatible_switch: int | None = Field(
        default=None, ge=1, description="Väntande byte avbröts för att skydda en driftändring."
    )
    withdrawn: bool = Field(
        default=False, description="Versionen som körs är tillbakadragen i Planering (H68)."
    )
    leader: Leader | None = Field(
        default=None,
        description="En annan hubb leder träffen och den här följer den live (SYNK-14).",
    )
    external_clock: ExternalClockNow | None = Field(
        default=None, description="FastClock är träffens klocka (F12, IMPORT-35)."
    )
    tellurian: TellurianShadow | None = Field(
        default=None, description="Tellurian Dispatch läses i skugga (IMPORT-34)."
    )
    driver_alarms: list[DriverAlarm] = Field(
        default_factory=list, description="Tåg som står utan förare på linjen (LOK-35)."
    )
    driver_messages: list[NowDriverMessage] = Field(
        default_factory=list,
        description="Förarnas meddelanden de senaste 30 spelminuterna, nyast först (LOK-23).",
    )
    detected: list[DetectedSection] = Field(
        default_factory=list,
        description="Sträckorna som är belagda enligt detekteringen från stationer på nivå 3 "
        "(section.occupancy, DRIFT-16).",
    )


class Joining(Contract):
    """Anslut (S2): the meet's code and the address a box opens with it. Only for the
    dispatcher; the code is never shown to those who only look (B13)."""

    code: Text
    url: Text


class Refusal(Contract):
    """A command a client was told no to, and why (B15). Kept beside the Drift events: it
    changed nothing, but it explains a complaint after the meet."""

    wall_time: datetime
    model_time: TimeOfDay
    model_second: LogSecond = Field(default_factory=lambda: None)
    client_id: Id
    place: Id | None = None
    train_number: Text | None = Field(
        default=None,
        description="Tåget kommandot gällde, med numret det hade då. Tomt när kommandot inte "
        "säkert pekar ut ett tåg, och i äldre loggar.",
    )
    what: Text = Field(description="Åtgärden, eller knappen på en box.")
    reason: Text | None = Field(default=None, description="Skälet som kod, när Drift sa nej.")
    message: Text


class ArchivedRun(Contract):
    """A completed run on this hub (F27). Its key grants no access on its own."""

    key: Id
    meet_id: Id
    name: Text
    started: datetime
    version: int


class ArchivedLog(Contract):
    """Each list is newest first. The context is from this run at the last event."""

    run: ArchivedRun
    context: Now
    events: list[DriftEvent]
    refusals: list[Refusal]


# --- Provbanan (steg 2) -------------------------------------------------------------------
# A run of Provbanan per browser, kept for a day (H51): the page acts from each place in turn.


class PreviewClock(Contract):
    seconds: float = Field(ge=0, description="Sekunder sedan speldygnets midnatt.")
    time: TimeOfDay
    speed: float = Field(gt=0, le=60)
    running: bool


class PreviewLeg(Contract):
    """A leg of the timetable: from one call to the next, over one section."""

    train: Text = Field(description="Tågnumret, för visning.")
    departure: Call
    arrival: Call
    section: Id
    blocked: Reason | None = Field(
        default=None, description="Varför klarering inte kan begäras nu."
    )
    complete: bool = Field(description="Tåget har kommit fram på sträckan.")


class PreviewCase(Contract):
    """A clearance in the run, from the request to the arrival."""

    id: Id
    train: Text
    departure: Id
    arrival: Id
    from_place: Id
    to_place: Id
    status: ClearanceStatus
    departed: bool
    arrived: bool
    revision: int = Field(ge=0)


class Preview(Contract):
    """The run as the Provbanan page sees it (GET /api/provbanan)."""

    revision: int = Field(ge=0, description="Ändras när något har hänt i körningen.")
    context: MeetContext
    traffic_day: Weekday
    places: dict[Id, Text] = Field(description="Driftplatsernas namn.")
    stations: list[Id] = Field(description="Driftplatserna en box eller TKL kan få.")
    sections: dict[Id, ClearanceMode] = Field(description="Klareringsläget per sträcka.")
    clock: PreviewClock
    legs: list[PreviewLeg]
    cases: list[PreviewCase]
    picture: Now | None = Field(
        default=None,
        description="Banbild för den här webbläsarens provkörning, vid samma tid som klockan.",
    )


class PreviewClients(Contract):
    """The run's code and its clients: boxes, TKL and the TMBox app (H31)."""

    code: Text
    clients: list[Client]

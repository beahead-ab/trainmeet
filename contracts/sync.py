"""trainmeet.sync/1: Synkprotokollet (5.6, SYNK-10), Pi:n mot molnet (H11).

Följaren ringer alltid ut till den den följer; ingen port öppnas på träffen (SYNK-13). En Pi
kopplas till en träff i molnet, genom inloggning och val av träff eller med en sexsiffrig kod
som reserv (SYNK-02, F16), får en egen nyckel och följer sedan träffens versioner med
long-poll. Kontrollsumman avgör om ett paket är helt (SYNK-10). Varje anrop bär protokollets
version, så att en Pi och molnet i olika programversioner förstår varandra eller säger att de
inte gör det (GRUND-18, F19).
"""

from __future__ import annotations

from datetime import date, datetime
from enum import StrEnum
from typing import Annotated, Any, Final
from uuid import UUID

from pydantic import Field, model_validator

from contracts import station
from contracts.common import Contract, Id, Text
from contracts.drift import DriftEvent, ProposalStatus
from contracts.driver_card import ICON_BYTES
from contracts.planning import Draft, Proposal, PublicationDetails, StationProposal, Version
from contracts.station_outside import StationOutside

PROTOCOL: Final = "trainmeet.sync/1"
HEADER: Final = "TrainMeet-Sync"  # the protocol each call speaks
BUILD_HEADER: Final = "TrainMeet-Build"  # the change the calling Pi is built from (#348)
CODE = Field(pattern=r"^[0-9]{6}$", description="Sex siffror. Gäller en gång, i 15 minuter.")


class Hello(Contract):
    """Vem som ringer: hubben, dess program och de versioner av protokollet den talar."""

    protocols: list[Text] = Field(default_factory=lambda: [PROTOCOL], min_length=1)
    hub_id: Id = Field(description="Hubbens id: slumpat vid första start, inte hemligt.")
    hub_name: Text
    software: Text = Field(description="Hubbens programversion, till exempel 0.1.0.")
    build: str | None = Field(
        default=None, max_length=40, description="Ändringen hubben är byggd från."
    )


class LinkCode(Contract):
    """Koppla en Pi (SYNK-02): koden som administratören i molnet ger Pi:n."""

    meet: Id
    code: str = CODE
    expires: datetime


class LinkRequest(Contract):
    code: str = CODE
    hello: Hello


class Link(Contract):
    """Molnets svar: träffen Pi:n nu följer och dess nyckel, som bara ges här, en gång."""

    meet: Id
    meet_name: Text
    key: Text = Field(min_length=32, description="Pi:ns nyckel mot molnet. Skrivs aldrig ut.")
    hello: Hello = Field(description="Molnets hälsning.")


class Home(Contract):
    """Träffens hem (H35, SYNK-16): hubben där träffen planeras och versionerna publiceras. Den
    andra hubben följer och ändrar inget i Planering."""

    meet: Id
    hub_id: Id
    hub_name: Text
    here: bool = Field(description="Är hemmet den här hubben?")
    generation: int = Field(default=0, ge=0, description="Räknas upp varje gång hemmet flyttas.")
    since: datetime | None = None


class VersionList(Contract):
    """Träffens versioner, som molnet har dem. Följaren skickar tillbaka mark och får svar när
    något har ändrats, eller när väntan är slut (long-poll)."""

    meet: Id
    meet_name: Text
    versions: list[Version]
    # A legacy receiver must never store the publisher's name in its public list.
    # Even {} tells a Pi that this cloud can receive missing details after an upgrade.
    publications: dict[str, PublicationDetails] = Field(default_factory=dict)
    mark: Text = Field(description="Listans kännetecken: ändras när en version publiceras.")
    home: Home | None = Field(default=None, description="Träffens hem, som molnet ser det.")
    build: str | None = Field(
        default=None, max_length=40, description="Ändringen molnet är byggt från nu."
    )


class Follower(Contract):
    """En Pi som följer träffen, som molnets administratör ser den."""

    hub_id: Id
    hub_name: Text
    software: Text
    linked: datetime
    heard: datetime | None = Field(default=None, description="När Pi:n senast hördes av.")
    same_build: bool | None = Field(
        default=None,
        description="Kör Pi:n och molnet samma version? Okänt om någon av dem inte säger det.",
    )


class CloudLink(Contract):
    """Molnet, som Pi:n ser det: en träff Pi:n följer. Nyckeln visas aldrig."""

    address: Text = Field(description="Molnhubbens adress, till exempel https://hub.trainmeet.se.")
    meet: Id
    meet_name: Text
    cloud_name: Text
    linked: datetime
    heard: datetime | None = None
    versions: int = Field(default=0, ge=0, description="Versioner Pi:n har av träffen.")
    problem: Text | None = Field(default=None, description="Varför Pi:n inte når molnet just nu.")
    home_here: bool = Field(
        default=False, description="Pi:n är senast bekräftade hem för träffen (H35)."
    )
    home_pending: bool = Field(
        default=False,
        description="Flytten väntar på besked. Lämna tillbaka om home_here, annars Ta hem.",
    )
    same_build: bool | None = Field(
        default=None,
        description="Kör Pi:n och molnet samma version? Okänt om någon av dem inte säger det.",
    )


class CloudLinkChange(Contract):
    """Koppla Pi:n till molnet: molnhubbens adress och koden därifrån."""

    address: str = Field(min_length=8, max_length=200)
    code: str = CODE


class LinkAttemptStart(Contract):
    """Koppla Pi:n genom inloggning och val av träff (F16, SYNK-02, KONTO-22): Pi:n ber molnet
    om ett försök och säger var webbläsaren kommer tillbaka. Koden är reserven."""

    hello: Hello
    back: str = Field(
        max_length=300, description="Pi:ns /api/hub/cloud/linked, som webbläsaren ser den."
    )


class LinkAttemptStarted(Contract):
    attempt: Text = Field(description="Försöket: webbläsaren tar det till molnet.")
    secret: Text = Field(
        min_length=32, description="Pi:ns hemlighet för försöket. Stannar på Pi:n."
    )
    expires: datetime
    address: str | None = Field(
        default=None,
        max_length=500,
        description="Var webbläsaren öppnar försöket, när molnet vet sin adress på internet.",
    )


class LinkMeetChoice(Contract):
    """En träff Pi:n kan kopplas till: den planeras här, och den inloggade får planera den."""

    meet: Id
    name: Text
    first_date: date | None = None


class LinkAttempt(Contract):
    """Försöket, som molnet visar det för den som väljer träff åt Pi:n."""

    hub_name: Text = Field(description="Pi:ns namn.")
    software: Text
    address: Text = Field(description="Pi:ns adress, som webbläsaren ser den.")
    expires: datetime
    meets: list[LinkMeetChoice]
    chosen: Id | None = Field(default=None, description="Träffen som är vald, om någon är det.")


class LinkChoice(Contract):
    meet: Id


class LinkChosen(Contract):
    back: str = Field(description="Tillbaka till Pi:n, som då hämtar sin nyckel.")


class LinkRedeem(Contract):
    """Pi:n hämtar sin nyckel för försöket, med hemligheten bara den har."""

    secret: Text = Field(min_length=32)


class RunEvents(Contract):
    """Under träffen (SYNK-10, DRIFT-12): Pi:n leder och skickar körningens drifthändelser i
    ordning, efter molnets senaste kvittens. Utan händelser frågar Pi:n bara efter kvittensen,
    till exempel efter en omstart."""

    version: int = Field(ge=1)
    package: str = Field(
        pattern=r"^[0-9a-f]{64}$", description="Versionens kontrollsumma: samma paket i båda."
    )
    run: Text = Field(max_length=80, description="Körningens id, som på Pi:n.")
    events: list[DriftEvent] = Field(default_factory=list, max_length=500)


class RunFeed(Contract):
    """Körningen som molnet leder efter ett övertag (H9): ledarens händelser, för en Pi som
    följer från nu."""

    leader: Text
    events: list[DriftEvent] = Field(default_factory=list, max_length=500)


class RunAck(Contract):
    """Molnets kvittens: den sista händelse det har, och Planerings svar på förslagen (4.4)."""

    run: Text
    ack: int = Field(ge=0)
    answers: dict[Id, ProposalStatus] = Field(default_factory=dict)


class SourceFile(Contract):
    """Ett underlag som det kom, med i flytten."""

    id: Id
    data: str = Field(description="Filen i base64.")


class HomeBundle(Contract):
    """Det som flyttar med hemmet: utkastet, underlagen och förslagen från Drift (H35)."""

    meet: Id
    generation: int = Field(ge=1)
    created: datetime
    draft: Draft
    sources: list[SourceFile] = Field(default_factory=list)
    proposals: list[Proposal] = Field(default_factory=list)
    station_proposals: list[StationProposal] = Field(
        default_factory=list,
        exclude_if=lambda items: not items,
        description="Stationsförslag och deras svar i träffens hem (H28, H35).",
    )
    originals: list[SourceFile] = Field(default_factory=list, exclude_if=lambda files: not files)

    @model_validator(mode="after")
    def _station_proposals(self) -> HomeBundle:
        if any(item.meet != self.meet for item in self.station_proposals):
            raise ValueError("Stationsförslaget hör till en annan träff.")
        if len({item.id for item in self.station_proposals}) != len(self.station_proposals):
            raise ValueError("Ett stationsförslag förekommer mer än en gång.")
        return self


class SentVersion(Contract):
    """En version som Pi:n publicerade som hem, upp till molnet: info och byten (SYNK-10)."""

    generation: int = Field(ge=1)
    version: Version
    publication: PublicationDetails | None = Field(
        default=None, exclude_if=lambda info: info is None
    )
    package: str = Field(description="Paketet som det publicerades, som JSON-text.")
    originals: list[SourceFile] = Field(default_factory=list, exclude_if=lambda files: not files)


# --- Reläet (SYNK-05, SYNK-11) ------------------------------------------------------------

RELAY_WAIT: Final = 20.0  # seconds a relayed revision may wait for a change
KEY_HASH = Field(
    default=None,
    pattern=r"^[0-9a-f]{64}$",
    description="Klientens nyckel som SHA-256: nyckeln själv följer aldrig med (H31).",
)


class MapRead(Contract):
    """LF29. En begäran till Pi:n som leder samma körning. Ett foto hämtas separat."""

    meet: Id
    revision: str = Field(pattern=r"^[0-9a-f]{64}$")
    photo: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")


class MapIcon(Contract):
    """En delad incheckning med en hänvisning till fotot, utan namn eller förar-id."""

    place: Id
    initials: Text = Field(max_length=6)
    fading: bool
    photo: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")


class RelayKind(StrEnum):
    DRIVER_MAP = "driver_map"  # LF29. Only for a Pi requesting map calls for this meet.
    CONNECT = "connect"
    CONNECTION = "connection"
    SNAPSHOT = "snapshot"
    COMMAND = "command"
    REVISION = "revision"  # waits until the place changes, for the event stream
    PUSH = "push"  # the phone's address for push, or none to stop
    EXIT = "exit"  # TKL answers which exit a section has (H26)
    TRACK_LINK = "track_link"  # TKL answers about a station track (H27)
    TRACK_DISPLAY = "track_display"  # Spår-vyn for the place (BOXIOS-16)
    OVERVIEW = "overview"  # fjärrbildens data, för de driftplatser klienten frågar efter (#36)


class RelayCall(Contract):
    """Ett anrop i stationsprotokollet från en telefon eller molnets TKL utanför träffens nät.
    Molnet ställer det i kö till hubben som leder, och den hämtar det på sin egen förbindelse
    (SYNK-11, SYNK-13). Molnet sparar ingenting av trafiken (SYNK-22)."""

    id: Id
    kind: RelayKind
    map_read: MapRead | None = Field(default=None, exclude_if=lambda value: value is None)
    key_hash: str | None = KEY_HASH
    place: Id | None = None
    client_id: Id | None = None
    connect: station.ConnectRequest | None = None
    command: station.Command | None = None
    known: int | None = Field(default=None, ge=0, description="Platsens revision som klienten har.")
    wait: float = Field(default=0.0, ge=0.0, le=RELAY_WAIT)
    push: station.PushToken | None = None
    exit: station.ExitAnswer | None = None
    track_link: station.TrackAnswer | None = None
    track_display: station.TrackDisplayChange | None = None
    places: list[Id] = Field(
        default_factory=list, max_length=100, description="Driftplatserna i översikten (#36)."
    )


class RelayCalls(Contract):
    calls: list[RelayCall] = Field(default_factory=list, max_length=100)


class RelayAnswer(Contract):
    """Hubbens svar på ett anrop genom reläet, som molnet ger klienten som det är."""

    id: Id
    status: int = Field(ge=200, le=599, description="HTTP-status, som om klienten frågat hubben.")
    detail: Text | None = Field(default=None, description="Varför, när status inte är 2xx.")
    connected: station.ConnectReply | None = None
    snapshot: station.Snapshot | None = None
    reply: station.Reply | None = None
    revision: int | None = Field(default=None, ge=0)
    overview: station.Overview | None = None
    map_icons: list[MapIcon] = Field(default_factory=list, exclude_if=lambda icons: not icons)
    map_photo: str | None = Field(
        default=None, max_length=4 * ((ICON_BYTES + 2) // 3), exclude_if=lambda value: value is None
    )


# --- Push (SYNK-05, F20) -----------------------------------------------------------------------


class Push(Contract):
    """En notis till en telefon. Pi:n har ingen nyckel till Apple, så den skickar sina notiser
    till molnet, som skickar dem vidare: push går samma väg som reläet (SYNK-11)."""

    token: station.PushToken
    notice: station.Notice


class PushBatch(Contract):
    pushes: list[Push] = Field(default_factory=list, max_length=500)


# --- Stationspaketen (SYNK-06, SYNK-12, SYNK-18, H71, SYNK-30) -----------------------------------


class StationPackage(Contract):
    """Hela stationspaketet från TKL: utsidan, som går vidare till en träff eller en Pi, och
    insidan, som stannar hos ägaren. Synk sparar insidan som den kom, utan att läsa den."""

    station_id: Id
    outside: StationOutside
    inside: dict[str, object] = Field(
        default_factory=dict, description="Spårplan, signaler och adresser: TKL:s egna."
    )

    @model_validator(mode="after")
    def _same_station(self) -> StationPackage:
        if self.outside.station_id != self.station_id:
            raise ValueError("Utsidan hör till en annan station.")
        return self


class StationVersionInfo(Contract):
    station_id: Id
    version: int = Field(ge=1)
    saved: datetime
    checksum: str = Field(pattern=r"^[0-9a-f]{64}$")
    name: Text


class StationVersions(Contract):
    """Ägarens privata versioner av stationen, den senaste sist."""

    station_id: Id
    versions: list[StationVersionInfo] = Field(default_factory=list)


class SharedStation(Contract):
    """En station som någon annan äger och har delat med personen i TrainMeet ID (KONTO-03,
    KONTO-36): den senaste versionen, vem som äger den, och om personen får spara nya."""

    station: StationVersionInfo
    owner_name: Text
    may_edit: bool = Field(description="Redigera i ID; annars titta.")


class StationList(Contract):
    """Ägarens stationer i Synk (TKL5, TKLMOLN-02): den senaste versionen av var och en, för
    Dina stationer i TKL i molnet. Bara den som ID:s token säger, och det andra har delat med
    personen."""

    stations: list[StationVersionInfo] = Field(default_factory=list, max_length=500)
    shared: list[SharedStation] | None = Field(
        default_factory=list,
        max_length=500,
        description="Delade med personen; null när TrainMeet ID inte svarade.",
    )


class StationShare(Contract):
    """Sidan i TrainMeet ID där ägaren delar stationen med en person (KONTO-36)."""

    page: str = Field(pattern=r"^https?://[^\s]+$", max_length=500)


# --- Träffarna genom reläet (TKLMOLN-03, TKLMOLN-06) ------------------------------------------


class RelayWay(StrEnum):
    """Hur molnets TKL når träffen."""

    HERE = "here"  # molnhubben kör träffen själv: anslut direkt, som förut
    RELAY = "relay"  # en Pi leder träffen: anslut genom molnhubbens relä till Pi:n
    NONE = "none"  # träffen körs inte just nu, eller Pi:n är inte ansluten till molnet


class RelayMeet(Contract):
    """En träff som kontot kan ansluta en station till, enligt rollerna i TrainMeet ID (#78 del
    b): träffarna i personens klubbar som molnhubben har. Nyckeln och adressen till Pi:n följer
    aldrig med; reläet nås under molnhubbens egen adress."""

    meet: Id = Field(description="Hubbens träff.")
    meet_name: Text
    club_name: Text | None = None
    starts_on: date | None = None
    ends_on: date | None = None
    way: RelayWay
    hub_name: Text | None = Field(default=None, description="Hubben som leder träffen.")
    relay: str | None = Field(
        default=None,
        pattern=r"^/relay/[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$",
        description="Sökvägen till reläet under molnhubbens adress, när en Pi leder träffen.",
    )


class RelayMeets(Contract):
    meets: list[RelayMeet] = Field(default_factory=list, max_length=200)


class PiLoginStart(Contract):
    """Logga in med TrainMeet ID på träffens Pi (KONTO-11, #78): the Pi asks its cloud hub,
    with its key, to log someone in, and says where the browser comes back."""

    back: str = Field(
        max_length=300, description="Pi:ns /api/hub/id/back, som webbläsaren ser den."
    )


class PiLoginStarted(Contract):
    attempt: Text = Field(description="Försöket, som Pi:n hämtar biljetten med.")
    address: str = Field(description="Molnhubbens inloggning med ID, för webbläsaren.")


class PiTicket(Contract):
    """Biljetten för Pi:n, en gång, och ID:s publika nycklar att kontrollera den med
    (KONTO-11, KONTO-37). Skrivs aldrig i loggen."""

    ticket: str
    issuer: str
    keys: dict[str, Any]


class PiRolesAsk(Contract):
    """Pi:n med internet frågar molnhubben vilka roller ID ger nu den som loggade in med
    biljetten (KONTO-37, ID8). Biljetten visar vem och för vilken Pi. Skrivs aldrig i loggen."""

    ticket: str = Field(max_length=4000)


class PiRoles(Contract):
    """Rollerna nu, per träff i ID som i biljetten: en roll som tagits bort i ID gäller inte
    längre på Pi:n när den har internet (KONTO-37, ID8)."""

    roles: dict[str, list[str]]
    gone: bool = Field(
        default=False,
        description="Kontot är borttaget i TrainMeet ID (KONTO-31): personen loggas ut på Pi:n.",
    )


class PiPeopleAsk(Contract):
    """Pi:n frågar molnhubben om någon den har uppgifter om har tagit bort sitt konto medan den
    var utan internet (KONTO-31, #345). Bara Pi:n med sin nyckel frågar."""

    keys: list[Annotated[str, Field(max_length=100)]] = Field(
        max_length=100,
        description="Namnen på nycklarna (kid) som Pi:n har från det TrainMeet ID biljetterna kom "
        "ifrån. Molnhubben svarar bara för sitt eget ID.",
    )
    people: list[UUID] = Field(max_length=500)


class PiPeopleGone(Contract):
    """De av personerna som inte längre har något konto i TrainMeet ID."""

    gone: list[UUID]

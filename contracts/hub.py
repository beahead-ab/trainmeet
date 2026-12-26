"""Den här hubben: the hub's name, first start and the local login (H52, section 11).

Until TrainMeet ID (step 6), the local administrator is the one who chose the PIN at first
start. A session works as an HttpOnly cookie in the pages and as Authorization: Bearer for the
Drift API.
"""

from __future__ import annotations

from datetime import date, datetime
from enum import StrEnum
from typing import Annotated, Literal

from pydantic import Field, StringConstraints

from contracts.common import Contract, HubLanguage, Text
from contracts.id import MeetRole

PIN = Field(pattern=r"^[0-9]{6,12}$", description="6–12 siffror. Skrivs aldrig ut i loggen.")


class HubInfo(Contract):
    name: Text
    default_language: HubLanguage | None = Field(
        default_factory=lambda: None,
        description="Hubbens grundspråk, om ett har valts. Annars används webbläsarens språk.",
    )
    set_up: bool = Field(description="Har hubben fått namn och PIN vid första start?")
    logged_in: bool
    admin: bool = Field(
        default=False,
        description="Inloggad med hubbens PIN (H18): får göra allt, också hubbens inställningar.",
    )
    meet_role: MeetRole | None = Field(
        default=None,
        description="Insläppt med en engångskod (H56): rollen på träffen som kör, och bara där.",
    )
    may_run: bool = Field(
        default=False,
        description="Får köra träffen som kör i Drift: hubbens PIN, insläppt som trafikledare "
        "(H56), eller Administratör eller Trafikledare på träffen i TrainMeet ID (#78).",
    )
    person: Text | None = Field(
        default=None,
        description="Inloggad med TrainMeet ID (#78): namnet för sidhuvudet (S1), aldrig adressen.",
    )
    id_login: bool = Field(
        default=False, description="Har hubben inloggning med TrainMeet ID (#78, KONTO-27)?"
    )
    ticket_name: Text | None = Field(
        default=None,
        description="På träffens Pi: vems biljett från ID webbläsaren har, för Logga in igen "
        "utan internet (KONTO-11, KONTO-37).",
    )
    tokens: int | None = Field(
        default=None,
        description="Saldot (TOKEN-01): tokens kvar på personens eget konto i TrainMeet ID, för "
        "den som är inloggad med ID i molnhubben; null annars, eller när ID inte svarar.",
    )
    tokens_url: str | None = Field(
        default=None, description="Tokens i TrainMeet ID, där saldot syns och fler köps."
    )
    help_url: str | None = Field(
        default=None,
        description="Hjälp och fel i TrainMeet ID (KONTO-06), för den som är inloggad med ID.",
    )


class SetUp(Contract):
    """First start: only possible while the hub has no PIN."""

    name: str = Field(min_length=1, max_length=40)
    pin: str = PIN


class LogIn(Contract):
    pin: str = PIN


class CodeLogIn(Contract):
    """Logga in med en engångskod från trafikledningen (H56, F18)."""

    code: str = Field(pattern=r"^[0-9]{6}$", description="Sex siffror. Skrivs aldrig ut i loggen.")


class OneTimeCodeRequest(Contract, extra="forbid"):
    """Släpp in en person (H56): trafikledningen ger koden under Klienter i Drift, som
    Trafikledare, eller under Förare som Lokledare (LOK-30, LF17). Rollen gäller hela den
    aktuella körningen. För en enskild driftplats godkänns i stället klienten i Klienter.
    Okända avgränsningar får aldrig falla bort och ge en bredare roll."""

    name: str | None = Field(
        default=None,
        max_length=40,
        description="Vem koden är till, om trafikledaren vill skriva det. Syns i listan.",
    )
    role: Literal["dispatcher", "loco_lead"] = Field(
        default="dispatcher", description="Rollen koden ger: Trafikledare eller Lokledare."
    )


class OneTimeCode(Contract):
    """Engångskoden (H56, KONTO-19): sex siffror, en gång, i 15 minuter, för träffen som kör.
    Den ger högst trafikledarens egen roll."""

    code: Text = Field(description="Visas en gång. Hubben sparar bara ett kontrollvärde.")
    role: MeetRole
    expires: datetime


class GivenCode(Contract):
    """En engångskod i historiken (KONTO-19): vem den var till, rollen, tiden och läget. Aldrig
    koden eller dess kontrollvärde, så att ingen kan hämta den igen. Raderna finns så länge
    träffen kör, högst sju dygn, som inloggningarna."""

    name: Text | None = None
    role: MeetRole
    given: datetime
    expires: datetime = Field(description="Koden gäller en gång, i 15 minuter.")
    state: Literal["waiting", "used", "expired", "removed"] = Field(
        description="Väntar, använd, utgången, eller använd och sedan borttagen av trafikledningen."
    )
    used: datetime | None = None
    removed: datetime | None = None


class LetIn(Contract):
    """Insläppt med engångskod: vem och tills när, aldrig koden eller nyckeln. Rollen gäller
    tills träffen slutar eller trafikledningen tar bort den (H56). Inloggningen har dessutom
    en tidsgräns på sju dygn i nuvarande Hubb."""

    person: Text = Field(description="Ett kort id för inloggningen, för att kunna ta bort den.")
    name: Text | None = None
    role: MeetRole
    since: datetime
    until: datetime = Field(
        description="Inloggningens senaste sluttid, även om träffen fortsätter."
    )


class LoggedOut(Contract):
    """Logga ut. Var det en inloggning med ID går webbläsaren till ID och loggar ut där också
    (KONTO-01), och kommer sedan tillbaka."""

    logout_url: str | None = None


class Rename(Contract):
    """På den här hubben (SYNK-07): hubbens namn, som det syns i sidhuvudet och för molnet."""

    name: str = Field(min_length=1, max_length=40)


class LanguageChange(Contract, extra="forbid"):
    """Grundspråk på den här hubben (SYNK-07, ST10). Tomt värde återgår till webbläsarens språk."""

    language: HubLanguage | None


class PinChange(Contract):
    """Byt PIN (SYNK-07): den nuvarande först. Alla andra inloggningar slutar gälla."""

    pin: str = PIN
    new_pin: str = PIN


class Session(Contract):
    session_key: Text = Field(
        description="Visas en gång. Gäller 12 timmar med PIN, med en engångskod tills träffen "
        "slutar eller rollen tas bort (H56), som längst sju dygn. Utloggning avslutar direkt."
    )


class AiFormat(StrEnum):
    """Which API the service talks (H59): the ordinary chat API, or Claude's own."""

    CHAT = "chat"
    CLAUDE = "claude"


class AiService(Contract):
    """Egen AI (H58): the service the hub transcribes scanned pages and pictures with. The key
    is never shown again: only that one is set."""

    format: AiFormat
    address: Text = Field(description="Tjänstens adress, till exempel https://api.anthropic.com.")
    model: Text
    key_set: bool
    checked: datetime | None = Field(
        default=None, description="När hubben senast provade att modellen läser bilder (H70)."
    )


class AiServiceChange(Contract):
    """Koppla in egen AI. The hub checks that the model reads an image before it is saved."""

    format: AiFormat
    address: str = Field(min_length=8, max_length=300)
    model: str = Field(min_length=1, max_length=120)
    key: str | None = Field(
        default=None,
        min_length=1,
        max_length=500,
        description="Skickas när den läggs in eller byts; annars står den kvar. Visas aldrig igen.",
    )


class Version(Contract):
    """What runs (GET /api/version): the version, the hub's name and the change it was built
    from. A local build has no commit and no pull request."""

    product: Text
    version: Text
    hub_name: Text
    commit: str | None = Field(default=None, pattern=r"^[0-9a-f]{7,40}$")
    pr: int | None = Field(default=None, ge=1)
    title: str | None = Field(default=None, max_length=500)
    built: datetime | None = None
    pr_url: str | None = Field(default=None, description="Ändringen på GitHub.")
    commit_url: str | None = Field(default=None, description="Committen på GitHub.")


# --- Pi:ns nät (SYNK-07, SYNK-26, H45) ----------------------------------------------------------

WifiSecurity = Literal["open", "wpa2", "wpa3"]


class WifiProfile(Contract):
    """Ett sparat Wi-Fi på Pi:n. Lösenordet finns bara hos NetworkManager och kommer aldrig hit."""

    uuid: Text
    ssid: str
    security: Literal["open", "wpa2", "wpa3", "unsupported"]
    hidden: bool
    priority: int
    autoconnect: bool
    active: bool
    editable: bool = Field(
        description="Kan hanteras här: inte företagsnät, hotspot eller liknande."
    )


class WifiDevice(Contract):
    interface: Text
    state: int
    uuid: str = Field(description="Profilen som är ansluten, eller tomt.")
    addresses: list[str]


class WifiNearby(Contract):
    ssid: str
    security: list[str]
    signal: int
    interface: Text


class WifiTrial(Contract):
    """Ett nytt nät provas: behåll det innan tiden är ute, annars går Pi:n tillbaka (H45)."""

    uuid: Text
    interface: Text
    remaining: int = Field(ge=0, description="Sekunder kvar av de 90.")
    token: str | None = Field(default=None, description="Bara till den som startade provet.")


class WifiStatus(Contract):
    """Pi:ns eget nät, inte träffens Wi-Fi som visas för deltagarna."""

    supported: bool
    reason: Text | None = None
    profiles: list[WifiProfile] = Field(default_factory=list)
    devices: list[WifiDevice] = Field(default_factory=list)
    nearby: list[WifiNearby] = Field(default_factory=list)
    radio_enabled: bool = False
    recovering: bool = Field(default=False, description="NetworkManager går tillbaka just nu.")
    trial: WifiTrial | None = None
    can_manage: bool = Field(
        default=False,
        description="Ändringar görs bara i webbläsaren på Pi:n eller över HTTPS, så att ett "
        "lösenord aldrig går okrypterat över träffens nät.",
    )


class WifiProfileChange(Contract):
    """Spara ett nät. Utan lösenord behålls det sparade, om SSID och säkerhet är desamma."""

    uuid: Text | None = None
    ssid: str = Field(min_length=1, max_length=32)
    security: WifiSecurity
    password: str = Field(default="", max_length=63, description="Skrivs aldrig ut.")
    hidden: bool = False


class WifiAction(Contract):
    """Det övriga: sök (interface), ta bort (uuid), ordning (uuids), anslut nu (uuid och
    interface), behåll eller återställ (token)."""

    uuid: Text | None = None
    uuids: list[str] | None = Field(default=None, max_length=32)
    interface: Text | None = None
    token: Text | None = None


# --- Uppdateringen (SYNK-23) ---------------------------------------------------------------------


class UpdateStatus(Contract):
    """Uppdateringen på Pi:n: Ny version finns, på knapptryck och aldrig under en träff. Pi:n
    hämtar det senaste Pi-paketet, provar det och går tillbaka om hubben inte svarar."""

    available: bool = Field(description="Hubben kan uppdatera sig själv: en Pi med installationen.")
    reason: Text | None = None
    build: Text | None = Field(default=None, description="Ändringen som körs nu.")
    state: (
        Literal["checking", "downloading", "installing", "restarting", "done", "current", "failed"]
        | None
    ) = None
    message: Text | None = None
    at: datetime | None = None
    meet_running: bool = Field(default=False, description="En träff pågår: då uppdateras inget.")
    meet_until: date | None = Field(
        default=None, description="Träffens sista dag, när den pågår enligt sina datum."
    )
    latest: Text | None = Field(
        default=None, description="Ändringen i det senaste Pi-paketet, när Pi:n kunde se den."
    )
    newer: bool = Field(default=False, description="Ny version finns (SYNK-19).")
    checked: datetime | None = Field(default=None, description="När Pi:n senast såg efter.")


# --- Deltagarna (DELT-01–DELT-20): träffens Wi-Fi, och det deltagarsidan får visa (S8) --------


class MeetWifi(Contract):
    """Träffens Wi-Fi (H45, SYNK-26): det deltagarna och skärmarna visar, inte Pi:ns eget nät.
    Inget namn: träffens Wi-Fi delas inte."""

    name: str = Field(default="", max_length=32, description="Nätverkets namn. Tomt: delas inte.")
    open: bool = Field(default=False, description="Öppet nät, utan lösenord.")
    has_password: bool = Field(default=False, description="Ett lösenord är inlagt.")
    qr_revision: str | None = Field(
        default_factory=lambda: None,
        exclude_if=lambda value: value is None,
        pattern=r"^[a-f0-9]{24}$",
        description="Förhandsvisningens bildnummer, samma som för deltagarna.",
    )


class MeetWifiChange(Contract):
    """Ändra träffens Wi-Fi. Utan nytt lösenord står det som var kvar, så länge namnet finns."""

    name: str = Field(default="", max_length=32)
    open: bool = False
    password: Annotated[str, StringConstraints(strip_whitespace=False)] | None = Field(
        default=None,
        description="8–63 tecken. Skrivs aldrig ut i loggen och skickas aldrig tillbaka hit.",
    )


class SharedWifi(Contract):
    """Träffens Wi-Fi som deltagarna ser det, på träffens nät eller inloggade (S8)."""

    name: Text
    open: bool
    password: str | None = Field(
        default=None,
        description="Lösenordet, när ett är inlagt: det boxen och telefonen frågar efter.",
    )
    qr_revision: str | None = Field(
        default_factory=lambda: None,
        exclude_if=lambda value: value is None,
        pattern=r"^[a-f0-9]{24}$",
        description="Slumpat bildnummer för Wi-Fi-koden. Byts när nätet sparas.",
    )


class Participant(Contract):
    """Det deltagarsidan får visa den som tittar (S1, S8). Klockan, banan och nästa händelser
    läses i Driftens API, som skärmarna (H72); här står bara det som beror på var man är."""

    full: bool = Field(
        description="På träffens nät eller inloggad: namn, foton och träffens Wi-Fi visas (S8)."
    )
    logged_in: bool = False
    wifi: SharedWifi | None = Field(
        default=None, description="Träffens Wi-Fi, bara när full är sant och ett nät är inlagt."
    )
    link: Text | None = Field(
        default=None,
        description=(
            "Länken till träffen över internet: molnhubben som följer Pi:n. Tom när hubben inte "
            "är kopplad till molnet; då gäller hubbens egen adress, på träffens nät."
        ),
    )


# On clock-source, tellurian and tellurian/log, send Nu's public run_key
# as X-TrainMeet-Run (optional for older clients). On 412, read Nu and choose
# again. Existing connection settings are saved per meet, never per run.
class ClockSource(StrEnum):
    """Träffens klocka (F12): Drifts egen, eller FastClock som Drift följer."""

    DRIFT = "drift"
    FASTCLOCK = "fastclock"


class ClockSourceSettings(Contract):
    """Klockan for the meet that runs, as Trafikledningen sees it. The password is never
    shown, only whether there is one."""

    meet: Text
    source: ClockSource
    clock_name: str = Field(max_length=100)
    url: str = Field(max_length=255, description="FastClocks adress, en publik HTTPS-adress.")
    user: str = Field(max_length=100, description="För start och stopp härifrån; tomt: bara följa.")
    has_password: bool
    poll_interval: int = Field(ge=2, le=30, description="Sekunder mellan läsningarna.")


class ClockSourceChange(Contract):
    """Byt klocka. FastClock is read before it is saved; without a password the one kept is
    used, unless the clock, the user or the address is another."""

    source: ClockSource
    clock_name: str = Field(default="", max_length=100)
    url: str = Field(default="https://fastclock.azurewebsites.net", max_length=255)
    user: str = Field(default="", max_length=100)
    password: str | None = Field(default=None, max_length=256)
    poll_interval: int = Field(default=2, ge=2, le=30)


class TellurianMode(StrEnum):
    """Tellurian Dispatch (T10): av, eller i skugga. Läget där Tellurian bestämmer finns inte
    än (T222)."""

    OFF = "off"
    SHADOW = "shadow"


class TellurianSettings(Contract):
    """Tellurian Dispatch for the meet that runs (IMPORT-06, IMPORT-34). Av är förval."""

    meet: Text
    mode: TellurianMode
    address: str = Field(
        max_length=255, description="Tellurians adress på träffens nät, bara schema, värd och port."
    )
    test_instance: bool = Field(
        description="En testinstans: en publik adress eller den här datorn får användas."
    )
    simulator: str | None = Field(
        default=None, description="Simulatorns adress, i testmiljön; tomt annars."
    )


class TellurianChange(Contract):
    """Slå på skuggan: Tellurian is read once before it is saved."""

    mode: TellurianMode
    address: str = Field(default="", max_length=255)
    test_instance: bool = False

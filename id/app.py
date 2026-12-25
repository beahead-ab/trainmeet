"""ID's API and web app (#67), next to Keycloak at the same address.

    uv run uvicorn id.app:app --port 8002     (settings in id/settings.py)

Keycloak answers /realms/ and /resources/; everything else at the address comes here: the API
under /api/id/1 (contracts/id.py) and the web app's pages (apps/id).
"""

# No "from __future__ import annotations": FastAPI must see the local Person and App aliases.
import logging
import os
import re
import threading
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated, Final, Protocol
from uuid import UUID

import httpx
from fastapi import Cookie, Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    PlainTextResponse,
    RedirectResponse,
)
from starlette.middleware.base import BaseHTTPMiddleware

from contracts.driver_card import SavedDriver, SaveDriver
from contracts.id import (
    Access,
    AccountExport,
    Answer,
    Club,
    Clubmate,
    ClubName,
    ClubPage,
    ClubRoleChange,
    FleetAccess,
    FleetInvite,
    FleetPage,
    Grant,
    HelpRequest,
    HelpSent,
    Invitation,
    Invite,
    Meet,
    MeetGrant,
    MeetPage,
    NewMeet,
    OwnedResource,
    PeopleAsk,
    PeopleGone,
    Problem,
    ProblemCode,
    RemovalPlan,
    RemoveAccount,
    Removed,
    RemovedSession,
    Resource,
    ResourceAccess,
    ResourceId,
    ResourceKept,
    ResourceKind,
    ResourcePage,
    ReviewerGrant,
    Session,
    SharedKind,
    Switcher,
    Ticket,
    TicketKeys,
    TicketRequest,
    Version,
)
from contracts.tokens import (
    SEARCH_APPS,
    MeterAnswer,
    MeterRead,
    MeterSearch,
    MeterSearchAnswer,
    MeterSearchState,
    OwnAiChange,
    OwnAiState,
    OwnerPage,
    TokenBalance,
    TokenCheckout,
    TokenDraw,
    TokenOwner,
    TokenPurchase,
    TokenReservation,
    TokenReserve,
    TokenSettings,
    TokenShop,
    TokenUse,
)
from id import driver_cards, migrate
from id import login as id_login
from id.accounts import Accounts
from id.db import Database
from id.help import HelpDesk, HelpMailer
from id.mail import SmtpMailer
from id.meter import AnthropicClaude, Claude, Meter
from id.meter import settings_from as meter_settings
from id.own_ai import OwnAis, OwnReader, sealer
from id.owner import Owner, owners_from
from id.roles import Asker, Mailer, Refused, Roles
from id.search import AnthropicSearch, Searcher
from id.search import settings_from as search_settings
from id.settings import Settings, from_env
from id.shop import Shop, ShopSettings
from id.shop import settings_from as stripe_settings
from id.tickets import Tickets
from id.tokens import Tokens, owner_from

LOGGER = logging.getLogger("id")
API = "/api/id/1"

CONTENT_SECURITY_POLICY: Final = (
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; "
    "font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; "
    "frame-ancestors 'none'; object-src 'none'"
)
SECURITY_HEADERS: Final = {
    "Content-Security-Policy": CONTENT_SECURITY_POLICY,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "X-Frame-Options": "DENY",
}
NO_WEB_APP = """<!doctype html>
<html lang="sv"><meta charset="utf-8"><title>TrainMeet ID</title>
<h1>TrainMeet ID</h1><p>Webbappen är inte byggd. Kör <code>npm run build</code>.</p>
</html>
"""

SessionCookie = Annotated[str | None, Cookie(alias=id_login.COOKIE)]
AttemptCookie = Annotated[str | None, Cookie(alias=id_login.ATTEMPT_COOKIE)]


class AllMail(Mailer, HelpMailer, Protocol):
    """Invitations and Hjälp och fel, from the same mail server."""


class SecurityHeaders(BaseHTTPMiddleware):
    async def dispatch(
        self, request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        response = await call_next(request)
        for key, value in SECURITY_HEADERS.items():
            response.headers.setdefault(key, value)
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "private, no-store"
        return response


def create_app(
    settings: Settings | None = None,
    *,
    http: httpx.Client | None = None,
    mailer: AllMail | None = None,
    claude: Claude | None = None,
    shop_settings: ShopSettings | None = None,
    owners_file: Path | None = None,
    searcher: Searcher | None = None,
) -> FastAPI:
    """The app. The tests give a pretend Keycloak (http), a pretend mail server, a pretend
    Claude for the meter and a pretend web search."""
    settings = settings if settings is not None else from_env()
    owners_file = owners_file if owners_file is not None else owners_from()
    db = Database(settings.database_url)
    http = http if http is not None else httpx.Client(timeout=10.0)
    login = id_login.Login(db, settings, http)
    mail: AllMail = mailer if mailer is not None else SmtpMailer(settings.smtp)
    roles = Roles(db, mail, settings.public_url)
    tickets = Tickets(db, roles, settings.public_url)
    owner = Owner(
        db,
        owners_file,
        alarm=lambda to, subject, body: mail.help(to, to, subject, body),
    )
    tokens = Tokens(db, caps=owner.caps)
    if claude is None and (metered := meter_settings()) is not None:
        claude = AnthropicClaude(metered)
    own_ais = OwnAis(db, tokens, sealer(settings.secret), http)

    def own_ai_for(owner: TokenOwner) -> OwnReader | None:
        found = own_ais.for_owner(owner)
        return OwnReader(found, http) if found else None

    # The web search goes to Anthropic's own API, as the readings do (TOKEN-30, C40); without
    # the key's file it is off, and says so (CAT-219).
    if searcher is None and (searching := search_settings()) is not None:
        searcher = AnthropicSearch(searching)
    meter = Meter(db, tokens, claude, own_ai_for, budget=owner, searcher=searcher)
    shop = Shop(
        db,
        tokens,
        shop_settings if shop_settings is not None else stripe_settings(),
        http,
        settings.public_url,
    )
    help_desk = HelpDesk(mail, settings.support)
    accounts = Accounts(settings, http, roles)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        if settings.migrate == "auto":
            migrate.migrate(settings.database_url)
        elif missing := migrate.check(settings.database_url):
            names = ", ".join(f"{m.version:04d}_{m.name}" for m in missing)
            raise migrate.MigrationError(f"Databasen saknar migrationer: {names}.")
        db.open()
        stop = threading.Event()
        worker = threading.Thread(target=accounts.retry, args=(stop,), daemon=True)
        if settings.hubs:
            worker.start()
        LOGGER.info("ID:s API startar.")
        try:
            yield
        finally:
            stop.set()
            if worker.is_alive():
                worker.join(timeout=8)
            db.close()

    app = FastAPI(
        title="TrainMeet ID",
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        lifespan=lifespan,
    )
    app.add_middleware(SecurityHeaders)

    @app.exception_handler(Refused)
    def refused(_: Request, error: Refused) -> JSONResponse:
        problem = Problem(code=error.code, message=error.message)
        return JSONResponse(problem.model_dump(mode="json"), status_code=error.status)

    def asker(session: SessionCookie = None) -> Asker:
        account = login.account(session)
        if account is None:
            raise Refused(401, ProblemCode.LOGIN, "Logga in först.")
        return Asker(id=account.id, email=account.email)

    Person = Annotated[Asker, Depends(asker)]

    def app_client(authorization: Annotated[str | None, Header()] = None) -> str:
        app_name = login.app(authorization)
        if app_name is None:
            raise Refused(401, ProblemCode.LOGIN, "En app frågar med sin token från ID.")
        return app_name

    App = Annotated[str, Depends(app_client)]

    @app.get("/api/version")
    def version() -> Version:
        commit = os.environ.get("TRAINMEET_COMMIT", "").strip().lower()
        return Version(commit=commit if re.fullmatch(r"[0-9a-f]{7,40}", commit) else None)

    @app.get("/healthz", response_class=PlainTextResponse)
    def healthz() -> PlainTextResponse:
        if not db.ping():
            return PlainTextResponse("databasen svarar inte", status_code=503)
        return PlainTextResponse("ok")

    # --- The session ------------------------------------------------------------------------

    @app.get(API + "/session")
    def get_session(session: SessionCookie = None) -> Session:
        account = login.account(session)
        apps = roles.switcher(account.id).apps if account else []
        return Session(
            account=account, apps=apps, owner=bool(account and owner.is_owner(account.email))
        )

    @app.delete(API + "/session")
    def log_out(response: Response, session: SessionCookie = None) -> Session:
        id_token = login.end_session(session)
        response.delete_cookie(id_login.COOKIE, path="/")
        return Session(logout_url=login.logout_address(id_token) if id_token else None)

    @app.get(API + "/login", response_class=RedirectResponse, status_code=303)
    def log_in(request: Request, next: str | None = None, lang: str | None = None) -> Response:
        started = login.start(id_login.safe_next(next), lang)
        response = RedirectResponse(started.address, status_code=303)
        response.set_cookie(
            id_login.ATTEMPT_COOKIE,
            started.key,
            max_age=id_login.ATTEMPT_SECONDS,
            httponly=True,
            secure=request.url.scheme == "https",
            samesite="lax",
            path=id_login.ATTEMPT_PATH,
        )
        return response

    @app.get(API + "/login/callback", response_class=RedirectResponse, status_code=303)
    def login_callback(
        request: Request,
        attempt: AttemptCookie = None,
        code: str | None = None,
        state: str | None = None,
        error: str | None = None,
    ) -> Response:
        try:
            account, id_token, next_path = login.finish(attempt, state, code, error)
        except id_login.LoginFailed as failed:
            LOGGER.warning("Inloggningen gick inte: %s", failed)
            response = RedirectResponse(failed.back, status_code=303)
        else:
            roles.seen(account)
            response = RedirectResponse(next_path, status_code=303)
            response.set_cookie(
                id_login.COOKIE,
                login.start_session(account, id_token),
                max_age=int(id_login.SESSION_LIFETIME.total_seconds()),
                httponly=True,
                secure=request.url.scheme == "https",
                samesite="lax",
                path="/",
            )
        response.delete_cookie(id_login.ATTEMPT_COOKIE, path=id_login.ATTEMPT_PATH)
        return response

    # --- Clubs (KONTO-02, KONTO-35) -----------------------------------------------------------

    @app.get(API + "/clubs")
    def clubs(person: Person) -> list[Club]:
        return roles.clubs(person)

    @app.post(API + "/clubs", status_code=201)
    def create_club(body: ClubName, person: Person) -> Club:
        return roles.create_club(person, body.name)

    @app.get(API + "/clubs/{club}")
    def club_page(club: UUID, person: Person) -> ClubPage:
        return roles.club_page(person, club)

    @app.post(API + "/clubs/{club}/invitations", status_code=201)
    def invite_to_club(club: UUID, body: Invite, person: Person) -> Invitation:
        return roles.invite_to_club(person, club, body.email)

    @app.put(API + "/clubs/{club}/members/{member}")
    def change_role(club: UUID, member: UUID, body: ClubRoleChange, person: Person) -> ClubPage:
        return roles.change_role(person, club, member, body.role)

    @app.delete(API + "/clubs/{club}/members/{member}", response_model=None)
    def remove_member(club: UUID, member: UUID, person: Person) -> ClubPage | Response:
        page = roles.remove_member(person, club, member)
        return page if page is not None else Response(status_code=204)

    # --- Fleets (CAT-44, KONTO-29) ------------------------------------------------------------

    @app.get(API + "/fleets")
    def my_fleets(person: Person) -> list[FleetAccess]:
        """Only this account's effective rights, as in Catalog. No sharing details."""
        return roles.fleets_for(person.id)

    @app.get(API + "/fleets/{owner}")
    def fleet_page(owner: UUID, person: Person) -> FleetPage:
        return roles.fleet_page(person, owner)

    @app.post(API + "/fleets/{owner}/invitations", status_code=201)
    def invite_to_fleet(owner: UUID, body: FleetInvite, person: Person) -> Invitation:
        return roles.invite_to_fleet(person, owner, body.email, body.role)

    @app.get(API + "/resources")
    def my_resources(person: Person) -> list[ResourceAccess]:
        return roles.resources_for(person.id)

    @app.get(API + "/resources/{kind}/{resource}")
    def resource_page(kind: SharedKind, resource: ResourceId, person: Person) -> ResourcePage:
        return roles.resource_page(person, kind, resource)

    @app.post(API + "/resources/{kind}/{resource}/invitations", status_code=201)
    def invite_to_resource(
        kind: SharedKind, resource: ResourceId, body: FleetInvite, person: Person
    ) -> Invitation:
        return roles.invite_to_resource(person, kind, resource, body.email, body.role)

    @app.delete(API + "/grants/{grant}")
    def remove_grant(grant: UUID, person: Person) -> Removed:
        return roles.remove_grant(person, grant)

    # --- Meets (ID10) -------------------------------------------------------------------------

    @app.post(API + "/clubs/{club}/meets", status_code=201)
    def create_meet(club: UUID, body: NewMeet, person: Person) -> Meet:
        return roles.create_meet(person, club, body)

    @app.get(API + "/meets")
    def meets(person: Person) -> list[Meet]:
        return roles.meets(person)

    @app.get(API + "/meets/{meet}")
    def meet_page(meet: UUID, person: Person) -> MeetPage:
        return roles.meet_page(person, meet)

    @app.put(API + "/meets/{meet}")
    def change_meet(meet: UUID, body: NewMeet, person: Person) -> MeetPage:
        return roles.change_meet(person, meet, body)

    @app.delete(API + "/meets/{meet}")
    def remove_meet(meet: UUID, person: Person) -> Removed:
        return roles.remove_meet(person, meet)

    @app.post(API + "/meets/{meet}/grants")
    def give_at_meet(meet: UUID, body: MeetGrant, person: Person) -> MeetPage:
        return roles.give_at_meet(person, meet, body)

    # --- Removing the account (KONTO-31, ID7, ID13) --------------------------------------------

    @app.get(API + "/account/removal")
    def removal_plan(person: Person) -> RemovalPlan:
        return accounts.plan(person)

    @app.get(API + "/account/export", response_model=AccountExport)
    def export(session: SessionCookie = None) -> JSONResponse:
        account = login.account(session)
        if account is None:
            raise Refused(401, ProblemCode.LOGIN, "Logga in först.")
        file = accounts.export(Asker(id=account.id, email=account.email), account)
        file = file.model_copy(update={"tokens": tokens.balances_for(account.id)[0]})
        return JSONResponse(
            file.model_dump(mode="json"),
            headers={
                "Content-Disposition": 'attachment; filename="trainmeet-mina-uppgifter.json"',
                "Cache-Control": "no-store",
            },
        )

    @app.post(API + "/account/remove")
    def remove_account(body: RemoveAccount, response: Response, person: Person) -> RemovedSession:
        pending = accounts.remove(person)
        response.delete_cookie(id_login.COOKIE, path="/")
        return RemovedSession(hub_removal_pending=pending)

    # --- Hjälp och fel (KONTO-06, ID9) ---------------------------------------------------------

    @app.post(API + "/help")
    def send_help(body: HelpRequest, session: SessionCookie = None) -> HelpSent:
        account = login.account(session)
        if account is None:
            raise Refused(401, ProblemCode.LOGIN, "Logga in först.")
        return help_desk.send(account, body)

    # --- Invitations --------------------------------------------------------------------------

    @app.get(API + "/invitations")
    def invitations(person: Person) -> list[Invitation]:
        return roles.invitations_for(person)

    @app.post(API + "/invitations/{invitation}/answer")
    def answer(invitation: UUID, body: Answer, person: Person) -> Invitation:
        return roles.answer(person, invitation, body.accept)

    @app.delete(API + "/invitations/{invitation}")
    def withdraw(invitation: UUID, person: Person) -> Removed:
        return roles.withdraw(person, invitation)

    # --- The apps (KONTO-34) ------------------------------------------------------------------

    def card_owner(authorization: Annotated[str | None, Header()] = None) -> UUID:
        return driver_cards.owner(login, authorization)

    CardOwner = Annotated[UUID, Depends(card_owner)]

    @app.get(API + "/apps/driver-profile")
    def read_card(person: CardOwner, response: Response) -> SavedDriver:
        response.headers["Cache-Control"] = "no-store"
        return driver_cards.read(db, person)

    @app.post(API + "/apps/driver-profile")
    def keep_card(person: CardOwner, body: SaveDriver, response: Response) -> SavedDriver:
        response.headers["Cache-Control"] = "no-store"
        return driver_cards.keep(db, person, body)

    @app.get(API + "/apps/access")
    def access(person: UUID, resource: str, _: App) -> Access:
        kind, _sep, ident = resource.partition(":")
        try:
            wanted = Resource(kind=ResourceKind(kind), id=ident)
        except ValueError as error:
            raise HTTPException(status_code=422, detail="resource är kind:id.") from error
        return roles.access(person, wanted)

    @app.post(API + "/apps/gone")
    def gone(body: PeopleAsk, app_name: App) -> PeopleGone:
        """Whose account is gone (KONTO-31), asked by the Hub for a meet's Pi (#345)."""
        return PeopleGone(gone=roles.gone(app_name, body.people))

    @app.get(API + "/apps/switcher")
    def switcher(person: UUID, _: App) -> Switcher:
        return roles.switcher(person)

    @app.get(API + "/apps/meets")
    def app_meets(person: UUID, _: App) -> list[Meet]:
        """The meets the Hub may link its own meet to, with the person's roles (ID10, #78)."""
        return roles.meets_for(person)

    @app.post(API + "/apps/tickets")
    def ticket(body: TicketRequest, app_name: App) -> Ticket:
        """Biljetten för Pi:n (KONTO-11, KONTO-37, #78), asked for by the Hub."""
        return tickets.issue(app_name, body.person, body.hub, body.meets)

    @app.get(API + "/keys")
    def ticket_keys() -> TicketKeys:
        """The public keys the Pi checks tickets with, open to anyone (KONTO-11)."""
        return TicketKeys.model_validate(tickets.jwks())

    @app.get(API + "/apps/fleets")
    def fleets(person: UUID, _: App) -> list[FleetAccess]:
        return roles.fleets_for(person)

    @app.put(API + "/apps/resources/{kind}/{resource}")
    def keep_resource(
        kind: SharedKind, resource: ResourceId, body: OwnedResource, app_name: App
    ) -> ResourceKept:
        """The app says who owns its module or station (KONTO-36)."""
        return roles.keep_resource(app_name, kind, resource, body)

    @app.delete(API + "/apps/resources/{kind}/{resource}")
    def drop_resource(kind: SharedKind, resource: ResourceId, app_name: App) -> ResourceKept:
        return roles.drop_resource(app_name, kind, resource)

    @app.get(API + "/apps/resources")
    def app_resources(person: UUID, kind: SharedKind, _: App) -> list[ResourceAccess]:
        """The modules or the stations the person owns or that are shared with them."""
        return roles.resources_for(person, kind)

    @app.get(API + "/apps/clubs")
    def app_clubs(person: UUID, _: App) -> list[Club]:
        """The person's clubs, with their role: CAD's visibility klubben (#89, CAD-05)."""
        return roles.clubs_for(person)

    @app.get(API + "/apps/clubmates")
    def app_clubmates(person: UUID, _: App) -> list[Clubmate]:
        """The others in the person's clubs, by name: Låna ut in Catalog (CAT-74)."""
        return roles.clubmates_for(person)

    # --- TrainMeet tokens (#79, TOKEN-08) ------------------------------------------------------

    @app.get(API + "/tokens")
    def my_tokens(person: Person) -> list[TokenBalance]:
        """The person's balance and their clubs' (TOKEN-01)."""
        return tokens.balances_for(person.id)

    @app.get(API + "/tokens/use")
    def token_use(person: Person) -> TokenUse:
        """Senaste dragningarna and Tak per dygn (TOKEN-18, TK15)."""
        return tokens.use_for(person.id)

    @app.get(API + "/tokens/shop")
    def token_shop(_: Person) -> TokenShop:
        """The packages, and whether buying is open (TOKEN-02): only Stripe's test mode yet."""
        return shop.shop()

    @app.get(API + "/owner")
    def owner_page(person: Person) -> OwnerPage:
        """Ägarsidan (TOKEN-05): the factors, the budget and the caps, the cost and the revenue."""
        return owner.page(person)

    @app.put(API + "/owner/settings")
    def change_owner_settings(body: TokenSettings, person: Person) -> OwnerPage:
        return owner.change(person, body)

    @app.get(API + "/owner/reviewers")
    def reviewers(person: Person) -> list[Grant]:
        """Granskare i Catalog (KONTO-30, ID6): given and taken by TrainMeet's owners."""
        return owner.reviewers(person)

    @app.post(API + "/owner/reviewers")
    def give_reviewer(body: ReviewerGrant, person: Person) -> list[Grant]:
        return owner.give_reviewer(person, body.email)

    @app.delete(API + "/owner/reviewers/{reviewer}")
    def take_reviewer(reviewer: UUID, person: Person) -> list[Grant]:
        return owner.take_reviewer(person, reviewer)

    @app.get(API + "/tokens/own-ai")
    def own_ai(owner: str, person: Person) -> OwnAiState | None:
        """Egen AI på kontot (TOKEN-03): the person's own, or the club's for its admin."""
        return own_ais.state(person.id, owner_from(owner))

    @app.put(API + "/tokens/own-ai")
    def connect_own_ai(owner: str, body: OwnAiChange, person: Person) -> OwnAiState:
        return own_ais.connect(person.id, owner_from(owner), body)

    @app.delete(API + "/tokens/own-ai")
    def remove_own_ai(owner: str, person: Person) -> None:
        own_ais.remove(person.id, owner_from(owner))

    @app.post(API + "/tokens/purchases")
    def buy_tokens(body: TokenPurchase, person: Person) -> TokenCheckout:
        return shop.start(person, body)

    @app.post(API + "/stripe/webhook")
    async def stripe_webhook(request: Request) -> dict[str, bool]:
        """Stripe says a payment is done (TOKEN-11). Signed by Stripe; nothing else counts."""
        body = await request.body()
        await run_in_threadpool(shop.webhook, body, request.headers.get("stripe-signature"))
        return {"received": True}

    @app.get(API + "/apps/tokens")
    def app_tokens(person: UUID, owner: str, _: App) -> TokenBalance:
        return tokens.balance(person, owner_from(owner))

    @app.post(API + "/apps/tokens/reservations", status_code=201)
    def reserve_tokens(body: TokenReserve, app_name: App) -> TokenReservation:
        return tokens.reserve(app_name, body)

    @app.post(API + "/apps/tokens/reservations/{reservation}/draw")
    def draw_tokens(reservation: UUID, body: TokenDraw, app_name: App) -> TokenReservation:
        return tokens.draw(app_name, reservation, body)

    @app.post(API + "/apps/tokens/reservations/{reservation}/return")
    def return_tokens(reservation: UUID, app_name: App) -> TokenReservation:
        return tokens.give_back(app_name, reservation)

    @app.post(API + "/apps/tokens/reservations/{reservation}/refund")
    def refund_tokens(reservation: UUID, app_name: App) -> TokenReservation:
        """What a web search drew comes back when its prototype is approved (CAT-172)."""
        if app_name not in SEARCH_APPS:
            raise Refused(403, ProblemCode.FORBIDDEN, "Bara Catalog lämnar tillbaka en sökning.")
        return tokens.refund(app_name, reservation)

    @app.post(API + "/apps/meter")
    def read_with_meter(body: MeterRead, app_name: App) -> MeterAnswer:
        """TrainMeets AI through the meter (TOKEN-28): the transcription and what it cost."""
        return meter.read(app_name, body)

    @app.get(API + "/apps/meter/{reservation}/answer")
    def paid_answer(reservation: UUID, app_name: App, response: Response) -> MeterAnswer:
        response.headers["Cache-Control"] = "no-store"
        return meter.paid_answer(app_name, reservation)

    @app.get(API + "/apps/meter/search")
    def search_state(_: App) -> MeterSearchState:
        """Is the web search connected here, and what does it cost (CAT-219)?"""
        return meter.search_state()

    @app.post(API + "/apps/meter/search")
    def search_with_meter(body: MeterSearch, app_name: App) -> MeterSearchAnswer:
        """Claude's web search through the meter (TOKEN-30): the proposed type data with the
        real results and citations, and what it cost."""
        return meter.search(app_name, body)

    @app.api_route(
        "/api/{rest:path}",
        methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
        include_in_schema=False,
    )
    def unknown_api(rest: str) -> JSONResponse:
        return JSONResponse({"detail": "Finns inte."}, status_code=404)

    @app.api_route(
        "/{path:path}", methods=["GET", "HEAD"], response_model=None, include_in_schema=False
    )
    def web_app(path: str) -> Response:
        root = settings.web_dir.resolve()
        if path:
            candidate = (root / path).resolve()
            if candidate.is_relative_to(root) and candidate.is_file():
                cache = (
                    "public, max-age=31536000, immutable"
                    if path.startswith("assets/")
                    else "public, max-age=3600"
                )
                return FileResponse(candidate, headers={"Cache-Control": cache})
            if "." in path.rsplit("/", 1)[-1]:
                return PlainTextResponse("Finns inte.", status_code=404)
        index = root / "index.html"
        if not index.is_file():
            return HTMLResponse(NO_WEB_APP)
        return FileResponse(index, headers={"Cache-Control": "no-cache"})

    return app


def __getattr__(name: str) -> FastAPI:
    if name == "app":
        built = create_app()
        globals()["app"] = built
        return built
    raise AttributeError(name)

"""Förarnas API (trainmeet.driver/1, contracts/driver.py) for the hub's own meet: Lokföraren on
the driver's phone, and Förare in Drift for Trafikledningen and the lokledare (TRAFIK-33).

A driver comes in with the meet's QR code, a name and a level, and gets a device key: a random
secret kept on the phone, in an HttpOnly cookie or sent as X-Driver-Key. The hub keeps only its
hash and never writes it out. Logged in with TrainMeet ID, the driver is linked to the person
(LOK-16). The driver stays as long as the meet runs (LOK-41).

Names and photos follow the participants' rule (S8, LOK-37, hub/deltagare.py): on the meet's
network or logged in to the hub they are shown; over the internet without logging in they are
not. A driver always sees their own.

The updates: Nu is read every other second by the pages, and Drift's events are written as they
happen; a driver's phone waits for the next event on /wait (a long poll) and reads again.

Efter pappret (LOK-13, LOK-29, LOK-33): the driver photographs a duty missing from the plan. The
photos are cleaned of their metadata before anything is sent, the price is told first, and the
hub's own AI reads them, or TrainMeets AI through the meter in ID on the meet's tokens or the
driver's own (hub/paper_reading.py). A separate front comparison never creates a service or
stores a picture. Only a usable comparison or a created service consumes tokens.
"""

from __future__ import annotations

import asyncio
import base64
import io
import re
import secrets
from collections.abc import Callable
from datetime import datetime
from typing import Annotated, Any, Final, NoReturn, TypeVar

import segno
from fastapi import APIRouter, Cookie, Header, HTTPException, Path, Query, Request, Response
from fastapi.concurrency import run_in_threadpool

from contracts import drift as events
from contracts import driver as contract
from contracts.common import Id, checksum
from contracts.driver_card import DriverCard, icon_type
from contracts.meet import AttachmentKind
from contracts.reasons import TEXT_SV, Reason
from drift import drivers
from drift import paper as papers
from drift.driver_book import Paper, key_of
from drift.engine import Drift, Refused, now_utc
from drift.store import (
    PHOTO_MAX_BYTES,
    DriverRecord,
    MissingRun,
    PreviewStore,
    RunLimit,
    UnknownDriver,
    switch_revision,
)
from hub.deltagare import on_meet_network
from hub.driver_cards import CardAccess, changed
from hub.hubben import Authorization, SessionCookie, _secure, service_of, session_of
from hub.id_login import IdLogin
from hub.id_tokens import IdTokens, NewQuoteNeeded
from hub.local import PERSON, LocalLogin
from hub.network_api import _same_site
from hub.paper_reading import NoPayer, PaperReadings, Payment, short_of
from hub.rights import Rights
from hub.running import Running
from integrationer import ai
from integrationer import paper as reader
from integrationer.scanned import MAX_PICTURE

COOKIE: Final = "trainmeet_forare"
KeyCookie = Annotated[str | None, Cookie(alias=COOKIE, max_length=120)]
KeyHeader = Annotated[str | None, Header(alias=contract.KEY_HEADER, max_length=120)]
WAIT_SECONDS: Final = 25.0
WAIT_INTERVAL: Final = 0.5
KEY_LIFETIME: Final = 7 * 24 * 3600
NOT_IN: Final = "Kom in med QR-koden på träffen först."
NO_MEET: Final = "Ingen träff är startad."
# The photos of a paper: four pages of at most 5 MB, and the form around them (LOK-29).
PAPER_FORM: Final = reader.MAX_PAGES * MAX_PICTURE + 64 * 1024
_BOUNDARY: Final = re.compile(r'boundary=(?:"([^"\r\n]{1,70})"|([^\s;",]{1,70}))', re.IGNORECASE)
_NAME: Final = re.compile(r'(?:^|;)\s*name="([^"\r\n]*)"', re.IGNORECASE)
BAD_FORM: Final = "Fotona kom inte fram som ett formulär. Fota sidorna igen."
T = TypeVar("T")


def initials(name: str) -> str:
    """Two letters for the icon: the first name's and the last name's, as the old Server."""
    parts = [part for part in re.split(r"[\s\-]+", name.strip()) if part]
    if not parts:
        return "?"
    if len(parts) == 1:
        return parts[0][:2].upper()
    return (parts[0][0] + parts[-1][0]).upper()


def _claimed_by(by: str) -> events.ClaimedBy:
    """Who gave the driver the service (LOK-30): the driver, Trafikledningen or the lokledare."""
    if by == "dispatcher":
        return "dispatcher"
    if by == "loco_lead":
        return "loco_lead"
    return "driver"


def form_parts(content_type: str, body: bytes) -> list[tuple[str, bytes]]:
    """The parts of a multipart/form-data form (RFC 7578), by name, read in memory: the photos
    never go to a temporary file before their metadata is gone. A form that does not follow
    the rule is refused, rather than read as well as it goes."""
    kind = content_type.split(";", 1)[0].strip().lower()
    boundary = _BOUNDARY.search(content_type)
    if kind != "multipart/form-data" or boundary is None:
        raise HTTPException(422, BAD_FORM)
    delimiter = b"\r\n--" + (boundary[1] or boundary[2]).encode("latin-1")
    chunks = (b"\r\n" + body).split(delimiter)
    if len(chunks) < 3 or chunks[0] or not chunks[-1].startswith(b"--"):
        raise HTTPException(422, BAD_FORM)
    found: list[tuple[str, bytes]] = []
    for chunk in chunks[1:-1]:
        head, separator, data = chunk.partition(b"\r\n\r\n")
        if not separator or not head.startswith(b"\r\n"):
            raise HTTPException(422, BAD_FORM)
        dispositions = [
            value
            for key, _, value in (
                line.partition(":") for line in head[2:].decode("latin-1").split("\r\n")
            )
            if key.strip().lower() == "content-disposition"
        ]
        name = _NAME.search(dispositions[0]) if len(dispositions) == 1 else None
        if name is None:
            raise HTTPException(422, BAD_FORM)
        found.append((name[1], data))
    return found


def _refused(error: Refused) -> NoReturn:
    raise HTTPException(409, TEXT_SV[error.reason], headers={"X-Reason": error.reason.value}) from (
        error
    )


def router(
    running: Running,
    login: LocalLogin,
    rights: Rights | None = None,
    tokens: IdTokens | None = None,
    with_id: IdLogin | None = None,
) -> APIRouter:
    """tokens: TrainMeets AI through the meter in ID, in the cloud hub (#79), for reading a
    driver's paper (LOK-33)."""
    routes = APIRouter(prefix="/api/drift/1/drivers")
    may = rights if rights is not None else Rights(login)
    readings = PaperReadings(login, tokens, may.roles)

    def store() -> PreviewStore:
        return running.store

    def current(found: PreviewStore) -> str:
        try:
            return found.current()
        except MissingRun as error:
            raise HTTPException(404, NO_MEET) from error

    def names_shown(
        request: Request, session: str | None, authorization: str | None, run_id: str
    ) -> bool:
        """LOK-37, S8: check the role against the same run as the records we return."""
        return (
            on_meet_network(request)
            or login.role(session_of(session, authorization), run_id) is not None
        )

    def same_site(request: Request) -> None:
        if not _same_site(request):
            raise HTTPException(403, "Skicka från Lokföraren på hubbens egen adress.")

    def me(cookie: str | None, header: str | None) -> tuple[PreviewStore, DriverRecord]:
        found = store()
        try:
            return found, found.driver_by_key(header or cookie or "")
        except UnknownDriver as error:
            raise HTTPException(401, NOT_IN) from error

    def photo_url(record: DriverRecord) -> str | None:
        return (
            # Use a new URL so previously cached five-minute responses are not reused.
            f"/api/drift/1/drivers/photos/{record.id}?v=2-{record.photo_version}"
            if record.photo_type
            else None
        )

    def view(record: DriverRecord, shown: bool) -> contract.Driver:
        return contract.Driver(
            id=record.id,
            name=record.name if shown else None,
            initials=initials(record.name) if shown else None,
            level=record.level,
            state=contract.DriverState(record.state) if record.state else None,
            photo=photo_url(record) if shown else None,
            linked=record.person is not None,
            joined=record.joined,
        )

    def act(
        found: PreviewStore,
        run_id: str,
        action: Callable[[Drift, datetime], T],
        *,
        driver_id: str | None = None,
    ) -> Drift:
        try:
            drift, _ = found.drive(run_id, action, driver_id=driver_id)
        except UnknownDriver as error:
            raise HTTPException(404, "Föraren finns inte i träffen.") from error
        except Refused as error:
            _refused(error)
        except RunLimit as error:
            raise HTTPException(429, "Träffen har nått sin gräns.") from error
        except MissingRun as error:
            raise HTTPException(404, NO_MEET) from error
        return drift

    def state(found: PreviewStore, run_id: str) -> Drift:
        try:
            return found.state(run_id)
        except MissingRun as error:
            raise HTTPException(404, NO_MEET) from error

    def paper_view(
        found: PreviewStore, run_id: str, drift: Drift, kept: Paper, names: dict[str, str | None]
    ) -> contract.PaperService:
        pages = found.paper_pages(run_id, kept.id)
        photos = [
            f"/api/drift/1/drivers/paper/{kept.id}/pages/{n}?v=2" for n in range(1, pages + 1)
        ]
        return papers.view(drift, kept, names=names, photos=photos)

    def assignment(drift: Drift, record: DriverRecord) -> str:
        held = drift.drivers.service_of(record.id)
        return checksum(
            {
                "revision": switch_revision(record.run_id, drift),
                "driver": record.id,
                "placement": drift.placement_seq,
                "assignment": held.seq if held is not None else None,
            }
        )

    def check_assignment(request: Request, record: DriverRecord, drift: Drift) -> None:
        # Older phones have no marker. Check inside the same transaction as the write.
        expected = request.headers.get("X-TrainMeet-Assignment")
        if expected is not None and expected != assignment(drift, record):
            _refused(Refused(Reason.STALE_REVISION))

    def driver_action(
        request: Request,
        found: PreviewStore,
        record: DriverRecord,
        action: Callable[[Drift, datetime], T],
    ) -> Drift:
        def guarded(drift: Drift, now: datetime) -> T:
            check_assignment(request, record, drift)
            return action(drift, now)

        return act(found, record.run_id, guarded, driver_id=record.id)

    def me_view(drift: Drift, record: DriverRecord, response: Response) -> dict[str, Any]:
        # Bind the service to the same snapshot as its line, turns and yards (LOK-28).
        response.headers["X-TrainMeet-Revision"] = switch_revision(record.run_id, drift)
        response.headers["X-TrainMeet-Assignment"] = assignment(drift, record)
        now = now_utc()
        held = drift.drivers.service_of(record.id)
        service = drivers.find(drift, held.service) if held is not None else None
        mine = drift.drivers.paper_of(record.id)
        names: dict[str, str | None] = {record.id: record.name}
        return contract.DriverMe(
            driver=view(record, True),
            show_on_map=record.show_on_map,
            service=drivers.offer(
                drift, service, level=record.level, names={record.id: record.name}
            )
            if service is not None
            else None,
            claimed_by=_claimed_by(held.by) if held is not None and service is not None else None,
            start=drivers.start(drift, service, now) if service is not None else None,
            checkin=drivers.checked_in(drift, drift.drivers.checkins.get(record.id), now),
            clock=drivers.clock(drift, now),
            settings=drift.drivers.settings,
            revision=len(drift.history),
            paper=paper_view(store(), record.run_id, drift, mine, names) if mine else None,
        ).model_dump(mode="json")

    def person_of(session: str | None, authorization: str | None) -> str | None:
        """TrainMeet ID, when the phone is logged in with it: the driver is linked to the
        person (LOK-16)."""
        token = session_of(session, authorization)
        if login.role(token) != PERSON:
            return None
        person = login.person(token)
        return person.id if person else None

    # --- Coming in and the driver's own --------------------------------------------------

    def account(session: str | None, authorization: str | None) -> CardAccess:
        token = session_of(session, authorization)
        person = person_of(session, authorization)
        if not person or not token or not with_id or not with_id.settings.api:
            raise HTTPException(401, "Logga in med TrainMeet ID för att hämta din förarprofil.")
        return CardAccess(with_id, token, person)

    @routes.get("/id-profile")
    def my_card(
        response: Response,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> contract.MyDriverCard:
        response.headers["Cache-Control"] = "no-store"
        access = account(session, authorization)
        return access.view(access.request())

    @routes.post("/id-profile")
    def keep_card(
        given: contract.KeepDriverCard,
        request: Request,
        response: Response,
        cookie: KeyCookie = None,
        header: KeyHeader = None,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> contract.MyDriverCard:
        same_site(request)
        response.headers["Cache-Control"] = "no-store"
        access = account(session, authorization)
        found, record = me(cookie, header)
        if given.driver != record.id or record.person != access.person:
            raise changed()
        card = access.shown(given.profile_key)
        # A concurrent re-join, leave or account removal cannot save the previous driver.
        current_store, latest = me(cookie, header)
        if found is not current_store or record != latest:
            raise changed()
        icon = card.profile.photo_base64 if card.profile else None
        if given.photo_changed:
            photo = found.driver_photo(record.run_id, record.id)
            icon = base64.b64encode(photo[0]).decode("ascii") if photo else None
        profile = DriverCard(
            name=record.name, level=record.level, language=given.language, photo_base64=icon
        )
        return access.save(card, profile)

    @routes.post("/join", status_code=201)
    def join(
        given: contract.DriverJoin,
        request: Request,
        response: Response,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """Kom in (LOK-01, LOK-16): the meet's QR code, a name and a level. On the meet's
        network the code may be left out: the driver comes to the meet that runs."""
        response.headers["Cache-Control"] = "no-store"
        same_site(request)
        found = store()
        run_id = current(found)
        if given.code:
            try:
                if found.driver_run(given.code) != run_id:
                    raise MissingRun()
            except MissingRun as error:
                raise HTTPException(404, "Koden gäller ingen träff som kör nu.") from error
        elif not on_meet_network(request):
            raise HTTPException(422, "Skanna QR-koden på träffen, eller skriv koden.")
        access = account(session, authorization) if given.profile_key else None
        icon = access.icon(given.profile_key) if access and given.profile_key else None
        try:
            with login.identity_guard:
                if access:
                    access.check()
                if found is not store() or run_id != current(found):
                    raise MissingRun()
                record, key = found.join_driver(
                    run_id, given.name, given.level, person_of(session, authorization), icon=icon
                )
        except RunLimit as error:
            raise HTTPException(429, "Träffen har nått sin gräns för förare.") from error
        except MissingRun as error:
            raise HTTPException(404, NO_MEET) from error
        response.set_cookie(
            COOKIE,
            key,
            max_age=KEY_LIFETIME,
            httponly=True,
            secure=_secure(request),
            samesite="strict",
            path="/api/drift/1/drivers",
        )
        return contract.DriverSession(driver=view(record, True), key=key).model_dump(mode="json")

    @routes.get("/me")
    def mine(response: Response, cookie: KeyCookie = None, header: KeyHeader = None) -> Any:
        response.headers["Cache-Control"] = "no-store"
        found, record = me(cookie, header)
        return me_view(state(found, record.run_id), record, response)

    @routes.post("/me")
    def change_me(
        given: contract.DriverProfile,
        request: Request,
        response: Response,
        cookie: KeyCookie = None,
        header: KeyHeader = None,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> Any:
        """The name, the level, and Paus or Inväntar start (LOK-27)."""
        response.headers["Cache-Control"] = "no-store"
        same_site(request)
        found, record = me(cookie, header)
        with login.identity_guard:
            person = person_of(session, authorization)
            if person and record.person and record.person != person:
                raise changed()
            try:
                record = found.change_driver(
                    record.run_id,
                    record.id,
                    name=given.name,
                    level=given.level,
                    state=given.state.value if given.state else None,
                    clear_state=given.clear_state,
                    show_on_map=given.show_on_map,
                    person=person,
                    check=(lambda d: check_assignment(request, record, d))
                    if "X-TrainMeet-Assignment" in request.headers
                    else None,
                )
            except MissingRun as error:
                raise HTTPException(404, NO_MEET) from error
        return me_view(state(found, record.run_id), record, response)

    @routes.post("/me/photo")
    async def photo(
        request: Request,
        response: Response,
        cookie: KeyCookie = None,
        header: KeyHeader = None,
    ) -> Any:
        """The driver's own photo icon (LOK-27): a small PNG, JPEG or WebP the phone has cut and
        scaled. Anything else, or anything bigger, is refused."""
        response.headers["Cache-Control"] = "no-store"
        same_site(request)
        found, record = await run_in_threadpool(me, cookie, header)
        data = b""
        async for chunk in request.stream():
            data += chunk
            if len(data) > PHOTO_MAX_BYTES:
                raise HTTPException(413, "Fotot är för stort. Välj det igen så görs det mindre.")
        kind = icon_type(data)
        if kind is None:
            raise HTTPException(415, "Fotot ska vara en PNG-, JPEG- eller WebP-bild.")
        record = await run_in_threadpool(
            found.set_driver_photo, record.run_id, record.id, (data, kind)
        )
        drift = await run_in_threadpool(state, found, record.run_id)
        return me_view(drift, record, response)

    @routes.post("/me/photo/remove")
    def remove_photo(
        request: Request, response: Response, cookie: KeyCookie = None, header: KeyHeader = None
    ) -> Any:
        response.headers["Cache-Control"] = "no-store"
        same_site(request)
        found, record = me(cookie, header)
        record = found.set_driver_photo(record.run_id, record.id, None)
        return me_view(state(found, record.run_id), record, response)

    @routes.post("/leave", status_code=204)
    def leave(request: Request, cookie: KeyCookie = None, header: KeyHeader = None) -> Response:
        """Lämna träffen: the service is released first, as with Släpp (on the line,
        Trafikledningen gets the alarm), then the driver is gone from the others' lists and
        the phone's key no longer works. The cookie is HttpOnly, so only the hub can take it
        away."""
        same_site(request)
        found, record = me(cookie, header)
        try:
            found.remove_driver(
                record.run_id, record.id, lambda d: check_assignment(request, record, d)
            )
        except MissingRun as error:
            raise HTTPException(404, NO_MEET) from error
        except RunLimit as error:
            raise HTTPException(429, "Träffen har nått sin gräns.") from error
        except Refused as error:
            _refused(error)
        except UnknownDriver as error:
            raise HTTPException(401, NOT_IN) from error
        left = Response(status_code=204, headers={"Cache-Control": "no-store"})
        left.delete_cookie(
            COOKIE,
            path="/api/drift/1/drivers",
            secure=_secure(request),
            httponly=True,
            samesite="strict",
        )
        return left

    @routes.get("/photos/{driver_id}")
    def photo_of(
        driver_id: str,
        request: Request,
        cookie: KeyCookie = None,
        header: KeyHeader = None,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> Response:
        """A driver's photo, under the same rule as the names (LOK-37); one's own always."""
        found = store()
        run_id = current(found)
        own = None
        if header or cookie:
            try:
                own = found.driver_by_key(header or cookie or "").id
            except UnknownDriver:
                own = None
        if own != driver_id and not names_shown(request, session, authorization, run_id):
            raise HTTPException(404, "Fotot visas på träffens nät eller inloggad.")
        kept = found.driver_photo(run_id, driver_id)
        if kept is None:
            raise HTTPException(404, "Föraren har inget foto.")
        # LOK-37. Even a private browser cache would skip the next access check
        # after losing the session, leaving the meet network or deleting a profile.
        return Response(
            kept[0],
            media_type=kept[1],
            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
        )

    # --- The services, the körplan, check-in, Framme and the messages -----------------------

    @routes.get("/services")
    def services(
        request: Request,
        response: Response,
        q: str | None = Query(default=None, max_length=20),
        cookie: KeyCookie = None,
        header: KeyHeader = None,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> Any:
        """Tjänsterna, or the trains on a meet without duties (LOK-17, LOK-31): released on the
        line first, then the driver's level, in start order. A search on the paper's number."""
        response.headers["Cache-Control"] = "no-store"
        found, record = me(cookie, header)
        drift = state(found, record.run_id)
        shown = names_shown(request, session, authorization, record.run_id)
        names = {r.id: r.name for r in found.drivers(record.run_id)} if shown else {}
        response.headers["X-TrainMeet-Revision"] = switch_revision(record.run_id, drift)
        return drivers.service_list(drift, level=record.level, query=q, names=names).model_dump(
            mode="json"
        )

    @routes.post("/claim")
    def claim(
        given: events.ServiceRef,
        request: Request,
        response: Response,
        cookie: KeyCookie = None,
        header: KeyHeader = None,
    ) -> Any:
        """Ta tjänsten: the first one gets it; the other is told it is taken (LOK-40)."""
        response.headers["Cache-Control"] = "no-store"
        same_site(request)
        found, record = me(cookie, header)
        drift = driver_action(
            request, found, record, lambda d, now: drivers.claim(d, given, record.id, now)
        )
        return me_view(drift, record, response)

    @routes.post("/release")
    def release(
        request: Request, response: Response, cookie: KeyCookie = None, header: KeyHeader = None
    ) -> Any:
        """Släpp tjänsten, var som helst (LOK-25). On the line, Trafikledningen gets an alarm."""
        response.headers["Cache-Control"] = "no-store"
        same_site(request)
        found, record = me(cookie, header)
        drift = driver_action(
            request, found, record, lambda d, now: drivers.release(d, record.id, now)
        )
        return me_view(drift, record, response)

    @routes.get("/korplan")
    def korplan(response: Response, cookie: KeyCookie = None, header: KeyHeader = None) -> Any:
        """The körplan of my service, with the reality and the clearances' word when the game
        has chosen them (LOK-20, LOK-21), and my check-in beside the train's place (LOK-22)."""
        response.headers["Cache-Control"] = "no-store"
        found, record = me(cookie, header)
        drift = state(found, record.run_id)
        held = drift.drivers.service_of(record.id)
        service = drivers.find(drift, held.service) if held is not None else None
        if service is None:
            raise HTTPException(404, TEXT_SV[Reason.NO_SERVICE])
        response.headers["X-TrainMeet-Revision"] = switch_revision(record.run_id, drift)
        now = now_utc()
        made = drivers.korplan(drift, service, now, len(drift.history))
        checkin = drivers.checked_in(drift, drift.drivers.checkins.get(record.id), now)
        mine = drift.drivers.framme.get((record.id, key_of(service.ref)), set())
        arrivals = contract.ArrivalReports(
            context=assignment(drift, record),
            counted=[row.call for row in made.rows if row.call in mine],
        )
        return made.model_copy(update={"checkin": checkin, "arrivals": arrivals}).model_dump(
            mode="json"
        )

    @routes.post("/checkin")
    def check_in(
        given: contract.CheckIn,
        request: Request,
        response: Response,
        cookie: KeyCookie = None,
        header: KeyHeader = None,
    ) -> Any:
        response.headers["Cache-Control"] = "no-store"
        same_site(request)
        found, record = me(cookie, header)
        drift = driver_action(
            request,
            found,
            record,
            lambda d, now: drivers.check_in(d, record.id, given.place, given.track, now),
        )
        return me_view(drift, record, response)

    @routes.post("/framme")
    def framme(
        given: contract.Framme,
        request: Request,
        response: Response,
        cookie: KeyCookie = None,
        header: KeyHeader = None,
    ) -> Any:
        """Framme (LOK-04, LOK-39): counts as the arrival only when chosen, at a place nobody
        works. At the service's last call the service is done."""
        response.headers["Cache-Control"] = "no-store"
        same_site(request)
        found, record = me(cookie, header)

        def report(current: Drift, now: datetime) -> bool:
            if given.context is not None and given.context != assignment(current, record):
                raise Refused(Reason.STALE_MEET_CONTEXT)
            return drivers.framme(current, record.id, given.call, now)

        drift = driver_action(request, found, record, report)
        return me_view(drift, record, response)

    @routes.post("/messages", status_code=201)
    def send(
        given: contract.DriverMessageSend,
        request: Request,
        response: Response,
        cookie: KeyCookie = None,
        header: KeyHeader = None,
    ) -> Any:
        """Försenad, Står på linjen, Behöver hjälp or Loket krånglar (LOK-23, DRIFT-38)."""
        response.headers["Cache-Control"] = "no-store"
        same_site(request)
        found, record = me(cookie, header)
        drift = driver_action(
            request, found, record, lambda d, now: drivers.message(d, record.id, given.kind, now)
        )
        sent = drift.drivers.messages[-1]
        return drivers.message_of(drift, sent, {record.id: record.name}).model_dump(mode="json")

    # --- Efter pappret (LOK-13, LOK-29, LOK-33): the driver's side ----------------------------

    @routes.get("/paper/price")
    def paper_price(
        response: Response,
        pages: int = Query(ge=1, le=reader.MAX_PAGES),
        cookie: KeyCookie = None,
        header: KeyHeader = None,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> Any:
        """Priset innan något läses (TOKEN-14): 12 tokens per sida, ur träffens saldo eller
        förarens eget som träffen valt (LOK-33), eller inget med hubbens egen AI. Says what to
        do when it cannot be read: log in, or ask Trafikledningen."""
        response.headers["Cache-Control"] = "no-store"
        found, record = me(cookie, header)
        drift = state(found, record.run_id)
        meet = drift.package.meet
        return readings.price(
            meet.id,
            meet.id_meet,
            person_of(session, authorization),
            pages,
            assignment(drift, record),
        ).model_dump(mode="json")

    @routes.post("/paper/front")
    @routes.post("/paper", status_code=201)
    async def read_paper(
        request: Request,
        response: Response,
        price: int | None = Query(default=None, ge=0, description="Priset föraren såg."),
        cookie: KeyCookie = None,
        header: KeyHeader = None,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> Any:
        """Kör efter pappret (LOK-29): 1–4 photos of the duty's pages as multipart/form-data,
        each part named pages. They are cleaned, read by AI and compared with the plan; the
        reading becomes the driver's service, waiting for Trafikledningen (LOK-13), and the
        planned services nearest its start come with it (LF16). With price, the price the
        driver was shown: a higher one is not paid without asking again. The separate /front
        route compares one photo only (LOK-19), without taking a service."""
        response.headers["Cache-Control"] = "no-store"
        same_site(request)
        found, record = await run_in_threadpool(me, cookie, header)
        declared = request.headers.get("content-length", "")
        if declared.isdigit() and int(declared) > PAPER_FORM:
            raise HTTPException(413, "Fotona är för stora. Fota igen med lägre upplösning.")
        data = bytearray()
        async for chunk in request.stream():
            data += chunk
            if len(data) > PAPER_FORM:
                raise HTTPException(413, "Fotona är för stora. Fota igen med lägre upplösning.")
        parts = form_parts(request.headers.get("content-type", ""), bytes(data))
        if any(name != "pages" for name, _ in parts):
            raise HTTPException(422, BAD_FORM)
        photos = [body for _, body in parts]
        token = session_of(session, authorization)
        terms = request.headers.get("X-TrainMeet-Paper-Terms")
        front = request.url.path.endswith("/front")
        if front and len(photos) != 1:
            raise HTTPException(422, "Välj ett foto av framsidan.")
        if front and (not terms or price is None):
            raise HTTPException(409, "Hämta priset för framsidan först.")
        return await run_in_threadpool(
            read_the_paper, found, record, photos, price, token, terms, front, response
        )

    def read_the_paper(
        found: PreviewStore,
        record: DriverRecord,
        photos: list[bytes],
        price: int | None,
        token: str | None,
        terms: str | None,
        front: bool,
        response: Response,
    ) -> dict[str, Any]:
        drift = state(found, record.run_id)
        try:
            papers.may_read(drift, record.id)  # before anything costs (LOK-40)
            images = reader.pages_of(photos)
        except Refused as error:
            _refused(error)
        except reader.PaperError as error:
            raise HTTPException(422, str(error)) from error
        meet = drift.package.meet
        person = login.person(token) if login.role(token) == PERSON else None
        try:
            payment = readings.payment(meet.id, meet.id_meet, person.id if person else None)
        except NoPayer as error:
            raise HTTPException(error.status, error.message) from error
        cost = payment.price(len(images))
        context = assignment(drift, record)
        changed = "Villkoren för läsningen har ändrats. Kontrollera priset och vem som betalar."
        if terms is not None and terms != payment.terms(context, len(images)):
            raise HTTPException(409, changed, headers={"X-Reason": "paper_terms"})
        if price is not None and cost > price:
            raise HTTPException(409, f"Läsningen kostar nu {cost} tokens. Se priset och läs igen.")
        if payment.available is not None and payment.available < cost:
            raise HTTPException(402, short_of(payment.available, cost))
        paper_id = f"papper-{secrets.token_hex(5)}"
        prompt = reader.FRONT_PROMPT if front else reader.PROMPT
        limit = reader.FRONT_TOKENS if front else reader.MAX_TOKENS

        def result(text: str, amount: int) -> dict[str, Any]:
            if front:
                try:
                    reading = reader.front(text)
                    found.driver(record.run_id, record.id)
                    current_drift = state(found, record.run_id)
                    if (
                        current(found) != record.run_id
                        or assignment(current_drift, record) != context
                    ):
                        _refused(Refused(Reason.STALE_REVISION))
                    response.headers["X-TrainMeet-Revision"] = switch_revision(
                        record.run_id, current_drift
                    )
                    return papers.compare_front(current_drift, reading).model_dump(mode="json")
                except UnknownDriver as error:
                    raise HTTPException(401, NOT_IN) from error
                except reader.PaperError as error:
                    raise HTTPException(422, str(error)) from error
            updated = become(found, record, paper_id, text, len(images), payment, amount, context)
            found.keep_paper_pages(
                record.run_id, paper_id, [(image.data, image.media_type) for image in images]
            )
            names: dict[str, str | None] = {record.id: record.name}
            kept = updated.drivers.papers[paper_id]
            return paper_view(found, record.run_id, updated, kept, names).model_dump(mode="json")

        if payment.paid_by == events.PaperPayer.HUB:
            setting = payment.own
            assert setting is not None
            try:
                text = ai.ask(service_of(setting), prompt, images, max_tokens=limit)
            except ai.AiError as error:
                raise HTTPException(502, f"Läsningen stannade: {error}") from None
            return result(text, 0)
        else:
            assert tokens is not None and payment.person and payment.owner is not None
            try:
                answer = tokens.read(
                    payment.person,
                    payment.owner,
                    prompt,
                    images,
                    "Jämför köruppdragets framsida"
                    if front
                    else f"Ett köruppdrag efter pappret, {len(images)} sidor",
                    limit,
                    amount=cost,
                    hold=True,
                    ai_revision=payment.ai_revision,
                )
            except NewQuoteNeeded:
                raise HTTPException(409, changed, headers={"X-Reason": "paper_terms"}) from None
            try:
                used = result(answer.text, answer.cost)
            except HTTPException:
                # Not used: nothing is drawn (TOKEN-24).
                tokens.give_back(answer.reservation.id)
                raise
            tokens.draw(payment.person, answer.reservation.id, answer.cost)
            return used

    def become(
        found: PreviewStore,
        record: DriverRecord,
        paper_id: str,
        text: str,
        pages: int,
        payment: Payment,
        cost: int,
        context: str,
    ) -> Drift:
        """What the AI wrote, read with code and made the driver's service after the paper."""
        try:
            reading = reader.reading(text)
        except reader.PaperError as error:
            raise HTTPException(422, str(error)) from error

        def create(d: Drift, now: datetime) -> None:
            if assignment(d, record) != context:
                _refused(Refused(Reason.STALE_REVISION))
            papers.create(
                d,
                record.id,
                paper_id,
                reading,
                pages=pages,
                paid_by=payment.paid_by,
                cost=cost,
                now=now,
            )

        return act(found, record.run_id, create, driver_id=record.id)

    @routes.get("/paper/{paper_id}/pages/{page}")
    def paper_page(
        paper_id: Id,
        page: int = Path(ge=1, le=reader.MAX_PAGES),
        cookie: KeyCookie = None,
        header: KeyHeader = None,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> Response:
        """A photo of the paper, cleaned: for its driver, and for Trafikledningen and the
        lokledare to compare with what was read."""
        found = store()
        run_id = current(found)
        kept = state(found, run_id).drivers.papers.get(paper_id)
        own = None
        if header or cookie:
            try:
                own = found.driver_by_key(header or cookie or "").id
            except UnknownDriver:
                own = None
        token = session_of(session, authorization)
        leads = may.may_lead_drivers(token, run_id, found.package.meet.id_meet)
        if kept is None or (own != kept.driver and not leads):
            raise HTTPException(404, "Fotot visas för föraren och trafikledningen.")
        photo = found.paper_page(run_id, paper_id, page)
        if photo is None:
            raise HTTPException(404, "Sidan finns inte.")
        return Response(
            photo[0],
            media_type=photo[1],
            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
        )

    # --- Open like Nu: the clock, the trains and the drivers -----------------------------------

    @routes.get("/clock")
    def clock(response: Response) -> Any:
        """Drift's clock (LOK-12): the phone counts on from it, never from its own."""
        response.headers["Cache-Control"] = "no-store"
        found = store()
        drift = state(found, current(found))
        now = now_utc()
        return contract.DriverClock(
            clock=drivers.clock(drift, now), traffic_day=drift.traffic_day, read=now
        ).model_dump(mode="json")

    @routes.get("/trains")
    def trains(response: Response) -> Any:
        """Where each train of the day is according to the stations (LOK-08)."""
        response.headers["Cache-Control"] = "no-store"
        found = store()
        drift = state(found, current(found))
        return [p.model_dump(mode="json") for p in drivers.positions(drift, now_utc())]

    @routes.get("/map")
    def locations(
        request: Request,
        response: Response,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> contract.DriverMap:
        """LF14 and S8. A driver's phone key alone never opens the map to people."""
        response.headers["Cache-Control"] = "private, no-store"
        found = store()
        run_id = current(found)
        if not names_shown(request, session, authorization, run_id):
            return contract.DriverMap()
        sharing = [r for r in found.drivers(run_id) if r.show_on_map and not r.state]
        if not sharing:
            return contract.DriverMap()
        drift = state(found, run_id)
        now = now_utc()
        icons = []
        for record in sharing:
            check = drivers.checked_in(drift, drift.drivers.checkins.get(record.id), now)
            if check is not None:
                icons.append(
                    contract.DriverIcon(
                        place=check.place,
                        initials=initials(record.name),
                        photo=photo_url(record),
                        fading=check.fading,
                    )
                )
        return contract.DriverMap(revision=switch_revision(run_id, drift), icons=icons)

    @routes.get("/list")
    def listed(
        request: Request,
        response: Response,
        cookie: KeyCookie = None,
        header: KeyHeader = None,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> Any:
        """Förare (LOK-27): names and photos only under the rule."""
        response.headers["Cache-Control"] = "no-store"
        found = store()
        run_id = current(found)
        drift = state(found, run_id)
        # Match the plan and the event position of /services without changing
        # the list body read by older clients. Neither header is a credential.
        response.headers["X-TrainMeet-Revision"] = switch_revision(run_id, drift)
        response.headers["X-TrainMeet-Driver-Revision"] = str(len(drift.history))
        own = None
        if header or cookie:
            try:
                own = found.driver_by_key(header or cookie or "").id
            except UnknownDriver:
                own = None
        shown = names_shown(request, session, authorization, run_id)
        now = now_utc()
        rows: list[dict[str, Any]] = []
        for record in found.drivers(run_id):
            held = drift.drivers.service_of(record.id)
            service = drivers.find(drift, held.service) if held is not None else None
            part = drivers.current_part(drift, service) if service is not None else None
            rows.append(
                contract.DriverPresence(
                    driver=view(record, shown or record.id == own),
                    service_number=service.number if service else None,
                    train_number=part.train.number if part else None,
                    checkin=drivers.checked_in(drift, drift.drivers.checkins.get(record.id), now),
                    me=record.id == own,
                ).model_dump(mode="json")
            )
        return rows

    @routes.get("/wait")
    async def wait(
        response: Response,
        after: int = Query(ge=0),
        seconds: float = Query(default=WAIT_SECONDS, ge=0, le=30),
    ) -> Any:
        """Vänta på nästa drifthändelse efter after, högst seconds: then read again."""
        response.headers["Cache-Control"] = "no-store"
        found = store()
        run_id = await run_in_threadpool(current, found)
        waited = 0.0
        while True:
            try:
                fresh = await run_in_threadpool(found.events_after, run_id, after)
            except MissingRun as error:
                raise HTTPException(404, NO_MEET) from error
            if fresh:
                return contract.DriverWait(revision=fresh[-1].seq, changed=True).model_dump(
                    mode="json"
                )
            if waited >= seconds or found is not running.store:
                return contract.DriverWait(revision=after, changed=False).model_dump(mode="json")
            await asyncio.sleep(WAIT_INTERVAL)
            waited += WAIT_INTERVAL

    @routes.get("/instructions")
    def instructions(response: Response) -> Any:
        """De allmänna instruktionerna ur träffpaketet (LOK-34): the text, and the PDF if the
        package has one."""
        response.headers["Cache-Control"] = "no-store"
        found = store()
        run_id = current(found)
        drift = state(found, run_id)
        response.headers["X-TrainMeet-Revision"] = switch_revision(run_id, drift)
        package = drift.package
        pdf = next((a for a in package.attachments if a.kind == AttachmentKind.INSTRUCTIONS), None)
        return contract.Instructions(
            text={
                language.value: about.instructions
                for language, about in package.about.items()
                if about.instructions
            },
            pdf="/api/drift/1/drivers/instructions.pdf" if pdf is not None else None,
            filename=pdf.filename if pdf is not None else None,
        ).model_dump(mode="json")

    @routes.get("/original.pdf")
    def original_pdf(
        expected: str = Query(alias="assignment", min_length=1, max_length=128),
        cookie: KeyCookie = None,
        header: KeyHeader = None,
    ) -> Response:
        """LF13. The caller cannot choose a duty, a filename or a version."""
        found, record = me(cookie, header)
        drift = state(found, record.run_id)
        if expected != assignment(drift, record):
            raise HTTPException(409, "Tjänsten har ändrats. Öppna tjänstens kort igen.")
        held = drift.drivers.service_of(record.id)
        if held is None or held.service.kind != "duty" or not drivers.find(drift, held.service):
            raise HTTPException(404, "Du har inget köruppdrag med en förlaga.")
        duty = next((d for d in drift.package.duties if d.id == held.service.id), None)
        if duty is None or not duty.original_sha256:
            raise HTTPException(404, "Tjänsten saknar förlaga.")
        data = running.planning.original(drift.package.meet.id, duty.id, duty.original_sha256)
        if data is None:
            raise HTTPException(404, "Förlagan saknas på den här hubben.")
        return Response(
            data,
            media_type="application/pdf",
            headers={
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "Content-Disposition": 'attachment; filename="koruppdrag.pdf"',
            },
        )

    @routes.get("/instructions.pdf")
    def instructions_pdf(revision: str | None = Query(default=None, max_length=128)) -> Response:
        found = store()
        run_id = current(found)
        drift = state(found, run_id)
        if revision is not None and revision != switch_revision(run_id, drift):
            raise HTTPException(409, "Träffen har ändrats. Öppna instruktionerna igen.")
        package = drift.package
        pdf = next((a for a in package.attachments if a.kind == AttachmentKind.INSTRUCTIONS), None)
        kept = running.planning.file(pdf.sha256) if pdf is not None else None
        if pdf is None or kept is None:
            raise HTTPException(404, "Instruktionerna som PDF finns inte på den här hubben.")
        return Response(
            kept[1],
            media_type="application/pdf",
            headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"},
        )

    # --- Förare in Drift (TRAFIK-33): Trafikledningen and the lokledare ------------------------

    def leading(session: str | None, authorization: str | None) -> tuple[PreviewStore, str, bool]:
        """The meet that runs, for whoever leads the drivers: and whether they also run it."""
        token = session_of(session, authorization)
        found = store()
        try:
            run_id = found.current()
        except MissingRun as error:
            if login.role(token) is None:
                raise HTTPException(401, "Logga in som trafikledare eller lokledare.") from error
            raise HTTPException(404, NO_MEET) from error
        id_meet = found.package.meet.id_meet
        may.require_driver_lead(token, run_id, id_meet)
        return found, run_id, may.may_run(token, run_id, id_meet)

    def overview(found: PreviewStore, run_id: str, runs: bool) -> dict[str, Any]:
        drift = state(found, run_id)
        records = found.drivers(run_id)
        names: dict[str, str | None] = {r.id: r.name for r in records}
        now = now_utc()
        latest = {m.driver: m for m in drift.drivers.messages}
        rows: list[contract.DriverRow] = []
        for record in records:
            held = drift.drivers.service_of(record.id)
            service = drivers.find(drift, held.service) if held is not None else None
            part = drivers.current_part(drift, service) if service is not None else None
            said = latest.get(record.id)
            rows.append(
                contract.DriverRow(
                    driver=view(record, True),
                    service=drivers.offer(drift, service, names=names) if service else None,
                    checkin=drivers.checked_in(drift, drift.drivers.checkins.get(record.id), now),
                    position=drivers.position(drift, part.train, now) if part else None,
                    message=drivers.message_of(drift, said, names) if said else None,
                )
            )
        return contract.DriverOverview(
            drivers=rows,
            services=drivers.service_list(drift, names=names),
            messages=[
                drivers.message_of(drift, m, names) for m in reversed(drift.drivers.messages)
            ][:50],
            alarms=drivers.alarms(drift),
            settings=drift.drivers.settings,
            may_hand_out=True,
            may_set=runs,
            names_shown=True,
            papers=[paper_view(found, run_id, drift, p, names) for p in papers.listed(drift)][:50],
        ).model_dump(mode="json")

    def by(runs: bool) -> events.ClaimedBy:
        """Who hands out: Trafikledningen, or the lokledare (LOK-30)."""
        return "dispatcher" if runs else "loco_lead"

    @routes.get("/overview")
    def look(
        response: Response, session: SessionCookie = None, authorization: Authorization = None
    ) -> Any:
        response.headers["Cache-Control"] = "no-store"
        found, run_id, runs = leading(session, authorization)
        return overview(found, run_id, runs)

    def known(found: PreviewStore, run_id: str, driver_id: str) -> None:
        try:
            found.driver(run_id, driver_id)
        except UnknownDriver as error:
            raise HTTPException(404, "Föraren finns inte i träffen.") from error

    def unchanged(d: Drift, given: contract.HandOut | contract.TakeBack) -> None:
        # Compare inside the same Drift transaction as the assignment. A click on a
        # vacant row must never silently become an explicit reassignment (LOK-30).
        if "expected_service" not in given.model_fields_set:
            return
        current = d.drivers.service_of(given.driver)
        ref = current.service if current else None
        if ref != given.expected_service:
            raise HTTPException(409, "Förarens tjänst har ändrats. Kontrollera listan igen.")
        if given.expected_paper_status is not None:
            paper = (
                d.drivers.papers.get(ref.id)
                if ref and ref.kind == events.ServiceKind.PAPER
                else None
            )
            if not paper or paper.status != given.expected_paper_status:
                raise HTTPException(409, "Papperstjänsten har ändrats. Kontrollera beslutet igen.")
        if isinstance(given, contract.HandOut) and key_of(given.service) in d.drivers.holders:
            raise HTTPException(409, "Tjänsten har redan en förare. Kontrollera listan igen.")

    @routes.post("/hand-out")
    def hand_out(
        given: contract.HandOut,
        request: Request,
        response: Response,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> Any:
        """Dela ut en tjänst (LOK-30): taken from whoever had it; the driver's own goes back.
        Also when the driver has changed phone (LOK-40)."""
        response.headers["Cache-Control"] = "no-store"
        same_site(request)
        found, run_id, runs = leading(session, authorization)
        known(found, run_id, given.driver)
        who = by(runs)

        def assign(d: Drift, now: datetime) -> None:
            unchanged(d, given)
            drivers.claim(d, given.service, given.driver, now, by=who)

        act(found, run_id, assign, driver_id=given.driver)
        return overview(found, run_id, runs)

    @routes.post("/take-back")
    def take_back(
        given: contract.TakeBack,
        request: Request,
        response: Response,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> Any:
        response.headers["Cache-Control"] = "no-store"
        same_site(request)
        found, run_id, runs = leading(session, authorization)
        known(found, run_id, given.driver)
        who = by(runs)

        def recall(d: Drift, now: datetime) -> None:
            unchanged(d, given)
            drivers.take_back(d, given.driver, now, by=who)

        act(found, run_id, recall)
        return overview(found, run_id, runs)

    def running_it(runs: bool) -> None:
        if not runs:
            raise HTTPException(403, "Bara trafikledningen ändrar trafikspelets val.")

    @routes.post("/settings")
    def settings(
        given: events.DriverSettings,
        request: Request,
        response: Response,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> Any:
        """Förarna ser verkligheten, förarna ser tågklareringens besked, och Framme räknas som
        ankomst: per game, off by default, the dispatcher's (LOK-20, LOK-21, LOK-39)."""
        response.headers["Cache-Control"] = "no-store"
        same_site(request)
        found, run_id, runs = leading(session, authorization)
        running_it(runs)
        act(found, run_id, lambda d, now: drivers.set_settings(d, given, now))
        return overview(found, run_id, runs)

    @routes.post("/alarms/clear")
    def clear(
        given: events.ServiceRef,
        request: Request,
        response: Response,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> Any:
        """Trafikledningen has taken care of the train without a driver (LOK-35)."""
        response.headers["Cache-Control"] = "no-store"
        same_site(request)
        found, run_id, runs = leading(session, authorization)
        running_it(runs)
        act(found, run_id, lambda d, now: drivers.clear_alarm(d, given, now))
        return overview(found, run_id, runs)

    @routes.post("/paper/{paper_id}/approve")
    def approve_paper(
        paper_id: Id,
        given: contract.PaperApprove,
        request: Request,
        response: Response,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> Any:
        """Godkänn (LOK-13, LF22): the service run after the paper becomes an extra train in
        Drift with the paper's calls, which the stations see and clear, marked Efter pappret.
        Like every driftändring it is a proposal for the next version (4.4)."""
        response.headers["Cache-Control"] = "no-store"
        same_site(request)
        found, run_id, runs = leading(session, authorization)
        running_it(runs)
        act(
            found,
            run_id,
            lambda d, now: papers.approve(d, paper_id, given.train_number, now),
        )
        return overview(found, run_id, runs)

    @routes.post("/paper/{paper_id}/reject")
    def reject_paper(
        paper_id: Id,
        given: contract.PaperReject,
        request: Request,
        response: Response,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> Any:
        """Avslå: the driver no longer runs it, and is told why."""
        response.headers["Cache-Control"] = "no-store"
        same_site(request)
        found, run_id, runs = leading(session, authorization)
        running_it(runs)
        act(found, run_id, lambda d, now: papers.reject(d, paper_id, given.reason, now))
        return overview(found, run_id, runs)

    def address(request: Request, code: str) -> str:
        scheme = request.headers.get("x-forwarded-proto") or request.url.scheme
        host = request.headers.get("host") or request.url.netloc
        return f"{scheme}://{host}/lokforaren/#kod={code}"

    @routes.get("/connect")
    def connect(
        request: Request,
        response: Response,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> Any:
        """The QR code to put up at the meet: the drivers' code and the address (LOK-01)."""
        response.headers["Cache-Control"] = "no-store"
        found, run_id, _ = leading(session, authorization)
        code = found.driver_code(run_id)
        return events.Joining(code=code, url=address(request, code)).model_dump(mode="json")

    @routes.get("/connect.svg")
    def connect_qr(
        request: Request, session: SessionCookie = None, authorization: Authorization = None
    ) -> Response:
        found, run_id, _ = leading(session, authorization)
        picture = io.BytesIO()
        segno.make(address(request, found.driver_code(run_id)), error="m").save(
            picture, kind="svg", scale=6, border=2, dark="#0e1114", light="#ffffff"
        )
        return Response(
            picture.getvalue(), media_type="image/svg+xml", headers={"Cache-Control": "no-store"}
        )

    return routes

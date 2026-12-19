"""Planeringens API (steg 4a): meets, sources, the draft, the check and the versions.

Everyone may look (S1, PLAN-37); everything that changes something needs the hub's PIN or a
role at the meet in TrainMeet ID (PLAN-19, hub/rights.py): Arrangör plans, the Arrangör with Får
publicera publishes, and only Administratör withdraws a version (PLAN-24).

A source is sent as the file's bytes with its name in the address, so no form library is needed.
The file is read by Integrationer and kept as it came.
"""

from __future__ import annotations

import base64
import hashlib
import json
import logging
import re
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import PurePosixPath, PureWindowsPath
from typing import Annotated, Any, Final, Literal, NoReturn
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool

from contracts import driver as drivers
from contracts import planning
from contracts.drift import Leader
from contracts.meet import AttachmentKind, MapPoint, Meet, MeetPackage
from contracts.station_outside import StationOutside
from contracts.sync import Home
from contracts.tokens import TOKENS_PER_PAGE, TokenOwner, TokenOwnerKind
from core.clock_pack import ClockPack, ClockPackError, Layer, split_packs, style_id
from hub.cad_access import NO_CAD, CadReach
from hub.hubben import Authorization, SessionCookie, service_of, session_of
from hub.id_roles import PLANS, publishes, roles_of, withdraws
from hub.id_tokens import IdTokens, NewQuoteNeeded, PaidAnswerExpired
from hub.local import PERSON, LocalLogin
from hub.paper_reading import NoPayer, PaperReadings
from hub.rights import NOT_LOGGED_IN, Rights
from integrationer import (
    ai,
    cad_assembly,
    derive,
    graph_picture,
    planning_json,
    scanned,
    station_lists,
    track_picture,
)
from planering import compare, export
from planering.store import Planning, PlanningError
from synk.home import Homes
from synk.link import Links
from synk.store import SyncError, Versions

LOGGER = logging.getLogger("planering.klocka")
MAX_UPLOAD: Final = planning_json.MAX_BYTES
MAX_CLOCK: Final = 2 * 1024 * 1024
# De allmänna instruktionerna som PDF (PLAN-40): a few pages, not a whole booklet of duties.
MAX_INSTRUCTIONS_PDF: Final = 10 * 1024 * 1024
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")


def _fail(error: PlanningError | SyncError) -> NoReturn:
    raise HTTPException(error.status, str(error)) from error


def filename(name: str) -> str:
    """The file's own name, without folders or control characters."""
    base = PureWindowsPath(PurePosixPath(name).name).name
    return _CONTROL.sub("", base).strip()[:200] or "underlag"


def router(
    store: Planning,
    kept: Versions,
    links: Links,
    homes: Homes,
    me: Callable[[], tuple[str, str]],
    login: LocalLogin,
    published: Callable[[str], None] = lambda meet: None,
    rights: Rights | None = None,
    tokens: IdTokens | None = None,
    cad: CadReach | None = None,
    runs_meet: Callable[[str | None, str], bool] = lambda token, meet: False,
    confirmed: Callable[[str, dict[int, str]], tuple[int, Leader] | None] = lambda meet, keys: None,
) -> APIRouter:
    """rights: who may plan which meet: the hub's PIN, or Administratör and Arrangör at the
    meet in TrainMeet ID (PLAN-19, #78). tokens: TrainMeets AI through the meter in ID, in a
    cloud hub with ID's API (#79). cad: TrainMeet CAD, for Anläggning från CAD (CAD-11)."""
    may = rights if rights is not None else Rights(login)
    readings = PaperReadings(login, tokens, may.roles)

    def at_home(request: Request) -> Callable[[], None]:
        """Träffens hem (H35, SYNK-16): a meet is changed only where its home is. Elsewhere it
        is looked at, and its versions come from the home."""
        meet = request.path_params.get("meet")
        if request.method != "POST" or not meet:
            return lambda: None
        hub_id, hub_name = me()
        home = homes.home(meet, hub_id, hub_name)
        if not home.here:
            raise HTTPException(
                409, f"Träffens hem är {home.hub_name}. Planera där, eller ta hem träffen hit."
            )

        def writable(current: Home) -> None:
            if homes.returning(current):
                raise HTTPException(
                    409,
                    "Pi:n väntar på besked om flytten. "
                    "Gå till Molnet och välj Lämna tillbaka igen.",
                )

        writable(home)

        def still_here() -> None:
            # H81: only read inside the shared write transaction. me() can itself write.
            current = homes.home(meet, hub_id, hub_name)
            writable(current)
            if not current.here or current.generation != home.generation:
                raise HTTPException(409, "Träffens hem har ändrats. Läs in träffen igen.")

        return still_here

    home_check = Depends(at_home)
    routes = APIRouter(prefix="/api/planering/1", dependencies=[home_check])

    def id_meet_of(meet: str) -> UUID | None:
        try:
            return store.draft(meet).meet.id_meet
        except PlanningError:
            return None

    def planner(meet: str, session: str | None, authorization: str | None) -> None:
        """The PIN, or Administratör or Arrangör at the meet in TrainMeet ID (PLAN-19)."""
        may.require_planner(session_of(session, authorization), id_meet_of(meet))

    @routes.get("/meets")
    def meets(
        response: Response, session: SessionCookie = None, authorization: Authorization = None
    ) -> list[dict[str, Any]]:
        """The meets with their versions, which Synk keeps (SYNK-08), and the meets this hub
        follows in the cloud (SYNK-02): those are planned there, and run here. may_plan,
        may_publish and may_withdraw say what the one asking may do at each (PLAN-19,
        PLAN-24)."""
        response.headers["Cache-Control"] = "no-store"
        published = kept.meets()
        away = homes.elsewhere(me()[0])
        held = may.roles_by_meet(session_of(session, authorization))

        def rights(meet: Meet) -> dict[str, bool]:
            if held is None:
                return {"may_plan": True, "may_publish": True, "may_withdraw": True}
            roles = held.get(str(meet.id_meet), set()) if meet.id_meet else set()
            return {
                "may_plan": bool(roles & PLANS),
                "may_publish": publishes(roles),
                "may_withdraw": withdraws(roles),
            }

        planned = [
            summary.model_copy(
                update={
                    "versions": published.get(summary.meet.id, []),
                    "start_days": kept.start_days(published.get(summary.meet.id, [])),
                    "home": away.get(summary.meet.id),
                    **rights(summary.meet),
                }
            )
            for summary in store.meets()
        ]
        mine = {summary.meet.id for summary in planned}
        followed = []
        for cloud in links.clouds({}):
            found = published.get(cloud.meet, [])
            if cloud.meet in mine or not found:
                continue
            meet = kept.package(cloud.meet, found[-1].number).meet
            followed.append(
                planning.MeetSummary(
                    meet=meet,
                    versions=found,
                    start_days=kept.start_days(found),
                    home=cloud.cloud_name,
                )
            )
        return [summary.model_dump(mode="json") for summary in [*followed, *planned]]

    @routes.post("/meets", status_code=201)
    def create(
        new: planning.NewMeet,
        response: Response,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        response.headers["Cache-Control"] = "no-store"
        token = session_of(session, authorization)
        if not login.valid(token):
            # Someone logged in with TrainMeet ID makes the meet from a meet in ID they plan
            # (ID10, PLAN-19); the hub's meet is linked to it, once.
            if login.role(token) != PERSON:
                raise HTTPException(401, NOT_LOGGED_IN)
            if new.id_meet is None:
                raise HTTPException(422, "Välj träffen i TrainMeet ID som träffen hör till.")
            may.require_planner(token, new.id_meet)
            if any(s.meet.id_meet == new.id_meet for s in store.meets()):
                raise HTTPException(409, "Den träffen i TrainMeet ID finns redan i hubben.")
        try:
            return store.create(new).model_dump(mode="json")
        except PlanningError as error:
            _fail(error)

    @routes.get("/id-meets")
    def id_meets(
        response: Response, session: SessionCookie = None, authorization: Authorization = None
    ) -> list[dict[str, Any]]:
        """Ny träff for someone logged in with TrainMeet ID: the meets in ID they plan, as the
        club's admin or the organizer (ID10, PLAN-19), and the hub's meet made from each."""
        response.headers["Cache-Control"] = "no-store"
        token = session_of(session, authorization)
        person = login.person(token) if login.role(token) == PERSON else None
        if person is None or may.roles is None:
            return []
        made = {str(s.meet.id_meet): s.meet.id for s in store.meets() if s.meet.id_meet}
        return [
            planning.IdMeetChoice(
                id=m.id,
                name=m.name,
                club_name=m.club_name,
                starts_on=m.starts_on,
                ends_on=m.ends_on,
                hub_meet=made.get(str(m.id)),
            ).model_dump(mode="json")
            for m in may.roles.meets(person.id)
            if roles_of(m) & PLANS
        ]

    @routes.get("/meets/{meet}")
    def draft(meet: str, response: Response) -> dict[str, Any]:
        response.headers["Cache-Control"] = "no-store"
        try:
            return store.draft(meet).model_dump(mode="json")
        except PlanningError as error:
            _fail(error)

    @routes.post("/meets/{meet}/sources", status_code=201)
    async def add_source(
        meet: str,
        request: Request,
        response: Response,
        still_here: Callable[[], None] = home_check,
        name: str = Query(min_length=1, max_length=300),
        transcribe: Literal["lists", "picture", "graph"] | None = Query(default=None),
        quote_for: Literal["lists", "picture", "graph"] | None = Query(default=None),
        rewrite: Annotated[list[int] | None, Query(max_length=scanned.MAX_PAGES)] = None,
        ai_by: Literal["own", "trainmeet"] = Query(default="own", alias="ai"),
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """Lägg till underlag: the file's bytes in the body, its name in the address. The file
        is read and what it would change is shown; nothing changes until it is laid in. A
        scanned file first answers 202 with the pages to transcribe (IMPORT-05); sent again with
        transcribe, the hub's own AI writes them down: as station lists, or as the track
        picture. With ai=trainmeet TrainMeets AI writes them down through the meter in ID
        instead, which the planner chose after being told where and who pays (TK12, #79)."""
        response.headers["Cache-Control"] = "no-store"
        await run_in_threadpool(planner, meet, session, authorization)
        chunks: list[bytes] = []
        size = 0
        async for chunk in request.stream():
            size += len(chunk)
            if size > MAX_UPLOAD:
                raise HTTPException(413, f"Filen är större än {MAX_UPLOAD // (1024 * 1024)} MB.")
            chunks.append(chunk)
        data = b"".join(chunks)
        if not data:
            raise HTTPException(422, "Filen är tom.")
        # Even the text-layer check can wait for the PDF reader. Keep the
        # event loop free for Drift while that worker reads the file (DRIFT-20).
        needs_ai = await run_in_threadpool(scanned.needs_ai, data, filename(name))
        await run_in_threadpool(still_here)
        if needs_ai:
            token = session_of(session, authorization)
            try:
                asked = await run_in_threadpool(
                    _scanned,
                    still_here,
                    meet,
                    filename(name),
                    data,
                    transcribe,
                    token,
                    ai_by,
                    quote_for,
                    request.headers.get("X-TrainMeet-Quote"),
                    response,
                    rewrite,
                )
            except NewQuoteNeeded:
                # Already completed pages are saved. Quote only the remaining pages.
                await run_in_threadpool(planner, meet, session, authorization)
                asked = await run_in_threadpool(
                    _scanned,
                    still_here,
                    meet,
                    filename(name),
                    data,
                    None,
                    token,
                    ai_by,
                    transcribe,
                    None,
                    response,
                    rewrite,
                )
            if isinstance(asked, planning.AiPages):
                response.status_code = 202
                return asked.model_dump(mode="json")
            return asked
        return await run_in_threadpool(_read, still_here, meet, filename(name), data)

    def _read(still_here: Callable[[], None], meet: str, name: str, data: bytes) -> dict[str, Any]:
        lower = name.casefold()
        lists = station_lists.is_lists(name)
        drawn = lower.endswith(".pdf")
        if not (
            lists
            or drawn
            or lower.endswith((".json", ".json.gz", ".gz"))
            or data[:2] == b"\x1f\x8b"
        ):
            raise HTTPException(
                415,
                "Den filtypen läses inte än. Lägg till Tellurians planeringsfil (JSON), "
                "stationslistorna (ODT, ZIP, Excel, CSV eller PDF) eller banbilden (PDF).",
            )
        try:
            current = store.draft(meet)
        except PlanningError as error:
            _fail(error)
        digest = hashlib.sha256(data).hexdigest()
        if _is_outside(data):
            return _station(still_here, meet, name, data, current, digest)
        if drawn and track_picture.is_picture(data):
            return _picture(still_here, meet, name, data, current, digest)
        if lists or drawn:
            return _lists(still_here, meet, name, data, current, digest)
        source = planning.Source(
            id=f"u-{digest[:12]}",
            kind=planning.SourceKind.PLANNING_JSON,
            filename=name,
            size=len(data),
            sha256=digest,
            level=planning_json.LEVEL,
            added=datetime.now(UTC),
        )
        try:
            result = planning_json.read(data, meet=current.meet, source=source)
        except planning_json.PlanError as error:
            raise HTTPException(422, str(error)) from error
        added = next(
            (s for s in current.sources if s.kind == planning.SourceKind.STATION_LISTS), None
        )
        try:
            if added is not None and (found := _stored_lists(meet, added)) is not None:
                result = station_lists.judged_anew(found, result)
            return store.preview(
                meet, source, data, result, revision=current.revision, guard=still_here
            ).model_dump(mode="json")
        except PlanningError as error:
            _fail(error)

    def _station(
        still_here: Callable[[], None],
        meet: str,
        name: str,
        data: bytes,
        current: planning.Draft,
        digest: str,
    ) -> dict[str, Any]:
        """Stationens utsida från TKL (IMPORT-10): its tracks and exits, to couple to a place
        in Data. The plan's track names that differ become questions (IMPORT-18)."""
        try:
            outside = StationOutside.model_validate_json(data)
        except ValueError as error:
            raise HTTPException(422, "Stationens utsida gick inte att läsa.") from error
        source = planning.Source(
            id=f"u-{digest[:12]}",
            kind=planning.SourceKind.STATION_OUTSIDE,
            filename=name,
            size=len(data),
            sha256=digest,
            level=current.report.level if current.report else 4,
            added=datetime.now(UTC),
        )
        try:
            review = store.stage_station(
                meet, source, data, revision=current.revision, guard=still_here
            )
        except PlanningError as error:
            _fail(error)
        before = next(
            (s for s in current.stations if s.outside.station_id == outside.station_id), None
        )
        told = (
            "Samma utsida som redan finns; inget ändras."
            if before is not None and before.outside == outside
            else f"Version {before.version + 1} av stationen ersätter version {before.version}."
            if before is not None
            else "Koppla stationen till en driftplats i Data."
        )
        report = planning.ImportReport(
            source=source.id,
            level=source.level,
            notes=[
                f"Stationen {outside.name}: {len(outside.tracks)} spår och "
                f"{len(outside.exits)} utfarter. {told}"
            ],
        )
        return planning.ImportPreview(
            source=source, report=report, first=False, review=review
        ).model_dump(mode="json")

    def _stored_lists(meet: str, source: planning.Source) -> station_lists.Lists | None:
        """Lists already among the sources, read again from the file as it came: with code, or
        from the saved transcriptions of a scanned file."""
        _, body = store.source_file(meet, source.id)
        try:
            if scanned.needs_ai(body, source.filename):
                pages = scanned.pages(body, source.filename)
                saved = {
                    p.digest: store.source_transcript(meet, source.id, p.digest) for p in pages
                }
                if any(text is None for text in saved.values()):
                    return None
                return scanned.lists(source.filename, pages, lambda p: saved[p.digest] or "")
            return station_lists.read(body, source.filename)
        except station_lists.ListError:
            return None

    def _photo(page: scanned.Page) -> str:
        """The key a photo's transcription as the track picture is kept by."""
        return hashlib.sha256(
            track_picture.PHOTO_VERSION.encode() + b"\0" + page.image.data
        ).hexdigest()

    def _graph_key(page: scanned.Page) -> str:
        """The key a page's transcription as the graph is kept by."""
        version = graph_picture.VERSION.encode()
        return hashlib.sha256(version + b"\0" + page.image.data).hexdigest()

    def _graphed(
        meet: str, current: planning.Draft
    ) -> tuple[list[graph_picture.Line] | None, planning.Source | None]:
        """The graph already among the sources, from its saved transcription."""
        graphed = next(
            (s for s in current.sources if s.kind == planning.SourceKind.GRAPH_PICTURE), None
        )
        if graphed is None:
            return None, None
        _, body = store.source_file(meet, graphed.id)
        try:
            texts = [
                store.source_transcript(meet, graphed.id, _graph_key(p))
                for p in scanned.pages(body, graphed.filename)
            ]
            if any(text is None for text in texts):
                return None, None
            return [line for text in texts for line in graph_picture.lines(text or "")], graphed
        except (graph_picture.GraphError, station_lists.ListError):
            return None, None

    def _scanned(
        still_here: Callable[[], None],
        meet: str,
        name: str,
        data: bytes,
        transcribe: Literal["lists", "picture", "graph"] | None,
        token: str | None = None,
        ai_by: Literal["own", "trainmeet"] = "own",
        quote_for: Literal["lists", "picture", "graph"] | None = None,
        accepted: str | None = None,
        response: Response | None = None,
        rewrite: list[int] | None = None,
    ) -> planning.AiPages | dict[str, Any]:
        """Skannade stationslistor (4c2): the pages to write down first, then, asked to, the
        hub's own AI writes down the pages not already written, and code reads the rows. Each
        page's transcription is kept, so the same file never costs twice (IMPORT-15)."""
        try:
            current = store.draft(meet)
            pages = scanned.pages(data, name)
        except station_lists.ListError as error:
            raise HTTPException(422, str(error)) from error
        except PlanningError as error:
            _fail(error)
        if transcribe and quote_for:
            raise HTTPException(422, "Be om ett pris eller beställ avskriften, inte båda.")
        kind = transcribe or quote_for or "lists"
        if kind == "picture":
            pages = pages[:1]
            pages = [scanned.Page(p.number, p.image, _photo(p)) for p in pages]
        elif kind == "graph":
            pages = [scanned.Page(p.number, p.image, _graph_key(p)) for p in pages]
        # A digest already includes the purpose's transcription version. Scope it to the
        # paying account, or to this local plan when no ID account is involved.
        initial = _trainmeet_ai(meet, token, 0)
        scope = f"{initial[2].kind}:{initial[2].id}" if initial else f"local:{meet}"
        if any(not 1 <= n <= len(pages) for n in rewrite or []):
            raise HTTPException(422, "Välj en sida som finns i underlaget.")
        replace = {pages[n - 1].digest for n in rewrite or []}
        links: dict[str, tuple[str, str]] = {}
        saved: dict[str, str] = {}
        expired: list[int] = []
        digest = hashlib.sha256(data).hexdigest()
        original_kind = {
            "lists": planning.SourceKind.STATION_LISTS,
            "graph": planning.SourceKind.GRAPH_PICTURE,
            "picture": planning.SourceKind.TRACK_PICTURE,
        }[kind]
        legacy = any(
            source.id == f"u-{digest[:12]}"
            and source.sha256 == digest
            and source.kind == original_kind
            for source in current.sources
        )

        def resume(work: str) -> str | None:
            kept = store.transcript(work)
            if kept is not None:
                return kept
            if initial is None or tokens is None:
                return None
            reservation = store.page_reservation(work)
            if reservation is None:
                return None
            answer = tokens.recover_page(initial[2], UUID(reservation))
            if answer is not None:
                return store.keep_transcript(work, answer.model, answer.text)
            store.release_page(work)
            return None

        for number, page in enumerate(pages, 1):
            if page.digest in links:
                continue
            basis = hashlib.sha256(f"{scope}|{kind}|{page.digest}".encode()).hexdigest()
            work = store.chosen_transcript(basis)
            # Pre-upgrade answers had no owner. Only reuse one when this exact source
            # is already in this plan and the planner may read it.
            if legacy and work == basis and store.transcript(work) is None:
                old = store.transcript(page.digest)
                if old is not None:
                    with store.writing_page(work):
                        if store.page_reservation(work) is None:
                            store.keep_transcript(work, "tidigare avskrift", old)
            if page.digest in replace:
                if store.transcript(work) is None and store.page_reservation(work) is None:
                    raise HTTPException(422, "Den här sidan har ingen tidigare avskrift.")
                work = hashlib.sha256(f"rewrite|{work}".encode()).hexdigest()
            links[page.digest] = (basis, work)
            text = store.transcript(work)
            if text is None and store.page_reservation(work):
                with store.writing_page(work):
                    try:
                        text = resume(work)
                    except PaidAnswerExpired:
                        expired.append(number)
            if text is not None:
                saved[page.digest] = text
        setting = login.ai()
        pending = {p.digest: p for p in pages if p.digest not in saved}
        left = len(pending)
        offered = _trainmeet_ai(meet, token, left)
        if (initial[1:] if initial else None) != (offered[1:] if offered else None):
            raise HTTPException(409, "Kontot har ändrats. Öppna underlaget igen.")
        metered = ai_by == "trainmeet" and left > 0
        # The price, payer and recipient must still be the ones the planner saw.
        # The balance itself can change without changing the price. This is a
        # comparison, not a credential. Rights and sufficient funds are checked anew.
        prompt = (
            track_picture.PHOTO_PROMPT
            if kind == "picture"
            else graph_picture.PROMPT
            if kind == "graph"
            else scanned.PROMPT
        )
        quote = planning.AiPages(
            filename=name,
            pages=len(saved) + left,
            saved=len(saved),
            model=setting.model if setting else None,
            tokens=scanned.tokens(list(pending.values()), prompt),
            trainmeet_ai=offered[0] if offered else None,
        )
        terms = [
            meet,
            kind,
            links,
            rewrite,
            [p.digest for p in pages],
            list(pending),
            quote.model_dump(mode="json", exclude={"trainmeet_ai": {"available"}}),
            (offered[1], str(offered[2].kind), str(offered[2].id), offered[3]) if offered else None,
            (setting.format, setting.address, str(setting.checked)) if setting else None,
        ]
        marker = hashlib.sha256(json.dumps(terms, sort_keys=True).encode()).hexdigest()
        require_quote = left > 0 and (metered or setting is not None or accepted is not None)
        if transcribe is None or expired or (require_quote and accepted != marker):
            if response is not None:
                response.headers["X-TrainMeet-Quote"] = marker
                response.headers["X-TrainMeet-Quote-For"] = kind
                response.headers["X-TrainMeet-Page-Count"] = str(len(pages))
                if expired:
                    response.headers["X-TrainMeet-Expired"] = ",".join(map(str, expired))
            return quote
        if metered and offered is None:
            raise HTTPException(
                422,
                "TrainMeets AI finns i molnhubben för den som är inloggad med TrainMeet ID.",
            )
        if metered and offered is not None and offered[0].available < offered[0].price:
            raise HTTPException(
                402,
                f"Saldot räcker inte: {offered[0].available} tokens kvar, {offered[0].price} "
                "behövs. Köp fler eller använd egen AI.",
            )
        if left and not metered and setting is None:
            raise HTTPException(
                422,
                "Den här filen behöver AI. Koppla in egen AI under Inställningar → Den här "
                "hubben → AI först.",
            )

        def transcript(page: scanned.Page) -> str:
            if page.digest in saved:
                return saved[page.digest]
            work = links[page.digest][1]
            with store.writing_page(work):
                # Another request may have finished, or stopped after ID drew the price.
                try:
                    text = resume(work)
                except PaidAnswerExpired:
                    raise NewQuoteNeeded() from None
                if text is None:
                    text = write_page(page, work)
                saved[page.digest] = text
                return text

        def write_page(page: scanned.Page, work: str) -> str:
            may.require_planner(token, id_meet_of(meet))
            if metered:
                assert offered is not None and tokens is not None
                current_offer = _trainmeet_ai(meet, token, left)
                if (
                    current_offer is None
                    or current_offer[1:] != offered[1:]
                    or current_offer[0].model_copy(update={"available": 0})
                    != offered[0].model_copy(update={"available": 0})
                ):
                    raise NewQuoteNeeded()
                if offered[3] is None:
                    raise HTTPException(503, "TrainMeet ID behöver uppdateras innan AI kan läsa.")
                person, owner = offered[1], offered[2]
                key = store.page_request(work)
                try:
                    read = tokens.read(
                        person,
                        owner,
                        prompt,
                        page.image,
                        f"En sida i importen: {name}",
                        8192,
                        amount=0 if offered[0].own_ai else TOKENS_PER_PAGE,
                        ai_revision=offered[3],
                        request_key=key,
                        before_send=lambda r: store.reserve_page(work, key, str(r)),
                    )
                except NewQuoteNeeded:
                    if store.page_reservation(work) is None:
                        store.release_page(work)
                    raise
                except PaidAnswerExpired:
                    raise NewQuoteNeeded() from None
                return store.keep_transcript(work, read.model, read.text)
            assert setting is not None
            if login.ai() != setting:
                raise NewQuoteNeeded()
            text = ai.ask(service_of(setting), prompt, [page.image], max_tokens=8192)
            return store.keep_transcript(work, setting.model, text)

        if transcribe == "picture":
            try:
                picture = track_picture.from_photo(
                    transcript(pages[0]), *scanned.dimensions(pages[0].image)
                )
            except ai.AiError as error:
                raise HTTPException(502, f"Avskriften stannade: {error}") from None
            except (track_picture.PictureError, station_lists.ListError) as error:
                raise HTTPException(422, str(error)) from error
            return _picture(still_here, meet, name, data, current, digest, picture, links)
        if transcribe == "graph":
            try:
                found_lines = [
                    line for page in pages for line in graph_picture.lines(transcript(page))
                ]
            except ai.AiError as error:
                raise HTTPException(502, f"Avskriften stannade: {error}") from None
            except graph_picture.GraphError as error:
                raise HTTPException(422, str(error)) from error
            return _graph(
                still_here, meet, name, data, current, digest, found_lines, len(pages), links
            )
        try:
            found = scanned.lists(name, pages, transcript)
        except ai.AiError as error:
            raise HTTPException(502, f"Avskriften stannade: {error}") from None
        except station_lists.ListError as error:
            raise HTTPException(422, str(error)) from error
        return _lists(still_here, meet, name, data, current, digest, found, links)

    def _trainmeet_ai(
        meet: str, token: str | None, pages: int
    ) -> tuple[planning.TrainMeetAi, str, TokenOwner, str | None] | None:
        """TrainMeets AI for the one who asks (#79): in the cloud hub with ID's API, to someone
        logged in with TrainMeet ID. The meet's owner pays (TK16): the club of the meet in ID,
        or else the person. None where it is not offered."""
        if tokens is None or may.roles is None or login.role(token) != PERSON:
            return None
        person = login.person(token)
        if person is None:
            return None
        owner = TokenOwner(kind=TokenOwnerKind.PERSON, id=UUID(person.id))
        id_meet = id_meet_of(meet)
        if id_meet is not None:
            club = next((m for m in may.roles.meets(person.id) if m.id == id_meet), None)
            if club is not None:
                owner = TokenOwner(kind=TokenOwnerKind.CLUB, id=club.club)
        balance = tokens.balance(person.id, owner)
        # With own AI on the account the meter reads with it, and nothing is drawn (TK4).
        offer = planning.TrainMeetAi(
            payer=balance.title,
            available=balance.available,
            price=0 if balance.own_ai else TOKENS_PER_PAGE * pages,
            own_ai=balance.own_ai,
        )
        return offer, person.id, owner, balance.ai_revision

    def _source_id(digest: str, links: dict[str, tuple[str, str]] | None) -> str:
        if not links:
            return f"u-{digest[:12]}"
        # Two readings of the same bytes can yield different previews. Applying one
        # must never accept another planner's newer reading of the same file.
        key = json.dumps([digest, links], sort_keys=True).encode()
        return "u-" + hashlib.sha256(key).hexdigest()[:24]

    def _lists(
        still_here: Callable[[], None],
        meet: str,
        name: str,
        data: bytes,
        current: planning.Draft,
        digest: str,
        given: station_lists.Lists | None = None,
        links: dict[str, tuple[str, str]] | None = None,
    ) -> dict[str, Any]:
        """Stationslistorna (4c1): with the planning file in the draft, each list is judged
        against it, row by row (IMPORT-27). Without it, the lists build the draft: trains,
        places, sections and place kinds derived, marked osäkra (IMPORT-17)."""
        planned = current.package is not None and any(
            s.kind == planning.SourceKind.PLANNING_JSON for s in current.sources
        )
        source = planning.Source(
            id=_source_id(digest, links),
            kind=planning.SourceKind.STATION_LISTS,
            filename=name,
            size=len(data),
            sha256=digest,
            level=station_lists.LEVEL,
            added=datetime.now(UTC),
        )
        try:
            found = given or station_lists.read(data, name)
            source = source.model_copy(update={"pages_read": found.pages_read})
            if planned and current.package is not None:
                result = station_lists.judge(found, plan=current.package, source=source)
            else:
                picture, drawn = _drawn(meet, current)
                graph, graphed = _graphed(meet, current)
                result = derive.draft(
                    found,
                    meet=current.meet,
                    source=source,
                    picture=picture,
                    drawn=drawn,
                    graph=graph,
                    graphed=graphed,
                )
        except station_lists.ListError as error:
            raise HTTPException(422, str(error)) from error
        try:
            return store.preview(
                meet, source, data, result, links, revision=current.revision, guard=still_here
            ).model_dump(mode="json")
        except PlanningError as error:
            _fail(error)

    def _drawn(
        meet: str, current: planning.Draft
    ) -> tuple[track_picture.Picture | None, planning.Source | None]:
        """The track picture already among the sources, read again from the file as it came."""
        drawn = next(
            (s for s in current.sources if s.kind == planning.SourceKind.TRACK_PICTURE), None
        )
        if drawn is None:
            return None, None
        _, body = store.source_file(meet, drawn.id)
        try:
            if scanned.needs_ai(body, drawn.filename):
                page = scanned.pages(body, drawn.filename)[0]
                text = store.source_transcript(meet, drawn.id, _photo(page))
                if text is None:
                    return None, None
                size = scanned.dimensions(page.image)
                return track_picture.from_photo(text, *size), drawn
            return track_picture.read(body), drawn
        except (track_picture.PictureError, station_lists.ListError):
            return None, None

    def _picture(
        still_here: Callable[[], None],
        meet: str,
        name: str,
        data: bytes,
        current: planning.Draft,
        digest: str,
        given: track_picture.Picture | None = None,
        links: dict[str, tuple[str, str]] | None = None,
    ) -> dict[str, Any]:
        """Banbilden (4c1, level 2): with the station lists and no planning file, the draft is
        derived again with the picture: the places in between, the sections it shows and
        double track, and the map in Bana. With the planning file it is kept as a source."""
        source = planning.Source(
            id=_source_id(digest, links),
            kind=planning.SourceKind.TRACK_PICTURE,
            filename=name,
            size=len(data),
            sha256=digest,
            level=track_picture.LEVEL,
            added=datetime.now(UTC),
        )
        try:
            picture = given or track_picture.read(data)
            source = source.model_copy(update={"pages_read": picture.pages_read})
        except track_picture.PictureError as error:
            raise HTTPException(422, str(error)) from error
        kinds = {s.kind: s for s in current.sources}
        try:
            if planning.SourceKind.PLANNING_JSON in kinds and current.package is not None:
                note = "Planeringsfilen har redan banan; banbilden sparas som underlag."
                result = planning.ImportResult(
                    package=current.package,
                    report=planning.ImportReport(
                        source=source.id, level=track_picture.LEVEL, notes=[note]
                    ),
                    checks_only=True,
                )
            elif (lists := kinds.get(planning.SourceKind.STATION_LISTS)) is not None and (
                found := _stored_lists(meet, lists)
            ) is not None:
                graph, graphed = _graphed(meet, current)
                result = derive.draft(
                    found,
                    meet=current.meet,
                    source=lists,
                    picture=picture,
                    drawn=source,
                    graph=graph,
                    graphed=graphed,
                )
                report = result.report.model_copy(update={"source": source.id})
                result = result.model_copy(update={"report": report})
            else:
                raise HTTPException(
                    422, "Lägg till stationslistorna först. Banbilden bygger vidare på dem."
                )
            return store.preview(
                meet, source, data, result, links, revision=current.revision, guard=still_here
            ).model_dump(mode="json")
        except station_lists.ListError as error:
            raise HTTPException(422, str(error)) from error
        except PlanningError as error:
            _fail(error)

    def _graph(
        still_here: Callable[[], None],
        meet: str,
        name: str,
        data: bytes,
        current: planning.Draft,
        digest: str,
        lines: list[graph_picture.Line],
        pages_read: int,
        links: dict[str, tuple[str, str]] | None = None,
    ) -> dict[str, Any]:
        """Grafen (4c2, level 3): with the station lists and no planning file, the draft is
        derived again with the graph's lines: the order along each line, the lines in Graf, and
        the sections it confirms. With the planning file it is kept as a source."""
        source = planning.Source(
            id=_source_id(digest, links),
            kind=planning.SourceKind.GRAPH_PICTURE,
            filename=name,
            size=len(data),
            sha256=digest,
            level=graph_picture.LEVEL,
            added=datetime.now(UTC),
            pages_read=pages_read,
        )
        kinds = {s.kind: s for s in current.sources}
        try:
            if planning.SourceKind.PLANNING_JSON in kinds and current.package is not None:
                note = "Planeringsfilen har redan grafen; grafen sparas som underlag."
                result = planning.ImportResult(
                    package=current.package,
                    report=planning.ImportReport(
                        source=source.id, level=graph_picture.LEVEL, notes=[note]
                    ),
                    checks_only=True,
                )
            elif (lists := kinds.get(planning.SourceKind.STATION_LISTS)) is not None and (
                found := _stored_lists(meet, lists)
            ) is not None:
                picture, drawn = _drawn(meet, current)
                result = derive.draft(
                    found,
                    meet=current.meet,
                    source=lists,
                    picture=picture,
                    drawn=drawn,
                    graph=lines,
                    graphed=source,
                )
                report = result.report.model_copy(update={"source": source.id})
                result = result.model_copy(update={"report": report})
            else:
                raise HTTPException(
                    422, "Lägg till stationslistorna först. Grafen bygger vidare på dem."
                )
            return store.preview(
                meet, source, data, result, links, revision=current.revision, guard=still_here
            ).model_dump(mode="json")
        except station_lists.ListError as error:
            raise HTTPException(422, str(error)) from error
        except PlanningError as error:
            _fail(error)

    # --- Anläggning från CAD (CAD-11, CAD-12, K4) --------------------------------------------
    # The cloud hub asks TrainMeet CAD with the planner's own access token from ID (#78). What
    # CAD gives is kept as it came, read by Integrationer and laid in like any other source.

    @routes.get("/meets/{meet}/cad")
    def cad_assemblies(
        meet: str,
        response: Response,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """The planner's assemblies in CAD, or why Anläggning från CAD is grey."""
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        token = session_of(session, authorization)
        why = cad.why_not(token) if cad is not None else NO_CAD
        access = cad.token(token) if cad is not None and why is None else None
        if why is not None or access is None or cad is None or cad.client is None:
            reason = why or "Inloggningen med TrainMeet ID har gått ut. Logga in igen."
            return planning.CadAssemblies(available=False, reason=reason).model_dump(mode="json")
        try:
            found = cad.client.assemblies(access)
        except cad_assembly.CadError as error:
            return planning.CadAssemblies(available=False, reason=str(error)).model_dump(
                mode="json"
            )
        choices = [
            planning.CadChoice(
                id=a.id,
                name=a.name,
                scale=a.scale.value,
                modules=a.modules,
                revision=a.revision,
                problems=a.problems,
                owner=a.owner.name,
                changed_at=a.changed_at,
            )
            for a in found
        ]
        return planning.CadAssemblies(available=True, assemblies=choices).model_dump(mode="json")

    @routes.post("/meets/{meet}/cad/{assembly}", status_code=201)
    def add_cad_assembly(
        meet: str,
        assembly: UUID,
        response: Response,
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """Lägg till underlag from CAD: the assembly fetched with the planner's token, kept as it
        came and read; what it gives the plan is shown, and nothing changes until it is laid in."""
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        token = session_of(session, authorization)
        why = cad.why_not(token) if cad is not None else NO_CAD
        if why is not None or cad is None or cad.client is None:
            raise HTTPException(409 if why == NO_CAD else 401, why)
        access = cad.token(token)
        if access is None:
            raise HTTPException(401, "Inloggningen med TrainMeet ID har gått ut. Logga in igen.")
        try:
            revision = store.draft(meet).revision
        except PlanningError as error:
            _fail(error)
        try:
            data = cad.client.assembly(access, assembly)
            given = cad_assembly.parse(data)
        except cad_assembly.CadError as error:
            status = error.status if error.status in (401, 404, 413, 422) else 502
            raise HTTPException(status, str(error)) from None
        except cad_assembly.AssemblyError as error:
            raise HTTPException(502, str(error)) from None
        if given.id != assembly:
            raise HTTPException(502, "CAD svarade med en annan anläggning.")
        digest = hashlib.sha256(data).hexdigest()
        source = planning.Source(
            id=f"u-{digest[:12]}",
            kind=planning.SourceKind.CAD_ASSEMBLY,
            filename=filename(f"{given.name}, revision {given.revision}.json"),
            size=len(data),
            sha256=digest,
            level=cad_assembly.LEVEL,
            added=datetime.now(UTC),
        )
        try:
            layout, selection = cad_assembly.review(given, source.id)
            preview = store.stage_assembly(
                meet, source, data, layout, revision=revision, guard=still_here
            )
            return preview.model_copy(update={"cad": selection}).model_dump(mode="json")
        except cad_assembly.AssemblyError as error:
            raise HTTPException(422, str(error)) from None
        except PlanningError as error:
            _fail(error)

    @routes.post("/meets/{meet}/sources/{source}/apply")
    def apply(
        meet: str,
        source: str,
        review: planning.SourceReview,
        response: Response,
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """Lägg in i utkastet: the source that waits comes into the draft."""
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        try:
            return store.apply(meet, source, review, guard=still_here).model_dump(mode="json")
        except PlanningError as error:
            _fail(error)

    @routes.get("/meets/{meet}/sources/{source}")
    def source_file(
        meet: str, source: str, session: SessionCookie = None, authorization: Authorization = None
    ) -> Response:
        """The source as it came. Only for the administrator: a file may hold more than the
        meet needs."""
        planner(meet, session, authorization)
        try:
            found, body = store.source_file(meet, source)
        except PlanningError as error:
            _fail(error)
        quoted = found.filename.replace('"', "")
        return Response(
            body,
            media_type="application/octet-stream",
            headers={
                "Cache-Control": "no-store",
                "Content-Disposition": f"attachment; filename*=UTF-8''{_encode(quoted)}",
            },
        )

    # --- Förarna (PLAN-40, LOK-34): the general instructions as PDF -------------------------
    # The text goes through /changes like every other change; the PDF's bytes come here, are
    # kept beside the package by their checksum, and the package gets the attachment.

    @routes.post("/meets/{meet}/duties/{duty}/original.pdf")
    async def put_original(
        meet: str,
        duty: str,
        request: Request,
        response: Response,
        still_here: Callable[[], None] = home_check,
        revision: int = Query(ge=0),
        remove: bool = False,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """One original per duty. The name of the source file never enters the public plan."""
        response.headers["Cache-Control"] = "no-store"
        await run_in_threadpool(planner, meet, session, authorization)
        data = bytearray()
        async for chunk in request.stream():
            if remove and chunk:
                raise HTTPException(400, "Skicka ingen fil vid borttagning.")
            if len(data) + len(chunk) > MAX_INSTRUCTIONS_PDF:
                raise HTTPException(413, "En tjänsts original får vara högst 10 MB.")
            data.extend(chunk)
        if not remove and not (data.startswith(b"%PDF-") and data.rstrip().endswith(b"%%EOF")):
            raise HTTPException(415, "Välj en PDF med tjänstens egna sidor.")

        def keep() -> dict[str, Any]:
            planner(meet, session, authorization)
            try:
                saved = store.set_original(
                    meet, duty, revision, None if remove else bytes(data), guard=still_here
                )
                return saved.model_dump(mode="json")
            except PlanningError as error:
                _fail(error)

        return await run_in_threadpool(keep)

    @routes.get("/meets/{meet}/duties/{duty}/original.pdf")
    def draft_original(
        meet: str, duty: str, session: SessionCookie = None, authorization: Authorization = None
    ) -> Response:
        planner(meet, session, authorization)
        try:
            package = store.draft(meet).package
        except PlanningError as error:
            _fail(error)
        item = next((d for d in (package.duties if package else []) if d.id == duty), None)
        data = (
            store.original(meet, duty, item.original_sha256)
            if item and item.original_sha256
            else None
        )
        if data is None:
            raise HTTPException(404, "Det finns inget original för tjänsten.")
        return Response(
            data,
            media_type="application/pdf",
            headers={
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "Content-Disposition": 'attachment; filename="koruppdrag.pdf"',
            },
        )

    @routes.post("/meets/{meet}/instructions.pdf")
    async def instructions_pdf(
        meet: str,
        request: Request,
        response: Response,
        revision: int = Query(ge=0),
        still_here: Callable[[], None] = home_check,
        name: str = Query(default="instruktioner.pdf", min_length=1, max_length=300),
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """De allmänna instruktionerna som PDF: in the draft, and with the next version to Drift
        and Lokföraren. A new PDF replaces the one before."""
        response.headers["Cache-Control"] = "no-store"
        await run_in_threadpool(planner, meet, session, authorization)
        chunks: list[bytes] = []
        size = 0
        async for chunk in request.stream():
            size += len(chunk)
            if size > MAX_INSTRUCTIONS_PDF:
                raise HTTPException(
                    413, f"PDF:en är större än {MAX_INSTRUCTIONS_PDF // (1024 * 1024)} MB."
                )
            chunks.append(chunk)
        data = b"".join(chunks)
        if not data.startswith(b"%PDF-"):
            raise HTTPException(415, "Instruktionerna läggs in som en PDF.")

        def keep() -> dict[str, Any]:
            planner(meet, session, authorization)
            try:
                saved = store.set_instructions(meet, revision, filename(name), data, still_here)
                return saved.model_dump(mode="json")
            except PlanningError as error:
                _fail(error)

        return await run_in_threadpool(keep)

    # --- Egna urtavlor (F13, H75, ärende 64) -------------------------------------------------
    # A .tmclock is pictures and clock.json, no code. The planner confirms the right to use
    # each face; that is logged, and the pack is an attachment of the next version.

    def actor(session: str | None, authorization: str | None) -> str:
        """Who confirmed the right: the hub's PIN, or the person's id in TrainMeet ID.
        Never a name."""
        token = session_of(session, authorization)
        if login.valid(token):
            return "pin"
        person = login.person(token) if login.role(token) == PERSON else None
        return person.id if person else "pin"

    async def clock_bytes(request: Request) -> bytes:
        chunks: list[bytes] = []
        size = 0
        async for chunk in request.stream():
            size += len(chunk)
            if size > MAX_CLOCK:
                raise HTTPException(413, "Klockpaketet är större än 2 MB.")
            chunks.append(chunk)
        return b"".join(chunks)

    def clock_fingerprint(meet: str, revision: int, name: str, data: bytes) -> str:
        # A newer file can have the same face ids, even within a bundle.
        header = json.dumps([meet, revision, filename(name)]).encode()
        digest = hashlib.sha256(header)
        digest.update(data)
        return digest.hexdigest()

    def preview_face(pack: ClockPack, previous: str | None = None) -> planning.ClockPackSeen:
        def url(layer: Layer) -> str:
            encoded = base64.b64encode(layer.data).decode()
            return f"data:{layer.content_type};base64,{encoded}"

        return planning.ClockPackSeen(
            id=pack.id,
            name=pack.name,
            version=pack.version,
            warnings=list(pack.warnings),
            replaces=previous is not None,
            unchanged=previous == pack.sha256,
            layers={name: url(layer) for name, layer in pack.layers.items()},
            dark={name: url(layer) for name, layer in pack.dark.items()},
        )

    @routes.get("/meets/{meet}/clock-faces/{face}/preview")
    def saved_clock_face(
        meet: str,
        face: str,
        response: Response,
        revision: Annotated[int, Query(ge=0)],
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """Visa en redan godkänd urtavla utan att behöva ladda upp originalfilen igen."""
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        try:
            pack = store.preview_clock(meet, face, revision)
        except PlanningError as error:
            _fail(error)
        return preview_face(pack).model_dump(mode="json")

    @routes.post("/meets/{meet}/clock-faces/check")
    async def check_clock_faces(
        meet: str,
        request: Request,
        response: Response,
        name: str = Query(default="klocka.tmclock", min_length=1, max_length=300),
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """Vad filen innehåller, utan att något sparas: varje urtavla, varningarna och
        lagren som data-adresser för förhandsvisningen."""
        response.headers["Cache-Control"] = "no-store"
        await run_in_threadpool(planner, meet, session, authorization)
        data = await clock_bytes(request)
        try:
            found = await run_in_threadpool(split_packs, data)
        except ClockPackError as error:
            raise HTTPException(400, str(error)) from error
        await run_in_threadpool(still_here)
        try:
            draft = await run_in_threadpool(store.draft, meet)
        except PlanningError as error:
            _fail(error)
        package = draft.package
        if package is None:
            raise HTTPException(409, "Lägg till underlag först.")
        current = {
            a.id: a.sha256 for a in package.attachments if a.kind == AttachmentKind.CLOCK_FACE
        }

        packs = [preview_face(pack, current.get(pack.id)) for _body, pack in found]
        fingerprint = await run_in_threadpool(clock_fingerprint, meet, draft.revision, name, data)
        return planning.ClockCheck(
            revision=draft.revision, fingerprint=fingerprint, packs=packs
        ).model_dump(mode="json")

    @routes.post("/meets/{meet}/clock-faces")
    async def upload_clock_faces(
        meet: str,
        request: Request,
        response: Response,
        revision: Annotated[int | None, Query(ge=0)] = None,
        fingerprint: Annotated[str | None, Query(pattern=r"^[0-9a-f]{64}$")] = None,
        still_here: Callable[[], None] = home_check,
        name: str = Query(default="klocka.tmclock", min_length=1, max_length=300),
        rights: Annotated[bool, Query()] = False,
        approved: Annotated[list[str] | None, Query()] = None,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """De godkända urtavlorna läggs in i utkastet. Varje klocka godkänns för sig, och
        rätten att använda den intygas och loggas."""
        response.headers["Cache-Control"] = "no-store"
        await run_in_threadpool(planner, meet, session, authorization)
        if revision is None or fingerprint is None:
            raise HTTPException(422, "Granska klockfilen igen innan du godkänner urtavlorna.")
        data = await clock_bytes(request)
        if fingerprint != await run_in_threadpool(clock_fingerprint, meet, revision, name, data):
            raise HTTPException(409, "Klockfilen stämmer inte med granskningen. Välj filen igen.")
        try:
            found = await run_in_threadpool(split_packs, data)
        except ClockPackError as error:
            raise HTTPException(400, str(error)) from error
        wanted = set(approved or [])
        if not rights or not wanted:
            raise HTTPException(400, "Intyga rätten att använda tavlan innan den läggs in.")
        known = {pack.id for _body, pack in found}
        missing = sorted(wanted - known)
        if missing:
            raise HTTPException(400, f"Klockan {', '.join(missing)} finns inte i filen.")
        chosen = [(body, pack) for body, pack in found if pack.id in wanted]
        who = actor(session, authorization)
        sent_name = filename(name)

        def keep() -> dict[str, Any]:
            try:
                saved = store.add_clock_faces(
                    meet,
                    revision,
                    chosen,
                    single=len(found) == 1,
                    filename=sent_name,
                    actor=who,
                    guard=still_here,
                )
            except PlanningError as error:
                _fail(error)
            for _body, pack in chosen:
                LOGGER.info(
                    "clock_face.uploaded meet=%s face=%s rights_confirmed=true file=%s",
                    meet,
                    pack.id,
                    sent_name,
                )
            return saved.model_dump(mode="json")

        return await run_in_threadpool(keep)

    @routes.get("/meets/{meet}/clock-faces")
    def clock_faces(meet: str, response: Response) -> dict[str, Any]:
        """Intygen: vem som godkände varje urtavla och när. Alla får se planen (S1)."""
        response.headers["Cache-Control"] = "no-store"
        try:
            stamps = store.clock_stamps(meet)
        except PlanningError as error:
            _fail(error)
        return stamps.model_dump(mode="json")

    @routes.post("/meets/{meet}/clock-faces/remove")
    def remove_clock_face(
        meet: str,
        given: planning.ClockRemove,
        response: Response,
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        try:
            saved = store.clock_choice(meet, given, still_here)
        except PlanningError as error:
            _fail(error)
        LOGGER.info("clock_face.deleted meet=%s face=%s", meet, given.face)
        return saved.model_dump(mode="json")

    @routes.post("/meets/{meet}/clock-style")
    def choose_clock_style(
        meet: str,
        given: planning.ClockStyleChoice,
        response: Response,
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """Den analoga klockskärmen visar analog eller custom:<id>. Digital är en egen vy."""
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        face = style_id(given.style)
        if given.style != "analog" and face is None:
            raise HTTPException(400, "Klockans stil ska vara analog eller en egen urtavla.")
        try:
            saved = store.clock_choice(meet, given, still_here)
        except PlanningError as error:
            _fail(error)
        return saved.model_dump(mode="json")

    # Förarna (PLAN-40, LOK-33): who pays when a driver's photos of a missing duty are read.

    @routes.get("/meets/{meet}/paper-reading")
    def paper_reading(
        meet: str,
        response: Response,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """Träffens tokens or the driver's own, the driver's by default, and the price a page.
        The meet's balance is shown to whoever may change the choice."""
        response.headers["Cache-Control"] = "no-store"
        try:
            id_meet = store.draft(meet).meet.id_meet
        except PlanningError as error:
            _fail(error)
        may_change = may.may_plan(session_of(session, authorization), id_meet)
        return readings.settings(meet, id_meet, may_change).model_dump(mode="json")

    @routes.post("/meets/{meet}/paper-reading")
    def choose_paper_reading(
        meet: str,
        given: drivers.PaperReadingChange,
        response: Response,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """The planner's choice (LOK-33). Träffens tokens are chosen logged in with TrainMeet
        ID: the club of the meet in ID pays, else the one who chose (TK16)."""
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        token = session_of(session, authorization)
        person = login.person(token) if login.role(token) == PERSON else None
        try:
            readings.choose(meet, given.payer, person.id if person else None)
        except NoPayer as error:
            raise HTTPException(error.status, error.message) from error
        return readings.settings(meet, id_meet_of(meet), True).model_dump(mode="json")

    @routes.get("/meets/{meet}/attachments/{attachment}")
    def attachment_file(meet: str, attachment: str) -> Response:
        """A file the draft's package carries, such as the instructions as PDF. Everyone may
        look at the plan (S1, PLAN-37)."""
        try:
            package = store.draft(meet).package
        except PlanningError as error:
            _fail(error)
        found = next(
            (a for a in (package.attachments if package else []) if a.id == attachment), None
        )
        kept = store.file(found.sha256) if found is not None else None
        if found is None or kept is None:
            raise HTTPException(404, "Filen finns inte i utkastet.")
        quoted = found.filename.replace('"', "")
        return Response(
            kept[1],
            media_type=kept[0],
            headers={
                "Cache-Control": "no-store",
                "Content-Disposition": f"inline; filename*=UTF-8''{_encode(quoted)}",
                "X-Content-Type-Options": "nosniff",
            },
        )

    @routes.get("/meets/{meet}/export/{what}")
    def export_file(
        meet: str,
        what: Literal[
            "stationstidtabeller", "tidtabell", "koruppdrag", "koruppdrag-pdf", "paket", "underlag"
        ],
        version: int | None = None,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> Response:
        """Exportera (PLAN-07): the draft, or a published version. The timetable is for anyone
        who may look; the sources only for the administrator, like the files themselves."""
        try:
            draft = store.draft(meet)
            if what == "underlag":
                planner(meet, session, authorization)
                files = [(found.filename, body) for found, body in store.sources(meet)]
                if not files:
                    raise PlanningError("Träffen har inget underlag än.")
                body, kind = export.sources_zip(files), "application/zip"
            else:
                if version is not None:
                    package = kept.package(meet, version)
                    told = f"Version {version}"
                elif draft.package is not None:
                    package = draft.package.model_copy(update={"meet": draft.meet})
                    told = "Utkastet, inte publicerat"
                else:
                    raise PlanningError("Lägg till underlag först.")
                if what == "stationstidtabeller":
                    title = f"{draft.meet.name} · Stationstidtabeller"
                    body = export.station_timetables(package, title, told)
                    kind = "text/html; charset=utf-8"
                elif what == "tidtabell":
                    body, kind = export.timetable_csv(package), "text/csv; charset=utf-8"
                elif what == "koruppdrag":
                    body, kind = export.duties_csv(package), "text/csv; charset=utf-8"
                elif what == "koruppdrag-pdf":
                    from planering.duty_pdf import duties_zip

                    if not package.duties:
                        raise PlanningError("Det finns inga köruppdrag i den här planen.")
                    body, kind = duties_zip(package, told), "application/zip"
                else:
                    body = package.model_dump_json(indent=2).encode("utf-8")
                    kind = "application/json"
        except (PlanningError, SyncError) as error:
            _fail(error)
        suffix = {
            "stationstidtabeller": "html",
            "paket": "json",
            "underlag": "zip",
            "koruppdrag-pdf": "zip",
        }.get(what, "csv")
        name = export.filename(
            draft.meet.name,
            "koruppdrag" if what == "koruppdrag-pdf" else what,
            suffix,
            None if what == "underlag" else version,
        )
        return Response(
            body,
            media_type=kind,
            headers={
                "Cache-Control": "no-store",
                "Content-Disposition": f'attachment; filename="{name}"',
                "X-Content-Type-Options": "nosniff",
            },
        )

    @routes.post("/meets/{meet}/sections")
    def add_sections(
        meet: str,
        given: planning.AddSections,
        response: Response,
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """Bana (H84): save every reviewed section with its parts in one draft revision."""
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        try:
            return store.add_sections(meet, given, guard=still_here).model_dump(mode="json")
        except PlanningError as error:
            _fail(error)

    @routes.post("/meets/{meet}/changes")
    def change(
        meet: str,
        given: planning.Changes,
        response: Response,
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """Spara: the planner's changes from Data, in order, against the draft's revision
        (PLAN-38). Someone else's save in between gives 412, and the client reads the draft
        anew."""
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        try:
            return store.change(
                meet, *given.changes, revision=given.revision, guard=still_here
            ).model_dump(mode="json")
        except PlanningError as error:
            _fail(error)

    @routes.post("/meets/{meet}/answers")
    def answer(
        meet: str,
        given: planning.Answer,
        response: Response,
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        try:
            return store.answer(meet, given, guard=still_here).model_dump(mode="json")
        except PlanningError as error:
            _fail(error)

    @routes.get("/meets/{meet}/check")
    def check(meet: str, response: Response) -> dict[str, Any]:
        response.headers["Cache-Control"] = "no-store"
        try:
            return store.check(meet).model_dump(mode="json")
        except PlanningError as error:
            _fail(error)

    @routes.get("/meets/{meet}/picture")
    def picture(meet: str, response: Response) -> dict[str, Any]:
        """Banbilden som bakgrund i Bana (PLAN-02): the track picture among the sources, read
        again from the file as it came."""
        response.headers["Cache-Control"] = "no-store"
        try:
            current = store.draft(meet)
            read, drawn = _drawn(meet, current)
        except PlanningError as error:
            _fail(error)
        if read is None or drawn is None:
            raise HTTPException(404, "Träffen har ingen banbild.")
        photo = _photo_of(meet, drawn)
        size = None
        if photo is not None:
            width, height = scanned.dimensions(photo)
            tall = track_picture.PHOTO_WIDTH * height / max(width, 1)
            size = MapPoint(x=track_picture.PHOTO_WIDTH, y=round(tall, 1))
        return planning.TrackPicture(
            source=drawn.id,
            page=read.page,
            photo=size,
            points={code: MapPoint(x=x, y=y) for code, (x, y) in read.places.items()},
            links=[
                planning.PictureLink(a=a, b=b, double=double)
                for pair, double in sorted(read.links.items(), key=lambda i: sorted(i[0]))
                for a, b in [sorted(pair)]
            ],
        ).model_dump(mode="json")

    def _photo_of(meet: str, drawn: planning.Source) -> ai.Image | None:
        _, body = store.source_file(meet, drawn.id)
        if not scanned.needs_ai(body, drawn.filename):
            return None
        try:
            return scanned.pages(body, drawn.filename)[0].image
        except station_lists.ListError:
            return None

    @routes.get("/meets/{meet}/picture/photo")
    def picture_photo(meet: str, source: str | None = None) -> Response:
        """The photographed track picture itself, the background in Bana (IMPORT-17)."""
        try:
            current = store.draft(meet)
        except PlanningError as error:
            _fail(error)
        drawn = next(
            (s for s in current.sources if s.kind == planning.SourceKind.TRACK_PICTURE), None
        )
        if source is not None and (not drawn or drawn.id != source):
            raise HTTPException(412, "Banbilden har ändrats. Hämta det nya underlaget.")
        photo = _photo_of(meet, drawn) if drawn else None
        if photo is None:
            raise HTTPException(404, "Träffen har ingen fotograferad banbild.")
        return Response(
            photo.data, media_type=photo.media_type, headers={"Cache-Control": "no-store"}
        )

    @routes.post("/meets/{meet}/double-track/{section}")
    def double_track(
        meet: str,
        section: str,
        given: planning.DoubleTrackAnswer,
        response: Response,
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """Dubbelspårsfrågan (PLAN-35): Ja or Nej for a single-track section."""
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        try:
            return store.double_track(meet, section, given, guard=still_here).model_dump(
                mode="json"
            )
        except PlanningError as error:
            _fail(error)

    @routes.post("/meets/{meet}/deviations/{deviation}/let-stand")
    def let_stand(
        meet: str,
        deviation: str,
        given: planning.LetStand,
        response: Response,
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """Låt stå in the reasonableness check (PLAN-36)."""
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        try:
            return store.let_stand(meet, deviation, given, guard=still_here).model_dump(mode="json")
        except PlanningError as error:
            _fail(error)

    @routes.post("/meets/{meet}/deviations/{deviation}/take-back")
    def take_back(
        meet: str,
        deviation: str,
        given: planning.LetStand,
        response: Response,
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """Ta tillbaka a Låt stå."""
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        try:
            return store.take_back(meet, deviation, given, guard=still_here).model_dump(mode="json")
        except PlanningError as error:
            _fail(error)

    @routes.get("/meets/{meet}/versions")
    def versions(
        meet: str,
        response: Response,
        report: bool = False,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> list[dict[str, Any]]:
        response.headers["Cache-Control"] = "no-store"
        try:
            found = kept.versions(meet)
            if not found:
                store.draft(meet)  # a meet Planering does not know is not there
            token = session_of(session, authorization)
            # Public traffic and the screen selector never get authors or messages.
            allowed = (
                token
                and found
                and (runs_meet(token, meet) or may.may_plan(token, id_meet_of(meet)))
            )
            publications = kept.publications(meet) if allowed else {}
            active = (
                confirmed(meet, {v.number: v.checksum for v in found})
                if report and allowed
                else None
            )
            return [
                planning.PublishedVersion(
                    **version.model_dump(exclude={"publication"}),
                    publication=publications.get(str(version.number)),
                    reported_by=active[1] if active and active[0] == version.number else None,
                ).model_dump(mode="json")
                for version in found
            ]
        except PlanningError as error:
            _fail(error)

    @routes.post("/meets/{meet}/versions", status_code=201)
    def publish(
        meet: str,
        given: planning.Publication,
        response: Response,
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        response.headers["Cache-Control"] = "no-store"
        token = session_of(session, authorization)
        may.require_publisher(token, id_meet_of(meet))

        def reviewed() -> list[str]:
            still_here()
            return store.reviewed_changes(meet, given.revision)

        try:
            package = store.freeze(meet, revision=given.revision)
            may.require_publisher(token, package.meet.id_meet)
            if login.valid(token):
                author = "Administratör"
            elif person := login.person(token):
                author = person.name or "TrainMeet ID"
            else:
                raise HTTPException(401, NOT_LOGGED_IN)
            publication = planning.PublicationDetails(
                author=author, hub_name=me()[1], change_note=given.change_note or None
            )
            version = kept.publish(
                meet,
                package.model_dump_json().encode(),
                review=reviewed,
                publication=publication,
            )
        except (PlanningError, SyncError) as error:
            _fail(error)
        published(meet)  # a hub that follows the meet gets it at once (SYNK-10)
        return planning.PublishedVersion(
            **version.model_dump(), publication=publication
        ).model_dump(mode="json")

    # Förslag från Drift (4.4, PLAN-03): Ta med or Avslå.

    @routes.get("/meets/{meet}/station-proposals")
    def station_proposals(meet: str, response: Response) -> list[dict[str, Any]]:
        response.headers["Cache-Control"] = "no-store"
        try:
            return [item.model_dump(mode="json") for item in store.station_proposals(meet)]
        except PlanningError as error:
            _fail(error)

    @routes.post("/meets/{meet}/station-proposals/{proposal}/take")
    def take_station(
        meet: str,
        proposal: str,
        given: planning.ReviewedDraft,
        response: Response,
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        try:
            return store.answer_station(
                meet, proposal, given.revision, take=True, guard=still_here
            ).model_dump(mode="json")
        except PlanningError as error:
            _fail(error)

    @routes.post("/meets/{meet}/station-proposals/{proposal}/reject")
    def reject_station(
        meet: str,
        proposal: str,
        given: planning.ReviewedDraft,
        response: Response,
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        try:
            return store.answer_station(
                meet, proposal, given.revision, take=False, guard=still_here
            ).model_dump(mode="json")
        except PlanningError as error:
            _fail(error)

    @routes.get("/meets/{meet}/proposals")
    def proposals(meet: str, response: Response) -> list[dict[str, Any]]:
        response.headers["Cache-Control"] = "no-store"
        try:
            return [proposal.model_dump(mode="json") for proposal in store.proposals(meet)]
        except PlanningError as error:
            _fail(error)

    @routes.post("/meets/{meet}/proposals/{proposal}/take")
    def take(
        meet: str,
        proposal: str,
        given: planning.ReviewedDraft,
        response: Response,
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """Ta med: the driftändring into the draft for the next version."""
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        try:
            return store.take(meet, proposal, given.revision, guard=still_here).model_dump(
                mode="json"
            )
        except PlanningError as error:
            _fail(error)

    @routes.post("/meets/{meet}/proposals/{proposal}/reject")
    def reject(
        meet: str,
        proposal: str,
        given: planning.ReviewedDraft,
        response: Response,
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """Avslå: the next version is made without it."""
        response.headers["Cache-Control"] = "no-store"
        planner(meet, session, authorization)
        try:
            return store.reject(meet, proposal, given.revision, guard=still_here).model_dump(
                mode="json"
            )
        except PlanningError as error:
            _fail(error)

    @routes.post("/meets/{meet}/versions/{number}/withdraw")
    def withdraw(
        meet: str,
        number: int,
        response: Response,
        still_here: Callable[[], None] = home_check,
        session: SessionCookie = None,
        authorization: Authorization = None,
    ) -> dict[str, Any]:
        """Dra tillbaka en version (PLAN-18): only Administratör, as in the old Cloud (PLAN-24)."""
        response.headers["Cache-Control"] = "no-store"
        may.require_withdrawer(session_of(session, authorization), id_meet_of(meet))
        try:
            withdrawn = kept.withdraw(meet, number, guard=still_here)
        except SyncError as error:
            _fail(error)
        published(meet)
        return withdrawn.model_dump(mode="json")

    @routes.get("/meets/{meet}/versions/{number}")
    def version(meet: str, number: int, response: Response) -> dict[str, Any]:
        """A published version as the meet package Drift runs."""
        response.headers["Cache-Control"] = "no-store"
        try:
            return kept.package(meet, number).model_dump(mode="json")
        except SyncError as error:
            _fail(error)

    @routes.get("/meets/{meet}/versions/{number}/comparison")
    def comparison(meet: str, number: int, response: Response) -> dict[str, Any]:
        """Read both snapshots. Never count the proposal queue or live traffic changes (#441)."""
        response.headers["Cache-Control"] = "no-store"
        try:
            draft = store.draft(meet)
            if draft.package is None:
                raise PlanningError("Lägg till underlag före jämförelsen.")
            version, data = kept.stored(meet, number)
            return compare.published(
                version, MeetPackage.model_validate_json(data), draft
            ).model_dump(mode="json")
        except (PlanningError, SyncError) as error:
            _fail(error)
        except ValueError as error:
            raise HTTPException(409, "Det går inte att läsa den publicerade versionen.") from error

    @routes.get("/meets/{meet}/versions/{number}/attachments/{attachment}")
    def version_attachment(meet: str, number: int, attachment: str) -> Response:
        """A file a published version carries beside its package, such as CAD's assembly with
        the modules the meet uses (CAD-12): on a meet's Pi too, without the cloud."""
        try:
            package = kept.package(meet, number)
        except SyncError as error:
            _fail(error)
        found = next((a for a in package.attachments if a.id == attachment), None)
        file = store.file(found.sha256) if found is not None else None
        if found is None or file is None:
            raise HTTPException(404, "Filen finns inte i versionen.")
        quoted = found.filename.replace('"', "")
        return Response(
            file[1],
            media_type=file[0],
            headers={
                "Cache-Control": "no-store",
                "Content-Disposition": f"inline; filename*=UTF-8''{_encode(quoted)}",
                "X-Content-Type-Options": "nosniff",
            },
        )

    return routes


def _encode(name: str) -> str:
    return quote(name, safe="")


def _is_outside(data: bytes) -> bool:
    """A station's outside, trainmeet.station-outside/1, as TKL Studio writes it."""
    head = data[:400].lstrip()
    return head.startswith(b"{") and b'"trainmeet.station-outside/1"' in data[:2000]

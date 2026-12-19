"""Träffens skärmar in the browser: a TV joins with the meet's code, waits under Väntar, and
shows the view the dispatcher gives it in Klienter, drawn for 1920 × 1080. The clock needs only
the time; the views that draw the line get the meet as it runs with the picture, and the
package once from /api/screen/package (SKARM-09). The initial HTTP picture advertises
the optional stream of the same screen's pictures. Each frame rechecks the key.

The page is the app apps/skarmar, served at /skarm by hub/web.py (SKARM-14). It keeps its key in
sessionStorage and sends it as Authorization: Bearer; it is never in an address or a log.

The Pi's own outputs open /skarm?utgang=1 and /skarm?utgang=2 and join on their own, from the
Pi itself, so each HDMI output is a screen under Väntar (SKARM-10, SKARM-14).
"""

from __future__ import annotations

import hashlib
import re
import socket
from asyncio import sleep
from collections.abc import AsyncIterator, Callable
from typing import Annotated, Any

from fastapi import APIRouter, Header, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse

from contracts import screen, station
from contracts.meet import AttachmentKind
from core.clock_pack import ClockPackError, chosen_face, read_pack
from drift.engine import Drift, model_time
from drift.now import now
from drift.store import MissingRun, RunLimit, ScreenState, UnknownClient, switch_revision
from hub.stores import AnyRun

Authorization = Annotated[str | None, Header(max_length=200)]
CLOCKS = {screen.ScreenView.CLOCK.value, screen.ScreenView.CLOCK_DIGITAL.value}
LAYER = re.compile(r"^(?:dark-)?(?:dial|hour|minute|second|top)$")
SANDBOX = "sandbox; default-src 'none'"
# The kiosk on the Pi talks to the hub on the same machine. A proxy, or a browser that was
# sent here from another site, is not that kiosk.
LOOPBACK = {"127.0.0.1", "::1"}
FORWARDED = ("forwarded", "x-forwarded-for", "x-forwarded-host", "x-real-ip")


def on_the_pi(request: Request) -> bool:
    """The browser on the Pi itself: loopback, no proxy, and not another site's page."""
    if any(request.headers.get(name) for name in FORWARDED):
        return False
    site = request.headers.get("sec-fetch-site")
    if site not in (None, "same-origin", "none"):
        return False
    host = request.client.host if request.client else ""
    return host in LOOPBACK


def meet_link(request: Request) -> str:
    """The phone scanning the clock needs the Pi's address, not the kiosk's loopback."""
    scheme = request.headers.get("x-forwarded-proto") or request.url.scheme
    host = request.headers.get("host") or request.url.netloc
    local = re.fullmatch(r"(?:127\.0\.0\.1|localhost|\[::1\])(:\d+)?", host, re.IGNORECASE)
    if local and on_the_pi(request) and "x-forwarded-proto" not in request.headers:
        # deploy/pi/install.sh advertises <hostname>.local via Avahi. Changing the kiosk's
        # own address instead would prevent the Pi's automatic screen login.
        try:
            name = socket.gethostname().partition(".")[0].lower()
        except OSError:
            name = ""
        if name != "localhost" and re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", name):
            host = name + ".local" + (local[1] or "")
    return f"{scheme}://{host}/"


def package_key(drift: Drift) -> str:
    """Which package a screen draws on: the version and where each driftändring stands."""
    changes = ",".join(f"{c.id}:{c.status}" for c in drift.changes.values())
    return hashlib.sha256(
        f"{drift.package.meet.id}|{drift.version}|{changes}".encode()
    ).hexdigest()[:16]


def _show(
    drift: Drift, files: Callable[[str], tuple[str, bytes] | None] | None
) -> screen.ClockFaceShow:
    """The analog clock's face: the built-in one, or the meet's custom:<id>."""
    faces = {a.id: a for a in drift.package.attachments if a.kind == AttachmentKind.CLOCK_FACE}
    face = chosen_face(list(drift.package.clock.styles), set(faces))
    if face is None or files is None:
        return screen.ClockFaceShow(style="analog")
    kept = files(faces[face].sha256)
    if kept is None:
        return screen.ClockFaceShow(style="analog")
    try:
        pack = read_pack(kept[1])
    except ClockPackError:
        return screen.ClockFaceShow(style="analog")
    motion = screen.ClockMotion.model_validate(pack.motion)
    return screen.ClockFaceShow(
        style=f"custom:{pack.id}",
        id=pack.id,
        name=pack.name,
        sha256=faces[face].sha256,
        motion=motion,
        layers=list(pack.layers),
        dark=list(pack.dark),
    )


def router(
    runs: AnyRun,
    share: Callable[[Request], screen.ScreenShare] | None = None,
    files: Callable[[str], tuple[str, bytes] | None] | None = None,
    stop_reason: Callable[[str], str | None] | None = None,
) -> APIRouter:
    """`share` gives the clock its QR codes: träffens Wi-Fi and the link to the meet.
    `files` reads an attachment by its checksum, so the clock pack follows the version."""
    routes = APIRouter()

    @routes.post("/api/screen/session", status_code=201)
    def login(request: screen.ScreenLogin, response: Response) -> dict[str, Any]:
        response.headers["Cache-Control"] = "no-store"
        try:
            client_id, key = runs.screen_login(request.name, request.code)
        except MissingRun as error:
            raise HTTPException(404, "Koden finns inte, eller träffen har bytts.") from error
        except RunLimit as error:
            raise HTTPException(429, "Träffen har redan sina skärmar.") from error
        return screen.ScreenSession(client_id=client_id, session_key=key).model_dump(mode="json")

    @routes.post("/api/screen/output", status_code=201)
    def output_login(
        body: screen.ScreenOutput, request: Request, response: Response
    ) -> dict[str, Any]:
        """The Pi's HDMI output joins the running meet and waits under Väntar (SKARM-14)."""
        response.headers["Cache-Control"] = "no-store"
        if not on_the_pi(request):
            raise HTTPException(403, "Utgången ansluter bara på Pi:n.")
        try:
            client_id, key = runs.screen_output(body.output)
        except MissingRun as error:
            raise HTTPException(404, "Ingen träff körs än.") from error
        except RunLimit as error:
            raise HTTPException(429, "Träffen har redan sina skärmar.") from error
        return screen.ScreenSession(client_id=client_id, session_key=key).model_dump(mode="json")

    def shown(authorization: str | None) -> ScreenState:
        scheme, _, key = (authorization or "").partition(" ")
        if scheme.lower() != "bearer" or not 20 <= len(key) <= 120:
            raise HTTPException(401, "Nyckeln saknas.")
        try:
            return runs.screen_picture(key)
        except UnknownClient as error:
            raise HTTPException(401, "Skärmen finns inte längre. Anslut igen.") from error

    def snapshot(request: Request, authorization: str | None) -> screen.ScreenPicture:
        state = shown(authorization)
        view, drift, at = state.view, state.drift, state.at
        drawn = view is not None and view not in CLOCKS
        seconds = drift.clock.at(at)
        return screen.ScreenPicture(
            name=state.name,
            leader_silent=state.leader_silent,
            view=screen.ScreenView(view) if view else None,
            meet=drift.package.meet.name,
            traffic_day=drift.traffic_day,
            clock=station.Clock(
                time=model_time(seconds),
                seconds=int(seconds),
                running=drift.clock.running,
                speed=drift.clock.speed,
                game_day=drift.game_day,
            ),
            now=now(drift, at).model_copy(
                update={"switch_revision": switch_revision(state.run_id, drift)}
            )
            if drawn
            else None,
            stop_reason=(
                stop_reason(state.run_id)
                if stop_reason is not None and view in CLOCKS and not drift.clock.running
                else None
            ),
            package=package_key(drift) if drawn else None,
            share=share(request) if share is not None and view in CLOCKS else None,
        )

    @routes.get("/api/screen/picture")
    def picture(
        request: Request, response: Response, authorization: Authorization = None
    ) -> dict[str, Any]:
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-TrainMeet-Events"] = "1"
        return snapshot(request, authorization).model_dump(mode="json")

    @routes.get("/api/screen/events")
    async def events(request: Request, authorization: Authorization = None) -> StreamingResponse:
        """Only this screen's picture (SKARM-09). Never the dispatcher's event log."""
        first = await run_in_threadpool(snapshot, request, authorization)

        async def pictures() -> AsyncIterator[str]:
            yield f"event: picture\ndata: {first.model_dump_json()}\n\n"
            # Same cadence as ordinary reads. Reconnect after five minutes, as in Drift.
            for _ in range(149):
                await sleep(2)
                if await request.is_disconnected():
                    return
                try:
                    item = await run_in_threadpool(snapshot, request, authorization)
                except HTTPException as error:
                    if error.status_code != 401:
                        raise
                    yield "event: gone\ndata: {}\n\n"
                    return
                yield f"event: picture\ndata: {item.model_dump_json()}\n\n"

        return StreamingResponse(
            pictures(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )

    @routes.get("/api/screen/package")
    def package(response: Response, authorization: Authorization = None) -> dict[str, Any]:
        """The package the views draw on: the version with the driftändringar on top. Fetched
        once, and again when the picture's key changes."""
        response.headers["Cache-Control"] = "no-store"
        drift = shown(authorization).drift
        # A version switch can land between the picture and this second request.
        response.headers["X-TrainMeet-Package"] = package_key(drift)
        return drift.package.model_dump(mode="json")

    @routes.get("/api/screen/clock")
    def clock_face(response: Response, authorization: Authorization = None) -> dict[str, Any]:
        """The face the analog clock draws. custom:<id> when the meet has chosen one."""
        response.headers["Cache-Control"] = "no-store"
        drift = shown(authorization).drift
        return _show(drift, files).model_dump(mode="json")

    @routes.get("/api/screen/clock/{face}/{layer}")
    def clock_layer(face: str, layer: str, authorization: Authorization = None) -> Response:
        """One layer of the chosen face, as an image. A script in it cannot run."""
        drift = shown(authorization).drift
        shown_face = _show(drift, files)
        if (
            shown_face.id != face
            or not shown_face.sha256
            or not LAYER.fullmatch(layer)
            or files is None
        ):
            raise HTTPException(404, "Lagret finns inte.")
        kept = files(shown_face.sha256)
        try:
            pack = read_pack(kept[1]) if kept is not None else None
        except ClockPackError:
            pack = None
        found = pack.layer(layer) if pack is not None else None
        if found is None:
            raise HTTPException(404, "Lagret finns inte.")
        return Response(
            found.data,
            media_type=found.content_type,
            headers={
                "Cache-Control": "private, no-store",
                "X-TrainMeet-Clock": shown_face.sha256,
                "Content-Security-Policy": SANDBOX,
                "X-Content-Type-Options": "nosniff",
            },
        )

    return routes

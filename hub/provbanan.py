"""Provbanan's API on the Hub: each browser's own run of the made-up meet (steg 2, H51)."""

from __future__ import annotations

import json
import os
import tempfile
from collections.abc import Callable
from importlib.resources import files
from pathlib import Path
from typing import Annotated, Any, NoReturn

from fastapi import APIRouter, Cookie, HTTPException, Request, Response

from contracts import drift, station
from contracts.common import checksum
from contracts.meet import MeetPackage
from contracts.reasons import TEXT_SV
from drift.engine import VERSION, Drift, Refused, now_utc
from drift.now import now as traffic_picture
from drift.station_tracks import TrackConflict
from drift.store import (
    RUN_LIFETIME,
    ExitAnswered,
    MissingRun,
    NotApproved,
    PreviewStore,
    RunLimit,
    UnknownBox,
    UnknownClient,
    UnknownExit,
)

COOKIE = "trainmeet_provbanan"
RunCookie = Annotated[str | None, Cookie(alias=COOKIE, max_length=48)]


def _error(error: MissingRun | RunLimit | Refused) -> NoReturn:
    if isinstance(error, Refused):
        raise HTTPException(409, TEXT_SV[error.reason]) from error
    if isinstance(error, RunLimit):
        raise HTTPException(429, "Gränsen för provkörningar eller åtgärder har nåtts.") from error
    raise HTTPException(404, "Starta en provkörning först.") from error


def database_path(db_path: Path | None = None) -> Path:
    """Provbanan's database. The hub keeps its other files next to it."""
    if db_path is not None:
        return db_path
    return Path(
        os.environ.get("TRAINMEET_PREVIEW_DB")
        or (Path(tempfile.gettempdir()) / "trainmeet-provbanan.sqlite3")
    )


def _fixture() -> bytes:
    return files("contracts").joinpath("examples/provbanan.meet.json").read_bytes()


def package() -> MeetPackage:
    """Provbanan, the made-up meet every hub has (steg 2)."""
    return MeetPackage.model_validate_json(_fixture())


def package_key() -> str:
    """Provbanan's runs belong to the package as written, not as the contracts read it today:
    a new field with a default must not end a run."""
    return checksum(json.loads(_fixture()))


def router(store: PreviewStore) -> APIRouter:
    """Provbanan's API; the page is apps/trafikledning at /provbanan."""
    routes = APIRouter()

    def snapshot(
        response: Response,
        run_id: str | None,
        operation: Callable[[str], Drift],
    ) -> dict[str, Any]:
        response.headers["Cache-Control"] = "no-store"
        try:
            if not run_id:
                raise MissingRun()
            engine = operation(run_id)
        except (MissingRun, RunLimit, Refused) as error:
            _error(error)
        # H51. Use the exact private engine and instant that produced the buttons.
        # The meet in Drift may be running the same example with different trains.
        at = now_utc()
        data = engine.preview(at)
        data["picture"] = traffic_picture(engine, at)
        return drift.Preview.model_validate(data).model_dump(mode="json")

    @routes.get("/api/provbanan")
    def state(response: Response, run: RunCookie = None) -> dict[str, Any]:
        return snapshot(response, run, store.state)

    @routes.post("/api/provbanan/start", status_code=201)
    def start(control: drift.StartMeet, request: Request, response: Response) -> dict[str, Any]:
        day = store.package.meet.traffic_week.start_weekday
        if (
            control.version != VERSION
            or control.game_day != 1
            or control.traffic_day
            not in (
                None,
                day,
            )
        ):
            raise HTTPException(422, "Provbanan kör version 1, speldag 1 och måndag.")
        try:
            run = store.start()
        except (RunLimit, Refused) as error:
            _error(error)
        response.set_cookie(
            COOKIE,
            run,
            path="/api/provbanan",
            max_age=int(RUN_LIFETIME.total_seconds()),
            secure=request.url.scheme == "https",
            httponly=True,
            samesite="strict",
        )
        return snapshot(response, run, store.state)

    @routes.post("/api/provbanan/clock")
    def clock(
        control: drift.ClockControl, response: Response, run: RunCookie = None
    ) -> dict[str, Any]:
        return snapshot(response, run, lambda run_id: store.clock(run_id, control))

    def boxes(
        response: Response,
        run_id: str | None,
        change: drift.Assign
        | drift.Approve
        | drift.Refuse
        | drift.Revoke
        | drift.CoupleExit
        | drift.CoupleTrack
        | None = None,
    ) -> dict[str, Any]:
        response.headers["Cache-Control"] = "no-store"
        try:
            if not run_id:
                raise MissingRun()
            match change:
                case drift.Assign():
                    listed = store.assign(run_id, change)
                case drift.Approve():
                    listed = store.approve(run_id, change)
                case drift.Refuse():
                    listed = store.refuse(run_id, change)
                case drift.Revoke():
                    listed = store.revoke(run_id, change)
                case drift.CoupleExit():
                    listed = store.couple_exit(run_id, change)
                case drift.CoupleTrack():
                    listed = store.couple_track(run_id, change)
                case _:
                    listed = store.clients(run_id)
            code = store.join_code(run_id)
        except (MissingRun, RunLimit, Refused) as error:
            _error(error)
        except UnknownBox as error:
            raise HTTPException(404, "Boxen finns inte i provkörningen.") from error
        except UnknownClient as error:
            raise HTTPException(404, "Klienten finns inte i provkörningen.") from error
        except NotApproved as error:
            raise HTTPException(403, "Stationen är inte godkänd här.") from error
        except (ExitAnswered, TrackConflict) as error:
            raise HTTPException(409, str(error)) from error
        except UnknownExit as error:
            raise HTTPException(404, "Utfarten eller sträckan finns inte här.") from error
        return drift.PreviewClients.model_validate({"code": code, "clients": listed}).model_dump(
            mode="json"
        )

    @routes.get("/api/provbanan/clients")
    def clients(response: Response, run: RunCookie = None) -> dict[str, Any]:
        return boxes(response, run)

    @routes.post("/api/provbanan/clients/assign")
    def assign(change: drift.Assign, response: Response, run: RunCookie = None) -> dict[str, Any]:
        return boxes(response, run, change)

    @routes.post("/api/provbanan/clients/approve")
    def approve(
        approval: drift.Approve, response: Response, run: RunCookie = None
    ) -> dict[str, Any]:
        return boxes(response, run, approval)

    @routes.post("/api/provbanan/clients/refuse")
    def refuse(refusal: drift.Refuse, response: Response, run: RunCookie = None) -> dict[str, Any]:
        return boxes(response, run, refusal)

    @routes.post("/api/provbanan/clients/revoke")
    def revoke(
        revocation: drift.Revoke, response: Response, run: RunCookie = None
    ) -> dict[str, Any]:
        return boxes(response, run, revocation)

    @routes.post("/api/provbanan/clients/exit")
    def couple_exit(
        change: drift.CoupleExit, response: Response, run: RunCookie = None
    ) -> dict[str, Any]:
        return boxes(response, run, change)

    @routes.post("/api/provbanan/clients/track")
    def couple_track(
        change: drift.CoupleTrack, response: Response, run: RunCookie = None
    ) -> dict[str, Any]:
        return boxes(response, run, change)

    @routes.post("/api/provbanan/command")
    def command(
        command: station.Command,
        response: Response,
        run: RunCookie = None,
    ) -> dict[str, Any]:
        return snapshot(response, run, lambda run_id: store.command(run_id, command))

    return routes

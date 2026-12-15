"""Träffens klocka (F12, IMPORT-35): Drifts egen, eller FastClock som Drift följer.

The hub reads FastClock (integrationer/fastclock.py) about every other second for the meet that
runs, and lays its time on Drift's clock, so screens, boxes and TKL read the time from Drift
as before. Without an answer the clock stands at what it shows, with a warning in Nu; no other
clock takes over. After a restart the clock waits for FastClock's first answer. A switch back
to Drift's clock keeps the time and leaves the clock stopped. Only the hub that leads the meet
reads FastClock; a hub that follows another gets the time with Drift's events (SYNK-14).

GET  /api/hub/clock-source   ClockSourceSettings, for the one who runs the meet
POST /api/hub/clock-source   ClockSourceChange: FastClock is read before it is saved
"""

from __future__ import annotations

import contextlib
import logging
from functools import partial
from threading import Event
from typing import Any, Final

from fastapi import APIRouter, HTTPException, Response

from contracts import drift as events
from contracts import hub
from contracts.common import Weekday
from contracts.reasons import TEXT_SV, Reason
from drift.engine import Refused
from drift.store import MissingRun
from hub.hubben import Authorization, SessionCookie
from hub.local import LocalLogin
from hub.rights import Rights
from hub.run_scope import RunHeader, leading_run, selected_run
from hub.running import Running, run_key
from integrationer import fastclock
from integrationer.fastclock import ExternalClock, FastClockError

LOGGER = logging.getLogger("hub.klockan")
ROUND_SECONDS: Final = 1.0
DRIFT_MAX_SPEED: Final = 60.0
TOO_FAST: Final = "FastClock går fortare än Drift kan följa, högst 60 gånger."


class ClockSource:
    """FastClock for the meet that runs, and Drift's clock laid on it."""

    def __init__(self, running: Running, login: LocalLogin, clock: ExternalClock | None = None):
        self.running = running
        self.login = login
        self.clock = clock if clock is not None else ExternalClock()

    def leading(self) -> tuple[str, str] | None:
        """The run this hub leads, and its meet; None without one, or while following."""
        store = self.running.store
        try:
            run_id = store.current()
        except MissingRun:
            return None
        if store.leader(run_id) is not None:
            return None
        return run_id, store.package.meet.id

    def round(self) -> None:
        """One round: read FastClock if it is time, and let Drift follow it."""
        found = self.leading()
        if found is None:
            self.clock.configure("", fastclock.Settings())
            return
        run_id, meet = found
        settings = self.login.clock_source(meet)
        self.clock.configure(meet, settings)
        if settings.source != "fastclock":
            return
        self.clock.poll()
        status = self.clock.status(scope=meet)
        if status is None:
            return
        follows = status.available and status.seconds is not None and status.speed <= 60
        try:
            # The poll can outlive the run. Never write into its archive.
            with self.running.selected(run_id) as store:
                if follows:
                    assert status.seconds is not None
                    store.follow_clock(run_id, status.seconds, status.speed, status.running)
                else:
                    store.follow_clock(run_id, None, 1.0, False)
        except (Refused, MissingRun):
            return  # Drift is locked, or the meet just changed: the next round tries again.

    def screen_stop(self, run_id: str) -> str | None:
        """A clock screen can belong to a different run. Do not copy connection
        errors, free-form messages or another meet's reason to the display."""
        leading = self.leading()
        if leading is None or leading[0] != run_id:
            return None
        status = self.clock.status(scope=leading[1])
        if status is None:
            return None
        if not status.available:
            return "Väntar på FastClock"
        if status.speed > DRIFT_MAX_SPEED:
            return TOO_FAST
        if status.running:
            return None
        if status.completed:
            return "Dagens spel är slut"
        return status.stopped_reason or None

    def now(self, run_id: str) -> events.ExternalClockNow | None:
        """FastClock in Nu, if it is the meet's clock."""
        leading = self.leading()
        if leading is None or leading[0] != run_id:
            return None
        status = self.clock.status(scope=leading[1])
        if status is None:
            return None
        warning = None if status.available else status.stopped_reason
        if status.available and status.speed > DRIFT_MAX_SPEED:
            warning = TOO_FAST
        return events.ExternalClockNow(
            name=status.name or "FastClock",
            available=status.available and warning is None,
            can_control=status.can_control,
            warning=warning,
            reason=status.stopped_reason if status.available and status.stopped_reason else None,
            message=status.message,
            completed=status.completed,
            weekday=Weekday(status.weekday) if status.weekday else None,
            session=status.session,
        )

    def control(self, action: events.ClockAction, run_id: str, meet: str) -> None:
        """Check again when the connection is free, without blocking a restart on I/O."""
        if action not in (events.ClockAction.START, events.ClockAction.STOP):
            raise HTTPException(409, "Tiden och hastigheten ändras i FastClock när den är klockan.")

        def still_selected(settings: fastclock.Settings) -> None:
            if (
                self.leading() != (run_id, meet)
                or self.login.clock_source(meet) != settings
                or self.clock.status(scope=meet) is None
            ):
                raise HTTPException(412, "Körningen eller klockan har ändrats. Välj på nytt.")
            # Unlike the built-in clock, this command leaves the Hub before
            # Drift receives anything. Check the lock before the remote effect.
            with selected_run(self.running, run_id, None) as store:
                if store.state(run_id).locked is not None:
                    raise HTTPException(409, TEXT_SV[Reason.DRIFT_LOCKED])

        try:
            self.clock.control(action.value, before_send=still_selected)
        except FastClockError as error:
            raise HTTPException(409, str(error)) from None
        self.round()

    def run(self, stop: Event) -> None:
        while not stop.wait(ROUND_SECONDS):
            try:
                self.round()
            except Exception:
                LOGGER.exception("Klockan kunde inte följa FastClock")


def _view(meet: str, settings: fastclock.Settings) -> hub.ClockSourceSettings:
    return hub.ClockSourceSettings(
        meet=meet,
        source=hub.ClockSource(settings.source),
        clock_name=settings.clock_name,
        url=settings.url,
        user=settings.user,
        has_password=bool(settings.password),
        poll_interval=settings.poll_interval,
    )


def router(source: ClockSource, login: LocalLogin, rights: Rights) -> APIRouter:
    """rights: who may run the meet, as in Drift (hub/drift_api.py)."""
    routes = APIRouter(prefix="/api/hub")

    connection = partial(leading_run, source.running, login, rights, "Klockan")

    @routes.get("/clock-source")
    def read(
        response: Response,
        session: SessionCookie = None,
        authorization: Authorization = None,
        expected: RunHeader = None,
    ) -> dict[str, Any]:
        response.headers["Cache-Control"] = "no-store"
        with connection(session, authorization, expected) as (store, _):
            meet = store.package.meet.id
            return _view(meet, login.clock_source(meet)).model_dump(mode="json")

    @routes.post("/clock-source")
    def change(
        given: hub.ClockSourceChange,
        response: Response,
        session: SessionCookie = None,
        authorization: Authorization = None,
        expected: RunHeader = None,
    ) -> dict[str, Any]:
        response.headers["Cache-Control"] = "no-store"
        with connection(session, authorization, expected) as (store, run_id):
            meet = store.package.meet.id
            previous = login.clock_source(meet)
        try:
            settings = fastclock.changed(given.model_dump(), previous)
            if settings.source == "fastclock":
                # FastClock must answer before it becomes the meet's clock.
                source.clock.probe(settings)
        except FastClockError as error:
            raise HTTPException(422, str(error)) from None
        with connection(session, authorization, run_key(run_id)) as (store, _):
            login.set_clock_source(meet, settings)
            if previous.source == "fastclock" and settings.source == "drift":
                # Back to Drift's clock: the time stays, and the clock stands until started.
                with contextlib.suppress(Refused):
                    store.follow_clock(run_id, None, 1.0, False)
        source.round()
        return _view(meet, settings).model_dump(mode="json")

    return routes

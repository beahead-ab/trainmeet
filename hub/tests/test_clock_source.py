"""Träffens klocka (F12, IMPORT-35, issue 93): FastClock as the meet's clock, in the hub.

A pretend FastClock answers, with a clock the test moves; no real clock is ever called. The
hub reads FastClock once a second in a thread of its own; here each round is taken by hand.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Event
from typing import Any

import pytest
from fastapi.testclient import TestClient

from contracts import drift, hub
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.clock_source import ClockSource
from hub.tests.start import start_meet
from hub.tests.test_drift_api import API, PIN, nu
from hub.tests.test_engangskod import give, let_in
from hub.tests.test_screens import join
from integrationer.fastclock import ExternalClock, FastClockError, Settings
from integrationer.tests.test_fastclock import provider_status

SOURCE = "/api/hub/clock-source"
TEST = {"source": "fastclock", "clock_name": "Träffen"}


class Pretend:
    def __init__(self) -> None:
        self.now = 100.0
        self.reply: object = provider_status(time="09:15:00", speed=5, weekday="Saturday")
        self.calls: list[tuple[str, str]] = []

    def transport(self, settings: Settings, action: str, reason: str) -> object:
        self.calls.append((action, settings.password))
        if isinstance(self.reply, Exception):
            raise self.reply
        return self.reply if action == "time" else None


class Hub:
    def __init__(self, tmp_path: Path) -> None:
        self.fc = Pretend()
        clock = ExternalClock(self.fc.transport, lambda: self.fc.now)
        app = create_app(
            BuildInfo(version="0.1.0"), preview_db=tmp_path / "prov.db", external_clock=clock
        )
        self.client = TestClient(app)
        setup = self.client.post("/api/hub/setup", json={"name": "Hubben", "pin": PIN})
        assert setup.status_code == 201
        assert self.client.post(API + "/start", json={"version": 1}).status_code == 201

    def round(self, seconds: float = 2.0) -> drift.Now:
        self.fc.now += seconds
        self.client.app.state.clock.round()  # type: ignore[attr-defined]
        return nu(self.client)

    def save(self, **given: Any) -> Any:
        return self.client.post(SOURCE, json=given)


@pytest.fixture
def h(tmp_path: Path) -> Hub:
    return Hub(tmp_path)


def test_drift_follows_fastclock_and_nu_says_so(h: Hub) -> None:
    before = hub.ClockSourceSettings.model_validate(h.client.get(SOURCE).json())
    assert (before.source, before.meet, before.has_password) == ("drift", "provbanan", False)
    assert nu(h.client).external_clock is None
    saved = h.save(**TEST)
    assert saved.status_code == 200, saved.text
    assert h.fc.calls[0][0] == "time", "read before it is saved"
    seen = h.round(0)
    assert seen.external_clock is not None
    assert (seen.external_clock.name, seen.external_clock.available) == ("Träffen", True)
    assert (seen.clock.time, seen.clock.running, seen.clock.speed) == ("09:15", True, 5)
    assert seen.external_clock.weekday == "sat" and seen.traffic_day == "mon", "shown, not used"
    # FastClock pauses: Drift's clock stands with it, and the reason is shown.
    h.fc.reply = provider_status(time="09:20", speed=5, isPaused=True, pauseReason="Lunch")
    seen = h.round()
    assert (seen.clock.time, seen.clock.running) == ("09:20", False)
    assert seen.external_clock is not None and seen.external_clock.reason == "Lunch"


def test_stopped_clock_screen_shows_why_only_while_paused(h: Hub) -> None:
    client, headers = join(h.client)
    screen = TestClient(h.client.app)

    def show() -> dict[str, Any]:
        answer = screen.get("/api/screen/picture", headers=headers)
        assert answer.status_code == 200
        picture = answer.json()
        assert isinstance(picture, dict)
        return picture

    h.fc.reply = provider_status(time="09:20", speed=5, isPaused=True, pauseReason="Lunch")
    assert h.save(**TEST).status_code == 200
    h.round()
    assert show().get("stop_reason") is None
    clock = h.client.app.state.clock  # type: ignore[attr-defined]
    assert clock.screen_stop("annan-korning") is None
    assert clock.now("annan-korning") is None
    assert clock.clock.status(scope="annan-traff") is None
    for view in ("clock", "clock_digital"):
        assert h.client.post(
            API + "/clients/view", json={"client_id": client, "view": view}
        ).is_success
        picture = show()
        assert not picture["clock"]["running"]
        assert picture.get("stop_reason") == "Lunch"
        assert picture["now"] is None
        assert clock.leading()[0] not in str(picture)
    assert h.client.post(
        API + "/clients/view", json={"client_id": client, "view": "tracks"}
    ).is_success
    assert show().get("stop_reason") is None
    assert h.client.post(
        API + "/clients/view", json={"client_id": client, "view": "clock"}
    ).is_success
    h.fc.reply = provider_status(time="09:21", speed=5, isPaused=False, pauseReason="Lunch")
    h.round()
    assert show().get("stop_reason") is None
    h.fc.reply = provider_status(time="09:22", isCompleted=True, message="Privat meddelande")
    h.round()
    assert show().get("stop_reason") == "Dagens spel är slut"
    assert "Privat meddelande" not in str(show())
    h.fc.reply = provider_status(time="09:23", speed=90)
    h.round()
    assert "högst 60" in show()["stop_reason"]
    h.fc.reply = FastClockError("Privat feltext")
    h.round()
    unavailable = show()
    assert unavailable.get("stop_reason") == "Väntar på FastClock"
    assert "Privat feltext" not in str(unavailable)
    assert h.save(source="drift").status_code == 200
    assert show().get("stop_reason") is None


def test_without_an_answer_the_last_time_stands_with_a_warning(h: Hub) -> None:
    h.save(**TEST)
    h.round(0)
    h.fc.reply = FastClockError("FastClock kunde inte läsas.")
    seen = h.round(2)
    assert seen.external_clock is not None and not seen.external_clock.available
    assert seen.external_clock.warning == "FastClock kunde inte läsas."
    assert not seen.clock.running and seen.clock.time == "09:15", "no other clock takes over"
    h.fc.reply = provider_status(time="09:30:00", speed=5)
    seen = h.round(2)
    assert (seen.clock.time, seen.clock.running) == ("09:30", True)


def test_only_fastclock_that_answers_is_saved_and_only_by_the_dispatcher(h: Hub) -> None:
    anonymous = TestClient(h.client.app)
    assert anonymous.get(SOURCE).status_code == 401
    assert anonymous.post(SOURCE, json=TEST).status_code == 401
    bad = h.save(**TEST, url="https://10.0.0.1")
    assert (bad.status_code, bad.json()["detail"]) == (
        422,
        "FastClock-adressen får inte peka på ett lokalt eller privat nät.",
    )
    h.fc.reply = FastClockError("FastClock kunde inte läsas.")
    assert h.save(**TEST).status_code == 422
    assert h.client.get(SOURCE).json()["source"] == "drift", "nothing saved"


def test_start_and_stop_go_to_fastclock_and_the_time_is_set_there(h: Hub) -> None:
    h.save(**TEST)
    h.round(0)
    refused = h.client.post(API + "/clock", json={"action": "stop"})
    assert refused.status_code == 409
    assert refused.json()["detail"].startswith("Ange en användare i FastClock")
    jump = h.client.post(API + "/clock", json={"action": "jump", "time": "10:00"})
    assert jump.status_code == 409
    h.save(**TEST, user="Trafikledare", password="hemligt")
    shown = h.client.get(SOURCE)
    assert shown.json()["has_password"] is True and "hemligt" not in shown.text
    h.fc.reply = provider_status(time="09:16:00", speed=5, isRunning=False)
    stopped = h.client.post(API + "/clock", json={"action": "stop"})
    assert stopped.status_code == 200, stopped.text
    assert [a for a, _ in h.fc.calls][-2:] == ["stop", "time"]
    assert h.fc.calls[-2][1] == "hemligt", "sent to FastClock only"
    assert not nu(h.client).clock.running
    # Another clock's name: the password does not follow.
    h.save(**{**TEST, "clock_name": "Annan"}, user="Trafikledare")
    assert h.client.get(SOURCE).json()["has_password"] is False


def test_back_to_drifts_clock_keeps_the_time_and_stops(h: Hub) -> None:
    h.save(**TEST)
    assert h.round(0).clock.running
    back = h.save(source="drift")
    assert back.status_code == 200, back.text
    seen = nu(h.client)
    assert (seen.clock.time, seen.clock.running, seen.external_clock) == ("09:15", False, None)
    started = h.client.post(API + "/clock", json={"action": "start"})
    assert drift.DriftEvent.model_validate(started.json()).kind == drift.EventKind.CLOCK_STARTED


def test_fastclock_recovers_with_the_current_session_or_weekday(h: Hub) -> None:
    h.fc.reply = provider_status(time="09:15", weekday="NoDay", session=1)
    assert h.save(**TEST).status_code == 200
    for weekday, session, expected in [
        ("NoDay", 2, ("", 2)),
        ("Sunday", 0, ("sun", None)),
        ("NoDay", 0, ("", None)),
    ]:
        h.fc.reply = FastClockError("Avbrott")
        offline = h.round().external_clock
        assert offline is not None and not offline.available
        assert offline.weekday is None and offline.session is None
        h.fc.reply = provider_status(time="09:15", weekday=weekday, session=session)
        seen = h.round(120)
        clock = seen.external_clock
        assert clock is not None and clock.available
        assert (clock.weekday or "", clock.session) == expected
        assert seen.clock.time == "09:15" and seen.traffic_day == "mon"
    assert all(action == "time" for action, _ in h.fc.calls)


def test_late_commands_do_not_even_reach_fastclock(h: Hub) -> None:
    assert h.save(**TEST, user="Trafikledare").status_code == 200
    previous = h.round(0).run_key
    assert previous and start_meet(h.client).status_code == 201
    assert previous != h.round(0).run_key
    calls = len(h.fc.calls)
    response = h.client.post(
        API + "/clock", json={"action": "stop"}, headers={"X-TrainMeet-Run": previous}
    )
    assert response.status_code == 412
    assert len(h.fc.calls) == calls


def test_stop_that_waits_for_fastclock_rechecks_run_without_blocking_start(
    h: Hub, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert h.save(**TEST, user="Trafikledare").status_code == 200
    previous = h.round(0).run_key
    assert previous
    clock: ExternalClock = h.client.app.state.clock.clock  # type: ignore[attr-defined]
    arrived = Event()
    control = clock.control

    def waiting(*args: Any, **kwargs: Any) -> None:
        arrived.set()
        control(*args, **kwargs)

    monkeypatch.setattr(clock, "control", waiting)
    with ThreadPoolExecutor(max_workers=2) as pool:
        with clock.io_lock:
            pending = pool.submit(
                h.client.post,
                API + "/clock",
                json={"action": "stop"},
                headers={"X-TrainMeet-Run": previous},
            )
            assert arrived.wait(5)
            restart = pool.submit(start_meet, h.client)
            assert restart.result(timeout=5).status_code == 201
        assert pending.result(timeout=5).status_code == 412
    assert all(action != "stop" for action, _ in h.fc.calls)


def test_late_fastclock_poll_does_not_change_the_archive(h: Hub) -> None:
    assert h.save(**TEST).status_code == 200
    previous = h.round(0).run_key
    assert previous
    source: ClockSource = h.client.app.state.clock  # type: ignore[attr-defined]
    store = source.running.store
    old = store.current()
    original = store.events_after(old, 0)

    def restart(*_: object) -> object:
        source.running.start("provbanan", 1, None, 1, expected_run=previous)
        return provider_status(time="12:30:00", speed=6, isRunning=False)

    source.clock.transport = restart
    h.fc.now += 3
    source.round()
    assert store.current() != old
    assert store.events_after(old, 0) == original


def test_fastclock_connection_cannot_be_saved_after_a_restart(h: Hub) -> None:
    marker = nu(h.client).run_key
    assert marker
    source: ClockSource = h.client.app.state.clock  # type: ignore[attr-defined]

    def restart(*_: object) -> object:
        source.clock.transport = h.fc.transport
        source.running.start("provbanan", 1, None, 1, expected_run=marker)
        return provider_status()

    source.clock.transport = restart
    saved = h.client.post(SOURCE, headers={"X-TrainMeet-Run": marker}, json=TEST)
    assert h.client.get(SOURCE).json()["source"] == "drift"
    assert saved.status_code == 412


def test_loss_of_role_during_fastclock_check_stops_the_save(h: Hub) -> None:
    dispatcher = let_in(h.client.app, give(h.client).code)
    path = API + "/let-in"
    person = h.client.get(path).json()[0]["person"]
    source: ClockSource = h.client.app.state.clock  # type: ignore[attr-defined]

    def remove(*_: object) -> object:
        source.clock.transport = h.fc.transport
        assert h.client.post(f"{path}/{person}/remove").status_code == 204
        return provider_status()

    source.clock.transport = remove
    assert dispatcher.post(SOURCE, json=TEST).status_code == 401
    assert h.client.get(SOURCE).json()["source"] == "drift"

"""Släpp in med engångskod (H56, KONTO-19, F18): the dispatcher gives six digits under Klienter;
they work once, for 15 minutes, and give at most the dispatcher's own role, in the meet that
runs, until it ends or the dispatcher takes the role away. The hub keeps only a hash."""

from __future__ import annotations

import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from contracts import hub as contract
from contracts.id import MeetRole
from hub import local
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.tests.start import start_meet

PIN = "482915"
CODES = "/api/drift/1/codes"


@pytest.fixture
def made(tmp_path: Path) -> Any:
    return create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "p.db")


@pytest.fixture
def admin(made: Any) -> TestClient:
    """The one with the hub's PIN, with the hub's own meet started."""
    client = TestClient(made)
    assert client.post("/api/hub/setup", json={"name": "Pi:n", "pin": PIN}).status_code == 201
    assert client.post("/api/drift/1/start", json={"version": 1}).status_code == 201
    return client


def info(client: TestClient) -> contract.HubInfo:
    return contract.HubInfo.model_validate(client.get("/api/hub").json())


def give(client: TestClient, name: str | None = None) -> contract.OneTimeCode:
    answer = client.post(CODES, json={"name": name} if name else {})
    assert answer.status_code == 201, answer.text
    return contract.OneTimeCode.model_validate(answer.json())


def let_in(made: Any, code: str) -> TestClient:
    client = TestClient(made)
    answer = client.post("/api/hub/login/code", json={"code": code})
    assert answer.status_code == 200, answer.text
    return client


def test_the_dispatcher_lets_someone_in_with_a_code(made: Any, admin: TestClient) -> None:
    assert info(admin) == contract.HubInfo(
        name="Pi:n", set_up=True, logged_in=True, admin=True, may_run=True
    )
    given = give(admin, "  Sjövik,   Anna ")
    assert len(given.code) == 6 and given.code.isdigit()
    assert given.role == MeetRole.DISPATCHER
    assert timedelta(minutes=14) < given.expires - datetime.now(UTC) <= timedelta(minutes=15)

    stranger = TestClient(made)
    assert info(stranger).logged_in is False
    answer = stranger.post("/api/hub/login/code", json={"code": given.code})
    assert answer.status_code == 200, answer.text
    cookie = answer.headers["set-cookie"]
    assert "HttpOnly" in cookie and "SameSite=strict" in cookie and "Max-Age=604800" in cookie
    seen = info(stranger)
    assert (seen.logged_in, seen.admin, seen.meet_role) == (True, False, MeetRole.DISPATCHER)
    assert seen.may_run is True
    assert stranger.get("/api/deltagare").json()["logged_in"] is True

    # Trafikledare: runs the traffic, and may let the next one in.
    assert stranger.get("/api/drift/1/clients").status_code == 200
    assert stranger.get("/api/drift/1/connect").status_code == 200
    assert stranger.post("/api/drift/1/clock", json={"action": "start"}).status_code == 200
    assert give(stranger).role == MeetRole.DISPATCHER

    # Never the hub's own settings, the plan, another meet or a take-over (H18).
    assert stranger.post("/api/hub/name", json={"name": "Min"}).status_code == 401
    assert stranger.get("/api/hub/ai").status_code == 401
    assert stranger.post("/api/drift/1/start", json={"version": 1}).status_code == 401
    assert stranger.post("/api/drift/1/takeover", json={"confirm": "x"}).status_code == 401
    assert stranger.get("/api/hub/meet-wifi").status_code == 401

    # The list says who is in and since when, never the code.
    listed = stranger.get("/api/drift/1/let-in")
    assert listed.status_code == 200
    people = [contract.LetIn.model_validate(found) for found in listed.json()]
    assert [(p.name, p.role) for p in people] == [("Sjövik, Anna", MeetRole.DISPATCHER)]
    assert people[0].until - people[0].since == timedelta(days=7)
    assert given.code not in listed.text


def test_the_issuer_must_still_see_the_selected_run(made: Any, admin: TestClient) -> None:
    """An old tab cannot issue, list or remove admission for a new run of the same meet."""
    people = "/api/drift/1/let-in"
    now = "/api/drift/1/now"
    old = {"X-TrainMeet-Run": admin.get(now).json()["run_key"]}
    assert start_meet(admin).status_code == 201
    current = {"X-TrainMeet-Run": admin.get(now).json()["run_key"]}
    assert old != current
    user = let_in(made, give(admin, "Sara").code)
    active = admin.get(people, headers=current)
    assert active.status_code == 200
    assert active.headers["cache-control"] == "no-store"
    person = active.json()[0]["person"]
    remove = f"{people}/{person}/remove"
    guest = TestClient(made)
    for client, marker, expected in ((guest, old, 401), (admin, old, 412)):
        assert client.get(people, headers=marker).status_code == expected
        for role in ("dispatcher", "loco_lead"):
            response = client.post(CODES, headers=marker, json={"role": role})
            assert response.status_code == expected
            assert "code" not in response.json()
        assert client.post(remove, headers=marker, json={}).status_code == expected
    assert info(user).may_run
    assert admin.post(CODES, headers=current, json={}).status_code == 201
    assert admin.post(remove, headers=current, json={}).status_code == 204
    assert not info(user).may_run
    assert admin.get(people, headers=current).json() == []


def test_a_code_works_once(made: Any, admin: TestClient) -> None:
    given = give(admin)
    let_in(made, given.code)
    again = TestClient(made).post("/api/hub/login/code", json={"code": given.code})
    assert again.status_code == 401
    assert again.json()["detail"] == (
        "Koden stämmer inte, eller har gått ut. Be trafikledningen om en ny."
    )


@pytest.mark.parametrize("role", ["dispatcher", "loco_lead"])
def test_let_in_session_keeps_its_original_deadline_across_restart(
    tmp_path: Path, admin: TestClient, monkeypatch: pytest.MonkeyPatch, role: str
) -> None:
    """Current upper limit, distinct from the 15 minute code (#377)."""
    at = datetime.now(UTC).replace(microsecond=0)
    monkeypatch.setattr(local, "_now", lambda: at)
    given = admin.post(CODES, json={"role": role}).json()
    at += timedelta(minutes=14, seconds=59)
    other = TestClient(admin.app)
    login = other.post("/api/hub/login/code", json={"code": given["code"]})
    assert login.status_code == 200 and "Max-Age=604800" in login.headers["set-cookie"]
    ends = at + timedelta(days=7)
    path = "/api/drift/1/let-in"
    [item] = admin.get(path).json()
    assert contract.LetIn.model_validate(item).until == ends
    at = ends - timedelta(seconds=1)
    new = create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "p.db")
    owner = TestClient(new)
    assert owner.post("/api/hub/login", json={"pin": PIN}).status_code == 200
    returning = TestClient(new, cookies=other.cookies)
    assert info(returning).meet_role == role
    assert owner.get(path).json() == [item]
    for now in (ends, ends + timedelta(seconds=1)):
        at = now
        # Send the original cookie deliberately. The server enforces the limit itself.
        assert not info(returning).logged_in
        assert returning.post(CODES, json={}).status_code == 401
        assert owner.get(path).json() == []
        assert info(owner).admin
    # A new one-time code is required. The expired one is still unusable.
    assert returning.post("/api/hub/login/code", json={"code": given["code"]}).status_code == 401
    fresh = owner.post(CODES, json={"role": role}).json()
    assert info(let_in(new, fresh["code"])).meet_role == role


@pytest.mark.parametrize(
    "body",
    [
        {"role": "admin"},
        {"role": "tkl"},
        {"role": "driver"},
        {"role": "dispatcher", "place": "asn"},
    ],
)
def test_let_in_does_not_grant_station_or_owner_access(
    admin: TestClient, body: dict[str, str]
) -> None:
    assert admin.post(CODES, json=body).status_code == 422


def test_roles_and_revoked_dispatcher_cannot_issue_another_code(
    made: Any, admin: TestClient
) -> None:
    lead = let_in(made, admin.post(CODES, json={"role": "loco_lead"}).json()["code"])
    dispatcher = let_in(made, give(admin, "Trafikledning").code)
    path = "/api/drift/1/let-in"
    assert lead.get(path).status_code == 401
    assert dispatcher.post(CODES, json={"role": "loco_lead"}).status_code == 201
    person = next(v["person"] for v in admin.get(path).json() if v["role"] == "dispatcher")
    assert admin.post(f"{path}/{person}/remove").status_code == 204
    for who in (dispatcher, lead):
        for role in ("dispatcher", "loco_lead"):
            assert who.post(CODES, json={"role": role}).status_code == 401
        assert who.get(path).status_code == 401
    assert info(lead).meet_role == MeetRole.LOCO_LEAD


def test_a_code_lasts_15_minutes(
    made: Any, admin: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    given = give(admin)
    later = datetime.now(UTC) + timedelta(minutes=15, seconds=1)
    monkeypatch.setattr(local, "_now", lambda: later)
    gone = TestClient(made).post("/api/hub/login/code", json={"code": given.code})
    assert gone.status_code == 401


def test_the_dispatcher_takes_the_role_away(made: Any, admin: TestClient) -> None:
    other = let_in(made, give(admin, "Åsen").code)
    person = admin.get("/api/drift/1/let-in").json()[0]["person"]
    assert admin.post(f"/api/drift/1/let-in/{person}/remove").status_code == 204
    assert info(other).logged_in is False
    assert other.get("/api/drift/1/clients").status_code == 401
    assert admin.get("/api/drift/1/let-in").json() == []
    assert admin.post(f"/api/drift/1/let-in/{person}/remove").status_code == 404
    assert admin.post("/api/drift/1/let-in/inte-ett-id/remove").status_code == 404


def history(client: TestClient) -> list[contract.GivenCode]:
    answer = client.get(CODES)
    assert answer.status_code == 200 and answer.headers["cache-control"] == "no-store"
    return [contract.GivenCode.model_validate(row) for row in answer.json()]


def test_the_history_says_who_what_and_when_but_never_the_code(
    made: Any, admin: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Koderna som getts (#367): the role, the time and where each stands, newest first."""
    assert history(admin) == []
    begun = datetime.now(UTC)
    used = give(admin, "Sara")
    lead = contract.OneTimeCode.model_validate(
        admin.post(CODES, json={"name": "Jon", "role": "loco_lead"}).json()
    )
    let_in(made, used.code)
    rows = history(admin)
    assert [(r.name, r.role, r.state) for r in rows] == [
        ("Jon", MeetRole.LOCO_LEAD, "waiting"),
        ("Sara", MeetRole.DISPATCHER, "used"),
    ]
    assert rows[1].used is not None and rows[1].used >= rows[1].given >= begun
    assert rows[0].expires == lead.expires and rows[0].used is None

    monkeypatch.setattr(local, "_now", lambda: begun + timedelta(minutes=16))
    waiting = give(admin)
    assert [(r.name, r.state) for r in history(admin)] == [
        (None, "waiting"),
        ("Jon", "expired"),
        ("Sara", "used"),
    ]
    # Taking the role away is in the history too; an unused code stays as it was.
    (person,) = admin.get("/api/drift/1/let-in").json()
    assert admin.post(f"/api/drift/1/let-in/{person['person']}/remove").status_code == 204
    gone = history(admin)[2]
    assert (gone.state, gone.removed) == ("removed", begun + timedelta(minutes=16))

    # Neither the code nor its check value, which six digits would give away, is said or kept.
    said = admin.get(CODES).text
    with sqlite3.connect(tmp_path / "hubben.sqlite3") as db:
        kept = repr(db.execute("SELECT * FROM given_code").fetchall())
    db.close()
    for given in (used, lead, waiting):
        for secret in (
            given.code,
            local._token_hash(given.code),
            local._token_hash(given.code)[:12],
        ):
            assert secret not in said.replace(person["person"], "") and secret not in kept


def test_only_who_gives_codes_reads_their_history_and_only_in_the_meet(
    made: Any, admin: TestClient
) -> None:
    sara = let_in(made, give(admin, "Sara").code)
    jon = TestClient(made)
    code = admin.post(CODES, json={"name": "Jon", "role": "loco_lead"}).json()["code"]
    assert jon.post("/api/hub/login/code", json={"code": code}).status_code == 200
    assert [r.name for r in history(sara)] == ["Jon", "Sara"]
    # Lokledaren hands out services and lets nobody in, as for the list of who is in.
    assert jon.get(CODES).status_code == jon.get("/api/drift/1/let-in").status_code == 401
    assert TestClient(made).get(CODES).status_code == 401
    # After a restart of the hub, the same; with the next meet, nothing of the old one.
    assert [r.state for r in history(admin)] == ["used", "used"]
    assert start_meet(admin).status_code == 201
    assert history(admin) == []
    assert sara.get(CODES).status_code == 401


def test_the_history_outlives_a_restart_and_is_forgotten_with_the_logins(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "hubben.sqlite3"
    login = local.LocalLogin(path, "Hubben")
    login.set_up("Hubben", PIN)
    code, _ = login.issue_code("träffen", name="Sara")
    login.log_in_with_code(code, "träffen")
    assert [c.state for c in local.LocalLogin(path, "Hubben").given_codes("träffen")] == ["used"]
    later = datetime.now(UTC) + local.LET_IN_LIFETIME + timedelta(seconds=1)
    monkeypatch.setattr(local, "_now", lambda: later)
    assert login.given_codes("träffen") == []
    local.LocalLogin(path, "Hubben")
    with sqlite3.connect(path) as db:
        assert db.execute("SELECT count(*) FROM given_code").fetchone() == (0,)
    db.close()


def test_the_role_ends_with_the_meet(made: Any, admin: TestClient) -> None:
    other = let_in(made, give(admin).code)
    unused = give(admin)
    # Byt träff: a new run. The let-in role and the unused code belonged to the old one.
    assert start_meet(admin).status_code == 201
    assert info(other).logged_in is False
    assert other.get("/api/drift/1/clients").status_code == 401
    assert admin.get("/api/drift/1/let-in").json() == []
    assert TestClient(made).post("/api/hub/login/code", json={"code": unused.code}).status_code == (
        401
    )
    # The administrator's own login holds in every meet.
    assert info(admin).admin is True


def test_wrong_codes_count_like_wrong_pins(made: Any, admin: TestClient) -> None:
    given = give(admin)
    guesser = TestClient(made)
    wrong = "000000" if given.code != "000000" else "111111"
    for _ in range(local.MAX_FAILURES):
        assert guesser.post("/api/hub/login/code", json={"code": wrong}).status_code == 401
    stopped = guesser.post("/api/hub/login/code", json={"code": given.code})
    assert stopped.status_code == 429
    assert guesser.post("/api/hub/login/code", json={"code": "12345"}).status_code == 422


def test_without_a_meet_there_is_no_code(made: Any) -> None:
    client = TestClient(made)
    assert client.post(CODES, json={}).status_code == 401
    assert client.post("/api/hub/setup", json={"name": "Pi:n", "pin": PIN}).status_code == 201
    if client.get("/api/drift/1/clients").status_code == 200:
        pytest.skip("the hub starts with a meet running")
    assert client.post(CODES, json={}).status_code == 404
    refused = TestClient(made).post("/api/hub/login/code", json={"code": "123456"})
    assert refused.status_code == 409


def test_a_hub_from_before_keeps_its_logins(tmp_path: Path) -> None:
    """Sessions from before the one-time code have no role: they are the administrator's."""
    path = tmp_path / "hubben.sqlite3"
    with sqlite3.connect(path) as db:
        db.execute("CREATE TABLE session (token_hash TEXT PRIMARY KEY, expires REAL NOT NULL)")
        db.execute(
            "INSERT INTO session VALUES (?, ?)",
            (local._token_hash("gammal"), (datetime.now(UTC) + timedelta(hours=1)).timestamp()),
        )
    db.close()
    login = local.LocalLogin(path, "Hubben")
    assert login.valid("gammal") is True
    assert login.role("gammal", "en-träff") == local.ADMIN

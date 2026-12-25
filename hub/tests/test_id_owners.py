"""Stationspaketen med ägaren från TrainMeet ID (SYNK-06, SYNK-18, SYNK-30, TKL18, #78).

TKL logs in with ID and saves the station package in the cloud hub with its access token from
ID. The hub takes the owner from the token: signed by ID, not run out, and given to TKL. A pretend
ID signs the tokens (hub/tests/test_id_login.py).
"""

from __future__ import annotations

import time
import uuid
from pathlib import Path

import httpx
import jwt
import pytest
from fastapi.testclient import TestClient

from hub.app import create_app
from hub.build_info import BuildInfo
from hub.tests.test_id_login import ISSUER, SETTINGS, PretendId
from synk.stations import Stations
from synk.tests.test_stations import outside, package

ROUTE = "/api/sync/1/stations"


@pytest.fixture
def pretend() -> PretendId:
    return PretendId()


@pytest.fixture
def cloud(tmp_path: Path, pretend: PretendId) -> TestClient:
    made = create_app(
        BuildInfo(version="0.1.0"),
        preview_db=tmp_path / "p.db",
        id_settings=SETTINGS,
        id_http=httpx.Client(transport=httpx.MockTransport(pretend.handle)),
    )
    return TestClient(made)


def token(pretend: PretendId, owner: str, app: str = "tkl", **change: object) -> dict[str, str]:
    now = int(time.time())
    claims = {"iss": ISSUER, "azp": app, "sub": owner, "iat": now, "exp": now + 300, **change}
    signed = jwt.encode(claims, pretend.key, algorithm="RS256", headers={"kid": pretend.kid})
    return {"Authorization": f"Bearer {signed}"}


def test_tkls_token_from_id_names_the_owner(cloud: TestClient, pretend: PretendId) -> None:
    station = outside()["station_id"]
    kim, sara = str(uuid.uuid4()), str(uuid.uuid4())
    saved = cloud.post(
        f"{ROUTE}/{station}/versions?base=0", content=package(), headers=token(pretend, kim)
    )
    assert saved.status_code == 201, saved.text
    behind = cloud.post(
        f"{ROUTE}/{station}/versions?base=0",
        content=package(signals=6),
        headers=token(pretend, kim),
    )
    assert behind.status_code == 409 and behind.headers["TrainMeet-Latest"] == "1"
    mine = cloud.get(f"{ROUTE}/{station}/versions", headers=token(pretend, kim)).json()
    assert [v["version"] for v in mine["versions"]] == [1]
    assert cloud.get(f"{ROUTE}/{station}/versions", headers=token(pretend, sara)).status_code == 403


@pytest.mark.parametrize(
    "change",
    [
        {"app": "catalog"},
        {"exp": int(time.time()) - 3600},
        {"iss": "https://annan.example.test/realms/x"},
        {"sub": "inte-ett-id"},
    ],
)
def test_a_token_the_hub_cannot_trust_owns_nothing(
    cloud: TestClient, pretend: PretendId, change: dict[str, object]
) -> None:
    station = outside()["station_id"]
    app = str(change.pop("app", "tkl"))
    headers = token(pretend, str(uuid.uuid4()), app, **change)
    refused = cloud.post(f"{ROUTE}/{station}/versions?base=0", content=package(), headers=headers)
    assert refused.status_code == 401
    assert refused.json()["detail"] == "Logga in med TrainMeet ID i TKL för att spara i molnet."
    assert (
        cloud.get(f"{ROUTE}/{station}/versions", headers={"Authorization": "Bearer x"}).status_code
        == 401
    )


def test_an_old_login_cannot_save_after_account_removal(tmp_path: Path, pretend: PretendId) -> None:
    """KONTO-31: ID can remove the account while TKL still has a valid access token.
    Check with ID, also after a restart. Another user must still see their own stations."""
    kim, sara = str(uuid.uuid4()), str(uuid.uuid4())
    theirs = token(pretend, sara)
    mine = token(pretend, kim)
    calls = []

    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/protocol/openid-connect/userinfo"):
            calls.append(request.url.path)
            if request.headers["authorization"] == theirs["Authorization"]:
                return httpx.Response(200, json={"sub": sara})
            return httpx.Response(401)
        return pretend.handle(request)

    def start() -> TestClient:
        return TestClient(
            create_app(
                BuildInfo(version="0.1.0"),
                preview_db=tmp_path / "p.db",
                id_settings=SETTINGS,
                id_http=httpx.Client(transport=httpx.MockTransport(handle)),
            )
        )

    route = f"{ROUTE}/{outside()['station_id']}/versions?base=0"
    with start() as cloud:
        assert cloud.post(route, content=package(), headers=mine).status_code == 201
        assert calls == []
        assert Stations(tmp_path / "planering.sqlite3").remove_owner(kim) == 1
        assert cloud.get(ROUTE, headers=mine).status_code == 401
    with start() as again:
        assert again.post(route, content=package(), headers=mine).status_code == 401
        assert again.post(route, content=package(), headers=theirs).status_code == 201
        assert len(again.get(ROUTE, headers=theirs).json()["stations"]) == 1
    assert calls


def test_removal_during_a_first_save_never_brings_the_station_back(
    cloud: TestClient, pretend: PretendId, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    kim = str(uuid.uuid4())
    route = f"{ROUTE}/{outside()['station_id']}/versions?base=0"
    real_owner = Stations.owner
    second = Stations(tmp_path / "planering.sqlite3")

    def during(stations: Stations, station: str) -> str | None:
        owner = real_owner(stations, station)
        second.remove_owner(kim)
        return owner

    monkeypatch.setattr(Stations, "owner", during)
    answer = cloud.post(route, content=package(), headers=token(pretend, kim))
    assert answer.status_code == 409
    assert second.owned(kim) == []


@pytest.mark.parametrize("response", ["busy", "redirect", "wrong", "unknown"])
def test_a_recheck_uses_only_id_and_never_accepts_another_person(
    tmp_path: Path, pretend: PretendId, response: str
) -> None:
    person = str(uuid.uuid4())
    before = token(pretend, person)
    looked = []

    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/protocol/openid-connect/userinfo"):
            looked.append(request.url.host)
            assert str(request.url) == f"{SETTINGS.internal}/protocol/openid-connect/userinfo"
            assert request.headers["authorization"] == before["Authorization"]
            if response == "busy":
                raise httpx.ReadTimeout("ID")
            if response == "redirect":
                return httpx.Response(307, headers={"location": "https://example.org/"})
            if response == "unknown":
                return httpx.Response(503)
            return httpx.Response(200, json={"sub": str(uuid.uuid4())})
        return pretend.handle(request)

    made = create_app(
        BuildInfo(version="0.1.0"),
        preview_db=tmp_path / "p.db",
        id_settings=SETTINGS,
        id_http=httpx.Client(transport=httpx.MockTransport(handle), follow_redirects=True),
    )
    stations = Stations(tmp_path / "planering.sqlite3")
    stations.remove_owner(person)
    with TestClient(made) as cloud:
        route = f"{ROUTE}/{outside()['station_id']}/versions?base=0"
        answer = cloud.post(route, content=package(), headers=before)
        assert answer.status_code == (401 if response == "wrong" else 503)
        assert before["Authorization"] not in answer.text
        assert len(looked) == 1
        assert stations.owned(person) == []

"""KONTO-31, #483. ID and a real Hub API, only the HTTP transport and Keycloak are local doubles."""

from __future__ import annotations

import base64
import threading
import time
from contextlib import ExitStack
from pathlib import Path
from uuid import uuid4

import httpx
import jwt
import psycopg
import pytest
from fastapi.testclient import TestClient

from hub.app import create_app as hub_app
from hub.build_info import BuildInfo
from hub.hubben import COOKIE
from hub.id_login import IdSettings
from hub.local import LocalLogin, MeetWifi, Person
from hub.tests.test_driver_api import API as DRIVERS
from hub.tests.test_driver_api import CLOUD, D1, ON_THE_MEET, PIN, PNG, code_of
from id.accounts import Accounts
from id.app import create_app
from id.db import Database
from id.roles import Roles
from id.settings import Settings, SettingsError, _hubs
from id.tests import test_api
from id.tests.test_api import (
    API,
    INTERNAL,
    ISSUER,
    PUBLIC,
    SECRET,
    PretendKeycloak,
    PretendMail,
    World,
    log_in,
)
from synk.stations import Stations
from synk.tests.test_stations import package

database_url = test_api.database_url
KEY = "a" * 64
CALLBACK = "/api/hub/id/account/"


@pytest.mark.parametrize("delay", [False, True])
def test_export_and_removal_across_two_hub_sessions(
    database_url: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, delay: bool
) -> None:
    monkeypatch.setenv("TRAINMEET_ACCOUNT_KEY", KEY)
    hub = hub_app(
        BuildInfo(version="0.1.0"),
        preview_db=tmp_path / "p.db",
        id_settings=IdSettings(ISSUER, SECRET, "https://hub.example.test", INTERNAL),
    )
    admin = TestClient(hub, client=ON_THE_MEET)
    assert admin.post("/api/hub/setup", json={"name": "Sjövik", "pin": PIN}).status_code == 201
    assert admin.post("/api/drift/1/start", json={"version": 1}).status_code == 201
    login = LocalLogin(tmp_path / "hubben.sqlite3", "Sjövik")
    login.set_meet_wifi(MeetWifi("Sjövik", False, "bara-i-provet"))
    keycloak, mail = PretendKeycloak(), PretendMail()
    settings = Settings(
        database_url, ISSUER, INTERNAL, "id", SECRET, PUBLIC, hubs={"http://hub:8080": KEY}
    )
    down = False
    calls: list[str] = []

    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.host != "hub":
            return keycloak.handle(request)
        calls.append(request.url.path)
        if down:
            return httpx.Response(503)
        result = admin.post(
            request.url.path, headers={"Authorization": request.headers["authorization"]}
        )
        assert result.headers["cache-control"] == "no-store"
        return httpx.Response(result.status_code, content=result.content)

    http = httpx.Client(transport=httpx.MockTransport(handle))
    app = create_app(settings, http=http, mailer=mail)
    stations = Stations(tmp_path / "planering.sqlite3")
    with ExitStack() as stack:
        kim = log_in(World(database_url, keycloak, mail, app), "Kim Ek", "kim@example.test")
        stack.push(kim.client)
        stations.save(kim.id, 0, package("Åsen"))
        stations.save(kim.id, 1, package("Åsen", signals=5))
        phones = [TestClient(hub, client=CLOUD) for _ in range(2)]
        for client in phones:
            token = login.log_in_with_id(Person(kim.id, kim.name), "id-token")
            client.cookies.set(COOKIE, token)
            assert client.get("/api/deltagare").json()["wifi"]["password"] == "bara-i-provet"
        assert phones[0].cookies[COOKIE] != phones[1].cookies[COOKIE]
        other = TestClient(hub, client=CLOUD)
        other.cookies.set(COOKIE, login.log_in_with_id(Person(str(uuid4()), "Leslie"), "second"))
        for phone, name in [(phones[0], "Kim"), (other, "Leslie")]:
            joined = phone.post(DRIVERS + "/join", json={"code": code_of(admin), "name": name})
            assert joined.status_code == 201 and joined.json()["driver"]["linked"]
            assert phone.post(DRIVERS + "/me/photo", content=PNG).status_code == 200
        assert phones[0].post(DRIVERS + "/claim", json=D1).status_code == 200
        photo = phones[0].get(DRIVERS + "/me").json()["driver"]["photo"]
        assert phones[1].get(photo).content == PNG

        # No client cookie grants ID's server rights. The export is not a removal grant.
        assert admin.post(CALLBACK + "removed").status_code == 401
        now = int(time.time())
        for action, expires, key in [
            ("export", now + 60, KEY),
            ("removed", now - 1, KEY),
            ("removed", now + 60, "b" * 64),
        ]:
            proof = jwt.encode(
                {
                    "iss": "trainmeet-id",
                    "aud": "hub-account",
                    "sub": kim.id,
                    "iat": now,
                    "exp": expires,
                    "action": action,
                },
                key,
                algorithm="HS256",
            )
            bad = admin.post(CALLBACK + "removed", headers={"Authorization": "Bearer " + proof})
            assert bad.status_code == 401
        down = True
        assert kim.client.get(API + "/account/export").status_code == 503
        down = False
        exported = kim.client.get(API + "/account/export")
        assert exported.status_code == 200, exported.text
        [data] = exported.json()["hubs"]
        [driver] = data["drivers"]
        assert data["hub"] == "Sjövik" and driver["name"] == "Kim"
        assert base64.b64decode(driver["photo_base64"]) == PNG
        assert not {"key", "key_hash", "run_id", "person"} & driver.keys()
        [station] = data["stations"]
        assert (station["name"], station["version"]) == ("Åsen", 2)
        assert station["package"]["inside"] == {"signaler": 5}
        down = delay
        gone = kim.client.post(API + "/account/remove", json={"confirm": True})
        assert gone.status_code == 200 and gone.json()["hub_removal_pending"] == delay
        assert kim.client.get(API + "/session").json()["account"] is None
        if delay:
            with psycopg.connect(database_url) as conn:
                row = conn.execute("SELECT attempts FROM hub_removal").fetchone()
                assert row == (1,)
                conn.execute("UPDATE hub_removal SET next_attempt=now()")
            # A fresh worker after a restart, without the person's session or account.
            down = False
            db = Database(database_url)
            db.open()
            try:
                retry = Accounts(settings, http, Roles(db, mail, PUBLIC))
                retry.retry_due(threading.Event())
                retry.retry_due(threading.Event())
            finally:
                db.close()
        assert calls.count(CALLBACK + "removed") == 1 + int(delay)
        with psycopg.connect(database_url) as conn:
            assert conn.execute("SELECT * FROM hub_removal").fetchone() is None
        assert stations.owned(kim.id) == []  # TKL in the cloud
        for client in phones:
            page = client.get("/api/deltagare").json()
            assert not page["logged_in"] and not page["full"] and page["wifi"] is None
            assert client.get("/api/deltagare/wifi.svg").status_code == 403
            assert client.get(photo).status_code == 404
        assert admin.get(photo).status_code == 404
        assert phones[0].get(DRIVERS + "/me").status_code == 401
        assert other.get("/api/deltagare").json()["logged_in"]
        assert other.get(DRIVERS + "/me").json()["driver"]["name"] == "Leslie"
        assert other.post(DRIVERS + "/claim", json=D1).status_code == 200


def test_lost_reply_retries_only_the_hub_that_did_not_acknowledge(database_url: str) -> None:
    keycloak, mail = PretendKeycloak(), PretendMail()
    targets = {"https://east.example": KEY, "https://west.example": "b" * 64}
    settings = Settings(database_url, ISSUER, INTERNAL, "id", SECRET, PUBLIC, hubs=targets)
    calls: list[str] = []

    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.path != CALLBACK + "removed":
            return keycloak.handle(request)
        origin = f"https://{request.url.host}"
        token = request.headers["authorization"].removeprefix("Bearer ")
        claims = jwt.decode(token, targets[origin], algorithms=["HS256"], audience="hub-account")
        assert claims["action"] == "removed" and claims["sub"] == person.id
        calls.append(origin)
        if origin.endswith("east.example") and len(calls) == 1:
            raise httpx.ReadTimeout("Lost reply")
        return httpx.Response(204)

    with ExitStack() as stack:
        http = stack.enter_context(httpx.Client(transport=httpx.MockTransport(handle)))
        app = create_app(settings, http=http, mailer=mail)
        person = log_in(World(database_url, keycloak, mail, app), "Lo", "lo@example.test")
        stack.push(person.client)
        gone = person.client.post(API + "/account/remove", json={"confirm": True})
        assert gone.status_code == 200 and gone.json()["hub_removal_pending"]
        db = Database(database_url)
        db.open()
        stack.callback(db.close)
        retry = Accounts(settings, http, Roles(db, mail, PUBLIC))
        retry.retry_due(threading.Event())
        assert calls == list(targets)
        with db.transaction() as conn:
            assert conn.execute("UPDATE hub_removal SET next_attempt=now()").rowcount == 1
        retry.retry_due(threading.Event())
        assert calls == [*targets, "https://east.example"]
        with db.transaction() as conn:
            assert conn.execute("SELECT * FROM hub_removal").fetchone() is None


def test_hub_addresses_and_keys_are_paired() -> None:
    assert _hubs('{"http://hub:8080":"' + KEY + '"}') == {"http://hub:8080": KEY}
    for bad in [
        "[]",
        '{"https://example.test":"x"}',
        '{"http://public.example":"' + KEY + '"}',
        '{"https://hub:70000":"' + KEY + '"}',
        '{"https://a.example":"' + KEY + '","https://b.example":"' + KEY + '"}',
    ]:
        with pytest.raises(SettingsError):
            _hubs(bad)

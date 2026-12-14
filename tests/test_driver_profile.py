"""LOK-16. Two Hub installations, Provbanan and Värnamo, two signed-in phones, one ID."""

import base64
import time
from pathlib import Path

import httpx
from fastapi.testclient import TestClient

from hub.app import create_app
from hub.build_info import BuildInfo
from hub.hubben import COOKIE
from hub.id_login import IdSettings
from hub.local import IdAccess, LocalLogin, Person
from hub.tests.test_driver_api import API, ON_THE_MEET, PIN, PNG
from hub.tests.test_planering import MEET, run_varnamo, upload
from id.tests import test_api
from id.tests.test_api import (
    INTERNAL,
    ISSUER,
    PUBLIC,
    SECRET,
    Who,
    World,
    log_in,
)
from id.tests.test_driver_card import token

CARD = API + "/id-profile"
database_url = test_api.database_url
world = test_api.world


def host(site: World, path: Path, varnamo: bool = False) -> tuple[TestClient, LocalLogin]:
    def forward(request: httpx.Request) -> httpx.Response:
        if str(request.url) == INTERNAL + "/protocol/openid-connect/token":
            return httpx.Response(
                200, json={"access_token": site.keycloak.app_token("hub"), "expires_in": 300}
            )
        assert str(request.url).startswith(PUBLIC + "/api/id/1/")
        result: httpx.Response = site.browser().request(
            request.method, request.url, headers=request.headers, content=request.content
        )
        return result

    path.mkdir()
    app = create_app(
        BuildInfo(version="0.1.0"),
        preview_db=path / "p.db",
        id_settings=IdSettings(ISSUER, SECRET, "https://hub.example.test", INTERNAL, api=PUBLIC),
        id_http=httpx.Client(transport=httpx.MockTransport(forward)),
    )
    admin = TestClient(app, client=ON_THE_MEET)
    assert admin.post("/api/hub/setup", json={"name": "Hubben", "pin": PIN}).status_code == 201
    if varnamo:
        root = "/api/planering/1/meets"
        created = admin.post(
            root,
            json={
                "name": "Värnamo Moduldagar",
                "first_date": "2026-10-30",
                "last_date": "2026-11-01",
            },
        )
        assert created.status_code == 201, created.text
        preview = upload(admin).json()
        source = preview["source"]["id"]
        assert (
            admin.post(f"{root}/{MEET}/sources/{source}/apply", json=preview["review"]).status_code
            == 200
        )
        assert run_varnamo(admin).meet_id == MEET
    else:
        assert admin.post("/api/drift/1/start", json={"version": 1}).status_code == 201
    return admin, LocalLogin(path / "hubben.sqlite3", "Hubben")


def login(site: World, hub: LocalLogin, user: Who) -> str:
    access = IdAccess(token(site, user.id)["Authorization"][7:], until=time.time() + 180)
    return hub.log_in_with_id(Person(user.id, user.name), "local", access)


def test_driver_across_two_hubs(world: World, tmp_path: Path) -> None:
    kim = log_in(world, "Kim", "kim@example.test")
    sam = log_in(world, "Sam", "sam@example.test")
    a, first = host(world, tmp_path / "a")
    b, second = host(world, tmp_path / "b", varnamo=True)
    phone = TestClient(a.app, client=ON_THE_MEET)
    other = TestClient(b.app, client=ON_THE_MEET)
    guest = TestClient(b.app, client=ON_THE_MEET)
    assert a.get(CARD).status_code == guest.get(CARD).status_code == 401
    assert guest.post(API + "/join", json={"name": "Gäst"}).status_code == 201
    assert guest.get(API + "/me").json()["driver"]["linked"] is False
    phone.cookies.set(COOKIE, login(world, first, kim))
    other.cookies.set(COOKIE, login(world, second, kim))
    assert phone.get("/api/hub").json()["person"] == "Kim"
    assert other.get("/api/hub").json()["person"] == "Kim"
    initial = phone.get(CARD)
    assert initial.status_code == 200, initial.text
    assert "no-store" in initial.headers["cache-control"]
    key = initial.json()["profile_key"]
    assert other.get(CARD).json()["profile_key"] != key
    join = {"name": "Kims tåg", "level": "easy", "profile_key": key}
    assert guest.post(API + "/join", json=join).status_code == 401
    assert other.post(API + "/join", json=join).status_code == 409
    joined = phone.post(API + "/join", json=join).json()["driver"]
    assert joined["linked"] and not joined["photo"]
    assert (
        phone.post(
            API + "/me", json={"level": "experienced", "name": "Kim Ek", "state": "pause"}
        ).status_code
        == 200
    )
    assert phone.post(API + "/me/photo", content=PNG).status_code == 200
    change = {"driver": joined["id"], "profile_key": key, "language": "de", "photo_changed": True}
    saved = phone.post(CARD, json=change)
    assert saved.status_code == 200, saved.text
    assert phone.post(CARD, json=change).status_code == 409
    assert guest.post(CARD, json=change).status_code == 401
    assert saved.json()["profile"] == {
        "name": "Kim Ek",
        "level": "experienced",
        "language": "de",
        "photo_base64": base64.b64encode(PNG).decode(),
    }
    received = other.get(CARD).json()
    assert received["profile"] == saved.json()["profile"]
    assert received["profile_key"] != saved.json()["profile_key"]
    join = {"name": "Kim Ek", "level": "experienced", "profile_key": received["profile_key"]}
    new = other.post(API + "/join", json=join).json()["driver"]
    assert new["linked"] and new["name"] == "Kim Ek" and not new["state"]
    assert other.get(new["photo"]).content == PNG
    assert other.post(API + "/me/photo/remove", json={}).status_code == 200
    remove = {
        **change,
        "profile_key": received["profile_key"],
        "driver": new["id"],
        "language": "da",
    }
    assert other.post(CARD, json=remove).json()["profile"]["photo_base64"] is None
    assert (
        phone.post(CARD, json={**change, "profile_key": saved.json()["profile_key"]}).status_code
        == 409
    )
    assert phone.get(CARD).json()["profile"]["language"] == "da"
    other.cookies.set(COOKIE, login(world, second, sam))
    empty = other.get(CARD).json()
    assert empty["profile"] is None
    assert other.post(CARD, json={**remove, "profile_key": empty["profile_key"]}).status_code == 409
    assert other.post(API + "/me", json={"name": "Sam"}).status_code == 409
    assert other.get(CARD).json()["profile"] is None

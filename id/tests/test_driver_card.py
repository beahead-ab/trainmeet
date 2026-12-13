"""Two accounts and two browsers, a shared profile only for its owner (LOK-16)."""

import base64
import uuid

import httpx
import pytest

from id.tests.test_api import API, World, database_url, log_in, world  # noqa: F401

URL = f"{API}/apps/driver-profile"


def token(site: World, person: str, app: str = "hub") -> dict[str, str]:
    jwt = site.keycloak.sign(
        {"azp": app, "typ": "Bearer", "sub": person, "scope": "openid profile email"}
    )
    return {"Authorization": f"Bearer {jwt}"}


def test_only_the_driver_can_use_the_profile(world: World) -> None:  # noqa: F811
    kim = log_in(world, "Kim", "kim@example.test")
    sam = log_in(world, "Sam", "sam@example.test")
    client = world.browser()
    headers = token(world, kim.id)
    for auth in (
        {},
        {"Authorization": "Bearer " + world.keycloak.app_token("hub")},
        token(world, kim.id, "catalog"),
    ):
        assert client.get(URL, headers=auth).status_code == 401
    first = client.get(URL, headers=headers)
    assert first.json() == {"version": None, "profile": None}
    assert "no-store" in first.headers["cache-control"]
    card = {
        "level": "medium",
        "language": "de",
        "name": "Kims tåg",
        "photo_base64": base64.b64encode(b"\xff\xd8\xffnew").decode(),
    }
    initial = {"version": None, "profile": card}
    for fault in (
        {"photo_base64": "bm90IGFuIGltYWdl"},
        {"language": "xx"},
        {"state": "pause"},
        {"photo_base64": "A" * 131073},
        {"name": "\x00"},
    ):
        bad = {**initial, "profile": {**card, **fault}}
        assert client.post(URL, headers=headers, json=bad).status_code == 422
    saved = client.post(URL, headers=headers, json=initial)
    assert saved.status_code == 200 and saved.json()["profile"] == card
    assert client.post(URL, headers=headers, json=initial).status_code == 409
    assert (
        client.get(URL + "?person=" + kim.id, headers=token(world, sam.id)).json()["profile"]
        is None
    )
    assert client.post(URL, headers=token(world, sam.id), json=saved.json()).status_code == 409
    other = world.browser()
    assert other.get(URL, headers=token(world, kim.id)).json() == saved.json()
    file = kim.client.get(f"{API}/account/export").json()
    assert file["account"]["name"] == "Kim"
    assert file["driver_profile"] == card
    changed = {**saved.json(), "profile": {**card, "photo_base64": None, "language": "sv"}}
    assert client.post(URL, headers=headers, json=changed).status_code == 200
    assert other.post(URL, headers=headers, json=saved.json()).status_code == 409
    assert kim.client.get(f"{API}/account/export").json()["driver_profile"] == changed["profile"]
    assert kim.client.post(f"{API}/account/remove", json={"confirm": True}).status_code == 200
    assert other.get(URL, headers=headers).status_code == 401
    assert other.post(URL, headers=headers, json=initial).status_code == 401
    # Reusing an address on a new account never revives the old driver's profile.
    new = log_in(world, "Kim", "kim@example.test", str(uuid.uuid4()))
    assert new.client.get(f"{API}/account/export").json()["driver_profile"] is None


def test_first_id_login_can_be_from_the_hub(world: World, monkeypatch: pytest.MonkeyPatch) -> None:  # noqa: F811
    subject = str(uuid.uuid4())
    original = world.keycloak.handle

    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/userinfo"):
            return httpx.Response(
                200,
                json={
                    "sub": subject,
                    "name": "Kim",
                    "email": "kim@example.test",
                    "email_verified": True,
                },
            )
        return original(request)

    monkeypatch.setattr(world.keycloak, "handle", handle)
    client = world.browser()
    assert client.get(URL, headers=token(world, str(uuid.uuid4()))).status_code == 401
    profile = {"level": "easy", "language": "nb", "name": "K"}
    saved = client.post(
        URL, headers=token(world, subject), json={"version": None, "profile": profile}
    )
    assert saved.status_code == 200
    assert client.get(URL, headers=token(world, subject)).json()["profile"]["language"] == "nb"

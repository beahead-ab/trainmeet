"""Dela en modul eller en station med en person (KONTO-03, KONTO-34, KONTO-36, CAD-21): the app
that owns the thing says who owns it, and the owner, or the admin of the club that owns it, hands
out titta and redigera in ID."""

from __future__ import annotations

import uuid
from typing import Any

import httpx

from id.tests.test_api import API, World, apps, database_url, log_in, world

__all__ = ["database_url", "world"]

LINK = "https://cad.example.test/moduler/"


def says(
    world: World, method: str, path: str, app: str = "cad", body: dict[str, Any] | None = None
) -> httpx.Response:
    headers = {"Authorization": f"Bearer {world.keycloak.app_token(app)}"}
    answer: httpx.Response = world.browser().request(
        method, f"{API}/apps/resources/{path}", json=body, headers=headers
    )
    return answer


def keep(world: World, module: str, owner: str, kind: str = "person", title: str = "Kurvan") -> Any:
    answer = says(
        world,
        "PUT",
        f"module/{module}",
        body={"title": title, "owner": {"kind": kind, "id": owner}, "link": LINK + module},
    )
    assert answer.status_code == 200, answer.text
    return answer.json()


def test_the_owner_shares_a_module_and_the_app_hears_the_role_at_once(world: World) -> None:
    kim = log_in(world, "Kim Ek", "kim@example.com")
    sara = log_in(world, "Sara Holm", "sara@example.com")
    module = str(uuid.uuid4())
    page = f"{API}/resources/module/{module}"
    assert kim.client.get(page).status_code == 404, "no app has said who owns it"

    kept = keep(world, module, kim.id)
    assert kept == {
        "resource": {"kind": "module", "id": module},
        "page": f"https://id.example.test/dela/module/{module}",
    }
    assert sara.client.get(page).status_code == 404, "only the owner sees the sharing"
    assert world.browser().get(page).status_code == 401
    own = kim.client.post(
        page + "/invitations", json={"email": "kim@example.com", "role": "viewer"}
    )
    assert own.status_code == 422

    invited = kim.client.post(
        page + "/invitations", json={"email": "sara@example.com", "role": "editor"}
    )
    assert invited.status_code == 201, invited.text
    assert invited.json()["title"] == "Modulen Kurvan"
    assert world.mail.sent[-1][:2] == ("sara@example.com", "Modulen Kurvan")
    shown = kim.client.get(page).json()
    assert (shown["title"], shown["link"]) == ("Modulen Kurvan", LINK + module)
    assert [i["sent_to"] for i in shown["invitations"]] == ["s***@example.com"]
    resource = f"module:{module}"
    assert apps(world, "access", person=sara.id, resource=resource).json()["roles"] == []

    sara.client.post(f"{API}/invitations/{invited.json()['id']}/answer", json={"accept": True})
    assert apps(world, "access", person=sara.id, resource=resource).json()["roles"] == ["editor"]
    again = kim.client.post(
        page + "/invitations", json={"email": "sara@example.com", "role": "viewer"}
    )
    assert again.status_code == 409
    row = {
        "resource": {"kind": "module", "id": module},
        "title": "Modulen Kurvan",
        "owner_name": "Kim Ek",
        "link": LINK + module,
    }
    assert apps(world, "resources", person=sara.id, kind="module").json() == [
        {**row, "role": "editor"}
    ]
    assert kim.client.get(f"{API}/resources").json() == [{**row, "role": "owner"}]
    assert sara.client.get(f"{API}/resources").json() == [{**row, "role": "editor"}]
    assert apps(world, "resources", person=sara.id, kind="station").json() == []

    [grant] = kim.client.get(page).json()["grants"]
    olle = log_in(world, "Olle Berg", "olle@example.com")
    assert olle.client.delete(f"{API}/grants/{grant['id']}").status_code == 404
    assert kim.client.delete(f"{API}/grants/{grant['id']}").status_code == 200
    assert apps(world, "access", person=sara.id, resource=resource).json()["roles"] == []


def test_the_admin_shares_the_clubs_station_and_a_member_does_not(world: World) -> None:
    kim = log_in(world, "Kim Ek", "kim@example.com")
    club = kim.client.post(f"{API}/clubs", json={"name": "Västby MJK"}).json()["id"]
    invited = kim.client.post(
        f"{API}/clubs/{club}/invitations", json={"email": "sara@example.com"}
    ).json()
    sara = log_in(world, "Sara Holm", "sara@example.com")
    sara.client.post(f"{API}/invitations/{invited['id']}/answer", json={"accept": True})
    body = {"title": "Åsen", "owner": {"kind": "club", "id": club}, "link": "https://tkl.test/"}
    assert says(world, "PUT", "station/asn", "hub", body).status_code == 200

    page = f"{API}/resources/station/asn"
    assert sara.client.get(page).status_code == 403
    assert kim.client.get(page).json()["title"] == "Stationen Åsen"
    waiting = kim.client.post(
        page + "/invitations", json={"email": "olle@example.com", "role": "viewer"}
    ).json()
    assert sara.client.delete(f"{API}/invitations/{waiting['id']}").status_code == 403
    assert kim.client.delete(f"{API}/invitations/{waiting['id']}").status_code == 200
    assert [r["role"] for r in kim.client.get(f"{API}/resources").json()] == ["owner"]
    assert sara.client.get(f"{API}/resources").json() == []


def test_an_app_speaks_only_for_its_own_things(world: World) -> None:
    kim = log_in(world, "Kim Ek", "kim@example.com")
    owner = {"kind": "person", "id": kim.id}
    module = f"module/{uuid.uuid4()}"
    body = {"title": "Kurvan", "owner": owner, "link": LINK}
    assert says(world, "PUT", module, "hub", body).status_code == 403
    assert says(world, "PUT", "station/asn", "cad", body).status_code == 403
    assert says(world, "PUT", module, "catalog", body).status_code == 403
    assert says(world, "PUT", f"fleet/{kim.id}", "catalog", body).status_code == 422
    assert says(world, "PUT", module, "någon", body).status_code == 401
    assert (
        says(world, "PUT", module, body={**body, "link": "javascript:alert(1)"}).status_code == 422
    )
    stranger = {"kind": "club", "id": str(uuid.uuid4())}
    assert says(world, "PUT", module, body={**body, "owner": stranger}).status_code == 422
    assert says(world, "DELETE", module, "hub").status_code == 403


def test_the_switcher_shows_cad_and_tkl_to_owners_and_those_shared_with(world: World) -> None:
    """KONTO-38: only the apps the person has something in."""
    kim = log_in(world, "Kim Ek", "kim@example.com")

    def shown() -> list[str]:
        found: list[str] = apps(world, "switcher", person=kim.id).json()["apps"]
        return found

    assert shown() == ["catalog", "id"]
    module = str(uuid.uuid4())
    keep(world, module, kim.id)
    assert shown() == ["cad", "catalog", "id"]
    body = {"title": "Åsen", "owner": {"kind": "person", "id": kim.id}, "link": "https://tkl.test/"}
    assert says(world, "PUT", "station/asn", "hub", body).status_code == 200
    assert shown() == ["tkl", "cad", "catalog", "id"]
    assert says(world, "DELETE", f"module/{module}").json()["page"] is None
    assert shown() == ["tkl", "catalog", "id"]


def test_a_new_name_keeps_the_sharing_and_a_thing_that_is_gone_takes_it_along(world: World) -> None:
    kim = log_in(world, "Kim Ek", "kim@example.com")
    sara = log_in(world, "Sara Holm", "sara@example.com")
    module = str(uuid.uuid4())
    keep(world, module, kim.id)
    page = f"{API}/resources/module/{module}"
    sent = kim.client.post(
        page + "/invitations", json={"email": "sara@example.com", "role": "editor"}
    )
    sara.client.post(f"{API}/invitations/{sent.json()['id']}/answer", json={"accept": True})
    kim.client.post(page + "/invitations", json={"email": "olle@example.com", "role": "viewer"})

    keep(world, module, kim.id, title="Kurvan 2")  # a new name keeps the sharing
    assert [g["person"]["name"] for g in kim.client.get(page).json()["grants"]] == ["Sara Holm"]
    assert says(world, "DELETE", f"module/{module}").status_code == 200
    assert kim.client.get(page).status_code == 404
    assert sara.client.get(f"{API}/resources").json() == []
    resource = f"module:{module}"
    assert apps(world, "access", person=sara.id, resource=resource).json()["roles"] == []
    olle = log_in(world, "Olle Berg", "olle@example.com")
    assert olle.client.get(f"{API}/invitations").json() == []
    assert says(world, "DELETE", f"module/{module}").status_code == 200, "already gone is fine"


def test_what_a_person_owns_goes_with_the_account(world: World) -> None:
    """KONTO-31, ID13: no role is left on a thing whose owner is gone."""
    kim = log_in(world, "Kim Ek", "kim@example.com")
    sara = log_in(world, "Sara Holm", "sara@example.com")
    module = str(uuid.uuid4())
    keep(world, module, kim.id)
    page = f"{API}/resources/module/{module}"
    sent = kim.client.post(
        page + "/invitations", json={"email": "sara@example.com", "role": "editor"}
    )
    sara.client.post(f"{API}/invitations/{sent.json()['id']}/answer", json={"accept": True})
    gone = kim.client.post(f"{API}/account/remove", json={"confirm": True})
    assert gone.status_code == 200, gone.text
    assert sara.client.get(f"{API}/resources").json() == []
    resource = f"module:{module}"
    assert apps(world, "access", person=sara.id, resource=resource).json()["roles"] == []

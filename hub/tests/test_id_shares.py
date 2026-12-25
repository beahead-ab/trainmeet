"""Stationer som delas genom TrainMeet ID (KONTO-03, KONTO-36, TKLMOLN-05): the hub says whose
a station is, the owner shares it on ID's page, and the one who may redigera saves new versions of
the owner's station while the one who may titta only opens it."""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass, field
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from hub.app import create_app
from hub.build_info import BuildInfo
from hub.tests.test_id_login import SETTINGS as LOGIN_ONLY
from hub.tests.test_id_login import PretendId
from hub.tests.test_id_owners import ROUTE, token
from hub.tests.test_id_roles import SETTINGS
from synk.tests.test_stations import outside, package

STATION = outside()["station_id"]
KIM, SARA, OLLE = (str(uuid.uuid4()) for _ in range(3))


@dataclass
class SharedInId:
    """The shared stations in ID's API for the apps, as id/app.py answers."""

    kept: dict[str, dict[str, object]] = field(default_factory=dict)
    roles: dict[tuple[str, str], str] = field(default_factory=dict)

    def answer(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path.removeprefix("/api/id/1/apps/")
        if request.method == "PUT":
            station = path.removeprefix("resources/station/")
            self.kept[station] = json.loads(request.content)
            page = f"https://id.example.test/dela/station/{station}"
            resource = {"kind": "station", "id": station}
            return httpx.Response(200, json={"resource": resource, "page": page})
        person = request.url.params["person"]
        if path == "access":
            station = request.url.params["resource"].removeprefix("station:")
            role = self.roles.get((person, station))
            return httpx.Response(200, json={"roles": [role] if role else []})
        assert path == "resources" and request.url.params["kind"] == "station"
        rows = [
            {
                "resource": {"kind": "station", "id": station},
                "title": f"Stationen {self.kept[station]['title']}",
                "role": role,
                "owner_name": "Kim Ek",
                "link": self.kept[station]["link"],
            }
            for (who, station), role in self.roles.items()
            if who == person
        ]
        return httpx.Response(200, json=rows)


@dataclass
class PretendShares(PretendId, SharedInId):
    answering: bool = True

    def handle(self, request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/openid-connect/token"):
            return httpx.Response(200, json={"access_token": "app-token", "expires_in": 300})
        if request.url.host != "id-api":
            return super().handle(request)
        assert request.headers["authorization"] == "Bearer app-token"
        return self.answer(request) if self.answering else httpx.Response(502)


@pytest.fixture
def pretend() -> PretendShares:
    return PretendShares()


@pytest.fixture
def cloud(tmp_path: Path, pretend: PretendShares) -> TestClient:
    made = create_app(
        BuildInfo(version="0.1.0"),
        preview_db=tmp_path / "p.db",
        id_settings=SETTINGS,
        id_http=httpx.Client(transport=httpx.MockTransport(pretend.handle)),
    )
    return TestClient(made)


def save(
    cloud: TestClient, pretend: PretendId, who: str, base: int, name: str = "Åsen"
) -> httpx.Response:
    answer: httpx.Response = cloud.post(
        f"{ROUTE}/{STATION}/versions?base={base}",
        content=package(name),
        headers=token(pretend, who),
    )
    return answer


def test_the_owner_shares_on_ids_page(cloud: TestClient, pretend: PretendShares) -> None:
    assert save(cloud, pretend, KIM, 0).status_code == 201
    said = {
        "title": "Åsen",
        "owner": {"kind": "person", "id": KIM},
        "link": "https://tkl.example.test/stationer",
    }
    assert pretend.kept == {STATION: said}, "ID hears of the station when it is saved"
    assert save(cloud, pretend, KIM, 1, "Åsen C").status_code == 201
    assert pretend.kept[STATION]["title"] == "Åsen C"

    pretend.kept.clear()
    shared = cloud.post(f"{ROUTE}/{STATION}/share", headers=token(pretend, KIM))
    assert shared.status_code == 200, shared.text
    assert shared.json() == {"page": f"https://id.example.test/dela/station/{STATION}"}
    assert STATION in pretend.kept, "the page Dela says it again"

    assert cloud.post(f"{ROUTE}/{STATION}/share").status_code == 401
    refused = cloud.post(f"{ROUTE}/{STATION}/share", headers=token(pretend, SARA))
    assert refused.status_code == 403
    pretend.roles[SARA, STATION] = "editor"
    refused = cloud.post(f"{ROUTE}/{STATION}/share", headers=token(pretend, SARA))
    assert refused.json()["detail"] == "Bara ägaren delar stationen."
    missing = cloud.post(f"{ROUTE}/annan/share", headers=token(pretend, KIM))
    assert missing.status_code == 404


def test_redigera_saves_the_owners_next_version(cloud: TestClient, pretend: PretendShares) -> None:
    save(cloud, pretend, KIM, 0)
    assert save(cloud, pretend, SARA, 1).status_code == 403
    pretend.roles[SARA, STATION] = "editor"
    [listed] = cloud.get(ROUTE, headers=token(pretend, SARA)).json()["shared"]
    assert (listed["owner_name"], listed["may_edit"]) == ("Kim Ek", True)
    assert (listed["station"]["station_id"], listed["station"]["version"]) == (STATION, 1)

    assert save(cloud, pretend, SARA, 1, "Åsen C").status_code == 201
    assert pretend.kept[STATION]["owner"] == {"kind": "person", "id": KIM}, "still the owner's"
    behind = save(cloud, pretend, KIM, 1)
    assert behind.status_code == 409 and behind.headers["TrainMeet-Latest"] == "2"
    mine = cloud.get(ROUTE, headers=token(pretend, KIM)).json()
    assert [(s["name"], s["version"]) for s in mine["stations"]] == [("Åsen C", 2)]
    assert mine["shared"] == []
    assert cloud.get(ROUTE, headers=token(pretend, SARA)).json()["stations"] == []


def test_titta_opens_and_never_saves(cloud: TestClient, pretend: PretendShares) -> None:
    save(cloud, pretend, KIM, 0)
    pretend.roles[OLLE, STATION] = "viewer"
    who = token(pretend, OLLE)
    assert cloud.get(ROUTE, headers=who).json()["shared"][0]["may_edit"] is False
    versions = cloud.get(f"{ROUTE}/{STATION}/versions", headers=who).json()["versions"]
    assert [v["version"] for v in versions] == [1]
    assert cloud.get(f"{ROUTE}/{STATION}/versions/1", headers=who).content == package()
    refused = save(cloud, pretend, OLLE, 1)
    assert refused.status_code == 403
    assert refused.json()["detail"] == (
        "Stationen är delad med dig för att titta. Be ägaren om att få ändra i den."
    )
    del pretend.roles[OLLE, STATION]
    assert cloud.get(f"{ROUTE}/{STATION}/versions/1", headers=who).status_code == 403
    assert cloud.get(ROUTE, headers=who).json() == {"stations": [], "shared": []}


def test_without_ids_answer_the_owners_own_work_goes_on(
    cloud: TestClient, pretend: PretendShares
) -> None:
    pretend.roles[SARA, STATION] = "editor"
    pretend.answering = False
    assert save(cloud, pretend, KIM, 0).status_code == 201
    mine = cloud.get(ROUTE, headers=token(pretend, KIM)).json()
    assert len(mine["stations"]) == 1 and mine["shared"] is None
    assert cloud.post(f"{ROUTE}/{STATION}/share", headers=token(pretend, KIM)).status_code == 503
    assert save(cloud, pretend, SARA, 1).status_code == 503


def test_a_hub_with_only_the_login_shares_nothing(tmp_path: Path, pretend: PretendShares) -> None:
    made = create_app(
        BuildInfo(version="0.1.0"),
        preview_db=tmp_path / "p.db",
        id_settings=LOGIN_ONLY,
        id_http=httpx.Client(transport=httpx.MockTransport(pretend.handle)),
    )
    cloud = TestClient(made)
    save(cloud, pretend, KIM, 0)
    assert cloud.get(ROUTE, headers=token(pretend, KIM)).json()["shared"] == []
    assert cloud.post(f"{ROUTE}/{STATION}/share", headers=token(pretend, KIM)).status_code == 503
    assert save(cloud, pretend, SARA, 1).status_code == 403

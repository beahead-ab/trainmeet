"""TKL i molnet (#88): the station belongs to the account in TrainMeet ID, is opened from Hubbens
Synk, and connects to the meet through the cloud hub's relay (TKL5, TKLMOLN-01–TKLMOLN-11).

TKL in the cloud, the cloud hub, a pretend Pi and a pretend ID run in one process. TKL logs in
as the public client tkl; the hub takes the owner from TKL's token, and the meets the person may
join from ID's API (#78 del b). A made-up station; nothing here names a real one (RS13).
"""

from __future__ import annotations

import sqlite3
import uuid
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

import httpx
import pytest
from fastapi.testclient import TestClient

from contracts import station
from contracts.station_model import StationModel
from contracts.sync import StationPackage
from contracts.tkl import (
    RouteKind,
    TklCloudStations,
    TklConnection,
    TklIdState,
    TklMeets,
    TklMode,
    TklSaved,
    TklState,
    TklStationCard,
    TklTrackPlan,
)
from hub import id_login as hub_id
from hub.app import create_app as create_hub
from hub.build_info import BuildInfo
from hub.tests.test_id_shares import SharedInId
from hub.tests.test_planering import API as PLANERING
from hub.tests.test_planering import DRIFT, MEET, PIN, publish_draft, upload
from hub.tests.test_relay import relaying
from hub.tests.test_synk import follower, link, wire
from hub.tests.test_tmbox_web import started
from tests.test_tkl_id import CLOUD, INTERNAL, ISSUER, PretendId
from tkl import moln, track_plan
from tkl.app import create_app as create_tkl
from tkl.id_login import TklIdSettings
from tkl.tests.niva3 import level_3
from tkl.tests.ritning import drawing

TKL_API = "/api/tkl/1"
REFERENCES = Path(__file__).resolve().parents[1] / "tkl" / "referens"
TKL = "https://tkl.example.test"
ID_API = "http://id-api:8080"
OUR_MEET = uuid.uuid4()
NOT_OURS = uuid.uuid4()


@dataclass
class PretendIdWithApi(PretendId):
    """ID for TKL, the public client, and for the hub: its own token and the meets of the
    person's clubs (ID10). Each login names the person a test chooses."""

    names: dict[str, str] = field(default_factory=dict)
    shares: SharedInId = field(default_factory=SharedInId)

    def handle(self, request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/token") and b"client_credentials" in request.content:
            return httpx.Response(200, json={"access_token": "app-token", "expires_in": 300})
        if request.url.host == "id-api":
            assert request.headers["authorization"] == "Bearer app-token"
            if request.url.path == "/api/id/1/apps/meets":
                person = request.url.params["person"]
                return httpx.Response(200, json=[self.meet(person)])
            return self.shares.answer(request)
        return super().handle(request)

    def meet(self, person: str) -> dict[str, Any]:
        """The person's club has one meet; the other meet in the hub is another club's."""
        return {
            "id": str(OUR_MEET),
            "club": str(uuid.UUID(int=1)),
            "club_name": "Exempelby MJK",
            "name": "Höstträffen",
            "starts_on": "2026-11-20",
            "ends_on": "2026-11-22",
            "roles": [],
            "club_admin": False,
        }

    def token(self) -> str:
        """TKL's access token for the person logged in now, as the hub sees it."""
        return self.sign({"azp": "tkl"})


@pytest.fixture
def pretend() -> PretendIdWithApi:
    return PretendIdWithApi()


@pytest.fixture
def cloud(tmp_path: Path, pretend: PretendIdWithApi) -> TestClient:
    """The cloud hub with TrainMeet ID and ID's API, and the meet planned there from ID's meet,
    published as version 1."""
    settings = hub_id.IdSettings(
        issuer=ISSUER,
        secret="hemlighet",
        public_url=CLOUD,
        internal=INTERNAL,
        client="hub",
        api=ID_API,
    )
    made = create_hub(
        BuildInfo(version="0.1.0"),
        preview_db=tmp_path / "moln" / "p.db",
        id_settings=settings,
        id_http=httpx.Client(transport=httpx.MockTransport(pretend.handle)),
    )
    client = TestClient(made)
    assert client.post("/api/hub/setup", json={"name": "Molnet", "pin": PIN}).status_code == 201
    created = client.post(
        PLANERING + "/meets",
        json={
            "name": "Värnamo Moduldagar",
            "first_date": "2026-10-30",
            "last_date": "2026-11-01",
            "id_meet": str(OUR_MEET),
        },
    )
    assert created.status_code == 201, created.text
    preview = upload(client).json()
    source = preview["source"]["id"]
    assert (
        client.post(
            f"{PLANERING}/meets/{MEET}/sources/{source}/apply", json=preview["review"]
        ).status_code
        == 200
    )
    assert publish_draft(client).status_code == 201
    return client


def internet(cloud: TestClient, pretend: PretendIdWithApi) -> httpx.Client:
    """What TKL in the cloud reaches: ID, and the cloud hub under its public address."""

    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.host in ("id.example.test", "id"):
            return pretend.handle(request)
        assert request.url.host == "moln.example.test", f"TKL reached {request.url.host}"
        answer = cloud.request(
            request.method,
            request.url.raw_path.decode(),
            headers={k: v for k, v in request.headers.items() if k.lower() != "host"},
            content=request.content,
        )
        return httpx.Response(answer.status_code, headers=answer.headers, content=answer.content)

    return httpx.Client(transport=httpx.MockTransport(handle))


@pytest.fixture
def made(tmp_path: Path, cloud: TestClient, pretend: PretendIdWithApi) -> Any:
    settings = TklIdSettings(issuer=ISSUER, internal=INTERNAL, public_url=TKL, cloud=CLOUD)
    return create_tkl(
        tmp_path / "tkl",
        mode=TklMode.CLOUD,
        over_internet=[CLOUD],
        http=lambda: internet(cloud, pretend),
        discover=lambda: [],
        id_settings=settings,
    )


def browser(made: Any) -> TestClient:
    return TestClient(made, base_url=TKL, follow_redirects=False)


@pytest.fixture
def tkl(made: Any) -> TestClient:
    return browser(made)


def log_in(tkl: TestClient, pretend: PretendIdWithApi, person: str | None = None) -> None:
    """Logga in med TrainMeet ID: TKL's own link, ID, and back. No station or PIN first."""
    if person is not None:
        pretend.subject = person
    sent = tkl.get(TKL_API + "/id/login")
    assert sent.status_code == 303, sent.text
    query = {k: v[0] for k, v in parse_qs(urlparse(sent.headers["location"]).query).items()}
    pretend.challenge, pretend.nonce = query["code_challenge"], query["nonce"]
    back = tkl.get(TKL_API + "/id/callback", params={"code": "kod", "state": query["state"]})
    assert (back.status_code, back.headers["location"]) == (303, "/")


def state_of(tkl: TestClient) -> TklState:
    return TklState.model_validate(tkl.get(TKL_API + "/state").json())


def stations_of(tkl: TestClient) -> TklCloudStations:
    answer = tkl.get(TKL_API + "/konto/stationer")
    assert answer.status_code == 200, answer.text
    return TklCloudStations.model_validate(answer.json())


def new_station(tkl: TestClient, name: str = "Exempelby", station_id: str = "exb") -> TklState:
    made = tkl.post(TKL_API + "/konto/stationer", json={"name": name, "station_id": station_id})
    assert made.status_code == 201, made.text
    return TklState.model_validate(made.json())


def open_station(tkl: TestClient, station_id: str = "exb") -> TklState:
    opened = tkl.post(f"{TKL_API}/konto/stationer/{station_id}/oppna")
    assert opened.status_code == 200, opened.text
    return TklState.model_validate(opened.json())


def save(tkl: TestClient, on_top: int | None = None) -> TklSaved:
    body = {} if on_top is None else {"on_top": on_top}
    answer = tkl.post(TKL_API + "/id/save", json=body)
    assert answer.status_code == 200, answer.text
    return TklSaved.model_validate(answer.json())


def a_track_more(tkl: TestClient, label: str = "Spår 3") -> None:
    """An edit in Studio: one more track in the list."""
    draft = tkl.get(TKL_API + "/studio").json()["draft"]
    draft["tracks"].append({"id": str(len(draft["tracks"]) + 1), "label": label})
    assert tkl.put(TKL_API + "/studio", json=draft).status_code == 200


def in_synk(cloud: TestClient, pretend: PretendIdWithApi, station_id: str = "exb") -> list[int]:
    listed = cloud.get(
        f"/api/sync/1/stations/{station_id}/versions",
        headers={"Authorization": "Bearer " + pretend.token()},
    )
    assert listed.status_code == 200, listed.text
    return [v["version"] for v in listed.json()["versions"]]


def package_in_synk(
    cloud: TestClient, pretend: PretendIdWithApi, version: int, station_id: str = "exb"
) -> StationPackage:
    found = cloud.get(
        f"/api/sync/1/stations/{station_id}/versions/{version}",
        headers={"Authorization": "Bearer " + pretend.token()},
    )
    assert found.status_code == 200, found.text
    return StationPackage.model_validate(found.json())


# --- The station belongs to the account (TKL5, TKLMOLN-01, -02, -05, -07, -10) --------------


def test_tkl_in_the_cloud_starts_with_the_login_and_no_first_start(
    tkl: TestClient, pretend: PretendIdWithApi
) -> None:
    """TKLMOLN-01, TKLMOLN-10: one login for everything, instead of the browser-bound first
    start and its PIN."""
    before = state_of(tkl)
    assert (before.mode, before.login, before.account, before.set_up) == (
        "cloud",
        True,
        None,
        False,
    )
    first = tkl.post(
        TKL_API + "/setup", json={"name": "Exempelby", "station_id": "exb", "pin": "4711"}
    )
    assert first.status_code == 409 and "Dina stationer" in first.json()["detail"]
    assert tkl.get(TKL_API + "/konto/stationer").status_code == 401
    log_in(tkl, pretend)
    after = state_of(tkl)
    assert after.account is not None and after.account.person == "Tomas Ek"
    assert (after.set_up, after.unlocked) == (False, False), "no station is open yet"
    assert stations_of(tkl).stations == []
    # A login another site starts never begins here.
    elsewhere = tkl.get(TKL_API + "/id/login", headers={"Sec-Fetch-Site": "cross-site"})
    assert (elsewhere.status_code, elsewhere.headers["location"]) == (303, "/")


def test_a_new_station_is_saved_in_synk_at_once_and_opened(
    tkl: TestClient, cloud: TestClient, pretend: PretendIdWithApi
) -> None:
    log_in(tkl, pretend)
    opened = new_station(tkl)
    assert opened.station is not None and opened.station.station_id == "exb"
    assert opened.unlocked and opened.account is not None
    assert (opened.account.base, opened.account.changed) == (1, False)
    # Nothing lives only in TKL: version 1 is the owner's in Synk (TKLMOLN-05).
    assert in_synk(cloud, pretend) == [1]
    assert package_in_synk(cloud, pretend, 1).outside.name == "Exempelby"
    [listed] = stations_of(tkl).stations
    assert (listed.station_id, listed.name, listed.version) == ("exb", "Exempelby", 1)
    assert stations_of(tkl).open == "exb"
    # The same short name again is the station the account already has.
    again = tkl.post(TKL_API + "/konto/stationer", json={"name": "Exempelby", "station_id": "exb"})
    assert again.status_code == 409 and "Dina stationer" in again.json()["detail"]
    # The cloud has no PIN: the login opens TKL.
    assert tkl.post(TKL_API + "/unlock", json={"pin": "4711"}).status_code == 409
    assert tkl.post(TKL_API + "/pin", json={"old": "4711", "new": "1234"}).status_code == 409


def test_dina_stationer_lists_the_account_s_packages_and_not_others(
    made: Any, cloud: TestClient, pretend: PretendIdWithApi
) -> None:
    mine, theirs = browser(made), browser(made)
    me, someone = str(uuid.uuid4()), str(uuid.uuid4())
    log_in(mine, pretend, me)
    new_station(mine, "Exempelby", "exb")
    new_station(mine, "Västby", "vby")
    log_in(theirs, pretend, someone)
    new_station(theirs, "Östby", "oby")
    assert sorted(s.station_id for s in stations_of(theirs).stations) == ["oby"]
    pretend.subject = me
    assert sorted(s.station_id for s in stations_of(mine).stations) == ["exb", "vby"]
    # Someone else's station is never opened, nor its short name taken.
    taken = theirs.post(TKL_API + "/konto/stationer", json={"name": "X", "station_id": "exb"})
    assert taken.status_code == 409 and "någon annans" in taken.json()["detail"]
    assert theirs.post(TKL_API + "/konto/stationer/exb/oppna").status_code == 403
    # The hub lists only with TKL's token from ID, and only the person's own (SYNK-30).
    assert cloud.get("/api/sync/1/stations").status_code == 401
    assert cloud.get("/api/sync/1/relay/meets").status_code == 401
    pretend.subject = someone
    listed = cloud.get(
        "/api/sync/1/stations", headers={"Authorization": "Bearer " + pretend.token()}
    ).json()
    assert [s["station_id"] for s in listed["stations"]] == ["oby"]


def test_the_owner_shares_a_station_and_the_other_opens_it(
    made: Any, cloud: TestClient, pretend: PretendIdWithApi
) -> None:
    """KONTO-36, TKLMOLN-05: the owner goes to ID's page; titta opens, redigera also saves."""
    mine, theirs = browser(made), browser(made)
    me, someone = str(uuid.uuid4()), str(uuid.uuid4())
    log_in(mine, pretend, me)
    new_station(mine, "Exempelby", "exb")
    listed = stations_of(mine)
    assert [(s.owner, s.may_edit) for s in listed.stations] == [(None, True)]
    assert listed.shared_unknown is False
    page = mine.post(TKL_API + "/konto/stationer/exb/dela")
    assert page.status_code == 200, page.text
    assert page.json() == {"page": "https://id.example.test/dela/station/exb"}

    log_in(theirs, pretend, someone)
    assert stations_of(theirs).stations == []
    refused = theirs.post(TKL_API + "/konto/stationer/exb/dela")
    assert (refused.status_code, refused.json()["detail"]) == (403, "Bara ägaren delar stationen.")
    pretend.shares.roles[someone, "exb"] = "viewer"
    [shared] = stations_of(theirs).stations
    assert (shared.station_id, shared.owner, shared.may_edit) == ("exb", "Kim Ek", False)
    assert theirs.get(TKL_API + "/konto/stationer/exb/kort?version=1").status_code == 200
    assert open_station(theirs).station is not None
    a_track_more(theirs)
    said = theirs.post(TKL_API + "/id/save", json={})
    assert said.status_code == 403 and "delad med dig för att titta" in said.json()["detail"]
    pretend.shares.roles[someone, "exb"] = "editor"
    assert save(theirs).version == 2
    pretend.subject = me
    assert [s.version for s in stations_of(mine).stations] == [2]


def test_station_cards_show_one_saved_version_without_opening_it(
    tkl: TestClient,
    pretend: PretendIdWithApi,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    card = TKL_API + "/konto/stationer/exb/kort"
    assert tkl.get(card, params={"version": 1}).status_code == 401
    log_in(tkl, pretend)
    new_station(tkl)
    ref = next(r for r in track_plan.references() if r.level == 1)
    assert tkl.post(f"{TKL_API}/referens/{ref.id}/use").status_code == 200
    assert save(tkl).version == 2
    new_station(tkl, "Österby", "oby")
    a_track_more(tkl)
    before = state_of(tkl)
    assert before.account is not None and before.account.changed
    calls: list[str] = []
    original = moln.Synk._call

    def counted(self: moln.Synk, method: str, path: str, **kwargs: Any) -> httpx.Response:
        calls.append(path)
        return original(self, method, path, **kwargs)

    monkeypatch.setattr(moln.Synk, "_call", counted)
    assert stations_of(tkl).open == "oby"
    assert calls == [moln.STATIONS], "listing alone does not look up any packages"
    assert tkl.get(card).status_code == 422
    assert tkl.get(card, params={"version": 0}).status_code == 422
    assert tkl.get(card, params={"version": 2**64}).status_code == 422
    first = tkl.get(card, params={"version": 1})
    assert first.status_code == 200 and first.headers["cache-control"] == "no-store"
    old = TklStationCard.model_validate(first.json())
    assert old.instance == before.account.instance
    assert (old.level, old.tracks, old.exits, old.lines) == (0, 2, 2, [])
    second = tkl.get(card, params={"version": 2})
    assert second.status_code == 200
    seen = TklStationCard.model_validate(second.json())
    assert (seen.station_id, seen.version, seen.level) == ("exb", 2, 1)
    assert seen.lines and seen.switches > 0
    assert calls[1:] == [f"{moln.STATIONS}/exb/versions/{v}" for v in (1, 2)]
    assert state_of(tkl) == before
    open_path = TKL_API + "/konto/stationer/exb/oppna"
    review = copy_header(tkl)
    stale = tkl.post(open_path, params={"version": 1}, headers=review)
    assert stale.status_code == 412 and "version 2" in stale.text
    assert state_of(tkl) == before, "the owner has not chosen version 2"
    assert tkl.post(open_path, params={"version": 2}, headers=review).status_code == 200
    assert stations_of(tkl).open == "exb"
    assert tkl.post(TKL_API + "/lock").status_code == 200
    assert tkl.get(card, params={"version": 2}).status_code == 401


def test_an_unreadable_plan_does_not_appear_as_an_empty_station_card(
    tkl: TestClient, pretend: PretendIdWithApi, cloud: TestClient
) -> None:
    log_in(tkl, pretend)
    new_station(tkl)
    before = state_of(tkl)
    package = package_in_synk(cloud, pretend, 1)
    package.inside["station_model"] = {"level": 1, "private": "okänd ritning"}
    saved = cloud.post(
        "/api/sync/1/stations/exb/versions?base=1",
        content=package.model_dump_json(),
        headers={"Authorization": "Bearer " + pretend.token()},
    )
    assert saved.status_code == 201
    url = TKL_API + "/konto/stationer/exb/kort"
    response = tkl.get(url, params={"version": 2})
    assert response.status_code == 502 and "okänd ritning" not in response.text
    assert tkl.get(url, params={"version": 1}).status_code == 200
    assert state_of(tkl) == before


def test_a_large_station_card_shows_the_count_without_the_inside(
    tkl: TestClient, pretend: PretendIdWithApi, cloud: TestClient
) -> None:
    log_in(tkl, pretend)
    new_station(tkl)
    largest = max(
        (m for ref in track_plan.references() if (m := track_plan.reference(ref.id))),
        key=lambda m: len(m.switches),
    )
    outside = package_in_synk(cloud, pretend, 1).outside
    model = level_3(largest).model_copy(update={"station_id": "exb", "name": outside.name})
    package = StationPackage(
        station_id="exb",
        outside=outside,
        inside={"station_model": model.model_dump(mode="json"), "private": "egen uppgift"},
    )
    saved = cloud.post(
        "/api/sync/1/stations/exb/versions?base=1",
        content=package.model_dump_json(),
        headers={"Authorization": "Bearer " + pretend.token()},
    )
    assert saved.status_code == 201
    url = TKL_API + "/konto/stationer/exb/kort?version=2"
    data = tkl.get(url)
    assert data.status_code == 200
    card = TklStationCard.model_validate(data.json())
    assert (card.level, card.switches, card.lines) == (3, len(model.switches), [])
    assert "address" not in data.text and "egen uppgift" not in data.text
    log_in(tkl, pretend, str(uuid.uuid4()))
    assert tkl.get(url).status_code == 403


def test_a_slow_card_is_set_aside_when_the_open_station_changes(
    tkl: TestClient, pretend: PretendIdWithApi, monkeypatch: pytest.MonkeyPatch
) -> None:
    log_in(tkl, pretend)
    new_station(tkl)
    original = moln.Synk.package

    def delayed(self: moln.Synk, station_id: str, number: int) -> StationPackage:
        version = original(self, station_id, number)
        new_station(tkl, "Österby", "oby")
        return version

    monkeypatch.setattr(moln.Synk, "package", delayed)
    result = tkl.get(TKL_API + "/konto/stationer/exb/kort?version=1")
    assert result.status_code == 412 and set(result.json()) == {"detail"}
    assert stations_of(tkl).open == "oby"


def test_open_edit_and_save_gives_a_new_version(
    tkl: TestClient, cloud: TestClient, pretend: PretendIdWithApi
) -> None:
    """TKLMOLN-02: open one's station from Synk, change it, and Spara i molnet writes the next
    version. The model goes in the inside, and comes back when the station is opened again."""
    log_in(tkl, pretend)
    new_station(tkl)
    a_track_more(tkl)
    assert state_of(tkl).account.changed is True  # type: ignore[union-attr]
    # Ny version av utsidan in Studio is the working copy's own: still not saved in the cloud.
    assert tkl.post(TKL_API + "/studio/version").status_code == 200
    assert state_of(tkl).account.changed is True  # type: ignore[union-attr]
    assert save(tkl).version == 2
    assert state_of(tkl).account.changed is False  # type: ignore[union-attr]
    assert [t.label for t in package_in_synk(cloud, pretend, 2).outside.tracks][-1] == "Spår 3"
    # Level 1–2: a reference station as one's own, its model saved in the inside.
    reference = tkl.get(TKL_API + "/referens").json()[0]["id"]
    assert tkl.post(f"{TKL_API}/referens/{reference}/use").status_code == 200
    assert save(tkl).version == 3
    inside = package_in_synk(cloud, pretend, 3).inside
    assert inside["station_model"]["station_id"] == "exb"  # type: ignore[index]
    # Opened again, in a new browser: the latest version, outside and inside.
    other = browser(tkl.app)
    log_in(other, pretend)
    opened = open_station(other)
    assert opened.station is not None and opened.station.level >= 1
    assert opened.account is not None and (opened.account.base, opened.account.changed) == (
        3,
        False,
    )
    model = other.get(TKL_API + "/studio/model")
    assert model.status_code == 200 and model.json()["summary"]["station_id"] == "exb"


def test_a_save_on_an_old_version_gives_409_and_the_choice(
    made: Any, cloud: TestClient, pretend: PretendIdWithApi
) -> None:
    """TKLMOLN-09, H71: the same station open on two devices. The version rule protects it: the
    second save is refused, and the owner chooses Läs in den nya or Spara ändå ovanpå."""
    laptop, tablet = browser(made), browser(made)
    log_in(laptop, pretend)
    new_station(laptop)
    log_in(tablet, pretend)
    open_station(tablet)
    a_track_more(laptop, "Spår 3 från datorn")
    assert save(laptop).version == 2
    a_track_more(tablet, "Spår 3 från plattan")
    told = save(tablet)
    assert (told.version, told.behind) == (None, 2)
    assert "Läs in den nya" in (told.message or "") and "spara ändå ovanpå" in (told.message or "")
    assert in_synk(cloud, pretend) == [1, 2], "nothing was written over"
    assert state_of(tablet).account.changed is True, "the refused change is still not saved"  # type: ignore[union-attr]
    # Saving again without choosing is still refused: the choice is the owner's.
    assert save(tablet).behind == 2
    # Läs in den nya: the tablet gets version 2, and its own change is gone.
    read = open_station(tablet)
    assert read.account is not None and (read.account.base, read.account.changed) == (2, False)
    labels = [t["label"] for t in tablet.get(TKL_API + "/studio").json()["draft"]["tracks"]]
    assert labels[-1] == "Spår 3 från datorn"
    # Spara ändå ovanpå: the laptop's next change, on top of a newer one it chose to overwrite.
    a_track_more(tablet, "Spår 4 från plattan")
    assert save(tablet).version == 3
    a_track_more(laptop, "Spår 4 från datorn")
    behind = save(laptop)
    assert behind.behind == 3
    assert save(laptop, on_top=behind.behind).version == 4
    assert in_synk(cloud, pretend) == [1, 2, 3, 4]


def copy_header(tkl: TestClient) -> dict[str, str]:
    account = state_of(tkl).account
    assert account is not None and account.revision
    return {"X-TrainMeet-Copy": account.revision}


def test_the_cloud_package_leaves_a_drawing_in_the_working_copy(
    tkl: TestClient, pretend: PretendIdWithApi, cloud: TestClient
) -> None:
    log_in(tkl, pretend)
    before = new_station(tkl)
    old = copy_header(tkl)
    rita = TKL_API + "/studio/rita"
    draft = tkl.put(rita, content=drawing().model_dump_json())
    assert draft.status_code == 200 and draft.json()["state"] == "draft"
    reviewed = copy_header(tkl)
    assert old != reviewed
    read = TKL_API + "/konto/stationer/exb/oppna"
    assert tkl.post(read, headers=old).status_code == 412
    assert tkl.post(read).status_code == 412, "older client has not seen the draft"
    assert tkl.post(TKL_API + "/id/save", headers=old, json={}).status_code == 412
    assert tkl.post(TKL_API + "/id/logout", headers=old).status_code == 412
    assert in_synk(cloud, pretend) == [1]
    result = tkl.post(TKL_API + "/id/save", headers=reviewed, json={})
    assert result.status_code == 200 and result.json()["version"] == 2
    account = state_of(tkl).account
    assert account is not None and before.account is not None
    assert account.drawing_draft and not account.parts_draft and not account.changed
    assert account.instance == before.account.instance
    assert account.revision == result.json()["revision"]
    details = TklIdState.model_validate(tkl.get(TKL_API + "/id").json())
    assert details.bound and not details.changed and details.saved == 2 and details.local == 1
    assert tkl.get(rita).json()["state"] == "draft"
    assert package_in_synk(cloud, pretend, 2).inside == {}
    assert tkl.post(read, headers=reviewed).status_code == 412, "version has changed"
    assert tkl.post(read, headers=copy_header(tkl)).status_code == 200
    after = state_of(tkl).account
    assert after is not None and after.instance != account.instance
    assert not after.drawing_draft and after.base == 2


def test_a_draft_in_dela_stays_here_until_a_reviewed_switch_to_remote(
    tkl: TestClient, pretend: PretendIdWithApi
) -> None:
    log_in(tkl, pretend)
    new_station(tkl)
    reference = tkl.get(TKL_API + "/referens").json()[0]["id"]
    assert tkl.post(f"{TKL_API}/referens/{reference}/use").status_code == 200
    old = copy_header(tkl)
    parts = TKL_API + "/studio/dela"
    draft = tkl.put(parts, json={"parts": []})
    assert draft.status_code == 200 and draft.json()["state"] == "draft"
    assert save(tkl).version == 2
    account = state_of(tkl).account
    assert account is not None and account.parts_draft and not account.changed
    remote = TKL_API + "/fjarr/setup"
    setup = {"name": "Fjärr Väster", "area": None, "places": ["vby", "exb"]}
    assert tkl.post(remote, json=setup, headers=old).status_code == 412
    assert tkl.post(remote, json=setup).status_code == 412
    assert tkl.get(parts).json()["state"] == "draft"
    response = tkl.post(remote, json=setup, headers=copy_header(tkl))
    assert response.status_code == 201
    assert response.json()["remote"]["name"] == "Fjärr Väster"
    assert not response.json()["account"]["parts_draft"]


@pytest.mark.parametrize("other", ["oby", "exb"])
def test_a_late_save_cannot_mark_another_copy_as_saved(
    tkl: TestClient,
    pretend: PretendIdWithApi,
    cloud: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    other: str,
) -> None:
    log_in(tkl, pretend)
    new_station(tkl, "Österby", "oby")
    new_station(tkl)
    a_track_more(tkl)
    original = moln.Synk.save

    def late(self: moln.Synk, package: StationPackage, base: int) -> int:
        version = original(self, package, base)
        open_station(tkl, other)
        return version

    monkeypatch.setattr(moln.Synk, "save", late)
    receipt = tkl.post(TKL_API + "/id/save", json={})
    assert receipt.status_code == 412 and "sparades i Synk" in receipt.text
    now = state_of(tkl)
    assert now.station is not None and now.station.station_id == other
    assert now.account is not None and not now.account.changed
    assert now.account.base == (1 if other == "oby" else 2)
    assert in_synk(cloud, pretend, "oby") == [1] and in_synk(cloud, pretend) == [1, 2]


def test_an_edit_while_saving_is_not_in_the_receipt(
    tkl: TestClient,
    pretend: PretendIdWithApi,
    cloud: TestClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log_in(tkl, pretend)
    new_station(tkl)
    a_track_more(tkl)
    original = moln.Synk.save

    def late(self: moln.Synk, package: StationPackage, base: int) -> int:
        a_track_more(tkl, "Spår 4")
        return original(self, package, base)

    monkeypatch.setattr(moln.Synk, "save", late)
    saved = save(tkl)
    account = state_of(tkl).account
    assert account is not None and account.base == 2 and account.changed
    assert len(package_in_synk(cloud, pretend, 2).outside.tracks) == 3
    assert len(tkl.get(TKL_API + "/studio").json()["draft"]["tracks"]) == 4
    assert account.revision == saved.revision


@pytest.mark.parametrize("create", [False, True])
def test_an_edit_while_opening_keeps_the_current_station(
    tkl: TestClient,
    pretend: PretendIdWithApi,
    cloud: TestClient,
    monkeypatch: pytest.MonkeyPatch,
    create: bool,
) -> None:
    log_in(tkl, pretend)
    if not create:
        new_station(tkl, "Österby", "oby")
    new_station(tkl)
    stations = TKL_API + "/konto/stationer"
    if create:
        original = moln.Synk.save

        def saving(self: moln.Synk, package: StationPackage, base: int) -> int:
            a_track_more(tkl)
            return original(self, package, base)

        monkeypatch.setattr(moln.Synk, "save", saving)
        result = tkl.post(stations, json={"name": "Österby", "station_id": "oby"})
        assert "skapades i Synk" in result.text
    else:
        latest = moln.Synk.latest

        def opening(self: moln.Synk, station_id: str) -> tuple[int, StationPackage]:
            a_track_more(tkl)
            return latest(self, station_id)

        monkeypatch.setattr(moln.Synk, "latest", opening)
        result = tkl.post(stations + "/oby/oppna", headers=copy_header(tkl))
    assert result.status_code == 412 and "Granska" in result.text
    assert in_synk(cloud, pretend, "oby") == [1]
    now = state_of(tkl)
    assert now.station is not None and now.station.station_id == "exb"
    assert now.account is not None and now.account.changed and now.account.base == 1
    assert len(tkl.get(TKL_API + "/studio").json()["draft"]["tracks"]) == 3


@pytest.mark.parametrize("leave", ["logout", "lock", "edit"])
def test_a_late_conflict_does_not_offer_to_overwrite_a_different_copy(
    tkl: TestClient, pretend: PretendIdWithApi, monkeypatch: pytest.MonkeyPatch, leave: str
) -> None:
    log_in(tkl, pretend)
    new_station(tkl)

    def refusal(self: moln.Synk, package: StationPackage, base: int) -> int:
        if leave == "logout":
            assert tkl.post(TKL_API + "/id/logout", headers=copy_header(tkl)).status_code == 200
        elif leave == "lock":
            assert tkl.post(TKL_API + "/lock").status_code == 200
        else:
            a_track_more(tkl)
        raise moln.Behind(2, "Ny version")

    monkeypatch.setattr(moln.Synk, "save", refusal)
    result = tkl.post(TKL_API + "/id/save", json={}, headers=copy_header(tkl))
    assert result.status_code == (401 if leave == "lock" else 412)
    assert "behind" not in result.json()


@pytest.mark.parametrize("reply", [401, 403, 503])
def test_only_a_refused_login_locks_the_open_copy_and_keeps_the_draft(
    tkl: TestClient,
    cloud: TestClient,
    pretend: PretendIdWithApi,
    monkeypatch: pytest.MonkeyPatch,
    reply: int,
) -> None:
    """KONTO-31: a login refused by Synk must not leave the working copy open.
    A refused share or an interruption does not say the person is logged out."""
    log_in(tkl, pretend)
    new_station(tkl)
    a_track_more(tkl, "Osparat spår")
    with monkeypatch.context() as refusal:
        refusal.setattr(cloud, "request", lambda *a, **kw: httpx.Response(reply))
        listed = tkl.get(TKL_API + "/konto/stationer")
    assert listed.status_code == (502 if reply == 503 else reply)
    if reply == 401:
        assert state_of(tkl).locked
        assert tkl.get(TKL_API + "/studio").status_code == 401
        log_in(tkl, pretend)
    assert state_of(tkl).unlocked
    assert tkl.get(TKL_API + "/studio").json()["draft"]["tracks"][-1]["label"] == "Osparat spår"


def test_an_old_refusal_does_not_lock_the_next_person_in_the_same_browser(
    tkl: TestClient,
    cloud: TestClient,
    pretend: PretendIdWithApi,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    log_in(tkl, pretend)
    new_station(tkl)
    original = cloud.request

    def late(*args: Any, **kwargs: Any) -> httpx.Response:
        monkeypatch.setattr(cloud, "request", original)
        log_in(tkl, pretend, str(uuid4()))
        new_station(tkl, "Övningsby", "ovb")
        return httpx.Response(401)

    monkeypatch.setattr(cloud, "request", late)
    assert tkl.get(TKL_API + "/konto/stationer").status_code == 401
    assert state_of(tkl).unlocked
    assert tkl.get(TKL_API + "/studio").json()["draft"]["station_id"] == "ovb"


def test_two_sessions_on_the_same_station_each_have_a_working_copy(
    made: Any, pretend: PretendIdWithApi
) -> None:
    """The working copy is the session's own: an edit on one device is not on the other until
    it is saved and read in there."""
    one, two = browser(made), browser(made)
    log_in(one, pretend)
    new_station(one)
    log_in(two, pretend)
    open_station(two)
    a_track_more(one)
    assert len(one.get(TKL_API + "/studio").json()["draft"]["tracks"]) == 3
    assert len(two.get(TKL_API + "/studio").json()["draft"]["tracks"]) == 2
    assert state_of(two).account.changed is False  # type: ignore[union-attr]
    # Lås locks this working copy; the login opens it again, never a PIN (TKLMOLN-10).
    locked = TklState.model_validate(two.post(TKL_API + "/lock").json())
    assert (locked.set_up, locked.unlocked, locked.locked) == (True, False, True)
    assert two.get(TKL_API + "/studio").status_code == 401
    assert two.post(TKL_API + "/konto/stationer/exb/oppna").status_code == 401
    log_in(two, pretend)
    assert state_of(two).unlocked is True
    assert one.get(TKL_API + "/studio").status_code == 200, "the other device was not locked"


def test_nothing_lives_only_in_tkls_store(
    made: Any, tmp_path: Path, cloud: TestClient, pretend: PretendIdWithApi
) -> None:
    """TKLMOLN-05, TKLMOLN-07: TKL's own file keeps the login, the sessions and the working
    copy as a cache. Throw it all away and the station is still the owner's, in Synk; logging
    out takes the working copy with it."""
    tkl = browser(made)
    log_in(tkl, pretend)
    new_station(tkl)
    a_track_more(tkl)
    assert save(tkl).version == 2
    # Logga ut: the working copy and the login go from TKL's store.
    out = TklIdState.model_validate(tkl.post(TKL_API + "/id/logout").json())
    assert (out.person, out.bound) == (None, True)
    with sqlite3.connect(tmp_path / "tkl" / "tkl.sqlite3") as db:
        assert db.execute("SELECT count(*) FROM station").fetchone() == (0,)
        assert db.execute("SELECT count(*) FROM cloud_account").fetchone() == (0,)
        assert db.execute("SELECT count(*) FROM outside_version").fetchone() == (0,)
    # A new TKL, with an empty store: the station is there, as it was saved.
    fresh = create_tkl(
        tmp_path / "en-ny-tkl",
        mode=TklMode.CLOUD,
        over_internet=[CLOUD],
        http=lambda: internet(cloud, pretend),
        discover=lambda: [],
        id_settings=TklIdSettings(issuer=ISSUER, internal=INTERNAL, public_url=TKL, cloud=CLOUD),
    )
    elsewhere = browser(fresh)
    log_in(elsewhere, pretend)
    [listed] = stations_of(elsewhere).stations
    assert (listed.station_id, listed.version) == ("exb", 2)
    open_station(elsewhere)
    labels = [t["label"] for t in elsewhere.get(TKL_API + "/studio").json()["draft"]["tracks"]]
    assert labels == ["Spår 1", "Spår 2", "Spår 3"]


@pytest.mark.parametrize("kind", ["stations", "meets"])
@pytest.mark.parametrize("leave", ["logout", "change"])
def test_a_list_cannot_follow_a_person_out_of_tkl(
    tkl: TestClient,
    pretend: PretendIdWithApi,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    leave: str,
) -> None:
    """If the owner changes in the meantime, the previous list must be discarded."""
    log_in(tkl, pretend)
    opened = new_station(tkl)
    assert opened.account is not None
    assert stations_of(tkl).instance == opened.account.instance
    original = getattr(moln.Synk, kind)

    def late(self: moln.Synk) -> Any:
        result = original(self)
        if leave == "logout":
            assert tkl.post(TKL_API + "/id/logout").status_code == 200
        else:
            log_in(tkl, pretend, str(uuid.uuid4()))
        return result

    monkeypatch.setattr(moln.Synk, kind, late)
    path = "/konto/stationer" if kind == "stations" else "/konto/traffar"
    answer = tkl.get(TKL_API + path)
    assert answer.status_code == 412 and set(answer.json()) == {"detail"}
    assert state_of(tkl).station is None


def test_another_person_in_the_same_browser_starts_over(
    tkl: TestClient, pretend: PretendIdWithApi
) -> None:
    log_in(tkl, pretend, str(uuid.uuid4()))
    new_station(tkl)
    log_in(tkl, pretend, str(uuid.uuid4()))
    after = state_of(tkl)
    assert (after.set_up, after.station) == (False, None), "never another person's copy"
    assert stations_of(tkl).stations == []


def test_local_tkl_is_unchanged(
    tmp_path: Path, cloud: TestClient, pretend: PretendIdWithApi, tkl: TestClient
) -> None:
    """TKLMOLN-04: a local TKL keeps its own store, first start and PIN, and Spara i molnet as
    before, beside TKL in the cloud."""
    settings = TklIdSettings(issuer=ISSUER, internal=INTERNAL, public_url=TKL, cloud=CLOUD)
    local = browser(
        create_tkl(
            tmp_path / "lokal",
            mode=TklMode.LOCAL,
            http=lambda: internet(cloud, pretend),
            discover=lambda: [],
            id_settings=settings,
        )
    )
    shown = state_of(local)
    assert (shown.mode, shown.login, shown.account) == ("local", False, None)
    first = local.post(
        TKL_API + "/setup", json={"name": "Exempelby", "station_id": "exb", "pin": "4711"}
    )
    assert first.status_code == 201
    assert local.post(TKL_API + "/studio/version").status_code == 200
    assert local.get(TKL_API + "/konto/stationer").status_code == 404
    assert local.post(TKL_API + "/lock").status_code == 200
    assert local.post(TKL_API + "/unlock", json={"pin": "4711"}).status_code == 200
    sent = local.get(TKL_API + "/id/login")
    query = {k: v[0] for k, v in parse_qs(urlparse(sent.headers["location"]).query).items()}
    pretend.challenge, pretend.nonce = query["code_challenge"], query["nonce"]
    assert (
        local.get(
            TKL_API + "/id/callback", params={"code": "k", "state": query["state"]}
        ).status_code
        == 303
    )
    assert save(local).version == 1
    assert save(local).version == 2, "a local save goes on top of the one it knows"
    assert TklIdState.model_validate(local.get(TKL_API + "/id").json()).bound is False
    # Same station and owner, one open copy in the cloud and another on the station computer.
    log_in(tkl, pretend)
    open_station(tkl)
    a_track_more(tkl, "Plattans spår")
    a_track_more(local, "Datorns spår")
    assert local.post(TKL_API + "/studio/version").status_code == 200
    assert save(tkl).version == 3
    assert save(local).behind == 3
    assert save(local).behind == 3, "a retry is not the owner's choice (H71)"
    assert save(local, on_top=3).version == 4
    a_track_more(tkl, "Spår 4")
    assert save(tkl).behind == 4
    assert in_synk(cloud, pretend) == [1, 2, 3, 4]
    assert package_in_synk(cloud, pretend, 3).outside.tracks[-1].label == "Plattans spår"
    assert package_in_synk(cloud, pretend, 4).outside.tracks[-1].label == "Datorns spår"


def test_without_id_tkl_in_the_cloud_keeps_a_station_per_browser(tmp_path: Path) -> None:
    """The image's own check runs TKL in the cloud without TrainMeet ID: first start as before."""
    made = create_tkl(tmp_path, mode=TklMode.CLOUD, over_internet=["https://hub.invalid"])
    client = TestClient(made)
    assert state_of(client).login is False
    first = client.post(
        TKL_API + "/setup", json={"name": "Exempelby", "station_id": "exb", "pin": "4711"}
    )
    assert first.status_code == 201 and first.json()["unlocked"] is True


# --- Connecting through the cloud hub's relay (TKLMOLN-03, TKLMOLN-06) -----------------------


@pytest.fixture
def pi(tmp_path: Path, cloud: TestClient) -> Iterator[TestClient]:
    """A pretend Pi at the meet: linked to the cloud hub with a code, leading the meet (SYNK-14),
    and fetching the relay's calls on its own connection (SYNK-13)."""
    made = create_hub(
        BuildInfo(version="0.1.0"), preview_db=tmp_path / "pi" / "p.db", sync_call=wire(cloud)
    )
    client = TestClient(made)
    assert client.post("/api/hub/setup", json={"name": "Pi:n hemma", "pin": PIN}).status_code == 201
    assert link(client, cloud).status_code == 200
    assert client.post(DRIFT + "/start", json={"meet": MEET, "version": 1}).status_code == 201
    yield client


@dataclass
class Phone:
    """A phone on the meet's Pi, approved for every manned place: the neighbours' side."""

    pi: TestClient
    client_id: str
    headers: dict[str, str]

    def seen(self, place: str) -> station.Snapshot:
        answer = self.pi.get(f"/api/station/1/places/{place}", headers=self.headers)
        assert answer.status_code == 200, answer.text
        return station.Snapshot.model_validate(answer.json())

    def send(self, place: str, action: station.Action, **payload: Any) -> station.Reply:
        body = {
            "message_id": uuid4().hex,
            "client_id": self.client_id,
            "place": place,
            "context": self.seen(place).context.model_dump(mode="json"),
            "action": action.value,
            "payload": payload,
        }
        answer = self.pi.post("/api/station/1/commands", json=body, headers=self.headers)
        assert answer.status_code == 200, answer.text
        return station.Reply.model_validate(answer.json())


def phone_on(pi: TestClient, code: str) -> tuple[Phone, list[str]]:
    package = pi.get(DRIFT + "/package").json()
    manned = [p["id"] for p in package["places"] if p["kind"] == "manned"]
    body = {"kind": "tmbox_app", "name": "Telefonen", "software": "prov", "code": code}
    client_id = pi.post("/api/station/1/connect", json={**body, "wants": manned}).json()[
        "client_id"
    ]
    approved = pi.post(DRIFT + "/clients/approve", json={"client_id": client_id, "places": manned})
    assert approved.status_code == 200, approved.text
    key = pi.get(f"/api/station/1/connect/{client_id}").json()["key"]
    return Phone(pi, client_id, {"Authorization": "Bearer " + key}), manned


def a_train_to_clear(phone: Phone, manned: list[str]) -> tuple[str, station.CallHere, str]:
    """A train that may ask for clearance from one manned place to another, as the plan has it
    (the meet's own data, no names of real stations here): the place, the call, the section."""
    for place in manned:
        seen = phone.seen(place)
        for call in seen.calls:
            if station.Action.CLEARANCE_REQUEST in call.allowed_actions and call.to_place in manned:
                section = next(s.section for s in seen.sections if s.other_place == call.to_place)
                return place, call, section
    raise AssertionError("Planen har inget tåg som kan begära klarering.")


def tkl_sends(tkl: TestClient, place: str, action: station.Action, **payload: Any) -> station.Reply:
    view = tkl.get(f"{TKL_API}/places/{place}")
    assert view.status_code == 200, view.text
    assert view.json()["stale"] is False
    seen = station.Snapshot.model_validate(view.json()["snapshot"])
    body = {
        "message_id": uuid4().hex,
        "place": place,
        "context": seen.context.model_dump(mode="json"),
        "action": action.value,
        "payload": payload,
    }
    answer = tkl.post(TKL_API + "/commands", json=body)
    assert answer.status_code == 200, answer.text
    return station.Reply.model_validate(answer.json())


def test_tkl_in_the_cloud_clears_through_the_relay_to_the_pi_that_leads(
    tkl: TestClient, cloud: TestClient, pi: TestClient, pretend: PretendIdWithApi
) -> None:
    """TKLMOLN-03, TKLMOLN-06, TKLMOLN-16: the meet the account may join from ID's roles is led
    by a Pi; TKL in the cloud connects through the cloud hub's relay, on the connection the Pi
    already has open, and a clearance goes there and back."""
    log_in(tkl, pretend)
    new_station(tkl)
    hub = follower(pi).links.hub_id()
    # The Pi has not fetched its calls yet: the meet is not reachable now.
    [waiting, _] = TklMeets.model_validate(tkl.get(TKL_API + "/konto/traffar").json()).meets
    assert (waiting.name, waiting.way, waiting.address) == ("Värnamo Moduldagar", "none", None)
    with relaying(pi, cloud):
        meets = TklMeets.model_validate(tkl.get(TKL_API + "/konto/traffar").json())
        [ours, provbanan] = meets.meets
        assert (ours.meet, ours.club_name, ours.way, ours.hub_name) == (
            MEET,
            "Exempelby MJK",
            "relay",
            "Pi:n hemma",
        )
        assert ours.address == f"{CLOUD}/relay/{hub}", "the cloud hub's relay, never the Pi"
        assert (provbanan.name, provbanan.way, provbanan.address) == (
            "Provbanan",
            "preview",
            CLOUD,
        )
        code = pi.get(DRIFT + "/connect").json()["code"]
        connected = tkl.post(TKL_API + "/connection", json={"address": ours.address, "code": code})
        assert connected.status_code == 200, connected.text
        shown = TklConnection.model_validate(connected.json())
        assert (shown.status, shown.relayed, shown.preview) == ("waiting", True, False)
        assert shown.hub_name == "Träffens hubb genom Molnet"
        # The dispatcher approves TKL on the Pi, under Klienter, for a place with a train.
        phone, manned = phone_on(pi, code)
        place, call, section = a_train_to_clear(phone, manned)
        [mine] = [c for c in pi.get(DRIFT + "/clients").json() if c["kind"] == "tkl"]
        assert mine["name"] == "TKL Exempelby"
        approve = {"client_id": mine["client_id"], "places": [place]}
        assert pi.post(DRIFT + "/clients/approve", json=approve).status_code == 200
        approved = TklConnection.model_validate(tkl.get(TKL_API + "/connection").json())
        assert (approved.status, approved.places, approved.place) == ("approved", [place], place)
        # TKL asks for clearance through the relay; the neighbour gives it on the Pi; TKL sees
        # it through the relay, and the train leaves.
        asked = tkl_sends(
            tkl,
            place,
            station.Action.CLEARANCE_REQUEST,
            call=call.call,
            section=section,
            clearance_id="c-moln-1",
        )
        assert asked.status == station.ReplyStatus.ACCEPTED, asked.message
        neighbour = call.to_place
        assert neighbour is not None
        [request] = [c for c in phone.seen(neighbour).clearances if c.clearance_id == "c-moln-1"]
        assert request.status == station.ClearanceStatus.WAITING
        given = phone.send(
            neighbour,
            station.Action.CLEARANCE_RESPONSE,
            clearance_id="c-moln-1",
            approved=True,
        )
        assert given.status == station.ReplyStatus.ACCEPTED, given.message
        view = tkl.get(f"{TKL_API}/places/{place}").json()
        [cleared] = [c for c in view["snapshot"]["clearances"] if c["clearance_id"] == "c-moln-1"]
        assert cleared["status"] == "approved"
        left = tkl_sends(tkl, place, station.Action.TRAIN_DEPARTED, call=call.call)
        assert left.status == station.ReplyStatus.ACCEPTED, left.message
        assert call.train_number in [t.train_number for t in phone.seen(neighbour).on_the_way]
        # A preview run on the Pi, through the same relay (TKLMOLN-16): its own run, PROV.
        preview = started(pi)
        tried = tkl.post(TKL_API + "/connection", json={"address": ours.address, "code": preview})
        assert tried.status_code == 200, tried.text
        shown = TklConnection.model_validate(tried.json())
        assert (shown.relayed, shown.preview, shown.status) == (True, True, "waiting")
        previewing = pi.get("/api/provbanan/clients").json()["clients"]
        [waiting] = [c for c in previewing if c["kind"] == "tkl"]
        approve = {"client_id": waiting["client_id"], "places": ["asn"]}
        assert pi.post("/api/provbanan/clients/approve", json=approve).status_code == 200
        approved = TklConnection.model_validate(tkl.get(TKL_API + "/connection").json())
        assert (approved.relayed, approved.preview, approved.status, approved.places) == (
            True,
            True,
            "approved",
            ["asn"],
        )
        view = tkl.get(TKL_API + "/places/asn")
        assert view.status_code == 200, view.text
        assert view.json()["stale"] is False


def test_a_meet_the_cloud_hub_runs_itself_is_joined_directly(
    tkl: TestClient, cloud: TestClient, pretend: PretendIdWithApi
) -> None:
    """The test hub runs meets directly: TKL connects to it as before, not through a relay."""
    assert cloud.post(DRIFT + "/start", json={"meet": MEET, "version": 1}).status_code == 201
    log_in(tkl, pretend)
    new_station(tkl)
    [ours, _] = TklMeets.model_validate(tkl.get(TKL_API + "/konto/traffar").json()).meets
    assert (ours.way, ours.hub_name, ours.address) == ("here", "Molnet", CLOUD)
    code = cloud.get(DRIFT + "/connect").json()["code"]
    connected = tkl.post(TKL_API + "/connection", json={"address": ours.address, "code": code})
    shown = TklConnection.model_validate(connected.json())
    assert (shown.status, shown.relayed, shown.preview, shown.hub_name) == (
        "waiting",
        False,
        False,
        "Molnet",
    )
    # Only the cloud hub and its relays: never another address, nor a relay elsewhere.
    for address in ("http://169.254.169.254", "http://169.254.169.254/relay/hub-1"):
        refused = tkl.post(TKL_API + "/connection", json={"address": address, "code": code})
        assert refused.status_code == 422


# --- A preview run is separate and marked PROV (TKLMOLN-11) -------------------------------------


def test_a_preview_run_in_the_cloud_is_apart_from_the_meet_and_marked(
    tkl: TestClient, cloud: TestClient, pretend: PretendIdWithApi
) -> None:
    """F17: Provbanan on the cloud hub with its code is a run of its own, never the meet, and
    TKL says it is a preview (PROV in the header and in Ställverket)."""
    assert cloud.post(DRIFT + "/start", json={"meet": MEET, "version": 1}).status_code == 201
    code = started(cloud)
    log_in(tkl, pretend)
    new_station(tkl)
    [_, provbanan] = TklMeets.model_validate(tkl.get(TKL_API + "/konto/traffar").json()).meets
    connected = tkl.post(TKL_API + "/connection", json={"address": provbanan.address, "code": code})
    shown = TklConnection.model_validate(connected.json())
    assert (shown.preview, shown.relayed) == (True, False)
    # The meet's own clients do not have it: the preview run is its own.
    names = [c["name"] for c in cloud.get(DRIFT + "/clients").json()]
    assert "TKL Exempelby" not in names
    previewing = [c["name"] for c in cloud.get("/api/provbanan/clients").json()["clients"]]
    assert "TKL Exempelby" in previewing
    # The meet's code joins the meet, not a preview.
    real = cloud.get(DRIFT + "/connect").json()["code"]
    again = tkl.post(TKL_API + "/connection", json={"address": provbanan.address, "code": real})
    assert TklConnection.model_validate(again.json()).preview is False


def test_a_remote_interlocking_in_the_cloud_is_opened_by_the_login(
    tkl: TestClient, pretend: PretendIdWithApi
) -> None:
    """Fjärrställverk (FR1, #36 del c) in TKL in the cloud: no PIN, the login locks and opens,
    and it gives way to a station opened from Dina stationer."""
    remote = {"name": "Fjärr Väster", "area": None, "places": ["vby", "exb"]}
    assert tkl.post(TKL_API + "/fjarr/setup", json=remote).status_code == 401
    log_in(tkl, pretend)
    made = tkl.post(TKL_API + "/fjarr/setup", json=remote)
    assert made.status_code == 201, made.text
    shown = TklState.model_validate(made.json())
    assert shown.unlocked and shown.remote is not None and shown.remote.name == "Fjärr Väster"
    assert tkl.post(TKL_API + "/id/save", json={}).status_code == 409, "no station package"
    opened = new_station(tkl)
    assert opened.remote is None and opened.station is not None
    assert opened.station.station_id == "exb"


def test_the_friends_trial_works_with_the_login(tkl: TestClient, pretend: PretendIdWithApi) -> None:
    """The trial cards for TKL in the cloud once the test environment turns TKL_KONTO on (#88):
    log in, Ny station, a reference station with a part as one's own, a route laid in
    Ställverket, and the part's screen sets a route of its own in the same browser."""
    log_in(tkl, pretend)
    new_station(tkl)
    models = {
        p.name.removesuffix(".tkl.json"): StationModel.model_validate_json(p.read_text("utf-8"))
        for p in REFERENCES.glob("*.tkl.json")
    }
    [(reference, model)] = [(k, m) for k, m in models.items() if m.parts]
    used = tkl.post(f"{TKL_API}/referens/{reference}/use")
    assert used.status_code == 200, used.text
    plan = TklTrackPlan.model_validate(used.json())
    train = next(r for r in plan.route_list if r.kind == RouteKind.TRAIN)
    laid = tkl.post(TKL_API + "/stallverk/route", json={"start": train.start, "end": train.end})
    assert laid.status_code == 200, laid.text
    assert [(r["start"], r["end"]) for r in tkl.get(TKL_API + "/stallverk").json()["routes"]] == [
        (train.start, train.end)
    ]
    part = model.parts[0]
    inside = next(
        r for r in plan.route_list if r.kind == RouteKind.SHUNTING and r.start in part.signals
    )
    goals = tkl.get(f"{TKL_API}/stallverk/parts/{part.id}/targets", params={"start": inside.start})
    assert goals.status_code == 200, goals.text
    # Logged out, the same browser reaches nothing until it logs in again.
    assert tkl.post(TKL_API + "/id/logout").status_code == 200
    assert tkl.get(TKL_API + "/stallverk").status_code == 401


@pytest.mark.parametrize(("konto", "login"), [(None, False), ("on", True)])
def test_the_account_bound_station_is_turned_on_with_tkl_konto(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, konto: str | None, login: bool
) -> None:
    """TKL_KONTO turns on the station per account in the cloud (#88). Without it, a cloud TKL
    with ID keeps the station per browser, so that a test environment whose ID cannot be reached
    yet still lets everyone in, and Spara i molnet works as before."""
    from tkl.app import from_environment

    monkeypatch.setenv("TKL_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("TKL_MODE", "cloud")
    monkeypatch.setenv("TKL_HUBBAR", "http://hubb.invalid")
    monkeypatch.setenv("TKL_ID_ISSUER", "http://id.invalid/realms/trainmeet")
    if konto is None:
        monkeypatch.delenv("TKL_KONTO", raising=False)
    else:
        monkeypatch.setenv("TKL_KONTO", konto)
    with TestClient(from_environment()) as tkl:
        shown = TklState.model_validate(tkl.get("/api/tkl/1/state").json())
    assert shown.login is login

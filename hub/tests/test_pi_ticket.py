"""Biljetten för inloggning på träffens Pi utan internet (KONTO-11, KONTO-37, F18, #78).

Two hubs in one process, as in hub/tests/test_synk.py: the Pi follows the cloud, and its calls
go to the cloud's app. A pretend ID answers the cloud's login and ID's API, and signs tickets
with an ES256 key of its own, as ID does (id/tickets.py).
"""

from __future__ import annotations

import json
import sqlite3
import time
from collections.abc import Mapping
from contextlib import closing
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient

from contracts import hub as contract
from contracts import sync
from hub import id_login
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.hubben import TICKET_COOKIE
from hub.local import LocalLogin
from hub.tests.test_id_login import INTERNAL, ISSUER, PUBLIC, SECRET
from hub.tests.test_id_roles import AUTUMN, PretendIdApi
from hub.tests.test_planering import API, DRIFT, MEET, publish_draft, upload
from hub.tests.test_synk import SYNC, follow, link, set_up, wire
from synk.follower import Unreachable

ID_API = "http://id-api:8080"
ID_PUBLIC = "https://id-appen.example.test"
"""Who the tickets are from: ID's web app, which need not have Keycloak's address (ISSUER)."""
PI = "http://pi.local"


@dataclass
class PretendIdTickets(PretendIdApi):
    """ID's tickets too: signed with a key of ID's own, the roles as the test sets them."""

    ticket_key: ec.EllipticCurvePrivateKey = field(
        default_factory=lambda: ec.generate_private_key(ec.SECP256R1())
    )
    tickets: list[dict[str, Any]] = field(default_factory=list)
    lifetime: int = 30 * 86400

    def handle(self, request: httpx.Request) -> httpx.Response:
        if request.url.host == "id-api" and request.url.path == "/api/id/1/keys":
            public = jwt.algorithms.ECAlgorithm.to_jwk(self.ticket_key.public_key(), as_dict=True)
            return httpx.Response(
                200, json={"keys": [{**public, "kid": "b1", "use": "sig", "alg": "ES256"}]}
            )
        if request.url.host == "id-api" and request.url.path == "/api/id/1/apps/tickets":
            assert request.headers["authorization"] == "Bearer app-token"
            asked: dict[str, Any] = json.loads(request.content)
            self.tickets.append(asked)
            return httpx.Response(200, json={"ticket": self.sign(asked), "expires": "2026-12-18"})
        return super().handle(request)

    def sign(self, asked: dict[str, Any], **change: Any) -> str:
        now = int(time.time())
        claims = {
            "iss": ID_PUBLIC,
            "aud": "trainmeet-hub:" + asked["hub"],
            "sub": asked["person"],
            "name": "Provare Ett",
            "roles": {m: list(self.roles.get(m, [])) for m in asked["meets"]},
            "iat": now,
            "exp": now + self.lifetime,
            "typ": "trainmeet-pi-ticket",
            **change,
        }
        return jwt.encode(claims, self.ticket_key, algorithm="ES256", headers={"kid": "b1"})


SETTINGS = id_login.IdSettings(
    issuer=ISSUER, secret=SECRET, public_url=PUBLIC, internal=INTERNAL, client="hub", api=ID_API
)


@pytest.fixture
def pretend() -> PretendIdTickets:
    return PretendIdTickets()


@pytest.fixture
def cloud(tmp_path: Path, pretend: PretendIdTickets) -> TestClient:
    """The cloud hub, ID's client, with the meet linked to the meet in ID and published."""
    made = create_app(
        BuildInfo(version="0.1.0"),
        preview_db=tmp_path / "moln" / "p.db",
        id_settings=SETTINGS,
        id_http=httpx.Client(transport=httpx.MockTransport(pretend.handle)),
    )
    client = set_up(TestClient(made, base_url=PUBLIC, follow_redirects=False), "Molnet")
    meet = {"name": "Värnamo Moduldagar", "first_date": "2026-10-30", "id_meet": str(AUTUMN)}
    assert client.post(API + "/meets", json=meet).status_code == 201
    preview = upload(client).json()
    source = preview["source"]["id"]
    assert (
        client.post(
            f"{API}/meets/{MEET}/sources/{source}/apply", json=preview["review"]
        ).status_code
        == 200
    )
    assert publish_draft(client).status_code == 201
    return client


@dataclass
class Internet:
    """The Pi's internet: on, or pulled, so that its calls to the cloud do not get through."""

    up: bool = True


@pytest.fixture
def internet() -> Internet:
    return Internet()


@pytest.fixture
def pi(cloud: TestClient, tmp_path: Path, internet: Internet) -> TestClient:
    """The meet's Pi, linked to the cloud, with the version and the meet started."""
    through = wire(cloud)

    def call(
        method: str, url: str, headers: Mapping[str, str], body: bytes | None, timeout: float
    ) -> tuple[int, bytes]:
        if not internet.up:
            raise Unreachable("Nätet är draget.")
        return through(method, url, headers, body, timeout)

    made = create_app(
        BuildInfo(version="0.1.0"), preview_db=tmp_path / "pi" / "p.db", sync_call=call
    )
    owner = set_up(TestClient(made, base_url=PI, follow_redirects=False), "Pi:n")
    assert link(owner, cloud).status_code == 200
    follow(owner)
    started = owner.post(f"{DRIFT}/start", json={"meet": MEET, "version": 1})
    assert started.status_code == 201, started.text
    # Each check asks ID again here, instead of every 30 seconds, or 5 after no answer.
    made.state.roles_from_id.fresh = 0.0
    made.state.roles_from_id.pause = 0.0
    return owner


def browser(client: TestClient, base: str) -> TestClient:
    return TestClient(client.app, base_url=base, follow_redirects=False)


def log_in_on_the_pi(
    pi: TestClient, cloud: TestClient, pretend: PretendIdTickets, language: str | None = None
) -> TestClient:
    """The whole way: the Pi's login, the cloud and ID, and back to the Pi with the ticket."""
    on_pi = browser(pi, PI)
    assert contract.HubInfo.model_validate(on_pi.get("/api/hub").json()).id_login is True
    sent = on_pi.get("/api/hub/id/login", params={"lang": language} if language else {})
    assert sent.status_code == 303, sent.text
    to_cloud = urlparse(sent.headers["location"])
    assert f"{to_cloud.scheme}://{to_cloud.netloc}" == PUBLIC
    expected = language if language in ("sv", "en") else None
    assert parse_qs(to_cloud.query).get("lang") == ([expected] if expected else None)
    in_cloud = browser(cloud, PUBLIC)
    at_id = in_cloud.get(to_cloud.path + "?" + to_cloud.query)
    assert at_id.status_code == 303
    query = {k: v[0] for k, v in parse_qs(urlparse(at_id.headers["location"]).query).items()}
    assert query.get("ui_locales") == expected
    pretend.nonce = query["nonce"]
    back = in_cloud.get("/api/hub/id/callback", params={"code": "k", "state": query["state"]})
    assert back.status_code == 303, back.text
    to_pi = urlparse(back.headers["location"])
    assert (f"{to_pi.scheme}://{to_pi.netloc}", to_pi.path) == (PI, "/api/hub/id/back")
    assert contract.HubInfo.model_validate(in_cloud.get("/api/hub").json()).logged_in is False
    home = on_pi.get(to_pi.path + "?" + to_pi.query)
    assert (home.status_code, home.headers["location"]) == (303, "/")
    return on_pi


@pytest.mark.parametrize("language", ["sv", "en", "fr"])
def test_the_pi_forwards_only_the_supported_languages_to_id(
    pi: TestClient, cloud: TestClient, pretend: PretendIdTickets, language: str
) -> None:
    visitor = log_in_on_the_pi(pi, cloud, pretend, language)
    assert contract.HubInfo.model_validate(visitor.get("/api/hub").json()).logged_in


def test_logged_in_on_the_pi_through_the_cloud_with_the_roles_from_id(
    pi: TestClient, cloud: TestClient, pretend: PretendIdTickets
) -> None:
    pretend.roles = {str(AUTUMN): ["dispatcher"]}
    on_pi = log_in_on_the_pi(pi, cloud, pretend)
    seen = contract.HubInfo.model_validate(on_pi.get("/api/hub").json())
    assert (seen.person, seen.logged_in, seen.admin, seen.may_run) == (
        "Provare Ett",
        True,
        False,
        True,
    )
    assert pretend.tickets[-1]["meets"] == [str(AUTUMN)]
    assert pretend.tickets[-1]["hub"] == pi.app.state.follower.links.hub_id()  # type: ignore[attr-defined]
    # Trafikledare from the ticket runs the meet on the Pi, but not the Pi's own settings.
    assert on_pi.get(f"{DRIFT}/clients").status_code == 200
    assert on_pi.get("/api/hub/ai").status_code == 401
    ticket = on_pi.cookies.get(TICKET_COOKIE)
    assert ticket and "Provare" not in ticket.split(".")[0]


def test_without_internet_the_ticket_lets_the_person_in_again(
    pi: TestClient, cloud: TestClient, pretend: PretendIdTickets, internet: Internet
) -> None:
    pretend.roles = {str(AUTUMN): ["dispatcher"]}
    ticket = log_in_on_the_pi(pi, cloud, pretend).cookies.get(TICKET_COOKIE)
    # No internet now: neither ID nor the cloud answers, and the Pi checks the ticket with the
    # keys it has, calling no one. The browser has only its ticket.
    pretend.answering = False
    internet.up = False
    asked = len(pretend.asked)
    later = browser(pi, PI)
    later.cookies.set(TICKET_COOKIE, str(ticket), path="/api/hub")
    seen = contract.HubInfo.model_validate(later.get("/api/hub").json())
    assert (seen.logged_in, seen.ticket_name) == (False, "Provare Ett")
    again = later.post("/api/hub/id/again")
    assert again.status_code == 200, again.text
    assert later.get(f"{DRIFT}/clients").status_code == 200, "the ticket's role (KONTO-37)"
    assert len(pretend.asked) == asked, "nothing asked of ID"
    # Logga ut forgets the ticket in this browser.
    out = later.post("/api/hub/logout")
    assert any(c.startswith(TICKET_COOKIE + '=""') for c in out.headers.get_list("set-cookie"))


def test_a_ticket_that_does_not_hold_lets_no_one_in(
    pi: TestClient, cloud: TestClient, pretend: PretendIdTickets
) -> None:
    log_in_on_the_pi(pi, cloud, pretend)
    hub_id = pi.app.state.follower.links.hub_id()  # type: ignore[attr-defined]
    asked = {"person": pretend.subject, "hub": hub_id, "meets": [str(AUTUMN)]}
    stranger = ec.generate_private_key(ec.SECP256R1())
    bad = {
        "run out": pretend.sign(asked, exp=int(time.time()) - 3600),
        "another Pi": pretend.sign({**asked, "hub": "en-annan-pi"}),
        "not a ticket": pretend.sign(asked, typ="något annat"),
        "not ID's key": jwt.encode(
            {"sub": pretend.subject, "aud": "trainmeet-hub:" + hub_id, "iss": ID_PUBLIC},
            stranger,
            algorithm="ES256",
            headers={"kid": "b1"},
        ),
    }
    for why, ticket in bad.items():
        someone = browser(pi, PI)
        someone.cookies.set(TICKET_COOKIE, ticket, path="/api/hub")
        assert someone.post("/api/hub/id/again").status_code == 401, why
        assert someone.get("/api/hub").json()["ticket_name"] is None, why


def test_only_the_pi_that_asked_gets_the_ticket_once(
    pi: TestClient, cloud: TestClient, pretend: PretendIdTickets
) -> None:
    key = pi.app.state.follower.links.reaches()[0].key  # type: ignore[attr-defined]
    as_pi = {"Authorization": f"Bearer {key}", "TrainMeet-Sync": "trainmeet.sync/1"}
    start = f"{SYNC}/meets/{MEET}/id-login"
    assert cloud.post(start, json={"back": PI + "/api/hub/id/back"}).status_code == 401
    for wrong in ("https://elak.example.test/stjal", PI + "/api/hub/id/back?x=1", "ftp://pi"):
        assert cloud.post(start, json={"back": wrong}, headers=as_pi).status_code == 422, wrong
    started = sync.PiLoginStarted.model_validate(
        cloud.post(start, json={"back": PI + "/api/hub/id/back"}, headers=as_pi).json()
    )
    # Not ready before the person logged in, and never for someone without the Pi's key.
    assert cloud.get(f"{start}/{started.attempt}", headers=as_pi).status_code == 404
    assert cloud.get(f"{start}/{started.attempt}").status_code == 401
    # A browser that did not start the login on the Pi cannot finish it there.
    other = browser(pi, PI)
    assert (
        other.get("/api/hub/id/back", params={"attempt": started.attempt}).headers["location"]
        == "/?inloggning=fel"
    )
    gone = browser(cloud, PUBLIC).get("/api/hub/id/login", params={"pi": "inte-ett-försök"})
    assert gone.status_code == 410


def test_a_hub_without_a_cloud_has_no_login_with_id(tmp_path: Path) -> None:
    alone = TestClient(create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "p.db"))
    set_up(alone, "Ensam")
    assert alone.get("/api/hub").json()["id_login"] is False
    assert alone.get("/api/hub/id/login", follow_redirects=False).status_code == 404
    assert alone.post("/api/hub/id/again").status_code == 401


def test_a_role_taken_back_in_id_holds_on_the_pi_until_it_has_internet(
    pi: TestClient, cloud: TestClient, pretend: PretendIdTickets, internet: Internet
) -> None:
    """KONTO-37, ID8: the role holds until the ticket runs out or the Pi has internet, and
    what ID said then is kept, so the old ticket does not bring the role back offline."""
    pretend.roles = {str(AUTUMN): ["dispatcher"]}
    on_pi = log_in_on_the_pi(pi, cloud, pretend)
    ticket = str(on_pi.cookies.get(TICKET_COOKIE))
    assert on_pi.get(f"{DRIFT}/clients").status_code == 200
    # The internet goes, and ID takes the role back: the Pi cannot know, and the ticket holds.
    internet.up = False
    pretend.roles = {str(AUTUMN): []}
    assert on_pi.get(f"{DRIFT}/clients").status_code == 200
    assert on_pi.get("/api/hub").json()["may_run"] is True
    # The internet comes back: the Pi asks through the cloud, and the role is gone, without a
    # new login.
    internet.up = True
    assert on_pi.get("/api/hub").json()["may_run"] is False
    assert on_pi.get(f"{DRIFT}/clients").status_code in (401, 403)
    # Without internet again, Logga in igen with the same old ticket does not bring it back.
    internet.up = False
    later = browser(pi, PI)
    later.cookies.set(TICKET_COOKIE, ticket, path="/api/hub")
    assert later.post("/api/hub/id/again").status_code == 200
    assert later.get("/api/hub").json()["may_run"] is False
    # ID gives the role back, and the Pi with internet sees it.
    internet.up = True
    pretend.roles = {str(AUTUMN): ["dispatcher"]}
    assert later.get("/api/hub").json()["may_run"] is True


def test_only_the_pi_with_its_ticket_asks_for_the_roles_now(
    pi: TestClient, cloud: TestClient, pretend: PretendIdTickets
) -> None:
    pretend.roles = {str(AUTUMN): ["dispatcher"]}
    on_pi = log_in_on_the_pi(pi, cloud, pretend)
    ticket = str(on_pi.cookies.get(TICKET_COOKIE))
    key = pi.app.state.follower.links.reaches()[0].key  # type: ignore[attr-defined]
    as_pi = {"Authorization": f"Bearer {key}", "TrainMeet-Sync": "trainmeet.sync/1"}
    asked = f"{SYNC}/meets/{MEET}/id-roles"
    answer = cloud.post(asked, json={"ticket": ticket}, headers=as_pi)
    assert answer.status_code == 200, answer.text
    assert sync.PiRoles.model_validate(answer.json()).roles == {str(AUTUMN): ["dispatcher"]}
    assert cloud.post(asked, json={"ticket": ticket}).status_code == 401, "without the Pi's key"
    hub_id = pi.app.state.follower.links.hub_id()  # type: ignore[attr-defined]
    person = {"person": pretend.subject, "hub": hub_id, "meets": [str(AUTUMN)]}
    stranger = ec.generate_private_key(ec.SECP256R1())
    bad = {
        "another Pi": pretend.sign({**person, "hub": "en-annan-pi"}),
        "run out": pretend.sign(person, exp=int(time.time()) - 3600),
        "not ID's key": jwt.encode(
            {"sub": pretend.subject, "aud": "trainmeet-hub:" + hub_id, "iss": ID_PUBLIC},
            stranger,
            algorithm="ES256",
            headers={"kid": "b1"},
        ),
        "no ticket": "inte.en.biljett",
    }
    for why, wrong in bad.items():
        assert cloud.post(asked, json={"ticket": wrong}, headers=as_pi).status_code == 401, why


def internet_is(up: bool, internet: Internet, pi: TestClient) -> None:
    """The internet goes or comes, and the Pi's follower notices it at its next call."""
    internet.up = up
    if up:
        follow(pi)
    else:
        with pytest.raises(Unreachable):
            follow(pi)


def as_before_the_upgrade(pi: TestClient) -> None:
    """The Pi's file as the revision before #300 left it: the sessions from a ticket have the
    person and the ticket's roles, but no ticket, which was only in the browser. The new
    revision then starts on the file and adds the column, empty (hub/local.py)."""
    path = pi.app.state.roles_from_id.login.path  # type: ignore[attr-defined]
    with closing(sqlite3.connect(path)) as db:
        db.execute("ALTER TABLE session DROP COLUMN ticket")
        db.commit()
    LocalLogin(path, "Pi:n")


def test_a_dispatcher_logged_in_before_the_upgrade_loses_a_role_taken_back_with_internet(
    pi: TestClient, cloud: TestClient, pretend: PretendIdTickets, internet: Internet
) -> None:
    """KONTO-37, ID8 over an upgrade: Sara logged in on the revision before, and her page stays
    open. Its calls to Drift carry only the session; the ticket goes only to /api/hub."""
    pretend.roles = {str(AUTUMN): ["dispatcher"]}
    open_page = log_in_on_the_pi(pi, cloud, pretend)
    # Upgraded and disconnected: the session from before holds, without a new login.
    as_before_the_upgrade(pi)
    internet_is(False, internet, pi)
    assert open_page.get(f"{DRIFT}/clients").status_code == 200
    # ID takes the role back: the Pi cannot know, and the ticket holds.
    pretend.roles = {str(AUTUMN): []}
    assert open_page.get(f"{DRIFT}/clients").status_code == 200
    # Connected again: the role is gone, without a new login and without a new page.
    internet_is(True, internet, pi)
    assert open_page.get(f"{DRIFT}/clients").status_code == 403
    # Disconnected again, it does not come back.
    internet_is(False, internet, pi)
    assert open_page.get(f"{DRIFT}/clients").status_code == 403
    # The next page load brings the ticket: with internet the Pi asks ID, which still says no,
    # and then yes when ID gives the role back.
    internet_is(True, internet, pi)
    assert open_page.get("/api/hub").json()["may_run"] is False
    pretend.roles = {str(AUTUMN): ["dispatcher"]}
    assert open_page.get("/api/hub").json()["may_run"] is True
    assert open_page.get(f"{DRIFT}/clients").status_code == 200


def test_a_dispatcher_logged_in_before_the_upgrade_gets_the_role_from_id_at_the_next_page_load(
    pi: TestClient, cloud: TestClient, pretend: PretendIdTickets, internet: Internet
) -> None:
    """Without internet the Pi keeps the ticket's roles for a session from before the upgrade
    (KONTO-37). With internet it cannot ask ID for that session until the browser has shown the
    ticket again, at the next page load: until then the role is not taken on trust, and the page
    load asks ID, with no new login."""
    pretend.roles = {str(AUTUMN): ["dispatcher"]}
    open_page = log_in_on_the_pi(pi, cloud, pretend)
    as_before_the_upgrade(pi)
    internet_is(False, internet, pi)
    assert open_page.get(f"{DRIFT}/clients").status_code == 200
    internet_is(True, internet, pi)
    assert open_page.get(f"{DRIFT}/clients").status_code == 403
    seen = contract.HubInfo.model_validate(open_page.get("/api/hub").json())
    assert (seen.logged_in, seen.person, seen.may_run) == (True, "Provare Ett", True)
    assert open_page.get(f"{DRIFT}/clients").status_code == 200
    # From then on, the session has its ticket and follows ID like any other.
    pretend.roles = {str(AUTUMN): []}
    assert open_page.get(f"{DRIFT}/clients").status_code == 403

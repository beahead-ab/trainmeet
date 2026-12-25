"""Ett konto som tas bort medan träffens Pi saknar nät (KONTO-31, SYNK-12, #345).

The Pi cannot hear that an account is gone while it has no internet: the ticket holds, as for a
role taken back (KONTO-37). When contact returns the block comes before anything else: the person
is logged out, the old ticket never lets them in again, and their driver leaves the meet. A
cloud or an ID that does not answer counts as no contact. The two hubs and the pretend ID are
those of test_pi_ticket.py.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from pathlib import Path
from threading import Event
from typing import Any

import pytest
from fastapi.testclient import TestClient

from contracts.sync import PiRoles
from hub.app import create_app
from hub.build_info import BuildInfo
from hub.hubben import TICKET_COOKIE
from hub.local import LocalLogin, Person
from hub.pi_login import RolesFromId
from hub.tests.test_id_roles import AUTUMN
from hub.tests.test_pi_ticket import (  # noqa: F401 (fixtures)
    ID_PUBLIC,
    PI,
    Internet,
    PretendIdTickets,
    browser,
    cloud,
    internet,
    internet_is,
    log_in_on_the_pi,
    pi,
    pretend,
)
from hub.tests.test_planering import DRIFT, MEET
from hub.tests.test_synk import follow, follower
from synk.follower import Unreachable
from synk.link import Links, Reach

DRIVERS = f"{DRIFT}/drivers"


@pytest.fixture(autouse=True)
def at_once(pi: TestClient) -> None:  # noqa: F811
    """ID is asked again at the next round when it did not answer, instead of after a while."""
    follower(pi).accounts_retry = 0.0


def with_the_ticket(pi: TestClient, ticket: str) -> TestClient:  # noqa: F811
    later = browser(pi, PI)
    later.cookies.set(TICKET_COOKIE, ticket, path="/api/hub")
    return later


def comes_as_a_driver(pi: TestClient, person: TestClient) -> TestClient:  # noqa: F811
    """The person's phone at the meet, linked to the account (LOK-16)."""
    code = pi.get(f"{DRIVERS}/connect").json()["code"]
    joined = person.post(f"{DRIVERS}/join", json={"code": code, "name": "Anna", "level": "easy"})
    assert joined.status_code == 201, joined.text
    return person


def takes_a_service(person: TestClient) -> dict[str, Any]:
    offered = person.get(f"{DRIVERS}/services").json()["services"]
    service: dict[str, Any] = next(s["service"] for s in offered if s["driver"] is None)
    claimed = person.post(f"{DRIVERS}/claim", json=service)
    assert claimed.is_success, claimed.text
    return service


def test_an_account_removed_while_the_pi_was_away_is_shut_out_when_contact_returns(
    pi: TestClient,  # noqa: F811
    cloud: TestClient,  # noqa: F811
    pretend: PretendIdTickets,  # noqa: F811
    internet: Internet,  # noqa: F811
) -> None:
    pretend.roles = {str(AUTUMN): ["dispatcher"]}
    on_pi = log_in_on_the_pi(pi, cloud, pretend)
    ticket = str(on_pi.cookies.get(TICKET_COOKIE))
    comes_as_a_driver(pi, on_pi)
    service = takes_a_service(on_pi)
    internet_is(False, internet, pi)
    pretend.account_gone = True
    # The Pi cannot know: the person goes on with the ticket's role, as KONTO-37 says.
    assert on_pi.get(f"{DRIFT}/clients").status_code == 200
    assert on_pi.get(f"{DRIVERS}/me").status_code == 200
    # Contact again, and no page has asked for anything: the person is out all the same.
    internet_is(True, internet, pi)
    seen = on_pi.get("/api/hub").json()
    assert (seen["logged_in"], seen["person"], seen["ticket_name"]) == (False, None, None)
    assert on_pi.get(f"{DRIFT}/clients").status_code in (401, 403)
    assert on_pi.get(f"{DRIVERS}/me").status_code == 401, "the linked driver has left the meet"
    drivers = pi.get(DRIVERS).json()
    assert "Anna" not in json.dumps(drivers), "neither the name nor the profile is kept"
    # The service is free for someone else.
    other = browser(pi, PI)
    comes_as_a_driver(pi, other)
    assert other.post(f"{DRIVERS}/claim", json=service).is_success
    # Without internet again the ticket in the browser does not bring the person back.
    internet_is(False, internet, pi)
    later = with_the_ticket(pi, ticket)
    assert later.get("/api/hub").json()["ticket_name"] is None
    refused = later.post("/api/hub/id/again")
    assert refused.status_code == 401
    assert any(c.startswith(TICKET_COOKIE + '=""') for c in refused.headers.get_list("set-cookie"))


def test_the_block_comes_before_the_contact_counts(
    pi: TestClient,  # noqa: F811
    cloud: TestClient,  # noqa: F811
    pretend: PretendIdTickets,  # noqa: F811
    internet: Internet,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Both the round for the versions and the one that sends the run up may be the first to
    get through. Neither says that the Pi has contact before the accounts are asked for."""
    log_in_on_the_pi(pi, cloud, pretend)
    synk = follower(pi)
    order: list[str] = []
    heard, accounts = synk.links.heard, synk.accounts
    assert accounts is not None

    def hears(meet: str, now: datetime, problem: str | None = None) -> None:
        order.append("away" if problem else "contact")
        heard(meet, now, problem)

    def asks(reach: Reach) -> bool:
        order.append("accounts")
        return accounts(reach)

    monkeypatch.setattr(synk.links, "heard", hears)
    monkeypatch.setattr(synk, "accounts", asks)
    internet_is(False, internet, pi)
    internet.up = True
    synk.push()
    assert order[:3] == ["away", "accounts", "contact"]
    order.clear()
    internet_is(False, internet, pi)
    internet_is(True, internet, pi)
    assert order == ["away", "accounts", "contact"]
    # In contact, the accounts are not asked for again at every round.
    order.clear()
    synk.push()
    follow(pi)
    assert "accounts" not in order


def test_an_id_that_does_not_answer_is_no_contact(
    pi: TestClient,  # noqa: F811
    cloud: TestClient,  # noqa: F811
    pretend: PretendIdTickets,  # noqa: F811
    internet: Internet,  # noqa: F811
) -> None:
    """The cloud answers but ID does not: nothing is known, so the ticket holds. The Pi asks
    again, and the block comes when ID answers."""
    pretend.roles = {str(AUTUMN): ["dispatcher"]}
    on_pi = log_in_on_the_pi(pi, cloud, pretend)
    internet_is(False, internet, pi)
    pretend.account_gone = True
    pretend.answering = False
    internet_is(True, internet, pi)
    assert on_pi.get("/api/hub").json()["may_run"] is True
    assert on_pi.get(f"{DRIFT}/clients").status_code == 200
    pretend.answering = True
    follow(pi)
    assert on_pi.get("/api/hub").json()["logged_in"] is False
    assert on_pi.get(f"{DRIFT}/clients").status_code in (401, 403)


def test_the_block_holds_over_a_restart(
    pi: TestClient,  # noqa: F811
    cloud: TestClient,  # noqa: F811
    pretend: PretendIdTickets,  # noqa: F811
    internet: Internet,  # noqa: F811
    tmp_path: Path,
) -> None:
    pretend.roles = {str(AUTUMN): ["dispatcher"]}
    ticket = str(log_in_on_the_pi(pi, cloud, pretend).cookies.get(TICKET_COOKIE))
    pretend.account_gone = True
    internet_is(False, internet, pi)
    internet_is(True, internet, pi)
    restarted = TestClient(
        create_app(BuildInfo(version="0.1.0"), preview_db=tmp_path / "pi" / "p.db"), base_url=PI
    )
    later = with_the_ticket(restarted, ticket)
    assert later.get("/api/hub").json()["ticket_name"] is None
    assert later.post("/api/hub/id/again").status_code == 401


def test_the_account_is_gone_at_the_next_command_while_the_pi_has_internet(
    pi: TestClient,  # noqa: F811
    cloud: TestClient,  # noqa: F811
    pretend: PretendIdTickets,  # noqa: F811
) -> None:
    pretend.roles = {str(AUTUMN): ["dispatcher"]}
    on_pi = log_in_on_the_pi(pi, cloud, pretend)
    comes_as_a_driver(pi, on_pi)
    pretend.account_gone = True
    assert on_pi.get(f"{DRIFT}/clients").status_code in (401, 403)
    assert on_pi.get("/api/hub").json()["logged_in"] is False
    assert on_pi.get(f"{DRIVERS}/me").status_code == 401


def test_a_new_ticket_from_id_opens_the_pi_again(
    pi: TestClient,  # noqa: F811
    cloud: TestClient,  # noqa: F811
    pretend: PretendIdTickets,  # noqa: F811
    internet: Internet,  # noqa: F811
) -> None:
    """ID signs a ticket only for an account it has. A new login through the cloud therefore
    says that the person is there, whatever the Pi was told before."""
    log_in_on_the_pi(pi, cloud, pretend)
    pretend.account_gone = True
    internet_is(False, internet, pi)
    internet_is(True, internet, pi)
    pretend.account_gone = False
    pretend.roles = {str(AUTUMN): ["dispatcher"]}
    again = log_in_on_the_pi(pi, cloud, pretend)
    assert again.get("/api/hub").json()["may_run"] is True
    internet_is(False, internet, pi)
    later = with_the_ticket(pi, str(again.cookies.get(TICKET_COOKIE)))
    assert later.post("/api/hub/id/again").status_code == 200


def test_only_the_pi_with_its_key_asks_who_is_gone(
    pi: TestClient,  # noqa: F811
    cloud: TestClient,  # noqa: F811
    pretend: PretendIdTickets,  # noqa: F811
) -> None:
    asked = f"/api/sync/1/meets/{MEET}/id-people"
    body = {"issuer": ID_PUBLIC, "people": [pretend.subject]}
    assert cloud.post(asked, json=body).status_code == 401
    key = follower(pi).links.reaches()[0].key
    as_pi = {"Authorization": f"Bearer {key}", "TrainMeet-Sync": "trainmeet.sync/1"}
    assert cloud.post(asked, json=body, headers=as_pi).json() == {"gone": []}
    pretend.account_gone = True
    assert cloud.post(asked, json=body, headers=as_pi).json() == {"gone": [pretend.subject]}
    # The accounts of another TrainMeet ID, such as the test environment's, are not this one's.
    another = {**body, "issuer": "https://ett-annat.example.test"}
    assert cloud.post(asked, json=another, headers=as_pi).json() == {"gone": []}
    too_many = {**body, "people": [pretend.subject] * 501}
    assert cloud.post(asked, json=too_many, headers=as_pi).status_code == 422


class Wire:
    """The Pi's calls for one session's roles, answered as the test says."""

    def __init__(self) -> None:
        self.calls = 0
        self.asked = Event()
        self.answer = Event()
        self.reachable = True
        self.roles: dict[str, list[str]] = {}

    def __call__(
        self, method: str, url: str, headers: Mapping[str, str], body: bytes | None, timeout: float
    ) -> tuple[int, bytes]:
        self.calls += 1
        self.asked.set()
        assert self.answer.wait(10)
        if not self.reachable:
            raise Unreachable()
        return 200, PiRoles(roles=self.roles).model_dump_json().encode()


def asking(tmp_path: Path, wire: Wire, monkeypatch: pytest.MonkeyPatch) -> tuple[Any, str]:
    login = LocalLogin(tmp_path / "hubben.sqlite3", "Pi:n")
    links = Links(tmp_path / "synk.sqlite3")
    monkeypatch.setattr(links, "reaches", lambda: [Reach(MEET, "http://moln", "nyckel")])
    roles = RolesFromId(login, links, lambda: MEET, wire)
    monkeypatch.setattr(roles, "online", lambda meet: True)
    person = Person("6f1f7a0e-0000-4000-8000-000000000001", "Provare Ett")
    held = {str(AUTUMN): ["dispatcher"]}
    return roles, login.log_in_with_ticket(person, held, "biljett", datetime.now(UTC))


def test_a_command_at_the_same_time_waits_for_ids_answer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Two commands from one page: the second does not go through with the old role while the
    first asks ID, and ID is asked once."""
    wire = Wire()
    wire.roles = {str(AUTUMN): []}
    roles, token = asking(tmp_path, wire, monkeypatch)

    def held() -> set[str]:
        roles(token)
        found = roles.login.ticket_roles(token) or {}
        return set(found.get(str(AUTUMN), set()))

    with ThreadPoolExecutor(2) as pool:
        first = pool.submit(held)
        assert wire.asked.wait(10)
        second = pool.submit(held)
        with pytest.raises(TimeoutError):
            second.result(timeout=0.3)
        wire.answer.set()
        assert (first.result(10), second.result(10)) == (set(), set())
    assert wire.calls == 1


def test_a_call_that_does_not_get_through_is_no_answer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The first call after a break may fail. It must not count as ID's answer for the thirty
    seconds an answer holds."""
    wire = Wire()
    wire.answer.set()
    wire.reachable = False
    roles, token = asking(tmp_path, wire, monkeypatch)
    roles(token)
    roles(token)
    assert wire.calls == 1, "a short pause, so that a page is not held up at every call"
    assert roles.login.ticket_roles(token) == {str(AUTUMN): {"dispatcher"}}
    roles.pause = 0.0
    wire.reachable = True
    wire.roles = {str(AUTUMN): []}
    roles(token)
    assert wire.calls == 2
    assert roles.login.ticket_roles(token) == {str(AUTUMN): set()}
    roles(token)
    assert wire.calls == 2, "an answer holds for thirty seconds"

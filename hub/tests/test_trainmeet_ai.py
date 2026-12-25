"""TrainMeets AI i Hubben (#79, TOKEN-28, TK7, TK12, TK16).

In the cloud hub, someone logged in with TrainMeet ID may let TrainMeets AI write down a scanned
file: the hub says where the pages go and whose balance pays before anything is sent, reserves
each page in ID and lets the meter in ID read it. A pretend ID answers the balance and the meter
(hub/tests/test_id_roles.py); no AI is called.
"""

from __future__ import annotations

import json
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from threading import Barrier
from typing import Any
from unittest.mock import patch

import httpx
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from contracts import planning
from contracts.tokens import (
    TRAINMEET_AI_REVISION,
    MeterAnswer,
    TokenBalance,
    TokenOwner,
    TokenOwnerKind,
    TokenReservation,
    TokenReservationState,
)
from hub.id_tokens import IdTokens, ShownBalance
from hub.tests.test_id_login import ISSUER
from hub.tests.test_id_roles import (
    API,
    AUTUMN,
    SETTINGS,
    PretendIdApi,
    make_meet,
)
from hub.tests.test_planering import varnamo_plan
from integrationer import ai, scanned
from integrationer.ai import drawn
from integrationer.tests.test_scanned import transcript
from planering.store import Planning

CLUB = uuid.UUID(int=1)


@dataclass
class PretendIdMeter(PretendIdApi):
    """ID's balance and meter too: one balance per owner, and a transcription for each read."""

    available: dict[str, int] = field(default_factory=dict)
    reserved: list[dict[str, Any]] = field(default_factory=list)
    reads: list[dict[str, Any]] = field(default_factory=list)
    text: str = ""
    failing: bool = False

    own_ai: str | None = None
    revision: str = "egen-a"
    change_before: str = ""
    returned: list[str] = field(default_factory=list)
    paid: dict[str, dict[str, Any]] = field(default_factory=dict)
    lost: bool = False
    expired: bool = False

    def balance(self, owner: TokenOwner) -> TokenBalance:
        key = f"{owner.kind}:{owner.id}"
        title = "Västby MJK" if owner.kind == "club" else "Provare Ett"
        left = self.available.setdefault(key, 300 if owner.kind == "club" else 100)
        return TokenBalance(
            owner=owner,
            title=title,
            free_left=left,
            free_monthly=300 if owner.kind == "club" else 100,
            bought=0,
            reserved=0,
            available=left,
            month="2026-11",
            own_ai=self.own_ai if owner.kind == "club" else None,
            ai_revision=self.revision
            if self.own_ai and owner.kind == "club"
            else TRAINMEET_AI_REVISION,
        )

    def handle(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if request.url.host != "id-api" or not path.startswith(
            ("/api/id/1/apps/tokens", "/api/id/1/apps/meter")
        ):
            return super().handle(request)
        assert request.headers["authorization"] == "Bearer app-token"
        if path.endswith("/answer"):
            if self.expired:
                return httpx.Response(410, json={})
            return httpx.Response(200, json=self.paid[path.split("/")[-2]])
        if request.method == "GET":
            kind, _, ident = request.url.params["owner"].partition(":")
            owner = TokenOwner.model_validate({"kind": kind, "id": ident})
            return httpx.Response(200, json=self.balance(owner).model_dump(mode="json"))
        if path.endswith("/return"):
            ident = path.split("/")[-2]
            if ident in self.paid:
                return httpx.Response(409, json={})
            if ident not in self.returned:
                self.returned.append(ident)
                order = self.reserved[-1]
                payer = TokenOwner.model_validate(order["owner"])
                self.available[f"{payer.kind}:{payer.id}"] += order["amount"]
            return httpx.Response(200, json={})
        asked: dict[str, Any] = json.loads(request.content)
        if self.change_before and path.endswith("/" + self.change_before):
            self.own_ai = "ny-modell"
            return httpx.Response(409, json={"message": "Villkoren har ändrats."})
        if path.endswith("/reservations"):
            self.reserved.append(asked)
            owner = TokenOwner.model_validate(asked["owner"])
            self.available[f"{owner.kind}:{owner.id}"] -= asked["amount"]
            held = self.reservation(owner, asked["amount"])
            held["ai_revision"] = asked.get("ai_revision")
            return httpx.Response(201, json=held)
        if path.endswith("/meter"):
            self.reads.append(asked)
            if self.failing:
                return httpx.Response(
                    502,
                    json={
                        "code": "unavailable",
                        "message": "TrainMeets AI svarar inte just nu. Inget drogs.",
                    },
                )
            owner = TokenOwner.model_validate(self.reserved[-1]["owner"])
            amount = self.reserved[-1]["amount"]
            drawn = self.reservation(owner, amount)
            drawn.update(id=asked["reservation"], state="drawn", drawn=amount)
            answer = MeterAnswer(
                text=self.text,
                cost=amount,
                model="anthropic.claude-sonnet-5-5",
                reservation=TokenReservation.model_validate(drawn),
            )
            self.paid[asked["reservation"]] = answer.model_dump(mode="json")
            if self.lost:
                raise httpx.ReadTimeout("Tappat svar.")
            return httpx.Response(200, json=answer.model_dump(mode="json"))
        return httpx.Response(
            200, json=self.reservation(TokenOwner(kind=TokenOwnerKind.CLUB, id=CLUB), 12)
        )

    def reservation(self, owner: TokenOwner, amount: int) -> dict[str, Any]:
        now = datetime(2026, 11, 18, 3, 0, tzinfo=UTC)
        return TokenReservation(
            id=uuid.uuid4(),
            owner=owner,
            amount=amount,
            state=TokenReservationState.HELD,
            what="En sida",
            at=now,
            expires=now + timedelta(minutes=30),
            balance=self.balance(owner),
        ).model_dump(mode="json")


def hub_with(
    pretend: PretendIdMeter, tmp_path: Any, *, restart: bool = False
) -> tuple[TestClient, TestClient]:
    from hub.app import create_app
    from hub.build_info import BuildInfo
    from hub.tests.test_id_login import PIN, PUBLIC, back, to_id

    made = create_app(
        BuildInfo(version="0.1.0"),
        preview_db=tmp_path / "p.db",
        id_settings=SETTINGS,
        id_http=httpx.Client(transport=httpx.MockTransport(pretend.handle)),
    )
    owner = TestClient(made, base_url=PUBLIC, follow_redirects=False)
    if not restart:
        assert owner.post("/api/hub/setup", json={"name": "Molnet", "pin": PIN}).status_code == 201
    person = TestClient(made, base_url=PUBLIC, follow_redirects=False)
    assert back(person, to_id(person, pretend)).status_code == 303
    return owner, person


PHOTO = drawn("1234")


def send(
    client: TestClient,
    meet: str,
    ai: str | None = None,
    *,
    kind: str = "lists",
    quote: str | None = None,
    rewrite: int | None = None,
) -> httpx.Response:
    params = {"name": "Lekby.png"}
    if rewrite:
        params["rewrite"] = str(rewrite)
    headers = {"Content-Type": "application/octet-stream"}
    if ai:
        params |= {"transcribe": kind, "ai": ai}
        if quote is None:
            quote = send(client, meet, kind=kind, rewrite=rewrite).headers["X-TrainMeet-Quote"]
        if quote:
            headers["X-TrainMeet-Quote"] = quote
    elif kind != "lists":
        params["quote_for"] = kind
    answer: httpx.Response = client.post(
        f"{API}/meets/{meet}/sources",
        params=params,
        content=PHOTO,
        headers=headers,
    )
    return answer


def test_parallel_imports_and_duplicate_pages_share_one_answer(tmp_path: Any) -> None:
    pretend = PretendIdMeter(text=transcript(varnamo_plan(), "Lek", "Lek Lekby"))
    pretend.roles = {str(AUTUMN): ["organizer"]}
    _, first = hub_with(pretend, tmp_path)
    meet = planning.Draft.model_validate(make_meet(first).json()).meet.id
    _, second = hub_with(pretend, tmp_path, restart=True)
    page = scanned.pages(PHOTO, "bild.png")[0]
    ready = Barrier(2, timeout=10)
    locking = Planning.writing_page

    def together(store: Planning, work: str) -> Any:
        ready.wait()
        return locking(store, work)

    with patch.object(scanned, "pages", return_value=[page, page]):
        quote = send(first, meet).headers["X-TrainMeet-Quote"]
        with patch.object(Planning, "writing_page", together), ThreadPoolExecutor(2) as pool:
            tasks = [
                pool.submit(send, client, meet, "trainmeet", quote=quote)
                for client in (first, second)
            ]
            a, b = [task.result() for task in tasks]
    assert a.status_code == b.status_code == 201, (a.text[:160], b.text[:160])
    assert a.json()["report"] == b.json()["report"]
    assert len(pretend.reserved) == len(pretend.reads) == len(pretend.paid) == 1
    assert pretend.available[f"club:{CLUB}"] == 288


@pytest.mark.parametrize("cut", ["response", "commit", "expired"])
def test_paid_page_survives_restart_before_local_save(tmp_path: Any, cut: str) -> None:
    pretend = PretendIdMeter(text=transcript(varnamo_plan(), "Lek", "Lek Lekby"))
    pretend.roles = {str(AUTUMN): ["organizer"]}
    pretend.available[f"club:{CLUB}"] = 12
    _, first = hub_with(pretend, tmp_path)
    meet = planning.Draft.model_validate(make_meet(first).json()).meet.id
    if cut == "response":
        pretend.lost = True
        assert send(first, meet, "trainmeet").status_code == 503
        pretend.lost = False
    else:
        with (
            patch.object(Planning, "keep_transcript", side_effect=OSError("avbrott")),
            pytest.raises(OSError),
        ):
            send(first, meet, "trainmeet")
    assert pretend.available[f"club:{CLUB}"] == 0
    _, again = hub_with(pretend, tmp_path, restart=True)
    pretend.expired = cut == "expired"
    quote = send(again, meet)
    assert quote.status_code == 202
    if pretend.expired:
        assert quote.headers["X-TrainMeet-Expired"] == "1"
        assert send(again, meet, "trainmeet").status_code == 202
        assert send(again, meet, rewrite=1).json()["trainmeet_ai"]["price"] == 12
    else:
        assert quote.json()["saved"] == 1 and quote.json()["trainmeet_ai"]["price"] == 0
        assert send(again, meet, "trainmeet").status_code == 201
    assert len(pretend.reserved) == len(pretend.reads) == len(pretend.paid) == 1


def test_only_an_explicit_new_read_has_a_new_charge_and_preview(tmp_path: Any) -> None:
    pretend = PretendIdMeter(text=transcript(varnamo_plan(), "Lek", "Lek Lekby"))
    pretend.roles = {str(AUTUMN): ["organizer"]}
    _, client = hub_with(pretend, tmp_path)
    meet = planning.Draft.model_validate(make_meet(client).json()).meet.id
    first = send(client, meet, "trainmeet").json()
    original = first["source"]["id"]
    assert send(client, meet).json()["saved"] == 1
    other = pretend.meet
    with patch.object(
        pretend, "meet", side_effect=lambda m: {**other(m), "club": str(uuid.UUID(int=2))}
    ):
        assert send(client, meet).json()["saved"] == 0
    assert send(client, meet, kind="graph").json()["saved"] == 0
    old_quote = send(client, meet).headers["X-TrainMeet-Quote"]
    new_quote = send(client, meet, "trainmeet", rewrite=1, quote=old_quote)
    assert new_quote.status_code == 202 and new_quote.json()["trainmeet_ai"]["price"] == 12
    assert len(pretend.reads) == 1
    fresh = send(client, meet, "trainmeet", rewrite=1).json()["source"]["id"]
    assert fresh != original and len({o["key"] for o in pretend.reserved}) == 2
    latest = send(client, meet, "trainmeet", rewrite=1).json()
    assert latest["source"]["id"] == fresh
    assert (
        client.post(
            f"{API}/meets/{meet}/sources/{original}/apply", json=first["review"]
        ).status_code
        == 409
    )
    assert (
        client.post(f"{API}/meets/{meet}/sources/{fresh}/apply", json=latest["review"]).status_code
        == 200
    )
    assert send(client, meet, "trainmeet").json()["source"]["id"] == fresh
    assert len(pretend.reads) == len(pretend.paid) == 2


def test_quote_counts_only_the_distinct_pages_that_the_format_reads(tmp_path: Any) -> None:
    pretend = PretendIdMeter()
    pretend.roles = {str(AUTUMN): ["organizer"]}
    _, person = hub_with(pretend, tmp_path)
    meet = planning.Draft.model_validate(make_meet(person).json()).meet.id
    pages = [scanned.pages(drawn(str(i)), "bild.png")[0] for i in range(1234, 1237)]
    with patch.object(scanned, "pages", return_value=pages):
        for kind, count in (("lists", 3), ("picture", 1), ("graph", 3)):
            quote = send(person, meet, kind=kind).json()
            assert quote["pages"] == count and quote["saved"] == 0
            assert quote["trainmeet_ai"]["price"] == count * 12
    with patch.object(scanned, "pages", return_value=[pages[0], pages[0]]):
        quote = send(person, meet, kind="graph").json()
        assert quote["pages"] == 1 and quote["trainmeet_ai"]["price"] == 12
    assert pretend.reserved == [] and pretend.reads == []


def test_price_and_recipient_follow_the_format_and_require_new_consent(tmp_path: Any) -> None:
    pretend = PretendIdMeter(text=transcript(varnamo_plan(), "Lek", "Lek Lekby"))
    pretend.roles = {str(AUTUMN): ["organizer"]}
    _, person = hub_with(pretend, tmp_path)
    meet = planning.Draft.model_validate(make_meet(person).json()).meet.id
    lists = send(person, meet).headers["X-TrainMeet-Quote"]
    for kind in ("picture", "graph"):
        asked = send(person, meet, kind=kind)
        assert asked.status_code == 202
        assert asked.headers["X-TrainMeet-Quote-For"] == kind
        assert asked.headers["X-TrainMeet-Quote"] != lists
        assert send(person, meet, "trainmeet", kind=kind, quote=lists).status_code == 202

    assert send(person, meet, "trainmeet", quote="").status_code == 202
    pretend.own_ai = "egen-modell"
    own = send(person, meet, "trainmeet", quote=lists)
    assert own.status_code == 202
    assert own.json()["trainmeet_ai"]["price"] == 0
    pretend.own_ai = None
    changed = send(person, meet, "trainmeet", quote=own.headers["X-TrainMeet-Quote"])
    assert changed.status_code == 202
    assert changed.json()["trainmeet_ai"]["price"] == 12
    assert pretend.reserved == [] and pretend.reads == []
    confirmed = send(person, meet, "trainmeet", quote=changed.headers["X-TrainMeet-Quote"])
    assert confirmed.status_code == 201
    assert len(pretend.reads) == 1
    assert send(person, meet).json()["saved"] == 1
    for kind in ("graph", "picture"):
        fresh = send(person, meet, kind=kind).json()
        assert fresh["saved"] == 0 and fresh["trainmeet_ai"]["price"] == 12


def test_id_stops_a_change_after_the_hubs_check(tmp_path: Any) -> None:
    for stop in ("reservations", "meter"):
        pretend = PretendIdMeter(change_before=stop)
        pretend.roles = {str(AUTUMN): ["organizer"]}
        _, person = hub_with(pretend, tmp_path / stop)
        meet = planning.Draft.model_validate(make_meet(person).json()).meet.id
        fresh = send(person, meet, "trainmeet")
        assert fresh.status_code == 202
        assert fresh.json()["trainmeet_ai"]["own_ai"] == "ny-modell"
        assert fresh.json()["trainmeet_ai"]["price"] == 0
        assert pretend.reads == [] and pretend.available[f"club:{CLUB}"] == 300
        assert len(pretend.reserved) == len(pretend.returned) == int(stop == "meter")


def test_payer_identity_and_price_are_part_of_the_consent(tmp_path: Any) -> None:
    pretend = PretendIdMeter()
    pretend.roles = {str(AUTUMN): ["organizer"]}
    _, person = hub_with(pretend, tmp_path)
    meet = planning.Draft.model_validate(make_meet(person).json()).meet.id
    before = send(person, meet)
    old = before.headers["X-TrainMeet-Quote"]
    info = pretend.meet
    # Same title and balance on a different club are not the same payer.
    with patch.object(
        pretend, "meet", side_effect=lambda m: {**info(m), "club": str(uuid.UUID(int=2))}
    ):
        changed = send(person, meet, "trainmeet", quote=old)
        assert changed.status_code == 202 and changed.json() == before.json()
        assert changed.headers["X-TrainMeet-Quote"] != old
    with patch("hub.planering_api.TOKENS_PER_PAGE", 15):
        different = send(person, meet, "trainmeet", quote=old)
        assert different.status_code == 202 and different.json()["trainmeet_ai"]["price"] == 15
    assert not pretend.reserved and not pretend.reads


def test_different_recipient_same_model_needs_consent_again(tmp_path: Any) -> None:
    pretend = PretendIdMeter(own_ai="modellen", text=transcript(varnamo_plan(), "Lek", "Lek Lekby"))
    pretend.roles = {str(AUTUMN): ["organizer"]}
    _, person = hub_with(pretend, tmp_path)
    meet = planning.Draft.model_validate(make_meet(person).json()).meet.id
    first = send(person, meet)
    pretend.revision = "egen-b"
    other = send(person, meet, "trainmeet", quote=first.headers["X-TrainMeet-Quote"])
    assert other.status_code == 202
    assert (
        first.json() == other.json()
        and first.headers["X-TrainMeet-Quote"] != other.headers["X-TrainMeet-Quote"]
    )
    assert not pretend.reserved and not pretend.reads
    assert (
        send(person, meet, "trainmeet", quote=other.headers["X-TrainMeet-Quote"]).status_code == 201
    )
    assert [r["ai_revision"] for r in pretend.reserved] == ["egen-b"]


def test_new_terms_halfway_only_quote_the_remaining_page(tmp_path: Any) -> None:
    pretend = PretendIdMeter(own_ai="modellen", text=transcript(varnamo_plan(), "Lek", "Lek Lekby"))
    pretend.roles = {str(AUTUMN): ["organizer"]}
    _, person = hub_with(pretend, tmp_path)
    meet = planning.Draft.model_validate(make_meet(person).json()).meet.id
    pages = [scanned.pages(drawn(str(i)), "bild.png")[0] for i in (1234, 5678)]
    balance = pretend.balance

    def changed(owner: TokenOwner) -> TokenBalance:
        if pretend.reads:
            pretend.own_ai = None
        return balance(owner)

    with (
        patch.object(scanned, "pages", return_value=pages),
        patch.object(pretend, "balance", side_effect=changed),
    ):
        original = send(person, meet).headers["X-TrainMeet-Quote"]
        second = send(person, meet, "trainmeet", quote=original)
        assert second.status_code == 202, second.text
        quote = planning.AiPages.model_validate(second.json())
        assert (quote.saved, quote.pages) == (1, 2)
        assert quote.trainmeet_ai is not None and quote.trainmeet_ai.price == 12
        assert send(person, meet, "trainmeet", quote=original).status_code == 202
        assert len(pretend.reads) == 1 and [r["amount"] for r in pretend.reserved] == [0]
        send(person, meet, "trainmeet", quote=second.headers["X-TrainMeet-Quote"])
        assert len(pretend.reads) == 2
        assert [r["amount"] for r in pretend.reserved] == [0, 12]


def test_the_club_pays_for_trainmeets_ai_after_being_told(tmp_path: Any) -> None:
    """TK12, TK16, TOKEN-28: the price, where the pages go and who pays, before anything is
    sent; the meet in ID belongs to the club, so the club's balance pays."""
    pretend = PretendIdMeter(text=transcript(varnamo_plan(), "Lek", "Lek Lekby"))
    pretend.roles = {str(AUTUMN): ["organizer"]}
    owner, person = hub_with(pretend, tmp_path)
    meet = planning.Draft.model_validate(make_meet(person).json()).meet.id

    asked = send(person, meet)
    assert asked.status_code == 202, asked.text
    offer = planning.AiPages.model_validate(asked.json()).trainmeet_ai
    assert offer == planning.TrainMeetAi(payer="Västby MJK", available=300, price=12)
    assert pretend.reserved == [] and pretend.reads == [], "nothing before the planner says so"
    # The hub's PIN is not a person in ID: no TrainMeets AI, only its own.
    assert planning.AiPages.model_validate(send(owner, meet).json()).trainmeet_ai is None

    written = send(person, meet, "trainmeet")
    assert written.status_code == 201, written.text
    seen = planning.ImportPreview.model_validate(written.json())
    assert seen.source.kind == planning.SourceKind.STATION_LISTS
    assert [(r["owner"], r["amount"]) for r in pretend.reserved] == [
        ({"kind": "club", "id": str(CLUB)}, 12)
    ]
    assert pretend.reads[0]["images"][0]["media_type"] == "image/png"
    # Written down once, the page is kept: the same file again costs nothing.
    again = planning.AiPages.model_validate(send(person, meet).json())
    assert (again.saved, again.trainmeet_ai and again.trainmeet_ai.price) == (1, 0)
    assert send(person, meet, "trainmeet").status_code == 201
    assert len(pretend.reads) == 1


def test_without_tokens_or_an_answer_the_planner_is_told(tmp_path: Any) -> None:
    """TOKEN-04: when the balance does not cover the pages, buy more or use one's own AI; when
    the AI does not answer, nothing is drawn."""
    pretend = PretendIdMeter(text="")
    pretend.roles = {str(AUTUMN): ["organizer"]}
    _, person = hub_with(pretend, tmp_path)
    meet = planning.Draft.model_validate(make_meet(person).json()).meet.id
    pretend.available[f"club:{CLUB}"] = 5
    short = send(person, meet, "trainmeet")
    assert short.status_code == 402
    assert short.json()["detail"] == (
        "Saldot räcker inte: 5 tokens kvar, 12 behövs. Köp fler eller använd egen AI."
    )
    assert pretend.reserved == []

    pretend.available[f"club:{CLUB}"] = 300
    pretend.failing = True
    failed = send(person, meet, "trainmeet")
    assert failed.status_code == 502
    assert failed.json()["detail"] == "TrainMeets AI svarar inte just nu. Inget drogs."


def test_the_clubs_own_ai_reads_for_nothing(tmp_path: Any) -> None:
    """TK4, TOKEN-03: the club has its own AI on its account in ID: the pages cost no tokens."""
    pretend = PretendIdMeter(
        text=transcript(varnamo_plan(), "Lek", "Lek Lekby"), own_ai="en-modell"
    )
    pretend.roles = {str(AUTUMN): ["organizer"]}
    _, person = hub_with(pretend, tmp_path)
    meet = planning.Draft.model_validate(make_meet(person).json()).meet.id
    offer = planning.AiPages.model_validate(send(person, meet).json()).trainmeet_ai
    assert offer is not None and (offer.price, offer.own_ai) == (0, "en-modell")
    pretend.available[f"club:{CLUB}"] = 0
    assert send(person, meet, "trainmeet").status_code == 201, "no tokens needed"


def test_the_header_shows_the_persons_balance_from_id(tmp_path: Any) -> None:
    """TOKEN-01: Se saldot i kontomenyn, with the way to Tokens in ID. The hub's PIN is no
    person in ID, and has no balance."""
    pretend = PretendIdMeter()
    owner, person = hub_with(pretend, tmp_path)
    info = person.get("/api/hub").json()
    assert (info["tokens"], info["tokens_url"]) == (100, f"{ISSUER.split('/realms/')[0]}/tokens")
    assert info["help_url"] == f"{ISSUER.split('/realms/')[0]}/hjalp"
    owner_info = owner.get("/api/hub").json()
    assert (owner_info["tokens"], owner_info["tokens_url"], owner_info["help_url"]) == (
        None,
        None,
        None,
    )


def test_the_balance_is_asked_of_id_at_most_once_a_minute() -> None:
    """The header asks the hub often; ID is asked once a minute per person, and a balance that
    is not answered is left out."""
    asked: list[str] = []
    now = [0.0]

    class Tokens:
        down = False

        def balance(self, person: str, owner: TokenOwner) -> TokenBalance:
            asked.append(person)
            if self.down:
                raise HTTPException(503, "ID svarar inte.")
            return PretendIdMeter().balance(owner)

    tokens = Tokens()
    shown = ShownBalance(tokens, clock=lambda: now[0])  # type: ignore[arg-type]
    me = str(uuid.UUID(int=7))
    assert (shown(me), shown(me)) == (100, 100)
    assert asked == [me]
    now[0] = 61.0
    tokens.down = True
    assert shown(me) is None and len(asked) == 2
    assert shown("inte-ett-id") is None


def test_the_header_shows_what_was_drawn_at_once() -> None:
    """When the person's own balance pays, the header shows it after the reading, not a
    minute later."""
    pretend = PretendIdMeter(text="Lekby 07.12")

    class Roles:
        def call(self, method: str, path: str, **asked: Any) -> httpx.Response:
            request = httpx.Request(
                method,
                f"http://id-api:8080/api/id/1/apps/{path}",
                params=asked.get("params"),
                json=asked.get("body"),
                headers={"Authorization": "Bearer app-token"},
            )
            return pretend.handle(request)

    tokens = IdTokens(Roles())  # type: ignore[arg-type]
    me = str(uuid.UUID(int=7))
    mine = TokenOwner(kind=TokenOwnerKind.PERSON, id=uuid.UUID(me))
    assert tokens.shown(me) == 100
    tokens.read(me, mine, "Skriv av.", ai.Image("image/png", PHOTO), "En sida", 400)
    assert tokens.shown(me) == 88

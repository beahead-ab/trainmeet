"""Överlåtelse (CAT-216, C26): the vehicle moves when the new owner accepts.

The card and the pictures follow. The note, the place and the tag do not. The id stays.
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from psycopg.types.json import Jsonb

from catalog.app import create_app
from catalog.db import Database
from catalog.fleet import Fleet
from catalog.login import TRIAL_ACCOUNTS
from catalog.settings import Settings
from catalog.tests.test_id_login import PUBLIC, PretendId, back_from_id, id_settings, to_id
from catalog.transfer import address_hash
from contracts.catalog import CatalogVersion

API = "/api/catalog/1"
PEPPER = b"pepper-for-transfer-tests-0123456789"
A = TRIAL_ACCOUNTS[0]
B = TRIAL_ACCOUNTS[1]
C = TRIAL_ACCOUNTS[2]
NOTE = "hemlig anteckning"
PLACE = "Låda 3"
NOTICE = "vid växeln"
LOCO = {
    "status": "ready",
    "kind": "locomotive",
    "litt": "Rc6",
    "number": "1340",
    "operator": "SJ",
    "epoch": "IV",
    "scale": "H0",
    "dcc_address": "1340",
    "functions": [{"number": 0, "name": "Ljus"}],
}


def make_app(database_url: str, tmp_path: Path, *, pepper: bytes | None = PEPPER) -> TestClient:
    settings = Settings(
        database_url=database_url,
        migrate="auto",
        trial_login=True,
        web_dir=tmp_path,
        simulated_tags=True,
        flytt_pepper=pepper,
        build=CatalogVersion(version="0.1.0"),
    )
    return TestClient(create_app(settings))


def log_in(client: TestClient, letter: str) -> None:
    account = TRIAL_ACCOUNTS["ABCD".index(letter)]
    assert client.post(API + "/trial/login", json={"account": str(account.id)}).status_code == 200


@pytest.fixture
def pair(database_url: str, tmp_path: Path) -> Iterator[tuple[TestClient, TestClient]]:
    with make_app(database_url, tmp_path) as owner, make_app(database_url, tmp_path) as other:
        log_in(owner, "A")
        log_in(other, "B")
        yield owner, other


def db_of(client: TestClient) -> Database:
    database: Database = client.app.state.db  # type: ignore[attr-defined]
    return database


def add(client: TestClient, **fields: Any) -> dict[str, Any]:
    answer = client.post(API + "/vehicles", json={**LOCO, **fields})
    assert answer.status_code == 201, answer.text
    body: dict[str, Any] = answer.json()
    return body


def offer(client: TestClient, vehicle: dict[str, Any], **body: Any) -> Any:
    return client.post(
        f"{API}/vehicles/{vehicle['id']}/transfer",
        json={"version": vehicle["version"], **body},
    )


def problem(answer: Any) -> tuple[int, str]:
    return answer.status_code, answer.json()["code"]


def test_nothing_moves_until_the_new_owner_accepts(
    pair: tuple[TestClient, TestClient], database_url: str, tmp_path: Path
) -> None:
    owner, other = pair
    vehicle = add(owner, note=NOTE)
    made = offer(owner, vehicle, to=str(B.id))
    assert made.status_code == 200, made.text
    assert made.json()["status"] == "pending"
    assert made.json()["to_name"] == "Provkonto B"
    # The same offer again is the same offer, and the vehicle is unchanged.
    again = offer(owner, vehicle, to=str(B.id))
    assert again.json()["id"] == made.json()["id"]
    still = owner.get(f"{API}/vehicles/{vehicle['id']}").json()
    assert (still["version"], still["note"], still["id"]) == (1, NOTE, vehicle["id"])
    assert problem(other.get(f"{API}/vehicles/{vehicle['id']}")) == (404, "not_found")
    waiting = other.get(API + "/transfers").json()
    assert len(waiting) == 1
    assert set(waiting[0]) == {
        "id",
        "from_name",
        "litt",
        "number",
        "kind",
        "operator",
        "scale",
        "thumbnail",
        "created_at",
    }
    assert waiting[0]["from_name"] == "Provkonto A"
    assert NOTE not in other.get(API + "/transfers").text
    # Someone else cannot answer it, and a second offer waits. A second app, so closing
    # it does not close the first one's pool.
    with make_app(database_url, tmp_path / "tredje") as third:
        log_in(third, "C")
        assert problem(third.post(f"{API}/transfers/{made.json()['id']}/accept")) == (
            404,
            "not_found",
        )
    assert problem(offer(owner, vehicle, to=str(C.id))) == (409, "transfer_pending")
    assert problem(offer(owner, vehicle, to=str(A.id))) == (422, "transfer_self")
    stale = owner.post(
        f"{API}/vehicles/{vehicle['id']}/transfer", json={"version": 9, "to": str(B.id)}
    )
    assert problem(stale) == (409, "changed")


def test_accepting_keeps_the_card_and_the_pictures_and_drops_note_place_and_tag(
    pair: tuple[TestClient, TestClient],
) -> None:
    owner, other = pair
    box = owner.post(API + "/places", json={"name": PLACE}).json()
    vehicle = add(owner, note=NOTE, place=box["id"])
    tag = owner.post(API + "/tags/simulated").json()
    linked = owner.post(
        f"{API}/tags/{tag['uid']}/link", json={"vehicle": vehicle["id"], "confirm": True}
    )
    assert linked.status_code == 200, linked.text
    meet = owner.post(API + "/meets", json={"name": "Höstträffen", "date": "2026-12-01"})
    assert meet.status_code == 201, meet.text
    packed = owner.post(
        f"{API}/meets/{meet.json()['id']}/vehicles", json={"vehicles": [vehicle["id"]]}
    )
    assert packed.status_code == 200, packed.text
    database = db_of(owner)
    picture = uuid.uuid4()
    prototype = uuid.uuid4()
    revision = uuid.uuid4()
    with database.transaction() as conn:
        conn.execute(
            "INSERT INTO picture (id, vehicle_id, owner_id, position, is_main, width, height, "
            "display_key, thumb_key, bytes, uploaded_by) "
            "VALUES (%s, %s, %s, 0, true, 10, 10, %s, %s, 100, %s)",
            (picture, vehicle["id"], A.id, f"d-{picture}", f"t-{picture}", A.id),
        )
        conn.execute(
            "INSERT INTO vehicle_notice (id, vehicle_id, text) VALUES (%s, %s, %s)",
            (uuid.uuid4(), vehicle["id"], NOTICE),
        )
        conn.execute(
            "UPDATE vehicle SET legacy = %s WHERE id = %s",
            (Jsonb({"Löb": "14,5 m"}), vehicle["id"]),
        )
        conn.execute(
            "INSERT INTO prototype (id, status, current_revision) VALUES (%s, 'reviewed', 1)",
            (prototype,),
        )
        conn.execute(
            "INSERT INTO prototype_revision (id, prototype_id, number, name, kind, profile, "
            "fields, source_kind, source, created_by, review, reviewer, reviewed_at) "
            "VALUES (%s, %s, 1, 'Rc6', 'locomotive', 'SE', '{}', 'owner', 'prov', %s, "
            "'reviewed', %s, now())",
            (revision, prototype, A.id, A.id),
        )
        conn.execute(
            "UPDATE vehicle SET prototype_id = %s, prototype_revision = 1, "
            "prototype_snapshot = %s WHERE id = %s",
            (
                prototype,
                Jsonb({"name": "Rc6", "profile": "SE", "kind": "locomotive", "fields": {}}),
                vehicle["id"],
            ),
        )
    current = owner.get(f"{API}/vehicles/{vehicle['id']}").json()
    assert current["note"] == NOTE and current["place_name"] == PLACE
    assert current["notices"][0]["text"] == NOTICE
    assert current["tags"] and current["prototype"]["name"] == "Rc6"
    made = offer(owner, current, to=str(B.id))
    assert made.status_code == 200, made.text
    # The offer shows the mini card, not the note or the place.
    shown = other.get(API + "/transfers").json()[0]
    assert (shown["litt"], shown["operator"]) == ("Rc6", "SJ")
    assert shown["thumbnail"]
    assert NOTE not in str(shown) and PLACE not in str(shown)
    assert "dcc_address" not in shown

    accepted = other.post(f"{API}/transfers/{made.json()['id']}/accept")
    assert accepted.status_code == 200, accepted.text
    moved = accepted.json()
    assert moved["id"] == vehicle["id"]
    assert moved["version"] == current["version"] + 1
    assert moved["litt"] == "Rc6" and moved["operator"] == "SJ"
    assert moved["dcc_address"] == "1340"
    assert moved["functions"] == [{"number": 0, "name": "Ljus"}]
    assert moved["legacy"] == {"Löb": "14,5 m"}
    assert moved["prototype"]["id"] == str(prototype)
    assert (moved["note"], moved["place"], moved["place_name"], moved["state"]) == (
        "",
        None,
        None,
        "home",
    )
    assert moved["lending"] is None and moved["tags"] == [] and moved["notices"] == []
    assert "note" not in moved["field_sources"]
    assert problem(owner.get(f"{API}/vehicles/{vehicle['id']}")) == (404, "not_found")
    assert other.get(API + "/transfers").json() == []
    # The place history stays in the database and is not shown to the new owner.
    events = other.get(f"{API}/vehicles/{vehicle['id']}/events").json()
    assert [(e["state"], e["place_name"], e["lent_to"]) for e in events] == [("home", None, None)]
    with database.transaction() as conn:
        kept = conn.execute(
            "SELECT count(*) AS n FROM vehicle_event WHERE vehicle_id = %s", (vehicle["id"],)
        ).fetchone()
        owners = conn.execute(
            "SELECT owner_id, until IS NULL AS open FROM vehicle_owner "
            "WHERE vehicle_id = %s ORDER BY since",
            (vehicle["id"],),
        ).fetchall()
        picture_owner = conn.execute(
            "SELECT owner_id FROM picture WHERE id = %s", (picture,)
        ).fetchone()
        tag_owner = conn.execute("SELECT owner_id FROM tag WHERE id = %s", (tag["id"],)).fetchone()
        ended = conn.execute(
            "SELECT ended_at IS NOT NULL AS ended FROM tag_assignment WHERE vehicle_id = %s",
            (vehicle["id"],),
        ).fetchone()
        on_list = conn.execute(
            "SELECT count(*) AS n FROM meet_vehicle WHERE vehicle_id = %s", (vehicle["id"],)
        ).fetchone()
    assert kept is not None and kept["n"] > 1
    assert [(row["owner_id"], row["open"]) for row in owners] == [(A.id, False), (B.id, True)]
    assert picture_owner is not None and picture_owner["owner_id"] == B.id
    assert tag_owner is not None and tag_owner["owner_id"] == A.id
    assert ended is not None and ended["ended"] is True
    assert on_list is not None and on_list["n"] == 0
    # The old owner still sees the unlink they made. The new owner has no tag.
    events_of_tag = owner.get(f"{API}/tags/{tag['uid']}/events").json()
    assert events_of_tag[-1]["event"] == "unlinked"
    card = other.get(f"{API}/vehicles/{vehicle['id']}").text
    assert PLACE not in card and NOTICE not in card


def test_declining_or_cancelling_leaves_the_vehicle(pair: tuple[TestClient, TestClient]) -> None:
    owner, other = pair
    vehicle = add(owner, note=NOTE)
    made = offer(owner, vehicle, to=str(B.id)).json()
    declined = other.post(f"{API}/transfers/{made['id']}/decline")
    assert declined.status_code == 200
    assert other.post(f"{API}/transfers/{made['id']}/decline").status_code == 200
    assert owner.get(f"{API}/vehicles/{vehicle['id']}/transfer").json()["status"] == "declined"
    still = owner.get(f"{API}/vehicles/{vehicle['id']}").json()
    assert still["note"] == NOTE and still["version"] == 1
    # A new offer replaces the declined one, and the owner can take it back.
    current = owner.get(f"{API}/vehicles/{vehicle['id']}").json()
    replacement = offer(owner, current, to=str(B.id))
    assert replacement.status_code == 200
    cancelled = owner.delete(
        f"{API}/vehicles/{vehicle['id']}/transfer", params={"version": current["version"]}
    )
    assert cancelled.status_code == 200
    assert (
        owner.delete(
            f"{API}/vehicles/{vehicle['id']}/transfer", params={"version": current["version"]}
        ).status_code
        == 200
    )
    assert other.get(API + "/transfers").json() == []
    assert problem(owner.get(f"{API}/vehicles/{vehicle['id']}/transfer")) == (404, "not_found")
    assert owner.get(f"{API}/vehicles/{vehicle['id']}").json()["note"] == NOTE


def test_an_email_is_only_a_hash_until_the_person_logs_in(
    database_url: str, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    address = "Ny.Agare@example.com"
    pretend = PretendId()
    pretend.claims = {"email": address, "name": "Ny Ägare"}
    settings = Settings(
        database_url=database_url,
        migrate="auto",
        trial_login=True,
        web_dir=tmp_path,
        simulated_tags=True,
        flytt_pepper=PEPPER,
        id=id_settings(),
        build=CatalogVersion(version="0.1.0"),
    )
    http = httpx.Client(transport=httpx.MockTransport(pretend.handle))
    app = create_app(settings, id_http=http)
    with (
        TestClient(app) as owner,
        TestClient(app, base_url=PUBLIC, follow_redirects=False) as buyer,
    ):
        log_in(owner, "A")
        vehicle = add(owner, note=NOTE)
        with caplog.at_level(logging.INFO):
            made = offer(owner, vehicle, email=address)
        assert made.status_code == 200, made.text
        assert made.json()["to_name"] == ""
        assert address not in made.text
        assert address.lower() not in caplog.text
        database = db_of(owner)
        with database.transaction() as conn:
            row = conn.execute("SELECT to_owner, email_hash FROM vehicle_transfer").fetchone()
        assert row is not None and row["to_owner"] is None
        assert bytes(row["email_hash"]) == address_hash(PEPPER, address)
        assert address.encode() not in bytes(row["email_hash"])
        # Before the login the offer is not anyone's to answer.
        assert buyer.get(API + "/transfers").status_code == 401
        subject = str(uuid.uuid4())
        query = to_id(buyer, "/fordon")
        assert back_from_id(buyer, pretend, query, subject).status_code == 303
        waiting = buyer.get(API + "/transfers").json()
        assert len(waiting) == 1 and waiting[0]["litt"] == "Rc6"
        assert NOTE not in buyer.get(API + "/transfers").text
        accepted = buyer.post(f"{API}/transfers/{waiting[0]['id']}/accept")
        assert accepted.status_code == 200, accepted.text
        assert accepted.json()["id"] == vehicle["id"]
        assert accepted.json()["note"] == ""
        with database.transaction() as conn:
            left = conn.execute("SELECT email_hash FROM vehicle_transfer").fetchone()
        assert left is not None and left["email_hash"] is None


def test_a_bad_address_is_refused_and_email_needs_the_pepper(
    database_url: str, tmp_path: Path
) -> None:
    with make_app(database_url, tmp_path) as owner:
        log_in(owner, "A")
        vehicle = add(owner)
        assert problem(offer(owner, vehicle, email="inte en adress")) == (422, "transfer_email")
        assert problem(offer(owner, vehicle, to=str(B.id), email="a@b.se")) == (422, "transfer_who")
        assert problem(offer(owner, vehicle)) == (422, "transfer_who")
    with make_app(database_url, tmp_path / "utan", pepper=None) as owner:
        log_in(owner, "A")
        vehicle = add(owner)
        assert problem(offer(owner, vehicle, email="a@example.com")) == (422, "transfer_email_off")


def test_a_draft_can_be_transferred(pair: tuple[TestClient, TestClient]) -> None:
    owner, other = pair
    draft = owner.post(API + "/vehicles", json={"note": NOTE, "litt": "Okänd"})
    assert draft.status_code == 201
    vehicle = draft.json()
    made = offer(owner, vehicle, to=str(B.id))
    accepted = other.post(f"{API}/transfers/{made.json()['id']}/accept")
    assert accepted.status_code == 200, accepted.text
    moved = accepted.json()
    assert moved["id"] == vehicle["id"] and moved["status"] == "draft"
    assert moved["litt"] == "Okänd" and moved["note"] == ""


def test_removing_the_new_owner_cancels_the_offer(pair: tuple[TestClient, TestClient]) -> None:
    owner, _other = pair
    vehicle = add(owner)
    assert offer(owner, vehicle, to=str(B.id)).status_code == 200
    assert Fleet(db_of(owner)).remove_owners([B.id]) == 1
    assert problem(owner.get(f"{API}/vehicles/{vehicle['id']}/transfer")) == (404, "not_found")
    assert owner.get(f"{API}/vehicles/{vehicle['id']}").json()["litt"] == "Rc6"

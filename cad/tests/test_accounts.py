"""A removed account and CAD (KONTO-31, ID7, ID13): only TrainMeet ID may ask, the person's
modules and assemblies go into the file, and all of it is gone afterwards, the photos' files
too. Someone else's assembly keeps the outline of the module it pinned, without the owner."""

from __future__ import annotations

import time
import uuid
from typing import Any
from uuid import UUID

import jwt
import pytest

from cad.store import StoreFailed
from cad.tests.conftest import API, CLUB, ISSUER, A, B, World, new_key, straight
from cad.tests.test_assemblies_api import ASSEMBLIES, approved, change, new

FILE = f"{API}/id/export"
GONE = f"{API}/id/removed"


def from_id(world: World, azp: str = "id", key: Any = None) -> dict[str, str]:
    now = int(time.time())
    claims = {"iss": ISSUER, "sub": str(uuid.uuid4()), "azp": azp, "iat": now, "exp": now + 60}
    token = jwt.encode(
        claims, key or world.id.key, algorithm="RS256", headers={"kid": world.id.kid}
    )
    return {"Authorization": f"Bearer {token}"}


def photo(world: World, module: str, owner: UUID, person: UUID, name: str) -> str:
    """A module's photo as the queue leaves it: a job and a file in the store."""
    job, key = uuid.uuid4(), f"{owner}/{uuid.uuid4().hex}.jpg"
    world.app.state.photos.store.put(key, b"foto")
    with world.app.state.db.transaction() as conn:
        conn.execute(
            "INSERT INTO photo_job (id, module_id, owner_kind, owner_id, person_id, person_name, "
            "key, state, start, chain) VALUES (%s, %s, 'person', %s, %s, %s, %s, 'done', '{}', "
            "'prov')",
            (job, module, owner, person, name, "0" * 64),
        )
        conn.execute(
            "INSERT INTO photo_file (key, job_id, owner_id, kind, bytes, counted) "
            "VALUES (%s, %s, %s, 'measure', 4, true)",
            (key, job, owner),
        )
    return key


def count(world: World, table: str, where: str = "true", *params: Any) -> int:
    with world.app.state.db.transaction() as conn:
        row = conn.execute(f"SELECT count(*) AS n FROM {table} WHERE {where}", params).fetchone()
    return int(row["n"])


def remove(world: World, *owners: UUID) -> Any:
    body = {"owners": [str(owner) for owner in owners]}
    return world.browser().post(GONE, json=body, headers=from_id(world))


def test_only_trainmeet_id_may_ask(world: World) -> None:
    body = {"owners": [str(A.id)]}
    outside = world.browser()
    asked = {"person": str(A.id)}
    assert outside.get(FILE, params=asked).status_code == 401
    assert outside.post(GONE, json=body).status_code == 401
    assert world.as_(A.id).post(GONE, json=body).status_code == 401  # their own login is not ID's
    for headers, status in ((from_id(world, azp="tkl"), 403), (from_id(world, key=new_key()), 401)):
        assert outside.get(FILE, params=asked, headers=headers).status_code == status
        assert outside.post(GONE, json=body, headers=headers).status_code == status


def test_the_file_has_the_persons_own_modules_and_assemblies(world: World) -> None:
    mine = approved(world, straight("Linje 1"))
    approved(world, straight("Någon annans", visibility="all"), B)
    made = new(world, "Höstbanan")
    world.as_(A.id).put(
        f"{ASSEMBLIES}/{made['id']}", json=change(made, [{"module": mine["id"]}], [])
    )
    photo(world, mine["id"], A.id, A.id, A.name)
    file = world.browser().get(FILE, params={"person": str(A.id)}, headers=from_id(world))
    assert file.status_code == 200, file.text
    assert "no-store" in file.headers["cache-control"]
    found = file.json()
    assert found["owner"] == str(A.id)
    (module,) = found["modules"]
    assert (module["name"], module["number"], module["versions"]) == ("Linje 1", "M-001", 1)
    assert module["photos"] == 1 and module["shape"]["length"] == 1500
    assert [g["tracks"] for g in module["positions"]] == [[250], [250]]
    (assembly,) = found["assemblies"]
    assert assembly["name"] == "Höstbanan"
    assert [m["module"] for m in assembly["modules"]] == [mine["id"]]


def test_everything_of_the_persons_is_gone_and_the_others_is_left(world: World) -> None:
    mine = approved(world, straight("Linje 1"))
    key = photo(world, mine["id"], A.id, A.id, A.name)
    new(world, "Höstbanan")
    theirs = approved(world, straight("Kvar"), B)
    kept = photo(world, theirs["id"], B.id, B.id, B.name)
    store = world.app.state.photos.store
    assert store.get(key) == b"foto"

    answer = remove(world, A.id)
    assert (answer.status_code, answer.json()) == (200, {"removed": 1})
    assert world.as_(A.id).get(f"{API}/session").json()["account"] is None  # logged out
    with pytest.raises(StoreFailed):
        store.get(key)
    for table in ("module", "assembly", "photo_job"):
        assert (
            count(world, table, "owner_id = %s" if table != "photo_job" else "person_id = %s", A.id)
            == 0
        )
    assert count(world, "module_event") == 2  # B's: made and approved
    assert store.get(kept) == b"foto"
    assert world.as_(B.id).get(f"{API}/modules/{theirs['id']}").status_code == 200
    assert remove(world, A.id).json() == {"removed": 0}  # ID may say it again


def test_another_persons_assembly_keeps_the_outline_without_the_owner(world: World) -> None:
    mine = approved(world, straight("Kims hemliga linje", visibility="all"))
    key = photo(world, mine["id"], A.id, A.id, A.name)
    made = new(world, "Gemensam bana", B)
    placed = world.as_(B.id).put(
        f"{ASSEMBLIES}/{made['id']}", json=change(made, [{"module": mine["id"]}], [])
    )
    assert placed.status_code == 200, placed.text
    assert remove(world, A.id).json() == {"removed": 1}

    page = world.as_(B.id).get(f"{ASSEMBLIES}/{made['id']}")
    assert page.status_code == 200, page.text
    (part,) = page.json()["parts"]
    assert part["seen"] is False and part["name"] is None and part["owner"] is None
    assert len(part["outline"]) >= 4
    assert world.as_(B.id).get(f"{API}/modules/{mine['id']}").status_code == 404
    with pytest.raises(StoreFailed):
        world.app.state.photos.store.get(key)
    with world.app.state.db.transaction() as conn:
        left = str(conn.execute("SELECT * FROM module").fetchall())
        left += str(conn.execute("SELECT * FROM module_version").fetchall())
    assert A.name not in left and "hemliga" not in left
    assert count(world, "module_event") == 0 and count(world, "photo_job") == 0
    # The module goes for good when no assembly holds it.
    assert world.as_(B.id).delete(f"{ASSEMBLIES}/{made['id']}").status_code == 200
    world.app.state.accounts.clean()
    assert count(world, "module") == 0 and count(world, "removed_owner") == 0


def test_the_name_goes_from_a_clubs_module_too(world: World) -> None:
    world.id.join(A.id, CLUB, "Västby MJK", "admin")
    world.id.join(B.id, CLUB, "Västby MJK", "admin")
    ours = approved(world, straight("Klubbens linje", owner=str(CLUB)))
    assert remove(world, A.id).json() == {"removed": 1}
    page = world.as_(B.id).get(f"{API}/modules/{ours['id']}").json()
    assert page["name"] == "Klubbens linje"  # the club's, with members left, stays (ID13)
    assert page["approved_by"] == "Borttaget konto"
    history = world.as_(B.id).get(f"{API}/modules/{ours['id']}/history").json()
    assert {event["by"] for event in history} == {"Borttaget konto"}


def test_a_club_that_goes_with_the_account_takes_its_modules(world: World) -> None:
    world.id.join(A.id, CLUB, "Kims egen bana", "admin")
    approved(world, straight("Klubbens linje", owner=str(CLUB)))
    assert remove(world, A.id, CLUB).json() == {"removed": 2}
    assert count(world, "module") == 0


def test_a_photo_the_store_kept_is_tried_again(
    world: World, monkeypatch: pytest.MonkeyPatch
) -> None:
    mine = approved(world, straight("Linje 1"))
    key = photo(world, mine["id"], A.id, A.id, A.name)
    store = world.app.state.photos.store

    def refuse(_: str) -> None:
        raise StoreFailed("nere")

    with monkeypatch.context() as patch:
        patch.setattr(store, "delete", refuse)
        assert remove(world, A.id).status_code == 200
    assert store.get(key) == b"foto"
    assert world.as_(B.id).get(f"{API}/modules/{mine['id']}").status_code == 404
    world.app.state.accounts.clean()  # as the queue does now and then
    with pytest.raises(StoreFailed):
        store.get(key)
    assert count(world, "module") == 0


def test_drawings_anyrail_files_and_own_gable_profiles_go(world: World) -> None:
    client = world.as_(A.id)
    own = {"name": "Kims gavel", "scale": "H0", "tracks": [120]}
    made = client.post(f"{API}/profiles", json=own)
    assert made.status_code == 201, made.text
    job, key = uuid.uuid4(), f"{A.id}/{uuid.uuid4().hex}.pdf"
    store = world.app.state.drawings.store
    store.put(key, b"ritning")
    with world.app.state.db.transaction() as conn:
        conn.execute(
            "INSERT INTO drawing_job (id, person_id, person_name, sha256, key, state, start, "
            "chain) VALUES (%s, %s, %s, %s, %s, 'queued', '{}', 'prov')",
            (job, A.id, A.name, "1" * 64, "2" * 64),
        )
        conn.execute(
            "INSERT INTO drawing_file (key, job_id, owner_id, kind, bytes, until) "
            "VALUES (%s, %s, %s, 'original', 7, now() + interval '20 days')",
            (key, job, A.id),
        )
        conn.execute(
            "INSERT INTO anyrail_import (id, person_id, name, format, data, sha256, scale, "
            "measures, result) VALUES (%s, %s, 'Kims bana.xml', 'xml', 'x', %s, 'H0', '{}', '{}')",
            (uuid.uuid4(), A.id, "3" * 64),
        )
        conn.execute(
            "INSERT INTO privacy_event (person_id, kind, version) "
            "VALUES (%s, 'ai_photo_consent', '1')",
            (A.id,),
        )
    file = world.browser().get(FILE, params={"person": str(A.id)}, headers=from_id(world)).json()
    assert file["anyrail_files"] == ["Kims bana.xml"]
    assert remove(world, A.id).json() == {"removed": 1}
    with pytest.raises(StoreFailed):
        store.get(key)
    for table in ("drawing_job", "anyrail_import", "privacy_event", "gable_profile", "person"):
        where = "name = %s" if table == "person" else "true"
        assert count(world, table, where, *([A.name] if table == "person" else [])) == 0, table
    assert count(world, "removed_owner") == 0

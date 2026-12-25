"""KONTO-31, ID13: ID and a real CAD. The file has the modules, and a removed account takes them
and the clubs' that went with it; a CAD that is down hears it later. Only the HTTP transport and
Keycloak are doubles."""

from __future__ import annotations

import threading
import uuid
from collections.abc import Iterator
from contextlib import ExitStack
from pathlib import Path

import httpx
import psycopg
import pytest
from fastapi.testclient import TestClient

from cad.app import create_app as cad_app
from cad.settings import IdSettings
from cad.settings import Settings as CadSettings
from contracts.cad import CadVersion
from id.accounts import Accounts
from id.app import create_app
from id.db import Database
from id.roles import Roles
from id.settings import Settings, from_env
from id.tests import test_api
from id.tests.test_api import (
    API,
    INTERNAL,
    ISSUER,
    PUBLIC,
    SECRET,
    PretendKeycloak,
    PretendMail,
    World,
    log_in,
)

database_url = test_api.database_url
CAD = "http://cad:8080"


@pytest.fixture
def cad_database(database_url: str) -> Iterator[str]:
    """CAD's own database, on the same server."""
    name = f"cad_konto_{uuid.uuid4().hex[:12]}"
    with psycopg.connect(database_url, autocommit=True) as conn:
        conn.execute(f'CREATE DATABASE "{name}"')
    try:
        yield psycopg.conninfo.make_conninfo(database_url, dbname=name)
    finally:
        with psycopg.connect(database_url, autocommit=True) as conn:
            conn.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


class Keycloak(PretendKeycloak):
    """Its service token is a real one, so that CAD can check it is ID's."""

    def handle(self, request: httpx.Request) -> httpx.Response:
        if b"grant_type=client_credentials" in request.content:
            return httpx.Response(200, json={"access_token": self.app_token("id")})
        if request.url.path.startswith("/admin/"):
            self.removed.append(request.url.path.rsplit("/", 1)[1])
            return httpx.Response(204)
        return super().handle(request)


def module(conn: psycopg.Connection, kind: str, owner: str, name: str) -> None:
    ident = uuid.uuid4()
    conn.execute(
        "INSERT INTO module (id, owner_kind, owner_id, owner_name, number, visibility, latest, "
        "created_by) VALUES (%s, %s, %s, 'Kim Ek', 1, 'me', 1, %s)",
        (ident, kind, owner, owner),
    )
    conn.execute(
        "INSERT INTO module_version (module_id, version, name, scale, shape, gables, graph, "
        "track_length, saved_by, saved_by_name) VALUES (%s, 1, %s, 'H0', "
        """'{"kind": "straight", "length": 900, "width": 500}', """
        """'[{"end": "A", "tracks": [250]}, {"end": "B", "tracks": [250]}]', '{}', 900, """
        "%s, 'Kim Ek')",
        (ident, name, owner),
    )


@pytest.mark.parametrize("down_first", [False, True])
def test_the_file_and_the_removal_reach_cad(
    database_url: str, cad_database: str, tmp_path: Path, down_first: bool
) -> None:
    keycloak, mail = Keycloak(), PretendMail()
    down = False
    http = httpx.Client(transport=httpx.MockTransport(lambda r: handle(r)))
    cad = cad_app(
        CadSettings(
            database_url=cad_database,
            migrate="auto",
            trial_login=False,
            web_dir=tmp_path,
            id=IdSettings(ISSUER, "cad", SECRET, "https://cad.example.test", INTERNAL),
            build=CadVersion(version="0.1.0"),
            photos_dir=tmp_path / "foton",
            photo_queue=False,
        ),
        id_http=http,
    )
    inside = TestClient(cad, base_url=CAD)

    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.host != "cad":
            return keycloak.handle(request)
        if down:
            raise httpx.ConnectError("nere", request=request)
        answer = inside.request(
            request.method,
            request.url.raw_path.decode(),
            content=request.content,
            headers={
                name: request.headers[name]
                for name in ("authorization", "content-type")
                if name in request.headers
            },
        )
        return httpx.Response(answer.status_code, content=answer.content)

    settings = Settings(database_url, ISSUER, INTERNAL, "id", SECRET, PUBLIC, cad=CAD)
    app = create_app(settings, http=http, mailer=mail)
    with ExitStack() as stack:
        stack.enter_context(inside)
        kim = log_in(World(database_url, keycloak, mail, app), "Kim Ek", "kim@example.test")
        stack.push(kim.client)
        club = kim.client.post(f"{API}/clubs", json={"name": "Kims egen bana"}).json()["id"]
        someone = str(uuid.uuid4())
        with psycopg.connect(cad_database) as conn:
            module(conn, "person", kim.id, "Kims linje")
            module(conn, "club", club, "Klubbens linje")
            module(conn, "person", someone, "Någon annans")

        file = kim.client.get(f"{API}/account/export")
        assert file.status_code == 200, file.text
        assert [m["name"] for m in file.json()["cad"]["modules"]] == ["Kims linje"]
        down = True
        assert kim.client.get(f"{API}/account/export").status_code == 503  # never half a file
        down = down_first

        gone = kim.client.post(f"{API}/account/remove", json={"confirm": True})
        assert gone.status_code == 200, gone.text
        assert gone.json()["hub_removal_pending"] is down_first
        assert keycloak.removed == [kim.id]
        if down_first:  # a new start of ID, without the person's session
            down = False
            db = Database(database_url)
            db.open()
            stack.callback(db.close)
            with db.transaction() as queue:
                queue.execute("UPDATE hub_removal SET next_attempt = now()")
            Accounts(settings, http, Roles(db, mail, PUBLIC)).retry_due(threading.Event())
        with psycopg.connect(cad_database) as cad_conn:
            left = cad_conn.execute("SELECT owner_id::text FROM module").fetchall()
        assert left == [(someone,)]
        with psycopg.connect(database_url) as id_conn:
            assert id_conn.execute("SELECT * FROM hub_removal").fetchone() is None


def test_the_address_is_a_setting() -> None:
    env = {
        "ID_API_DATABASE_URL": "postgresql://x",
        "ID_API_SECRET": SECRET,
        "ID_API_ISSUER": ISSUER,
        "ID_API_PUBLIC_URL": PUBLIC,
    }
    assert from_env(env).cad is None
    assert from_env({**env, "ID_API_CAD": CAD}).cad == CAD

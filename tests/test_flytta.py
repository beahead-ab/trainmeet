"""The move of a service's data (deploy/flytta.py, ST26): what it reads from the environment,
that no secret becomes an argument, and that it refuses a target that is not empty and a source
that is written to meanwhile. The whole way there and back, with pg_dump, pg_restore, Catalog's
image and a bucket, is tried in the check "Centreras villkor"."""

from __future__ import annotations

import os
import shutil
import uuid
from collections.abc import Iterator
from pathlib import Path

import psycopg
import pytest

from deploy import flytta

OWNER = "0b6f3c1e-8d0a-4c3e-9a51-2f7d6e4b1a90"
KEY_A = f"{OWNER}/{'a' * 32}.jpg"
KEY_B = f"{OWNER}/{'b' * 32}.png"
SCHEMA = (
    "CREATE TABLE catalog_migration (version integer PRIMARY KEY)",
    "INSERT INTO catalog_migration VALUES (16)",
    "CREATE TABLE picture (id bigserial PRIMARY KEY, display_key text NOT NULL, "
    "taken timestamptz NOT NULL DEFAULT '2026-12-03 12:00+01')",
)


def _env(
    source: Path, target: Path, a: str = "postgresql://k@h/a", b: str = "postgresql://k@h/b"
) -> dict[str, str]:
    return {
        "FLYTT_FRAN_DATABASE_URL": a,
        "FLYTT_FRAN_FILER": str(source),
        "FLYTT_TILL_DATABASE_URL": b,
        "FLYTT_TILL_FILER": str(target),
    }


def test_the_places_come_from_the_environment_and_no_value_is_written_out(
    tmp_path: Path,
) -> None:
    source = flytta.place(_env(tmp_path / "a", tmp_path / "b"), "FRAN")
    assert isinstance(source.files, flytta.Folder) and source.name == "Källan"
    env = {"FLYTT_TILL_DATABASE_URL": "postgresql://hemlig:losen@db.example/x"}
    env |= {"FLYTT_TILL_S3_ENDPOINT": "https://s3.example", "FLYTT_TILL_S3_BUCKET": "hinken"}
    with pytest.raises(flytta.Stopped) as stopped:
        flytta.place(env, "TILL")
    said = str(stopped.value)
    assert "FLYTT_TILL_S3_REGION" in said and "FLYTT_TILL_S3_SECRET_KEY" in said
    assert "hinken" not in said and "losen" not in said and "example" not in said
    env |= {f"FLYTT_TILL_S3_{n}": "x" for n in ("REGION", "ACCESS_KEY", "SECRET_KEY")}
    assert isinstance(flytta.place(env, "TILL").files, flytta.Bucket)
    with pytest.raises(flytta.Stopped, match="https"):
        flytta.place(env | {"FLYTT_TILL_S3_ENDPOINT": "http://s3.example"}, "TILL")
    # Centrera's containers reach the storage only inside the cluster, over http (ST26).
    inside = env | {"FLYTT_TILL_S3_ENDPOINT": "http://s3.prov.svc.cluster.local:9000"}
    assert isinstance(flytta.place(inside, "TILL").files, flytta.Bucket)
    with pytest.raises(flytta.Stopped, match="https"):
        flytta.place(env | {"FLYTT_TILL_S3_ENDPOINT": "http://a.svc.cluster.local.example"}, "TILL")
    with pytest.raises(flytta.Stopped, match="FLYTT_FRAN_DATABASE_URL"):
        flytta.place({"FLYTT_FRAN_DATABASE_URL": "mysql://x"}, "FRAN")


def test_the_password_goes_in_the_environment_never_in_the_arguments(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    url = "postgresql://tjanst:p%40ss-ord@db.example:6543/catalog?sslmode=require"
    pg = flytta._pg_env(url)
    assert pg["PGPASSWORD"] == "p@ss-ord" and pg["PGPORT"] == "6543"
    assert pg["PGSSLMODE"] == "require" and pg["PGDATABASE"] == "catalog"
    monkeypatch.setattr(shutil, "which", lambda tool: f"/usr/bin/{tool}")
    for env in ({}, {"FLYTT_PG_DOCKER": "postgres:17-alpine"}):
        command, process_env = flytta._pg_command("pg_dump", url, env, tmp_path)
        assert process_env["PGPASSWORD"] == "p@ss-ord"
        assert not any("p@ss" in part or "ss-ord" in part for part in command)
    # In the image, only the move's own folder is seen, and the variables are passed by name.
    assert ["-v", f"{tmp_path}:{tmp_path}"] == command[5:7]
    at = command.index("PGPASSWORD")
    assert command[at - 1] == "-e"


def test_the_schema_public_itself_is_left_out_of_the_restore() -> None:
    contents = [
        "; Archive created at 2026-12-03 23:40:00 UTC",
        "5; 2615 2200 SCHEMA - public pg_database_owner",
        "3456; 0 0 COMMENT - SCHEMA public pg_database_owner",
        "218; 1259 16390 TABLE public picture catalog",
        "3401; 0 16390 TABLE DATA public picture catalog",
    ]
    kept = [line for line in contents if not flytta._PUBLIC.match(line)]
    assert kept == [contents[0], contents[3], contents[4]]


def test_a_folder_lists_only_the_service_files(tmp_path: Path) -> None:
    folder = flytta.Folder(tmp_path)
    folder.put(KEY_A, b"a")
    (tmp_path / OWNER / f".{'c' * 32}.jpg.part").write_bytes(b"halv")
    (tmp_path / "annat.txt").write_text("inte tjänstens")
    assert folder.keys() == ({KEY_A}, 2)
    assert folder.get(KEY_A) == b"a" and folder.get(KEY_B) is None
    with pytest.raises(flytta.Stopped):
        folder.put("../utanfor.jpg", b"x")


@pytest.fixture
def databases() -> Iterator[tuple[str, str]]:
    admin = os.environ.get("CATALOG_TEST_DATABASE_URL", "").strip()
    if not admin.startswith("postgresql://"):
        if os.environ.get("CI"):
            pytest.fail("CATALOG_TEST_DATABASE_URL saknas i CI.")
        pytest.skip("CATALOG_TEST_DATABASE_URL saknas: inga databastester för flytten.")
    names = [f"flytt_test_{uuid.uuid4().hex[:12]}" for _ in range(2)]
    base = admin.rsplit("/", 1)[0]
    with psycopg.connect(admin, autocommit=True) as conn:
        for name in names:
            conn.execute(f'CREATE DATABASE "{name}"')
    try:
        yield f"{base}/{names[0]}", f"{base}/{names[1]}"
    finally:
        with psycopg.connect(admin, autocommit=True) as conn:
            for name in names:
                conn.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


def _fill(url: str, keys: list[str]) -> None:
    with psycopg.connect(url, autocommit=True) as conn:
        for statement in SCHEMA:
            conn.execute(statement)
        for key in keys:
            conn.execute("INSERT INTO picture (display_key) VALUES (%s)", (key,))


def _places(tmp_path: Path, urls: tuple[str, str]) -> tuple[flytta.Place, flytta.Place]:
    env = _env(tmp_path / "fran", tmp_path / "till", *urls)
    (tmp_path / "fran").mkdir()
    (tmp_path / "till").mkdir()
    return flytta.place(env, "FRAN"), flytta.place(env, "TILL")


def test_the_move_never_writes_over_a_target_that_is_not_empty(
    tmp_path: Path, databases: tuple[str, str]
) -> None:
    _fill(databases[0], [KEY_A])
    _fill(databases[1], [])
    source, target = _places(tmp_path, databases)
    with pytest.raises(flytta.Stopped, match="Målet är inte tomt"):
        flytta.copy("catalog", source, target, {})


def test_a_source_written_to_during_the_move_stops_it(
    tmp_path: Path, databases: tuple[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    _fill(databases[0], [KEY_A])
    source, target = _places(tmp_path, databases)
    source.files.put(KEY_A, b"bilden")

    def dump(url: str, copy_file: Path, env: object) -> None:
        # Someone saves a picture while the copy is taken: the service was not stopped.
        with psycopg.connect(url, autocommit=True) as conn:
            conn.execute("INSERT INTO picture (display_key) VALUES (%s)", (KEY_B,))

    monkeypatch.setattr(flytta, "dump", dump)
    monkeypatch.setattr(flytta, "restore", lambda url, copy_file, env: _fill(url, [KEY_A]))
    with pytest.raises(flytta.Stopped, match="inte frusen"):
        flytta.copy("catalog", source, target, {})


def test_compare_finds_a_changed_row_and_a_file_left_behind(
    tmp_path: Path, databases: tuple[str, str]
) -> None:
    for url in databases:
        _fill(url, [KEY_A, KEY_B])
    source, target = _places(tmp_path, databases)
    for files in (source.files, target.files):
        files.put(KEY_A, b"bilden")
    # KEY_B is named in both but has no file in either, as in the waste bin: not a difference.
    assert flytta.compare("catalog", source, target) == []

    target.files.put(KEY_A, b"en annan bild")
    with psycopg.connect(databases[1], autocommit=True) as conn:
        conn.execute("UPDATE picture SET display_key = %s WHERE id = 2", (KEY_A,))
    differences = flytta.compare("catalog", source, target)
    assert any(line.startswith("picture: 2 rader i källan, 2 i målet") for line in differences)
    assert "1 filer har annat innehåll i målet än i källan." in differences


def test_id_has_no_files_and_keycloak_counts_its_change_sets(
    tmp_path: Path, databases: tuple[str, str], capsys: pytest.CaptureFixture[str]
) -> None:
    for url in databases:
        with psycopg.connect(url, autocommit=True) as conn:
            conn.execute("CREATE TABLE databasechangelog (id text PRIMARY KEY)")
            conn.execute("INSERT INTO databasechangelog VALUES ('1.0.0'), ('2.1.0'), ('26.0.0')")
    env = {"FLYTT_FRAN_DATABASE_URL": databases[0], "FLYTT_TILL_DATABASE_URL": databases[1]}
    source = flytta.place(env, "FRAN", files=False)
    target = flytta.place(env, "TILL", files=False)
    assert isinstance(source.files, flytta.NoFiles)
    with flytta.connect(databases[0]) as conn:
        assert flytta.fingerprint(conn, "keycloak").migration == 3
    assert flytta.compare("keycloak", source, target) == []
    assert "Filerna" not in capsys.readouterr().out
    # Without its change sets it is not Keycloak's database.
    with psycopg.connect(databases[0], autocommit=True) as conn:
        conn.execute("DROP TABLE databasechangelog")
    with pytest.raises(flytta.Stopped, match="databasechangelog"):
        flytta.copy("keycloak", source, target, {})

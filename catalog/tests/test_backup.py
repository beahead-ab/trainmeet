"""CAT-39: standalone PostgreSQL databases, an encrypted dump and a real restore."""

from __future__ import annotations

import base64
import os
import secrets
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import psycopg
import pytest

from catalog import migrate
from deploy import catalog_backup as backup
from deploy import flytta


@pytest.fixture
def settings(database_url: str, tmp_path: Path) -> dict[str, str]:
    env = {
        "CATALOG_DATABASE_URL": database_url,
        "CATALOG_VERIFY_DATABASE_URL": os.environ["CATALOG_TEST_DATABASE_URL"],
        "CATALOG_ARCHIVE_DIR": str(tmp_path),
        "CATALOG_ARCHIVE_KEY": base64.b64encode(secrets.token_bytes(32)).decode(),
    }
    # The runner has the PostgreSQL 17 service image. Its local pg_dump can be older.
    if os.environ.get("GITHUB_ACTIONS"):
        env["FLYTT_PG_DOCKER"] = "postgres:17-alpine"
    (tmp_path / "0001_base.sql").write_text(
        "CREATE TABLE vehicle (id serial PRIMARY KEY, label text);"
        "INSERT INTO vehicle (label) VALUES ('Provfordon 123');"
    )
    migrate.initialize(database_url, tmp_path)
    (tmp_path / "0002_upgrade.sql").write_text("ALTER TABLE vehicle ADD COLUMN plate text;")
    return env


def test_nightly_and_new_verified_backup_before_upgrade(
    settings: dict[str, str], tmp_path: Path
) -> None:
    url = settings["CATALOG_DATABASE_URL"]
    night = backup.run("natt", settings, tmp_path)
    assert night and night.stat().st_mode & 0o777 == 0o600
    assert b"PGDMP" not in night.read_bytes()
    assert backup.decrypt(night, backup.key(settings)).startswith(b"PGDMP")
    with pytest.raises(backup.BackupError, match="nyckeln"):
        backup.decrypt(night, secrets.token_bytes(32))
    assert migrate.current_version(url) == 1
    with psycopg.connect(url) as conn:
        conn.execute("INSERT INTO vehicle (label) VALUES ('Sedan natten')")
    copy = backup.run("migrera", settings, tmp_path)
    assert copy and copy != night and night.exists()
    assert migrate.current_version(url) == 2
    assert backup.run("migrera", settings, tmp_path) is None
    with backup.scratch(settings["CATALOG_VERIFY_DATABASE_URL"]) as restored:
        old = tmp_path / "restore.dump"
        old.write_bytes(backup.decrypt(copy, backup.key(settings)))
        flytta.restore(restored, old, settings)
        assert migrate.current_version(restored) == 1
        with psycopg.connect(restored) as conn:
            assert conn.execute("SELECT * FROM vehicle ORDER BY id").fetchall() == [
                (1, "Provfordon 123"),
                (2, "Sedan natten"),
            ]


@pytest.mark.parametrize("problem", ["missing", "stale", "corrupt", "wrong-db"])
def test_failed_verification_never_migrates(
    settings: dict[str, str], tmp_path: Path, monkeypatch: pytest.MonkeyPatch, problem: str
) -> None:
    url = settings["CATALOG_DATABASE_URL"]
    original = backup.write_archive
    if problem == "missing":
        del settings["CATALOG_ARCHIVE_KEY"]
    elif problem == "wrong-db":
        restore = flytta.restore

        def wrong(target: str, source: Path, env: dict[str, str]) -> None:
            restore(target, source, env)
            with psycopg.connect(target) as conn:
                conn.execute("UPDATE vehicle SET label = 'Annat fordon'")

        monkeypatch.setattr(flytta, "restore", wrong)
    else:

        def broken(path: Path, plain: bytes, secret: bytes) -> bytes:
            nonce = original(path, plain, secret)
            if problem == "stale":
                # Even a valid copy of identical content from a different run must not pass.
                other = tmp_path / "old.enc"
                original(other, plain, secret)
                path.write_bytes(other.read_bytes())
            else:
                data = bytearray(path.read_bytes())
                data[-1] ^= 1
                path.write_bytes(data)
            return nonce

        monkeypatch.setattr(backup, "write_archive", broken)
    with pytest.raises(backup.BackupError):
        backup.run("migrera", settings, tmp_path)
    assert migrate.current_version(url) == 1
    assert list(tmp_path.glob("catalog-*.enc")) == []


def test_two_upgrades_share_the_lock(settings: dict[str, str], tmp_path: Path) -> None:
    start = Barrier(2)

    def upgrade() -> Path | None:
        start.wait(timeout=10)
        return backup.run("migrera", settings, tmp_path)

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = [pool.submit(upgrade) for _ in range(2)]
        assert sum(job.result(timeout=90) is not None for job in results) == 1
    assert migrate.current_version(settings["CATALOG_DATABASE_URL"]) == 2
    assert len(list(tmp_path.glob("catalog-*.enc"))) == 1


def test_interrupted_upgrade_rolls_back_the_whole_batch(
    settings: dict[str, str], tmp_path: Path
) -> None:
    url = settings["CATALOG_DATABASE_URL"]
    (tmp_path / "0003_broken.sql").write_text("SELECT missing_key;")
    with pytest.raises(psycopg.errors.UndefinedColumn):
        backup.run("migrera", settings, tmp_path)
    assert migrate.current_version(url) == 1
    assert len(list(tmp_path.glob("catalog-*.enc"))) == 1
    (tmp_path / "0003_broken.sql").write_text("SELECT 1;")
    assert backup.run("migrera", settings, tmp_path)
    assert migrate.current_version(url) == 3
    assert len(list(tmp_path.glob("catalog-*.enc"))) == 2


def test_real_catalog_needs_backup_to_move_past_first_migration(
    database_url: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from fastapi.testclient import TestClient

    from catalog.app import create_app
    from catalog.settings import from_env

    first = migrate.MIGRATIONS / "0001_grunden.sql"
    (tmp_path / first.name).write_bytes(first.read_bytes())
    migrate.initialize(database_url, tmp_path)
    mode = {"CATALOG_MIGRATE": "init", "CATALOG_DATABASE_URL": database_url}
    settings = from_env(mode)
    assert settings.migrate == "init"
    with pytest.raises(migrate.MigrationError, match="krypterad"), TestClient(create_app(settings)):
        pass
    for name, value in mode.items():
        monkeypatch.setenv(name, value)
    assert migrate.main(["migrate"]) == 1
    assert migrate.current_version(database_url) == 1
    env = {
        **mode,
        "CATALOG_VERIFY_DATABASE_URL": os.environ["CATALOG_TEST_DATABASE_URL"],
        "CATALOG_ARCHIVE_DIR": str(tmp_path),
        "CATALOG_ARCHIVE_KEY": base64.b64encode(secrets.token_bytes(32)).decode(),
    }
    if os.environ.get("GITHUB_ACTIONS"):
        env["FLYTT_PG_DOCKER"] = "postgres:17-alpine"
    assert backup.run("migrera", env)
    assert migrate.check(database_url) == []
    with TestClient(create_app(settings)) as client:
        assert client.get("/healthz").text == "ok"
    assert backup.run("natt", env)


def test_open_write_prevents_upgrade(settings: dict[str, str], tmp_path: Path) -> None:
    url = settings["CATALOG_DATABASE_URL"]
    with psycopg.connect(url) as conn:
        conn.execute("UPDATE vehicle SET label = 'Pågående ändring'")
        with pytest.raises(psycopg.errors.LockNotAvailable):
            backup.run("migrera", settings, tmp_path)
    assert migrate.current_version(url) == 1
    assert not list(tmp_path.glob("catalog-*.enc"))

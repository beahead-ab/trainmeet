"""CAT-39. Run on the operator's host with persistent storage, not in the web container.

    python -m deploy.catalog_backup natt
    python -m deploy.catalog_backup migrera

A previous file, timestamp or environment flag can never authorize an upgrade. Create a
new encrypted archive and verify that very file in a disposable database on every run.
"""

from __future__ import annotations

import base64
import os
import secrets
import sys
import tempfile
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Final

import psycopg
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from psycopg import sql

from catalog import migrate
from deploy import flytta

MAGIC: Final = b"TrainMeet Catalog pg_dump v1\n"
NONCE_SIZE: Final = 12


class BackupError(RuntimeError):
    """Only messages safe for the operator's log."""


def key(env: Mapping[str, str]) -> bytes:
    try:
        secret = base64.b64decode(env.get("CATALOG_ARCHIVE_KEY", ""), validate=True)
    except ValueError:
        secret = b""
    if len(secret) != 32:
        raise BackupError("CATALOG_ARCHIVE_KEY måste vara 32 slumpade byte i base64.")
    return secret


def decrypt(archive: Path, secret: bytes, *, expected_nonce: bytes | None = None) -> bytes:
    """Authenticate the whole file before passing any data to pg_restore."""
    data = archive.read_bytes()
    start = len(MAGIC)
    if not data.startswith(MAGIC) or len(data) < start + NONCE_SIZE + 16:
        raise BackupError("Ofullständig eller okänd säkerhetskopia.")
    nonce = data[start : start + NONCE_SIZE]
    if expected_nonce is not None and nonce != expected_nonce:
        raise BackupError("Kopian är inte från den här körningen.")
    try:
        return AESGCM(secret).decrypt(nonce, data[start + NONCE_SIZE :], MAGIC)
    except InvalidTag:
        raise BackupError("Kopian är skadad eller nyckeln är fel.") from None


def write_archive(path: Path, plain: bytes, secret: bytes) -> bytes:
    nonce = secrets.token_bytes(NONCE_SIZE)
    with path.open("xb") as file:
        os.fchmod(file.fileno(), 0o600)
        file.write(MAGIC + nonce)
        file.write(AESGCM(secret).encrypt(nonce, plain, MAGIC))
        file.flush()
        os.fsync(file.fileno())
    return nonce


@contextmanager
def scratch(admin_url: str) -> Iterator[str]:
    """Only restore into a database we just created on the verification server."""
    name = "catalog_verify_" + secrets.token_hex(12)
    with psycopg.connect(admin_url, autocommit=True) as admin:
        identifier = sql.Identifier(name)
        admin.execute(sql.SQL("CREATE DATABASE {} TEMPLATE template0").format(identifier))
        try:
            yield psycopg.conninfo.make_conninfo(admin_url, dbname=name)
        finally:
            admin.execute(sql.SQL("DROP DATABASE {}").format(identifier))


def verify(
    archive: Path,
    env: Mapping[str, str],
    work: Path,
    expected: flytta.Fingerprint,
    nonce: bytes,
) -> None:
    restored = work / "restored.dump"
    restored.write_bytes(decrypt(archive, key(env), expected_nonce=nonce))
    with scratch(env["CATALOG_VERIFY_DATABASE_URL"]) as url:
        flytta.restore(url, restored, env)
        with flytta.connect(url) as conn:
            if flytta.fingerprint(conn, "catalog") != expected:
                raise BackupError("Den återlästa kopian skiljer sig från Catalog.")


def backup(conn: psycopg.Connection[tuple[object, ...]], env: Mapping[str, str], kind: str) -> Path:
    secret = key(env)
    if not env.get("CATALOG_VERIFY_DATABASE_URL"):
        raise BackupError("CATALOG_VERIFY_DATABASE_URL saknas.")
    root = Path(env.get("CATALOG_ARCHIVE_DIR", ""))
    if not root.is_absolute() or not root.is_dir():
        raise BackupError("CATALOG_ARCHIVE_DIR måste vara en befintlig absolut sökväg.")
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    path = root / f"catalog-{stamp}-{kind}-{secrets.token_hex(8)}.enc"
    row = conn.execute("SELECT pg_export_snapshot()").fetchone()
    assert row is not None
    expected = flytta.fingerprint(conn, "catalog")
    if not expected.migration:
        raise BackupError("Databasen saknar Catalogs migrationshistorik.")
    with tempfile.TemporaryDirectory(prefix="tm-catalog-") as directory:
        work = Path(directory)
        dump = work / "catalog.dump"
        flytta.dump(env["CATALOG_DATABASE_URL"], dump, env, snapshot=str(row[0]))
        with tempfile.TemporaryDirectory(dir=root) as staging:
            temp = Path(staging) / path.name
            nonce = write_archive(temp, dump.read_bytes(), secret)
            verify(temp, env, work, expected, nonce)
            os.link(temp, path)
            descriptor = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)
    return path


def run(kind: str, env: Mapping[str, str], folder: Path = migrate.MIGRATIONS) -> Path | None:
    if kind not in ("natt", "migrera") or not env.get("CATALOG_DATABASE_URL"):
        raise BackupError("Ange natt eller migrera och sätt CATALOG_DATABASE_URL.")
    with flytta.connect(env["CATALOG_DATABASE_URL"]) as conn:
        # Wait before opening the snapshot. Another upgrader may finish while we wait.
        conn.execute("SELECT pg_advisory_lock(%s)", (migrate.LOCK_KEY,))
        with conn.transaction():
            if kind == "natt":
                conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            conn.execute("SET LOCAL search_path TO public")
            missing = migrate.pending(conn, folder)
            if kind == "migrera":
                if not missing:
                    return None
                # No writes between taking the snapshot and committing the whole upgrade.
                for table in flytta.tables(conn):
                    conn.execute(
                        sql.SQL("LOCK TABLE public.{} IN SHARE MODE NOWAIT").format(
                            sql.Identifier(table)
                        )
                    )
            path = backup(conn, env, kind)
            if kind == "migrera":
                for migration in missing:
                    migrate.apply(conn, migration)
        return path


def main(args: list[str]) -> int:
    try:
        if len(args) != 1:
            raise BackupError("Ange natt eller migrera.")
        result = run(args[0], os.environ)
    except (BackupError, migrate.MigrationError) as error:
        print(f"Catalog stoppad. {error}", file=sys.stderr)
        return 1
    except (psycopg.Error, flytta.Stopped, OSError, ValueError, OverflowError) as error:
        # PostgreSQL errors may include rows or connection details.
        print(
            f"Catalog stoppad. Kontrollera kopiering och databas ({type(error).__name__}).",
            file=sys.stderr,
        )
        return 1
    print(f"Verifierad Catalog-kopia {result.name}" if result else "Ingen migrering behövs.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

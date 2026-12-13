"""Moves a service's data, its PostgreSQL database and its files, from one place to another, and
compares the two afterwards (ST26: from Scaleway's test environment to Centrera). Made for
Catalog and CAD, which keep their files under the same keys in a folder or in an S3 bucket
(catalog/pictures.py, cad/store.py), and for TrainMeet ID's two databases, Keycloak's and ID's
API's, which have no files. The way back is the same command the other way.

    uv run python -m deploy.flytta kopiera <catalog | cad | keycloak | idapi>
    uv run python -m deploy.flytta jamfor <catalog | cad | keycloak | idapi>

Where the data is comes from the environment, never from the command line, and is never
written out: not an address, a name or a secret.

FLYTT_FRAN_DATABASE_URL, FLYTT_TILL_DATABASE_URL
                    The source's and the target's database, postgresql://...
FLYTT_FRAN_FILER, FLYTT_TILL_FILER
                    Catalog's and CAD's files in a folder; or, without it, a bucket in
FLYTT_FRAN_S3_ENDPOINT, _BUCKET, _REGION, _ACCESS_KEY and _SECRET_KEY (and FLYTT_TILL_S3_...)
FLYTT_PG_DOCKER     An image with pg_dump and pg_restore of the source's major version, such as
                    postgres:17-alpine, when the machine's own are older. Run with the host's
                    network; the password goes in the environment, never in the arguments.

The rules, so that nothing written is lost either way:

- The source is frozen: the service is stopped before the copy, so nothing is written to it
  meanwhile. kopiera checks it: the source's fingerprint after the copy must be the one from
  before, or the move stops.
- The target is empty: no table in its schema public. Nothing is ever overwritten. The way back
  goes to a new, empty database at the source; the old one is renamed and kept.
- Files are copied, never moved or removed: the source is left as it was. A file the target
  already has with the same content is skipped; one with other content stops the move.
- jamfor says the target holds what the source holds: every table row for row, the sequences,
  the migration, and every file byte for byte, and that no file the database names is missing
  in the target that was there in the source.
"""

from __future__ import annotations

import hashlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ElementTree
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Final, Protocol
from urllib.parse import quote, unquote

import httpx
import psycopg
from botocore.auth import S3SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.credentials import Credentials
from psycopg import sql


@dataclass(frozen=True)
class Service:
    migration: str
    """The table that says which migration the database has."""
    files: bool
    """Whether the service keeps files under KEY beside its database."""
    counted: bool = False
    """The migration is the number of change sets in the table (Keycloak's Liquibase log),
    not its highest version."""


SERVICES: Final = {
    "catalog": Service("catalog_migration", files=True),
    "cad": Service("cad_migration", files=True),
    # TrainMeet ID: Keycloak's own database, which Keycloak migrates itself with Liquibase, and
    # ID's API's (id/migrate.py). Keycloak must be stopped while it is copied: it writes the
    # sessions all the time.
    "keycloak": Service("databasechangelog", files=False, counted=True),
    "idapi": Service("id_migration", files=False),
}
"""The services whose data can be moved."""

KEY: Final = re.compile(
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{32}"
    r"\.(?:jpg|png|webp|pdf|svg)"
)
"""A file's key in Catalog (catalog/pictures.py) and CAD (cad/store.py): <owner>/<hex>.<ending>."""

TYPES: Final = {
    "jpg": "image/jpeg",
    "png": "image/png",
    "webp": "image/webp",
    "pdf": "application/pdf",
    "svg": "image/svg+xml",
}
_S3_NS: Final = "{http://s3.amazonaws.com/doc/2006-03-01/}"


class Stopped(Exception):
    """The move stopped, with what to do in Swedish. Never holds an address or a secret."""


# --- The files -----------------------------------------------------------------------------------


class Files(Protocol):
    def keys(self) -> tuple[set[str], int]:
        """The keys of the service's files, and how many other files lie there."""
        ...

    def get(self, key: str) -> bytes | None:
        """The file, or None when it is not there."""
        ...

    def put(self, key: str, data: bytes) -> None: ...


@dataclass
class Folder:
    """The files on disk, as DiskStore keeps them: the key is the path under the folder."""

    root: Path

    def keys(self) -> tuple[set[str], int]:
        found: set[str] = set()
        others = 0
        if not self.root.is_dir():
            raise Stopped("Mappen med filerna finns inte.")
        for path in self.root.rglob("*"):
            if not path.is_file():
                continue
            key = path.relative_to(self.root).as_posix()
            if KEY.fullmatch(key):
                found.add(key)
            else:
                others += 1
        return found, others

    def get(self, key: str) -> bytes | None:
        path = self.root / key
        return path.read_bytes() if KEY.fullmatch(key) and path.is_file() else None

    def put(self, key: str, data: bytes) -> None:
        if not KEY.fullmatch(key):
            raise Stopped("En fil har ingen giltig nyckel.")
        target = self.root / key
        target.parent.mkdir(parents=True, exist_ok=True)
        partial = target.with_name(f".{target.name}.part")
        partial.write_bytes(data)
        os.replace(partial, target)


class Bucket:
    """The files in an S3 bucket, path-style and signed with SigV4, as S3Store reaches them."""

    def __init__(self, endpoint: str, bucket: str, region: str, access: str, secret: str) -> None:
        self.endpoint = endpoint.rstrip("/")
        self.bucket = bucket
        self.region = region
        self._credentials = Credentials(access, secret)
        self.http = httpx.Client(timeout=120.0)

    def __repr__(self) -> str:
        return "Bucket(…)"

    def _send(
        self, method: str, path: str, data: bytes = b"", headers: dict[str, str] | None = None
    ) -> httpx.Response:
        address = f"{self.endpoint}/{self.bucket}{path}"
        signed = AWSRequest(method=method, url=address, data=data, headers=headers)
        S3SigV4Auth(self._credentials, "s3", self.region).add_auth(signed)
        try:
            return self.http.request(
                method, address, content=data, headers=dict(signed.headers.items())
            )
        except httpx.HTTPError as error:
            raise Stopped(f"Hinken svarar inte ({type(error).__name__}).") from error

    def keys(self) -> tuple[set[str], int]:
        found: set[str] = set()
        others = 0
        token = ""
        while True:
            query = "?list-type=2&max-keys=1000"
            if token:
                query += f"&continuation-token={quote(token, safe='')}"
            answer = self._send("GET", f"/{query}")
            if answer.status_code != 200:
                raise Stopped(f"Hinken gick inte att lista (HTTP {answer.status_code}).")
            root = ElementTree.fromstring(answer.content)
            for item in root.iter(f"{_S3_NS}Contents"):
                key = unquote(item.findtext(f"{_S3_NS}Key", ""))
                if KEY.fullmatch(key):
                    found.add(key)
                else:
                    others += 1
            if root.findtext(f"{_S3_NS}IsTruncated", "false") != "true":
                return found, others
            token = root.findtext(f"{_S3_NS}NextContinuationToken", "")
            if not token:
                raise Stopped("Hinken sa att listan fortsätter men inte var.")

    def get(self, key: str) -> bytes | None:
        answer = self._send("GET", f"/{quote(key, safe='/')}")
        if answer.status_code == 404:
            return None
        if answer.status_code != 200:
            raise Stopped(f"En fil gick inte att hämta ur hinken (HTTP {answer.status_code}).")
        return answer.content

    def put(self, key: str, data: bytes) -> None:
        if not KEY.fullmatch(key):
            raise Stopped("En fil har ingen giltig nyckel.")
        headers = {
            "Content-Type": TYPES[key.rsplit(".", 1)[-1]],
            "Cache-Control": "private, max-age=86400",
        }
        answer = self._send("PUT", f"/{quote(key, safe='/')}", data, headers)
        if answer.status_code != 200:
            raise Stopped(f"Hinken tog inte emot en fil (HTTP {answer.status_code}).")


class NoFiles:
    """A service without files, such as TrainMeet ID: nothing to list, fetch or put."""

    def keys(self) -> tuple[set[str], int]:
        return set(), 0

    def get(self, key: str) -> bytes | None:
        return None

    def put(self, key: str, data: bytes) -> None:
        raise Stopped("Tjänsten har inga filer.")


# --- The places ----------------------------------------------------------------------------------


@dataclass
class Place:
    name: str
    """Källan or Målet, for what is written out."""
    database_url: str
    files: Files

    def __repr__(self) -> str:
        return f"Place({self.name!r})"


def _allowed_endpoint(endpoint: str) -> bool:
    """https, or http to this machine or to the platform's own cluster (*.svc.cluster.local),
    where Centrera's containers reach its storage."""
    if endpoint.startswith("https://"):
        return True
    host = endpoint.removeprefix("http://").split("/", 1)[0].split(":", 1)[0]
    return endpoint.startswith("http://") and (
        host in ("127.0.0.1", "localhost") or host.endswith(".svc.cluster.local")
    )


def place(env: Mapping[str, str], side: str, files: bool = True) -> Place:
    """The source (FRAN) or the target (TILL), from the environment; the files only for a
    service that has them."""
    name = {"FRAN": "Källan", "TILL": "Målet"}[side]
    url = env.get(f"FLYTT_{side}_DATABASE_URL", "").strip()
    if not url.startswith(("postgresql://", "postgres://")):
        raise Stopped(f"FLYTT_{side}_DATABASE_URL saknas eller är inte en PostgreSQL-adress.")
    if not files:
        return Place(name, url, NoFiles())
    folder = env.get(f"FLYTT_{side}_FILER", "").strip()
    if folder:
        return Place(name, url, Folder(Path(folder)))
    prefix = f"FLYTT_{side}_S3"
    names = ("ENDPOINT", "BUCKET", "REGION", "ACCESS_KEY", "SECRET_KEY")
    values = {part: env.get(f"{prefix}_{part}", "").strip() for part in names}
    missing = [f"{prefix}_{part}" for part, value in values.items() if not value]
    if missing:
        raise Stopped(f"{name} har varken FLYTT_{side}_FILER eller {', '.join(missing)}.")
    if not _allowed_endpoint(values["ENDPOINT"]):
        raise Stopped(f"{prefix}_ENDPOINT ska vara en https-adress.")
    bucket = Bucket(*(values[part] for part in names))
    return Place(name, url, bucket)


# --- The database --------------------------------------------------------------------------------


def _pg_env(url: str) -> dict[str, str]:
    """libpq's variables for the address, so that the password is never an argument."""
    parts = psycopg.conninfo.conninfo_to_dict(url)
    names = {
        "host": "PGHOST",
        "port": "PGPORT",
        "user": "PGUSER",
        "password": "PGPASSWORD",
        "dbname": "PGDATABASE",
        "sslmode": "PGSSLMODE",
        "sslrootcert": "PGSSLROOTCERT",
        "sslcert": "PGSSLCERT",
        "sslkey": "PGSSLKEY",
        "hostaddr": "PGHOSTADDR",
        "channel_binding": "PGCHANNELBINDING",
    }
    return {name: str(parts[key]) for key, name in names.items() if key in parts}


def _pg_command(
    tool: str, url: str, env: Mapping[str, str], folder: Path
) -> tuple[list[str], dict[str, str]]:
    """The command for pg_dump or pg_restore, in FLYTT_PG_DOCKER's image when it is set, which
    then sees the move's own folder at the same path, and nothing else of the machine."""
    pg = _pg_env(url)
    process_env = {**os.environ, **pg}
    image = env.get("FLYTT_PG_DOCKER", "").strip()
    if not image:
        if shutil.which(tool) is None:
            raise Stopped(f"{tool} saknas. Sätt FLYTT_PG_DOCKER till en avbild med det.")
        return [tool], process_env
    forwarded = [arg for name in pg for arg in ("-e", name)]
    command = ["docker", "run", "--rm", "--network", "host", "-v", f"{folder}:{folder}"]
    return [*command, *forwarded, image, tool], process_env


def _run(command: list[str], env: dict[str, str], stdout: Path | None = None) -> bytes:
    """What the command writes, or into the file; stops with its own message when it fails."""
    with open(stdout, "wb") if stdout else tempfile.TemporaryFile() as sink:
        done = subprocess.run(
            command,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=sink,
            stderr=subprocess.PIPE,
            check=False,
        )
        sink.seek(0)
        written = b"" if stdout else sink.read()
    if done.returncode != 0:
        # pg_dump's and pg_restore's own message: names of tables and objects, never the
        # password, which is only in the environment.
        lines = done.stderr.decode("utf-8", "replace").strip().splitlines()[-5:]
        tool = next(part for part in command if part.startswith("pg_"))
        raise Stopped(f"{tool} slutade med kod {done.returncode}: " + " / ".join(lines))
    return written


def dump(url: str, target: Path, env: Mapping[str, str], *, snapshot: str = "") -> None:
    """The schema public, without owners and rights, in pg_dump's own format. Only public: a
    database at Centrera (Supabase) has the platform's own schemas beside it."""
    command, process_env = _pg_command("pg_dump", url, env, target.parent)
    command += ["--format=custom", "--no-owner", "--no-privileges", "--schema=public"]
    if snapshot:
        command += ["--snapshot", snapshot, "--lock-wait-timeout=30s"]
    _run(command, process_env, target)


_PUBLIC: Final = re.compile(r"^\d+; \d+ \d+ (SCHEMA|COMMENT) - (SCHEMA )?public ")
"""The schema public itself in the copy's table of contents: every database already has it."""


def restore(url: str, source: Path, env: Mapping[str, str]) -> None:
    """Into the empty target, all or nothing, without the schema public itself."""
    command, process_env = _pg_command("pg_restore", url, env, source.parent)
    contents = _run([*command, "--list", str(source)], process_env).decode("utf-8")
    chosen = source.with_suffix(".lista")
    chosen.write_text(
        "".join(line for line in contents.splitlines(True) if not _PUBLIC.match(line)),
        encoding="utf-8",
    )
    pg = _pg_env(url)
    command += [
        "--no-owner",
        "--no-privileges",
        "--exit-on-error",
        "--single-transaction",
        f"--use-list={chosen}",
        f"--dbname={pg['PGDATABASE']}",
        str(source),
    ]
    _run(command, process_env)


def connect(url: str) -> psycopg.Connection[tuple[object, ...]]:
    """A session that writes every value the same way on both sides, whatever the server's
    defaults: the fingerprints are compared as text."""
    conn = psycopg.connect(url, autocommit=True)
    for setting in (
        "SET TimeZone = 'UTC'",
        "SET DateStyle = 'ISO, YMD'",
        "SET IntervalStyle = 'postgres'",
        "SET extra_float_digits = 3",
        "SET bytea_output = 'hex'",
    ):
        conn.execute(setting)
    return conn


def tables(conn: psycopg.Connection[tuple[object, ...]]) -> list[str]:
    rows = conn.execute(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1"
    ).fetchall()
    return [str(row[0]) for row in rows]


@dataclass(frozen=True)
class Fingerprint:
    """What a database holds: every table's rows and checksum, the sequences and the migration."""

    tables: dict[str, tuple[int, str]]
    sequences: dict[str, tuple[int, bool]]
    migration: int


def fingerprint(conn: psycopg.Connection[tuple[object, ...]], service: str) -> Fingerprint:
    found: dict[str, tuple[int, str]] = {}
    for table in tables(conn):
        # Row for row as text, in an order that does not depend on the database's collation.
        query = sql.SQL(
            "SELECT count(*), md5(coalesce(string_agg(t::text, E'\\n' "
            "ORDER BY t::text COLLATE \"C\"), '')) FROM public.{} AS t"
        ).format(sql.Identifier(table))
        row = conn.execute(query).fetchone()
        assert row is not None
        found[table] = (int(str(row[0])), str(row[1]))
    sequences: dict[str, tuple[int, bool]] = {}
    names = conn.execute(
        "SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' ORDER BY 1"
    ).fetchall()
    for (name,) in names:
        query = sql.SQL("SELECT last_value, is_called FROM public.{}").format(
            sql.Identifier(str(name))
        )
        row = conn.execute(query).fetchone()
        assert row is not None
        sequences[str(name)] = (int(str(row[0])), bool(row[1]))
    kind = SERVICES[service]
    migration = 0
    if kind.migration in found:
        what = "count(*)" if kind.counted else "coalesce(max(version), 0)"
        query = sql.SQL("SELECT " + what + " FROM public.{}").format(sql.Identifier(kind.migration))
        row = conn.execute(query).fetchone()
        migration = int(str(row[0])) if row else 0
    return Fingerprint(found, sequences, migration)


def named_keys(conn: psycopg.Connection[tuple[object, ...]]) -> set[str]:
    """Every file key the database names, in any text column of any table."""
    columns = conn.execute(
        "SELECT table_name, column_name FROM information_schema.columns "
        "WHERE table_schema = 'public' AND data_type IN ('text', 'character varying') "
        "ORDER BY 1, 2"
    ).fetchall()
    pattern = f"^{KEY.pattern}$"
    found: set[str] = set()
    for table, column in columns:
        query = sql.SQL("SELECT DISTINCT {col} FROM public.{tab} WHERE {col} ~ %s").format(
            col=sql.Identifier(str(column)), tab=sql.Identifier(str(table))
        )
        found.update(str(row[0]) for row in conn.execute(query, (pattern,)))
    return found


# --- Moving and comparing ------------------------------------------------------------------------


def say(line: str) -> None:
    print(line, flush=True)


def copy(service: str, source: Place, target: Place, env: Mapping[str, str]) -> None:
    """The database and the files from the frozen source to the empty target."""
    with connect(source.database_url) as src, connect(target.database_url) as dst:
        kind = SERVICES[service]
        if kind.migration not in tables(src):
            raise Stopped(f"Källan har ingen {kind.migration}: är det rätt databas?")
        present = tables(dst)
        if present:
            raise Stopped(
                f"Målet är inte tomt: {len(present)} tabeller i public. Flytten skriver aldrig "
                "över; ge den en ny, tom databas."
            )
        before = fingerprint(src, service)
        keys_before, others = source.files.keys()
        rows = sum(count for count, _ in before.tables.values())
        say(
            f"Källan: {len(before.tables)} tabeller, {rows} rader, migration {before.migration}"
            + (f", {len(keys_before)} filer." if kind.files else ".")
        )
        if others:
            say(f"Källan har {others} andra filer, som inte är tjänstens; de flyttas inte.")

        with tempfile.TemporaryDirectory(prefix="flytt-") as folder:
            os.chmod(folder, 0o700)
            copy_file = Path(folder) / f"{service}.dump"
            dump(source.database_url, copy_file, env)
            restore(target.database_url, copy_file, env)
        say("Databasen är kopierad.")

        copied = skipped = 0
        keys_there, _ = target.files.keys()
        for key in sorted(keys_before):
            data = source.files.get(key)
            if data is None:
                raise Stopped("En fil försvann ur källan under flytten: den var inte frusen.")
            if key in keys_there:
                if target.files.get(key) != data:
                    raise Stopped("Målet har redan en fil med samma nyckel men annat innehåll.")
                skipped += 1
                continue
            target.files.put(key, data)
            copied += 1
        if kind.files:
            say(f"Filerna: {copied} kopierade, {skipped} fanns redan i målet med samma innehåll.")

        after = fingerprint(src, service)
        keys_after, _ = source.files.keys()
        if after != before or keys_after != keys_before:
            raise Stopped(
                "Källan ändrades under flytten, så den var inte frusen. Målet har en kopia som "
                "inte går att lita på: stoppa tjänsten vid källan, töm målet och börja om."
            )
        say("Källan är oförändrad sedan flytten började.")


def compare(service: str, source: Place, target: Place) -> list[str]:
    """What differs between the source and the target; nothing when the target holds it all."""
    differences: list[str] = []
    with connect(source.database_url) as src, connect(target.database_url) as dst:
        a = fingerprint(src, service)
        b = fingerprint(dst, service)
        files = SERVICES[service].files
        named_source = named_keys(src) if files else set()
        named_target = named_keys(dst) if files else set()
    if set(a.tables) != set(b.tables):
        only_a = sorted(set(a.tables) - set(b.tables))
        only_b = sorted(set(b.tables) - set(a.tables))
        differences.append(f"Tabellerna skiljer: bara i källan {only_a}, bara i målet {only_b}.")
    for table in sorted(set(a.tables) & set(b.tables)):
        if a.tables[table] != b.tables[table]:
            differences.append(
                f"{table}: {a.tables[table][0]} rader i källan, {b.tables[table][0]} i målet, "
                "eller samma antal med annat innehåll."
            )
    if a.sequences != b.sequences:
        differences.append("Sekvenserna står inte på samma värden.")
    if a.migration != b.migration:
        differences.append(f"Migrationen: {a.migration} i källan, {b.migration} i målet.")
    rows = sum(count for count, _ in a.tables.values())
    say(f"Databasen: {len(a.tables)} tabeller och {rows} rader jämförda, migration {a.migration}.")
    if not files:
        return differences

    keys_source, _ = source.files.keys()
    keys_target, _ = target.files.keys()
    missing = keys_source - keys_target
    if missing:
        differences.append(f"{len(missing)} filer i källan saknas i målet.")
    unequal = 0
    for key in sorted(keys_source & keys_target):
        a_file = source.files.get(key)
        b_file = target.files.get(key)
        same = (
            a_file is not None
            and b_file is not None
            and hashlib.sha256(a_file).digest() == hashlib.sha256(b_file).digest()
        )
        if not same:
            unequal += 1
    if unequal:
        differences.append(f"{unequal} filer har annat innehåll i målet än i källan.")
    extra = len(keys_target - keys_source)
    say(
        f"Filerna: {len(keys_source & keys_target) - unequal} lika byte för byte"
        + (f", {extra} till i målet som källan inte har" if extra else "")
        + "."
    )

    # A key the database names whose file is gone, such as one in the waste bin waiting to be
    # removed, may be so in the source too; the move must not add any.
    gone_source = named_source - keys_source
    gone_target = named_target - keys_target
    if gone_target - gone_source:
        differences.append(
            f"{len(gone_target - gone_source)} filer som databasen nämner saknas i målet men "
            "fanns i källan."
        )
    if gone_source:
        say(f"{len(gone_source)} nycklar i databasen saknar fil redan i källan.")
    return differences


def main(argv: list[str], env: Mapping[str, str] | None = None) -> int:
    source_env = os.environ if env is None else env
    if len(argv) != 3 or argv[1] not in ("kopiera", "jamfor") or argv[2] not in SERVICES:
        print(__doc__, file=sys.stderr)
        return 2
    command, service = argv[1], argv[2]
    try:
        files = SERVICES[service].files
        source = place(source_env, "FRAN", files)
        target = place(source_env, "TILL", files)
        if command == "kopiera":
            copy(service, source, target, source_env)
        differences = compare(service, source, target)
    except Stopped as stop:
        say(f"Flytten stoppade: {stop}")
        return 1
    except psycopg.Error as error:
        # psycopg's message can hold the server's address; only the kind is written out.
        say(f"Flytten stoppade: databasen svarade med {type(error).__name__}.")
        return 1
    for line in differences:
        say(f"Olika: {line}")
    if differences:
        return 1
    say("Lika: målet har allt källan har.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

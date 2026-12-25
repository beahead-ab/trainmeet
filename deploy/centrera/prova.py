"""Tries the ways out of a container on Centrera (ST26), from inside it, and writes to the log
which of them work: the databases over Centrera's internal connection, the buckets, the mail
server and the other services' addresses. Centrera's PostgreSQL cannot be reached from outside,
so this is how the connection is seen to work before a service depends on it.

It reads the same variables as the service (deploy/centrera/README.md) and tries only those that
are set. Nothing is changed and no mail is sent: the databases get a SELECT, the buckets a signed
HEAD, the mail server a login that is closed again. Only the names of the variables and what
happened are written, never a value, a host or an address.

    python deploy/centrera/prova.py           tries all and ends with 1 if anything failed
    python deploy/centrera/prova.py --start   only with CENTRERA_PROVA=on, and never stops the
                                              start; the start commands run this first

psycopg comes from the service's own environment; the rest is the standard library.
"""

from __future__ import annotations

import os
import smtplib
import socket
import ssl
import sys
import urllib.error
import urllib.request
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlsplit

if __package__:
    from deploy.centrera import prov_hink
else:  # Run as a file, as the start commands do.
    import prov_hink  # type: ignore[import-not-found, no-redef]

TIMEOUT = 8.0
SMTP_PORTS = (465, 587, 2465, 2587)
"""The mail server's usual ports, tried one by one when the chosen one is not reached: some
platforms close 25, 465 and 587 out, and Scaleway's Transactional Email also answers on 2465
and 2587."""

DATABASES = ("CATALOG_DATABASE_URL", "CAD_DATABASE_URL", "ID_API_DATABASE_URL")
BUCKETS = ("CATALOG_PICTURES_S3", "CAD_PHOTOS_S3", "CENTRERA_DATA_S3")
ADDRESSES = {
    "CATALOG_ID_ISSUER": "/.well-known/openid-configuration",
    "CAD_ID_ISSUER": "/.well-known/openid-configuration",
    "ID_API_CATALOG": "/healthz",
    "ID_API_CAD": "/healthz",
    "CATALOG_ID_API": "/healthz",
    "CAD_ID_API": "/healthz",
    "TRAINMEET_ID_ISSUER": "/.well-known/openid-configuration",
    "TRAINMEET_ID_API": "/healthz",
    "TKL_ID_ISSUER": "/.well-known/openid-configuration",
    "HUB_CAD": "/healthz",
    "TKL_CAD": "/healthz",
}
"""The other services, at the addresses this one is told to reach them at, and what is asked."""


@dataclass(frozen=True)
class Result:
    name: str
    ok: bool
    text: str


def _reach(host: str, port: int) -> str | None:
    """None when the port answers, else what went wrong, without the host."""
    try:
        socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except OSError:
        return "namnet går inte att slå upp härifrån"
    try:
        with socket.create_connection((host, port), timeout=TIMEOUT):
            return None
    except TimeoutError:
        return f"port {port} svarar inte (tiden gick ut)"
    except OSError:
        return f"port {port} går inte att nå"


def _database_url(source: Mapping[str, str], name: str) -> tuple[str, dict[str, Any]] | None:
    """The address for psycopg, and its parts, from the service's variable or Keycloak's."""
    if name == "KC_DB_URL":
        jdbc = source.get(name, "").strip()
        if not jdbc.startswith("jdbc:postgresql://"):
            return None
        parts = urlsplit(jdbc.removeprefix("jdbc:"))
        params = dict(p.split("=", 1) for p in parts.query.split("&") if "=" in p)
        return "", {
            "host": parts.hostname or "",
            "port": parts.port or 5432,
            "dbname": parts.path.lstrip("/"),
            "user": source.get("KC_DB_USERNAME", ""),
            "password": source.get("KC_DB_PASSWORD", ""),
            **{k: v for k, v in params.items() if k in ("sslmode", "options")},
        }
    url = source.get(name, "").strip()
    if not url:
        return None
    parts = urlsplit(url)
    return url, {"host": unquote(parts.hostname or ""), "port": parts.port or 5432}


def database(source: Mapping[str, str], name: str) -> Result | None:
    found = _database_url(source, name)
    if found is None:
        return None
    url, parts = found
    problem = _reach(parts["host"], parts["port"])
    if problem:
        return Result(name, False, problem)
    try:
        import psycopg
    except ImportError:
        return Result(name, False, "psycopg finns inte här")
    connect: dict[str, Any] = {"connect_timeout": int(TIMEOUT), "autocommit": True}
    if not url:
        connect.update(parts)
    try:
        with psycopg.connect(url, **connect) as conn:
            version = conn.execute("SHOW server_version").fetchone()
            pids = {conn.execute("SELECT pg_backend_pid()").fetchone() for _ in range(3)}
            tls = conn.pgconn.ssl_in_use
    except psycopg.Error as error:
        state = getattr(error, "sqlstate", None) or ""
        if state.startswith("28"):
            return Result(name, False, "inloggningen nekades")
        message = str(error)
        if state == "3D000" or ("database" in message and "does not exist" in message):
            return Result(name, False, "databasen finns inte")
        if "password authentication failed" in message:
            return Result(name, False, "inloggningen nekades")
        if "pg_hba.conf" in message:
            return Result(name, False, "databasen tar inte emot anslutningar härifrån")
        if "SSL" in message:
            return Result(name, False, "TLS gick inte igenom")
        return Result(name, False, f"fel vid anslutningen ({type(error).__name__})")
    held = "sessionen håller" if len(pids) == 1 else "sessionen byts: en pool i transaktionsläge"
    port = f", port {parts['port']}"
    text = f"PostgreSQL {version[0] if version else '?'}, {'TLS' if tls else 'utan TLS'}{port}"
    return Result(name, len(pids) == 1, f"{text}, {held}")


def bucket(source: Mapping[str, str], prefix: str) -> Result | None:
    endpoint = source.get(f"{prefix}_ENDPOINT", "").strip().rstrip("/")
    name = source.get(f"{prefix}_BUCKET", "").strip()
    if not endpoint or not name:
        return None
    access = source.get(f"{prefix}_ACCESS_KEY", "").strip()
    secret = source.get(f"{prefix}_SECRET_KEY", "").strip()
    key_file = source.get(f"{prefix}_KEY_FILE", "").strip()
    if key_file and not access:
        lines = Path(key_file).read_text(encoding="utf-8").split()
        access, secret = [*lines, "", ""][:2]
    if not access or not secret:
        return Result(prefix, False, "nyckeln saknas")
    region = source.get(f"{prefix}_REGION", "").strip() or "us-east-1"
    address = f"{endpoint}/{name}"
    headers = prov_hink.signed("HEAD", address, region, access, secret, datetime.now(UTC))
    request = urllib.request.Request(address, method="HEAD", headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT) as answer:
            status: int = answer.status
    except urllib.error.HTTPError as error:
        status = error.code
    except (urllib.error.URLError, OSError):
        return Result(prefix, False, "lagringen går inte att nå")
    texts = {200: "hinken nås med nyckeln", 403: "nyckeln nekades", 404: "hinken finns inte"}
    return Result(prefix, status == 200, texts.get(status, f"hinken svarar {status}"))


def mail(source: Mapping[str, str]) -> Result | None:
    host = source.get("ID_SMTP_HOST", "").strip()
    if not host:
        return None
    port = int(source.get("ID_SMTP_PORT", "465") or "465")

    def on(key: str, default: str) -> bool:
        return (source.get(key, "").strip().lower() or default) in ("true", "on", "1", "yes")

    password = source.get("ID_SMTP_PASSWORD", "")
    if not password and source.get("ID_SMTP_PASSWORD_FILE"):
        path = Path(source["ID_SMTP_PASSWORD_FILE"])
        password = path.read_text(encoding="utf-8").strip() if path.is_file() else ""
    problem = _reach(host, port)
    if problem:
        open_ports = [p for p in SMTP_PORTS if p != port and _reach(host, p) is None]
        others = ", ".join(map(str, open_ports)) or "ingen av " + ", ".join(map(str, SMTP_PORTS))
        return Result("ID_SMTP_HOST", False, f"{problem}; andra portar som svarar: {others}")
    try:
        context = ssl.create_default_context()
        server: smtplib.SMTP
        if on("ID_SMTP_SSL", "true"):
            server = smtplib.SMTP_SSL(host, port, timeout=TIMEOUT, context=context)
        else:
            server = smtplib.SMTP(host, port, timeout=TIMEOUT)
            if on("ID_SMTP_STARTTLS", "false"):
                server.starttls(context=context)
        with server:
            server.ehlo()
            if on("ID_SMTP_AUTH", "true"):
                if not password:
                    return Result("ID_SMTP_HOST", False, "lösenordet saknas")
                server.login(source.get("ID_SMTP_USER", ""), password)
    except smtplib.SMTPAuthenticationError:
        return Result("ID_SMTP_HOST", False, f"port {port}: inloggningen nekades")
    except (smtplib.SMTPException, ssl.SSLError, OSError) as error:
        return Result("ID_SMTP_HOST", False, f"port {port}: {type(error).__name__}")
    return Result("ID_SMTP_HOST", True, f"port {port}: inloggad, inget mejl skickat")


def address(source: Mapping[str, str], name: str, path: str) -> Result | None:
    base = source.get(name, "").strip().rstrip("/")
    if not base.startswith(("http://", "https://")):
        return None
    try:
        with urllib.request.urlopen(base + path, timeout=TIMEOUT) as answer:
            status: int = answer.status
    except urllib.error.HTTPError as error:
        status = error.code
    except (urllib.error.URLError, OSError):
        return Result(name, False, "går inte att nå härifrån")
    return Result(name, status == 200, f"svarar {status}")


def results(source: Mapping[str, str]) -> list[Result]:
    tries: list[Callable[[], Result | None]] = [
        *(lambda name=name: database(source, name) for name in (*DATABASES, "KC_DB_URL")),
        *(lambda prefix=prefix: bucket(source, prefix) for prefix in BUCKETS),
        lambda: mail(source),
        *(lambda n=n, p=p: address(source, n, p) for n, p in ADDRESSES.items()),
    ]
    found: list[Result] = []
    for attempt in tries:
        try:
            result = attempt()
        except Exception as error:  # One way failing must not hide the others.
            result = Result("prov", False, f"provet föll ({type(error).__name__})")
        if result is not None:
            found.append(result)
    return found


def report(source: Mapping[str, str]) -> bool:
    found = results(source)
    for result in found:
        print(f"Prova vägarna: {result.name}: {'ok' if result.ok else 'FEL'}, {result.text}.")
    if not found:
        print("Prova vägarna: inga variabler att prova.")
    good = all(result.ok for result in found)
    print(f"Prova vägarna: {'allt nås' if good else 'något nås inte'}.", flush=True)
    return good


def main(argv: list[str]) -> int:
    source = dict(os.environ)
    if "--start" in argv:
        if source.get("CENTRERA_PROVA", "").strip().lower() == "on":
            try:
                report(source)
            except Exception as error:  # The start goes on whatever happens.
                print(f"Prova vägarna: provet föll ({type(error).__name__}).", flush=True)
        return 0
    return 0 if report(source) else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv))

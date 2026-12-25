"""TrainMeet ID on Centrera (ST26): Keycloak, ID's API and Caddy in one container, as one
address, like id.trainmeet.se (deploy/testmiljo/Caddyfile).

Centrera runs the container as uid 10001 with only /tmp writable and gives the secrets only as
variables. So this, before anything starts:

- writes the secrets that Keycloak and ID's API read from a vault (KC_VAULT=file, the *_FILE
  settings) into files in /tmp/vault, readable only by this user, and takes them out of the
  environment the three programs get;
- gives Keycloak its data folder in /tmp (the image's /opt/keycloak/data points there) with the
  realm to read the first time (id/realm/trainmeet.json).

Then Keycloak and ID's API listen only on 127.0.0.1, and Caddy on $PORT in front of them. When
one of the three stops, the others are stopped and the container ends, so that Centrera starts
it again. Only the standard library. A value of a secret is never written out.

The variables, besides those Keycloak reads itself (KC_DB_URL, KC_DB_USERNAME, KC_DB_PASSWORD,
KC_BOOTSTRAP_ADMIN_*) and those the realm and ID's API read (ID_*, id/settings.py):

ID_PUBLIC_URL        ID's address, for example https://id.trainmeet.se. Keycloak's hostname and
                     the API's address unless KC_HOSTNAME and ID_API_PUBLIC_URL say otherwise.
ID_SMTP_PASSWORD     The mail server's password: the vault's trainmeet_smtp-password.
ID_ANTHROPIC_KEY     The key to Anthropic's API, for the meter and the web search (TK18, C40):
                     the vault's trainmeet_search-key.
ID_STRIPE_KEY        Stripe's test key (TOKEN-02): the vault's trainmeet_stripe-key.
ID_OWNERS            The owners' addresses (TOKEN-05), separated by commas or new lines: the
                     vault's trainmeet_owners, one per line.
"""

from __future__ import annotations

import os
import re
import shutil
import signal
import subprocess
import sys
import time
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from types import FrameType

APP = Path("/app")
REALM_FILE = APP / "id" / "realm" / "trainmeet.json"
CADDYFILE = APP / "deploy" / "centrera" / "id" / "Caddyfile"
KEYCLOAK = Path("/opt/keycloak/bin/kc.sh")
CADDY = Path("/opt/caddy/caddy")
"""From the caddy:2 image, as the test environment's Caddy (railpack.json): Debian's caddy is
2.6, older than the Caddyfile."""
UVICORN = APP / ".venv" / "bin" / "uvicorn"
PROBE = APP / "deploy" / "centrera" / "prova.py"

KEYCLOAK_PORT = "8180"
MANAGEMENT_PORT = "9000"
API_PORT = "8182"

SECRETS = {
    "ID_SMTP_PASSWORD": "trainmeet_smtp-password",
    "ID_ANTHROPIC_KEY": "trainmeet_search-key",
    "ID_STRIPE_KEY": "trainmeet_stripe-key",
    "ID_OWNERS": "trainmeet_owners",
}
"""The variables written to the vault, and their files there, as deploy/testmiljo/up.sh names
them on the server of our own."""
READ_AS_IS = frozenset({"ID_SMTP_PASSWORD"})
"""Read by Keycloak's vault (${vault.smtp-password} in the realm), which takes a file as it is:
no line break after these, as the test environment writes it with printf '%s'. With one, the
mail server never answers Keycloak's login. ID's API strips what it reads."""

KEPT_FOR_CADDY = ("PATH", "PORT", "LANG", "TZ")
_ADDRESS = re.compile(r"https?://[^/\s]+")


class StartError(RuntimeError):
    """A setting is missing or wrong. The message names the setting, never its value."""


def write_vault(source: Mapping[str, str], vault: Path) -> list[str]:
    """The secrets into the vault, each in its own file with the rights 600; returns the files
    written. A secret that is not set gets no file, and what reads it says so."""
    vault.mkdir(mode=0o700, parents=True, exist_ok=True)
    vault.chmod(0o700)
    written: list[str] = []
    for name, file in SECRETS.items():
        value = source.get(name, "").strip()
        if not value:
            continue
        if name == "ID_OWNERS":
            value = "\n".join(part for part in re.split(r"[\s,;]+", value) if part)
        path = vault / file
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "w", encoding="utf-8") as out:
            out.write(value if name in READ_AS_IS else value + "\n")
        written.append(file)
    return written


@dataclass(frozen=True)
class Environments:
    keycloak: dict[str, str]
    api: dict[str, str]
    caddy: dict[str, str]


def environments(source: Mapping[str, str], vault: Path, data: Path) -> Environments:
    """What each of the three programs gets: never the secrets that went to the vault, and
    Caddy nothing but what it needs to listen."""
    public = source.get("ID_PUBLIC_URL", "").strip().rstrip("/")
    if not _ADDRESS.fullmatch(public):
        raise StartError(
            "ID_PUBLIC_URL saknas eller är inte en adress, till exempel https://id.trainmeet.se."
        )
    common = {k: v for k, v in source.items() if k not in SECRETS}
    common["HOME"] = str(data.parent)

    keycloak = dict(common)
    keycloak.update(
        {
            "KC_HTTP_ENABLED": "true",
            "KC_HTTP_HOST": "127.0.0.1",
            "KC_HTTP_PORT": KEYCLOAK_PORT,
            "KC_HTTP_MANAGEMENT_PORT": MANAGEMENT_PORT,
            "KC_PROXY_HEADERS": "xforwarded",
            "KC_VAULT_DIR": str(vault),
        }
    )
    keycloak.setdefault("KC_HOSTNAME", public)

    api = dict(common)
    api["ID_API_INTERNAL"] = f"http://127.0.0.1:{KEYCLOAK_PORT}/realms/trainmeet"
    api.setdefault("ID_API_ISSUER", f"{keycloak['KC_HOSTNAME'].rstrip('/')}/realms/trainmeet")
    api.setdefault("ID_API_PUBLIC_URL", public)
    api.setdefault("ID_API_APPS", "catalog,hub,cad")
    # CAD's own address is already here for Keycloak's client, so a removed account reaches CAD
    # without another setting (KONTO-31).
    if source.get("ID_CAD_URL", "").strip():
        api.setdefault("ID_API_CAD", source["ID_CAD_URL"])
    if "ID_APP_SECRET" in source:
        api.setdefault("ID_API_SECRET", source["ID_APP_SECRET"])
    api["ID_SMTP_PASSWORD_FILE"] = str(vault / SECRETS["ID_SMTP_PASSWORD"])
    api["ID_METER_KEY_FILE"] = str(vault / SECRETS["ID_ANTHROPIC_KEY"])
    api["ID_SEARCH_KEY_FILE"] = str(vault / SECRETS["ID_ANTHROPIC_KEY"])
    api["ID_STRIPE_KEY_FILE"] = str(vault / SECRETS["ID_STRIPE_KEY"])
    api["ID_OWNERS_FILE"] = str(vault / SECRETS["ID_OWNERS"])

    caddy = {k: source[k] for k in KEPT_FOR_CADDY if k in source}
    caddy.update(
        {
            "HOME": str(data.parent),
            "XDG_CONFIG_HOME": str(data.parent / "caddy-config"),
            "XDG_DATA_HOME": str(data.parent / "caddy-data"),
            "ID_KEYCLOAK_PORT": KEYCLOAK_PORT,
            "ID_KEYCLOAK_MANAGEMENT_PORT": MANAGEMENT_PORT,
            "ID_API_PORT": API_PORT,
        }
    )
    return Environments(keycloak=keycloak, api=api, caddy=caddy)


def prepare_keycloak(data: Path, realm: Path = REALM_FILE) -> None:
    """Keycloak's data folder in /tmp, with the realm it reads the first time."""
    (data / "import").mkdir(mode=0o700, parents=True, exist_ok=True)
    shutil.copyfile(realm, data / "import" / realm.name)


def commands() -> list[tuple[str, list[str]]]:
    return [
        ("Keycloak", [str(KEYCLOAK), "start", "--optimized", "--import-realm"]),
        (
            "ID:s API",
            [
                str(UVICORN),
                "id.app:app",
                "--host",
                "127.0.0.1",
                "--port",
                API_PORT,
                "--proxy-headers",
                "--no-access-log",
            ],
        ),
        ("Caddy", [str(CADDY), "run", "--config", str(CADDYFILE), "--adapter", "caddyfile"]),
    ]


def run(env: Environments) -> int:
    started: list[tuple[str, subprocess.Popen[bytes]]] = []
    for (name, argv), program_env in zip(
        commands(), (env.keycloak, env.api, env.caddy), strict=True
    ):
        started.append((name, subprocess.Popen(argv, env=program_env, cwd=APP)))
        print(f"TrainMeet ID: {name} startar.", flush=True)

    def stop(signum: int, _frame: FrameType | None) -> None:
        for _, process in started:
            if process.poll() is None:
                process.send_signal(signal.SIGTERM)

    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)
    while True:
        for name, process in started:
            code = process.poll()
            if code is not None:
                print(f"TrainMeet ID: {name} slutade ({code}); de andra stängs.", flush=True)
                stop(signal.SIGTERM, None)
                deadline = time.monotonic() + 25
                for _, other in started:
                    try:
                        other.wait(timeout=max(0.1, deadline - time.monotonic()))
                    except subprocess.TimeoutExpired:
                        other.kill()
                return code or 1
        time.sleep(0.5)


def check_running(vault: Path, proc: Path = Path("/proc")) -> list[str]:
    """For the check "Centreras villkor", inside the running container: what is wrong with the
    vault, or with the environments of the programs started from here. Empty when all is well."""
    wrong: list[str] = []
    if not vault.is_dir() or vault.stat().st_mode & 0o777 != 0o700:
        wrong.append("valvet ska vara en mapp som bara ägaren når")
    for file in sorted(vault.iterdir()) if vault.is_dir() else []:
        if file.stat().st_mode & 0o777 != 0o600:
            wrong.append(f"{file.name} ska bara kunna läsas av ägaren")
    mine = {"1", str(os.getpid())}
    programs = 0
    for entry in proc.iterdir():
        if not entry.name.isdigit() or entry.name in mine:
            continue
        try:
            command = (entry / "cmdline").read_bytes()
            if not command or b"deploy/centrera/id/start.py" in command:
                continue
            environment = (entry / "environ").read_bytes().split(b"\0")
        except OSError:
            continue
        programs += 1
        for name in SECRETS:
            if any(line.startswith(f"{name}=".encode()) for line in environment):
                wrong.append(f"ett program har {name} i sin miljö")
    if programs < 3:
        wrong.append(f"{programs} program körs, inte Keycloak, ID:s API och Caddy")
    return wrong


def main() -> None:
    source = dict(os.environ)
    tmp = Path(source.get("TMPDIR", "/tmp"))
    vault, data = tmp / "vault", tmp / "keycloak-data"
    if sys.argv[1:] == ["--valvet"]:
        wrong = check_running(vault)
        for line in wrong:
            print(f"TrainMeet ID: {line}.", file=sys.stderr)
        raise SystemExit(1 if wrong else 0)
    try:
        env = environments(source, vault, data)
    except StartError as error:
        raise SystemExit(f"TrainMeet ID: {error}") from None
    written = write_vault(source, vault)
    print(f"TrainMeet ID: valvet har {', '.join(written) or 'inga hemligheter'}.", flush=True)
    prepare_keycloak(data)
    # Prova vägarna (deploy/centrera/prova.py), with CENTRERA_PROVA=on: with the whole
    # environment, so that the mail server's login is tried with its password.
    subprocess.run([sys.executable, str(PROBE), "--start"], env=source, check=False)
    sys.exit(run(env))


if __name__ == "__main__":
    main()

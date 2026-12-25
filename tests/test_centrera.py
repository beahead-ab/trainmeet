"""Centrera (ST26): the Railpack configurations in deploy/centrera and their helpers. The images
themselves are built and started under Centrera's conditions by the check "Centreras villkor"."""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import subprocess
import urllib.request
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import botocore.auth
import pytest
from botocore.auth import S3SigV4Auth
from botocore.awsrequest import AWSRequest
from botocore.credentials import Credentials

from deploy.centrera import hamta, paketera, prov_hink, prova, spegla

ROOT = Path(__file__).resolve().parents[1]
CENTRERA = ROOT / "deploy" / "centrera"
SERVICES = {"catalog": "apps/catalog", "cad": "apps/cad"}
"""The services that are one uvicorn each; ID is three programs in one container."""
PROBE = "/app/.venv/bin/python /app/deploy/centrera/prova.py"


def test_optional_local_maven_build_keeps_locked_versions() -> None:
    """Local Maven users still have the locked plugin (#308) and the image's versions."""
    pom = (ROOT / "id" / "email-code" / "pom.xml").read_text(encoding="utf-8")
    version = re.search(r"<dependency\.plugin\.version>([^<]+)</dependency\.plugin\.version>", pom)
    assert version is not None
    assert "<artifactId>maven-dependency-plugin</artifactId>" in pom
    assert "<version>${dependency.plugin.version}</version>" in pom
    assert version[1] == "3.11.0"
    keycloak = railpack("id")["steps"]["keycloak"]["inputs"][1]["image"].rsplit(":", 1)[1]
    assert f"<keycloak.version>{keycloak}</keycloak.version>" in pom
    assert "<version>5.11.4</version>" in pom


def railpack(service: str) -> dict[str, Any]:
    config = json.loads((CENTRERA / service / "railpack.json").read_text(encoding="utf-8"))
    assert isinstance(config, dict)
    return config


@pytest.mark.parametrize("service", sorted(SERVICES))
def test_each_part_is_built_alone_with_its_own_dependencies(service: str) -> None:
    """One part per image, as its Dockerfile: only its own group from uv.lock, its own web app,
    and the start on the port Centrera gives."""
    config = railpack(service)
    assert config["provider"] == "python"
    install = " ".join(c for c in config["steps"]["install"]["commands"] if isinstance(c, str))
    build = " ".join(c for c in config["steps"]["build"]["commands"] if isinstance(c, str))
    for step in (install, build):
        assert f"--locked --no-default-groups --group {service} " in step
    assert config["steps"]["install"]["deployOutputs"] == []
    web = config["steps"]["web"]
    assert web["inputs"][0] == {"image": "node:22-slim"}
    assert "contracts" in web["inputs"][1]["include"]
    app = SERVICES[service]
    assert web["commands"][-1] == f"npm run build -w {app}"
    assert f"npm run test -w apps/design -w {app}" in web["commands"]
    assert web["deployOutputs"] == [{"include": [f"/app/{app}/dist"]}]
    deploy = config["deploy"]
    assert deploy["inputs"] == ["..."]
    start = deploy["startCommand"]
    assert start.startswith(f"{PROBE} --start; exec /app/.venv/bin/uvicorn {service}.app:app ")
    assert '--port "${PORT:-8080}"' in start and "--no-access-log" in start
    variables = deploy["variables"]
    assert variables[f"{service.upper()}_WEB_DIR"] == f"/app/{app}/dist"
    # Catalog may initialize an empty schema, but needs a verified copy for upgrades.
    assert variables["HOME"] == "/tmp"
    assert variables[f"{service.upper()}_MIGRATE"] == ("init" if service == "catalog" else "auto")


@pytest.mark.parametrize("service", sorted(paketera.SERVICES))
def test_no_secret_or_address_of_ours_is_in_a_configuration(service: str) -> None:
    """The secrets and the addresses are set in Centrera's portal, never in the repo."""
    text = (CENTRERA / service / "railpack.json").read_text(encoding="utf-8")
    for name in railpack(service)["deploy"]["variables"]:
        assert not re.search(r"KEY|SECRET|PASSWORD|DATABASE_URL|PEPPER|TOKEN", name), name
    assert "trainmeet.app" not in text and "scw.cloud" not in text


def test_catalogs_model_is_the_same_file_as_in_its_dockerfile() -> None:
    """The background removal's model (CAT-127): the same address and SHA-256 in both builds."""
    dockerfile = (ROOT / "catalog" / "Dockerfile").read_text(encoding="utf-8")
    url = re.search(r"ARG U2NETP_URL=(\S+)", dockerfile)
    sha = re.search(r"ARG U2NETP_SHA256=([0-9a-f]{64})", dockerfile)
    assert url is not None and sha is not None
    fetch = railpack("catalog")["steps"]["build"]["commands"][1]
    assert fetch == f"python deploy/centrera/hamta.py {url[1]} {sha[1]} /app/models/u2netp.onnx"
    assert railpack("catalog")["deploy"]["variables"]["CATALOG_BACKGROUND_MODEL"] == (
        "/app/models/u2netp.onnx"
    )


class Answer:
    def __init__(self, data: bytes) -> None:
        self.data = data

    def __enter__(self) -> Answer:
        return self

    def __exit__(self, *_: object) -> None:
        return None

    def read(self, limit: int) -> bytes:
        return self.data[:limit]


def test_a_fetched_file_is_kept_only_with_the_right_sum(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = b"modellen"
    monkeypatch.setattr(urllib.request, "urlopen", lambda *_, **__: Answer(data))
    target = tmp_path / "models" / "u2netp.onnx"
    hamta.fetch("https://example.org/m", hashlib.sha256(data).hexdigest(), target)
    assert target.read_bytes() == data
    other = tmp_path / "annan.onnx"
    with pytest.raises(SystemExit, match="fel SHA-256"):
        hamta.fetch("https://example.org/m", "0" * 64, other)
    with pytest.raises(SystemExit, match="https"):
        hamta.fetch("http://example.org/m", hashlib.sha256(data).hexdigest(), other)
    assert not other.exists()


def test_the_pretend_buckets_signature_is_s3s_own(monkeypatch: pytest.MonkeyPatch) -> None:
    """The check's bucket is made with the same SigV4 signature as botocore's."""
    now = datetime(2026, 12, 2, 10, 30, tzinfo=UTC)
    address = "http://127.0.0.1:7070/tm-bilder"
    ours = prov_hink.signed_put(address, "us-east-1", "provnyckel", "provhemlighet", now)
    monkeypatch.setattr(
        botocore.auth, "get_current_datetime", lambda *_, **__: now.replace(tzinfo=None)
    )
    request = AWSRequest(method="PUT", url=address, data=b"")
    S3SigV4Auth(Credentials("provnyckel", "provhemlighet"), "s3", "us-east-1").add_auth(request)
    assert request.headers["X-Amz-Date"] == ours["x-amz-date"]
    assert request.headers["Authorization"] == ours["authorization"]
    assert "provhemlighet" not in json.dumps(ours)


def _repo(root: Path) -> None:
    def git(*args: str) -> None:
        subprocess.run(["git", "-C", str(root), *args], check=True, capture_output=True)

    (root / "deploy" / "centrera" / "catalog").mkdir(parents=True)
    (root / "deploy" / "centrera" / "catalog" / "railpack.json").write_text(
        json.dumps({"provider": "python", "deploy": {"variables": {"HOME": "/tmp"}}})
    )
    (root / "catalog").mkdir()
    (root / "catalog" / "app.py").write_text("app = None\n")
    (root / ".github" / "workflows").mkdir(parents=True)
    (root / ".github" / "workflows" / "tester.yml").write_text("name: Tester\n")
    git("init", "-q")
    git("add", "-A")
    git("-c", "user.name=Prov", "-c", "user.email=prov@example.org", "commit", "-qm", "Prov")
    (root / "catalog" / "lokal.txt").write_text("bara här\n")


def test_the_build_context_is_the_commit_with_the_configuration_at_the_root(
    tmp_path: Path,
) -> None:
    """What the publishing branch holds and CI builds: the files git has at the commit, the
    service's configuration as railpack.json, and the commit for /api/version."""
    repo, target = tmp_path / "repo", tmp_path / "kontext"
    repo.mkdir()
    _repo(repo)
    commit = paketera.package("catalog", target, root=repo)
    assert re.fullmatch(r"[0-9a-f]{12}", commit)
    assert (target / "catalog" / "app.py").read_text() == "app = None\n"
    assert not (target / "catalog" / "lokal.txt").exists()
    # GitHub's workflows are no part of a build, and the job's token may not push them.
    assert not (target / ".github").exists()
    config = json.loads((target / "railpack.json").read_text())
    assert config["deploy"]["variables"] == {"HOME": "/tmp", "TRAINMEET_COMMIT": commit}
    assert commit in (target / paketera.BRANCH_NOTE).read_text()
    with pytest.raises(SystemExit, match="tom"):
        paketera.package("catalog", target, root=repo)
    with pytest.raises(SystemExit, match="ingen tjänst"):
        paketera.package("pi", tmp_path / "annan", root=repo)


@pytest.mark.parametrize("service", sorted(paketera.SERVICES))
def test_each_service_with_a_configuration_gets_a_publishing_branch(service: str) -> None:
    """Every configuration in deploy/centrera is packed, built and published, and nothing else."""
    configured = {path.parent.name for path in CENTRERA.glob("*/railpack.json")}
    assert set(paketera.SERVICES) == configured
    workflow = (ROOT / ".github" / "workflows" / "tester.yml").read_text(encoding="utf-8")
    assert f'railpack build "$RUNNER_TEMP/centrera-{service}"' in workflow
    assert "--config-file deploy/centrera" not in workflow
    matrix = re.search(r"tjanst: \[([a-z, ]+)\]", workflow)
    assert matrix is not None and service in matrix[1].split(", ")


def test_ids_keycloak_is_built_as_its_dockerfile_builds_it() -> None:
    """The same Keycloak, the same extension and the same build options as id/Dockerfile, and
    the same options when it starts, which Keycloak's --optimized start requires."""
    config = railpack("id")
    dockerfile = (ROOT / "id" / "Dockerfile").read_text(encoding="utf-8")
    image = re.search(r"ARG KEYCLOAK=(\S+)", dockerfile)
    assert image is not None
    keycloak = config["steps"]["keycloak"]
    assert {"image": image[1], "include": ["/opt/keycloak"]} in keycloak["inputs"]
    build_stage = dockerfile.split("AS build", 1)[1].split("RUN /opt/keycloak/bin/kc.sh build")[0]
    for option, value in re.findall(r"(KC_[A-Z_]+)=(\S+)", build_stage):
        assert keycloak["variables"][option] == value, option
    built = {k: v for k, v in keycloak["variables"].items() if k.startswith("KC_")}
    started = {k: v for k, v in config["deploy"]["variables"].items() if k.startswith("KC_")}
    assert built == started
    assert "/opt/keycloak/bin/kc.sh build" in keycloak["commands"]
    # The data folder is in /tmp, the only place that can be written.
    assert (
        "rm -rf /opt/keycloak/data && ln -s /tmp/keycloak-data /opt/keycloak/data"
        in (keycloak["commands"])
    )
    script = (ROOT / "id" / "email-code" / "build.sh").read_text(encoding="utf-8")
    assert "mvn " not in script and "version=1.11.4" in script
    assert "COPY id/email-code/build.sh ./" in dockerfile
    assert "FROM ${KEYCLOAK} AS keycloak-runtime" in dockerfile
    assert "COPY --from=keycloak-runtime /opt/keycloak/lib/lib /opt/keycloak/lib/lib" in dockerfile
    assert (
        dockerfile.index("RUN sh build.sh prepare")
        < dockerfile.index("COPY id/email-code/src src")
        < dockerfile.index("RUN sh build.sh package")
    )
    extension = config["steps"]["extension"]
    assert {"image": image[1], "include": ["/opt/keycloak/lib/lib"]} in extension["inputs"]
    assert "FROM " + extension["inputs"][0]["image"] + " AS extension" in dockerfile
    # The local input must keep id/ as a parent for /app/id/email-code.
    assert {"local": True, "include": ["id"]} in extension["inputs"]
    assert [c for c in extension["commands"] if isinstance(c, str)] == [
        "cd id/email-code && sh build.sh prepare",
        "cd id/email-code && sh build.sh package",
    ]
    assert extension["caches"] == ["id-junit"]
    assert config["caches"]["id-junit"] == {
        "directory": "/root/.cache/trainmeet-id",
        "type": "locked",
    }
    for step in ("install", "build"):
        commands = " ".join(c for c in config["steps"][step]["commands"] if isinstance(c, str))
        assert "--locked --no-default-groups --group id " in commands
    assert config["steps"]["web"]["commands"][-1] == "npm run build -w apps/id"
    assert config["deploy"]["startCommand"] == (
        "exec /app/.venv/bin/python /app/deploy/centrera/id/start.py"
    )
    assert config["deploy"]["variables"]["HOME"] == "/tmp"


def test_ids_caddy_is_the_test_environments_caddy() -> None:
    """Caddy from the same image as the test environment's, not Debian's, which is 2.6 and reads
    neither persist_config nor the servers' trusted_proxies in the Caddyfile. A plain cp leaves
    the image's file capability behind, which a container with no-new-privileges cannot run."""
    from deploy.centrera.id import start

    config = railpack("id")
    compose = (ROOT / "deploy" / "testmiljo" / "compose.yaml").read_text(encoding="utf-8")
    image = re.search(r"^  caddy:\n    image: (\S+)$", compose, re.MULTILINE)
    assert image is not None
    caddy = config["steps"]["caddy"]
    assert caddy["inputs"] == [{"image": image[1]}]
    copy = caddy["commands"][0]
    assert f"cp /usr/bin/caddy {start.CADDY} " in copy
    assert "cp -a" not in copy and "cp -p" not in copy
    assert f"{start.CADDY} version" in caddy["commands"]
    assert caddy["deployOutputs"] == [{"include": [str(start.CADDY.parent)]}]
    assert "caddy" not in config["deploy"].get("aptPackages", [])
    started = dict(start.commands())["Caddy"]
    assert started[0] == str(start.CADDY)


def _routes_to_keycloak(caddyfile: str, site: str) -> str:
    """How the site block routes Keycloak's paths, without the comments."""
    block = caddyfile.split(f"{site} {{\n", 1)[1].split("\n}\n", 1)[0]
    lines = [line for line in block.splitlines() if not line.strip().startswith("#")]
    text = "\n".join(lines)
    return text[text.index("\t@stangt") : text.index("\thandle @keycloak")]


def test_ids_address_hides_keycloaks_administration_as_the_test_environment_does() -> None:
    """/admin and the realm master answer 404 through a handle of their own: Caddy runs handle
    before respond, so a respond beside the handles would never be reached, and Keycloak's own
    route leaves the realm master out whatever order Caddy sorts the handles in."""
    ours = (CENTRERA / "id" / "Caddyfile").read_text(encoding="utf-8")
    theirs = (ROOT / "deploy" / "testmiljo" / "Caddyfile").read_text(encoding="utf-8")
    routes = _routes_to_keycloak(ours, ":{$PORT:8080}")
    assert routes == _routes_to_keycloak(theirs, "{$ID_DOMAIN}")
    assert "@stangt path /admin* /realms/master*\n\thandle @stangt {\n\t\trespond 404\n" in routes
    assert "\t\tpath /realms/* /resources/*\n\t\tnot path /realms/master*\n" in routes
    assert "respond /" not in ours.split(":{$PORT:8080} {", 1)[1]


SOURCE = {
    "PATH": "/usr/bin",
    "PORT": "8083",
    "ID_PUBLIC_URL": "https://id.example.org/",
    "ID_APP_SECRET": "app-hemlighet-1",
    "ID_SMTP_PASSWORD": "smtp-hemlighet-2",
    "ID_ANTHROPIC_KEY": "nyckel-hemlighet-3",
    "ID_STRIPE_KEY": "sk_test_4\nwhsec_5",
    "ID_OWNERS": "a@example.org, b@example.org",
    "KC_DB_PASSWORD": "db-hemlighet-6",
}


def test_ids_secrets_go_to_the_vault_and_out_of_the_environment(tmp_path: Path) -> None:
    from deploy.centrera.id import start

    vault, data = tmp_path / "vault", tmp_path / "keycloak-data"
    written = start.write_vault(SOURCE, vault)
    assert sorted(written) == sorted(start.SECRETS.values())
    assert vault.stat().st_mode & 0o777 == 0o700
    for file in written:
        assert (vault / file).stat().st_mode & 0o777 == 0o600
    # Keycloak reads the mail password as it is: a line break after it would be part of it.
    assert (vault / "trainmeet_smtp-password").read_text() == "smtp-hemlighet-2"
    assert (vault / "trainmeet_owners").read_text() == "a@example.org\nb@example.org\n"
    assert (vault / "trainmeet_stripe-key").read_text() == "sk_test_4\nwhsec_5\n"

    env = start.environments(SOURCE, vault, data)
    for program in (env.keycloak, env.api, env.caddy):
        for name in start.SECRETS:
            assert SOURCE[name] not in program.values(), name
    # Caddy gets only what it needs to listen, not even the database's password.
    assert "db-hemlighet-6" not in env.caddy.values()
    assert "app-hemlighet-1" not in env.caddy.values()
    assert env.caddy["PORT"] == "8083"
    assert env.keycloak["KC_HOSTNAME"] == "https://id.example.org"
    assert env.keycloak["KC_HTTP_HOST"] == "127.0.0.1"
    assert env.keycloak["KC_VAULT_DIR"] == str(vault)
    assert env.api["ID_API_ISSUER"] == "https://id.example.org/realms/trainmeet"
    assert env.api["ID_API_SECRET"] == "app-hemlighet-1"
    assert env.api["ID_SMTP_PASSWORD_FILE"] == str(vault / "trainmeet_smtp-password")
    assert env.api["ID_API_INTERNAL"].startswith("http://127.0.0.1:")
    # KONTO-31: the address Keycloak already has for CAD is where a removed account is told.
    assert "ID_API_CAD" not in env.api
    cad = {**SOURCE, "ID_CAD_URL": "https://cad.example.org"}
    assert start.environments(cad, vault, data).api["ID_API_CAD"] == "https://cad.example.org"
    cad["ID_API_CAD"] = "http://cad:8080"
    assert start.environments(cad, vault, data).api["ID_API_CAD"] == "http://cad:8080"

    only_some = {"ID_PUBLIC_URL": "https://id.example.org", "ID_OWNERS": " "}
    assert start.write_vault(only_some, tmp_path / "tom") == []
    with pytest.raises(start.StartError) as error:
        start.environments({"ID_PUBLIC_URL": "id.example.org"}, vault, data)
    assert "ID_PUBLIC_URL" in str(error.value) and "id.example.org" not in str(error.value)


def test_ids_vault_files_are_the_ones_the_realm_and_the_test_environment_name() -> None:
    from deploy.centrera.id import start

    realm = (ROOT / "id" / "realm" / "trainmeet.json").read_text(encoding="utf-8")
    assert "${vault.smtp-password}" in realm
    assert start.SECRETS["ID_SMTP_PASSWORD"] == "trainmeet_smtp-password"
    # What Keycloak reads from the vault is written as it is, as the test environment does.
    by_file = {file: name for name, file in start.SECRETS.items()}
    keycloaks = {f"trainmeet_{key}" for key in re.findall(r"\$\{vault\.([\w-]+)\}", realm)}
    assert {by_file[file] for file in keycloaks} == start.READ_AS_IS
    workflow = (ROOT / ".github" / "workflows" / "tester.yml").read_text(encoding="utf-8")
    for file in keycloaks:
        assert re.search(rf"printf '%s' \"\$\w+\" \| .*/id-vault/{file}'", workflow), file
    compose = (ROOT / "deploy" / "testmiljo" / "compose.yaml").read_text(encoding="utf-8")
    for file in start.SECRETS.values():
        assert f"/vault/{file}" in compose, file


def test_the_running_check_finds_a_secret_in_a_programs_environment(tmp_path: Path) -> None:
    from deploy.centrera.id import start

    vault, proc = tmp_path / "vault", tmp_path / "proc"
    start.write_vault(SOURCE, vault)

    def program(pid: int, command: bytes, environment: bytes) -> None:
        (proc / str(pid)).mkdir(parents=True)
        (proc / str(pid) / "cmdline").write_bytes(command)
        (proc / str(pid) / "environ").write_bytes(environment)

    program(7, b"/app/.venv/bin/python\0/app/deploy/centrera/id/start.py", b"ID_SMTP_PASSWORD=x")
    program(8, b"java\0-jar", b"PATH=/usr/bin\0KC_DB=postgres")
    program(9, b"uvicorn\0id.app:app", b"ID_SMTP_PASSWORD_FILE=/tmp/vault/x")
    program(10, b"caddy\0run", b"PORT=8083")
    assert start.check_running(vault, proc) == []
    program(11, b"caddy\0fmt", b"ID_ANTHROPIC_KEY=y")
    assert start.check_running(vault, proc) == ["ett program har ID_ANTHROPIC_KEY i sin miljö"]
    (vault / "trainmeet_owners").chmod(0o644)
    assert "trainmeet_owners ska bara kunna läsas av ägaren" in start.check_running(vault, proc)


def test_the_ways_are_tried_without_writing_a_value_or_an_address(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Prova vägarna: what failed is named by its variable, never by its value or its host."""
    monkeypatch.setattr(prova, "TIMEOUT", 0.5)
    source = {
        "CATALOG_DATABASE_URL": "postgresql://tm:db-hemlighet@127.0.0.1:1/catalog",
        "KC_DB_URL": "jdbc:postgresql://127.0.0.1:1/keycloak?sslmode=require",
        "KC_DB_USERNAME": "keycloak",
        "KC_DB_PASSWORD": "kc-hemlighet",
        "CATALOG_PICTURES_S3_ENDPOINT": "http://127.0.0.1:1/storage/v1/s3",
        "CATALOG_PICTURES_S3_BUCKET": "tm-bilder",
        "CATALOG_PICTURES_S3_ACCESS_KEY": "atkomst-7",
        "CATALOG_PICTURES_S3_SECRET_KEY": "s3-hemlighet",
        "ID_SMTP_HOST": "127.0.0.1",
        "ID_SMTP_PORT": "1",
        "ID_SMTP_PASSWORD": "smtp-hemlighet",
        "CATALOG_ID_ISSUER": "http://127.0.0.1:1/realms/trainmeet",
    }
    assert prova.report(source) is False
    out = capsys.readouterr().out
    assert "hemlighet" not in out and "127.0.0.1" not in out and "atkomst-7" not in out
    for name in ("CATALOG_DATABASE_URL", "KC_DB_URL", "CATALOG_PICTURES_S3", "ID_SMTP_HOST"):
        assert f"Prova vägarna: {name}: FEL" in out
    assert "port 1 går inte att nå" in out
    assert out.rstrip().endswith("Prova vägarna: något nås inte.")


def test_keycloaks_address_is_read_as_its_parts() -> None:
    found = prova._database_url(
        {
            "KC_DB_URL": "jdbc:postgresql://db.example.org:6543/keycloak?sslmode=require&x=1",
            "KC_DB_USERNAME": "keycloak",
            "KC_DB_PASSWORD": "kc",
        },
        "KC_DB_URL",
    )
    assert found == (
        "",
        {
            "host": "db.example.org",
            "port": 6543,
            "dbname": "keycloak",
            "user": "keycloak",
            "password": "kc",
            "sslmode": "require",
        },
    )


def test_the_ways_are_tried_at_the_start_only_when_asked(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("CATALOG_DATABASE_URL", "postgresql://tm:x@127.0.0.1:1/catalog")
    monkeypatch.setattr(prova, "TIMEOUT", 0.5)
    monkeypatch.delenv("CENTRERA_PROVA", raising=False)
    assert prova.main(["prova.py", "--start"]) == 0
    assert capsys.readouterr().out == ""
    monkeypatch.setenv("CENTRERA_PROVA", "on")
    assert prova.main(["prova.py", "--start"]) == 0
    assert "Prova vägarna: CATALOG_DATABASE_URL: FEL" in capsys.readouterr().out
    assert prova.main(["prova.py"]) == 1


def test_the_data_folder_is_copied_whole_while_it_is_written(tmp_path: Path) -> None:
    """The Hub's and TKL's folder: SQLite through its backup, also in WAL mode, and the same
    bytes for the same content, so that an unchanged folder is never sent again."""
    folder = tmp_path / "data"
    (folder / "drift").mkdir(parents=True)
    live = sqlite3.connect(folder / "drift" / "traff.sqlite3")
    live.execute("PRAGMA journal_mode=WAL")
    live.execute("CREATE TABLE t (v TEXT)")
    live.execute("INSERT INTO t VALUES ('kvar')")
    live.commit()
    (folder / "nyckel.pem").write_text("inte sqlite\n")
    first = spegla.snapshot(folder)
    assert spegla.snapshot(folder) == first
    live.execute("INSERT INTO t VALUES ('mer')")
    live.commit()
    second = spegla.snapshot(folder)
    assert second != first
    live.close()

    back = tmp_path / "tillbaka"
    files = spegla.restore(back, second)
    assert sorted(files) == ["drift/traff.sqlite3", "nyckel.pem"]
    with sqlite3.connect(back / "drift" / "traff.sqlite3") as copy:
        assert copy.execute("SELECT v FROM t ORDER BY v").fetchall() == [("kvar",), ("mer",)]
    assert (back / "nyckel.pem").read_text() == "inte sqlite\n"


class FakeBucket:
    def __init__(self, copy: bytes | None = None) -> None:
        self.copy, self.puts = copy, 0

    def get(self, name: str) -> bytes | None:
        return self.copy

    def put(self, name: str, data: bytes) -> int:
        self.copy, self.puts = data, self.puts + 1
        return 200


def test_the_copy_is_read_back_and_sent_only_when_something_changed(tmp_path: Path) -> None:
    bucket = FakeBucket()
    mirror = spegla.Mirror(tmp_path / "data", bucket, "hubben")  # type: ignore[arg-type]
    mirror.fetch()
    (tmp_path / "data" / "a.txt").write_text("1")
    mirror.send()
    mirror.send()
    assert bucket.puts == 1
    again = spegla.Mirror(tmp_path / "ny", bucket, "hubben")  # type: ignore[arg-type]
    again.fetch()
    assert (tmp_path / "ny" / "a.txt").read_text() == "1"
    again.send()
    assert bucket.puts == 1


def test_a_bucket_that_cannot_be_read_stops_the_start(tmp_path: Path) -> None:
    """An empty service must never overwrite the last good copy."""
    bucket = spegla.Bucket("http://127.0.0.1:1", "tm-data", "us-east-1", "nyckel", "hemlighet")
    with pytest.raises(SystemExit, match="går inte att nå") as error:
        spegla.Mirror(tmp_path / "data", bucket, "hubben").fetch()
    assert "hemlighet" not in str(error.value) and "127.0.0.1" not in str(error.value)
    assert not (tmp_path / "data").exists()
    assert spegla.Bucket.from_env({}) is None
    with pytest.raises(SystemExit, match="ska alla vara satta"):
        spegla.Bucket.from_env({"CENTRERA_DATA_S3_BUCKET": "tm-data"})


@pytest.mark.parametrize(
    ("service", "group", "data"),
    [("hub", "push", "TRAINMEET_PREVIEW_DB"), ("tkl", "tkl", "TKL_DATA_DIR")],
)
def test_the_hub_and_tkl_keep_their_data_in_a_mirrored_folder_in_tmp(
    service: str, group: str, data: str
) -> None:
    """As their Dockerfiles build them, but with the data folder in /tmp, mirrored to a bucket
    by spegla.py, which starts the server."""
    config = railpack(service)
    for step in ("install", "build"):
        commands = " ".join(c for c in config["steps"][step]["commands"] if isinstance(c, str))
        assert f"--locked --no-default-groups --group {group} " in commands
    dockerfile = (ROOT / service / "Dockerfile").read_text(encoding="utf-8")
    built = re.search(r"npm run build ((?:-w apps/\S+\s*(?:\\\n\s*)?)+)", dockerfile)
    assert built is not None
    apps = re.findall(r"-w (apps/\S+)", built[1])
    web = " ".join(config["steps"]["web"]["commands"])
    for app in apps:
        assert f"-w {app}" in web, app
    start = config["deploy"]["startCommand"]
    assert start.startswith(f"{PROBE} --start; exec /app/.venv/bin/python ")
    assert "/app/deploy/centrera/spegla.py -- /app/.venv/bin/uvicorn " in start
    assert '--port "${PORT:-' in start
    variables = config["deploy"]["variables"]
    assert variables["CENTRERA_DATA_DIR"] == "/tmp/data"
    assert variables[data].startswith("/tmp/data")
    assert variables["HOME"] == "/tmp"

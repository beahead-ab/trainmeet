"""Centrera (ST26): the Railpack configurations in deploy/centrera and their helpers. The images
themselves are built and started under Centrera's conditions by the check "Centreras villkor"."""

from __future__ import annotations

import hashlib
import json
import re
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

from deploy.centrera import hamta, paketera, prov_hink

ROOT = Path(__file__).resolve().parents[1]
CENTRERA = ROOT / "deploy" / "centrera"
SERVICES = {"catalog": "apps/catalog", "cad": "apps/cad"}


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
    assert start.startswith(f"exec /app/.venv/bin/uvicorn {service}.app:app ")
    assert '--port "${PORT:-8080}"' in start and "--no-access-log" in start
    variables = deploy["variables"]
    assert variables[f"{service.upper()}_WEB_DIR"] == f"/app/{app}/dist"
    # Only /tmp can be written on Centrera, and the database is migrated at the start.
    assert variables["HOME"] == "/tmp"
    assert variables[f"{service.upper()}_MIGRATE"] == "auto"


@pytest.mark.parametrize("service", sorted(SERVICES))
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
        paketera.package("hub", tmp_path / "annan", root=repo)


@pytest.mark.parametrize("service", sorted(SERVICES))
def test_each_service_with_a_configuration_gets_a_publishing_branch(service: str) -> None:
    """Every configuration in deploy/centrera is packed, built and published, and nothing else."""
    assert set(paketera.SERVICES) == set(SERVICES)
    workflow = (ROOT / ".github" / "workflows" / "tester.yml").read_text(encoding="utf-8")
    assert f'railpack build "$RUNNER_TEMP/centrera-{service}"' in workflow
    assert "--config-file deploy/centrera" not in workflow
    matrix = re.search(r"tjanst: \[([a-z, ]+)\]", workflow)
    assert matrix is not None and service in matrix[1].split(", ")

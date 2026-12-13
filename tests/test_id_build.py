"""Exercise the ID container build with no network, sleep or publication (#364)."""

import hashlib
import os
import re
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "id" / "email-code" / "build.sh"


def run_build(
    folder: Path,
    phase: str,
    *,
    responses: str = "200",
    content: str = "verified",
    test_status: int = 0,
) -> subprocess.CompletedProcess[str]:
    # Stand in for a known-good JUnit artifact. Use the real sha256sum on every run.
    source = SCRIPT.read_text()
    script = folder / "build.sh"
    digest = hashlib.sha256(b"verified").hexdigest()
    script.write_text(re.sub(r"(?m)^digest=[a-f0-9]{64}$", "digest=" + digest, source))
    for directory in (
        "lib/lib/main",
        "lib/lib/boot",
        "src/main/java",
        "src/test/java",
        "src/main/resources",
    ):
        (folder / directory).mkdir(exist_ok=True, parents=True)
    (folder / "responses").write_text(responses.replace(" ", "\n") + "\n")
    for name, body in {
        "curl": """echo "$*" >> calls
n=$(wc -l < calls | tr -d ' ')
while [ "$1" != -o ]; do shift; done
printf '%s' "$CONTENT" > "$2"
sed -n "${n}p" responses""",
        "sleep": 'echo "$1" >> delays',
        "javac": 'echo "javac $*" >> steps',
        "java": 'echo "java $*" >> steps; exit "$TEST_STATUS"',
        "jar": 'echo "jar $*" >> steps',
    }.items():
        tool = folder / name
        tool.write_text("#!/bin/sh\nset -eu\n" + body + "\n")
        tool.chmod(0o755)
    return subprocess.run(
        ["sh", str(script), phase],
        cwd=folder,
        capture_output=True,
        text=True,
        timeout=10,
        env={
            "PATH": f"{folder}{os.pathsep}/sbin{os.pathsep}{os.defpath}",
            "JUNIT_CACHE": str(folder / "cache"),
            "KEYCLOAK_HOME": str(folder),
            "CONTENT": content,
            "TEST_STATUS": str(test_status),
        },
    )


def test_cold_and_warm_build_share_only_the_verified_runner(tmp_path: Path) -> None:
    assert run_build(tmp_path, "prepare").returncode == 0
    assert not (tmp_path / "steps").exists()
    assert run_build(tmp_path, "package", responses="404").returncode == 0
    assert len((tmp_path / "calls").read_text().splitlines()) == 1
    main, tests, execute, jar = (tmp_path / "steps").read_text().splitlines()
    for compile in (main, tests):
        assert "javac --release 21" in compile
        assert "/lib/lib/main/*" in compile and "/lib/lib/boot/*" in compile
    assert "junit" not in main and "junit-platform-console-standalone" in tests
    assert "ConsoleLauncher execute" in execute and "--fail-if-no-tests" in execute
    assert "target/trainmeet-email-code.jar" in jar and "/tests" not in jar


@pytest.mark.parametrize("phase", ["prepare", "package"])
def test_rate_limit_then_success(tmp_path: Path, phase: str) -> None:
    result = run_build(tmp_path, phase, responses="429 503 200")
    assert result.returncode == 0
    first, mirror, retry = (tmp_path / "calls").read_text().splitlines()
    assert first == retry and "https://repo.maven.apache.org/" in first
    assert "https://maven-central.storage-download.googleapis.com/" in mirror
    assert first.split("/maven2/")[1] == mirror.split("/maven2/")[1]
    assert (tmp_path / "delays").read_text().split() == ["10"]


@pytest.mark.parametrize("phase", ["prepare", "package"])
def test_missing_on_one_host_uses_the_same_locked_artifact(tmp_path: Path, phase: str) -> None:
    result = run_build(tmp_path, phase, responses="404 200")
    assert result.returncode == 0
    first, mirror = (tmp_path / "calls").read_text().splitlines()
    assert "https://repo.maven.apache.org/" in first
    assert "https://maven-central.storage-download.googleapis.com/" in mirror
    assert first.split("/maven2/")[1] == mirror.split("/maven2/")[1]
    assert not (tmp_path / "delays").exists()


def test_both_missing_do_not_retry(tmp_path: Path) -> None:
    result = run_build(tmp_path, "package", responses="404 404 200")
    assert result.returncode != 0 and result.stderr.count("HTTP 404") == 2
    assert len((tmp_path / "calls").read_text().splitlines()) == 2
    assert not (tmp_path / "delays").exists()
    assert not (tmp_path / "steps").exists()


@pytest.mark.parametrize("responses", ["404 429 200", "503 404 200"])
def test_one_transient_error_still_allows_bounded_retry(tmp_path: Path, responses: str) -> None:
    assert run_build(tmp_path, "prepare", responses=responses).returncode == 0
    assert (tmp_path / "delays").read_text().split() == ["10"]


@pytest.mark.parametrize("status", ["429", "503"])
def test_persistent_rate_limit_stops_build(tmp_path: Path, status: str) -> None:
    result = run_build(tmp_path, "package", responses=" ".join([status] * 6))
    assert result.returncode != 0
    assert "HTTP " + status in result.stderr and "Bygget stoppas" in result.stderr
    assert (tmp_path / "delays").read_text().split() == ["10", "30"]
    assert len((tmp_path / "calls").read_text().splitlines()) == 6
    assert not (tmp_path / "steps").exists()


@pytest.mark.parametrize(
    "responses,content",
    [
        ("404 404", "verified"),
        ("403", "verified"),
        ("200", "corrupt"),
        ("429 200", "corrupt"),
        ("404 200", "corrupt"),
    ],
)
def test_bad_version_or_checksum_is_fatal(tmp_path: Path, responses: str, content: str) -> None:
    result = run_build(tmp_path, "package", responses=responses, content=content)
    assert result.returncode != 0 and "Bygget stoppas" in result.stderr
    assert not (tmp_path / "delays").exists()
    assert not (tmp_path / "steps").exists()


def test_modified_cache_is_never_used(tmp_path: Path) -> None:
    assert run_build(tmp_path, "prepare").returncode == 0
    [runner] = (tmp_path / "cache").glob("*.jar")
    runner.write_bytes(b"corrupt")
    result = run_build(tmp_path, "package")
    assert result.returncode != 0 and "SHA-256" in result.stderr
    assert not (tmp_path / "steps").exists()


def test_broken_tests_never_produce_a_package(tmp_path: Path) -> None:
    result = run_build(tmp_path, "package", test_status=7)
    assert result.returncode == 7
    assert "jar --create" not in (tmp_path / "steps").read_text()
    assert len((tmp_path / "calls").read_text().splitlines()) == 1

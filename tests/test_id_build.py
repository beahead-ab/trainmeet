"""ID build (#364). Run the real retry loop with no network, sleep or publication."""

import os
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "id" / "email-code" / "build.sh"


def run_build(
    folder: Path, phase: str, message: str, *, failures: int
) -> tuple[subprocess.CompletedProcess[str], list[list[str]], list[int]]:
    mvn = folder / "mvn"
    mvn.write_text("""#!/bin/sh
echo "$*" >> calls
if [ "$(wc -l < calls)" -le "$FAILURES" ]; then
    echo "$MESSAGE" >&2
    exit 7
fi
echo 'OK'
""")
    sleep = folder / "sleep"
    sleep.write_text('#!/bin/sh\necho "$1" >> delays\n')
    mvn.chmod(0o755)
    sleep.chmod(0o755)
    result = subprocess.run(
        ["sh", str(SCRIPT), phase],
        cwd=folder,
        capture_output=True,
        text=True,
        timeout=10,
        env={
            "PATH": f"{folder}{os.pathsep}{os.defpath}",
            "MESSAGE": message,
            "FAILURES": str(failures),
        },
    )
    calls = [line.split() for line in (folder / "calls").read_text().splitlines()]
    delays = folder / "delays"
    return result, calls, list(map(int, delays.read_text().split())) if delays.exists() else []


@pytest.mark.parametrize("phase", ["prepare", "package"])
def test_rate_limit_then_success(tmp_path: Path, phase: str) -> None:
    result, calls, delays = run_build(
        tmp_path, phase, "status code: 429, reason phrase: Too Many Requests (429)", failures=2
    )
    assert result.returncode == 0 and result.stdout == "OK\n"
    assert delays == [30, 60] and len(calls) == 3
    assert "-U" not in calls[0]
    for i, args in enumerate(calls):
        assert args.count("-U") == int(i > 0)
        assert args[-1].endswith(":go-offline") if phase == "prepare" else args[-1] == "package"
        assert "-C" in args and not any("skip" in a.lower() for a in args)
        assert "-Dmaven.artifact.threads=2" in args
        for prefix in ("aether.connector.http", "aether.transport.http"):
            assert f"-D{prefix}.retryHandler.count=2" in args


@pytest.mark.parametrize("status", [429, 503])
def test_persistent_rate_limit_stops_build(tmp_path: Path, status: int) -> None:
    result, calls, delays = run_build(tmp_path, "prepare", f"HTTP/1.1 {status}", failures=8)
    assert result.returncode == 7 and len(calls) == 5
    assert delays == [30, 60, 120, 240]
    assert f"HTTP {status}" in result.stderr and "Bygget stoppas" in result.stderr


@pytest.mark.parametrize(
    "message",
    [
        "Plugin not found: status code: 404",
        "Compilation failure at line 429",
        "Checksum validation failed, HTTP 429",
        "There are test failures. Test HTTP 429",
    ],
)
def test_permanent_failure_is_returned_immediately(tmp_path: Path, message: str) -> None:
    result, calls, delays = run_build(tmp_path, "package", message, failures=1)
    assert result.returncode == 7 and message in result.stderr
    assert len(calls) == 1 and not delays

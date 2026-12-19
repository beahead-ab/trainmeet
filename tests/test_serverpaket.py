"""Verify the image selection and hand-off without Docker, deployment keys or a server."""

import gzip
import hashlib
import os
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
REV = "a" * 40


def test_target_selects_only_one_delivery() -> None:
    workflow = (ROOT / ".github/workflows/tester.yml").read_text()
    package, old = workflow.split("\n  centrera-server:\n")[1].split("\n  testmiljon:\n")
    assert "needs: [tester, bilden, catalog, id, tkl, cad, pi, centrera]" in package
    for job in (package, old):
        assert "github.ref == 'refs/heads/main'" in job
    assert "vars.TRAINMEET_DEPLOY_TARGET == 'centrera' || inputs.centrera_paket == true" in package
    trial = (ROOT / ".github/workflows/prov-bildlasning.yml").read_text()
    for part in (old, trial.split("\n  testmiljon:\n")[1]):
        guard = part.split("runs-on:", 1)[0]
        assert "github.ref == 'refs/heads/main'" in guard
        assert "vars.TRAINMEET_DEPLOY_TARGET == 'scaleway'" in guard
        assert "||" not in guard
    assert "github.event_name == 'workflow_dispatch'" in old.split("runs-on:", 1)[0]
    assert "workflow_dispatch:" in trial and "  push:" not in trial
    assert "inputs.centrera_paket != true" in old
    assert "secrets." not in package and "persist-credentials: false" in package
    assert "retention-days: 1" in package
    built, checks = package.split("bash deploy/centrera/serverpaket.sh")
    before_upload = checks.split("uses: actions/upload-artifact")[0]
    assert "actions/upload-artifact" not in built
    assert "set -euo pipefail" in before_upload
    assert 'python3 -m deploy.centrera.arkiv "$GITHUB_SHA" "$RUNNER_TEMP/leverans"' in before_upload
    assert "continue-on-error" not in package


@pytest.mark.parametrize("fault", ["", "git", "id", "hub", "save"])
def test_archive_is_locked_to_six_images(tmp_path: Path, fault: str) -> None:
    for name, body in {
        "git": """
        case "$1" in
            rev-parse) echo "$REV";;
            log) echo 'Titel med $ och mellanslag (#42)';;
            *) exit 1;;
        esac""",
        "docker": """
        case "$*" in
            "image inspect "*trainmeet-id:*) [ "$FAULT" != id ] && echo "$REV";;
            "image inspect "*trainmeet-hub:*)
                [ "$FAULT" != hub ] && echo "TRAINMEET_COMMIT=$REV";;
            "image inspect "*) echo "TRAINMEET_COMMIT=$REV";;
            "build "*) printf '%s\\n' "$@" >> build;;
            "image save "*) shift 2; printf '%s\\n' "$@"; [ "$FAULT" != save ];;
            *) exit 1;;
        esac""",
    }.items():
        program = tmp_path / name
        program.write_text("#!/bin/sh\n" + body)
        program.chmod(0o700)
    folder = tmp_path / "out"
    result = subprocess.run(
        [
            "bash",
            str(ROOT / "deploy/centrera/serverpaket.sh"),
            REV if fault != "git" else "b" * 40,
            str(folder),
        ],
        env={"PATH": f"{tmp_path}:{os.environ['PATH']}", "REV": REV, "FAULT": fault},
        cwd=tmp_path,
    )
    checksum = folder / "SHA256SUMS"
    if fault:
        assert result.returncode != 0 and not checksum.exists()
        return
    assert result.returncode == 0
    image = folder / "avbilder.tar.gz"
    assert checksum.read_text().split() == [
        hashlib.sha256(image.read_bytes()).hexdigest(),
        image.name,
    ]
    names = gzip.decompress(image.read_bytes()).decode().splitlines()
    expected = ["id", "hub", "catalog", "cad", "idapi", "tkl"]
    assert names == [f"trainmeet-{name}:{REV}" for name in expected]
    build = (tmp_path / "build").read_text().splitlines()
    assert build.count(f"TRAINMEET_COMMIT={REV}") == 5
    assert build.count("TRAINMEET_PR=42") == 3
    assert build.count("TRAINMEET_TITLE=Titel med $ och mellanslag") == 3

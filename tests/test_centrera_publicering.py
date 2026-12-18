"""Use a private local Git remote to test retries and racing Centrera branch builds."""

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "deploy/centrera/publicera-gren.sh"
REF = "refs/heads/centrera-catalog"


def git(folder: Path, *args: str) -> str:
    return subprocess.check_output(["git", *args], cwd=folder, text=True).strip()


@pytest.fixture
def repo(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setenv("GIT_ALLOW_PROTOCOL", "file")
    root = tmp_path / "source"
    cfg = root / "deploy/centrera/catalog/railpack.json"
    cfg.parent.mkdir(parents=True)
    cfg.write_text('{"deploy": {}}')
    shutil.copy(SCRIPT.with_name("paketera.py"), cfg.parents[1])
    (root / ".github").mkdir()
    (root / ".github/omit").touch()
    git(root, "init", "-q", "-b", "main")
    git(root, "config", "user.name", "Prov")
    git(root, "config", "user.email", "prov@example.org")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "Första")
    git(root, "init", "-q", "--bare", str(tmp_path / "remote"))
    git(root, "remote", "add", "origin", str(tmp_path / "remote"))
    git(root, "push", "-q", "origin", "main")
    (root / "untracked").touch()
    return root


def publish(root: Path, fault: str = "") -> int:
    hooks = root.parent / "helpers"
    hooks.mkdir(exist_ok=True)
    stub = hooks / "git"
    stub.write_text(
        """#!/bin/sh
set -eu
if [ "$1" = add ] && [ "$FAULT" = index ]; then exit 1; fi
if [ "$1" = ls-remote ]; then
    case "$FAULT" in
        outage) "$GIT" ls-remote origin refs/heads/main; exit 128 ;;
        once) if [ ! -f "$RUNNER_TEMP/once" ]; then touch "$RUNNER_TEMP/once"; exit 128; fi ;;
    esac
fi
if [ "$1" = push ]; then
    case "$FAULT" in
        same|other)
            tree=HEAD
            if [ "$FAULT" = same ]; then tree=${3%%:*}; fi
            commit=$("$GIT" commit-tree "$tree^{tree}" -m parallell)
            "$GIT" push -q origin "$commit:refs/heads/centrera-catalog"
            exit 1 ;;
        lost) "$GIT" "$@"; exit 128 ;;
    esac
fi
exec "$GIT" "$@"
"""
    )
    stub.chmod(0o700)
    delay = hooks / "sleep"
    delay.write_text("#!/bin/sh\nexit 0\n")
    delay.chmod(0o700)
    env = dict(
        os.environ,
        GIT=shutil.which("git") or "git",
        FAULT=fault,
        TJANST="catalog",
        GITHUB_REF="refs/heads/main",
        GITHUB_SHA=git(root, "rev-parse", "HEAD"),
        PATH=f"{hooks}:{os.environ['PATH']}",
        RUNNER_TEMP=str(root.parent),
    )
    return subprocess.run(["bash", str(SCRIPT)], cwd=root, env=env).returncode


def test_new_repeat_and_update(repo: Path) -> None:
    remote = repo.parent / "remote"
    assert publish(repo, "once") == 0
    first = git(remote, "rev-parse", REF)
    cfg = json.loads(git(remote, "show", f"{REF}:railpack.json"))
    assert cfg["deploy"]["variables"]["TRAINMEET_COMMIT"] == git(
        repo, "rev-parse", "--short=12", "HEAD"
    )
    paths = git(remote, "ls-tree", "-r", "--name-only", REF).splitlines()
    assert ".github/omit" not in paths and "untracked" not in paths
    assert publish(repo) == 0
    assert git(remote, "rev-parse", REF) == first
    git(repo, "commit", "-q", "--allow-empty", "-m", "Nästa")
    git(repo, "push", "-q", "origin", "main")
    assert publish(repo) == 0
    assert git(remote, "rev-parse", REF + "^") == first
    assert git(repo, "status", "--porcelain") == "?? untracked"


@pytest.mark.parametrize("fault", ["outage", "index"])
def test_failure_cannot_create_a_branch(repo: Path, fault: str) -> None:
    assert publish(repo, fault) != 0
    assert not git(repo, "ls-remote", "origin", REF)


def test_old_build_cannot_replace_newer_main(repo: Path) -> None:
    git(repo, "commit", "-q", "--allow-empty", "-m", "Inte på main")
    assert publish(repo) == 0
    assert not git(repo, "ls-remote", "origin", REF)


@pytest.mark.parametrize("fault", ["same", "other", "lost"])
def test_failed_push_requires_identical_tree(repo: Path, fault: str) -> None:
    assert (publish(repo, fault) == 0) == (fault != "other")
    remote = repo.parent / "remote"
    if fault == "other":
        assert git(remote, "rev-parse", REF + "^{tree}") == git(repo, "rev-parse", "HEAD^{tree}")
    else:
        assert "railpack.json" in git(remote, "ls-tree", "--name-only", REF)

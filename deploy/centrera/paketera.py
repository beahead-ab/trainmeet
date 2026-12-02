"""The build context Centrera builds a service from (ST26): the repo as it is at one commit, with
the service's Railpack configuration as railpack.json at the root.

Centrera's portal takes a repo, a branch, a folder in it, build variables and a start command,
but has no field for Railpack's --config-file. So each service gets a publishing branch of its
own, centrera-<service>, made from main by the job "Centreras publiceringsgrenar"
(.github/workflows/tester.yml) with this, and the portal builds the branch from its root with
Railpack's own defaults. The check "Centreras villkor" builds exactly the same context, made by
this from the PR, so what CI tries is what Centrera builds.

Only the files git has at the commit go in (git archive), never what lies beside them in the
working tree, and not GitHub's workflows (.github). The commit goes into the image as
TRAINMEET_COMMIT, which each service's /api/version shows. Only the standard library.

    python deploy/centrera/paketera.py <tjänst> <mål> [--ref <commit>]
"""

from __future__ import annotations

import argparse
import io
import json
import subprocess
import tarfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SERVICES = ("catalog", "cad", "id", "hub", "tkl")
BRANCH_NOTE = "CENTRERA.md"
LEFT_OUT = frozenset({".github"})
"""Never in a build context: GitHub's workflows are not part of a build, and the job's
GITHUB_TOKEN may not push a branch that adds or changes them."""


def _git(root: Path, *args: str) -> bytes:
    return subprocess.run(["git", "-C", str(root), *args], check=True, capture_output=True).stdout


def package(service: str, target: Path, ref: str = "HEAD", root: Path = ROOT) -> str:
    """Writes the build context for one service into target, which is empty or holds only a
    worktree's .git. Returns the commit, shortened to 12 characters."""
    if service not in SERVICES:
        raise SystemExit(f"{service}: ingen tjänst hos Centrera ({', '.join(SERVICES)}).")
    target.mkdir(parents=True, exist_ok=True)
    if any(path.name != ".git" for path in target.iterdir()):
        raise SystemExit(f"{target}: ska vara tom.")
    commit = _git(root, "rev-parse", "--short=12", f"{ref}^{{commit}}").decode().strip()
    source = f"deploy/centrera/{service}/railpack.json"
    config = json.loads(_git(root, "show", f"{commit}:{source}"))
    with tarfile.open(fileobj=io.BytesIO(_git(root, "archive", "--format=tar", commit))) as tar:
        members = [m for m in tar.getmembers() if m.name.split("/")[0] not in LEFT_OUT]
        tar.extractall(target, members=members, filter="data")
    config["deploy"].setdefault("variables", {})["TRAINMEET_COMMIT"] = commit
    (target / "railpack.json").write_text(
        json.dumps(config, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    (target / BRANCH_NOTE).write_text(
        f"# TrainMeet {service} hos Centrera\n\n"
        f"Gjord ur `main` vid {commit} av jobbet Centreras publiceringsgrenar. Ändra aldrig "
        f"här: nästa ändring på `main` skriver över grenen. Railpacks konfiguration är "
        f"`{source}` i `main`, här som `railpack.json`. Se `deploy/centrera/README.md`.\n",
        encoding="utf-8",
    )
    return commit


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("service", choices=SERVICES)
    parser.add_argument("target", type=Path)
    parser.add_argument("--ref", default="HEAD")
    args = parser.parse_args(argv)
    commit = package(args.service, args.target, args.ref)
    print(f"{args.service}: byggkontexten ur {commit} ligger i {args.target}.")


if __name__ == "__main__":
    main()

"""KLAR-22: TrainMeet TKL lives in tkl/ in this repo and is AGPL-3.0."""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_tkl_is_agpl_in_this_repo() -> None:
    license_text = (ROOT / "LICENSE").read_text(encoding="utf-8")
    assert license_text.startswith("GNU AFFERO GENERAL PUBLIC LICENSE")
    assert "Version 3" in license_text.splitlines()[1]
    assert (ROOT / "tkl" / "__init__.py").is_file()
    package = (ROOT / "apps" / "tkl" / "package.json").read_text(encoding="utf-8")
    assert '"license": "AGPL-3.0-only"' in package
    root_package = (ROOT / "package.json").read_text(encoding="utf-8")
    assert '"license": "AGPL-3.0-only"' in root_package

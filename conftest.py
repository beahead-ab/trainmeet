"""Give the hub created on import a temporary database per test process."""

from __future__ import annotations

import os
import tempfile
from pathlib import Path

import pytest


def pytest_configure(config: pytest.Config) -> None:
    # Only the xdist controller distributes tests. Its workers inherit the environment.
    if os.environ.get("TRAINMEET_PREVIEW_DB") or getattr(config.option, "dist", "no") != "no":
        return
    folder = tempfile.TemporaryDirectory(prefix="trainmeet-prov-")
    config.add_cleanup(folder.cleanup)
    env = pytest.MonkeyPatch()
    env.setenv("TRAINMEET_PREVIEW_DB", str(Path(folder.name) / "provbanan.sqlite3"))
    config.add_cleanup(env.undo)

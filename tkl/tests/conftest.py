"""An unlocked, local TKL station for tests that request it."""

from __future__ import annotations

from pathlib import Path
from typing import TYPE_CHECKING

import pytest

if TYPE_CHECKING:
    from fastapi.testclient import TestClient


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    from tkl.tests.test_app import set_up, tkl

    made = tkl(tmp_path)
    assert set_up(made).status_code == 201
    return made

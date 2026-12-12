"""H56, KONTO-19: one recipient, strictly before expiry, even across a restart."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from threading import Barrier
from unittest.mock import patch

from hub import local


def test_only_one_recipient_gets_the_role(tmp_path: Path) -> None:
    path = tmp_path / "hub.sqlite3"
    hub = local.LocalLogin(path, "Test")
    hub.set_up("Test", "482915")
    code, _ = hub.issue_code("run")
    ready = Barrier(2, timeout=10)

    def redeem(login: local.LocalLogin) -> bool:
        ready.wait()
        try:
            token = login.log_in_with_code(code, "run")
        except local.WrongPin:
            return False
        assert login.role(token, "run") == local.DISPATCHER
        return True

    # Independent connections and locks. Only the database is shared.
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(redeem, [hub, local.LocalLogin(path, "Test")]))
    assert sorted(results) == [False, True]
    assert len(hub.let_in("run")) == 1


def test_restart_keeps_the_original_deadline(tmp_path: Path) -> None:
    path = tmp_path / "hub.sqlite3"
    hub = local.LocalLogin(path, "Test")
    hub.set_up("Test", "482915")
    before, expiry = hub.issue_code("run", local.LOCO_LEAD)
    exact, deadline = hub.issue_code("run")
    after, end = hub.issue_code("run")
    restarted = local.LocalLogin(path, "Test")
    tick = timedelta(milliseconds=1)
    with patch.object(local, "_now", return_value=expiry - tick):
        token = restarted.log_in_with_code(before, "run")
        assert restarted.role(token, "run") == local.LOCO_LEAD
    for code, at in [(exact, deadline), (after, end + tick)]:
        with patch.object(local, "_now", return_value=at):
            try:
                restarted.log_in_with_code(code, "run")
            except local.WrongPin:
                continue
            raise AssertionError("An expired invitation was accepted")
    assert len(restarted.let_in("run")) == 1

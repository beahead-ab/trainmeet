"""Publik version, uppstart och tryckta taggar måste stämma samtidigt."""

import json
from pathlib import Path

import pytest

from deploy.centrera import publik

REV = "a" * 40


@pytest.mark.parametrize(
    "fault", ["", "mixed", "malformed", "bad-status", "login", "lost-query", "tkl", "timeout"]
)
def test_release(monkeypatch: pytest.MonkeyPatch, fault: str) -> None:
    def get(host: str, path: str) -> tuple[int, str, bytes]:
        if host == "trainmeet.app":
            assert path == publik.TAG
            tag = path.split("?")[0] if fault == "lost-query" else path
            return 302, "https://catalog.trainmeet.se" + tag, b""
        assert host in {service + ".trainmeet.se" for service in publik.APPS}
        if path == "/healthz":
            if host == "tkl.trainmeet.se":
                return 200, "", b'{"status":"ok"}' if fault != "tkl" else b'{"status":"bad"}'
            if fault == "timeout":
                raise TimeoutError
            return (503 if fault == "bad-status" else 200), "", b"ok\n"
        assert path == "/api/version"
        if fault == "malformed":
            return 200, "", b'["ok"]'
        sha = "b" * 40 if fault == "mixed" and host == "pi.trainmeet.se" else REV
        return (302 if fault == "login" else 200), "", json.dumps({"commit": sha}).encode()

    monkeypatch.setattr(publik, "get", get)
    assert publik.verify(REV) == (not fault)


def test_refuse_abbreviated_revision() -> None:
    with pytest.raises(ValueError):
        publik.verify(REV[:12])


def test_public_workflow_needs_no_deployment_credentials() -> None:
    folder = Path(__file__).resolve().parents[1] / ".github/workflows"
    workflow = (folder / "centrera-kontroll.yml").read_text()
    assert "contents: read" in workflow and "persist-credentials: false" in workflow
    assert "github.ref == 'refs/heads/main'" in workflow
    assert "git merge-base --is-ancestor" in workflow
    assert "secrets." not in workflow and "pull_request_target" not in workflow
    assert "TRAINMEET_CENTRERA_AUTO == 'true'" in workflow
